const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const meetingsRepo = require('../repos/meetings');
const staffingRolesRepo = require('../repos/staffingRoles');
const usersRepo = require('../repos/users');
const vedleggRepo = require('../repos/kjoreplanVedlegg');
const vedlegg = require('../vedlegg');
const { sjekkliste } = require('../oppsettsjekk');
const kalenderRepo = require('../repos/kalender');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAnsattEllerHoyere, kreverMoteRedigering, kreverModul } = require('../middleware/tenant');
const { formaterDato, gyldigDato, iDag } = require('../helpers');
const utilgjengelighetRepo = require('../repos/utilgjengelighet');
const bemanning = require('../bemanning');
const matRepo = require('../repos/mat');
const varsling = require('../varsling');
const serierRepo = require('../repos/moteserier');
const malerRepo = require('../repos/kjoreplanMaler');
const { lesMonster, beskrivMonster, erDato } = require('../moteserie');

const GYLDIG_TID = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Rydder unna alle vedleggsfiler på disk for et helt møte, FØR selve møtet
 * slettes. FK-cascaden (meetings -> kjoreplan_items -> kjoreplan_vedlegg)
 * rydder opp i databasen av seg selv, men den rører aldri filsystemet —
 * uten dette ville et slettet møte med akkordark/lydfiler latt dem ligge
 * igjen på disk for alltid, uten at noe i appen lenger vet de finnes.
 */
async function slettVedleggsfilerForMote(tenantId, mote) {
    if (!mote) return;
    for (const fil of [mote.planToppbilde, mote.planLogo]) {
        if (fil) await vedlegg.slettPlanbilde(tenantId, fil);
    }
    const punktIder = meetingsRepo.allePunkter(mote).map((p) => p.id);
    if (punktIder.length === 0) return;
    const vedleggPerPunkt = await vedleggRepo.hentForPunkter(tenantId, punktIder);
    for (const punktId of punktIder) {
        for (const fil of vedleggPerPunkt[punktId] || []) {
            await vedlegg.slettFraDisk(tenantId, punktId, fil.lagret_filnavn);
        }
    }
}

// Møteleder får se listen (for å navigere inn i et møte), men ikke
// opprette/slette møter — det krever admin/ansatt, se de to rutene under.
router.use(kreverMoteRedigering);
// Bemanningsmatrisen hører til Bemanning (v1.63); resten av møtelista til møtet selv.
router.use('/matrise', kreverModul('bemanning'));

router.post('/nytt-mote', kreverAnsattEllerHoyere, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/admin`);

    const dato = (req.body.dato || '').trim();
    const tid = (req.body.tid || '').trim();
    const tittel = (req.body.tittel || '').trim();
    const notat = (req.body.notat || '').trim();
    if (!dato || !tid) {
        return res.redirect(`${req.tenant.basePath}/admin`);
    }
    // Gjentas: en serie i stedet for ett møte. Møtene lages med én gang, et
    // halvår fram — se src/repos/moteserier.js.
    const gjentas = String(req.body.gjentas || 'nei');
    // Ett møte: som i møteredigeringen avviser MariaDB en ugyldig dato med en 500, og gjør
    // «99-03-15» stille om til 1999. En serie sjekker sine egne felt i lesMonster under.
    if (gjentas === 'nei' && !gyldigDato(dato)) return res.redirect(`${req.tenant.basePath}/admin?seriefeil=motedato`);
    if (gjentas === 'nei' && !GYLDIG_TID.test(tid)) return res.redirect(`${req.tenant.basePath}/admin?seriefeil=tid`);
    if (gjentas !== 'nei') {
        const { feil, serie } = lesMonster({ gjentas, startDato: dato, sluttDato: String(req.body.sluttDato || '').trim() });
        if (feil || !GYLDIG_TID.test(tid)) {
            return res.redirect(`${req.tenant.basePath}/admin?seriefeil=${feil || 'tid'}`);
        }
        const serieId = await serierRepo.opprett(req.tenant.id, {
            ...serie, tittel, tid, notat, kjoreplanMalId: Number(req.body.kjoreplanMalId) || null,
        }, (res.locals.session.user || {}).id);
        const nye = await serierRepo.fyllFram(req.tenant.id, serieId);
        await aktivitet.logg(req, res, 'serie.opprettet', { tittel, antall: nye.length });
        return res.redirect(`${req.tenant.basePath}/admin?serieLaget=${nye.length}`);
    }

    const id = await meetingsRepo.opprett(req.tenant.id, { dato, tid, tittel, notat });
    await aktivitet.logg(req, res, 'mote.opprettet', { mote: aktivitet.moteVerdi({ tittel, dato }) });
    // Kopierer organisasjonens mat-oppgaveliste inn i det nye møtet (no-op
    // uten en mal satt opp). Se src/repos/mat.js for hvorfor dette er en
    // engangs-kopi og ikke en levende kobling til malen.
    await matRepo.kopierMalTilMote(req.tenant.id, id);

    if (notat) {
        await varsling.varsleOmOmtaler(req.tenant, { id, dato, tittel }, res.locals.session.user.id, {
            nyTekst: notat,
            gammelTekst: '',
            personer: await usersRepo.hentAlle(req.tenant.id),
            hvor: 'beskrivelse',
        });
    }
    res.redirect(`${req.tenant.basePath}/mote/${id}/rediger`);
});

router.post('/slett-mote', kreverAnsattEllerHoyere, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/admin`);
    const mote = await meetingsRepo.finn(req.tenant.id, req.body.id || '');
    await slettVedleggsfilerForMote(req.tenant.id, mote);
    await meetingsRepo.slett(req.tenant.id, req.body.id || '');
    if (mote) await aktivitet.logg(req, res, 'mote.slettet', { mote: aktivitet.moteVerdi(mote) });
    res.redirect(`${req.tenant.basePath}/admin`);
});

