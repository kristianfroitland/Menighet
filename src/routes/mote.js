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
const varsling = require('../varsling');
const malerRepo = require('../repos/kjoreplanMaler');
const bolker = require('../bolker');
const { lesSangId, lesArrangementId, lesPunktFelter, lesBolkId, lesLovsangFyller, slettMedFiler } = require('../punktSkjema');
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
const intercomRepo = require('../repos/intercom');
const intercom = require('../intercom');
const liveTiderRepo = require('../repos/liveTider');
const tidsbruk = require('../tidsbruk');
const sceneBeskjed = require('../sceneBeskjed');
const gjestelenke = require('../gjestelenke');

router.use(kreverMoteRedigering);

// Modulene (v1.63, src/moduler.js): hvilken modul hver del av møteredigeringen hører til.
// Selve møtet (redigeringssiden og detaljene) har ingen — det finnes så lenge «moter» gjør.
// Én sti per linje: `router.use` treffer hele stisegmenter, så '/:id/program' tar ikke
// '/:id/program.pdf'.
for (const [sti, modul] of [
    ['/:id/oppdater-bemanning', 'bemanning'],
    ['/:id/foresla-bemanning', 'bemanning'],
    ['/:id/kjoreplan', 'kjoreplan'],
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
    ['/:id/tidsbruk', 'kjoreplan'],
    ['/:id/ovelse', 'kjoreplan'],
    ['/:id/planbilde', 'kjoreplan'],
    ['/:id/planbilde-visning', 'kjoreplan'],
    ['/:id/slutt-tekst', 'kjoreplan'],
    ['/:id/publiser', 'kjoreplan'],
    // Lenken til gjestene (v1.109).
    ['/:id/gjestelenke', 'kjoreplan'],
    ['/:id/program', 'kjoreplan'],
    ['/:id/program.pdf', 'kjoreplan'],
    // Kanalene på møtet (v1.93).
    ['/:id/intercom', 'intercom'],
]) router.use(sti, kreverModul(modul));

// lesSangId og lesArrangementId står i src/punktSkjema.js (v1.106), brukt også av siden for en bolk.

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

/**
 * Siden kjøreplanen eller øvelsen redigeres på (v1.94). Redigeringen viser bare en boks for hver, og skjemaene for punktene
 * sender tilbake hit.
 */
function planside(req, erOvelse) {
    return `${req.tenant.basePath}/mote/${req.params.id}/${erOvelse ? 'ovelse' : 'kjoreplan'}`;
}

/** Som `planside`, etter hvor punktet står. Finnes ikke punktet (feil id, eller slettet), avgjør `del` i skjemaet. */
function plansideFor(req, mote, punktId) {
    const punkt = mote ? meetingsRepo.allePunkter(mote).find((p) => p.id === Number(punktId)) : null;
    return planside(req, punkt ? punkt.erOvelse : req.body.del === 'ovelse');
}

function finnPerson(personer, id) {
    return personer.find((p) => p.id === Number(id)) || null;
}

// ---------- Møteredigering ----------

