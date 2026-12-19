const { lagRouter } = require('../ruter');
const router = lagRouter();

const samtalerRepo = require('../repos/samtaler');
const usersRepo = require('../repos/users');

// En gjest (v1.109) har ingen konto og logger aldri inn: den står aldri blant personene man kan skrive til.
const erGjest = (p) => p.status === 'gjest';
const staffingRepo = require('../repos/staffingRoles');
const vedleggRepo = require('../repos/samtaleVedlegg');
const vedlegg = require('../vedlegg');
const varsling = require('../varsling');
const ws = require('../ws');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { lagChatToken } = require('../liveAuth');
const { kreverInnlogget } = require('../middleware/tenant');
const { visFeil } = require('../feilside');

/**
 * Chat mellom personer og grupper.
 *
 * Hele routeren ligger bak `kreverInnlogget` (satt der den monteres i
 * server.js) — chatten er for organisasjonens egne folk, uansett rolle. En
 * musiker som bare er «medlem» skal kunne skrive til lovsangslederen.
 *
 * Tilgangen til én bestemt samtale kommer ALLTID fra `samtaler.finn(...)`,
 * som returnerer null hvis du ikke er deltaker. Derfor går hver eneste rute
 * under her gjennom `hentMin()` først.
 */

router.use(kreverInnlogget);

/**
 * Samtalen hvis brukeren er med i den, ellers null.
 *
 * MERK: brukeren leses fra `res.locals.session.user`, ALDRI fra
 * `req.session.user`. En innlogget master-admin som besøker en kunde får sin
 * effektive bruker satt kun på res.locals (se settEffektivMasterAdminBruker i
 * middleware/tenant.js) — den ekte sesjonen står bevisst tom. Leser man feil
 * sted, krasjer hver eneste chat-side for master-admin.
 */
async function hentMin(req, res) {
    const bruker = res.locals.session.user;
    if (!bruker) return null;
    return samtalerRepo.finn(req.tenant.id, req.params.id, bruker.id);
}

// ---------- Innboks ----------

router.get('/', async (req, res) => {
    const bruker = res.locals.session.user;
    const [samtaler, personer, roller] = await Promise.all([
        samtalerRepo.hentInnboks(req.tenant.id, bruker.id),
        usersRepo.hentAlle(req.tenant.id),
        staffingRepo.hentAlle(req.tenant.id),
    ]);
    res.render('chatInnboks', {
        aktivFane: 'chat',
        csrf: sikreCsrf(req),
        samtaler,
        personer: personer.filter((p) => p.id !== bruker.id && !erGjest(p)),
        roller,
        chatToken: lagChatToken(bruker.id, req.tenant.id),
        tokenUrl: `${req.tenant.basePath}/chat/token`,
    });
});

// ---------- Opprette ----------

router.post('/direkte', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/chat`);
    const bruker = res.locals.session.user;
    const motpartId = Number(req.body.motpartId);

    // Motparten må finnes i DENNE organisasjonen. Uten dette kunne en id fra
    // skjemaet åpnet en samtale mot en bruker hos en annen kunde.
    const motpart = Number.isInteger(motpartId)
        ? await usersRepo.finn(req.tenant.id, motpartId) : null;
    if (!motpart || erGjest(motpart)) return res.redirect(`${req.tenant.basePath}/chat`);

    const id = await samtalerRepo.finnEllerOpprettDirekte(req.tenant.id, bruker.id, motpart.id);
    res.redirect(id ? `${req.tenant.basePath}/chat/${id}` : `${req.tenant.basePath}/chat`);
});

router.post('/gruppe', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/chat`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const bruker = res.locals.session.user;

    let deltakere = req.body.deltakere || [];
    if (!Array.isArray(deltakere)) deltakere = [deltakere];

    // «Lag en gruppe av alle på Lovsang» — rollen er bare et utgangspunkt for
    // hvem som legges til. Etterpå lever medlemskapet sitt eget liv, så en
    // senere endring i bemanningsrollen river ikke folk ut av samtalen.
    let fraRolleId = Number(req.body.fraRolleId) || null;
    let navn = req.body.navn;
    if (fraRolleId) {
        const roller = await staffingRepo.hentAlle(req.tenant.id);
        const rolle = roller.find((r) => r.id === fraRolleId);
        if (!rolle) {
            fraRolleId = null;
        } else {
            if (!String(navn || '').trim()) navn = rolle.navn;
            const vanlige = await usersRepo.hentVanligeRoller(req.tenant.id);
            for (const [userId, rolleIder] of Object.entries(vanlige)) {
                if (rolleIder.includes(fraRolleId)) deltakere.push(userId);
            }
        }
    }

    const id = await samtalerRepo.opprettGruppe(req.tenant.id, bruker.id, navn, deltakere, fraRolleId);
    res.redirect(id ? `${req.tenant.basePath}/chat/${id}` : tilbake);
});

