const { lagRouter } = require('../ruter');
const router = lagRouter();

const meetingsRepo = require('../repos/meetings');
const staffingRolesRepo = require('../repos/staffingRoles');
const usersRepo = require('../repos/users');
const punktNotaterRepo = require('../repos/punktNotater');
const moteNotaterRepo = require('../repos/moteNotater');
const { kreverInnlogget, kreverModul } = require('../middleware/tenant');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { punktTider, formaterDato, kjoreplanTypeNavn, iDag, lagKortDato, tilId, datoISetning, grunnUrlFraForesporsel } = require('../helpers');
const gjestelenke = require('../gjestelenke');
const utenNett = require('../utenNett');
const planbilder = require('../planbilder');
const staffing = require('../repos/staffingRoles');
const varsling = require('../varsling');
const vedleggRepo = require('../repos/kjoreplanVedlegg');
const vedlegg = require('../vedlegg');
const { lagLiveToken } = require('../liveAuth');
const merknaderRepo = require('../repos/vedleggMerknader');
const standSync = require('../standSync');
const { kringkastOppdatering, kringkastStandSide } = require('../ws');
const { innenfor } = require('../ratelimit');
const chordpro = require('../../public/akkordteori');
const egenToneartRepo = require('../repos/brukerSangToneart');
const bytteRepo = require('../repos/bytteforesporsler');
const utilgjengelighetRepo = require('../repos/utilgjengelighet');
const besokRepo = require('../repos/besokstall');
const designRepo = require('../repos/design');
const matRepo = require('../repos/mat');
const { visFeil } = require('../feilside');
const { harModul } = require('../moduler');
const planUtkast = require('../planUtkast');
const bolker = require('../bolker');
const easyworship = require('../easyworship');

router.use(kreverInnlogget);

// Modulene (v1.63, src/moduler.js) for delene av møtesiden. Selve siden og det private
// møtenotatet hører til møtet («moter», sjekket i server.js). Disse gjelder også rutene i
// mote.js, som ligger på samme sti etter denne ruteren.
for (const [sti, modul] of [
    ['/:id/besokstall', 'besok'],
    ['/:id/mat', 'mat'],
    ['/:id/bytte', 'bemanning'],
    ['/:id/svar', 'bemanning'],
    ['/:id/notat', 'kjoreplan'],
    ['/:id/punkt', 'kjoreplan'],
    ['/:id/bilde', 'kjoreplan'],
    ['/:id/stand', 'sanger'],
    ['/:id/stand-presentasjon', 'sanger'],
    ['/:id/easyworship.ewsx', 'sanger'],
    ['/:id/punkt/:punktId/min-toneart', 'sanger'],
    ['/:id/punkt/:punktId/stand-side', 'sanger'],
    ['/:id/punkt/:punktId/vedlegg/:vedleggId/merknad', 'sanger'],
]) router.use(sti, kreverModul(modul));

// Kjøreplanen som utkast (v1.82, src/planUtkast.js): det som hører til punktene (vedlegg, egne notater, toneart, notestativets
// side), er stengt for andre enn møteredigerere til planen er publisert. Sidene selv viser møtet uten punktene (`forLeser`).
async function stengUtkast(req, res, next) {
    if (planUtkast.kanSeUtkast(...planUtkast.leser(res))) return next();
    if ((await meetingsRepo.erPlanPublisert(req.tenant.id, req.params.id)) === false) {
        // Notater uten nett (v1.107): enheten leser svaret, og en feilside ville stanset køen hele.
        if (req.path === '/synk') return res.status(404).json({ ok: false, feil: 'utkast' });
        return visFeil(res, 404);
    }
    next();
}
for (const sti of ['/:id/punkt', '/:id/notat']) router.use(sti, stengUtkast);

/** Møtet slik denne leseren skal se det (uten punktene når planen er utkast og leseren ikke redigerer møter). */
async function finnForLeser(req, res) {
    return planUtkast.forLeser(await meetingsRepo.finn(req.tenant.id, req.params.id), ...planUtkast.leser(res));
}

/** Samme tilgangssjekk for knappen og nedlastingen. */
function kanEksportereEasyWorship(req, res, mote, roller) {
    if (!harModul(req.tenant, 'sanger') || mote.planSkjult) return false;
    if (planUtkast.kanSeUtkast(...planUtkast.leser(res))) return true;
    if (!harModul(req.tenant, 'bemanning')) return false;
    const bruker = res.locals.session.user;
    const tillatte = new Set(roller.filter((rolle) => rolle.kan_eksportere_easyworship).map((rolle) => rolle.id));
    return !!bruker && mote.tildelinger.some((vakt) =>
        vakt.userId === bruker.id && vakt.svar !== 'avslatt' && tillatte.has(vakt.roleId));
}

router.get('/:id/easyworship.ewsx', async (req, res) => {
    const mote = await finnForLeser(req, res);
    if (!mote || mote.planSkjult) return visFeil(res, 404, 'feilside.mote');
    const roller = planUtkast.kanSeUtkast(...planUtkast.leser(res)) ? []
        : await staffingRolesRepo.hentForMote(req.tenant.id, mote.id);
    if (!kanEksportereEasyWorship(req, res, mote, roller)) return visFeil(res, 403);

    let fil;
    try {
        fil = await easyworship.lagEwsx(easyworship.sangerFraMote(mote));
    } catch (feil) {
        console.error('EasyWorship-eksport feilet:', feil.message);
        return visFeil(res, 500);
    }
    res.set('Cache-Control', 'no-store');
    res.set('Content-Type', 'application/octet-stream');
    res.set('Content-Disposition', `attachment; filename="${mote.dato}.ewsx"`);
    res.send(fil);
});

function finnPerson(personer, id) {
    return personer.find((p) => p.id === Number(id)) || null;
}