/**
 * Sletter flere møter i én operasjon. Id-ene kommer rått fra skjemaet, men
 * meetingsRepo.slett er tenant-scopet — en id fra en annen organisasjon
 * treffer ingen rader i stedet for å slette noe som ikke er vårt.
 */
router.post('/slett-valgte', kreverAnsattEllerHoyere, async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    let ids = req.body.ids || [];
    if (!Array.isArray(ids)) ids = [ids];
    const gyldige = ids.map(Number).filter(Number.isInteger);
    if (gyldige.length === 0) return res.redirect(tilbake);

    for (const id of gyldige) {
        const mote = await meetingsRepo.finn(req.tenant.id, id);
        await slettVedleggsfilerForMote(req.tenant.id, mote);
        await meetingsRepo.slett(req.tenant.id, id);
        // Én linje per møte: «hvem slettet møtet X?» skal finnes også etter en masse-sletting.
        if (mote) await aktivitet.logg(req, res, 'mote.slettet', { mote: aktivitet.moteVerdi(mote) });
    }
    res.redirect(`${tilbake}?slettet=${gyldige.length}`);
});

// Møtelista vises i biter (v1.51): «Vis flere» legger til ett steg om gangen.
// Tallet i adressen brukes aldri under ett steg eller over MAKS_I_LISTA.
const STEG_KOMMENDE = 30;
const STEG_TIDLIGERE = 20;
const MAKS_I_LISTA = 1000;
function antallFra(verdi, steg) {
    const n = parseInt(verdi, 10);
    return Number.isFinite(n) ? Math.min(Math.max(n, steg), MAKS_I_LISTA) : steg;
}

