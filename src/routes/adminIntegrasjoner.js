/**
 * Innstillinger → Integrasjoner (v1.91): organisasjonens API-nøkler og webhooks. Bare admin, og bare med modulen
 * Integrasjoner (server.js). Stengt i demoene (DEMO_SPERRET): en nøkkel eller webhook derfra ville nådd ut av sandkassen.
 *
 * En ny nøkkel og en webhooks signeringsnøkkel vises ÉN gang, i svaret på skjemaet som laget dem (siden tegnes
 * direkte, ikke etter en omdirigering: da måtte hemmeligheten ligget i økten, som er en informasjonskapsel).
 */
const net = require('net');
const { lagRouter } = require('../ruter');
const repo = require('../repos/integrasjoner');
const webhooks = require('../webhooks');
const aktivitet = require('../aktivitet');
const juss = require('../juss');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAdmin } = require('../middleware/tenant');
const { visFeil } = require('../feilside');
const { erPrivatAdresse } = require('../tryggHenting');
const { config } = require('../config');
const { grunnUrlFraForesporsel } = require('../helpers');

const router = lagRouter();
router.use(kreverAdmin);

const NAVN_MAKS = 80;
const FEILKODER = ['navn', 'omfang', 'hendelser', 'adresse', 'https', 'intern', 'grense'];

const tekst = (verdi, maks) => String(verdi ?? '').trim().slice(0, maks);
/** Avkrysningsbokser: én verdi eller en liste, bare kjente verdier, hver én gang. */
function liste(verdi, gyldige) {
    const alle = Array.isArray(verdi) ? verdi : verdi === undefined ? [] : [verdi];
    return gyldige.filter((g) => alle.map(String).includes(g));
}

/**
 * En webhooks adresse: https, uten brukernavn, ikke en intern adresse og ikke installasjonen selv. Navn som peker
 * innover (localhost og lignende) avvises her; et navn som peker til et internt nett i DNS, stoppes ved sendingen.
 */
function lesAdresse(req, raa) {
    const verdi = String(raa ?? '').trim();
    if (!verdi || verdi.length > 2000) return { feil: 'adresse' };
    let url;
    try {
        url = new URL(verdi);
    } catch {
        return { feil: 'adresse' };
    }
    if (url.protocol !== 'https:') return { feil: 'https' };
    if (url.username || url.password) return { feil: 'adresse' };
    const vert = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
    const innover = net.isIP(vert) ? erPrivatAdresse(vert) : vert === 'localhost' || /\.(localhost|local|internal|lan|home\.arpa)$/.test(vert);
    const egne = new Set([String(req.hostname || '').toLowerCase()]);
    try {
        if (config.baseUrlOverride) egne.add(new URL(config.baseUrlOverride).hostname.toLowerCase());
    } catch { /* ugyldig BASE_URL: bare forespørselens vert */ }
    if (innover || egne.has(vert)) return { feil: 'intern' };
    return { url: url.toString(), vert: url.host };
}

const apiAdresse = (req) => `${(config.baseUrlOverride || grunnUrlFraForesporsel(req)).replace(/\/$/, '')}${req.tenant.basePath}/api/v1`;

async function visOversikt(req, res, ekstra = {}) {
    const [nokler, liste_] = await Promise.all([repo.hentNokler(req.tenant.id), repo.hentWebhooks(req.tenant.id)]);
    const feil = FEILKODER.includes(req.query.feil) ? req.query.feil : null;
    res.render('adminIntegrasjoner', {
        nokler,
        webhookListe: liste_,
        hendelser: webhooks.HENDELSER,
        omfangListe: repo.OMFANG,
        maksNokler: repo.MAKS_NOKLER,
        maksWebhooks: repo.MAKS_WEBHOOKS,
        apiAdresse: apiAdresse(req),
        dokumentasjon: juss.lenke('api', res.locals.t.sprak),
        csrf: sikreCsrf(req),
        feil,
        slettet: req.query.slettet === '1',
        nyNokkel: null,
        nyWebhook: null,
        aktivFane: 'integrasjoner',
        ...ekstra,
    });
}

async function visWebhook(req, res, w, ekstra = {}) {
    const test = ['levert', 'feilet'].includes(req.query.test) ? req.query.test : null;
    res.render('adminWebhook', {
        w,
        leveringer: await repo.hentLeveringer(req.tenant.id, w.id),
        hendelser: webhooks.HENDELSER,
        csrf: sikreCsrf(req),
        feil: FEILKODER.includes(req.query.feil) ? req.query.feil : null,
        lagret: req.query.lagret === '1',
        test,
        testKode: test === 'feilet' && /^[a-z]{2,12}$/.test(String(req.query.kode || '')) ? req.query.kode : null,
        testStatus: /^\d{3}$/.test(String(req.query.status || '')) ? Number(req.query.status) : null,
        nyHemmelighet: null,
        aktivFane: 'integrasjoner',
        ...ekstra,
    });
}

const tilbake = (req, sti = '') => `${req.tenant.basePath}/admin-integrasjoner${sti}`;
const brukerId = (res) => (res.locals.session.user || {}).id || null;

router.get('/', (req, res) => visOversikt(req, res));

// ---------- API-nøkler ----------

router.post('/nokkel', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(tilbake(req));
    const navn = tekst(req.body.navn, NAVN_MAKS);
    const omfang = liste(req.body.omfang, repo.OMFANG);
    if (!navn) return res.redirect(tilbake(req, '?feil=navn'));
    if (omfang.length === 0) return res.redirect(tilbake(req, '?feil=omfang'));
    const laget = await repo.lagNokkel(req.tenant.id, { navn, omfang, lagetAv: brukerId(res) });
    if (!laget) return res.redirect(tilbake(req, '?feil=grense'));
    await aktivitet.logg(req, res, 'integrasjon.nokkelLaget', { navn });
    await visOversikt(req, res, { nyNokkel: { navn, nokkel: laget.nokkel } });
});

