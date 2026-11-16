/**
 * Intercom (v1.81): sidene. Selve lyden går over WebSocket (src/intercom.js); her er siden, basestasjonen, tokenene
 * og kanaloppsettet.
 *
 *  - `/intercom`            for alle innloggede: lytt og snakk på kanalene.
 *  - `/intercom/base`       basestasjonen: en PC med lydkort koblet til et kablet anlegg (admin, og gruppen «Basestasjoner»),
 *                           og oppsettene den har lagret på organisasjonen (`/intercom/base/oppsett`, v1.86).
 *  - `/intercom/kanaler`    kanalene (admin og ansatt), også i Innstillinger.
 *
 * Mikrofonen er stengt for hele appen (Permissions-Policy i server.js) og åpnes bare her (`MIKROFON_TILLATT`).
 */
const { lagRouter } = require('../ruter');
const router = lagRouter();

const intercomRepo = require('../repos/intercom');
const staffingRolesRepo = require('../repos/staffingRoles');
const intercom = require('../intercom');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverInnlogget, kreverIntercomBase, kreverAnsattEllerHoyere } = require('../middleware/tenant');
const { lagIntercomToken } = require('../liveAuth');
const { MIKROFON_TILLATT } = require('../helpers');

// Nettleseren henter manifestet uten informasjonskapsler, så det står foran innloggingen (som kontrollrommet).
router.get('/manifest.webmanifest', (req, res) => {
    const t = res.locals.t;
    const rot = `${req.tenant.basePath}/intercom`;
    res.type('application/manifest+json').json({
        id: rot,
        name: `${t('intercom.tittel')} – ${req.tenant.settings.siteNavn}`,
        short_name: t('intercom.tittel'),
        start_url: rot,
        scope: rot,
        display: 'standalone',
        background_color: '#111111',
        theme_color: '#111111',
        icons: [
            { src: '/ikon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/ikon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: '/ikon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
            { src: '/ikon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
    });
});

router.use(kreverInnlogget);

const egenId = (res) => (res.locals.session.user ? res.locals.session.user.id : null);
const rolle = (res) => (res.locals.session.masterAdmin ? 'admin' : (res.locals.session.user || {}).rolle);
// Basestasjonen: admin, eller med i gruppen «Basestasjoner» (krysses av på personen). Fylt av kreverInnlogget.
const kanBase = (res) => res.locals.kanIntercomBase === true;
const kanSetteOpp = (res) => ['admin', 'ansatt'].includes(rolle(res));
const wsAdresse = (res, req, modus) => `/ws/intercom?token=${encodeURIComponent(lagIntercomToken(egenId(res), req.tenant.id, modus))}`;

/**
 * Det intercomsiden, live-visningen og kontrollrommet trenger (v1.83): kanalene personen får bruke (med om de er lagt til
 * og vil ha varsel), og de andre i organisasjonen til «Direkte». Eksportert, så alle tre bruker det samme.
 */
async function forSiden(req, res) {
    const id = egenId(res);
    const [kanaler, personer] = await Promise.all([
        intercomRepo.kanalerFor(req.tenant.id, id, { admin: rolle(res) === 'admin' }),
        intercomRepo.hentPersonerIOrg(req.tenant.id),
    ]);
    return { kanaler, personer: personer.filter((p) => p.id !== id) };
}

router.get('/', async (req, res) => {
    res.set('Permissions-Policy', MIKROFON_TILLATT);
    const { kanaler, personer } = await forSiden(req, res);
    // Fra et varsel (`?kanal=`): kanalen slås på for lytting når siden kobler til.
    const valgt = Number(req.query.kanal);
    res.render('intercom', {
        kanaler,
        intercomPersoner: personer,
        valgtKanal: kanaler.some((k) => k.id === valgt) ? valgt : null,
        tokenUrl: `${req.tenant.basePath}/intercom/token`,
        kanBase: kanBase(res),
        kanSetteOpp: kanSetteOpp(res),
        aktivFane: 'intercom',
    });
});

/**
 * Hvor mange kanaler personen får bruke nå (v1.92). Intercomsiden uten kanaler spør her med jevne mellomrom og laster seg
 * selv på nytt når svaret er over null: uten det sto en som nettopp ble lagt til i en kanal, og så «ingen kanaler» til
 * siden ble lastet på nytt for hånd (på iPhone som app: lukket og åpnet).
 */
router.get('/antall', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { kanaler } = await forSiden(req, res);
    res.json({ ok: true, antall: kanaler.length });
});

// Tokenet varer i ti minutter og brukes bare idet tilkoblingen åpnes. Siden henter et nytt før hvert forsøk.
router.get('/token', (req, res) => {
    if (!egenId(res)) return res.status(403).json({ ok: false });
    res.json({ ok: true, wsUrl: wsAdresse(res, req, 'bruker') });
});

router.get('/base', kreverIntercomBase, async (req, res) => {
    res.set('Permissions-Policy', MIKROFON_TILLATT);
    const [kanaler, baser] = await Promise.all([intercomRepo.hentKanaler(req.tenant.id), intercomRepo.hentBaser(req.tenant.id)]);
    res.render('intercomBase', {
        kanaler,
        baser,
        csrf: sikreCsrf(req),
        tokenUrl: `${req.tenant.basePath}/intercom/base/token`,
        oppsettUrl: `${req.tenant.basePath}/intercom/base/oppsett`,
        maksBaser: intercomRepo.MAKS_BASER,
        maksNavn: intercomRepo.MAKS_NAVN,
        kanSetteOpp: kanSetteOpp(res),
    });
});

// Basestasjonens oppsett lagret på organisasjonen (v1.86), for dem som får kjøre en basestasjon. Fra
// public/intercom/base.js med fetch og JSON, så en lagring ikke laster siden på nytt mens basestasjonen kjører.
// Svaret har hele lista, så siden viser det som faktisk står lagret (renset av repos/intercom.js#rensPorter).
router.post('/base/oppsett', kreverIntercomBase, async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ ok: false, feil: 'csrf' });
    const svar = await intercomRepo.lagreBase(req.tenant.id, req.body.navn, req.body.porter);
    if (typeof svar === 'string') return res.status(400).json({ ok: false, feil: svar });
    res.json({ ok: true, id: svar.id, baser: await intercomRepo.hentBaser(req.tenant.id) });
});

