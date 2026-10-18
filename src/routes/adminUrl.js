const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const tenantsRepo = require('../repos/tenants');
const aapanel = require('../aapanel');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAdmin } = require('../middleware/tenant');
const { grunnUrlFraForesporsel } = require('../helpers');
const { config } = require('../config');

router.use(kreverAdmin);

function visningsData(req, ekstra) {
    return {
        feilKode: null,
        provisjon: null,
        customDomain: req.tenant.customDomain || '',
        deltUrl: `${grunnUrlFraForesporsel(req)}/t/${req.tenant.slug}/`,
        aapanelKonfigurert: aapanel.erKonfigurert(),
        csrf: sikreCsrf(req),
        aktivFane: 'url',
        ...ekstra,
    };
}

router.post('/lagre', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-url`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    // Vertsnavnet forespørselen faktisk kom inn på (pluss BASE_URL, hvis den
    // er satt) skal ALDRI kunne registreres som en tenants «eget domene» —
    // se src/repos/tenants.js#normaliserEgendomene for hele hendelsesforløpet
    // dette forsvarer mot. Bygges her, ikke i repoet, siden bare RUTEN vet
    // hvilken vert forespørselen faktisk kom inn på.
    const egneVerter = new Set([String(req.hostname || '').toLowerCase()]);
    if (config.baseUrlOverride) {
        try {
            egneVerter.add(new URL(config.baseUrlOverride).hostname.toLowerCase());
        } catch { /* ugyldig BASE_URL skal ikke stoppe lagringen — bare gi ett mindre vern */ }
    }

    let lagret;
    try {
        lagret = await tenantsRepo.settCustomDomain(req.tenant.id, req.body.customDomain, egneVerter);
    } catch (dbFeil) {
        const feilKode = dbFeil.code === 'ER_DUP_ENTRY' ? 'i-bruk' : 'generisk';
        return res.render('adminUrl', visningsData(req, { feilKode, customDomain: req.body.customDomain || '' }));
    }
    if (!lagret) {
        return res.render('adminUrl', visningsData(req, { feilKode: 'ugyldig', customDomain: req.body.customDomain || '' }));
    }
    const domene = tenantsRepo.normaliserEgendomene(req.body.customDomain, egneVerter);
    await aktivitet.logg(req, res, domene ? 'innstillinger.url' : 'innstillinger.urlFjernet', domene ? { domene } : {});
    res.redirect(tilbake);
});

// Automatisk oppsett via aaPanel — kun tilgjengelig hvis konfigurert (se
// src/aapanel.js). Kaster ALDRI ut av routen selv om aaPanel-kallet feiler
// (feil DNS, feil API-nøkkel osv.) — vises som melding i UI-et i stedet.
//
// Admin får en oversatt melding, ALDRI aaPanel-feilen selv (fra 1.51): den kan
// inneholde AAPANEL_URL — adressen til kontrollpanelet for hele serveren, ofte
// med aaPanels hemmelige inngangssti — og rå JSON-svar fra panelet. Detaljene
// går til feilloggen i master-panelet (console.error), samme lærdom som SMTP i 1.46.
router.post('/opprett-nettsted', async (req, res) => {
    if (!sjekkCsrf(req) || !aapanel.erKonfigurert() || !req.tenant.customDomain) {
        return res.redirect(`${req.tenant.basePath}/admin-url`);
    }
    let provisjon;
    try {
        await aapanel.opprettNettsted(req.tenant.customDomain);
        provisjon = { type: 'ok', melding: res.locals.t('urladm.nettstedOpprettet') };
    } catch (feil) {
        console.error(`aaPanel: klarte ikke opprette nettsted for ${req.tenant.customDomain}:`, feil.message);
        provisjon = { type: 'feil', melding: res.locals.t('urladm.nettstedFeilet') };
    }
    res.render('adminUrl', visningsData(req, { provisjon }));
});

router.post('/hent-ssl', async (req, res) => {
    if (!sjekkCsrf(req) || !aapanel.erKonfigurert() || !req.tenant.customDomain) {
        return res.redirect(`${req.tenant.basePath}/admin-url`);
    }
    let provisjon;
    try {
        await aapanel.hentSSL(req.tenant.customDomain);
        provisjon = { type: 'ok', melding: res.locals.t('urladm.sslHentet') };
    } catch (feil) {
        console.error(`aaPanel: klarte ikke hente SSL-sertifikat for ${req.tenant.customDomain}:`, feil.message);
        provisjon = { type: 'feil', melding: res.locals.t('urladm.sslFeilet') };
    }
    res.render('adminUrl', visningsData(req, { provisjon }));
});

router.get('/', (req, res) => {
    res.render('adminUrl', visningsData(req, {}));
});

module.exports = router;