router.get('/', async (req, res) => {
    // Lista vokser med ett møte i uka og består for det meste av ting som
    // allerede har skjedd. Kommende møter er det man faktisk skal gjøre noe
    // med, så de står alene — de gamle ligger bak en knapp, nyeste først (det
    // man sist gjorde er det man oftest skal tilbake til).
    //
    // Dagens dato teller som KOMMENDE: et møte klokka 11 skal ikke forsvinne
    // ned i arkivet mens man holder på med det.
    const idag = new Date();
    const iDagStreng = `${idag.getFullYear()}-${String(idag.getMonth() + 1).padStart(2, '0')}-${String(idag.getDate()).padStart(2, '0')}`;
    const visKommende = antallFra(req.query.kommende, STEG_KOMMENDE);
    const visTidligere = antallFra(req.query.tidligere, STEG_TIDLIGERE);
    const [liste, roller, personer, serier, maler] = await Promise.all([
        meetingsRepo.hentForListe(req.tenant.id, iDagStreng, { kommende: visKommende, tidligere: visTidligere }),
        staffingRolesRepo.hentMedMoteRoller(req.tenant.id),
        usersRepo.hentAlle(req.tenant.id),
        serierRepo.hentAlle(req.tenant.id),
        malerRepo.hentAlle(req.tenant.id),
    ]);
    for (const s of serier) s.beskrivelse = beskrivMonster(s, res.locals.t);
    const { kommende, tidligere, antallKommende, antallTidligere } = liste;

    // Sjekklista vises bare til dem som faktisk kan gjøre noe med den, og
    // bare så lenge det påkrevde mangler — se src/oppsettsjekk.js.
    const erAdminEllerAnsatt = ['admin', 'ansatt'].includes((res.locals.session.user || {}).rolle)
        || !!res.locals.session.masterAdmin;
    let oppstart = null;
    if (erAdminEllerAnsatt) {
        const feed = await kalenderRepo.hentFeed(req.tenant.id).catch(() => null);
        oppstart = sjekkliste(req.tenant.basePath, res.locals.t, {
            roller,
            personer,
            settings: req.tenant.settings,
            harKalenderfeed: !!(feed && feed.url),
            moduler: req.tenant.moduler,
        });
        if (oppstart.ferdig) oppstart = null;
    }

    // Lenkene «Vis flere» tar med begge tallene, så den andre lista står stille.
    const flereLenke = (k, tid) => {
        const p = new URLSearchParams();
        if (k > STEG_KOMMENDE) p.set('kommende', k);
        if (tid > STEG_TIDLIGERE) p.set('tidligere', tid);
        const q = p.toString();
        return `${req.tenant.basePath}/admin${q ? '?' + q : ''}`;
    };
    res.render('admin', {
        oppstart,
        antallMoter: antallKommende + antallTidligere,
        kommende,
        tidligere,
        antallKommende,
        antallTidligere,
        flereKommende: kommende.length < antallKommende ? flereLenke(visKommende + STEG_KOMMENDE, visTidligere) : null,
        flereTidligere: tidligere.length < antallTidligere ? flereLenke(visKommende, visTidligere + STEG_TIDLIGERE) + '#tidligere' : null,
        // Har man bedt om flere tidligere, skal lista stå åpen når siden kommer tilbake.
        tidligereApen: req.query.tidligere !== undefined,
        roller,
        personer,
        csrf: sikreCsrf(req),
        aktivFane: 'admin-moter',
        antallSlettet: Number(req.query.slettet) || 0,
        serier,
        maler,
        kanStyreSerier: erAdminEllerAnsatt,
        serieMelding: {
            laget: req.query.serieLaget !== undefined ? Number(req.query.serieLaget) || 0 : null,
            feil: ['dato', 'slutt', 'monster', 'tid', 'motedato'].includes(req.query.seriefeil) ? req.query.seriefeil : null,
            stoppet: req.query.serieStoppet === '1',
            slettet: Number(req.query.serieSlettet) || 0,
            beholdt: Number(req.query.serieBeholdt) || 0,
        },
        formaterDato,
    });
});

// ---------- Faste møter (serier) ----------

router.get('/serie/:id', kreverAnsattEllerHoyere, async (req, res) => {
    const serie = await serierRepo.finn(req.tenant.id, req.params.id);
    if (!serie) return res.redirect(`${req.tenant.basePath}/admin`);
    serie.beskrivelse = beskrivMonster(serie, res.locals.t);
    res.render('adminSerie', {
        serie,
        maler: await malerRepo.hentAlle(req.tenant.id),
        csrf: sikreCsrf(req),
        aktivFane: 'admin-moter',
        formaterDato,
        melding: {
            lagret: req.query.lagret === '1',
            feil: ['slutt', 'tid'].includes(req.query.feil) ? req.query.feil : null,
            slettet: Number(req.query.slettet) || 0,
            beholdt: Number(req.query.beholdt) || 0,
        },
    });
});

