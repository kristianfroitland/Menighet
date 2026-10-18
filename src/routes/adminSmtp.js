const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const tenantsRepo = require('../repos/tenants');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAdmin } = require('../middleware/tenant');
const { sendTest, smtpMaal } = require('../mailer');

router.use(kreverAdmin);

// Kodene malen kjenner. Alt annet i ?testFeil= vises som «ukjent» — ellers
// kunne hvem som helst lage en lenke som viste vilkårlig tekst som «feil».
const FEILKODER = ['port', 'intern', 'vert', 'kontakt', 'innlogging', 'tls', 'mottaker', 'formange'];

// «Send test-e-post» kobler til en adresse kunden har valgt. Selv med porter
// og interne adresser sperret skal den ikke kunne brukes til å banke på
// andres e-posttjenere i ett kjør. I minnet, per organisasjon (appen er én
// prosess); nullstilles ved omstart, og det er greit for dette formålet.
const TEST_MAKS = 10;
const TEST_VINDU_MS = 10 * 60 * 1000;
const testLogg = new Map();
function forMangeTester(tenantId) {
    const naa = Date.now();
    const nylige = (testLogg.get(tenantId) || []).filter((t) => naa - t < TEST_VINDU_MS);
    if (nylige.length >= TEST_MAKS) {
        testLogg.set(tenantId, nylige);
        return true;
    }
    nylige.push(naa);
    testLogg.set(tenantId, nylige);
    return false;
}

router.post('/lagre', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-smtp`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    // Tomt passord-felt betyr "behold eksisterende verdi" — samme mønster
    // som SSO client secret, vi ekkoer aldri en lagret verdi tilbake i skjemaet.
    const passord = (req.body.passord || '').trim() || req.tenant.smtp.passord;
    const host = (req.body.host || '').trim();
    const port = Number(req.body.port) || null;

    // Port og intern adresse sjekkes også her, så admin får beskjed med én
    // gang — men den egentlige sperren ligger i mailer.js, ved hver sending.
    if (host) {
        try {
            await smtpMaal({ host, port, sikker: req.body.sikker === 'on' });
        } catch (feil) {
            if (feil.kode === 'port' || feil.kode === 'intern') return res.redirect(`${tilbake}?feil=${feil.kode}`);
            // Fant ikke navnet i DNS akkurat nå: lagre likevel, testen sier fra.
        }
    }

    // Påminnelsen sendes på e-post, så innstillingen hører hjemme her,
    // sammen med resten av e-postoppsettet.
    const dager = parseInt(req.body.paaminnelseDager, 10);
    await tenantsRepo.settPaaminnelseDager(req.tenant.id, Number.isInteger(dager) && dager >= 0 && dager <= 30 ? dager : 0);

    await tenantsRepo.lagreSmtpConfig(req.tenant.id, {
        aktivert: req.body.aktivert === 'on',
        host,
        port,
        sikker: req.body.sikker === 'on',
        brukernavn: (req.body.brukernavn || '').trim(),
        passord,
        fraEpost: (req.body.fraEpost || '').trim(),
        fraNavn: (req.body.fraNavn || '').trim(),
    });
    await aktivitet.logg(req, res, 'innstillinger.smtp');
    res.redirect(tilbake);
});

router.post('/test', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-smtp`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const tilEpost = (req.body.testEpost || '').trim();
    if (!tilEpost) return res.redirect(tilbake);

    if (forMangeTester(req.tenant.id)) return res.redirect(`${tilbake}?testResultat=feil&testFeil=formange`);

    const { sendt, kode } = await sendTest(req.tenant, tilEpost, res.locals.t);
    res.redirect(`${tilbake}?${sendt ? 'testResultat=ok' : `testResultat=feil&testFeil=${kode}`}`);
});

router.get('/', (req, res) => {
    res.render('adminSmtp', {
        smtp: req.tenant.smtp,
        testResultat: req.query.testResultat || null,
        testFeil: FEILKODER.includes(req.query.testFeil) ? req.query.testFeil : 'ukjent',
        lagreFeil: ['port', 'intern'].includes(req.query.feil) ? req.query.feil : null,
        csrf: sikreCsrf(req),
        aktivFane: 'smtp',
    });
});

module.exports = router;