router.get('/:id/rediger', async (req, res) => {
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const [roller, fjernedeRoller, personer, vanligeRoller, utilgjengeligeUserIder] = await Promise.all([
        staffingRolesRepo.hentForMote(req.tenant.id, mote.id),
        staffingRolesRepo.hentFjernetFraMote(req.tenant.id, mote.id),
        usersRepo.hentAlle(req.tenant.id),
        usersRepo.hentVanligeRoller(req.tenant.id),
        utilgjengelighetRepo.hentUtilgjengeligeUserIder(req.tenant.id, mote.dato),
    ]);

    // Del av en fast serie: si fra at endringer her bare gjelder dette møtet.
    const serie = mote.serieId ? await serierRepo.finn(req.tenant.id, mote.serieId) : null;
    // Intercomkanalene på møtet (v1.93), bare med modulen.
    const motekanaler = req.tenant.moduler.has('intercom') ? await intercomRepo.hentMoteKanaler(req.tenant.id, mote.id) : [];
    if (serie) serie.beskrivelse = beskrivMonster(serie, res.locals.t);
    const rolle = (res.locals.session.user || {}).rolle;

    res.render('moteRediger', {
        mote,
        roller,
        personer,
        vanligeRoller,
        fjernedeRoller,
        utilgjengeligeUserIder,
        serie,
        kanStyreSerier: ['admin', 'ansatt'].includes(rolle) || !!res.locals.session.masterAdmin,
        tider: punktTider(mote.tid, mote.kjoreplan),
        ovelseTider: mote.ovelse ? punktTider(mote.ovelse.tid, mote.ovelse.punkter) : null,
        typeFeil: req.query.typeFeil === '1',
        bildeFeil: vedlegg.feilkode(req.query.bildeFeil),
        planbilder,
        visteBilder: planbilder.adresser(`${req.tenant.basePath}/mote/${mote.id}/bilde`, planbilder.hvilke(req.tenant, mote)),
        skjulValg: planbilder.valgteSkjul(req.tenant, mote),
        detaljFeil: ['dato', 'tid'].includes(req.query.detaljFeil) ? req.query.detaljFeil : '',
        varselOversett: req.query.varselOversett || '',
        varselDobbel: req.query.varselDobbel || '',
        csrf: sikreCsrf(req),
        finnPerson,
        formaterDato,
        kjoreplanTypeNavn,
        motekanaler,
        maksMotekanaler: intercomRepo.MAKS_MOTEKANALER,
        motekanalFeil: ['tomt', 'fullt'].includes(req.query.motekanalFeil) ? req.query.motekanalFeil : '',
    });
});

// ---------- Kjøreplanen og øvelsen på hver sin side (v1.94) ----------
// Redigeringen ble lang å bla i, så den viser bare en boks for hver (partials/planBokser). Rutene for punktene er de samme som
// før; de sender tilbake til siden punktet står på (`planside`/`plansideFor`).

async function visPlanside(req, res, del) {
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const punkter = del === 'ovelse' ? (mote.ovelse ? mote.ovelse.punkter : []) : mote.kjoreplan;
    const [roller, personer, maler, andreMoter, vedleggPerPunkt, arrPerSang] = await Promise.all([
        staffingRolesRepo.hentForMote(req.tenant.id, mote.id),
        usersRepo.hentAlle(req.tenant.id),
        del === 'mote' ? malerRepo.hentAlle(req.tenant.id) : [],
        // Bare møter det faktisk er noe å kopiere FRA, og aldri dette møtet selv.
        // Nyeste først — det man vil gjenbruke er som regel forrige gudstjeneste.
        del === 'mote' ? meetingsRepo.hentKopierbare(req.tenant.id, mote.id) : [],
        vedleggRepo.hentForPunkter(req.tenant.id, punkter.map((p) => p.id)),
        arrRepo.hentForSanger(req.tenant.id, punkter.map((p) => p.sangId)),
    ]);
    res.render('moteKjoreplan', {
        del,
        mote,
        roller,
        personer,
        maler,
        andreMoter,
        vedleggPerPunkt,
        arrPerSang,
        tider: punktTider(mote.tid, mote.kjoreplan),
        ovelseTider: mote.ovelse ? punktTider(mote.ovelse.tid, mote.ovelse.punkter) : null,
        ovelseOverlapp: ovelseOverlapp(mote),
        ovelseFeil: req.query.ovelseFeil === '1',
        vedleggFeil: vedlegg.feilkode(req.query.vedleggFeil),
        tillatteEndelser: vedlegg.TILLATT.annet.ext.join(', '),
        maksMb: vedlegg.MAKS_MB,
        lagtTil: Number(req.query.lagtTil) || 0,
        malLagret: req.query.malLagret === '1',
        csrf: sikreCsrf(req),
        formaterDato,
        kjoreplanTypeNavn,
    });
}

router.get('/:id/kjoreplan', (req, res) => visPlanside(req, res, 'mote'));
router.get('/:id/ovelse', (req, res) => visPlanside(req, res, 'ovelse'));

// ---------- Intercomkanalene på møtet (v1.93) ----------
// Lages her og finnes bare for dette møtet: de er med i intercomen på møtedagen og øvelsesdagen, for dem som står på møtet
// (i kanalens roller, eller alle uten roller). Regelen står i intercomRepo.hentRolletilgang. Etter hver endring får alle som er
// koblet til, den nye lista med én gang (intercom.oppdaterKanaler).

