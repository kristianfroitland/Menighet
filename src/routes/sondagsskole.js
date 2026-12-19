const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const meetingsRepo = require('../repos/meetings');
const staffingRepo = require('../repos/staffingRoles');
const usersRepo = require('../repos/users');
const ssRepo = require('../repos/sondagsskole');
const tenantsRepo = require('../repos/tenants');
const utilgjengelighetRepo = require('../repos/utilgjengelighet');
const bemanning = require('../bemanning');
const varsling = require('../varsling');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverSondagsskole } = require('../middleware/tenant');
const { formaterDato, iDag, tilId } = require('../helpers');

/**
 * Søndagsskoleplanen — samme oppsett som menigheten har hatt i et regneark:
 * datoene nedover, én kolonne per rolle, og tema og mat ved siden av.
 *
 * Bemanningen her er de VANLIGE tildelingene; rollene er bare merket med
 * gruppe 'sondagsskole'. Derfor dukker de samme personene opp i
 * bemanningsmatrisen og på møtesiden uten at noe måtte dupliseres.
 */
router.use(kreverSondagsskole);

router.get('/', async (req, res) => {
    const idag = iDag();
    const [moter, roller, personer, vanligeRoller] = await Promise.all([
        meetingsRepo.hentKommende(req.tenant.id, idag, 30),
        staffingRepo.hentIGruppe(req.tenant.id, 'sondagsskole'),
        usersRepo.hentAlle(req.tenant.id),
        usersRepo.hentVanligeRoller(req.tenant.id),
    ]);

    const [tekster, fjernet, ...utilgjengeligheter] = await Promise.all([
        ssRepo.hentForMoter(moter.map((m) => m.id)),
        staffingRepo.hentFjernetForMoter(req.tenant.id, moter.map((m) => m.id)),
        ...moter.map((m) => utilgjengelighetRepo.hentUtilgjengeligeUserIder(req.tenant.id, m.dato)),
    ]);
    const utilgjengelighet = {};
    moter.forEach((m, i) => { utilgjengelighet[m.id] = utilgjengeligheter[i]; });

    const navnFor = new Map(personer.map((p) => [p.id, p.navn]));
    const ssRolleIder = new Set(roller.map((r) => r.id));

    const rader = moter.map((mote) => {
        // Hvor mange roller hver person har DENNE dagen, uansett gruppe —
        // grunnlaget for dobbeltbooking-merket. Teller på tvers av hovedmøte
        // og søndagsskole, siden det er nettopp den kombinasjonen som er verdt
        // å se.
        const antallRoller = new Map();
        for (const t of mote.tildelinger) {
            antallRoller.set(t.userId, (antallRoller.get(t.userId) || 0) + 1);
        }
        return {
            mote,
            tekst: tekster[mote.id] || {},
            celler: roller.map((rolle) => ({
                rolleId: rolle.id,
                fjernet: !!(fjernet[mote.id] && fjernet[mote.id].has(rolle.id)),
                folk: mote.tildelinger
                    .filter((t) => t.roleId === rolle.id)
                    .map((t) => ({
                        userId: t.userId,
                        navn: navnFor.get(t.userId) || '?',
                        svar: t.svar,
                        dobbelt: antallRoller.get(t.userId) > 1,
                    })),
            })),
        };
    });

    res.render('sondagsskole', {
        moter, roller, rader,
        // Søndagsskolelederen kan ikke redigere møter — for dem går datoen til
        // møteoversikten, som alle innloggede kan åpne.
        kanRedigereMote: ['admin', 'ansatt', 'moteleder'].includes((res.locals.session.user || {}).rolle) || !!res.locals.session.masterAdmin,
        // `roller` er personens «Vanlige roller» (v1.88): velgeren setter dem som har cellens rolle, først.
        personer: personer.map((p) => ({ id: p.id, navn: p.navn, roller: vanligeRoller[p.id] || [], gjest: p.status === 'gjest' })),
        utilgjengelighet,
        opptatt: Object.fromEntries(moter.map((m) => [
            m.id, Object.fromEntries(m.tildelinger.map((t) => [t.userId, t.roleId])),
        ])),
        // Kun søndagsskolerollene teller som «opptatt her» i velgeren; står
        // noen på Lyd i hovedmøtet, er det lov og skal ikke se ut som en feil.
        ssRolleIder: [...ssRolleIder],
        etiketter: {
            eldre: req.tenant.settings.ssEtikettEldre,
            yngre: req.tenant.settings.ssEtikettYngre,
            mat: req.tenant.settings.ssEtikettMat,
            notat: req.tenant.settings.ssEtikettNotat,
        },
        // Etikettene er en innstilling for hele menigheten, ikke noe den
        // enkelte søndagsskolelederen skal kunne endre for alle.
        kanEndreEtiketter: ['admin', 'ansatt'].includes(res.locals.session.user.rolle),
        csrf: sikreCsrf(req),
        formaterDato,
        aktivFane: 'sondagsskole',
    });
});