// Lesbar møtevisning for vanlige medlemmer (i motsetning til /mote/:id/rediger
// i mote.js, som er admin-only) — samme data, pluss egne private notater.
router.get('/:id', async (req, res) => {
    const mote = await finnForLeser(req, res);
    if (!mote) return visFeil(res, 404, 'feilside.mote');

    const bruker = res.locals.session.user;
    const [roller, personer, mineNotater, mittMoteNotat, apneBytter] = await Promise.all([
        staffingRolesRepo.hentForMote(req.tenant.id, mote.id),
        usersRepo.hentAlle(req.tenant.id),
        bruker ? punktNotaterRepo.hentForBrukerOgMote(req.tenant.id, bruker.id, mote.id) : {},
        bruker ? moteNotaterRepo.hent(bruker.id, mote.id) : '',
        harModul(req.tenant, 'bemanning') ? bytteRepo.hentApneForMote(req.tenant.id, mote.id) : [],
    ]);

    // Delte notater (v1.88): mine egne med delingen, og det andre har delt med meg. Ikke når kjøreplanen er skjult for
    // meg (utkast): da vises ingen punkter. Rollene det går an å dele med, er de som er bemannet på møtet (mine egne
    // først) og de et notat alt er delt med.
    const notaterVises = !!bruker && !mote.planSkjult;
    const [egneNotater, delteNotater] = notaterVises
        ? await Promise.all([
            punktNotaterRepo.hentEgneMedDeling(req.tenant.id, bruker.id, mote.id),
            punktNotaterRepo.hentDelteForLeser(req.tenant.id, bruker.id, mote.id),
        ])
        : [{ perPunkt: {}, husket: { alle: false, rolleIder: [], rolleNavn: [] } }, {}];
    const mineRolleIder = new Set(mote.tildelinger.filter((tl) => bruker && tl.userId === bruker.id).map((tl) => tl.roleId));
    const bemannet = new Set(mote.tildelinger.filter((tl) => tl.svar !== 'avslatt').map((tl) => tl.roleId));
    const deltMed = new Set(Object.values(egneNotater.perPunkt).flatMap((n) => n.rolleIder));
    const delRoller = roller
        .filter((r) => bemannet.has(r.id) || deltMed.has(r.id))
        .map((r) => ({ id: r.id, navn: r.navn, min: mineRolleIder.has(r.id) }))
        .sort((a, b) => Number(b.min) - Number(a.min));

    // Bare de forespørslene JEG faktisk kan overta vises som noe å ta —
    // en lydvakt skal ikke tilbys til noen som ikke kan lyd. Egne
    // forespørsler filtreres bort av egnedeFor (unntattUserId).
    const byttejegKanTa = [];
    if (bruker) {
        for (const b of apneBytter) {
            const egnede = await egnedeFor(req.tenant.id, mote, b.role_id, b.fra_user_id);
            if (egnede.includes(bruker.id)) byttejegKanTa.push(b);
        }
    }

    // res.locals.t er oversetteren for DENNE brukerens språk (satt i
    // middleware/tenant.js) — ikke en fri `t`, den finnes bare i malene.
    const t = res.locals.t;
    const BYTTE_MELDINGER = {
        ute: { tekst: t('bytte.venter'), feil: false },
        tatt: { tekst: t('bytte.tattAvDeg'), feil: false },
        opptatt: { tekst: t('bytte.forSent'), feil: true },
        ikke_apen: { tekst: t('bytte.forSent'), feil: true },
        // Ikke en feil: vakten ER overtatt. Men personen står nå på to roller
        // på samme møte, og skal vite det — se taOver i repoet.
        ok_dobbeltbooket: { tekst: t('bytte.tattMenDobbel'), feil: false },
        // Egen tekst: «du står allerede oppført» er direkte usant her — man
        // er ikke egnet fordi rollen ikke er blant ens vanlige roller, eller
        // fordi man er meldt utilgjengelig den dagen.
        ikke_egnet: { tekst: t('bytte.ikkeEgnet'), feil: true },
        ikke_lenger_aktuell: { tekst: t('bytte.ikkeLengerAktuell'), feil: true },
    };

    // Besøkstall vises kun for dem som kan redigere møtet — se POST-ruten
    // nedenfor for hvorfor tilgangen ligger der og ikke bare i malen.
    const kanRegistrere = ['admin', 'ansatt', 'moteleder'].includes(bruker && bruker.rolle) || res.locals.session.masterAdmin;
    const [besokKategorier, besokTall] = kanRegistrere && harModul(req.tenant, 'besok')
        ? await Promise.all([
            besokRepo.hentKategorier(req.tenant.id),
            besokRepo.hentForMote(req.tenant.id, mote.id),
        ])
        : [[], {}];

    // Design-kortet: bare for dem som er bestiller eller designer, og bare med
    // bestillinger de selv får se. `erDesigner` kommer fra databasen via
    // middlewaren, aldri fra sesjonskaken.
    const designTilgang = res.locals.designTilgang;
    const designBestillinger = bruker && designTilgang && (designTilgang.kanBestille || designTilgang.erDesigner) && harModul(req.tenant, 'design')
        ? await designRepo.hentForMote(req.tenant.id, mote.id, { id: bruker.id, erDesigner: designTilgang.erDesigner })
        : [];

    // Mat-boksen: synlig KUN for admin/ansatt eller noen tildelt en matrolle
    // PÅ NETTOPP DETTE MØTET — se src/repos/mat.js#hvemHarTilgang, samme
    // regel brukes av POST-rutene under.
    const matRolleIder = new Set(roller.filter((r) => r.er_matrolle).map((r) => r.id));
    const matTilgang = harModul(req.tenant, 'mat') && matRepo.hvemHarTilgang(bruker, mote, matRolleIder);
    const [matOppgaver, matMeny, matForeslattAntall] = matTilgang
        ? await Promise.all([
            matRepo.hentOppgaver(req.tenant.id, mote.id),
            matRepo.hentMeny(req.tenant.id, mote.id),
            matRepo.foreslattAntall(req.tenant.id, mote.id),
        ])
        : [[], { meny: '', forventetAntall: null }, null];

    // Lenken til gjestene (v1.109): bare for den som kan redigere møtet, med Kjøreplan, og ikke i en demo. Nøkkelen er ikke
    // en del av møteobjektet (det går mange steder), og leses bare her.
    const visGjestelenke = kanRegistrere && harModul(req.tenant, 'kjoreplan') && !req.tenant.demo;
    const lenkeRad = visGjestelenke ? await meetingsRepo.gjestelenkeFor(req.tenant.id, mote.id) : null;
    const gjestelenkeVis = lenkeRad ? {
        sti: `${req.tenant.basePath}/gjest/${lenkeRad.nokkel}`,
        url: `${grunnUrlFraForesporsel(req)}${req.tenant.basePath}/gjest/${lenkeRad.nokkel}`,
        til: datoISetning(gjestelenke.gyldigTil(lenkeRad.dato), t),
        gyldig: gjestelenke.erGyldig(lenkeRad.dato, iDag()),
    } : null;

    res.render('moteVisning', {
        visGjestelenke,
        gjestelenke: gjestelenkeVis,
        visEasyWorship: kanEksportereEasyWorship(req, res, mote, roller) && mote.kjoreplan.some((p) => p.type === 'sang' || p.chordproTekst),
        matTilgang,
        matOppgaver,
        matMeny,
        matForeslattAntall,
        matLagret: req.query.mat === '1',
        designBestillinger,
        kortDato: lagKortDato(t),
        idag: iDag(),
        besokKategorier,
        besokTall,
        kanRegistrere,
        besokLagret: req.query.besok === '1',
        tider: punktTider(mote.tid, mote.kjoreplan),
        ovelseTider: mote.ovelse ? punktTider(mote.ovelse.tid, mote.ovelse.punkter) : null,
        visteBilder: harModul(req.tenant, 'kjoreplan')
            ? planbilder.adresser(`${req.tenant.basePath}/mote/${mote.id}/bilde`, planbilder.hvilke(req.tenant, mote))
            : {},
        mote,
        roller,
        personer,
        mineNotater,
        egneNotater,
        delteNotater,
        delRoller,
        mittMoteNotat,
        finnPerson,
        formaterDato,
        kjoreplanTypeNavn,
        // «Velg sanger» (v1.106): en lovsangsbolk den innloggede får fylle, med modulene siden for bolken krever.
        velgSanger: (p) => !!p && p.type === 'bolk' && !!p.lovsangFyller && harModul(req.tenant, 'kjoreplan') && harModul(req.tenant, 'sanger')
            && !!res.locals.session.user && bolker.kanEndre({ rolle: res.locals.session.user.rolle, lovsang: !!req.harLovsang }, p),
        svart: req.query.svart === '1',
        apneBytter,
        byttejegKanTa,
        byttemelding: BYTTE_MELDINGER[req.query.bytte] || null,
        csrf: sikreCsrf(req),
        liveUrl: `${req.tenant.basePath}/live/${mote.id}`,
    });
});