async function motekanalFerdig(req, res, feil) {
    await intercom.oppdaterKanaler(req.tenant.id);
    res.redirect(`${req.tenant.basePath}/mote/${req.params.id}/rediger${feil ? `?motekanalFeil=${feil}` : ''}#intercom`);
}

router.post('/:id/intercom', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/mote/${req.params.id}/rediger#intercom`);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const id = await intercomRepo.opprettMoteKanal(req.tenant.id, mote.id, req.body.navn);
    await motekanalFerdig(req, res, id === null ? 'tomt' : id === 'fullt' ? 'fullt' : '');
});

router.post('/:id/intercom/:kanalId/lagre', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/mote/${req.params.id}/rediger#intercom`);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const ok = await intercomRepo.lagreMoteKanal(req.tenant.id, mote.id, req.params.kanalId, {
        navn: req.body.navn, rolleIder: [].concat(req.body.rolle || []),
    });
    await motekanalFerdig(req, res, ok || intercomRepo.rensNavn(req.body.navn) ? '' : 'tomt');
});

router.post('/:id/intercom/:kanalId/slett', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/mote/${req.params.id}/rediger#intercom`);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    await intercomRepo.slettMoteKanal(req.tenant.id, mote.id, req.params.kanalId);
    await motekanalFerdig(req, res, '');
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
    const tilbake = planside(req, req.body.del === 'ovelse');
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const { tittel, type, toneart, tempoBpm, taktart, notat, varighetMin } = lesPunktFelter(req);
    // Øvelsen fjernet i en annen fane: punktet skal ikke havne i selve møtet i stedet.
    const erOvelse = req.body.del === 'ovelse';
    if (erOvelse && !mote.ovelse) return res.redirect(tilbake);
    if (tittel) {
        const sangId = await lesSangId(req);
        // I en bolk (v1.106): `bolkId` må være en bolk øverst i samme liste, ellers lages ingenting.
        const id = await meetingsRepo.leggTilPunkt(req.tenant.id, mote.id, {
            tittel, type, sangId,
            arrangementId: await lesArrangementId(req, sangId),
            toneart, tempoBpm, taktart, notat, varighetMin, erOvelse,
            bolkId: lesBolkId(req), lovsangFyller: req.body.lovsangFyller === '1',
        });
        if (!id) return res.redirect(tilbake);
        await aktivitet.logg(req, res, 'plan.punktLagtTil', { mote: aktivitet.moteVerdi(mote), punkt: tittel, erOvelse });
        await varsling.varsleOmOmtaler(req.tenant, mote, res.locals.session.user.id, {
            nyTekst: notat,
            gammelTekst: '',
            personer: await usersRepo.hentAlle(req.tenant.id),
            hvor: { punkt: tittel },
        });
    }
    res.redirect(tilbake);
});

// ---------- Øvelse før møtet ----------

router.post('/:id/ovelse', async (req, res) => {
    const tilbake = planside(req, true);
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    const dato = (req.body.ovelseDato || '').trim();
    const tid = (req.body.ovelseTid || '').trim();
    if (!gyldigDato(dato) || !gyldigTid(tid)) return res.redirect(`${tilbake}?ovelseFeil=1`);
    await meetingsRepo.settOvelse(req.tenant.id, mote.id, { dato, tid });
    res.redirect(tilbake);
});

