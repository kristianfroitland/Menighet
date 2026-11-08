const { lagRouter } = require('../ruter');
const router = lagRouter();

const registreringer = require('../repos/proveregistreringer');
const usersRepo = require('../repos/users');
const tenantsRepo = require('../repos/tenants');
const proveperiode = require('../proveperiode');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { config } = require('../config');
const { grunnUrlFraForesporsel } = require('../helpers');

/**
 * Lenken som starter prøveperioden (v1.73, src/proveperiode.js): `/prov/<token>` fra e-posten etter «Bestill en demo».
 * Bare på installasjonens egen adresse, som salgssiden. Tokenet (64 heks) er hele tilgangen, og kan brukes én gang.
 */
router.use((req, res, next) => (req.tenant ? next('router') : next()));

const TOKEN = /^[a-f0-9]{64}$/;

async function visSide(req, res, { feil = null } = {}) {
    const token = String(req.params.token || '');
    const reg = TOKEN.test(token) ? await registreringer.finnGyldig(token) : null;
    if (!reg) {
        const brukt = TOKEN.test(token) ? await registreringer.finnBrukt(token) : null;
        return res.status(brukt ? 200 : 404).render('prov', {
            tilstand: brukt ? 'brukt' : 'ugyldig', loggInn: brukt ? `/t/${brukt.slug}/logg-inn` : null,
        });
    }
    res.render('prov', {
        tilstand: 'klar', reg, token, feil, csrf: sikreCsrf(req),
        harKonto: !!(await proveperiode.harEgenKonto(reg.epost)),
        dager: proveperiode.PROVE_DAGER, minPassord: proveperiode.MIN_PASSORD,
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
    if (utfall.feil === 'passord') return visSide(req, res, { feil: res.locals.t('prov.feilPassord', { n: proveperiode.MIN_PASSORD }) });
    if (utfall.feil) return visSide(req, res);

    const bruker = await usersRepo.finn(utfall.tenantId, utfall.userId);
    const tenant = await tenantsRepo.hentTenantVedId(utfall.tenantId);
    req.session.user = {
        id: bruker.id, tenantId: tenant.id, rolle: bruker.rolle, navn: bruker.navn, epost: bruker.epost,
        sprak: bruker.sprak || null, tema: bruker.tema || null,
    };
    req.session.konto = bruker.konto_id ? { id: bruker.konto_id } : null;
    res.redirect(`/t/${tenant.slug}/admin`);
});

module.exports = router;
