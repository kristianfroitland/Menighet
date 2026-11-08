const { lagRouter } = require('../ruter');
const router = lagRouter();

const meetingsRepo = require('../repos/meetings');
const staffingRolesRepo = require('../repos/staffingRoles');
const usersRepo = require('../repos/users');
const utilgjengelighetRepo = require('../repos/utilgjengelighet');
const bemanning = require('../bemanning');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverMoteRedigering, kreverModul } = require('../middleware/tenant');
const { punktTider, ovelseOverlapp, formaterDato, kjoreplanTypeNavn, gyldigDato, gyldigTid, jsonForScript } = require('../helpers');
const crypto = require('crypto');
const planbilder = require('../planbilder');
const styringRepo = require('../repos/styring');
const { leggTilDager } = require('../moteserie');
const { kringkastOppdatering } = require('../ws');
const { lagProgramPdf } = require('../programPdf');
const easyworship = require('../easyworship');
const varsling = require('../varsling');
const malerRepo = require('../repos/kjoreplanMaler');
const serierRepo = require('../repos/moteserier');
const { beskrivMonster } = require('../moteserie');
const sangerRepo = require('../repos/sanger');
const punktRollerRepo = require('../repos/punktRoller');
const arrRepo = require('../repos/arrangementer');
const bemanningsforslag = require('../bemanningsforslag');
const vedleggRepo = require('../repos/kjoreplanVedlegg');
const vedlegg = require('../vedlegg');
const { lagOversetter } = require('../i18n');
const { visFeil } = require('../feilside');
const aktivitet = require('../aktivitet');

router.use(kreverMoteRedigering);

// Modulene (v1.63, src/moduler.js): hvilken modul hver del av møteredigeringen hører til.
// Selve møtet (redigeringssiden og detaljene) har ingen — det finnes så lenge «moter» gjør.
// Én sti per linje: `router.use` treffer hele stisegmenter, så '/:id/program' tar ikke
// '/:id/program.pdf'.
for (const [sti, modul] of [
    ['/:id/oppdater-bemanning', 'bemanning'],
    ['/:id/foresla-bemanning', 'bemanning'],
    ['/:id/legg-til-punkt', 'kjoreplan'],
    ['/:id/importer-mal', 'kjoreplan'],
    ['/:id/kopier-fra-mote', 'kjoreplan'],
    ['/:id/lagre-som-mal', 'kjoreplan'],
    ['/:id/sorter-punkter', 'kjoreplan'],
    ['/:id/oppdater-punkt', 'kjoreplan'],
    ['/:id/punkt', 'kjoreplan'],
    ['/:id/slett-punkt', 'kjoreplan'],
    ['/:id/flytt-punkt', 'kjoreplan'],
    ['/:id/bemanningstype', 'bemanning'],
    ['/:id/styring', 'kjoreplan'],
    ['/:id/ovelse', 'kjoreplan'],
    ['/:id/planbilde', 'kjoreplan'],
    ['/:id/planbilde-visning', 'kjoreplan'],
    ['/:id/slutt-tekst', 'kjoreplan'],
    ['/:id/program', 'kjoreplan'],
    ['/:id/program.pdf', 'kjoreplan'],
    ['/:id/easyworship.ewsx', 'sanger'],
]) router.use(sti, kreverModul(modul));

/**
 * Sang-id fra skjemaet, men KUN hvis sangen finnes i denne organisasjonen.
 *
 * Fremmednøkkelen i databasen godtar et hvilket som helst gyldig sang-id, også
 * en annen kundes — så uten dette oppslaget kunne en manipulert skjemaverdi
 * koblet et punkt til en fremmed organisasjons sang, og dermed eksponert
 * akkordarkene deres gjennom møtets egen vedlegg-rute.
 */
async function lesSangId(req) {
    const raa = parseInt(req.body.sangId, 10);
    if (!Number.isInteger(raa) || raa <= 0) return null;
    const sang = await sangerRepo.finn(req.tenant.id, raa);
    return sang ? sang.id : null;
}

/**
 * Arrangement fra skjemaet — kun hvis det finnes i denne organisasjonen OG
 * hører til sangen punktet faktisk er koblet til. Uten sangsjekken kunne et
 * punkt havnet på en helt annen sangs arrangement.
 */
async function lesArrangementId(req, sangId) {
    const raa = parseInt(req.body.arrangementId, 10);
    if (!Number.isInteger(raa) || raa <= 0 || !sangId) return null;
    const arr = await arrRepo.finn(req.tenant.id, raa);
    return arr && arr.sang_id === sangId ? arr.id : null;
}

/** Rollemerkingen fra skjemaet, silt mot organisasjonens egne roller. */
function lesPunktRoller(req) {
    var felt = req.body.punktRoller;
    if (!felt) return [];
    return (Array.isArray(felt) ? felt : [felt]).map(Number).filter(Number.isInteger);
}

/**
 * Fester rollemerking på nyopprettede punkter (mal-import og møtekopiering).
 * `nyeIder` kommer i samme rekkefølge som kildepunktene.
 */
async function knyttRollerTilNye(req, mote, nyeIder, kildePunkter) {
    const merkede = kildePunkter.some((p) => (p.rolleIder || []).length > 0);
    if (!merkede) return;
    // Rollene som gjelder DETTE møtet: en annen møtes egen type, eller en rolle fjernet herfra, følger ikke med.
    const gyldige = (await staffingRolesRepo.hentForMote(req.tenant.id, mote.id)).map((r) => r.id);
    for (let i = 0; i < nyeIder.length; i++) {
        const roller = kildePunkter[i] && kildePunkter[i].rolleIder;
        if (roller && roller.length > 0) await punktRollerRepo.sett(nyeIder[i], roller, gyldige);
    }
}

async function hentMoteEllerSendTilAdmin(req, res) {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) {
        // En side (GET) sier fra at møtet er borte — lenker til møter kommer fra
        // kalendere, varsler og e-post, og en stum omdirigering forklarte ingenting.
        // Et skjema (POST) sendes fortsatt tilbake til møtelista.
        if (req.method === 'GET') visFeil(res, 404, 'feilside.mote');
        else res.redirect(`${req.tenant.basePath}/admin`);
        return null;
    }
    return mote;
}

function finnPerson(personer, id) {
    return personer.find((p) => p.id === Number(id)) || null;
}

// ---------- Møteredigering ----------

