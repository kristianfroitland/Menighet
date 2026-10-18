const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const tenantsRepo = require('../repos/tenants');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAdmin } = require('../middleware/tenant');
const { grunnUrlFraForesporsel } = require('../helpers');

router.use(kreverAdmin);

router.post('/lagre', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-sso`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    const googleAktivert = req.body.googleAktivert === 'on';
    const microsoftAktivert = req.body.microsoftAktivert === 'on';

    // Tomt hemmelig-felt betyr "behold eksisterende verdi" — vi ekkoer
    // aldri en lagret secret tilbake i skjemaet, så et tomt felt kan ikke
    // bety "brukeren vil slette den" med mindre de også skrur av bryteren.
    const googleClientSecret = (req.body.googleClientSecret || '').trim() || req.tenant.sso.google.clientSecret;
    const microsoftClientSecret = (req.body.microsoftClientSecret || '').trim() || req.tenant.sso.microsoft.clientSecret;

    await tenantsRepo.lagreSsoConfig(req.tenant.id, {
        googleAktivert,
        googleClientId: (req.body.googleClientId || '').trim(),
        googleClientSecret,
        microsoftAktivert,
        microsoftClientId: (req.body.microsoftClientId || '').trim(),
        microsoftClientSecret,
        microsoftTenant: (req.body.microsoftTenant || '').trim() || 'common',
    });
    await aktivitet.logg(req, res, 'innstillinger.sso');
    res.redirect(tilbake);
});

router.post('/allowlist/legg-til-epost', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-sso`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const epost = (req.body.epost || '').trim().toLowerCase();
    if (epost) await tenantsRepo.leggTilSsoEpost(req.tenant.id, epost);
    res.redirect(tilbake);
});

router.post('/allowlist/fjern-epost', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-sso`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    await tenantsRepo.fjernSsoEpost(req.tenant.id, req.body.id || '');
    res.redirect(tilbake);
});

router.post('/allowlist/legg-til-domene', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-sso`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const domene = (req.body.domene || '').trim().toLowerCase().replace(/^@/, '');
    if (domene) await tenantsRepo.leggTilSsoDomene(req.tenant.id, domene);
    res.redirect(tilbake);
});

router.post('/allowlist/fjern-domene', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-sso`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    await tenantsRepo.fjernSsoDomene(req.tenant.id, req.body.id || '');
    res.redirect(tilbake);
});

router.get('/', async (req, res) => {
    const allowlist = await tenantsRepo.hentSsoAllowlistMedId(req.tenant.id);
    const baseUrl = grunnUrlFraForesporsel(req);

    res.render('adminSso', {
        sso: req.tenant.sso,
        allowlist,
        redirectUri: `${baseUrl}${req.tenant.basePath}/oauth/callback`,
        csrf: sikreCsrf(req),
        aktivFane: 'sso',
    });
});

module.exports = router;