router.post('/:id/ovelse/fjern', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(planside(req, true));
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;

    for (const punkt of mote.ovelse ? mote.ovelse.punkter : []) {
        for (const fil of await vedleggRepo.hentForPunkt(req.tenant.id, punkt.id)) {
            await vedlegg.slettFraDisk(req.tenant.id, punkt.id, fil.lagret_filnavn);
        }
    }
    await meetingsRepo.fjernOvelse(req.tenant.id, mote.id);
    if (mote.ovelse) await aktivitet.logg(req, res, 'plan.ovelseFjernet', { mote: aktivitet.moteVerdi(mote) });
    // Øvelsen er borte, så tilbake til redigeringen, der boksen nå sier «Legg til».
    res.redirect(`${req.tenant.basePath}/mote/${req.params.id}/rediger#plan`);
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

// Kjøreplanen som utkast (v1.82, src/planUtkast.js): publiser, eller gjør til utkast igjen. Publiseringen varsler alle i
// bemanningen (ikke den som publiserte), og live-visningen oppdateres med én gang. Fra møtesiden eller redigeringen.
router.post('/:id/publiser', async (req, res) => {
    const tilbake = req.body.tilbake === 'mote' ? `${req.tenant.basePath}/mote/${req.params.id}`
        : req.body.tilbake === 'kjoreplan' ? planside(req, false) : `${req.tenant.basePath}/mote/${req.params.id}/rediger`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const publisert = req.body.publisert === '1';
    if (await meetingsRepo.settPlanPublisert(req.tenant.id, mote.id, publisert)) {
        if (publisert) {
            const mottakere = (mote.tildelinger || []).map((t) => t.userId);
            await varsling.varsleOmPublisering(req.tenant, mote, res.locals.session.user.id, mottakere);
        }
        await aktivitet.logg(req, res, publisert ? 'mote.planPublisert' : 'mote.planUtkast', { mote: aktivitet.moteVerdi(mote) });
        await kringkastOppdatering(mote.id);
    }
    res.redirect(tilbake);
});

/**
 * Lenken til gjestene (v1.109, src/gjestelenke.js): «Lag lenke» (bare når det ikke finnes en), «Lag ny lenke» (den gamle
 * slutter å virke, også i en åpen live-visning ved neste minuttsjekk) og «Slå av». Stengt i en demo: siden er åpen for alle
 * med lenken, med tekst hvem som helst har skrevet.
 */
router.post('/:id/gjestelenke', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mote/${req.params.id}#gjestelenke`;
    if (req.tenant.demo) return visFeil(res, 403, 'feilside.demo');
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const verdi = { mote: aktivitet.moteVerdi(mote) };
    const handling = req.body.handling;
    if (handling === 'lag') {
        if (await meetingsRepo.settGjestNokkel(req.tenant.id, mote.id, gjestelenke.lagNokkel(), { hvisIngen: true })) {
            await aktivitet.logg(req, res, 'mote.gjestelenkeLaget', verdi);
        }
    } else if (handling === 'bytt') {
        if (await meetingsRepo.gjestelenkeFor(req.tenant.id, mote.id) && await meetingsRepo.settGjestNokkel(req.tenant.id, mote.id, gjestelenke.lagNokkel())) {
            await aktivitet.logg(req, res, 'mote.gjestelenkeByttet', verdi);
        }
    } else if (handling === 'av') {
        if (await meetingsRepo.gjestelenkeFor(req.tenant.id, mote.id) && await meetingsRepo.settGjestNokkel(req.tenant.id, mote.id, null)) {
            await aktivitet.logg(req, res, 'mote.gjestelenkeAv', verdi);
        }
    }
    res.redirect(tilbake);
});

// Teksten på siste linje under punktene (v1.71), for møtet eller øvelsen. Tomt felt = «Ferdig ca.».
const MAKS_SLUTT_TEKST = 80;
router.post('/:id/slutt-tekst', async (req, res) => {
    const tilbake = planside(req, req.body.del === 'ovelse');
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
    const tilbake = planside(req, false);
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
    if (nyeIder.length || ovelse) await aktivitet.logg(req, res, 'plan.malImportert', { mote: aktivitet.moteVerdi(mote), mal: mal.navn });
    await knyttRollerTilNye(req, mote, nyeIder, kilde);
    const antall = nyeIder.length;
    await kringkastOppdatering(mote.id);
    res.redirect(`${tilbake}?lagtTil=${antall}`);
});