router.get('/:id/rediger', async (req, res) => {
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const [roller, fjernedeRoller, personer, vanligeRoller, utilgjengeligeUserIder, maler, andreMoter, vedleggPerPunkt] = await Promise.all([
        staffingRolesRepo.hentForMote(req.tenant.id, mote.id),
        staffingRolesRepo.hentFjernetFraMote(req.tenant.id, mote.id),
        usersRepo.hentAlle(req.tenant.id),
        usersRepo.hentVanligeRoller(req.tenant.id),
        utilgjengelighetRepo.hentUtilgjengeligeUserIder(req.tenant.id, mote.dato),
        malerRepo.hentAlle(req.tenant.id),
        // Bare møter det faktisk er noe å kopiere FRA, og aldri dette møtet selv.
        // Nyeste først — det man vil gjenbruke er som regel forrige gudstjeneste.
        meetingsRepo.hentKopierbare(req.tenant.id, mote.id),
        vedleggRepo.hentForPunkter(req.tenant.id, meetingsRepo.allePunkter(mote).map((p) => p.id)),
    ]);
    const arrPerSang = await arrRepo.hentForSanger(req.tenant.id, meetingsRepo.allePunkter(mote).map((p) => p.sangId));

    // Del av en fast serie: si fra at endringer her bare gjelder dette møtet.
    const serie = mote.serieId ? await serierRepo.finn(req.tenant.id, mote.serieId) : null;
    if (serie) serie.beskrivelse = beskrivMonster(serie, res.locals.t);
    const rolle = (res.locals.session.user || {}).rolle;

    res.render('moteRediger', {
        mote,
        roller,
        personer,
        vanligeRoller,
        fjernedeRoller,
        utilgjengeligeUserIder,
        maler,
        andreMoter,
        vedleggPerPunkt,
        arrPerSang,
        serie,
        kanStyreSerier: ['admin', 'ansatt'].includes(rolle) || !!res.locals.session.masterAdmin,
        tider: punktTider(mote.tid, mote.kjoreplan),
        ovelseTider: mote.ovelse ? punktTider(mote.ovelse.tid, mote.ovelse.punkter) : null,
        ovelseOverlapp: ovelseOverlapp(mote),
        ovelseFeil: req.query.ovelseFeil === '1',
        typeFeil: req.query.typeFeil === '1',
        bildeFeil: vedlegg.feilkode(req.query.bildeFeil),
        planbilder,
        visteBilder: planbilder.adresser(`${req.tenant.basePath}/mote/${mote.id}/bilde`, planbilder.hvilke(req.tenant, mote)),
        skjulValg: planbilder.valgteSkjul(req.tenant, mote),
        vedleggFeil: vedlegg.feilkode(req.query.vedleggFeil),
        tillatteEndelser: vedlegg.TILLATT.annet.ext.join(', '),
        maksMb: vedlegg.MAKS_MB,
        detaljFeil: ['dato', 'tid'].includes(req.query.detaljFeil) ? req.query.detaljFeil : '',
        lagtTil: Number(req.query.lagtTil) || 0,
        malLagret: req.query.malLagret === '1',
        varselOversett: req.query.varselOversett || '',
        varselDobbel: req.query.varselDobbel || '',
        csrf: sikreCsrf(req),
        finnPerson,
        formaterDato,
        kjoreplanTypeNavn,
    });
});

router.post('/:id/oppdater-detaljer', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const notat = (req.body.notat || '').trim();
    const ny = {
        dato: (req.body.dato || mote.dato).trim(),
        tid: (req.body.tid || mote.tid).trim(),
        tittel: (req.body.tittel || '').trim(),
    };
    // Nettleserens dato-/tidsfelt sender gyldige verdier, men skjemaet kan sendes uten dem.
    if (!gyldigDato(ny.dato)) return res.redirect(`${tilbake}?detaljFeil=dato`);
    if (!gyldigTid(ny.tid)) return res.redirect(`${tilbake}?detaljFeil=tid`);
    await meetingsRepo.oppdaterDetaljer(req.tenant.id, mote.id, { ...ny, notat });
    // Beskrivelsen logges ikke — den endres ofte og sier lite om «hvem gjorde hva».
    if (ny.dato !== mote.dato) {
        await aktivitet.logg(req, res, 'mote.flyttet', { mote: aktivitet.moteVerdi(ny), fra: mote.dato });
    } else if (ny.tid !== String(mote.tid || '').slice(0, 5) || ny.tittel !== (mote.tittel || '')) {
        await aktivitet.logg(req, res, 'mote.endret', { mote: aktivitet.moteVerdi(ny) });
    }

    await varsling.varsleOmOmtaler(req.tenant, mote, res.locals.session.user.id, {
        nyTekst: notat,
        gammelTekst: mote.notat,
        personer: await usersRepo.hentAlle(req.tenant.id),
        hvor: 'beskrivelse',
    });
    res.redirect(tilbake);
});

// Skjemaet sender ett felt per rolle (`rolle_<roleId>_personer`, flere
// verdier). Server-siden er fasiten på både "kan ikke bookes" (utilgjengelig)
// og "kan kun ha én rolle" (dobbeltbooking) — begge håndheves her uansett hva
// klienten sendte inn, siden klientsjekken kun er en bekvemmelighet.
router.post('/:id/oppdater-bemanning', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const [roller, personer, utilgjengeligeUserIder] = await Promise.all([
        staffingRolesRepo.hentForMote(req.tenant.id, mote.id),
        usersRepo.hentAlle(req.tenant.id),
        utilgjengelighetRepo.hentUtilgjengeligeUserIder(req.tenant.id, mote.dato),
    ]);
    // Rollene er tenant-scopet fordi de hentes per tenant, men bruker-id-ene
    // kommer rått fra skjemaet — uten denne listen kunne en id fra en ANNEN
    // tenant (eller den skjulte master-admin-raden) skrives inn i tildelinger.
    const gyldigeUserIder = new Set(personer.map((p) => p.id));

    // Selve reglene ligger i src/bemanning.js, delt med matrisen — se
    // kommentaren der for hvorfor de ikke kan bo i denne ruten.
    const onskede = [];
    for (const rolle of roller) {
        const felt = req.body['rolle_' + rolle.id + '_personer'];
        if (!felt) continue;
        for (const userId of (Array.isArray(felt) ? felt : [felt]).map(Number)) {
            onskede.push({ roleId: rolle.id, userId });
        }
    }
    const { tildelinger: nyeTildelinger, antallOversett, dobbeltbookede } = bemanning.siler(onskede, {
        gyldigeUserIder,
        utilgjengelige: utilgjengeligeUserIder,
    });

    await meetingsRepo.settTildelinger(req.tenant.id, mote.id, nyeTildelinger);
    await aktivitet.loggBemanning(req, res, mote, mote.tildelinger, nyeTildelinger, roller, personer);
    await varsling.varsleOmBemanning(
        req.tenant,
        mote,
        res.locals.session.user.id,
        mote.tildelinger,
        nyeTildelinger,
        roller
    );
    // Dobbeltbooking er LOV (se `siler` i src/bemanning.js), men skjemaet sa
    // ingenting om at det hadde skjedd — matrisen viser et ⚠, møtesiden viste
    // ingenting. Da kunne en person bli satt på to roller ved et uhell uten at
    // noen så det før søndagen.
    const spm = [];
    if (antallOversett > 0) spm.push(`varselOversett=${antallOversett}`);
    if (dobbeltbookede.length > 0) spm.push(`varselDobbel=${dobbeltbookede.length}`);
    res.redirect(spm.length ? `${tilbake}?${spm.join('&')}` : tilbake);
});

