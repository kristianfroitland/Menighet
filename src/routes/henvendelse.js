/**
 * /henvendelse/<token> (v1.70): kunden fra kontaktskjemaet leser samtalen og svarer, uten konto. Lenken står i
 * e-posten med svaret fra MSP-admin, og er hele tilgangen, så den skal ikke i søkemotorer eller hurtigbuffer.
 * Bare på installasjonens egen adresse, som salgssiden (se routes/salg.js).
 */
const { lagRouter } = require('../ruter');
const repo = require('../repos/henvendelser');
const henvendelser = require('../henvendelser');
const { innenfor } = require('../ratelimit');
const { visFeil } = require('../feilside');
const { lagOversetter } = require('../i18n');

const router = lagRouter();
const TIME = 60 * 60 * 1000;
const { tid } = henvendelser;

router.use('/:token', async (req, res, next) => {
    if (req.tenant) return next('router');
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
    req.sak = await repo.finnVedToken(req.params.token);
    if (!req.sak) return visFeil(res, 404);
    next();
});

async function vis(req, res, { feil = false, status = 200, tekst = '' } = {}) {
    res.status(status).render('henvendelseKunde', {
        t: lagOversetter(req.sak.sprak),
        h: req.sak,
        samtale: await repo.meldinger(req.sak.id),
        adresse: `/henvendelse/${req.sak.token}`,
        feil,
        tekst,
        tid,
        maksTekst: henvendelser.MAKS_TEKST,
    });
}

router.get('/:token', (req, res) => vis(req, res));

router.get('/:token/meldinger', async (req, res) => {
    const nye = await repo.meldinger(req.sak.id, req.query.etter);
    res.json({ meldinger: nye.map((m) => ({ id: m.id, fra: m.fra, tekst: m.tekst, tid: tid(m.unix) })) });
});

// Ingen CSRF: det er ingen økt å misbruke, og den som kan poste hit, kjenner allerede lenken.
router.post('/:token', async (req, res) => {
    const tekst = henvendelser.renTekst(req.body.tekst);
    if (!tekst) return res.redirect(`/henvendelse/${req.sak.token}`);
    if (!await innenfor(`henvendelse:sak:${req.sak.id}`, 20, TIME) || !await innenfor(`henvendelse:ip:${req.ip || 'ukjent'}`, 30, TIME)) {
        return vis(req, res, { feil: true, status: 429, tekst });
    }
    await repo.fraKunde(req.sak.id, tekst);
    res.redirect(`/henvendelse/${req.sak.token}#svar`);
});

module.exports = router;
