const { passordMerke } = require('../oktSikkerhet');
const { lagRouter } = require('../ruter');
const router = lagRouter();

const registreringer = require('../repos/proveregistreringer');
const usersRepo = require('../repos/users');
const tenantsRepo = require('../repos/tenants');
const proveperiode = require('../proveperiode');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { config } = require('../config');
const { grunnUrlFraForesporsel } = require('../helpers');
const { lagOversetter } = require('../i18n');
const juss = require('../juss');

/**
 * Lenken som starter prøveperioden (v1.73, src/proveperiode.js): `/prov/<token>` fra e-posten etter «Bestill en demo».
 * Bare på installasjonens egen adresse, som salgssiden. Tokenet (64 heks) er hele tilgangen, og kan brukes én gang.
 */
router.use((req, res, next) => (req.tenant ? next('router') : next()));

const TOKEN = /^[a-f0-9]{64}$/;

/**
 * Sidens språk (v1.85): registreringens (skjemaet på salgssiden var norsk eller engelsk, og e-posten gikk på det språket).
 * Uten registrering samme regel som salgssiden: norsk når nettleseren foretrekker det, ellers engelsk. Før var siden alltid norsk.
 */
function brukSprak(req, res, reg) {
    const best = req.acceptsLanguages('en', 'nb', 'nn', 'no');
    const sprak = reg && reg.sprak ? reg.sprak : best && best !== 'en' ? 'nb' : 'en';
    res.locals.t = lagOversetter(sprak === 'nb' ? 'nb' : 'en');
    res.locals.valgtSprak = res.locals.t.sprak;
}

async function visSide(req, res, { feilKode = null } = {}) {
    const token = String(req.params.token || '');
    const reg = TOKEN.test(token) ? await registreringer.finnGyldig(token) : null;
    if (!reg) {
        const brukt = TOKEN.test(token) ? await registreringer.finnBrukt(token) : null;
        // Også en lenke som har gått ut eller er midt i å bli brukt (tre samtidige), har en registrering med et språk.
        brukSprak(req, res, brukt || { sprak: await registreringer.sprakFor(token) });
        return res.status(brukt ? 200 : 404).render('prov', {
            tilstand: brukt ? 'brukt' : 'ugyldig', loggInn: brukt ? `/t/${brukt.slug}/logg-inn` : null,
        });
    }
    brukSprak(req, res, reg);
    const feil = feilKode === 'passord' ? res.locals.t('prov.feilPassord', { n: proveperiode.MIN_PASSORD }) : null;
    res.render('prov', {
        tilstand: 'klar', reg, token, feil, csrf: sikreCsrf(req),
        harKonto: !!(await proveperiode.harEgenKonto(reg.epost)),
        dager: proveperiode.PROVE_DAGER, minPassord: proveperiode.MIN_PASSORD,
        // Vilkårene og databehandleravtalen (v1.90): starten er et ja til dem, og det føres på organisasjonen
        // (proveperiode.start). Null til begge er publisert, og da står det ingenting om dem på siden.
        aksept: juss.forAksept(res.locals.t.sprak),
    });
}

router.get('/:token', (req, res) => visSide(req, res));

router.post('/:token', async (req, res) => {
    const token = String(req.params.token || '');
    if (!TOKEN.test(token) || !sjekkCsrf(req)) return visSide(req, res);
    // Kalenderdomenet står i UID-ene i kalenderfeeden; installasjonens eget navn er godt nok til en prøveperiode.
    const kalenderDomene = new URL(config.baseUrlOverride || grunnUrlFraForesporsel(req)).hostname;
    const utfall = await proveperiode.start(token, {
        passord: req.body.passord || '', passordIgjen: req.body.passordIgjen || '', kalenderDomene,
    });
    if (utfall.feil === 'passord') return visSide(req, res, { feilKode: 'passord' });
    if (utfall.feil) return visSide(req, res);

    const bruker = await usersRepo.finn(utfall.tenantId, utfall.userId);
    const tenant = await tenantsRepo.hentTenantVedId(utfall.tenantId);
    req.session.user = {
        passordMerke: passordMerke(bruker),
        id: bruker.id, tenantId: tenant.id, rolle: bruker.rolle, navn: bruker.navn, epost: bruker.epost,
        sprak: bruker.sprak || null, tema: bruker.tema || null,
    };
    req.session.konto = bruker.konto_id ? { id: bruker.konto_id, passordMerke: passordMerke(bruker) } : null;
    // Besøksstatistikken (v1.102): en prøveperiode som er startet. Ingenting om hvem.
    require('../besok').registrer(req, 'prove');
    res.redirect(`/t/${tenant.slug}/admin`);
});

module.exports = router;