// ---------- Egne bemanningstyper på dette møtet (v1.69) ----------

const MAKS_TYPENAVN = 100;

router.post('/:id/bemanningstype', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const navn = (req.body.navn || '').trim().slice(0, MAKS_TYPENAVN);
    const id = navn ? await staffingRolesRepo.opprettForMote(req.tenant.id, mote.id, navn) : null;
    res.redirect(id ? `${tilbake}#bemanningstyper` : `${tilbake}?typeFeil=1#bemanningstyper`);
});

// Virker på begge slags: en type som er møtets egen, slettes; en av organisasjonens tas bare bort herfra.
router.post('/:id/bemanningstype/:rolleId/fjern', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const roller = await staffingRolesRepo.hentForMote(req.tenant.id, mote.id);
    const rolle = roller.find((r) => r.id === Number(req.params.rolleId));
    if (!rolle) return res.redirect(tilbake);

    // Først av vakten, som ellers på møtet: da får de som sto der, beskjed, og det står i loggen.
    const igjen = mote.tildelinger.filter((td) => td.roleId !== rolle.id);
    if (igjen.length !== mote.tildelinger.length) {
        await meetingsRepo.settTildelinger(req.tenant.id, mote.id, igjen);
        await aktivitet.loggBemanning(req, res, mote, mote.tildelinger, igjen, roller, await usersRepo.hentAlle(req.tenant.id));
        await varsling.varsleOmBemanning(req.tenant, mote, res.locals.session.user.id, mote.tildelinger, igjen, roller);
    }
    if (rolle.meeting_id === mote.id) await staffingRolesRepo.slettForMote(req.tenant.id, mote.id, rolle.id);
    else await staffingRolesRepo.fjernFraMote(req.tenant.id, mote.id, rolle.id);
    await kringkastOppdatering(mote.id);
    res.redirect(`${tilbake}#bemanningstyper`);
});

router.post('/:id/bemanningstype/:rolleId/tilbake', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    await staffingRolesRepo.leggTilbakePaMote(req.tenant.id, mote.id, Number(req.params.rolleId));
    res.redirect(`${tilbake}#bemanningstyper`);
});

/**
 * Foreslår bemanning for rollene som står tomme.
 *
 * Svarer med JSON og lagrer INGENTING — forslaget spilles inn i skjemaet, og
 * admin må se over og lagre selv. Se src/bemanningsforslag.js for hvorfor.
 */
router.post('/:id/foresla-bemanning', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ ok: false });
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.status(404).json({ ok: false });

    const resultat = await bemanningsforslag.foreslaa(req.tenant.id, mote);
    res.json({ ok: true, ...resultat });
});

router.post('/:id/legg-til-punkt', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const tittel = (req.body.tittel || '').trim();
    const type = (req.body.type || 'annet').trim();
    const toneart = (req.body.toneart || '').trim();
    const tempoRaw = parseInt(req.body.tempoBpm, 10);
    const tempoBpm = Number.isInteger(tempoRaw) && tempoRaw > 0 && tempoRaw <= 400 ? tempoRaw : null;
    const taktart = (req.body.taktart || '').trim();
    const notat = (req.body.punktNotat || '').trim();
    const varighetRaw = parseInt(req.body.varighetMin, 10);
    const varighetMin = Number.isInteger(varighetRaw) && varighetRaw > 0 ? varighetRaw : null;
    // Øvelsen fjernet i en annen fane: punktet skal ikke havne i selve møtet i stedet.
    const erOvelse = req.body.del === 'ovelse';
    if (erOvelse && !mote.ovelse) return res.redirect(tilbake);
    if (tittel) {
        const sangId = await lesSangId(req);
        await meetingsRepo.leggTilPunkt(req.tenant.id, mote.id, {
            tittel, type, sangId,
            arrangementId: await lesArrangementId(req, sangId),
            toneart, tempoBpm, taktart, notat, varighetMin, erOvelse,
        });
        await varsling.varsleOmOmtaler(req.tenant, mote, res.locals.session.user.id, {
            nyTekst: notat,
            gammelTekst: '',
            personer: await usersRepo.hentAlle(req.tenant.id),
            hvor: { punkt: tittel },
        });
    }
    res.redirect(erOvelse ? `${tilbake}#ovelse` : tilbake);
});

// ---------- Øvelse før møtet ----------

router.post('/:id/ovelse', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const dato = (req.body.ovelseDato || '').trim();
    const tid = (req.body.ovelseTid || '').trim();
    if (!gyldigDato(dato) || !gyldigTid(tid)) return res.redirect(`${tilbake}?ovelseFeil=1#ovelse`);
    await meetingsRepo.settOvelse(req.tenant.id, mote.id, { dato, tid });
    res.redirect(`${tilbake}#ovelse`);
});

router.post('/:id/ovelse/fjern', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    for (const punkt of mote.ovelse ? mote.ovelse.punkter : []) {
        for (const fil of await vedleggRepo.hentForPunkt(req.tenant.id, punkt.id)) {
            await vedlegg.slettFraDisk(req.tenant.id, punkt.id, fil.lagret_filnavn);
        }
    }
    await meetingsRepo.fjernOvelse(req.tenant.id, mote.id);
    res.redirect(tilbake);
});

// ---------- Toppbilde og logo for dette møtet ----------