/** Bemanner én celle. Samme mønster og samme regler som matrisen. */
router.post('/bemanning', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ feil: 'csrf' });

    // tilId: «abc» ble NaN i spørringen og ga feilsiden (v1.88).
    const moteId = tilId(req.body.moteId);
    const mote = moteId ? await meetingsRepo.finn(req.tenant.id, moteId) : null;
    if (!mote) return res.status(404).json({ feil: 'ukjent_mote' });
    const roleId = tilId(req.body.roleId);

    const [roller, personer, utilgjengelige] = await Promise.all([
        staffingRepo.hentForMote(req.tenant.id, mote.id),
        usersRepo.hentAlle(req.tenant.id),
        utilgjengelighetRepo.hentUtilgjengeligeUserIder(req.tenant.id, mote.dato),
    ]);
    // Rollen må høre til SØNDAGSSKOLEN, ikke bare finnes.
    //
    // Uten denne kunne en søndagsskoleleder — som med vilje ikke har tilgang
    // til hovedmøtet — bemanne Lyd og Lys gjennom dette endepunktet ved å
    // sende inn en annen rolle-id. Siden viser bare søndagsskolens kolonner,
    // så begrensningen koster ingenting for dem som skal bruke den.
    const rolle = roller.find((r) => r.id === roleId);
    if (!rolle || rolle.gruppe !== 'sondagsskole') {
        return res.status(403).json({ feil: 'ikke_sondagsskolerolle' });
    }

    let onskedeIder = req.body.userIder || [];
    if (!Array.isArray(onskedeIder)) onskedeIder = [onskedeIder];
    onskedeIder = onskedeIder.map(Number).filter(Number.isInteger);

    const { tildelinger, antallOversett, dobbeltbookede } = bemanning.siler(
        bemanning.medEnRolleErstattet(mote.tildelinger, roleId, onskedeIder),
        { gyldigeUserIder: new Set(personer.map((p) => p.id)), utilgjengelige }
    );

    await meetingsRepo.settTildelinger(req.tenant.id, mote.id, tildelinger);
    await aktivitet.loggBemanning(req, res, mote, mote.tildelinger, tildelinger, roller, personer);

    try {
        await varsling.varsleOmBemanning(
            req.tenant, mote, res.locals.session.user.id, mote.tildelinger, tildelinger, roller
        );
    } catch (feil) {
        console.error('Klarte ikke varsle om bemanning fra søndagsskolen:', feil.message);
    }

    const navnFor = new Map(personer.map((p) => [p.id, p.navn]));
    const oppdatert = await meetingsRepo.finn(req.tenant.id, mote.id);
    const antall = new Map();
    for (const t of oppdatert.tildelinger) antall.set(t.userId, (antall.get(t.userId) || 0) + 1);

    res.json({
        ok: true,
        antallOversett,
        dobbeltbookede,
        tildelinger: oppdatert.tildelinger.map((t) => ({
            roleId: t.roleId, userId: t.userId, navn: navnFor.get(t.userId) || '?',
            svar: t.svar, dobbelt: antall.get(t.userId) > 1,
        })),
    });
});

/** Tema og mat for ett møte. */
router.post('/tekst', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ feil: 'csrf' });
    const moteId = tilId(req.body.moteId);
    const mote = moteId ? await meetingsRepo.finn(req.tenant.id, moteId) : null;
    if (!mote) return res.status(404).json({ feil: 'ukjent_mote' });

    await ssRepo.lagre(mote.id, req.body);
    res.json({ ok: true });
});

/** Menighetens egne ord for de fire tekstkolonnene. */
module.exports = router;