router.post('/base/oppsett/:id/slett', kreverIntercomBase, async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ ok: false, feil: 'csrf' });
    await intercomRepo.slettBase(req.tenant.id, Number(req.params.id) || 0);
    res.json({ ok: true, baser: await intercomRepo.hentBaser(req.tenant.id) });
});

router.get('/base/token', kreverIntercomBase, (req, res) => {
    if (!egenId(res)) return res.status(403).json({ ok: false });
    res.json({ ok: true, wsUrl: wsAdresse(res, req, 'base') });
});

// ---------- Kanalene (admin og ansatt) ----------

const kanalSide = (req) => `${req.tenant.basePath}/intercom/kanaler`;

router.get('/kanaler', kreverAnsattEllerHoyere, async (req, res) => {
    const [kanaler, medlemmer, personer, kanalRoller, roller] = await Promise.all([
        // Bare de faste (v1.93): kanalene på et møte settes opp på møtet.
        intercomRepo.hentFasteKanaler(req.tenant.id),
        intercomRepo.hentMedlemmer(req.tenant.id),
        intercomRepo.hentPersonerIOrg(req.tenant.id),
        intercomRepo.hentKanalRoller(req.tenant.id),
        staffingRolesRepo.hentAlle(req.tenant.id),
    ]);
    res.render('intercomKanaler', {
        kanaler: kanaler.map((k) => ({ ...k, medlemmer: [...(medlemmer.get(k.id) || new Map()).keys()], roller: kanalRoller.get(k.id) || [] })),
        personer,
        // Tilgang med roller (v1.92): organisasjonens bemanningsroller. Uten roller vises ikke valget.
        roller: roller.map((r) => ({ id: r.id, navn: r.navn })),
        csrf: sikreCsrf(req),
        kanBase: kanBase(res),
        aktivFane: 'intercom-kanaler',
        maks: intercomRepo.MAKS_KANALER,
        maksNavn: intercomRepo.MAKS_NAVN,
        feil: ['tomt', 'fullt'].includes(req.query.feil) ? req.query.feil : '',
    });
});

/** Etter en endring: tilbake til lista, og alle som er koblet til, får de nye kanalene. */
async function ferdig(req, res, feil) {
    await intercom.oppdaterKanaler(req.tenant.id);
    res.redirect(kanalSide(req) + (feil ? `?feil=${feil}` : ''));
}

router.post('/kanaler', kreverAnsattEllerHoyere, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(kanalSide(req));
    const id = await intercomRepo.opprettKanal(req.tenant.id, req.body.navn);
    await ferdig(req, res, id === null ? 'tomt' : id === 'fullt' ? 'fullt' : '');
});

router.post('/kanaler/:id/endre', kreverAnsattEllerHoyere, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(kanalSide(req));
    const ok = await intercomRepo.endreKanal(req.tenant.id, req.params.id, req.body.navn);
    await ferdig(req, res, ok || intercomRepo.rensNavn(req.body.navn) ? '' : 'tomt');
});

// Tilgang per kanal (v1.83): «alle» eller bare de som er lagt til, og hvem som er lagt til (og får varsel ved aktivitet).
router.post('/kanaler/:id/tilgang', kreverAnsattEllerHoyere, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(kanalSide(req));
    const medlemmer = [].concat(req.body.medlem || []);
    // Rollene (v1.92) bare når skjemaet viste dem (markøren `rolleSkjema`): ellers ville et skjema uten rollene slettet dem.
    const rolleIder = req.body.rolleSkjema === '1' ? [].concat(req.body.rolle || []) : undefined;
    await intercomRepo.settTilgang(req.tenant.id, req.params.id, {
        tilgang: req.body.tilgang === 'medlemmer' ? 'medlemmer' : 'alle', userIder: medlemmer, rolleIder,
    });
    await ferdig(req, res);
});

router.post('/kanaler/:id/flytt', kreverAnsattEllerHoyere, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(kanalSide(req));
    await intercomRepo.flyttKanal(req.tenant.id, req.params.id, req.body.retning === 'opp' ? 'opp' : 'ned');
    await ferdig(req, res);
});

router.post('/kanaler/:id/slett', kreverAnsattEllerHoyere, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(kanalSide(req));
    await intercomRepo.slettKanal(req.tenant.id, req.params.id);
    await ferdig(req, res);
});

router.forSiden = forSiden;
module.exports = router;