router.post('/:id/planbilde/:type', (req, res, next) => {
    vedlegg.upload(req, res, (feil) => {
        if (!feil) return next();
        res.redirect(`${req.tenant.basePath}/mote/${req.params.id}/rediger?bildeFeil=${vedlegg.opplastingsfeil(feil)}#planbilder`);
    });
}, async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req) || !planbilder.gyldigType(req.params.type)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const feilkode = planbilder.sjekk(req.file);
    if (feilkode) return res.redirect(`${tilbake}?bildeFeil=${feilkode}#planbilder`);

    const gammel = req.params.type === 'toppbilde' ? mote.planToppbilde : mote.planLogo;
    await meetingsRepo.settPlanbilde(req.tenant.id, mote.id, req.params.type, await vedlegg.lagrePlanbilde(req.tenant.id, req.file));
    if (gammel) await vedlegg.slettPlanbilde(req.tenant.id, gammel);
    res.redirect(`${tilbake}#planbilder`);
});

router.post('/:id/planbilde/:type/fjern', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req) || !planbilder.gyldigType(req.params.type)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const gammel = req.params.type === 'toppbilde' ? mote.planToppbilde : mote.planLogo;
    await meetingsRepo.settPlanbilde(req.tenant.id, mote.id, req.params.type, null);
    if (gammel) await vedlegg.slettPlanbilde(req.tenant.id, gammel);
    res.redirect(`${tilbake}#planbilder`);
});

// Teksten på siste linje under punktene (v1.71), for møtet eller øvelsen. Tomt felt = «Ferdig ca.».
const MAKS_SLUTT_TEKST = 80;
router.post('/:id/slutt-tekst', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const del = req.body.del === 'ovelse' ? 'ovelse' : 'mote';
    const tekst = String(req.body.tekst || '').replace(/\s+/g, ' ').trim().slice(0, MAKS_SLUTT_TEKST);
    await meetingsRepo.settSluttTekst(req.tenant.id, mote.id, del, tekst);
    res.redirect(`${tilbake}#${del === 'ovelse' ? 'ovelse-liste' : 'kjoreplan-liste'}`);
});

// Hva som skjules under toppbildet i PDF-en og på programsiden (v1.71). Går foran valget under Merkevare.
router.post('/:id/planbilde-visning', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    await meetingsRepo.settPlanSkjul(req.tenant.id, mote.id, planbilder.lesSkjul(req.body.skjul));
    res.redirect(`${tilbake}#planbilder`);
});

// ---------- Maler, kopiering og sortering ----------

/** Setter inn punktene fra en mal bakerst i kjøreplanen. */
router.post('/:id/importer-mal', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const mal = await malerRepo.finn(req.tenant.id, req.body.malId || '');
    if (!mal) return res.redirect(tilbake);

    // Øvelsen følger med, som ved «Kopier fra et annet møte»: har møtet ingen, får det malens klokkeslett og
    // avstand til møtet; har det en, legges malens øvelsespunkter nederst i den.
    const ovelse = !mote.ovelse ? malerRepo.ovelseForDato(mal, mote.dato) : null;
    if (ovelse) await meetingsRepo.settOvelse(req.tenant.id, mote.id, ovelse);
    const kilde = malerRepo.punkterFraMal(mal, !!(mote.ovelse || ovelse));
    const nyeIder = await meetingsRepo.leggTilPunkter(req.tenant.id, mote.id, kilde);
    await knyttRollerTilNye(req, mote, nyeIder, kilde);
    const antall = nyeIder.length;
    await kringkastOppdatering(mote.id);
    res.redirect(`${tilbake}?lagtTil=${antall}`);
});

/** Kopierer hele kjøreplanen fra et annet møte i samme organisasjon. */
router.post('/:id/kopier-fra-mote', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    // Kilden hentes tenant-scopet, så et møte-id fra en annen organisasjon
    // gir ingen treff i stedet for å lekke kjøreplanen deres inn hit.
    const kilde = await meetingsRepo.finn(req.tenant.id, req.body.kildeMoteId || '');
    if (!kilde || kilde.id === mote.id) return res.redirect(tilbake);

    // `egen*` og ikke den oppløste verdien — ellers ville en kopiert sang få
    // kildemøtets arvede toneart låst inn som en fast overstyring. Se
    // tilPunktObjekt i src/repos/meetings.js.
    const kildePunkter = meetingsRepo.allePunkter(kilde).map((p) => ({
        tittel: p.tittel, type: p.type, sangId: p.sangId,
        toneart: p.egenToneart, tempoBpm: p.egenTempoBpm, taktart: p.egenTaktart,
        notat: p.notat, varighetMin: p.varighetMin, rolleIder: p.rolleIder || [], erOvelse: p.erOvelse,
    }));
    // Øvelsen følger med. Har dette møtet ingen ennå, får den samme klokkeslett og samme avstand til
    // møtet som i kilden (lørdagen før); har det en, legges punktene nederst i den, som for møteplanen.
    if (kilde.ovelse && !mote.ovelse) {
        const dager = Math.round((Date.parse(kilde.ovelse.dato) - Date.parse(kilde.dato)) / 86400000);
        await meetingsRepo.settOvelse(req.tenant.id, mote.id, { dato: leggTilDager(mote.dato, dager), tid: kilde.ovelse.tid });
    }
    const nyeIder = await meetingsRepo.leggTilPunkter(req.tenant.id, mote.id, kildePunkter);
    await knyttRollerTilNye(req, mote, nyeIder, kildePunkter);
    const antall = nyeIder.length;
    await kringkastOppdatering(mote.id);
    res.redirect(`${tilbake}?lagtTil=${antall}`);
});

/** Lagrer dagens kjøreplan som en gjenbrukbar mal. */
router.post('/:id/lagre-som-mal', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const navn = (req.body.malNavn || '').trim();
    const punkter = meetingsRepo.allePunkter(mote);
    if (!navn || (punkter.length === 0 && !mote.ovelse)) return res.redirect(tilbake);

    // Med øvelsen: punktene, klokkeslettet og hvor mange dager før møtet (v1.74).
    await malerRepo.opprettMedPunkter(req.tenant.id, {
        navn, notat: (req.body.malNotat || '').trim(), ovelse: malerRepo.ovelseFraMote(mote),
    }, punkter);
    res.redirect(`${tilbake}?malLagret=1`);
});

/**
 * Ny rekkefølge etter dra-og-slipp. Kalles med fetch() fra klienten, så den
 * svarer med JSON i stedet for en omdirigering — siden skal ikke hoppe mens
 * man holder på å sortere.
 */
