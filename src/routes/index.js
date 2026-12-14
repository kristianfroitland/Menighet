const { lagRouter } = require('../ruter');
const router = lagRouter();

const meetingsRepo = require('../repos/meetings');
const designRepo = require('../repos/design');
const staffingRolesRepo = require('../repos/staffingRoles');
const intercomRepo = require('../repos/intercom');
const planUtkast = require('../planUtkast');
const usersRepo = require('../repos/users');
const { kreverInnlogget, kreverModul } = require('../middleware/tenant');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { formaterDato, grunnUrlFraForesporsel, iDag, kalenderLenker } = require('../helpers');
const { harModul } = require('../moduler');

router.get('/', kreverInnlogget, async (req, res) => {
    // Moduler (v1.63): uten møter (f.eks. bare Design) hentes ingen møter, og uten
    // Bemanning finnes det ingen vakter — da er «mine» meningsløst og alle vises.
    const harMoter = harModul(req.tenant, 'moter');
    const harBemanning = harModul(req.tenant, 'bemanning');
    // Norsk dato (v1.84): toISOString() gir UTC, og like etter midnatt var «i dag» i går.
    const idag = iDag();
    const kommende = harMoter ? await meetingsRepo.hentKommende(req.tenant.id, idag) : [];

    const bruker = res.locals.session.user;

    // Den personlige abonnementslenken, ferdig bygget for hver kalendertjeneste
    // — se kalenderLenker() i src/helpers.js for hvorfor én webcal-knapp ikke holdt.
    // Nøkkelen er PERSONENS egen (migrering 050), aldri organisasjonens felles
    // feed-nøkkel: den skal ikke stå på siden i det hele tatt.
    const kalenderNokkel = bruker && bruker.id && harBemanning ? await usersRepo.hentEllerLagKalenderNokkel(req.tenant.id, bruker.id) : null;
    const kalender = kalenderNokkel
        ? kalenderLenker(
            grunnUrlFraForesporsel(req),
            `${req.tenant.basePath}/feed.ics?k=${encodeURIComponent(kalenderNokkel)}`,
            req.tenant.settings.siteNavn
        )
        : null;

    // Siden heter «Mine møter», og skal derfor vise MINE møter. Før listet den
    // alt som kom, slik at en frivillig med én vakt i måneden måtte lete etter
    // sin egen blant alle de andre. «Alle møter» viser resten når man trenger
    // oversikten.
    const visAlle = req.query.alle === '1' || !harBemanning;
    const mine = kommende.filter((m) => m.tildelinger.some((t) => t.userId === bruker.id));

    // Samme rollekrav som styringssiden selv håndhever (kreverMoteRedigering) —
    // knappen vises bare til dem som faktisk slipper inn.
    const kanStyre = ['admin', 'ansatt', 'moteleder'].includes(bruker ? bruker.rolle : null) && harModul(req.tenant, 'kjoreplan');

    // «Ja på alle» vises bare når det faktisk er noe å svare på.
    const antallVentende = harBemanning ? await meetingsRepo.antallVentende(req.tenant.id, bruker.id) : 0;

    // Fase 6 B (v1.84): hva du er satt opp som på hvert møte, med svaret ditt, så lista kan vise det og ta imot ja/nei.
    // `musiker`: en musikerrolle (notestativet er hovedknappen for dem).
    const roller = harBemanning ? await staffingRolesRepo.hentMedMoteRoller(req.tenant.id) : [];
    const rolleKart = new Map(roller.map((r) => [r.id, r]));
    for (const m of kommende) {
        m.mine = m.tildelinger
            .filter((t) => t.userId === bruker.id && rolleKart.has(t.roleId))
            .map((t) => ({ roleId: t.roleId, navn: rolleKart.get(t.roleId).navn, svar: t.svar, musiker: !!rolleKart.get(t.roleId).er_musikerrolle }));
    }

    // «I dag» (v1.84): møtene i dag (eller med øvelse i dag) du er satt opp på; den som styrer, får alle dagens møter.
    const harSanger = harModul(req.tenant, 'sanger');
    const iDagMoter = kommende
        .filter((m) => (m.dato === idag || (m.ovelse && m.ovelse.dato === idag)) && (m.mine.length > 0 || kanStyre))
        .map((m) => ({
            ...m,
            ovelseIDag: m.ovelse && m.ovelse.dato === idag ? m.ovelse.tid : null,
            // En kjøreplan som er utkast, røper ikke engang at den har sanger (v1.82).
            musiker: harSanger && m.mine.some((r) => r.musiker) && !planUtkast.erSkjult(m, ...planUtkast.leser(res))
                && m.kjoreplan.some((p) => p.type === 'sang'),
        }));
    const harIntercom = iDagMoter.length > 0 && harModul(req.tenant, 'intercom')
        && (await intercomRepo.kanalerFor(req.tenant.id, bruker.id, { admin: bruker.rolle === 'admin' || !!res.locals.session.masterAdmin })).length > 0;
    // Kalenderkortet står øverst til kalenderen har hentet vaktene første gang (users.kalender_hentet).
    const kalenderKort = !!kalender && !(await usersRepo.harHentetKalender(req.tenant.id, bruker.id));

    // Design-kortet: bare for dem som er bestiller eller designer, og bare tall for
    // bestillinger de selv får se. `erDesigner` kommer fra databasen via
    // middlewaren, aldri fra sesjonskaken. Andre slipper spørringen helt.
    const designTilgang = res.locals.designTilgang;
    const designSammendrag = bruker && designTilgang && (designTilgang.kanBestille || designTilgang.erDesigner) && harModul(req.tenant, 'design')
        ? await designRepo.hentSammendrag(req.tenant.id, { id: bruker.id, erDesigner: designTilgang.erDesigner }, iDag())
        : null;

    // Lovsangsbolkene de neste fire ukene (v1.106), bare for den med Lovsang (lest fra databasen i revaliderBruker).
    const lovsangsbolker = res.locals.harLovsang
        ? await meetingsRepo.hentLovsangsbolker(req.tenant.id, idag, new Date(Date.parse(`${idag}T12:00:00Z`) + 27 * 86400000).toISOString().slice(0, 10))
        : null;

    res.render('index', {
        lovsangsbolker,
        designSammendrag,
        moter: visAlle ? kommende : mine,
        antallVentende,
        csrf: sikreCsrf(req),
        bekreftetAntall: Number(req.query.bekreftet) || 0,
        // Etter ja/nei fra lista (v1.84).
        svartFraLista: ['ja', 'nei'].includes(req.query.svart) ? req.query.svart : null,
        visAlle,
        antallMine: mine.length,
        antallAlle: kommende.length,
        kalender,
        nyKalenderlenke: req.query.nylenke === '1',
        kanStyre,
        harMoter,
        harBemanning,
        iDagMoter,
        harIntercom,
        kalenderKort,
        erAdmin: (bruker && bruker.rolle === 'admin') || !!res.locals.session.masterAdmin,
        formaterDato,
    });
});

