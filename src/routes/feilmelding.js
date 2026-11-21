/**
 * /t/:slug/feilmelding (v1.70): en innlogget person melder en feil og får svar i en samtale. Havner i innboksen
 * hos MSP-admin (routes/masterInnboks.js). Bare personen og MSP-admin ser den, ikke organisasjonens admin.
 *
 * Stengt i demoene (DEMO_SPERRET): de er åpne for hvem som helst, og skal ikke kunne skrive til innboksen.
 */
const { lagRouter } = require('../ruter');
const repo = require('../repos/henvendelser');
const henvendelser = require('../henvendelser');
const { kreverInnlogget } = require('../middleware/tenant');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { innenfor } = require('../ratelimit');
const { visFeil } = require('../feilside');
const { version } = require('../../package.json');

const router = lagRouter();
const TIME = 60 * 60 * 1000;
const { tid } = henvendelser;

router.use(kreverInnlogget);

// Master-adminens skjulte support-rad er ingen person som kan få svar. Se `egenRad` i middleware/tenant.js.
router.use((req, res, next) => {
    const bruker = res.locals.session.user;
    if (bruker.erMasterAdmin && !bruker.egenRad) return visFeil(res, 403);
    next();
});

const bruker = (res) => res.locals.session.user;

async function visListe(req, res, { feil = false, status = 200, tekst = '' } = {}) {
    res.status(status).render('feilmeldinger', {
        saker: await repo.listeForBruker(req.tenant.id, bruker(res).id),
        side: henvendelser.renSide(req.query.fra || req.body?.side) || '',
        feil,
        tekst,
        tid,
        maksTekst: henvendelser.MAKS_TEKST,
        csrf: sikreCsrf(req),
    });
}

router.get('/', (req, res) => visListe(req, res));

router.post('/', async (req, res) => {
    const tekst = henvendelser.renTekst(req.body.tekst);
    if (!sjekkCsrf(req) || !tekst) return res.redirect(`${req.tenant.basePath}/feilmelding`);
    if (!await innenfor(`feilmelding:ny:${bruker(res).id}`, 10, TIME) || !await innenfor(`feilmelding:org:${req.tenant.id}`, 60, TIME)) {
        return visListe(req, res, { feil: true, status: 429, tekst });
    }
    const id = await repo.opprettFeil(req.tenant.id, bruker(res), {
        tekst,
        side: henvendelser.renSide(req.body.side),
        nettleser: String(req.get('user-agent') || '').slice(0, 300),
        versjon: version,
        sprak: res.locals.t.sprak || 'nb',
    });
    res.redirect(`${req.tenant.basePath}/feilmelding/${id}`);
});

/** Alle under har saken i req.sak: bare personens egen, ellers samme 404 som om den ikke fantes. */
router.use('/:id', async (req, res, next) => {
    req.sak = await repo.finnForBruker(req.tenant.id, bruker(res).id, req.params.id);
    if (!req.sak) return visFeil(res, 404);
    next();
});

router.get('/:id', async (req, res) => {
    res.render('feilmelding', {
        h: req.sak,
        samtale: await repo.meldinger(req.sak.id),
        feil: req.query.feil === 'mange',
        tid,
        maksTekst: henvendelser.MAKS_TEKST,
        csrf: sikreCsrf(req),
    });
});

router.get('/:id/meldinger', async (req, res) => {
    const nye = await repo.meldinger(req.sak.id, req.query.etter);
    res.json({ meldinger: nye.map((m) => ({ id: m.id, fra: m.fra, tekst: m.tekst, tid: tid(m.unix) })) });
});

router.post('/:id', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/feilmelding/${req.sak.id}`;
    const tekst = henvendelser.renTekst(req.body.tekst);
    if (!sjekkCsrf(req) || !tekst) return res.redirect(tilbake);
    if (!await innenfor(`feilmelding:svar:${bruker(res).id}`, 60, TIME)) return res.redirect(`${tilbake}?feil=mange`);
    await repo.fraKunde(req.sak.id, tekst);
    res.redirect(`${tilbake}#svar`);
});

module.exports = router;