/** Kopierer hele kjøreplanen fra et annet møte i samme organisasjon. */
router.post('/:id/kopier-fra-mote', async (req, res) => {
    const tilbake = planside(req, false);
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
    // Bolkene (v1.106) følger med: `forelderIndeks` peker på bolken i den samme lista.
    const alleIKilden = meetingsRepo.allePunkter(kilde);
    const forelder = bolker.forelderIndekser(alleIKilden);
    const kildePunkter = alleIKilden.map((p, i) => ({
        tittel: p.tittel, type: p.type, sangId: p.sangId,
        toneart: p.egenToneart, tempoBpm: p.egenTempoBpm, taktart: p.egenTaktart,
        notat: p.notat, varighetMin: p.varighetMin, rolleIder: p.rolleIder || [], erOvelse: p.erOvelse,
        forelderIndeks: forelder[i], lovsangFyller: p.lovsangFyller,
    }));
    // Øvelsen følger med. Har dette møtet ingen ennå, får den samme klokkeslett og samme avstand til
    // møtet som i kilden (lørdagen før); har det en, legges punktene nederst i den, som for møteplanen.
    const kopiererOvelse = kilde.ovelse && !mote.ovelse;
    if (kopiererOvelse) {
        const dager = Math.round((Date.parse(kilde.ovelse.dato) - Date.parse(kilde.dato)) / 86400000);
        await meetingsRepo.settOvelse(req.tenant.id, mote.id, { dato: leggTilDager(mote.dato, dager), tid: kilde.ovelse.tid });
    }
    const nyeIder = await meetingsRepo.leggTilPunkter(req.tenant.id, mote.id, kildePunkter);
    if (nyeIder.length || kopiererOvelse) {
        await aktivitet.logg(req, res, 'plan.kopiert', { mote: aktivitet.moteVerdi(mote), kildeMote: aktivitet.moteVerdi(kilde) });
    }
    await knyttRollerTilNye(req, mote, nyeIder, kildePunkter);
    const antall = nyeIder.length;
    await kringkastOppdatering(mote.id);
    res.redirect(`${tilbake}?lagtTil=${antall}`);
});

/** Lagrer dagens kjøreplan som en gjenbrukbar mal. */
router.post('/:id/lagre-som-mal', async (req, res) => {
    const tilbake = planside(req, false);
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
    const endret = await meetingsRepo.settRekkefolge(req.tenant.id, mote.id, ider);
    // Avvist (en gammel fane med punkter fra to nivåer): siden sier fra og laster på nytt.
    if (endret === false) return res.status(409).json({ ok: false });
    if (endret) await aktivitet.logg(req, res, 'plan.sortert', { mote: aktivitet.moteVerdi(mote), erOvelse: endret.erOvelse });
    await kringkastOppdatering(mote.id);
    // De nye klokkeslettene, så siden slipper å regne ut det samme en gang til.
    const etter = await meetingsRepo.finn(req.tenant.id, mote.id);
    const liste = meetingsRepo.listeMed(etter, ider.map(Number));
    // Med id-ene (v1.106): med bolker er lista som ble sortert, bare en del av raden med klokkeslett.
    res.json({ ok: true, tider: liste && punktTider(liste[0].erOvelse ? etter.ovelse.tid : etter.tid, liste), ider: liste ? liste.map((p) => p.id) : [] });
});

/**
 * Endrer et eksisterende punkt. Fantes ikke før — punkter kunne bare legges
 * til og slettes, så en @-omtale man glemte krevde at hele punktet ble laget
 * på nytt.
 */
