/**
 * /master/innboks (v1.70): henvendelser fra kontaktskjemaet og feilmeldinger fra kundene, som samtaler.
 * Montert bak kreverMasterAdmin i masterAdmin.js.
 */
const { lagRouter } = require('../ruter');
const repo = require('../repos/henvendelser');
const feilloggRepo = require('../repos/feillogg');
const henvendelser = require('../henvendelser');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { visFeil } = require('../feilside');
const { grunnUrlFraForesporsel } = require('../helpers');
const { config } = require('../config');
const proveregistreringer = require('../repos/proveregistreringer');

const router = lagRouter();
const delt = require('../delt');
const sendinger = new Map();

const grunnUrl = (req) => (config.baseUrlOverride || grunnUrlFraForesporsel(req)).replace(/\/$/, '');
const { tid } = henvendelser;

router.get('/', async (req, res) => {
    const visLukkede = req.query.vis === 'lukket';
    res.render('masterInnboks', { saker: await repo.liste(visLukkede ? 'lukket' : 'apen'), visLukkede, tid, csrf: sikreCsrf(req) });
});

/** Alle under har saken i req.sak, eller svarer 404. */
router.use('/:id', async (req, res, next) => {
    req.sak = await repo.finn(req.params.id);
    if (!req.sak) return visFeil(res, 404);
    next();
});

router.get('/:id', async (req, res) => {
    const h = req.sak;
    const samtale = await repo.meldinger(h.id);
    await repo.merkLest(h.id);
    const feil = h.type === 'feil' && h.tenant_id ? await feilloggRepo.hentForOrganisasjon(h.tenant_id, h.opprettet) : [];
    res.render('masterHenvendelse', {
        h,
        // Prøveperioden skjemaet startet (v1.73): om lenken er brukt, og organisasjonen den laget.
        prove: h.type === 'kontakt' ? await proveregistreringer.forHenvendelse(h.id) : null,
        samtale,
        tid,
        tilClaude: h.type === 'feil' ? henvendelser.tilClaude(h, samtale, feil) : null,
        maksTekst: henvendelser.MAKS_TEKST,
        csrf: sikreCsrf(req),
    });
});

router.get('/:id/meldinger', async (req, res) => {
    const nye = await repo.meldinger(req.sak.id, req.query.etter);
    if (nye.some((m) => m.fra === 'kunde')) await repo.merkLest(req.sak.id);
    res.json({ meldinger: nye.map((m) => ({ id: m.id, fra: m.fra, tekst: m.tekst, tid: tid(m.unix) })) });
});

router.post('/:id/svar', async (req, res) => {
    const tilbake = `/master/innboks/${req.sak.id}`;
    const tekst = henvendelser.renTekst(req.body.tekst);
    if (!sjekkCsrf(req) || !tekst) return res.redirect(tilbake);
    const meldingId = await repo.fraMsp(req.sak.id, tekst);
    const { sendt } = await henvendelser.sendSvar(req.sak, tekst, grunnUrl(req));
    await repo.settEpostStatus(req.sak.id, meldingId, sendt ? 'sendt' : 'feilet');
    res.redirect(`${tilbake}#svar`);
});

async function sendIgjen(req, meldingId) {
    const melding = await repo.finnSvarSomFeilet(req.sak.id, meldingId);
    if (melding) {
        const { sendt } = await henvendelser.sendSvar(req.sak, melding.tekst, grunnUrl(req), { igjen: true });
        if (sendt) await repo.settEpostStatus(req.sak.id, melding.id, 'sendt');
    }
}

router.post('/:id/melding/:meldingId/send-igjen', async (req, res) => {
    const tilbake = `/master/innboks/${req.sak.id}`;
    const meldingId = Number(req.params.meldingId);
    if (!sjekkCsrf(req) || !Number.isInteger(meldingId) || meldingId < 1) return res.redirect(tilbake);

    // Samtidige trykk i samme prosess venter på samme sending og får oppdatert status. I en annen prosess (v1.95) tar den
    // delte låsen det: den som ikke får den, sender ikke, og siden viser statusen når den andre er ferdig.
    const nokkel = `${req.sak.id}:${meldingId}`;
    let sending = sendinger.get(nokkel);
    if (!sending) {
        sending = (async () => {
            const slipp = await delt.taLaas(`innboks:send:${nokkel}`, 60000);
            if (!slipp) return;
            try { await sendIgjen(req, meldingId); } finally { await slipp(); }
        })();
        sendinger.set(nokkel, sending);
    }
    try {
        await sending;
    } finally {
        if (sendinger.get(nokkel) === sending) sendinger.delete(nokkel);
    }
    res.redirect(`${tilbake}#svar`);
});

router.post('/:id/status', async (req, res) => {
    if (sjekkCsrf(req)) await repo.settStatus(req.sak.id, req.body.status === 'lukket' ? 'lukket' : 'apen');
    res.redirect(`/master/innboks/${req.sak.id}`);
});

router.post('/:id/slett', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(`/master/innboks/${req.sak.id}`);
    await repo.slett(req.sak.id);
    res.redirect('/master/innboks');
});

module.exports = router;