/**
 * Registrerer antall besøkende på et møte.
 *
 * Tilgangen sjekkes HER, ikke bare ved at skjemaet skjules i malen: et skjult
 * skjema er ikke et stengt endepunkt. Rollelista er den samme som
 * `kreverMoteRedigering` bruker — brukeren valgte at kun de som kan redigere
 * møtet skal kunne sette tallet.
 */
router.post('/:id/besokstall', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}`;
    const bruker = res.locals.session.user;
    if (!bruker || !sjekkCsrf(req)) return res.redirect(tilbake);
    const kanRegistrere = ['admin', 'ansatt', 'moteleder'].includes(bruker.rolle)
        || res.locals.session.masterAdmin;
    if (!kanRegistrere) return res.redirect(tilbake);

    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.redirect(`${req.tenant.basePath}/`);

    // Feltene heter «besok_<kategoriId>». Repoet siler bort id-er som ikke
    // tilhører denne organisasjonen, så en oppdiktet id treffer ingenting.
    const tall = {};
    for (const [navn, verdi] of Object.entries(req.body)) {
        const m = /^besok_(\d+)$/.exec(navn);
        if (m) tall[m[1]] = Array.isArray(verdi) ? verdi[0] : verdi;
    }
    await besokRepo.settForMote(req.tenant.id, mote.id, tall, bruker.id);
    res.redirect(`${tilbake}?besok=1`);
});

/**
 * Mat-boksen: meny, forventet antall og sjekkliste for kjøkkentjenesten.
 *
 * Tilgangen sjekkes HER på hver rute, ikke bare ved at boksen skjules i
 * malen — se src/repos/mat.js#hvemHarTilgang, samme regel som styrer
 * visningen på GET /:id over.
 */
async function matTilgangEllerAvvis(req, res, mote) {
    const bruker = res.locals.session.user;
    if (!bruker || !sjekkCsrf(req)) return null;
    const roller = await staffingRolesRepo.hentAlle(req.tenant.id);
    const matRolleIder = new Set(roller.filter((r) => r.er_matrolle).map((r) => r.id));
    return matRepo.hvemHarTilgang(bruker, mote, matRolleIder) ? bruker : null;
}

// Ett skjema, én lagreknapp — meny og forventet antall lagres derfor sammen
// i én rute, ikke to. (Var opprinnelig to ruter; skjemaet hadde da BEGGE
// feltene men postet bare til /meny, så antallet ble aldri lagret — fanget
// ved faktisk testing i nettleseren, ikke ved kodelesing.)
router.post('/:id/mat/detaljer', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}`;
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.redirect(`${req.tenant.basePath}/`);
    const bruker = await matTilgangEllerAvvis(req, res, mote);
    if (!bruker) return res.redirect(tilbake);
    await matRepo.settMeny(req.tenant.id, mote.id, req.body.meny, bruker.id);
    await matRepo.settForventetAntall(req.tenant.id, mote.id, req.body.antall, bruker.id);
    res.redirect(`${tilbake}?mat=1`);
});

router.post('/:id/mat/oppgave', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}`;
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.redirect(`${req.tenant.basePath}/`);
    const bruker = await matTilgangEllerAvvis(req, res, mote);
    if (!bruker) return res.redirect(tilbake);
    await matRepo.leggTilOppgave(req.tenant.id, mote.id, req.body.tekst);
    res.redirect(`${tilbake}?mat=1`);
});

router.post('/:id/mat/oppgave/:oppgaveId/fullfor', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}`;
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.redirect(`${req.tenant.basePath}/`);
    const bruker = await matTilgangEllerAvvis(req, res, mote);
    if (!bruker) return res.redirect(tilbake);
    await matRepo.settFullfort(req.tenant.id, mote.id, req.params.oppgaveId, req.body.fullfort === 'on', bruker.id);
    res.redirect(`${tilbake}?mat=1`);
});

router.post('/:id/mat/oppgave/:oppgaveId/slett', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}`;
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.redirect(`${req.tenant.basePath}/`);
    const bruker = await matTilgangEllerAvvis(req, res, mote);
    if (!bruker) return res.redirect(tilbake);
    await matRepo.slettOppgave(req.tenant.id, mote.id, req.params.oppgaveId);
    res.redirect(`${tilbake}?mat=1`);
});

router.post('/:id/mat/oppgave/:oppgaveId/flytt', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}`;
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.redirect(`${req.tenant.basePath}/`);
    const bruker = await matTilgangEllerAvvis(req, res, mote);
    if (!bruker) return res.redirect(tilbake);
    await matRepo.flyttOppgave(req.tenant.id, mote.id, req.params.oppgaveId, req.body.retning);
    res.redirect(`${tilbake}?mat=1`);
});