router.post('/:id/oppdater-punkt', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(planside(req, req.body.del === 'ovelse'));
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const tilbake = plansideFor(req, mote, req.body.punktId);

    const felter = lesPunktFelter(req);
    const { tittel, notat } = felter;
    if (!tittel) return res.redirect(tilbake);

    const valgtSangId = await lesSangId(req);
    // Bolken (v1.106): «Bolk» i skjemaet flytter punktet inn eller ut, og «Lovsang kan fylle» bare når valget ble vist.
    const for_ = await meetingsRepo.oppdaterPunkt(req.tenant.id, mote.id, req.body.punktId, {
        ...felter,
        sangId: valgtSangId,
        arrangementId: await lesArrangementId(req, valgtSangId),
        bolkId: lesBolkId(req),
        lovsangFyller: lesLovsangFyller(req),
    });
    if (!for_) return res.redirect(tilbake);

    // Rollene silles mot organisasjonens egne — se punktRoller.sett().
    const alleRoller = await staffingRolesRepo.hentForMote(req.tenant.id, mote.id);
    const roller = await punktRollerRepo.sett(for_.id, lesPunktRoller(req), alleRoller.map((r) => r.id));
    const gamleRoller = new Set(for_.rolleIder);
    if (for_.endret || roller.length !== gamleRoller.size || roller.some((id) => !gamleRoller.has(id))) {
        const punkt = valgtSangId && valgtSangId === for_.sangId ? for_.tittel : tittel;
        await aktivitet.logg(req, res, 'plan.punktEndret', { mote: aktivitet.moteVerdi(mote), punkt, erOvelse: for_.erOvelse });
    }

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
        // Tilbake til siden punktet står på, med beskjeden.
        meetingsRepo.finn(req.tenant.id, req.params.id)
            .then((mote) => res.redirect(`${plansideFor(req, mote, req.params.punktId)}?vedleggFeil=${vedlegg.opplastingsfeil(feil)}`))
            .catch(next);
    });
}, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(planside(req, req.body.del === 'ovelse'));
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const tilbake = plansideFor(req, mote, req.params.punktId);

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
    if (!sjekkCsrf(req)) return res.redirect(planside(req, req.body.del === 'ovelse'));
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const tilbake = plansideFor(req, mote, req.params.punktId);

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
    if (!sjekkCsrf(req)) return res.redirect(planside(req, req.body.del === 'ovelse'));
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const tilbake = plansideFor(req, mote, req.body.punktId);

    // Vedleggsradene i databasen ryddes automatisk opp av FK-cascaden når
    // punktet slettes, men filene på disk gjør IKKE det — uten dette laget
    // hvert slettet punkt med akkordark/lydfiler igjen foreldreløse filer på
    // disk for alltid, siden ingenting i appen kan referere til dem lenger.
    // Punktet MÅ høre til dette møtet FØR filene slettes: før v1.62 slettet en id fra et
    // annet møte filene der, mens punktet (og radene) ble stående — «Fant ikke filen».
    // En bolk tar med seg punktene inni og filene deres (v1.106, src/punktSkjema.js).
    const punktId = Number(req.body.punktId);
    const punkt = meetingsRepo.allePunkter(mote).find((p) => p.id === punktId);
    if (!punkt) return res.redirect(tilbake);
    if (await slettMedFiler(req, mote, punkt)) {
        await aktivitet.logg(req, res, 'plan.punktSlettet', { mote: aktivitet.moteVerdi(mote), punkt: punkt.tittel, erOvelse: punkt.erOvelse });
    }
    await kringkastOppdatering(mote.id);
    res.redirect(tilbake);
});

router.post('/:id/flytt-punkt', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(planside(req, req.body.del === 'ovelse'));
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const tilbake = plansideFor(req, mote, req.body.punktId);

    const punkt = await meetingsRepo.flyttPunkt(req.tenant.id, mote.id, req.body.punktId || '', req.body.retning || '');
    if (punkt) await aktivitet.logg(req, res, 'plan.punktFlyttet', { mote: aktivitet.moteVerdi(mote), punkt: punkt.tittel, erOvelse: punkt.erOvelse });
    res.redirect(tilbake);
});

// ---------- Live styring ----------

// Styringen er kontrollrommet fra 1.79 (de to var blitt det samme). Gamle lenker og bokmerker sendes dit.
router.get('/:id/styring', (req, res) => {
    res.redirect(`${req.tenant.basePath}/kontrollrom/${encodeURIComponent(req.params.id)}`);
});

