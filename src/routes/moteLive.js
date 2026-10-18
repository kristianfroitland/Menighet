const { lagRouter } = require('../ruter');
const router = lagRouter();

const meetingsRepo = require('../repos/meetings');
const moteNotaterRepo = require('../repos/moteNotater');
const { kreverInnlogget } = require('../middleware/tenant');
const { formaterDato, kjoreplanTypeNavn } = require('../helpers');
const { lagLiveToken } = require('../liveAuth');
const { sikreCsrf } = require('../auth');
const { visFeil } = require('../feilside');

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

    const token = lagLiveToken(brukerId, mote.id);
    // De private notatene per punkt hentes IKKE her lenger — listen bygges nå
    // fra WebSocket-meldingen (se byggStatus i src/ws.js), som har dem med.
    const mittMoteNotat = await moteNotaterRepo.hent(brukerId, mote.id);
    res.render('moteLive', {
        mote,
        formaterDato,
        kjoreplanTypeNavn,
        wsUrl: `/ws/live?id=${encodeURIComponent(mote.id)}&token=${encodeURIComponent(token)}`,
        notatUrl: `${req.tenant.basePath}/mote/${mote.id}/notat`,
        moteNotatUrl: `${req.tenant.basePath}/mote/${mote.id}/mote-notat`,
        moteUrl: `${req.tenant.basePath}/mote/${mote.id}`,
        mittMoteNotat,
        // Planlagt starttidspunkt, brukt av live-visningen til å regne ut
        // forventet slutt og om møtet ligger foran eller på overtid.
        moteStart: `${mote.dato}T${mote.tid}`,
        csrf: sikreCsrf(req),
    });
});

module.exports = router;