router.post('/:id/sorter-punkter', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ ok: false });
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.status(404).json({ ok: false });

    let ider = req.body.rekkefolge || [];
    if (!Array.isArray(ider)) ider = String(ider).split(',');
    await meetingsRepo.settRekkefolge(req.tenant.id, mote.id, ider);
    await kringkastOppdatering(mote.id);
    // De nye klokkeslettene, så siden slipper å regne ut det samme en gang til.
    const etter = await meetingsRepo.finn(req.tenant.id, mote.id);
    const liste = meetingsRepo.listeMed(etter, ider.map(Number));
    res.json({ ok: true, tider: liste && punktTider(liste[0].erOvelse ? etter.ovelse.tid : etter.tid, liste) });
});

/**
 * Endrer et eksisterende punkt. Fantes ikke før — punkter kunne bare legges
 * til og slettes, så en @-omtale man glemte krevde at hele punktet ble laget
 * på nytt.
 */
router.post('/:id/oppdater-punkt', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const tittel = (req.body.tittel || '').trim();
    if (!tittel) return res.redirect(tilbake);
    const notat = (req.body.punktNotat || '').trim();
    const toneart = (req.body.toneart || '').trim();
    const tempoRaw2 = parseInt(req.body.tempoBpm, 10);
    const tempoBpm = Number.isInteger(tempoRaw2) && tempoRaw2 > 0 && tempoRaw2 <= 400 ? tempoRaw2 : null;
    const taktart = (req.body.taktart || '').trim();
    const varighetRaw = parseInt(req.body.varighetMin, 10);

    const valgtSangId = await lesSangId(req);
    const for_ = await meetingsRepo.oppdaterPunkt(req.tenant.id, mote.id, req.body.punktId, {
        tittel,
        type: (req.body.type || 'annet').trim(),
        sangId: valgtSangId,
        arrangementId: await lesArrangementId(req, valgtSangId),
        toneart,
        tempoBpm,
        taktart,
        notat,
        varighetMin: Number.isInteger(varighetRaw) && varighetRaw > 0 ? varighetRaw : null,
    });
    if (!for_) return res.redirect(tilbake);

    // Rollene silles mot organisasjonens egne — se punktRoller.sett().
    const alleRoller = await staffingRolesRepo.hentForMote(req.tenant.id, mote.id);
    await punktRollerRepo.sett(for_.id, lesPunktRoller(req), alleRoller.map((r) => r.id));

    // Kun omtaler som er NYE siden forrige lagring varsles — retter man en
    // skrivefeil i notatet, skal ikke alle som står nevnt pinges på nytt.
    await varsling.varsleOmOmtaler(req.tenant, mote, res.locals.session.user.id, {
        nyTekst: notat,
        gammelTekst: for_.notat || '',
        personer: await usersRepo.hentAlle(req.tenant.id),
        hvor: { punkt: tittel },
    });
    await kringkastOppdatering(mote.id);
    res.redirect(tilbake);
});

// ---------- Vedlegg på et kjøreplanpunkt (akkordark/noter, øvingsspor) ----------

/**
 * Multer kjøres som egen middleware foran handleren, ikke inni den, slik at
 * feil fra selve opplastingen (f.eks. for stor fil) kan gis en forklarende
 * norsk feilmelding i stedet for den generiske 500-siden fra den globale
 * feilhåndtereren.
 */
router.post('/:id/punkt/:punktId/vedlegg', (req, res, next) => {
    vedlegg.upload(req, res, (feil) => {
        if (!feil) return next();
        res.redirect(`${req.tenant.basePath}/mote/${req.params.id}/rediger?vedleggFeil=${vedlegg.opplastingsfeil(feil)}`);
    });
}, async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    // Punktet må tilhøre DETTE møtet — samme resonnement som i oppdaterPunkt:
    // uten sjekken kunne en id fra et annet møte (også en annen kundes)
    // brukes til å henge en fil på et punkt man ikke har tilgang til.
    const punktId = Number(req.params.punktId);
    const punkt = meetingsRepo.allePunkter(mote).find((p) => p.id === punktId);
    if (!punkt) return res.redirect(tilbake);

    const type = ['node', 'lydspor', 'annet'].includes(req.body.vedleggType) ? req.body.vedleggType : 'annet';
    const feilkode = vedlegg.valider(type, req.file);
    if (feilkode) return res.redirect(`${tilbake}?vedleggFeil=${feilkode}`);

    const lagretFilnavn = await vedlegg.lagre(req.tenant.id, punktId, req.file);
    await vedleggRepo.opprett(req.tenant.id, punktId, {
        type,
        etikett: req.body.etikett,
        opprinneligNavn: req.file.originalname,
        lagretFilnavn,
        // Kanonisk type utledet av filendelsen, IKKE req.file.mimetype — den
        // er bare det klienten selv oppga, og trengs ikke stemme (se
        // kommentaren ved kanoniskMimetype i src/vedlegg.js).
        mimetype: vedlegg.kanoniskMimetype(vedlegg.tilFilendelse(req.file.originalname)),
        storrelseBytes: req.file.size,
        lastetOppAv: res.locals.session.user.id,
    });
    res.redirect(tilbake);
});

router.post('/:id/punkt/:punktId/vedlegg/:vedleggId/slett', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const punktId = Number(req.params.punktId);
    if (!meetingsRepo.allePunkter(mote).some((p) => p.id === punktId)) return res.redirect(tilbake);

    const fil = await vedleggRepo.finn(req.tenant.id, req.params.vedleggId);
    // Både tenant- og punkt-tilhørighet sjekkes — en vedlegg-id fra et annet
    // punkt (selv innenfor samme møte) skal ikke kunne slettes herfra.
    if (!fil || fil.kjoreplan_item_id !== punktId) return res.redirect(tilbake);

    await vedleggRepo.slett(req.tenant.id, fil.id);
    await vedlegg.slettFraDisk(req.tenant.id, punktId, fil.lagret_filnavn);
    res.redirect(tilbake);
});

/**
 * Ny rekkefølge på sidene i ett notark (dra-og-slipp i redigeringen). Kun
 * for akkordark/noter ('node') — lydspor og «annet» har ingen sidevisning
 * å omrokkere.
 */
router.post('/:id/punkt/:punktId/vedlegg/sorter', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ ok: false });
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const punktId = Number(req.params.punktId);
    if (!meetingsRepo.allePunkter(mote).some((p) => p.id === punktId)) return res.status(404).json({ ok: false });

    let ider = req.body.rekkefolge || [];
    if (!Array.isArray(ider)) ider = String(ider).split(',');
    await vedleggRepo.settRekkefolge(req.tenant.id, punktId, ider);
    res.json({ ok: true });
});