// ---------- Tokenet til sanntidstilkoblingen ----------

// Tokenet varer i seks timer. Innboksen og samtalen henter nytt før hvert nytt forsøk på å koble til (v1.102.1,
// public/sanntid.js): før prøvde de det samme, utgåtte, igjen og igjen.
router.get('/token', (req, res) => {
    const bruker = res.locals.session.user;
    if (!bruker) return res.status(404).json({ ok: false });
    res.json({ ok: true, wsUrl: `/ws/chat?token=${encodeURIComponent(lagChatToken(bruker.id, req.tenant.id))}` });
});

// ---------- Én samtale ----------

router.get('/:id', async (req, res) => {
    const samtale = await hentMin(req, res);
    if (!samtale) return res.redirect(`${req.tenant.basePath}/chat`);
    const bruker = res.locals.session.user;

    const [meldinger, personer] = await Promise.all([
        samtalerRepo.hentMeldinger(req.tenant.id, samtale.id),
        usersRepo.hentAlle(req.tenant.id),
    ]);
    if (meldinger.length > 0) {
        await samtalerRepo.markerLest(samtale.id, bruker.id, meldinger[meldinger.length - 1].id);
    }
    res.render('chatSamtale', {
        aktivFane: 'chat',
        csrf: sikreCsrf(req),
        samtale,
        meldinger,
        personer: personer.filter((p) => !erGjest(p)),
        opplastingsfeil: req.query.feil || '',
        maksMb: vedlegg.MAKS_MB,
        chatToken: lagChatToken(bruker.id, req.tenant.id),
        tokenUrl: `${req.tenant.basePath}/chat/token`,
    });
});

/** Nye meldinger siden sist — reserve for når WebSocket ikke er tilgjengelig. */
router.get('/:id/meldinger', async (req, res) => {
    const samtale = await hentMin(req, res);
    if (!samtale) return res.status(403).json({ feil: 'ikke_tilgang' });
    const meldinger = await samtalerRepo.hentMeldinger(
        req.tenant.id, samtale.id, Number(req.query.etter) || 0
    );
    if (meldinger.length > 0) {
        await samtalerRepo.markerLest(samtale.id, res.locals.session.user.id, meldinger[meldinger.length - 1].id);
    }
    res.json({ meldinger, deltakere: samtale.deltakere });
});

router.post('/:id/send', async (req, res) => {
    const samtale = await hentMin(req, res);
    if (!samtale || !sjekkCsrf(req)) return res.status(403).json({ feil: 'ikke_tilgang' });
    const bruker = res.locals.session.user;

    const meldingId = await samtalerRepo.send(
        req.tenant.id, samtale.id, bruker.id, req.body.tekst, req.body.svarTilId
    );
    if (!meldingId) return res.status(400).json({ feil: 'tom' });

    const [ny] = await samtalerRepo.hentMeldinger(req.tenant.id, samtale.id, meldingId - 1, 1);
    ws.kringkastSamtale(samtale.id, { type: 'melding', melding: ny }, bruker.id);
    varsleOmNyMelding(req, samtale, bruker, req.body.tekst).catch((feil) => {
        console.error('Klarte ikke varsle om samtalemelding:', feil.message);
    });
    res.json({ melding: ny });
});

/**
 * Bjelle-varsel om en ny melding. Kjøres uten await fra send-ruten: at et
 * varsel feiler skal aldri gjøre at selve meldingen ser ut til å ha feilet.
 */
