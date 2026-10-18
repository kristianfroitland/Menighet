const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const tenantsRepo = require('../repos/tenants');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAdmin } = require('../middleware/tenant');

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

router.get('/', (req, res) => {
    res.render('adminMerkevare', {
        csrf: sikreCsrf(req),
        aktivFane: 'merkevare',
        navnFeil: req.query.feil === 'navn',
    });
});

module.exports = router;