function erNotebilde(vedlegg) {
    return vedlegg.type === 'node' && vedlegg.mimetype.startsWith('image/');
}

/**
 * Music Stand: akkordark/noter og øvingsspor for sangene i møtet, med
 * toneart og «nå spilles»-markering (samme live-token/WebSocket som
 * /live/:id bruker, se src/liveAuth.js og src/ws.js).
 *
 * Åpen for alle roller (kreverInnlogget, satt på hele routeren over) —
 * musikere er ofte bare "member", og skal se dette uten å ha
 * redigeringstilgang til selve kjøreplanen.
 *
 * Øvelsen (v1.87): har øvelsen før møtet egne sanger (eller punkter med noter), viser notestativet ÉN av de to listene:
 * øvelsens eller møtets. `?del=ovelse|mote` velger; uten valg vises den styreren kjører nå (`mote.liveOvelse`), så
 * «spilles nå» treffer et kort. Bytter styreren del mens siden står åpen, sier siden fra med en lenke; den laster aldri
 * seg selv på nytt midt i en sang. Uten sanger i øvelsen er alt som før (møtets sanger, ingen faner).
 */
router.get('/:id/stand', async (req, res) => {
    const mote = await finnForLeser(req, res);
    if (!mote) return visFeil(res, 404, 'feilside.mote');

    const bruker = res.locals.session.user;
    const begge = meetingsRepo.allePunkter(mote);
    const [vedleggPerPunkt, vedleggPerSang, egneTonearter] = await Promise.all([
        vedleggRepo.hentForPunkter(req.tenant.id, begge.map((p) => p.id)),
        vedleggRepo.hentForSanger(req.tenant.id, begge.map((p) => p.sangId)),
        egenToneartRepo.hentForBruker(req.tenant.id, bruker.id, begge.map((p) => p.sangId)),
    ]);

    // Filene fra sangbiblioteket først, deretter det som er lastet opp bare for
    // dette møtet. Biblioteksangens akkordark er hovedarket musikeren leser
    // fra; et punkt-vedlegg er som regel et tillegg for akkurat denne gangen.
    const vedleggFor = (p) => [
        ...(p.sangId ? vedleggPerSang[p.sangId] || [] : []),
        ...(vedleggPerPunkt[p.id] || []),
    ];

    // Sanger, pluss ethvert punkt noen har hengt et vedlegg på (et spesialnummer
    // typet "annet" kan også ha et notark) — men ikke hele kjøreplanen, siden
    // Music Stand skal være musikernes visning, ikke en kopi av redigeringen.
    const tilKort = (liste) => liste
        .filter((p) => p.type === 'sang' || vedleggFor(p).length > 0 || p.chordproTekst)
        .map((p) => ({
            ...p,
            vedlegg: vedleggFor(p),
            // Selve tegningen av akkordarket skjer klientsiden (se
            // public/akkordteori.js), fordi transponering uansett må skje der
            // når brukeren bytter toneart. Serveren sender bare den parsede
            // strukturen, slik at det finnes ÉN tegnerutine, ikke to som kan
            // komme i utakt.
            // Har arrangementet en spillerekkefølge, settes arket sammen i
            // den — refrenget kommer som regel flere ganger, og da skal det
            // stå flere ganger på skjermen også.
            akkordark: p.chordproTekst
                ? chordpro.iSekvens(chordpro.parse(p.chordproTekst), p.arrangementSekvens)
                : null,
            // Kun for biblioteksanger — et fritekstpunkt har ingenting å
            // henge preferansen på, og forsvinner uansett med møtet.
            egenToneart: (p.sangId && egneTonearter[p.sangId]) || '',
        }));

    // Øvelsen eller møtet (v1.87, se over). Øvelsen kan bare velges når den har noe til notestativet.
    const ovelseKort = mote.ovelse ? tilKort(mote.ovelse.punkter) : [];
    const onsket = ['ovelse', 'mote'].includes(req.query.del) ? req.query.del : mote.liveOvelse ? 'ovelse' : 'mote';
    const standDel = onsket === 'ovelse' && ovelseKort.length > 0 ? 'ovelse' : 'mote';
    const punkter = standDel === 'ovelse' ? ovelseKort : tilKort(mote.kjoreplan);

    // Egne merknader (tegning + tekstpunkter) på hvert akkordark-bilde —
    // KUN denne brukerens egne, se repoets kommentar for hvorfor de er private.
    const alleBildeIder = punkter.flatMap((p) => p.vedlegg.filter(erNotebilde).map((v) => v.id));
    const merknaderPerVedlegg = await merknaderRepo.hentForVedlegg(req.tenant.id, alleBildeIder, bruker.id);

    res.render('moteStand', {
        mote,
        punkter,
        erNotebilde,
        standDel,
        harOvelseSanger: ovelseKort.length > 0,
        merknaderPerVedlegg,
        standSide: standSync.hent(mote.id),
        egenBrukerId: bruker.id,
        formaterDato,
        kjoreplanTypeNavn,
        wsUrl: `/ws/live?id=${encodeURIComponent(mote.id)}&token=${encodeURIComponent(lagLiveToken(bruker.id, mote.id))}`,
        // Nytt token før hvert nytt forsøk (v1.102.1, public/sanntid.js).
        tokenUrl: `${req.tenant.basePath}/live/${mote.id}/token`,
        moteUrl: `${req.tenant.basePath}/mote/${mote.id}`,
        liveUrl: `${req.tenant.basePath}/live/${mote.id}`,
        csrf: sikreCsrf(req),
    });
});

/**
 * Presentasjonsvisning: én sang om gangen, stor skrift, ingen verktøy.
 *
 * Tenkt å dras over på skjerm nummer to (en TV eller projektor bak bandet).
 * Dette er IKKE ekte skjermspeiling à la AirPlay — en nettside kan ikke styre
 * hvilken fysisk skjerm den vises på — men en helt vanlig fane som holder seg
 * synkron via de samme WebSocket-signalene som Notestativet.
 *
 * Gjenbruker /stand sin datainnhenting bevisst ikke: denne trenger verken
 * vedlegg-merknader eller øvingsspor, og skal laste raskt på en enhet som
 * kanskje står og går hele kvelden.
 */