/**
 * Web app manifest, slik at frivillige kan legge tjenesten på hjemskjermen
 * og få den til å oppføre seg som en app.
 *
 * Genereres per organisasjon: navnet og fargen skal være kundens, ikke våre.
 * Krever ikke innlogging — nettleseren henter den ofte før brukeren har
 * logget inn, og den inneholder ingenting hemmelig.
 */
router.get('/manifest.webmanifest', (req, res) => {
    const s = req.tenant.settings;
    res.type('application/manifest+json').json({
        name: s.siteNavn,
        short_name: s.siteNavn.length > 12 ? s.siteNavn.slice(0, 12) : s.siteNavn,
        description: s.siteUndertekst || 'Møteplan for teamet',
        start_url: `${req.tenant.basePath}/`,
        scope: `${req.tenant.basePath}/`,
        display: 'standalone',
        background_color: '#fbf9f4',
        theme_color: s.fargePrimaer || '#1f3a2e',
        // PNG er et krav for hjemskjerm-app: iOS godtar ikke SVG, og Android
        // vil ha en «maskable» variant med luft rundt motivet for å kunne
        // klippe den rund uten å kutte av noe. Kundens egen logo brukes i
        // tillegg når den finnes, men aldri ALENE — den er sjelden kvadratisk.
        icons: [
            { src: '/ikon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/ikon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: '/ikon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
            { src: '/ikon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
    });
});

/**
 * Svarer ja på alt man ikke har svart på ennå. Ligger her, ikke på møtesiden,
 * fordi det er nettopp oversikten over ALLE møtene den hører hjemme på.
 */
router.post('/bekreft-alle', kreverInnlogget, kreverModul('bemanning'), async (req, res) => {
    const tilbake = `${req.tenant.basePath}/`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    // Samme grunn som på /mote/:id/svar: knappen er skjult, endepunktet stenges.
    if (!req.tenant.settings.krevSvar) return res.redirect(tilbake);
    const bruker = res.locals.session.user;
    const antall = await meetingsRepo.bekreftAlleVentende(req.tenant.id, bruker.id);
    res.redirect(`${tilbake}?bekreftet=${antall}`);
});

/**
 * «Lag ny lenke»: bytter personens egen kalendernøkkel. Den gamle lenken slutter
 * å virke i samme øyeblikk — for den som har delt den ved en feil, eller mistet
 * en telefon med kalenderen på.
 */
router.post('/kalender-lenke/ny', kreverInnlogget, kreverModul('bemanning'), async (req, res) => {
    const tilbake = `${req.tenant.basePath}/`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const bruker = res.locals.session.user;
    await usersRepo.byttKalenderNokkel(req.tenant.id, bruker.id);
    res.redirect(`${tilbake}?nylenke=1#din-lenke`);
});

module.exports = router;
