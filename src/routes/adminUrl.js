const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const tenantsRepo = require('../repos/tenants');
const aapanel = require('../aapanel');
const nodedash = require('../nodedash');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAdmin } = require('../middleware/tenant');
const { grunnUrlFraForesporsel } = require('../helpers');
const { config } = require('../config');

router.use(kreverAdmin);

// Nodedash (se src/nodedash.js): hvor langt er egendomenet kommet?
// 'ok' = koblet til med SSL, 'venter' = koblet til, sertifikatet hentes,
// 'ikke' = ikke koblet til, null = ukjent eller Nodedash ikke i bruk.
async function domeneStatus(domene) {
    if (!domene || !nodedash.erKonfigurert()) return null;
    try {
        const { domains = [] } = await nodedash.status();
        const d = domains.find((x) => x.domain === domene);
        return d ? (d.ssl ? 'ok' : 'venter') : 'ikke';
    } catch (feil) {
        console.error('Nodedash: klarte ikke hente status for egendomenet:', feil.message);
        return null;
    }
}

// Koble domenet til i Nodedash. Admin får en oversatt melding, aldri
// Nodedash-feilen selv (den kan nevne adresser og IP-er) — den går til feilloggen.
async function kobleTil(res, domene) {
    try {
        await nodedash.leggTil(domene);
        return { type: 'ok', melding: res.locals.t('urladm.tilkoblet') };
    } catch (feil) {
        console.error(`Nodedash: klarte ikke koble til ${domene}:`, feil.message);
        const nokkel = feil.status === 422 ? 'urladm.dnsIkkeKlar' : feil.status === 429 ? 'urladm.forMangeEndringer' : 'urladm.kobleTilFeilet';
        return { type: 'feil', melding: res.locals.t(nokkel) };
    }
}

async function visningsData(req, ekstra = {}) {
    const customDomain = ekstra.customDomain ?? (req.tenant.customDomain || '');
    return {
        feilKode: null,
        provisjon: null,
        customDomain,
        deltUrl: `${grunnUrlFraForesporsel(req)}/t/${req.tenant.slug}/`,
        // Nodedash erstatter aaPanel-knappene når begge er satt opp
        aapanelKonfigurert: aapanel.erKonfigurert() && !nodedash.erKonfigurert(),
        nodedashKonfigurert: nodedash.erKonfigurert(),
        domeneStatus: ekstra.feilKode ? null : await domeneStatus(customDomain),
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
    // De gamle adressene (v1.59) er fortsatt installasjonens egne.
    for (const vert of config.gamleDomener) egneVerter.add(vert);

    let lagret;
    try {
        lagret = await tenantsRepo.settCustomDomain(req.tenant.id, req.body.customDomain, egneVerter);
    } catch (dbFeil) {
        const feilKode = dbFeil.code === 'ER_DUP_ENTRY' ? 'i-bruk' : 'generisk';
        return res.render('adminUrl', await visningsData(req, { feilKode, customDomain: req.body.customDomain || '' }));
    }
    if (!lagret) {
        return res.render('adminUrl', await visningsData(req, { feilKode: 'ugyldig', customDomain: req.body.customDomain || '' }));
    }
    const domene = tenantsRepo.normaliserEgendomene(req.body.customDomain, egneVerter);
    await aktivitet.logg(req, res, domene ? 'innstillinger.url' : 'innstillinger.urlFjernet', domene ? { domene } : {});

    // Med Nodedash kobles domenet til (og et gammelt fjernes) med en gang.
    // Lagringen over står uansett; går tilkoblingen ikke, vises det her og
    // admin kan prøve igjen med «Koble til domenet».
    if (nodedash.erKonfigurert()) {
        const gammelt = req.tenant.customDomain || null;
        if (gammelt && gammelt !== domene) {
            // 403 = et domene Nodedash-admin la til selv, ikke appen — det står
            await nodedash.fjern(gammelt).catch((feil) => {
                if (feil.status !== 403) console.error(`Nodedash: klarte ikke fjerne ${gammelt}:`, feil.message);
            });
        }
        if (domene) {
            const provisjon = await kobleTil(res, domene);
            return res.render('adminUrl', await visningsData(req, { provisjon, customDomain: domene }));
        }
    }
    res.redirect(tilbake);
});

router.post('/koble-til', async (req, res) => {
    if (!sjekkCsrf(req) || !nodedash.erKonfigurert() || !req.tenant.customDomain) {
        return res.redirect(`${req.tenant.basePath}/admin-url`);
    }
    const provisjon = await kobleTil(res, req.tenant.customDomain);
    res.render('adminUrl', await visningsData(req, { provisjon }));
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
    res.render('adminUrl', await visningsData(req, { provisjon }));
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
    res.render('adminUrl', await visningsData(req, { provisjon }));
});

router.get('/', async (req, res) => {
    res.render('adminUrl', await visningsData(req, {}));
});

module.exports = router;