router.post('/:id/slett-punkt', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    // Vedleggsradene i databasen ryddes automatisk opp av FK-cascaden når
    // punktet slettes, men filene på disk gjør IKKE det — uten dette laget
    // hvert slettet punkt med akkordark/lydfiler igjen foreldreløse filer på
    // disk for alltid, siden ingenting i appen kan referere til dem lenger.
    // Punktet MÅ høre til dette møtet FØR filene slettes: før v1.62 slettet en id fra et
    // annet møte filene der, mens punktet (og radene) ble stående — «Fant ikke filen».
    const punktId = Number(req.body.punktId);
    if (!meetingsRepo.allePunkter(mote).some((p) => p.id === punktId)) return res.redirect(tilbake);
    for (const fil of await vedleggRepo.hentForPunkt(req.tenant.id, punktId)) {
        await vedlegg.slettFraDisk(req.tenant.id, punktId, fil.lagret_filnavn);
    }

    await meetingsRepo.slettPunkt(req.tenant.id, mote.id, punktId);
    await kringkastOppdatering(mote.id);
    res.redirect(tilbake);
});

router.post('/:id/flytt-punkt', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    await meetingsRepo.flyttPunkt(req.tenant.id, mote.id, req.body.punktId || '', req.body.retning || '');
    res.redirect(tilbake);
});

// ---------- Live styring ----------

router.get('/:id/styring', async (req, res) => {
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const start = meetingsRepo.liveStart(mote);
    res.render('moteStyring', {
        mote,
        // Lista som kjøres live: møtet, eller øvelsen når styreren har valgt den (v1.75).
        punkter: meetingsRepo.livePunkter(mote),
        liveDel: start.del,
        styring: await styringRepo.les(req.tenant.id, mote.id, res.locals.session.user.id),
        signatur: styringSignatur(mote),
        tider: punktTider(start.tid, meetingsRepo.livePunkter(mote)),
        omtalePersoner: jsonForScript((await usersRepo.hentAlle(req.tenant.id)).map((p) => ({ navn: p.navn }))),
        csrf: sikreCsrf(req),
        formaterDato,
        kjoreplanTypeNavn,
        // Live-visningen er personlig/innlogget nå (ikke en delt nøkkel-lenke
        // lenger) — hver som åpner denne får sin egen økt generert server-side.
        liveUrl: `${req.tenant.basePath}/live/${mote.id}`,
    });
});

// Hva siden viser. Endrer det seg, tegnes siden på nytt hos dem som ikke selv trykket.
function styringSignatur(mote) {
    return crypto.createHash('sha1').update(JSON.stringify([mote.aktivtPunktId, mote.aktivtPunktStartetAt, mote.liveOvelse,
        meetingsRepo.livePunkter(mote).map((p) => [p.id, p.tittel, p.varighetMin, p.notat])])).digest('hex');
}

// Hvert andre sekund eller så fra siden: «jeg er her», og hvem som styrer. Se src/repos/styring.js.
router.post('/:id/styring/puls', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ ok: false });
    const be = ['auto', 'ja'].includes(req.body.be) ? req.body.be : null;
    const status = await styringRepo.puls(req.tenant.id, req.params.id, res.locals.session.user.id, { be });
    if (!status) return res.status(404).json({ ok: false });
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    res.json({ ok: true, ...status, signatur: styringSignatur(mote) });
});

router.post('/:id/styring/svar', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ ok: false });
    const bruker = res.locals.session.user.id;
    if (!(await styringRepo.svar(req.tenant.id, req.params.id, bruker, req.body.svar === 'ja'))) return res.status(404).json({ ok: false });
    res.json({ ok: true, ...(await styringRepo.puls(req.tenant.id, req.params.id, bruker)) });
});

// Fra X-knappen, og når den som venter forlater siden (sendBeacon: ingen venter på svaret).
router.post('/:id/styring/slipp', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ ok: false });
    await styringRepo.slipp(req.tenant.id, req.params.id, res.locals.session.user.id);
    res.json({ ok: true });
});

// ---------- Kontrollrommet (v1.72, src/routes/kontrollrom.js og public/kontrollrom.js) ----------

/** Det kontrollrommet trenger om møtet. Lagres på maskinen, så møtet kan styres videre uten nett. */
function styringData(req, res, mote) {
    const t = res.locals.t;
    const start = meetingsRepo.liveStart(mote);
    const liste = meetingsRepo.livePunkter(mote);
    return {
        ok: true,
        mote: { id: mote.id, navn: mote.tittel || formaterDato(mote.dato, t), tittel: mote.tittel || '', dato: mote.dato, tid: mote.tid },
        // Møtet eller øvelsen (v1.75). `harOvelse`: kontrollrommet viser bryteren.
        del: start.del,
        harOvelse: !!mote.ovelse,
        start: { dato: start.dato, tid: start.tid },
        punkter: liste.map((p) => ({
            id: p.id, tittel: p.tittel, type: kjoreplanTypeNavn(p.type, t), varighetMin: p.varighetMin || null, notat: p.notat || '',
        })),
        tider: punktTider(start.tid, liste),
        // Når øvelsen kjøres: møtet som kommer etter, så «Neste» på det siste punktet kan gå rett over, også uten nett.
        videre: start.del === 'ovelse' ? {
            del: 'mote',
            start: { dato: mote.dato, tid: mote.tid },
            punkter: mote.kjoreplan.map((p) => ({
                id: p.id, tittel: p.tittel, type: kjoreplanTypeNavn(p.type, t), varighetMin: p.varighetMin || null, notat: p.notat || '',
            })),
            tider: punktTider(mote.tid, mote.kjoreplan),
        } : null,
        aktivtPunktId: mote.aktivtPunktId,
        startet: mote.aktivtPunktId === null ? null : mote.aktivtPunktStartetAt,
        serverNaa: Date.now(),
        signatur: styringSignatur(mote),
        csrf: sikreCsrf(req),
    };
}

// Bare lesing, som når styringssiden tegnes: å åpne kontrollrommet endrer ingenting.
router.get('/:id/styring/data', async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.status(404).json({ ok: false });
    res.json({ ...styringData(req, res, mote), styring: await styringRepo.les(req.tenant.id, mote.id, res.locals.session.user.id) });
});

// Hvor langt tilbake et trykk uten nett kan ha skjedd. Litt fram tillates for klokker som går litt feil.
const SYNK_BAKOVER_MS = 24 * 3600 * 1000;
const SYNK_FRAMOVER_MS = 5 * 60 * 1000;