// Hva siden viser. Endrer det seg, tegnes siden på nytt hos dem som ikke selv trykket.
function styringSignatur(mote) {
    // Med beskjeden på sceneklokka (v1.97): sendt fra et annet kontrollrom, henter dette den på nytt.
    return crypto.createHash('sha1').update(JSON.stringify([mote.aktivtPunktId, mote.aktivtPunktStartetAt, mote.liveOvelse,
        // Bolken over hvert punkt (v1.106): et punkt flyttet inn i en bolk endrer ikke rekkefølgen, men det som vises.
        meetingsRepo.livePunkter(mote).map((p) => [p.id, p.tittel, p.varighetMin, p.notat, p.bolk ? [p.bolk.id, p.bolk.tittel] : null]),
        mote.sceneBeskjed ? mote.sceneBeskjed.id : null])).digest('hex');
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
    // Bolkene (v1.106): `liste` er det som kjøres, og punktene i en bolk har `bolk`. En bolk som fikk innhold mens den
    // gikk, står foran sitt første punkt (`aktivBolk`), som i src/styringHandling.js.
    const iGang = bolker.aktivBolk(meetingsRepo.liveListe(mote), mote.aktivtPunktId);
    const motetsPunkter = bolker.kjorbare(mote.kjoreplan);
    return {
        ok: true,
        mote: { id: mote.id, navn: mote.tittel || formaterDato(mote.dato, t), tittel: mote.tittel || '', dato: mote.dato, tid: mote.tid },
        // Møtet eller øvelsen (v1.75). `harOvelse`: kontrollrommet viser bryteren.
        del: start.del,
        harOvelse: !!mote.ovelse,
        // Kjøreplanen som utkast (v1.82): kontrollrommet sier fra, for vanlige brukere ser ingenting i live før den er publisert.
        planPublisert: mote.planPublisert !== false,
        start: { dato: start.dato, tid: start.tid },
        punkter: liste.map((p) => ({
            id: p.id, tittel: p.tittel, type: kjoreplanTypeNavn(p.type, t), varighetMin: p.varighetMin || null, notat: p.notat || '',
            // En sang fra biblioteket har tittelen derfra; den endres i biblioteket, ikke her.
            sang: !!p.sangId,
            bolk: p.bolk || null,
        })),
        tider: punktTider(start.tid, liste),
        // Når øvelsen kjøres: møtet som kommer etter, så «Neste» på det siste punktet kan gå rett over, også uten nett.
        videre: start.del === 'ovelse' ? {
            del: 'mote',
            start: { dato: mote.dato, tid: mote.tid },
            punkter: motetsPunkter.map((p) => ({
                id: p.id, tittel: p.tittel, type: kjoreplanTypeNavn(p.type, t), varighetMin: p.varighetMin || null, notat: p.notat || '',
                bolk: p.bolk || null,
            })),
            tider: punktTider(mote.tid, motetsPunkter),
        } : null,
        aktivtPunktId: mote.aktivtPunktId,
        aktivBolk: iGang ? { id: iGang.bolk.id, tittel: iGang.bolk.tittel, forsteId: iGang.forsteId } : null,
        startet: mote.aktivtPunktId === null ? null : mote.aktivtPunktStartetAt,
        // Beskjeden som står på sceneklokka nå (v1.97).
        sceneBeskjed: mote.sceneBeskjed || null,
        serverNaa: Date.now(),
        signatur: styringSignatur(mote),
        csrf: sikreCsrf(req),
    };
}

/**
 * Beskjed til sceneklokka (v1.97, src/sceneBeskjed.js): fra kontrollrommet, for alle som kan åpne det, også når en annen
 * styrer møtet (valgt av brukeren: en produsent kan sende beskjeder mens en annen trykker Neste). Derfor ikke
 * `hentMoteForStyrer`. En tom tekst fjerner beskjeden. Svarer JSON som resten av kontrollrommet.
 */
router.post('/:id/styring/beskjed', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ ok: false });
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return res.status(404).json({ ok: false });
    const beskjed = sceneBeskjed.les(req.body);
    await meetingsRepo.settSceneBeskjed(req.tenant.id, mote.id, beskjed);
    await kringkastOppdatering(mote.id);
    res.json({ ok: true, sceneBeskjed: beskjed });
});

/**
 * Tidsbruken etter møtet (v1.97, src/tidsbruk.js): når hvert punkt startet og hvor lenge det varte, mot planen slik den
 * var da punktet startet. Tidene lagres der det aktive punktet settes (src/repos/liveTider.js).
 */
