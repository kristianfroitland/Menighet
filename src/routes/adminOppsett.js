/**
 * Oppsett: alt en menighet stiller inn om HVORDAN de bruker appen.
 *
 * Lå tidligere spredt utover funksjonssidene — visningsvalgene på en egen
 * side, søndagsskolens kolonnenavn nederst på søndagsskolesiden, og
 * besøkskategoriene nederst på besøksrapporten. Det gjorde funksjonssidene
 * til en blanding av «bruk dette» og «still inn dette», og innstillingene
 * vanskelige å finne fordi de lå der man tilfeldigvis hadde vært.
 *
 * Nå ligger de samlet her, som seksjoner. Funksjonssidene er rene.
 *
 * Tilgangen er delt: siden krever ansatt eller høyere, men hver seksjon
 * beholder sin egen regel — visningsvalgene styrer hva ALLE i menigheten
 * ser og er derfor admin-only, mens en ansatt kan navngi kolonner og
 * kategorier.
 */
const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const tenantsRepo = require('../repos/tenants');
const besokRepo = require('../repos/besokstall');
const matRepo = require('../repos/mat');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAnsattEllerHoyere } = require('../middleware/tenant');

router.use(kreverAnsattEllerHoyere);

const erAdmin = (res) => (res.locals.session.user || {}).rolle === 'admin'
    || !!res.locals.session.masterAdmin;

router.get('/', async (req, res) => {
    const kategorier = await besokRepo.hentKategorier(req.tenant.id, { inkluderArkiverte: true });
    const matMaler = await matRepo.hentMaler(req.tenant.id);
    res.render('adminOppsett', {
        kategorier,
        matMaler,
        kanEndreVisning: erAdmin(res),
        csrf: sikreCsrf(req),
        aktivFane: 'oppsett',
        lagret: req.query.lagret === '1',
        ryddet: Number(req.query.ryddet) || 0,
        feedByttet: req.query.feed === 'byttet',
    });
});

// ---------- Visning + bemanning (admin) ----------

router.post('/visning', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-oppsett`;
    if (!sjekkCsrf(req) || !erAdmin(res)) return res.redirect(tilbake);

    // Avkrysningsbokser sender kun de som er PÅ. Feltnavnene siles mot
    // VISNINGSVALG i repoet, så en oppdiktet verdi kan ikke treffe en kolonne.
    let valgte = req.body.vis || [];
    if (!Array.isArray(valgte)) valgte = [valgte];
    await tenantsRepo.settVisningsvalg(req.tenant.id, valgte);

    // Egen lagring: den endrer hvordan bemanning FUNGERER, og rydder i
    // tillegg opp i ubesvarte når den slås av.
    const { ryddet } = await tenantsRepo.settKrevSvar(req.tenant.id, !!req.body.krevSvar);
    await aktivitet.logg(req, res, 'innstillinger.oppsett');
    res.redirect(`${tilbake}?lagret=1${ryddet ? `&ryddet=${ryddet}` : ''}`);
});

// ---------- Gamle kalenderlenker (admin) ----------

// Lenker fra før 1.44 brukte menighetens felles feed_nokkel + person=<id>, og
// den som hadde én kunne bytte id og se andres vakter. Ny nøkkel slår dem av.
// Personlige lenker (users.kalender_nokkel) bruker ikke denne nøkkelen.
router.post('/bytt-feed-nokkel', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-oppsett`;
    if (!sjekkCsrf(req) || !erAdmin(res)) return res.redirect(tilbake);
    await tenantsRepo.byttFeedNokkel(req.tenant.id);
    await aktivitet.logg(req, res, 'innstillinger.kalenderlenker');
    res.redirect(`${tilbake}?feed=byttet`);
});

// ---------- Søndagsskolens kolonnenavn (admin + ansatt) ----------

router.post('/sondagsskole-etiketter', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-oppsett`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    await tenantsRepo.settSondagsskoleEtiketter(req.tenant.id, req.body);
    res.redirect(`${tilbake}?lagret=1`);
});

// ---------- Besøkskategorier (admin + ansatt) ----------

router.post('/besok-kategori', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-oppsett`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const id = Number(req.body.id);
    if (Number.isInteger(id) && id > 0) await besokRepo.endreKategori(req.tenant.id, id, req.body.navn);
    else await besokRepo.opprettKategori(req.tenant.id, req.body.navn);
    res.redirect(`${tilbake}?lagret=1`);
});

router.post('/besok-kategori/:id/slett', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-oppsett`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    // Repoet arkiverer i stedet for å slette når kategorien er i bruk.
    await besokRepo.slettKategori(req.tenant.id, Number(req.params.id));
    res.redirect(`${tilbake}?lagret=1`);
});

router.post('/besok-kategori/:id/hent-fram', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-oppsett`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    await besokRepo.settArkivert(req.tenant.id, Number(req.params.id), false);
    res.redirect(`${tilbake}?lagret=1`);
});

router.post('/besok-kategori/:id/flytt', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-oppsett`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    await besokRepo.flyttKategori(req.tenant.id, Number(req.params.id), req.body.retning);
    res.redirect(tilbake);
});

// ---------- Mat-oppgaveliste (admin + ansatt) ----------
//
// Gjenbrukbar mal som kopieres inn i HVERT NYE møte (src/routes/admin.js,
// src/repos/kalender.js#godta) — se filkommentaren i src/repos/mat.js for
// hvorfor det er en engangs-kopi og ikke en levende kobling.

router.post('/mat-oppgave', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-oppsett`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const id = Number(req.body.id);
    if (Number.isInteger(id) && id > 0) await matRepo.endreMal(req.tenant.id, id, req.body.tekst);
    else await matRepo.leggTilMal(req.tenant.id, req.body.tekst);
    res.redirect(`${tilbake}?lagret=1`);
});

router.post('/mat-oppgave/:id/slett', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-oppsett`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    await matRepo.slettMal(req.tenant.id, Number(req.params.id));
    res.redirect(`${tilbake}?lagret=1`);
});

router.post('/mat-oppgave/:id/flytt', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-oppsett`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    await matRepo.flyttMal(req.tenant.id, Number(req.params.id), req.body.retning);
    res.redirect(tilbake);
});

module.exports = router;
