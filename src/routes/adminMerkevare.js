const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const tenantsRepo = require('../repos/tenants');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAdmin, kreverModul } = require('../middleware/tenant');
const vedlegg = require('../vedlegg');
const planbilder = require('../planbilder');
const { visFeil } = require('../feilside');

router.use(kreverAdmin);

router.post('/lagre', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-merkevare`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    // Visningsnavnet først (v1.52): er det tomt, lagres ingenting — heller ikke logoen.
    const navnOk = await tenantsRepo.lagreVisningsnavn(req.tenant.id, {
        siteNavn: req.body.siteNavn,
        siteUndertekst: req.body.siteUndertekst,
    });
    if (!navnOk) return res.redirect(`${tilbake}?feil=navn`);

    await tenantsRepo.lagreMerkevare(req.tenant.id, {
        logoUrl: (req.body.logoUrl || '').trim(),
        logoUrlNegativ: (req.body.logoUrlNegativ || '').trim(),
        fargePrimaer: (req.body.fargePrimaer || '').trim(),
        fargeAksent: (req.body.fargeAksent || '').trim(),
    });
    await aktivitet.logg(req, res, 'innstillinger.merkevare');
    res.redirect(tilbake);
});

// Toppbilde og logo på alle planene (v1.67). Et møte kan ha egne, som går foran. Se src/planbilder.js.
router.use('/bilde', kreverModul('kjoreplan'));
router.use('/bilde-visning', kreverModul('kjoreplan'));

// Hva som skjules under toppbildet (v1.71). Gjelder alle møtene, så sant møtet ikke har valgt selv.
router.post('/bilde-visning', async (req, res) => {
    if (sjekkCsrf(req)) await tenantsRepo.settPlanSkjul(req.tenant.id, planbilder.lesSkjul(req.body.skjul));
    res.redirect(`${req.tenant.basePath}/admin-merkevare#planbilder`);
});

const BILDE_FELT = { toppbilde: 'planToppbilde', logo: 'planLogo' };

router.get('/bilde/:type', (req, res) => {
    const fil = planbilder.gyldigType(req.params.type) ? req.tenant.settings[BILDE_FELT[req.params.type]] : null;
    if (!fil) return visFeil(res, 404, 'feilside.vedlegg');
    planbilder.sendBilde(res, req.tenant.id, fil);
});

router.post('/bilde/:type', (req, res, next) => {
    vedlegg.upload(req, res, (feil) => {
        if (!feil) return next();
        res.redirect(`${req.tenant.basePath}/admin-merkevare?bildeFeil=${vedlegg.opplastingsfeil(feil)}#planbilder`);
    });
}, async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-merkevare`;
    if (!sjekkCsrf(req) || !planbilder.gyldigType(req.params.type)) return res.redirect(tilbake);
    const feilkode = planbilder.sjekk(req.file);
    if (feilkode) return res.redirect(`${tilbake}?bildeFeil=${feilkode}#planbilder`);

    const gammel = req.tenant.settings[BILDE_FELT[req.params.type]];
    await tenantsRepo.settPlanbilde(req.tenant.id, req.params.type, await vedlegg.lagrePlanbilde(req.tenant.id, req.file));
    if (gammel) await vedlegg.slettPlanbilde(req.tenant.id, gammel);
    await aktivitet.logg(req, res, 'innstillinger.merkevare');
    res.redirect(`${tilbake}#planbilder`);
});

router.post('/bilde/:type/fjern', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-merkevare`;
    if (!sjekkCsrf(req) || !planbilder.gyldigType(req.params.type)) return res.redirect(tilbake);
    const gammel = req.tenant.settings[BILDE_FELT[req.params.type]];
    await tenantsRepo.settPlanbilde(req.tenant.id, req.params.type, null);
    if (gammel) await vedlegg.slettPlanbilde(req.tenant.id, gammel);
    await aktivitet.logg(req, res, 'innstillinger.merkevare');
    res.redirect(`${tilbake}#planbilder`);
});

router.get('/', (req, res) => {
    res.render('adminMerkevare', {
        planbilder,
        visteBilder: planbilder.adresser(`${req.tenant.basePath}/admin-merkevare/bilde`, planbilder.hvilke(req.tenant, null)),
        skjulValg: planbilder.valgteSkjul(req.tenant, null),
        bildeFeil: vedlegg.feilkode(req.query.bildeFeil),
        csrf: sikreCsrf(req),
        aktivFane: 'merkevare',
        navnFeil: req.query.feil === 'navn',
    });
});

module.exports = router;
