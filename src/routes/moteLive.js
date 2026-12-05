const { lagRouter } = require('../ruter');
const router = lagRouter();

const meetingsRepo = require('../repos/meetings');
const moteNotaterRepo = require('../repos/moteNotater');
const { kreverInnlogget } = require('../middleware/tenant');
const { formaterDato, kjoreplanTypeNavn, KAMERA_TILLATT, MIKROFON_TILLATT } = require('../helpers');
const { harModul } = require('../moduler');
const { lagLiveToken } = require('../liveAuth');
const { sikreCsrf } = require('../auth');
const { visFeil } = require('../feilside');

const wsAdresse = (brukerId, moteId) => `/ws/live?id=${encodeURIComponent(moteId)}&token=${encodeURIComponent(lagLiveToken(brukerId, moteId))}`;

/**
 * Sceneklokka (v1.69): store tall for dem på scenen, fra samme sanntidskanal som live-visningen. Krever
 * innlogging, som live: skjermen logges inn én gang, og økten varer i 30 dager.
 */
router.get('/:id/scene', kreverInnlogget, async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return visFeil(res, 404, 'feilside.mote');
    const brukerId = res.locals.session.user ? res.locals.session.user.id : null;
    if (!brukerId) return visFeil(res, 403);
    res.set('Permissions-Policy', KAMERA_TILLATT);
    res.render('moteScene', {
        mote,
        formaterDato,
        wsUrl: wsAdresse(brukerId, mote.id),
        tokenUrl: `${req.tenant.basePath}/live/${mote.id}/scene/token`,
        moteUrl: `${req.tenant.basePath}/mote/${mote.id}`,
        // Møtet, eller øvelsen når den kjøres live (v1.75). Statusen over WebSocket oppdaterer den.
        moteStart: (({ dato, tid }) => `${dato}T${tid}`)(meetingsRepo.liveStart(mote)),
        liveDel: meetingsRepo.liveStart(mote).del,
        serverNaa: Date.now(),
    });
});

// Tokenet varer i seks timer. En side som står på lenger, henter nytt før den kobler til på nytt: sceneklokka (fra
// 1.69, `/scene/token`, som kontrollrommets lagrede sider fortsatt bruker), og live, notestativet og presentasjonen
// (fra 1.102.1, `/token`, public/sanntid.js). Samme tilgang som sidene: innlogget i organisasjonen.
router.get(['/:id/token', '/:id/scene/token'], kreverInnlogget, async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    const brukerId = res.locals.session.user ? res.locals.session.user.id : null;
    if (!mote || !brukerId) return res.status(404).json({ ok: false });
    res.json({ ok: true, wsUrl: wsAdresse(brukerId, mote.id) });
});

// Live-visningen er brukerbasert, ikke lenger en offentlig nøkkel-lenke —
// den viser blant annet den innloggede brukerens EGNE private notater, så
// den kan ikke være tilgjengelig uten innlogging (f.eks. på en delt
// lobbyskjerm uten personlig pålogging).
router.get('/:id', kreverInnlogget, async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) {
        return visFeil(res, 404, 'feilside.mote');
    }

    const brukerId = res.locals.session.user ? res.locals.session.user.id : null;
    if (!brukerId) {
        return visFeil(res, 403);
    }

    // Intercom (v1.81) nederst i live-visningen, så den som følger møtet, kan snakke uten å gå fra siden. Bare med kanaler,
    // og bare da åpnes mikrofonen for siden.
    // Bare kanalene personen får bruke (v1.83), og de andre til «Direkte».
    const intercom = harModul(req.tenant, 'intercom') ? await require('./intercom').forSiden(req, res) : { kanaler: [], personer: [] };
    const intercomKanaler = intercom.kanaler;
    if (intercomKanaler.length) res.set('Permissions-Policy', MIKROFON_TILLATT);

    const token = lagLiveToken(brukerId, mote.id);
    // De private notatene per punkt hentes IKKE her lenger — listen bygges nå
    // fra WebSocket-meldingen (se byggStatus i src/ws.js), som har dem med.
    const mittMoteNotat = await moteNotaterRepo.hent(brukerId, mote.id);
    res.render('moteLive', {
        mote,
        formaterDato,
        kjoreplanTypeNavn,
        wsUrl: `/ws/live?id=${encodeURIComponent(mote.id)}&token=${encodeURIComponent(token)}`,
        tokenUrl: `${req.tenant.basePath}/live/${mote.id}/token`,
        notatUrl: `${req.tenant.basePath}/mote/${mote.id}/notat`,
        moteNotatUrl: `${req.tenant.basePath}/mote/${mote.id}/mote-notat`,
        moteUrl: `${req.tenant.basePath}/mote/${mote.id}`,
        mittMoteNotat,
        // Planlagt starttidspunkt, brukt av live-visningen til å regne ut
        // forventet slutt og om møtet ligger foran eller på overtid.
        // Møtet, eller øvelsen når den kjøres live (v1.75). Statusen over WebSocket oppdaterer den.
        moteStart: (({ dato, tid }) => `${dato}T${tid}`)(meetingsRepo.liveStart(mote)),
        liveDel: meetingsRepo.liveStart(mote).del,
        csrf: sikreCsrf(req),
        intercomKanaler,
        intercomPersoner: intercom.personer,
    });
});

module.exports = router;