router.get('/:id/stand-presentasjon', async (req, res) => {
    const mote = await finnForLeser(req, res);
    if (!mote) return visFeil(res, 404, 'feilside.mote');

    const bruker = res.locals.session.user;
    // Øvelsens og møtets punkter (v1.87): visningen velger sang etter lederen og det aktive punktet, så med begge
    // listene følger den også når øvelsen kjøres.
    const begge = meetingsRepo.allePunkter(mote);
    const vedleggPerSang = await vedleggRepo.hentForSanger(
        req.tenant.id,
        begge.map((p) => p.sangId)
    );
    const vedleggPerPunkt = await vedleggRepo.hentForPunkter(
        req.tenant.id,
        begge.map((p) => p.id)
    );

    const punkter = begge
        .filter((p) => p.type === 'sang' || p.chordproTekst)
        .map((p) => ({
            id: p.id,
            tittel: p.tittel,
            toneart: p.toneart || '',
            sangToneart: p.sangToneart || '',
            tempoBpm: p.tempoBpm,
            taktart: p.taktart,
            akkordark: p.chordproTekst
                ? chordpro.iSekvens(chordpro.parse(p.chordproTekst), p.arrangementSekvens)
                : null,
            bilder: [
                ...(p.sangId ? vedleggPerSang[p.sangId] || [] : []),
                ...(vedleggPerPunkt[p.id] || []),
            ]
                .filter(erNotebilde)
                .map((v) => ({ id: v.id, url: `${req.tenant.basePath}/mote/${mote.id}/punkt/${p.id}/vedlegg/${v.id}` })),
        }));

    res.render('moteStandPresentasjon', {
        mote,
        punkter,
        standSide: standSync.hent(mote.id),
        formaterDato,
        wsUrl: `/ws/live?id=${encodeURIComponent(mote.id)}&token=${encodeURIComponent(lagLiveToken(bruker.id, mote.id))}`,
        // Nytt token før hvert nytt forsøk (v1.102.1, public/sanntid.js).
        tokenUrl: `${req.tenant.basePath}/live/${mote.id}/token`,
    });
});

/**
 * Lagrer (eller fjerner) brukerens egen lesetoneart for en biblioteksang.
 *
 * Preferansen henger på SANGEN, ikke på møtet — capoen din står på samme sted
 * neste gang dere synger den. Derfor krever den at punktet faktisk er koblet
 * til biblioteket; et fritekstpunkt forsvinner med møtet og har ingenting å
 * huske preferansen på.
 */
router.post('/:id/punkt/:punktId/min-toneart', async (req, res) => {
    const bruker = res.locals.session.user;
    if (!bruker || !sjekkCsrf(req)) return res.status(403).json({ ok: false });

    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    const punktId = Number(req.params.punktId);
    const punkt = mote && meetingsRepo.allePunkter(mote).find((p) => p.id === punktId);
    if (!punkt) return res.status(404).json({ ok: false });
    if (!punkt.sangId) return res.status(400).json({ ok: false, feil: 'ikke_biblioteksang' });

    const toneart = (req.body.toneart || '').trim();
    if (toneart) {
        await egenToneartRepo.sett(req.tenant.id, bruker.id, punkt.sangId, toneart);
    } else {
        await egenToneartRepo.slett(req.tenant.id, bruker.id, punkt.sangId);
    }
    res.json({ ok: true, toneart });
});

// ---------- Bytteforespørsler ----------

/**
 * Hvem kan fylle denne rollen? De som har den som «vanlig rolle», ikke
 * allerede står på møtet, og ikke har meldt seg utilgjengelig den datoen.
 * Samme utvalg som bemanningsforslaget bruker — én definisjon av «egnet».
 */
async function egnedeFor(tenantId, mote, roleId, unntattUserId) {
    const [personer, vanligeRoller, utilgjengelige] = await Promise.all([
        usersRepo.hentAlle(tenantId),
        usersRepo.hentVanligeRoller(tenantId),
        utilgjengelighetRepo.hentUtilgjengeligeUserIder(tenantId, mote.dato),
    ]);
    const paaMotet = new Set(mote.tildelinger.map((t) => t.userId));
    return personer
        .filter((p) => p.id !== unntattUserId)
        .filter((p) => (vanligeRoller[p.id] || []).includes(roleId))
        .filter((p) => !paaMotet.has(p.id))
        .filter((p) => !utilgjengelige.includes(p.id))
        .map((p) => p.id);
}

router.post('/:id/bytte', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}`;
    const bruker = res.locals.session.user;
    if (!bruker || !sjekkCsrf(req)) return res.redirect(tilbake);

    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.redirect(`${req.tenant.basePath}/`);

    const roleId = Number(req.body.roleId);
    if (!Number.isInteger(roleId)) return res.redirect(tilbake);

    // Repoet sjekker selv at man faktisk står på rollen og ikke alt har en
    // åpen forespørsel — null betyr «ikke opprettet», og da skal vi ikke
    // varsle noen.
    const id = await bytteRepo.opprett(req.tenant.id, mote.id, roleId, bruker.id, req.body.begrunnelse);
    if (!id) return res.redirect(tilbake);

    try {
        const [roller, godkjennere] = await Promise.all([
            staffing.hentForMote(req.tenant.id, mote.id),
            usersRepo.hentGodkjennere(req.tenant.id),
        ]);
        const rolle = roller.find((r) => r.id === roleId);
        const egnede = await egnedeFor(req.tenant.id, mote, roleId, bruker.id);
        // Sett-en fjerner dubletter når en ansvarlig OGSÅ kan fylle rollen.
        const mottakere = [...new Set([...egnede, ...godkjennere])].filter((u) => u !== bruker.id);
        await varsling.varsleOmByttebehov(
            req.tenant, mote, bruker, rolle ? rolle.navn : 'en rolle',
            (req.body.begrunnelse || '').trim(), mottakere
        );
    } catch (feil) {
        // Forespørselen er opprettet; et manglende varsel skal ikke rulle den tilbake.
        console.error('Klarte ikke varsle om byttebehov:', feil.message);
    }
    res.redirect(`${tilbake}?bytte=ute`);
});

router.post('/:id/bytte/:bytteId/trekk', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}`;
    const bruker = res.locals.session.user;
    if (!bruker || !sjekkCsrf(req)) return res.redirect(tilbake);
    await bytteRepo.trekk(req.tenant.id, req.params.bytteId, bruker.id);
    res.redirect(tilbake);
});