router.post('/nokkel/:id/slett', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(tilbake(req));
    const navn = await repo.slettNokkel(req.tenant.id, req.params.id);
    if (navn !== null) await aktivitet.logg(req, res, 'integrasjon.nokkelSlettet', { navn });
    res.redirect(tilbake(req, '?slettet=1'));
});

// ---------- Webhooks ----------

router.post('/webhook', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(tilbake(req));
    const navn = tekst(req.body.navn, NAVN_MAKS);
    const valgte = liste(req.body.hendelser, webhooks.HENDELSER);
    if (!navn) return res.redirect(tilbake(req, '?feil=navn'));
    if (valgte.length === 0) return res.redirect(tilbake(req, '?feil=hendelser'));
    const adresse = lesAdresse(req, req.body.url);
    if (adresse.feil) return res.redirect(tilbake(req, `?feil=${adresse.feil}`));
    const laget = await repo.lagWebhook(req.tenant.id, { navn, url: adresse.url, vert: adresse.vert, hendelser: valgte, lagetAv: brukerId(res) });
    if (!laget) return res.redirect(tilbake(req, '?feil=grense'));
    await aktivitet.logg(req, res, 'integrasjon.webhookLaget', { navn, vert: adresse.vert });
    await visOversikt(req, res, { nyWebhook: { id: laget.id, navn, hemmelighet: laget.hemmelighet } });
});

/** Webhooken i organisasjonen, eller 404. */
async function hentWebhook(req, res) {
    const w = await repo.finnWebhook(req.tenant.id, req.params.id);
    if (!w) visFeil(res, 404);
    return w;
}

router.get('/webhook/:id', async (req, res) => {
    const w = await hentWebhook(req, res);
    if (w) await visWebhook(req, res, w);
});

router.post('/webhook/:id/endre', async (req, res) => {
    const her = tilbake(req, `/webhook/${req.params.id}`);
    if (!sjekkCsrf(req)) return res.redirect(her);
    const w = await hentWebhook(req, res);
    if (!w) return;
    const navn = tekst(req.body.navn, NAVN_MAKS);
    const valgte = liste(req.body.hendelser, webhooks.HENDELSER);
    if (!navn) return res.redirect(`${her}?feil=navn`);
    if (valgte.length === 0) return res.redirect(`${her}?feil=hendelser`);
    // Tomt felt = behold adressen: den vises aldri igjen, så skjemaet kan ikke fylle den inn.
    let adresse = { url: null, vert: null };
    if (String(req.body.url ?? '').trim()) {
        adresse = lesAdresse(req, req.body.url);
        if (adresse.feil) return res.redirect(`${her}?feil=${adresse.feil}`);
    }
    await repo.endreWebhook(req.tenant.id, w.id, { navn, hendelser: valgte, url: adresse.url, vert: adresse.vert });
    await aktivitet.logg(req, res, 'integrasjon.webhookEndret', { navn });
    res.redirect(`${her}?lagret=1`);
});

/** Slå av eller på. På igjen etter at den ble stoppet av feil, nullstiller telleren. */
function slaa(aktiv) {
    return async (req, res) => {
        const her = tilbake(req, `/webhook/${req.params.id}`);
        if (!sjekkCsrf(req)) return res.redirect(her);
        const w = await hentWebhook(req, res);
        if (!w) return;
        await repo.settAktiv(req.tenant.id, w.id, aktiv);
        await aktivitet.logg(req, res, 'integrasjon.webhookEndret', { navn: w.navn });
        res.redirect(`${her}?lagret=1`);
    };
}
router.post('/webhook/:id/av', slaa(false));
router.post('/webhook/:id/pa', slaa(true));

router.post('/webhook/:id/test', async (req, res) => {
    const her = tilbake(req, `/webhook/${req.params.id}`);
    if (!sjekkCsrf(req)) return res.redirect(her);
    const w = await hentWebhook(req, res);
    if (!w) return;
    const utfall = await webhooks.sendTest(req.tenant.id, w.id, { slug: req.tenant.slug });
    if (!utfall) return res.redirect(her);
    const status = utfall.httpStatus ? `&status=${utfall.httpStatus}` : '';
    res.redirect(utfall.levert ? `${her}?test=levert${status}` : `${her}?test=feilet&kode=${utfall.feilkode}${status}`);
});

router.post('/webhook/:id/hemmelighet', async (req, res) => {
    const her = tilbake(req, `/webhook/${req.params.id}`);
    if (!sjekkCsrf(req)) return res.redirect(her);
    const w = await hentWebhook(req, res);
    if (!w) return;
    const hemmelighet = await repo.byttHemmelighet(req.tenant.id, w.id);
    await aktivitet.logg(req, res, 'integrasjon.webhookEndret', { navn: w.navn });
    await visWebhook(req, res, w, { nyHemmelighet: hemmelighet });
});

router.post('/webhook/:id/levering/:leveringId/igjen', async (req, res) => {
    const her = tilbake(req, `/webhook/${req.params.id}`);
    if (!sjekkCsrf(req)) return res.redirect(her);
    if (await repo.sendIgjen(req.tenant.id, req.params.id, req.params.leveringId)) webhooks.planlegg();
    res.redirect(her);
});

router.post('/webhook/:id/slett', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(tilbake(req, `/webhook/${req.params.id}`));
    const navn = await repo.slettWebhook(req.tenant.id, req.params.id);
    if (navn !== null) await aktivitet.logg(req, res, 'integrasjon.webhookSlettet', { navn });
    res.redirect(tilbake(req, '?slettet=1'));
});

module.exports = router;