/**
 * Kontrollrommet sender en TILSTAND, ikke et trykk: dette punktet, startet da (ms, UTC), og varighetene som er endret
 * der (`varigheter`, JSON { punktId: minutter }). Slik kan trykk gjort uten nett sendes samlet etterpå, med tiden de
 * faktisk ble gjort, og noe som sendes to ganger, gjør ingen skade. Bare den som styrer: 409 med hvem som gjør det.
 */
router.post('/:id/styring/synk', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ ok: false });
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.status(404).json({ ok: false });
    const status = await styringRepo.puls(req.tenant.id, mote.id, res.locals.session.user.id);
    if (!status.min) return res.status(409).json({ ok: false, styring: status });

    // Møtet eller øvelsen (v1.75): også en del av tilstanden. Uten `del` gjelder den som kjøres nå.
    const onsketDel = req.body.del === 'ovelse' ? true : req.body.del === 'mote' ? false : mote.liveOvelse;
    if (onsketDel && !mote.ovelse) return res.status(400).json({ ok: false });
    const liste = onsketDel ? mote.ovelse.punkter : mote.kjoreplan;
    const raa = req.body.punktId;
    let punktId = null;
    if (raa !== undefined && raa !== null && raa !== '') {
        punktId = Number(raa);
        // Bare et punkt i lista som kjøres, som «sett aktiv» i styringen.
        if (!Number.isInteger(punktId) || !liste.some((p) => p.id === punktId)) return res.status(400).json({ ok: false });
    }
    if (onsketDel !== mote.liveOvelse) {
        await meetingsRepo.settLiveDel(req.tenant.id, mote.id, onsketDel);
        mote.liveOvelse = onsketDel;
    }
    let varigheter = {};
    try { varigheter = JSON.parse(req.body.varigheter || '{}'); } catch (feil) { varigheter = {}; }
    if (varigheter && typeof varigheter === 'object' && !Array.isArray(varigheter)) {
        // Bare punkter i lista som kjøres, og bare gyldige varigheter (som i styringen: 1–1440 minutter, aldri ingen).
        const endringer = Object.entries(varigheter)
            .map(([id, min]) => [Number(id), lesVarighet(min)])
            .filter(([id, min]) => min && liste.some((p) => p.id === id));
        if (endringer.length) await meetingsRepo.settVarigheter(req.tenant.id, mote.id, endringer);
    }
    if (punktId === null) {
        await meetingsRepo.settAktivtPunkt(req.tenant.id, mote.id, null);
    } else {
        const naa = Date.now();
        const ms = req.body.startet === '' || req.body.startet === undefined ? NaN : Number(req.body.startet);
        const startet = Number.isFinite(ms) && ms >= naa - SYNK_BAKOVER_MS && ms <= naa + SYNK_FRAMOVER_MS ? Math.min(ms, naa) : naa;
        await meetingsRepo.settAktivtPunkt(req.tenant.id, mote.id, punktId, startet);
    }
    await kringkastOppdatering(mote.id);
    res.json({ ...styringData(req, res, await meetingsRepo.finn(req.tenant.id, mote.id)), styring: status });
});

/** Alt som endrer noe fra styringen, går gjennom denne: bare den som styrer, kommer videre. */
async function hentMoteForStyrer(req, res) {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/styring`;
    if (!sjekkCsrf(req)) {
        res.redirect(tilbake);
        return null;
    }
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return null;
    const status = await styringRepo.puls(req.tenant.id, mote.id, res.locals.session.user.id);
    if (!status.min) {
        res.redirect(tilbake);
        return null;
    }
    return mote;
}

// Kjapp justering av tiden på punktet som går nå.
const TIDSJUSTERINGER = [-5, -1, 1, 5];

router.post('/:id/styring/tid', async (req, res) => {
    const mote = await hentMoteForStyrer(req, res);
    if (!mote) return;
    const endring = Number(req.body.endring);
    if (TIDSJUSTERINGER.includes(endring)) {
        await meetingsRepo.justerAktivtPunkt(req.tenant.id, mote.id, endring);
        await kringkastOppdatering(mote.id);
    }
    res.redirect(`${req.tenant.basePath}/mote/${mote.id}/styring`);
});

function lesVarighet(verdi) {
    const tall = parseInt(verdi, 10);
    return Number.isInteger(tall) && tall > 0 && tall <= 1440 ? tall : null;
}

router.post('/:id/styring/punkt', async (req, res) => {
    const mote = await hentMoteForStyrer(req, res);
    if (!mote) return;
    const tilbake = `${req.tenant.basePath}/mote/${mote.id}/styring`;
    const tittel = (req.body.tittel || '').trim();
    const notat = (req.body.punktNotat || '').trim();
    const punkt = meetingsRepo.livePunkter(mote).find((p) => p.id === Number(req.body.punktId));
    if (!punkt || (!tittel && !punkt.sangId)) return res.redirect(tilbake);
    await meetingsRepo.oppdaterPunktKjapt(req.tenant.id, mote.id, punkt.id, { tittel, varighetMin: lesVarighet(req.body.varighetMin), notat });
    await varsling.varsleOmOmtaler(req.tenant, mote, res.locals.session.user.id, {
        nyTekst: notat,
        gammelTekst: punkt.notat || '',
        personer: await usersRepo.hentAlle(req.tenant.id),
        hvor: { punkt: punkt.sangId ? punkt.tittel : tittel },
    });
    await kringkastOppdatering(mote.id);
    res.redirect(tilbake);
});

router.post('/:id/styring/nytt-punkt', async (req, res) => {
    const mote = await hentMoteForStyrer(req, res);
    if (!mote) return;
    const tittel = (req.body.tittel || '').trim();
    if (tittel) {
        await meetingsRepo.leggTilEtterAktivt(req.tenant.id, mote.id, { tittel, type: 'annet', varighetMin: lesVarighet(req.body.varighetMin) });
        await kringkastOppdatering(mote.id);
    }
    res.redirect(`${req.tenant.basePath}/mote/${mote.id}/styring`);
});

/** Møtet eller øvelsen live (v1.75). Bare den som styrer. Det aktive punktet nullstilles, for det hører til den andre lista. */
router.post('/:id/styring/del', async (req, res) => {
    const mote = await hentMoteForStyrer(req, res);
    if (!mote) return;
    const ovelse = req.body.del === 'ovelse';
    if ((ovelse && mote.ovelse) || (!ovelse && req.body.del === 'mote')) {
        if (ovelse !== mote.liveOvelse) {
            await meetingsRepo.settLiveDel(req.tenant.id, mote.id, ovelse);
            await kringkastOppdatering(mote.id);
        }
    }
    res.redirect(`${req.tenant.basePath}/mote/${mote.id}/styring`);
});

router.post('/:id/styring/handling', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}/styring`;
    const mote = await hentMoteForStyrer(req, res);
    if (!mote) return;

    const handling = req.body.handling || '';
    const punktIder = meetingsRepo.livePunkter(mote).map((k) => k.id);
    const naavaerendeIndeks = punktIder.indexOf(mote.aktivtPunktId);

    let nyttAktivtPunktId = mote.aktivtPunktId;
    if (handling === 'sett-aktiv') {
        // Punktet MÅ tilhøre dette møtet. Uten sjekken kunne en id fra et
        // annet møte (også en annen tenants) skrives rett inn — fremmednøkkelen
        // peker mot kjoreplan_items generelt og ville godtatt den — og en
        // ikke-numerisk verdi ble til NaN, som ga SQL-feil og en forespørsel
        // som aldri svarte. Begge deler er verifiserte, reelle feil.
        const onsket = Number(req.body.punktId);
        if (!Number.isInteger(onsket) || !punktIder.includes(onsket)) {
            return res.redirect(tilbake);
        }
        nyttAktivtPunktId = onsket;
    } else if (handling === 'neste') {
        if (naavaerendeIndeks === -1 && punktIder.length > 0) {
            nyttAktivtPunktId = punktIder[0];
        } else if (naavaerendeIndeks !== -1 && naavaerendeIndeks < punktIder.length - 1) {
            nyttAktivtPunktId = punktIder[naavaerendeIndeks + 1];
        } else if (mote.liveOvelse && mote.kjoreplan.length > 0) {
            // Etter det siste punktet i øvelsen går «Neste» rett over til møtet og starter det første punktet (v1.75),
            // så overgangen fra øvelse til show er ett trykk, også med fjernkontrollen.
            await meetingsRepo.settLiveDel(req.tenant.id, mote.id, false);
            nyttAktivtPunktId = mote.kjoreplan[0].id;
        }
    } else if (handling === 'forrige') {
        if (naavaerendeIndeks > 0) {
            nyttAktivtPunktId = punktIder[naavaerendeIndeks - 1];
        }
    } else if (handling === 'stopp') {
        nyttAktivtPunktId = null;
    }

    await meetingsRepo.settAktivtPunkt(req.tenant.id, mote.id, nyttAktivtPunktId);
    await kringkastOppdatering(mote.id);
    res.redirect(tilbake);
});