router.post('/:id/bytte/:bytteId/ta-over', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}`;
    const bruker = res.locals.session.user;
    if (!bruker || !sjekkCsrf(req)) return res.redirect(tilbake);

    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.redirect(`${req.tenant.basePath}/`);

    const forespørsel = await bytteRepo.finn(req.tenant.id, req.params.bytteId);
    if (!forespørsel || forespørsel.meeting_id !== mote.id) return res.redirect(tilbake);

    // Kun de som faktisk kan fylle rollen skal kunne ta den — ellers kunne
    // hvem som helst overtatt en teknisk vakt de ikke kan utføre.
    const egnede = await egnedeFor(req.tenant.id, mote, forespørsel.role_id, forespørsel.fra_user_id);
    if (!egnede.includes(bruker.id)) return res.redirect(`${tilbake}?bytte=ikke_egnet`);

    const utfall = await bytteRepo.taOver(req.tenant.id, forespørsel.id, bruker.id);
    // BÅDE 'ok' og 'ok_dobbeltbooket' betyr at vakten er overtatt — den siste
    // bare med den tilleggsopplysningen at personen nå står på to roller.
    // Sjekkes de ikke begge her, ville en overtakelse gått igjennom i basen
    // uten at avsenderen og de ansvarlige fikk beskjed.
    const lyktes = utfall === 'ok' || utfall === 'ok_dobbeltbooket';
    if (!lyktes) return res.redirect(`${tilbake}?bytte=${utfall}`);

    try {
        const [roller, godkjennere] = await Promise.all([
            staffing.hentForMote(req.tenant.id, mote.id),
            usersRepo.hentGodkjennere(req.tenant.id),
        ]);
        const rolle = roller.find((r) => r.id === forespørsel.role_id);
        const mottakere = [...new Set([forespørsel.fra_user_id, ...godkjennere])].filter((u) => u !== bruker.id);
        await varsling.varsleOmByttetatt(req.tenant, mote, bruker, rolle ? rolle.navn : 'en rolle', mottakere);
    } catch (feil) {
        console.error('Klarte ikke varsle om overtatt vakt:', feil.message);
    }
    res.redirect(`${tilbake}?bytte=${utfall === 'ok_dobbeltbooket' ? 'ok_dobbeltbooket' : 'tatt'}`);
});

// ---------- Notestativ: leder/følger-sidesynk ----------

/**
 * Tar over ledelsen for sidebytting i et flersides notark, eller flytter
 * siden videre hvis man allerede ER lederen. Åpen for ALLE roller (bare
 * kreverInnlogget, satt på hele routeren) — det er ofte en musiker (bare
 * "medlem"), ikke en admin, som skal bla for bandet.
 */
router.post('/:id/punkt/:punktId/stand-side', async (req, res) => {
    const bruker = res.locals.session.user;
    if (!bruker || !sjekkCsrf(req)) return res.status(403).json({ ok: false });

    // Romslig nok til jevn rulling gjennom en hel sang (klienten sender maks
    // ca. 5 ganger i sekundet), men lavt nok til at et skript ikke kan hamre
    // på kringkastingen til alle tilkoblede enheter.
    if (!await innenfor(`standside:${bruker.id}`, 400, 60000)) {
        return res.status(429).json({ ok: false, feil: 'for_mange_forsok' });
    }

    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    const punktId = Number(req.params.punktId);
    const punkt = mote && meetingsRepo.allePunkter(mote).find((p) => p.id === punktId);
    if (!punkt) return res.status(404).json({ ok: false });

    const aksjon = req.body.aksjon;
    if (aksjon === 'ta-lederskap') {
        standSync.taLederskap(mote.id, punktId, bruker.id, bruker.navn || bruker.epost);
    } else if (aksjon === 'slipp-lederskap') {
        standSync.slippLederskap(mote.id, bruker.id);
    } else if (aksjon === 'sett-side') {
        // Blaingen omfatter notebilder fra både sangbiblioteket og møtepunktet.
        const [punktVedlegg, sangVedlegg] = await Promise.all([
            vedleggRepo.hentForPunkt(req.tenant.id, punktId),
            punkt.sangId ? vedleggRepo.hentForSang(req.tenant.id, punkt.sangId) : [],
        ]);
        const antallBilder = [...sangVedlegg, ...punktVedlegg].filter(erNotebilde).length;
        const raw = parseInt(req.body.sideIndex, 10);
        const sideIndex = Math.max(0, Math.min(Number.isInteger(raw) ? raw : 0, antallBilder - 1));
        const ok = standSync.settSide(mote.id, punktId, sideIndex, bruker.id);
        if (!ok) return res.status(409).json({ ok: false, feil: 'ikke_leder' });
    } else if (aksjon === 'sett-rulling') {
        const ok = standSync.settRulling(mote.id, punktId, parseFloat(req.body.rullefraksjon), bruker.id);
        if (!ok) return res.status(409).json({ ok: false, feil: 'ikke_leder' });
        // Rulling kommer flere ganger i sekundet, så den bruker den lette
        // kanalen som ikke rører databasen — se kringkastStandSide i src/ws.js.
        kringkastStandSide(mote.id);
        return res.json({ ok: true, standSide: standSync.hent(mote.id) });
    } else {
        return res.status(400).json({ ok: false });
    }

    await kringkastOppdatering(mote.id);
    res.json({ ok: true, standSide: standSync.hent(mote.id) });
});

// Nok til livlig sidebytting under en øving, lite nok til at fetch-kall fra
// et skript ikke kan flomme WebSocket-kringkastingen.
const STAND_HANDLINGER_PER_MINUTT = 60;

/**
 * Lagrer en brukers private merknader (streker + tekstpunkter) på ETT
 * vedlegg. Autolagres fra klienten — ingen full sideoppfriskning, derfor
 * JSON fram og tilbake i stedet for redirect.
 */
router.post('/:id/punkt/:punktId/vedlegg/:vedleggId/merknad', async (req, res) => {
    const bruker = res.locals.session.user;
    if (!bruker || !sjekkCsrf(req)) return res.status(403).json({ ok: false });

    if (!await innenfor(`merknad:${bruker.id}`, STAND_HANDLINGER_PER_MINUTT, 60000)) {
        return res.status(429).json({ ok: false, feil: 'for_mange_forsok' });
    }

    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    const punktId = Number(req.params.punktId);
    const punkt = mote && meetingsRepo.allePunkter(mote).find((p) => p.id === punktId);
    if (!punkt) return res.status(404).json({ ok: false });

    // Fila må henge på DETTE punktet, eller høre til biblioteksangen punktet er koblet til (samme regel som når fila
    // vises, se vedlegg-ruten under). Fram til 1.87 gjaldt bare det første, så merknader på noter fra sangbiblioteket,
    // som er de fleste, ble aldri lagret fra møtets notestativ («Ikke lagret»).
    const fil = await vedleggRepo.finn(req.tenant.id, req.params.vedleggId);
    const horerTil = fil && (fil.kjoreplan_item_id === punktId || (punkt.sangId && fil.sang_id === punkt.sangId));
    if (!horerTil) return res.status(404).json({ ok: false });

    // Grov størrelsesgrense — dette er vektordata (streker + tekst), ikke en
    // filopplasting, så noen hundre KB er en romslig, men ikke ubegrenset, tak.
    const raatekst = typeof req.body.data === 'string' ? req.body.data : '';
    if (raatekst.length > 300000) return res.status(413).json({ ok: false, feil: 'for_stor' });
    try {
        JSON.parse(raatekst); // må være gyldig JSON — ikke tolkes videre her, bare lagres
    } catch {
        return res.status(400).json({ ok: false, feil: 'ugyldig_json' });
    }

    await merknaderRepo.lagre(req.tenant.id, fil.id, bruker.id, raatekst);
    res.json({ ok: true });
});

/**
 * Viser/spiller av ett vedlegg. Banen bygges fra databaseraden, ALDRI fra
 * noe i URL-en utover den numeriske id-en — derfor er dette trygt mot
 * filbane-manipulasjon uansett hva klienten sender.
 */
// Toppbilde og logo: for alle som kan se møtet. Sjekken av typen må komme først: `hvilke` gir et
// vanlig objekt, og en adresse som /bilde/constructor ville ellers funnet noe på det.
router.get('/:id/bilde/:type', async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return visFeil(res, 404, 'feilside.mote');
    const fil = planbilder.gyldigType(req.params.type) ? planbilder.hvilke(req.tenant, mote)[req.params.type] : null;
    if (!fil) return visFeil(res, 404, 'feilside.vedlegg');
    planbilder.sendBilde(res, req.tenant.id, fil);
});

router.get('/:id/punkt/:punktId/vedlegg/:vedleggId', async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return visFeil(res, 404, 'feilside.mote');

    const punktId = Number(req.params.punktId);
    const punkt = meetingsRepo.allePunkter(mote).find((p) => p.id === punktId);
    if (!punkt) {
        return visFeil(res, 404, 'feilside.punkt');
    }

    const fil = await vedleggRepo.finn(req.tenant.id, req.params.vedleggId);
    // Filen må enten henge direkte på DETTE punktet, eller tilhøre den
    // biblioteksangen punktet er koblet til. Sang-filene serveres bevisst også
    // herfra og ikke bare fra /admin-sanger: den ruten krever ansatt-tilgang,
    // mens en musiker som skal lese arket typisk bare er «medlem». Tilgangen
    // henger her på at du har tilgang til MØTET filen er i bruk på.
    const horerTilPunktet = fil && fil.kjoreplan_item_id === punktId;
    const horerTilSangen = fil && punkt.sangId && fil.sang_id === punkt.sangId;
    if (!fil || (!horerTilPunktet && !horerTilSangen)) {
        return visFeil(res, 404, 'feilside.vedlegg');
    }

    const sti = horerTilSangen
        ? vedlegg.stiTilSang(req.tenant.id, punkt.sangId, fil.lagret_filnavn)
        : vedlegg.stiTil(req.tenant.id, punktId, fil.lagret_filnavn);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'private, max-age=3600');
    res.type(fil.mimetype);
    // Filnavnet i headeren er brukerstyrt tekst (opprinnelig_navn) — encodeURIComponent
    // hindrer at et navn med anførselstegn/linjeskift kan forstyrre selve HTTP-headeren.
    res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(fil.opprinnelig_navn)}`);
    res.sendFile(sti, (feil) => {
        if (feil && !res.headersSent) {
            // Logg den faktiske stien. «Fant ikke filen» uten å si HVOR appen
            // lette er nesten umulig å feilsøke på en server man ikke sitter
            // ved — særlig når feilen bare oppstår i produksjon.
            console.error(`Vedlegg ${fil.id} mangler på disk: ${sti} (${feil.code || feil.message})`);
            // Cache-Control over ble satt for SUKSESS-tilfellet før vi visste
            // utfallet — uten å overstyre den her ville en forbigående 404
            // (f.eks. filen midlertidig mangler på disk) blitt værende i
            // nettleserens cache i en hel time selv etter at filen kom
            // tilbake, siden en 404 med max-age=3600 caches akkurat som en 200.
            res.set('Cache-Control', 'no-store');
            visFeil(res, 404, 'feilside.fil');
        }
    });
});