router.post('/serie/:id', kreverAnsattEllerHoyere, async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin/serie/${encodeURIComponent(req.params.id)}`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const serie = await serierRepo.finn(req.tenant.id, req.params.id);
    if (!serie) return res.redirect(`${req.tenant.basePath}/admin`);

    const tid = String(req.body.tid || '').trim();
    const sluttDato = String(req.body.sluttDato || '').trim();
    if (!GYLDIG_TID.test(tid)) return res.redirect(`${tilbake}?feil=tid`);
    if (sluttDato && (!erDato(sluttDato) || sluttDato < serie.startDato)) return res.redirect(`${tilbake}?feil=slutt`);

    const res2 = await serierRepo.oppdater(req.tenant.id, serie.id, {
        tittel: String(req.body.tittel || '').trim(),
        tid,
        notat: String(req.body.notat || '').trim(),
        sluttDato,
        kjoreplanMalId: Number(req.body.kjoreplanMalId) || null,
    });
    // Flyttet slutten seg utover (eller ble fjernet), fylles det på igjen.
    await serierRepo.fyllFram(req.tenant.id, serie.id);
    await aktivitet.logg(req, res, 'serie.endret', { tittel: String(req.body.tittel || '').trim() || serie.tittel });
    const ekstra = res2 && (res2.slettet || res2.beholdt) ? `&slettet=${res2.slettet}&beholdt=${res2.beholdt}` : '';
    res.redirect(`${tilbake}?lagret=1${ekstra}`);
});

router.post('/serie/:id/stopp', kreverAnsattEllerHoyere, async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin`;
    if (!sjekkCsrf(req)) return res.redirect(`${tilbake}/serie/${encodeURIComponent(req.params.id)}`);
    const serie = await serierRepo.finn(req.tenant.id, req.params.id);
    const resultat = await serierRepo.stopp(req.tenant.id, req.params.id);
    if (!resultat) return res.redirect(tilbake);
    await aktivitet.logg(req, res, 'serie.stoppet', { tittel: serie ? serie.tittel : '' });
    res.redirect(`${tilbake}?serieStoppet=1&serieSlettet=${resultat.slettet}&serieBeholdt=${resultat.beholdt}`);
});

/**
 * Bemanningsmatrise: alle kommende møter side om side.
 *
 * Poenget er å se MØNSTERET — hull som gjentar seg, og folk som står oppført
 * mye oftere enn andre. Det er umulig når man ser ett møte om gangen, som er
 * alt appen har kunnet vise fram til nå.
 */
router.get('/matrise', async (req, res) => {
    // Kun framover. Taket er nå på RADER, ikke kolonner: med datoene nedover
    // tåler tabellen langt flere møter enn da de lå bortover, så 20 i stedet
    // for 10 — det dekker et halvår med ukentlige møter.
    // iDag (v1.88): med UTC sto gårsdagens møte her den første timen etter midnatt.
    const idag = iDag();
    const [moter, roller, personer, vanligeRoller] = await Promise.all([
        meetingsRepo.hentKommende(req.tenant.id, idag, 20),
        staffingRolesRepo.hentAlle(req.tenant.id),
        usersRepo.hentAlle(req.tenant.id),
        usersRepo.hentVanligeRoller(req.tenant.id),
    ]);

    const navnFor = new Map(personer.map((p) => [p.id, p.navn]));
    const fjernet = await staffingRolesRepo.hentFjernetForMoter(req.tenant.id, moter.map((m) => m.id));

    // Hvem som har meldt fravær, slått opp for alle datoene i ett jafs i
    // stedet for én spørring per møte.
    const utilgjengelighet = {};
    await Promise.all(moter.map(async (m) => {
        utilgjengelighet[m.id] = await utilgjengelighetRepo.hentUtilgjengeligeUserIder(
            req.tenant.id, m.dato
        );
    }));

    // Én rad per MØTE, én kolonne per rolle. Snudd fra før: en menighet har
    // en håndfull roller og mange møter, så datoene hører hjemme nedover —
    // da slipper man å rulle sidelengs for å se neste søndag.
    const rader = moter.map((mote) => ({
        mote,
        celler: roller.map((rolle) => ({
            rolleId: rolle.id,
            fjernet: !!(fjernet[mote.id] && fjernet[mote.id].has(rolle.id)),
            folk: mote.tildelinger
                .filter((t) => t.roleId === rolle.id)
                .map((t) => ({ userId: t.userId, navn: navnFor.get(t.userId) || '?', svar: t.svar })),
        })),
    }));

    const antallHull = rader.reduce(
        (sum, r) => sum + r.celler.filter((c) => c.folk.length === 0 && !c.fjernet).length, 0
    );

    // Hvor mange ganger hver person står oppført i perioden — gjør skjev
    // fordeling synlig uten at man må telle selv.
    const fordeling = new Map();
    for (const mote of moter) {
        for (const t of mote.tildelinger) {
            fordeling.set(t.userId, (fordeling.get(t.userId) || 0) + 1);
        }
    }
    const fordelingListe = [...fordeling.entries()]
        .map(([userId, antall]) => ({ navn: navnFor.get(userId) || '?', antall }))
        .sort((a, b) => b.antall - a.antall || a.navn.localeCompare(b.navn, 'nb'));

    res.render('adminMatrise', {
        moter, roller, rader, antallHull, fordelingListe,
        // Personvelgeren bygges i nettleseren av denne lista, i stedet for at
        // hver celle rendrer sine egne avkryssingsbokser: 20 møter × 6 roller
        // × 20 personer ville vært 2400 skjulte felter i sida.
        // `roller` er personens «Vanlige roller» (v1.88): velgeren setter dem som har cellens rolle, først.
        personer: personer.map((p) => ({ id: p.id, navn: p.navn, roller: vanligeRoller[p.id] || [], gjest: p.status === 'gjest' })),
        utilgjengelighet,
        // Hvem som står på hvilken rolle, brukt til å gråne ut en person som
        // allerede er opptatt et annet sted i samme møte.
        opptatt: Object.fromEntries(moter.map((m) => [
            m.id, Object.fromEntries(m.tildelinger.map((t) => [t.userId, t.roleId])),
        ])),
        csrf: sikreCsrf(req),
        formaterDato,
        aktivFane: 'matrise',
    });
});