async function varsleOmNyMelding(req, samtale, bruker, tekst) {
    const mottakere = await samtalerRepo.varselMottakere(samtale.id, bruker.id);
    if (mottakere.length === 0) return;
    const personer = await usersRepo.hentAlle(req.tenant.id);
    const navn = samtale.type === 'direkte' ? bruker.navn : samtale.visningsnavn;

    // Den som er nevnt ved navn får omtale-varselet, ikke også det generelle.
    const omtalte = await varsling.varsleOmSamtaleOmtale(
        req.tenant, samtale.id, navn, bruker.id, bruker.navn, tekst,
        personer.filter((p) => mottakere.includes(p.id))
    );
    const resten = mottakere.filter((u) => !omtalte.map(Number).includes(Number(u)));
    await varsling.varsleOmSamtale(req.tenant, samtale.id, navn, bruker.id, bruker.navn, tekst, resten);
}

router.post('/:id/melding/:meldingId/rediger', async (req, res) => {
    const samtale = await hentMin(req, res);
    if (!samtale || !sjekkCsrf(req)) return res.status(403).json({ feil: 'ikke_tilgang' });
    const ok = await samtalerRepo.rediger(
        req.tenant.id, req.params.meldingId, res.locals.session.user.id, req.body.tekst
    );
    if (!ok) return res.status(400).json({ feil: 'kunne_ikke' });
    const [endret] = await samtalerRepo.hentMeldinger(
        req.tenant.id, samtale.id, Number(req.params.meldingId) - 1, 1
    );
    ws.kringkastSamtale(samtale.id, { type: 'endret', melding: endret }, res.locals.session.user.id);
    res.json({ melding: endret });
});

router.post('/:id/melding/:meldingId/slett', async (req, res) => {
    const samtale = await hentMin(req, res);
    if (!samtale || !sjekkCsrf(req)) return res.status(403).json({ feil: 'ikke_tilgang' });
    const ok = await samtalerRepo.slett(req.tenant.id, req.params.meldingId, res.locals.session.user.id);
    if (!ok) return res.status(400).json({ feil: 'kunne_ikke' });
    const [endret] = await samtalerRepo.hentMeldinger(
        req.tenant.id, samtale.id, Number(req.params.meldingId) - 1, 1
    );
    ws.kringkastSamtale(samtale.id, { type: 'endret', melding: endret }, res.locals.session.user.id);
    res.json({ melding: endret });
});

router.post('/:id/melding/:meldingId/reager', async (req, res) => {
    const samtale = await hentMin(req, res);
    if (!samtale || !sjekkCsrf(req)) return res.status(403).json({ feil: 'ikke_tilgang' });
    const traff = await samtalerRepo.reager(
        req.tenant.id, req.params.meldingId, res.locals.session.user.id, req.body.emoji
    );
    if (!traff) return res.status(400).json({ feil: 'kunne_ikke' });
    const [endret] = await samtalerRepo.hentMeldinger(
        req.tenant.id, samtale.id, Number(req.params.meldingId) - 1, 1
    );
    ws.kringkastSamtale(samtale.id, { type: 'endret', melding: endret }, res.locals.session.user.id);
    res.json({ melding: endret });
});

router.post('/:id/lest', async (req, res) => {
    // CSRF også her. Å markere som lest er en liten endring, men det ER en
    // endring — og alle de andre chat-rutene sjekker. En som er unntatt uten
    // grunn er den neste noen kopierer.
    const samtale = await hentMin(req, res);
    if (!samtale || !sjekkCsrf(req)) return res.status(403).json({ feil: 'ikke_tilgang' });
    await samtalerRepo.markerLest(samtale.id, res.locals.session.user.id, req.body.sisteId);
    // De andre skal se lesekvitteringen med én gang.
    ws.kringkastSamtale(samtale.id, {
        type: 'lest', userId: res.locals.session.user.id, sisteLestId: Number(req.body.sisteId) || 0,
    }, res.locals.session.user.id);
    res.json({ ok: true });
});

// ---------- Deltakere og innstillinger ----------