// ---------- Program (utskrift/PDF) ----------

router.get('/:id/program', async (req, res) => {
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const html = await renderProgramHtml(req, mote, req.app, { t: res.locals.t });
    res.send(html);
});

// Filnavnene når øvelsen og møtet lastes ned hver for seg (v1.68). Uten `del` er begge i samme fil.
const PDF_DELER = { ovelse: 'ovelse', mote: 'moteplan' };

router.get('/:id/program.pdf', async (req, res) => {
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const del = Object.keys(PDF_DELER).includes(req.query.del) ? req.query.del : null;
    if (del === 'ovelse' && !mote.ovelse) return visFeil(res, 404);

    const [roller, personer] = await Promise.all([
        staffingRolesRepo.hentForMote(req.tenant.id, mote.id),
        usersRepo.hentAlle(req.tenant.id),
    ]);

    try {
        const pdf = await lagProgramPdf({
            mote,
            roller,
            personer,
            tenant: req.tenant,
            formaterDato,
            kjoreplanTypeNavn,
            finnPerson,
            tider: punktTider(mote.tid, mote.kjoreplan),
            ovelseTider: mote.ovelse ? punktTider(mote.ovelse.tid, mote.ovelse.punkter) : null,
            bilder: planbilder.stier(req.tenant.id, planbilder.hvilke(req.tenant, mote)),
            skjul: planbilder.skjulte(req.tenant, mote),
            del,
            t: res.locals.t,
        });
        res.set('Content-Type', 'application/pdf');
        const filnavn = del ? `${PDF_DELER[del]}-${del === 'ovelse' ? mote.ovelse.dato : mote.dato}` : `program-${mote.dato}`;
        res.set('Content-Disposition', `attachment; filename="${filnavn}.pdf"`);
        res.send(pdf);
    } catch (feil) {
        console.error('PDF-generering feilet:', feil.message);
        if (!res.headersSent) {
            visFeil(res, 500, 'feilside.pdf');
        }
    }
});

// Møtets sanger som en EasyWorship 7-timeplan (v1.56), se src/easyworship.js.
// Filnavnet er bare datoen, slik EW-brukere pleier å navngi timeplanene sine.
router.get('/:id/easyworship.ewsx', async (req, res) => {
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    let fil;
    try {
        fil = await easyworship.lagEwsx(easyworship.sangerFraMote(mote));
    } catch (feil) {
        console.error('EasyWorship-eksport feilet:', feil.message);
        return visFeil(res, 500);
    }
    res.set('Content-Type', 'application/octet-stream');
    res.set('Content-Disposition', `attachment; filename="${mote.dato}.ewsx"`);
    res.send(fil);
});

async function renderProgramHtml(req, mote, app, valg = {}) {
    const [roller, personer] = await Promise.all([
        staffingRolesRepo.hentForMote(req.tenant.id, mote.id),
        usersRepo.hentAlle(req.tenant.id),
    ]);
    // Denne malen rendres via app.render(), ikke res.render() — da følger
    // ingenting fra res.locals med, og oversetteren må sendes eksplisitt.
    const t = valg.t || lagOversetter(null);
    return new Promise((resolve, reject) => {
        app.render(
            'moteProgram',
            { mote, roller, personer, finnPerson, formaterDato, kjoreplanTypeNavn, tider: punktTider(mote.tid, mote.kjoreplan), ovelseTider: mote.ovelse ? punktTider(mote.ovelse.tid, mote.ovelse.punkter) : null, visteBilder: planbilder.adresser(`${req.tenant.basePath}/mote/${mote.id}/bilde`, planbilder.hvilke(req.tenant, mote)), skjulte: planbilder.skjulte(req.tenant, mote), t, forUtskrift: !!valg.forUtskrift, tenant: req.tenant },
            (feil, html) => (feil ? reject(feil) : resolve(html))
        );
    });
}

module.exports = router;