/**
 * Bemanner ÉN celle i matrisen.
 *
 * Svarer med JSON slik at cellen kan tegnes om uten å laste hele tabellen på
 * nytt — en matrise med tjue møter er tung å bygge, og å miste rulleposisjonen
 * hver gang man setter opp én person ville gjort funksjonen ubrukelig.
 */
router.post('/matrise/bemanning', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ feil: 'csrf' });

    const moteId = Number(req.body.moteId);
    const roleId = Number(req.body.roleId);
    const mote = await meetingsRepo.finn(req.tenant.id, moteId);
    if (!mote) return res.status(404).json({ feil: 'ukjent_mote' });

    const [roller, personer, utilgjengelige] = await Promise.all([
        staffingRolesRepo.hentForMote(req.tenant.id, mote.id),
        usersRepo.hentAlle(req.tenant.id),
        utilgjengelighetRepo.hentUtilgjengeligeUserIder(req.tenant.id, mote.dato),
    ]);
    // Bare det matrisen viser: ikke en rolle fjernet fra møtet, og ikke en type som bare gjelder møtet.
    if (!roller.some((r) => r.id === roleId && r.meeting_id === null)) return res.status(404).json({ feil: 'ukjent_rolle' });

    let onskedeIder = req.body.userIder || [];
    if (!Array.isArray(onskedeIder)) onskedeIder = [onskedeIder];
    onskedeIder = onskedeIder.map(Number).filter(Number.isInteger);

    const { tildelinger, antallOversett } = bemanning.siler(
        bemanning.medEnRolleErstattet(mote.tildelinger, roleId, onskedeIder),
        { gyldigeUserIder: new Set(personer.map((p) => p.id)), utilgjengelige }
    );

    await meetingsRepo.settTildelinger(req.tenant.id, mote.id, tildelinger);
    await aktivitet.loggBemanning(req, res, mote, mote.tildelinger, tildelinger, roller, personer);

    // Samme varsel som fra møtesiden — den som blir satt opp skal få beskjed
    // uansett hvor i appen det skjedde.
    try {
        await varsling.varsleOmBemanning(
            req.tenant, mote, res.locals.session.user.id, mote.tildelinger, tildelinger, roller
        );
    } catch (feil) {
        console.error('Klarte ikke varsle om bemanning fra matrisen:', feil.message);
    }

    const navnFor = new Map(personer.map((p) => [p.id, p.navn]));
    const oppdatert = await meetingsRepo.finn(req.tenant.id, moteId);
    res.json({
        ok: true,
        antallOversett,
        // Hele møtets bemanning tilbake, ikke bare cellen: flyttet brukeren en
        // person hit fra en annen rolle, må DEN cellen også tegnes om.
        tildelinger: oppdatert.tildelinger.map((t) => ({
            roleId: t.roleId, userId: t.userId, navn: navnFor.get(t.userId) || '?', svar: t.svar,
        })),
    });
});

module.exports = router;