// Notatet på ett punkt, lagret per (bruker, punkt). Privat til personen selv deler det (v1.88, se repos/punktNotater.js).
router.post('/:id/notat', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}`;
    const bruker = res.locals.session.user;
    if (!bruker) return res.redirect(tilbake);
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    // Punktet må tilhøre møtet i URL-en (som allerede er tenant-sjekket via
    // meetingsRepo.finn). Uten dette kunne en innlogget bruker lagre et notat
    // mot en kjøreplan-id fra en HELT annen tenant — notatet ville riktignok
    // bare vært lesbart for dem selv, men databasen ville fått rader som
    // krysser tenant-grensen, stikk i strid med isolasjonsgarantien.
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.redirect(`${req.tenant.basePath}/`);

    // allePunkter (v1.88): live-visningen har notatfeltet også mens øvelsen kjøres, og der ble notatet aldri lagret.
    const punktId = Number(req.body.punktId);
    if (!Number.isInteger(punktId) || !meetingsRepo.allePunkter(mote).some((p) => p.id === punktId)) {
        return res.redirect(tilbake);
    }

    // Delingen leses bare når skjemaet viste valget (markøren delSkjema). Live-visningen har det ikke, og skal ikke
    // gjøre et delt notat privat ved å lagre teksten. Bare rollene som gjelder DETTE møtet, kan velges.
    // '2' (v1.96.1) er skjemaet med bryteren «Del notatet»: uten kryss der er notatet privat, også når rollene under
    // den står krysset av (de er bare skjult). '1' er skjemaet fra 1.88, uten bryter.
    let deling;
    const markor = req.body.delSkjema;
    if (markor === '2' && req.body.del !== '1') {
        deling = { alle: false, rolleIder: [] };
    } else if (markor === '1' || markor === '2') {
        const gyldige = new Set((await staffingRolesRepo.hentForMote(req.tenant.id, mote.id)).map((r) => r.id));
        const valgte = [].concat(req.body.delRolle || []).map(Number).filter((id) => gyldige.has(id));
        deling = { alle: req.body.delAlle === '1', rolleIder: [...new Set(valgte)] };
    }
    // «Slett notatet» (v1.96.1) er det samme som å lagre det tomt: raden og delingen forsvinner.
    const tekst = req.body.slett === '1' ? '' : req.body.notat || '';
    const utfall = await punktNotaterRepo.settNotat(req.tenant.id, bruker.id, punktId, tekst, { meetingId: mote.id, deling });
    // De som følger møtet live, ser delte notater med én gang. Et privat notat angår ingen andre.
    if (utfall.delt || utfall.varDelt) await kringkastOppdatering(mote.id).catch(() => {});
    res.redirect(`${tilbake}#punkt-${punktId}`);
});

