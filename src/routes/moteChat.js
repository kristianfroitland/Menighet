const { lagRouter } = require('../ruter');
const router = lagRouter({ mergeParams: true });

const meetingsRepo = require('../repos/meetings');
const chatRepo = require('../repos/moteChat');
const tenantsRepo = require('../repos/tenants');
const varsling = require('../varsling');
const usersRepo = require('../repos/users');
const { kreverInnlogget } = require('../middleware/tenant');
const { sjekkCsrf } = require('../auth');
const { innenfor } = require('../ratelimit');

router.use(kreverInnlogget);

// Nok til en livlig samtale under et møte, lite nok til at ingen kan fylle
// databasen eller andres varsler på et blunk.
const MELDINGER_PER_MINUTT = 20;

function egenBruker(res) {
    return (res.locals.session && res.locals.session.user) || null;
}

/**
 * Alle med tilgang til møtet kan lese og skrive. Chatten er hele teamets
 * samtale om møtet — den samme flokken som i dag ligger i Messenger-tråden.
 */
async function hentMoteEllerNull(req) {
    return meetingsRepo.finn(req.tenant.id, req.params.moteId);
}

/** Nye meldinger siden `etter`. Klienten poller denne. */
router.get('/meldinger', async (req, res) => {
    const mote = await hentMoteEllerNull(req);
    if (!mote) return res.status(404).json({ ok: false });
    const bruker = egenBruker(res);

    const meldinger = await chatRepo.hentMeldinger(req.tenant.id, mote.id, req.query.etter || 0);
    if (meldinger.length > 0 && bruker) {
        await chatRepo.markerLest(bruker.id, mote.id, meldinger[meldinger.length - 1].id);
    }
    res.json({
        ok: true,
        meldinger: meldinger.map((m) => ({
            id: m.id,
            tekst: m.tekst,
            avsender: m.avsender || 'Slettet bruker',
            egen: bruker ? m.user_id === bruker.id : false,
            tid: m.opprettet,
        })),
    });
});

router.post('/send', async (req, res) => {
    const mote = await hentMoteEllerNull(req);
    if (!mote) return res.status(404).json({ ok: false });
    if (!sjekkCsrf(req)) return res.status(403).json({ ok: false });

    const bruker = egenBruker(res);
    if (!bruker) return res.status(403).json({ ok: false });

    if (!await innenfor(`chat:${bruker.id}`, MELDINGER_PER_MINUTT, 60000)) {
        return res.status(429).json({ ok: false, feil: 'for_mange_forsok' });
    }

    const sendt = await chatRepo.send(req.tenant.id, mote.id, bruker.id, req.body.tekst);
    if (!sendt) return res.json({ ok: true, meldinger: [] });

    // Egen melding regnes som lest av avsenderen selv.
    await chatRepo.markerLest(bruker.id, mote.id, sendt.id);

    // Varsling skal aldri kunne velte selve meldingen — den er allerede lagret.
    try {
        const tenant = req.tenant.basePath !== undefined ? req.tenant : await tenantsRepo.hentTenantVedId(req.tenant.id);
        // Gjester (v1.109) kan ikke nevnes: de leser aldri chatten.
        const personer = (await usersRepo.hentAlle(req.tenant.id)).filter((p) => p.status !== 'gjest');

        // Er du @-nevnt, skal du få vite det selv om samtalen allerede har et
        // ulest varsel liggende — en direkte tagg er en henvendelse til DEG,
        // ikke bare aktivitet i tråden. Derfor eget varsel først, og de
        // nevnte holdes utenfor det generelle chatvarselet.
        const omtalte = await varsling.varsleOmChatOmtale(
            tenant, mote, bruker.id, bruker.navn || 'Noen', sendt.tekst, personer
        );

        const mottakere = (await chatRepo.hentDeltakere(mote.id, bruker.id))
            .filter((id) => !omtalte.includes(id));
        if (mottakere.length > 0) {
            await varsling.varsleOmChat(tenant, mote, bruker.id, bruker.navn || 'Noen', sendt.tekst, mottakere);
        }
    } catch (feil) {
        console.error('Klarte ikke varsle om chatmelding:', feil.message);
    }

    res.json({ ok: true, id: sendt.id });
});

module.exports = router;