router.post('/:id/deltakere', async (req, res) => {
    const samtale = await hentMin(req, res);
    const tilbake = `${req.tenant.basePath}/chat/${req.params.id}`;
    if (!samtale || !sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/chat`);
    if (samtale.type !== 'gruppe') return res.redirect(tilbake);

    let nye = req.body.deltakere || [];
    if (!Array.isArray(nye)) nye = [nye];
    await samtalerRepo.leggTilDeltakere(req.tenant.id, samtale.id, nye);
    res.redirect(tilbake);
});

router.post('/:id/navn', async (req, res) => {
    const samtale = await hentMin(req, res);
    const tilbake = `${req.tenant.basePath}/chat/${req.params.id}`;
    if (!samtale || !sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/chat`);
    await samtalerRepo.settNavn(req.tenant.id, samtale.id, req.body.navn);
    res.redirect(tilbake);
});

router.post('/:id/varsler', async (req, res) => {
    const samtale = await hentMin(req, res);
    const tilbake = `${req.tenant.basePath}/chat/${req.params.id}`;
    if (!samtale || !sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/chat`);
    await samtalerRepo.settVarsler(samtale.id, res.locals.session.user.id, req.body.av === '1');
    res.redirect(tilbake);
});

router.post('/:id/forlat', async (req, res) => {
    const samtale = await hentMin(req, res);
    if (!samtale || !sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/chat`);
    await samtalerRepo.forlat(samtale.id, res.locals.session.user.id);
    res.redirect(`${req.tenant.basePath}/chat`);
});

// ---------- Vedlegg ----------

router.post('/:id/vedlegg', (req, res) => {
    vedlegg.upload(req, res, async (uploadFeil) => {
        const samtale = await hentMin(req, res);
        const tilbake = `${req.tenant.basePath}/chat/${req.params.id}`;
        if (!samtale || !sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/chat`);
        if (uploadFeil) return res.redirect(`${tilbake}?feil=stor`);

        if (vedlegg.valider('annet', req.file)) return res.redirect(`${tilbake}?feil=type`);

        const bruker = res.locals.session.user;
        // Meldingen først: vedleggsraden peker på den, og en fil uten melding
        // ville ikke vist noe sted.
        const meldingId = await samtalerRepo.sendRaa(
            req.tenant.id, samtale.id, bruker.id, (req.body.tekst || '').trim() || null, null
        );
        const lagretFilnavn = await vedlegg.lagreForSamtale(req.tenant.id, samtale.id, req.file);
        await vedleggRepo.opprett(req.tenant.id, {
            samtaleId: samtale.id,
            meldingId,
            opprinneligNavn: req.file.originalname,
            lagretFilnavn,
            mimetype: vedlegg.kanoniskMimetype(vedlegg.tilFilendelse(req.file.originalname)),
            storrelseBytes: req.file.size,
        });

        const [ny] = await samtalerRepo.hentMeldinger(req.tenant.id, samtale.id, meldingId - 1, 1);
        ws.kringkastSamtale(samtale.id, { type: 'melding', melding: ny }, bruker.id);
        res.redirect(tilbake);
    });
});

router.get('/:id/vedlegg/:vedleggId', async (req, res) => {
    const samtale = await hentMin(req, res);
    if (!samtale) return visFeil(res, 404, 'feilside.samtale');

    const fil = await vedleggRepo.finn(req.tenant.id, req.params.vedleggId);
    if (!fil || fil.samtale_id !== samtale.id) {
        return visFeil(res, 404, 'feilside.vedlegg');
    }

    const sti = vedlegg.stiTilSamtale(req.tenant.id, samtale.id, fil.lagret_filnavn);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'private, max-age=3600');
    res.type(fil.mimetype);
    res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(fil.opprinnelig_navn)}`);
    res.sendFile(sti, (feil) => {
        if (feil && !res.headersSent) {
            console.error(`Samtalevedlegg ${fil.id} mangler på disk: ${sti} (${feil.code || feil.message})`);
            res.set('Cache-Control', 'no-store');
            visFeil(res, 404, 'feilside.fil');
        }
    });
});

module.exports = router;