/**
 * Et notat skrevet uten nett kommer tilbake (v1.107, public/uten-nett.js): `punktId` (tom = notatet for hele møtet),
 * `fra` (teksten enheten startet fra), `tekst` og `skrevet` (ms). Er notatet endret et annet sted siden enheten hentet det,
 * beholdes begge tekstene (`utenNett.slaSammen`): ingenting personen skrev, skal forsvinne, og et nyere notat skal aldri
 * overskrives. Delingen er som i live-visningen: et notat som finnes, beholder sin, og et nytt får den huskede.
 * Under `/:id/notat`, så modulen Kjøreplan og utkastet (`stengUtkast`) gjelder. Feil er koder: klienten viser teksten under
 * «Kunne ikke lagres» ved 400, 404 og `for-lang`, og henter et nytt token ved 403.
 */
router.post('/:id/notat/synk', async (req, res) => {
    const bruker = res.locals.session.user;
    if (!bruker || !sjekkCsrf(req)) return res.status(403).json({ ok: false, feil: 'csrf' });
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.status(404).json({ ok: false, feil: 'mote' });

    const raa = req.body.punktId;
    let punktId = null;
    if (raa !== undefined && raa !== '') {
        punktId = tilId(raa);
        if (!punktId || !meetingsRepo.allePunkter(mote).some((p) => p.id === punktId)) return res.status(400).json({ ok: false, feil: 'punkt' });
    }
    const kort = (v) => (typeof v === 'string' ? v : '').trim().slice(0, punktNotaterRepo.MAKS_NOTAT);
    const skrevet = Number(req.body.skrevet);
    const naa = punktId ? await punktNotaterRepo.hentEtt(bruker.id, punktId) : await moteNotaterRepo.hent(bruker.id, mote.id);
    const { tekst, slattSammen } = utenNett.slaSammen({
        naa,
        fra: kort(req.body.fra),
        ny: kort(req.body.tekst),
        overskrift: res.locals.t('utenNett.skrevetUtenNett', {
            tid: utenNett.formaterSkrevet(Number.isFinite(skrevet) && skrevet > 0 ? skrevet : Date.now(), res.locals.valgtSprak),
        }),
    });
    if (tekst.length > punktNotaterRepo.MAKS_NOTAT) return res.json({ ok: false, feil: 'for-lang' });

    if (punktId) {
        const utfall = await punktNotaterRepo.settNotat(req.tenant.id, bruker.id, punktId, tekst, { meetingId: mote.id });
        if (utfall.delt || utfall.varDelt) await kringkastOppdatering(mote.id).catch(() => {});
    } else {
        await moteNotaterRepo.settNotat(req.tenant.id, bruker.id, mote.id, tekst);
    }
    res.json({ ok: true, tekst, slattSammen });
});

// Privat notat for HELE møtet — uavhengig av hvilket punkt som er aktivt,
// separat fra notatet per punkt over (se moteNotater-repoet).
router.post('/:id/mote-notat', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}`;
    const bruker = res.locals.session.user;
    if (!bruker) return res.redirect(tilbake);
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    // Samme resonnement som over: møtet må tilhøre denne tenanten.
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.redirect(`${req.tenant.basePath}/`);

    await moteNotaterRepo.settNotat(req.tenant.id, bruker.id, mote.id, req.body.notat || '');
    res.redirect(tilbake);
});

/**
 * Svar på en tildeling: «jeg kommer» eller «jeg kan ikke».
 *
 * Svaret registreres alltid på DEN INNLOGGEDE brukeren, aldri på en id fra
 * skjemaet — ellers kunne hvem som helst meldt avbud på andres vegne.
 */
router.post('/:id/svar', async (req, res) => {
    // Fra forsiden (v1.84): ja/nei rett i lista, og tilbake dit.
    const fraForsiden = req.body.tilbake === 'forside';
    const tilbake = fraForsiden ? `${req.tenant.basePath}/` : `${req.tenant.basePath}/mote/${req.params.id}`;
    const bruker = res.locals.session.user;
    if (!bruker || !sjekkCsrf(req)) return res.redirect(tilbake);

    // Skjemaet er borte for menigheter uten ja/nei, men et endepunkt som bare
    // er skjult er ikke stengt — en gammel fane eller et bokmerke ville ellers
    // kunne sette noen tilbake til «venter» der ingen kan svare.
    if (!req.tenant.settings.krevSvar) return res.redirect(tilbake);

    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.redirect(`${req.tenant.basePath}/`);

    const svar = req.body.svar === 'bekreftet' || req.body.svar === 'avslatt' ? req.body.svar : null;
    const roleId = Number(req.body.roleId);
    if (!svar || !Number.isInteger(roleId)) return res.redirect(tilbake);

    const notat = (req.body.svarNotat || '').trim().slice(0, 500);
    const ok = await meetingsRepo.settSvar(req.tenant.id, mote.id, bruker.id, roleId, svar, notat);
    if (!ok) return res.redirect(tilbake);

    if (svar === 'avslatt') {
        try {
            const [roller, godkjennere] = await Promise.all([
                staffing.hentForMote(req.tenant.id, mote.id),
                usersRepo.hentGodkjennere(req.tenant.id),
            ]);
            const rolle = roller.find((r) => r.id === roleId);
            await varsling.varsleOmAvbud(
                req.tenant, mote, bruker, rolle ? rolle.navn : 'en rolle', notat, godkjennere
            );
        } catch (feil) {
            // Avbudet er registrert; et manglende varsel skal ikke rulle det tilbake.
            console.error('Klarte ikke varsle om avbud:', feil.message);
        }
    }
    res.redirect(fraForsiden ? `${tilbake}?svart=${svar === 'bekreftet' ? 'ja' : 'nei'}` : `${tilbake}?svart=1`);
});

module.exports = router;
