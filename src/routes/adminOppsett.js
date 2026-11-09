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
const { kreverAnsattEllerHoyere, kreverModul } = require('../middleware/tenant');
const { harModul, MODULER, tekster: modulTekster } = require('../moduler');

router.use(kreverAnsattEllerHoyere);

// Seksjonene som hører til en modul (v1.63). «Visning» har både notestativ (Sanger), live
// (Kjøreplan) og ja/nei (Bemanning), og lagrer bare det organisasjonen har — se under.
router.use('/visning', kreverModul('kjoreplan', 'bemanning'));
router.use('/bytt-feed-nokkel', kreverModul('bemanning'));
router.use('/paaminnelse', kreverModul('bemanning'));
router.use('/sondagsskole-etiketter', kreverModul('sondagsskole'));
router.use('/besok-kategori', kreverModul('besok'));
router.use('/mat-oppgave', kreverModul('mat'));
router.use('/plan-utkast', kreverModul('kjoreplan'));

const erAdmin = (res) => (res.locals.session.user || {}).rolle === 'admin'
    || !!res.locals.session.masterAdmin;

router.get('/', async (req, res) => {
    const kategorier = await besokRepo.hentKategorier(req.tenant.id, { inkluderArkiverte: true });
    const matMaler = await matRepo.hentMaler(req.tenant.id);
    res.render('adminOppsett', {
        kategorier,
        matMaler,
        kanEndreVisning: erAdmin(res),
        paaminnelseValg: PAAMINNELSE_DAGER,
        moduler: modulTekster(res.locals.t),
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
    // Bare gruppene skjemaet viste, lagres: en skjult gruppe (modulen er av) ville ellers
    // blitt slått av fordi ingen av boksene kom med.
    let valgte = req.body.vis || [];
    if (!Array.isArray(valgte)) valgte = [valgte];
    const berorte = [
        ...(harModul(req.tenant, 'sanger') ? tenantsRepo.VISNINGSVALG_NOTESTATIV : []),
        ...(harModul(req.tenant, 'kjoreplan') ? tenantsRepo.VISNINGSVALG_LIVE : []),
    ];
    await tenantsRepo.settVisningsvalg(req.tenant.id, valgte, berorte);

    // Egen lagring: den endrer hvordan bemanning FUNGERER, og rydder i
    // tillegg opp i ubesvarte når den slås av.
    const { ryddet } = harModul(req.tenant, 'bemanning')
        ? await tenantsRepo.settKrevSvar(req.tenant.id, !!req.body.krevSvar)
        : { ryddet: 0 };
    await aktivitet.logg(req, res, 'innstillinger.oppsett');
    res.redirect(`${tilbake}?lagret=1${ryddet ? `&ryddet=${ryddet}` : ''}`);
});

// ---------- Funksjoner (admin, v1.63) ----------

// Organisasjonen skjuler moduler den har, men ikke bruker. Boksene sender det som er PÅ;
// det som er AV lagres. En modul master har slått av, kan ikke slås på herfra — repoet
// siler den bort, og den står ikke i det effektive settet uansett (src/moduler.js).
router.post('/moduler', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-oppsett`;
    if (!sjekkCsrf(req) || !erAdmin(res)) return res.redirect(tilbake);
    let pa = req.body.modul || [];
    if (!Array.isArray(pa)) pa = [pa];
    await tenantsRepo.settModulerAv(req.tenant.id, 'org', MODULER.filter((m) => !pa.includes(m)));
    await aktivitet.logg(req, res, 'innstillinger.moduler');
    res.redirect(`${tilbake}?lagret=1`);
});

// ---------- Påminnelser på e-post (admin) ----------

// Lå på e-postsiden til 1.65. Det samme valget gjelder fortsatt: 0 = ikke send.
const PAAMINNELSE_DAGER = [0, 1, 2, 3, 4, 5, 7, 10, 14];

router.post('/paaminnelse', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-oppsett`;
    if (!sjekkCsrf(req) || !erAdmin(res)) return res.redirect(tilbake);
    const dager = Number(req.body.paaminnelseDager);
    if (!PAAMINNELSE_DAGER.includes(dager)) return res.redirect(tilbake);
    await tenantsRepo.settPaaminnelseDager(req.tenant.id, dager);
    await aktivitet.logg(req, res, 'innstillinger.paaminnelse');
    res.redirect(`${tilbake}?lagret=1`);
});

// ---------- Kjøreplanen som utkast (admin, v1.82) ----------

// Eget skjema med én avkrysning: et samleskjema ville slått det av når det ikke var vist (se «Moduler» i CLAUDE.md).
router.post('/plan-utkast', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-oppsett`;
    if (!sjekkCsrf(req) || !erAdmin(res)) return res.redirect(tilbake);
    await tenantsRepo.settNyePlanerUtkast(req.tenant.id, req.body.utkast === '1');
    await aktivitet.logg(req, res, 'innstillinger.oppsett');
    res.redirect(`${tilbake}?lagret=1`);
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