router.get('/:id/tidsbruk', async (req, res) => {
    const mote = await hentMoteEllerSendTilAdmin(req, res);
    if (!mote) return;
    const rapport = tidsbruk.lagRapport(await liveTiderRepo.hentForMote(req.tenant.id, mote.id), mote);
    res.render('moteTidsbruk', { mote, rapport, formaterDato, varighet: tidsbruk.varighet, avvik: tidsbruk.avvik });
});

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
    // Det som kjøres (v1.106): en bolk med innhold er ikke med, punktene inni er det.
    const liste = bolker.kjorbare(onsketDel ? mote.ovelse.punkter : mote.kjoreplan);
    const raa = req.body.punktId;
    let punktId = null;
    if (raa !== undefined && raa !== null && raa !== '') {
        punktId = Number(raa);
        // Bare et punkt i lista som kjøres, som «sett aktiv» i styringen. Unntak: punktet som går nå, sendt på nytt (en bolk
        // som har fått innhold mens den gikk); da er det ingen endring.
        const somFor = punktId === mote.aktivtPunktId && onsketDel === mote.liveOvelse;
        if (!Number.isInteger(punktId) || !(somFor || liste.some((p) => p.id === punktId))) return res.status(400).json({ ok: false });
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
        if (endringer.length) {
            for (const punkt of await meetingsRepo.settVarigheter(req.tenant.id, mote.id, endringer)) {
                await aktivitet.logg(req, res, 'plan.punktEndret', { mote: aktivitet.moteVerdi(mote), punkt: punkt.tittel, erOvelse: punkt.erOvelse });
            }
        }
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

/**
 * Alt som endrer noe fra kontrollrommet (utenom tilstanden i /synk), går gjennom denne: bare den som styrer, kommer
 * videre. Svarer JSON som /synk: 403 uten CSRF, 404 uten møtet, 409 med hvem som styrer.
 */
async function hentMoteForStyrer(req, res) {
    if (!sjekkCsrf(req)) {
        res.status(403).json({ ok: false });
        return null;
    }
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) {
        res.status(404).json({ ok: false });
        return null;
    }
    const status = await styringRepo.puls(req.tenant.id, mote.id, res.locals.session.user.id);
    if (!status.min) {
        res.status(409).json({ ok: false, styring: status });
        return null;
    }
    return { mote, status };
}

function lesVarighet(verdi) {
    const tall = parseInt(verdi, 10);
    return Number.isInteger(tall) && tall > 0 && tall <= 1440 ? tall : null;
}

/** «Endre» på et punkt i kontrollrommet: tittel (ikke for en sang fra biblioteket), varighet og notat, i lista som kjøres. */
router.post('/:id/styring/punkt', async (req, res) => {
    const funn = await hentMoteForStyrer(req, res);
    if (!funn) return;
    const { mote, status } = funn;
    const tittel = (req.body.tittel || '').trim();
    const notat = (req.body.punktNotat || '').trim();
    const punkt = meetingsRepo.livePunkter(mote).find((p) => p.id === Number(req.body.punktId));
    if (!punkt || (!tittel && !punkt.sangId)) return res.status(400).json({ ok: false });
    const forrige = await meetingsRepo.oppdaterPunktKjapt(req.tenant.id, mote.id, punkt.id, { tittel, varighetMin: lesVarighet(req.body.varighetMin), notat });
    if (forrige && forrige.endret) {
        await aktivitet.logg(req, res, 'plan.punktEndret', { mote: aktivitet.moteVerdi(mote), punkt: punkt.sangId ? punkt.tittel : tittel, erOvelse: punkt.erOvelse });
    }
    await varsling.varsleOmOmtaler(req.tenant, mote, res.locals.session.user.id, {
        nyTekst: notat,
        gammelTekst: punkt.notat || '',
        personer: await usersRepo.hentAlle(req.tenant.id),
        hvor: { punkt: punkt.sangId ? punkt.tittel : tittel },
    });
    await kringkastOppdatering(mote.id);
    res.json({ ...styringData(req, res, await meetingsRepo.finn(req.tenant.id, mote.id)), styring: status });
});

/** «Nytt punkt» i kontrollrommet: etter det som går, i lista som kjøres. */
router.post('/:id/styring/nytt-punkt', async (req, res) => {
    const funn = await hentMoteForStyrer(req, res);
    if (!funn) return;
    const { mote, status } = funn;
    const tittel = (req.body.tittel || '').trim();
    if (!tittel) return res.status(400).json({ ok: false });
    const punkt = await meetingsRepo.leggTilEtterAktivt(req.tenant.id, mote.id, { tittel, type: 'annet', varighetMin: lesVarighet(req.body.varighetMin) });
    if (punkt) await aktivitet.logg(req, res, 'plan.punktLagtTil', { mote: aktivitet.moteVerdi(mote), punkt: tittel, erOvelse: punkt.erOvelse });
    await kringkastOppdatering(mote.id);
    res.json({ ...styringData(req, res, await meetingsRepo.finn(req.tenant.id, mote.id)), styring: status });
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
