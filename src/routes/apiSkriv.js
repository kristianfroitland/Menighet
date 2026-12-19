/**
 * Skrive-API-et (v1.98): `/t/<slug>/api/v1/...` med organisasjonens nøkkel, som lese-API-et (apiData.js). Ønsket av
 * brukeren 30. nov 2026: lage møter, sette bemanning og legge inn sanger fra Lys (presentasjonsprogrammet).
 *
 *   POST   /moter                                lage et møte                                 omfang «moter-skriv»
 *   PATCH  /moter/:id                            endre dato, tid, tittel og informasjon       omfang «moter-skriv»
 *   PUT    /moter/:id/bemanning                  sette hvem som står i rollene som sendes     omfang «moter-skriv»
 *   POST   /moter/:id/kjoreplan                  legge til et punkt (også en sang)            omfang «moter-skriv»
 *   PATCH  /moter/:id/kjoreplan/:punktId         endre et punkt                               omfang «moter-skriv»
 *   DELETE /moter/:id/kjoreplan/:punktId         slette et punkt                              omfang «moter-skriv»
 *   PUT    /moter/:id/kjoreplan/rekkefolge       ny rekkefølge                                omfang «moter-skriv»
 *   POST   /sanger                               legge inn en sang                            omfang «sanger-skriv»
 *   PATCH  /sanger/:id                           endre en sang                                omfang «sanger-skriv»
 *   POST   /sanger/synk                          legge inn eller oppdatere mange sanger       omfang «sanger-skriv»
 *
 * Seks ting å vite:
 *  1. Alt går gjennom de samme repo-funksjonene som appens skjemaer, og gjør det samme etterpå: aktivitetsloggen (med
 *     nøkkelens navn og «(API)»), varsler om bemanning og @omtaler (valgt av brukeren: som i appen), webhooks (med
 *     `kilde: 'api'` på møtene, så et system kan kjenne igjen sine egne endringer) og live-visningen. **Endrer du hva et
 *     skjema i mote.js eller admin.js gjør etter en endring, gjør det samme her.**
 *  2. Et skriveomfang gir ikke lesing. Svarene inneholder det som ble laget eller endret, i samme form som lese-API-et.
 *  3. PATCH endrer bare feltene som sendes. `null` tømmer et felt som kan være tomt. Felt som ikke finnes, ignoreres.
 *     En feil i et felt gir 400 `felt` med navnet i `felt`, og da er ingenting endret.
 *  4. Sangteksten (valgt av brukeren: alltid, og den overskriver): `tekst` er ren sangtekst med delene i hakeparentes
 *     («[Vers 1]», som Lys skriver), og gjøres om til ChordPro her (`tekstTilChordPro`), ellers ville Showflow lest
 *     «[Vers 1]» som en akkord. `chordpro` lagres som det er. Teksten gis ALDRI ut igjen, heller ikke her.
 *  5. Ingen sletting av møter eller sanger: det gjøres i appen.
 *  6. JSON-kroppen leses av `lesJson` (koblet inn i server.js før appens egen JSON-parser på 64 kB), med grensen
 *     `MAKS_KROPP`, bare for skriveadressene. Ugyldig JSON og for stor kropp blir JSON-feil, ikke appens feilside.
 */
const express = require('express');
const { lagRouter } = require('../ruter');
const meetingsRepo = require('../repos/meetings');
const staffingRolesRepo = require('../repos/staffingRoles');
const usersRepo = require('../repos/users');
const utilgjengelighetRepo = require('../repos/utilgjengelighet');
const sangerRepo = require('../repos/sanger');
const matRepo = require('../repos/mat');
const punktRollerRepo = require('../repos/punktRoller');
const { slettMedFiler } = require('../punktSkjema');
const bemanning = require('../bemanning');
const varsling = require('../varsling');
const aktivitet = require('../aktivitet');
const { kringkastOppdatering } = require('../ws');
const { harModul } = require('../moduler');
const { gyldigDato, gyldigTid } = require('../helpers');
const { krev, feil, json, moteSvar, punkter } = require('./apiData').felles;
const { tekstTilChordPro } = require('../sangtekst');

const router = lagRouter();

const MAKS_KROPP = '1mb';
const MAKS_SANGER_PER_SYNK = 50;
const MAKS_TEKST = 50000;
const MAKS_INFORMASJON = 10000;
const MAKS_ROLLER = 50;
const MAKS_PERSONER = 100;
const MAKS_VARIGHET = 1440;

// ---------- Kroppen ----------

const lesKropp = express.json({ limit: MAKS_KROPP });
// Også app-API-et for Lys (v1.99): /api/app/v1/moter og /api/app/v1/sanger.
const SKRIVEADRESSE = /^(?:\/t\/[^/]+)?\/api\/(?:app\/)?v1\/(?:moter|sanger)(?:\/|$)/;

/** Leser JSON-kroppen til skriveadressene med en større grense enn resten av appen. Se punkt 6 øverst. */
function lesJson(req, res, next) {
    if (req.method === 'GET' || req.method === 'HEAD' || !SKRIVEADRESSE.test(req.path)) return next();
    lesKropp(req, res, (err) => {
        if (!err) return next();
        res.set('Cache-Control', 'no-store');
        if (err.status === 413) return feil(res, 413, 'for-stor');
        return feil(res, 400, 'json');
    });
}

// ---------- Feltene ----------

class Ugyldig extends Error {
    constructor(felt) {
        super(felt);
        this.felt = felt;
    }
}
const ugyldig = (felt) => {
    throw new Ugyldig(felt);
};

/** Tekst: undefined = ikke sendt, null = tom. Kortes aldri: for lang tekst er en feil, ikke noe som stilt kuttes. */
function tekst(kropp, felt, maks, { pakrevd = false } = {}) {
    const v = kropp[felt];
    if (v === undefined) return pakrevd ? ugyldig(felt) : undefined;
    if (v === null) return pakrevd ? ugyldig(felt) : '';
    if (typeof v !== 'string') ugyldig(felt);
    const t = v.replace(/\r\n?/g, '\n').trim();
    if ((pakrevd && !t) || t.length > maks) ugyldig(felt);
    return t;
}

/** Heltall i [min, maks]: undefined = ikke sendt, null = tomt. */
function heltall(kropp, felt, min, maks) {
    const v = kropp[felt];
    if (v === undefined || v === null) return v;
    if (!Number.isInteger(v) || v < min || v > maks) ugyldig(felt);
    return v;
}

/** En liste med id-er (heltall over null), hver én gang. */
function idListe(kropp, felt, maks) {
    const v = kropp[felt];
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || v.length > maks || !v.every((x) => Number.isInteger(x) && x > 0)) ugyldig(felt);
    return [...new Set(v)];
}

function sannUsann(kropp, felt) {
    const v = kropp[felt];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'boolean') ugyldig(felt);
    return v;
}

/**
 * En skriverute: nøkkelen (krev), en kropp som er et objekt, og hvem som gjorde det i aktivitetsloggen. En feil i et felt
 * blir 400 `felt`, alt annet går til `json` (500 `intern`).
 */
function skriv(omfang, moduler, fn) {
    return [krev(omfang, ...moduler), json(async (req, res) => {
        // Bare JSON: et vanlig skjema (application/x-www-form-urlencoded) leses av appens egen parser og ville ellers sluppet gjennom.
        const kreverKropp = req.method !== 'DELETE';
        if (kreverKropp && (!req.is('application/json') || !req.body || typeof req.body !== 'object' || Array.isArray(req.body))) return feil(res, 400, 'json');
        // Fra Lys (v1.99) er det personen som har gjort det: navnet i loggen, og ingen varsel om egne endringer.
        req.apiBruker = req.appTilgang ? { id: req.appTilgang.brukerId, navn: req.appTilgang.navn } : { id: null, navn: `${req.orgNokkel.navn} (API)` };
        try {
            await fn(req, res);
        } catch (e) {
            if (!(e instanceof Ugyldig)) throw e;
            if (!res.headersSent) feil(res, 400, 'felt', { felt: e.felt });
        }
    })];
}

const fraNavn = (req) => req.apiBruker.navn;

// ---------- Møter ----------

router.post('/moter', ...skriv('moter-skriv', ['moter'], async (req, res) => {
    const k = req.body;
    const ny = {
        dato: tekst(k, 'dato', 10, { pakrevd: true }),
        tid: tekst(k, 'tid', 8, { pakrevd: true }),
        tittel: tekst(k, 'tittel', 255) || '',
        notat: tekst(k, 'informasjon', MAKS_INFORMASJON) || '',
    };
    if (!gyldigDato(ny.dato)) ugyldig('dato');
    if (!gyldigTid(ny.tid)) ugyldig('tid');
    ny.tid = ny.tid.slice(0, 5);

    const id = await meetingsRepo.opprett(req.tenant.id, ny, 'api');
    await aktivitet.logg(req, res, 'mote.opprettet', { mote: aktivitet.moteVerdi(ny) });
    // Som et nytt møte i appen (admin.js): matlagets faste oppgaver, og @omtaler i informasjonen.
    await matRepo.kopierMalTilMote(req.tenant.id, id);
    if (ny.notat) {
        await varsling.varsleOmOmtaler(req.tenant, { id, dato: ny.dato, tittel: ny.tittel }, req.apiBruker.id, {
            nyTekst: ny.notat, gammelTekst: '', personer: await usersRepo.hentAlle(req.tenant.id), hvor: 'beskrivelse', fraNavn: fraNavn(req),
        });
    }
    res.status(201).json({ ok: true, mote: await moteSvar(req, await meetingsRepo.finn(req.tenant.id, id)) });
}));

router.patch('/moter/:id', ...skriv('moter-skriv', ['moter'], async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return feil(res, 404, 'finnes-ikke');
    const k = req.body;
    const endring = {
        dato: tekst(k, 'dato', 10, { pakrevd: k.dato !== undefined }),
        tid: tekst(k, 'tid', 8, { pakrevd: k.tid !== undefined }),
        tittel: tekst(k, 'tittel', 255),
        notat: tekst(k, 'informasjon', MAKS_INFORMASJON),
    };
    if (endring.dato !== undefined && !gyldigDato(endring.dato)) ugyldig('dato');
    if (endring.tid !== undefined && !gyldigTid(endring.tid)) ugyldig('tid');
    const ny = {
        dato: endring.dato ?? String(mote.dato).slice(0, 10),
        tid: (endring.tid ?? mote.tid).slice(0, 5),
        tittel: endring.tittel ?? mote.tittel,
        notat: endring.notat ?? mote.notat,
    };
    const flyttet = ny.dato !== String(mote.dato).slice(0, 10);
    const endret = flyttet || ny.tid !== mote.tid || ny.tittel !== mote.tittel;
    if (endret || ny.notat !== mote.notat) {
        await meetingsRepo.oppdaterDetaljer(req.tenant.id, mote.id, ny, 'api');
        // Som skjemaet i mote.js: informasjonen alene logges ikke.
        if (flyttet) await aktivitet.logg(req, res, 'mote.flyttet', { mote: aktivitet.moteVerdi(ny), fra: mote.dato });
        else if (endret) await aktivitet.logg(req, res, 'mote.endret', { mote: aktivitet.moteVerdi(ny) });
        await varsling.varsleOmOmtaler(req.tenant, mote, req.apiBruker.id, {
            nyTekst: ny.notat, gammelTekst: mote.notat, personer: await usersRepo.hentAlle(req.tenant.id), hvor: 'beskrivelse', fraNavn: fraNavn(req),
        });
    }
    res.json({ ok: true, mote: await moteSvar(req, await meetingsRepo.finn(req.tenant.id, mote.id)) });
}));

// ---------- Bemanningen ----------

/**
 * `{ roller: [{ rolle, personer: [id, …] }] }`: rollene som sendes, får nøyaktig de personene (en tom liste tømmer rollen).
 * Rollene som ikke sendes, røres ikke. Reglene er appens (src/bemanning.js): en som har meldt fravær den dagen, settes ikke
 * på (`oversett`), og to roller på samme person er lov, men står i `dobbeltbooket`.
 */
router.put('/moter/:id/bemanning', ...skriv('moter-skriv', ['bemanning'], async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return feil(res, 404, 'finnes-ikke');
    const liste = req.body.roller;
    if (!Array.isArray(liste) || liste.length === 0 || liste.length > MAKS_ROLLER) ugyldig('roller');

    const [roller, personer, utilgjengelige] = await Promise.all([
        staffingRolesRepo.hentForMote(req.tenant.id, mote.id),
        usersRepo.hentAlle(req.tenant.id),
        utilgjengelighetRepo.hentUtilgjengeligeUserIder(req.tenant.id, mote.dato),
    ]);
    const rolleIder = new Set(roller.map((r) => r.id));
    // Bare aktive, inviterte og gjester (v1.109) kan settes på en vakt gjennom API-et. En deaktivert person som står der
    // fra før, i en rolle som ikke sendes, blir stående (som i appen).
    const kanSettesPa = new Set(personer.filter((p) => ['active', 'invited', 'gjest'].includes(p.status)).map((p) => p.id));
    const sendt = new Map();
    for (const rad of liste) {
        if (!rad || typeof rad !== 'object' || Array.isArray(rad)) ugyldig('roller');
        const rolle = rad.rolle;
        if (!Number.isInteger(rolle) || sendt.has(rolle)) ugyldig('roller');
        const ider = idListe(rad, 'personer', MAKS_PERSONER);
        if (ider === undefined) ugyldig('personer');
        if (!rolleIder.has(rolle)) return feil(res, 400, 'rolle', { rolle });
        const fremmed = ider.find((id) => !kanSettesPa.has(id));
        if (fremmed !== undefined) return feil(res, 400, 'person', { person: fremmed });
        sendt.set(rolle, ider);
    }

    const onskede = [...sendt].flatMap(([roleId, ider]) => ider.map((userId) => ({ roleId, userId })));
    const silt = bemanning.siler(onskede, { gyldigeUserIder: kanSettesPa, utilgjengelige });
    const andre = mote.tildelinger.filter((t) => !sendt.has(t.roleId)).map((t) => ({ roleId: t.roleId, userId: t.userId }));
    const nye = [...andre, ...silt.tildelinger];

    await meetingsRepo.settTildelinger(req.tenant.id, mote.id, nye);
    await aktivitet.loggBemanning(req, res, mote, mote.tildelinger, nye, roller, personer);
    await varsling.varsleOmBemanning(req.tenant, mote, req.apiBruker.id, mote.tildelinger, nye, roller);

    const iRoller = new Map();
    for (const t of nye) iRoller.set(t.userId, (iRoller.get(t.userId) || 0) + 1);
    const oversett = new Set(silt.oversettUserIder);
    res.json({
        ok: true,
        bemanning: (await moteSvar(req, await meetingsRepo.finn(req.tenant.id, mote.id))).bemanning,
        oversett: onskede.filter((o) => oversett.has(o.userId)).map((o) => ({ rolle: o.roleId, person: o.userId })),
        dobbeltbooket: [...new Set(silt.tildelinger.map((t) => t.userId))].filter((id) => iRoller.get(id) > 1),
    });
}));

// ---------- Kjøreplanen ----------

/** Punktet slik lese-API-et viser det, med klokkeslett regnet i lista det står i. */
function punktSvar(mote, punktId) {
    const iOvelsen = mote.ovelse && mote.ovelse.punkter.some((p) => p.id === punktId);
    const liste = iOvelsen ? mote.ovelse.punkter : mote.kjoreplan;
    return punkter(liste, iOvelsen ? mote.ovelse.tid : mote.tid).find((p) => p.id === punktId) || null;
}

/** En sang fra biblioteket til et punkt: finnes den ikke i organisasjonen (eller uten modulen), er det en feil. */
async function lesSang(req, id) {
    if (id === undefined || id === null) return id;
    if (!Number.isInteger(id) || id <= 0) ugyldig('sang');
    const sang = harModul(req.tenant, 'sanger') ? await sangerRepo.finn(req.tenant.id, id) : null;
    return sang || false;
}

/** Rollene et punkt angår: bare rollene på møtet. */
async function lesPunktRoller(req, mote) {
    const ider = idListe(req.body, 'roller', MAKS_ROLLER);
    if (ider === undefined) return { ider };
    const gyldige = (await staffingRolesRepo.hentForMote(req.tenant.id, mote.id)).map((r) => r.id);
    return { ider, gyldige, ukjent: ider.find((id) => !gyldige.includes(id)) };
}

/**
 * Legger punktet etter `etter` (0 = først) i samme liste. Gir false når `etter` ikke står der. Bare øverste nivå (v1.106):
 * etter en bolk betyr etter alt bolken har, og `settRekkefolge` endrer ingenting når id-ene er fra to nivåer.
 */
async function plasser(req, mote, nyId, erOvelse, etter) {
    if (etter === undefined || etter === null) return true;
    const liste = (erOvelse ? mote.ovelse.punkter : mote.kjoreplan).filter((p) => !p.bolkId).map((p) => p.id).filter((id) => id !== nyId);
    const plass = etter === 0 ? 0 : liste.indexOf(etter) + 1;
    if (plass === 0 && etter !== 0) return false;
    liste.splice(plass, 0, nyId);
    await meetingsRepo.settRekkefolge(req.tenant.id, mote.id, liste);
    return true;
}

router.post('/moter/:id/kjoreplan', ...skriv('moter-skriv', ['kjoreplan'], async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return feil(res, 404, 'finnes-ikke');
    const k = req.body;
    const sang = await lesSang(req, k.sang);
    if (sang === false) return feil(res, 400, 'sang');
    const felter = {
        tittel: tekst(k, 'tittel', 255, { pakrevd: !sang }) || (sang ? sang.tittel : ''),
        type: k.type === undefined ? (sang ? 'sang' : 'annet') : tekst(k, 'type', 20),
        varighetMin: heltall(k, 'varighetMin', 1, MAKS_VARIGHET),
        notat: tekst(k, 'notat', MAKS_INFORMASJON),
        toneart: tekst(k, 'toneart', 20),
        tempoBpm: heltall(k, 'tempoBpm', 1, 400),
        taktart: tekst(k, 'taktart', 10),
    };
    // En bolk lages bare i appen (v1.106): skrive-API-et lager ingen, og flytter ingenting inn eller ut av en.
    if (!meetingsRepo.PUNKTTYPER.includes(felter.type) || felter.type === 'bolk') ugyldig('type');
    const erOvelse = sannUsann(k, 'ovelse') === true;
    if (erOvelse && !mote.ovelse) ugyldig('ovelse');
    const etter = heltall(k, 'etter', 0, Number.MAX_SAFE_INTEGER);
    const roller = await lesPunktRoller(req, mote);
    if (roller.ukjent !== undefined) return feil(res, 400, 'rolle', { rolle: roller.ukjent });
    const liste = erOvelse ? mote.ovelse.punkter : mote.kjoreplan;
    if (etter && !liste.some((p) => p.id === etter && !p.bolkId)) return feil(res, 400, 'punkt', { punkt: etter });

    const id = await meetingsRepo.leggTilPunkt(req.tenant.id, mote.id, { ...felter, sangId: sang ? sang.id : null, erOvelse });
    if (roller.ider && roller.ider.length) await punktRollerRepo.sett(id, roller.ider, roller.gyldige);
    await plasser(req, await meetingsRepo.finn(req.tenant.id, mote.id), id, erOvelse, etter);
    await aktivitet.logg(req, res, 'plan.punktLagtTil', { mote: aktivitet.moteVerdi(mote), punkt: felter.tittel, erOvelse });
    await varsling.varsleOmOmtaler(req.tenant, mote, req.apiBruker.id, {
        nyTekst: felter.notat || '', gammelTekst: '', personer: await usersRepo.hentAlle(req.tenant.id), hvor: { punkt: felter.tittel }, fraNavn: fraNavn(req),
    });
    await kringkastOppdatering(mote.id);
    res.status(201).json({ ok: true, punkt: punktSvar(await meetingsRepo.finn(req.tenant.id, mote.id), id) });
}));

router.put('/moter/:id/kjoreplan/rekkefolge', ...skriv('moter-skriv', ['kjoreplan'], async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return feil(res, 404, 'finnes-ikke');
    const ider = idListe(req.body, 'punkter', 1000);
    if (!ider || ider.length === 0) ugyldig('punkter');
    // Alle i den samme lista (møtet eller øvelsen), og ingen fra et annet møte. Mangler noen, står de bakerst (som dra-og-slipp).
    const liste = meetingsRepo.listeMed(mote, ider);
    const fremmed = liste ? ider.find((id) => !liste.some((p) => p.id === id)) : ider[0];
    if (fremmed !== undefined) return feil(res, 400, 'punkt', { punkt: fremmed });
    // Ett nivå (v1.106): punktene øverst (en bolk flyttes med innholdet) eller punktene i én bolk.
    const nivaa = (id) => liste.find((p) => p.id === id).bolkId || 0;
    const annetNivaa = ider.find((id) => nivaa(id) !== nivaa(ider[0]));
    if (annetNivaa !== undefined) return feil(res, 400, 'punkt', { punkt: annetNivaa });
    const endret = await meetingsRepo.settRekkefolge(req.tenant.id, mote.id, ider);
    if (endret) {
        await aktivitet.logg(req, res, 'plan.sortert', { mote: aktivitet.moteVerdi(mote), erOvelse: endret.erOvelse });
        await kringkastOppdatering(mote.id);
    }
    const etter = await moteSvar(req, await meetingsRepo.finn(req.tenant.id, mote.id));
    res.json({ ok: true, kjoreplan: etter.kjoreplan, ovelse: etter.ovelse });
}));

router.patch('/moter/:id/kjoreplan/:punktId', ...skriv('moter-skriv', ['kjoreplan'], async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return feil(res, 404, 'finnes-ikke');
    const punkt = meetingsRepo.allePunkter(mote).find((p) => p.id === Number(req.params.punktId));
    if (!punkt) return feil(res, 404, 'finnes-ikke');
    const k = req.body;
    const sang = await lesSang(req, k.sang);
    if (sang === false) return feil(res, 400, 'sang');
    const type = tekst(k, 'type', 20, { pakrevd: k.type !== undefined });
    if (type !== undefined && !meetingsRepo.PUNKTTYPER.includes(type)) ugyldig('type');
    // En bolk forblir en bolk, og ingenting blir en (v1.106). `bolkId` sendes ikke til repoet: punktet står der det står.
    if (type !== undefined && (type === 'bolk') !== (punkt.type === 'bolk')) ugyldig('type');
    const tittel = tekst(k, 'tittel', 255, { pakrevd: k.tittel !== undefined });
    const roller = await lesPunktRoller(req, mote);
    if (roller.ukjent !== undefined) return feil(res, 400, 'rolle', { rolle: roller.ukjent });
    // Toneart, tempo og taktart er punktets EGNE (overstyringen av sangen, se tilPunktObjekt): et punkt som bare får ny
    // varighet, skal ikke få sangens toneart skrevet inn som sin egen.
    const sangId = sang === undefined ? punkt.sangId : sang ? sang.id : null;
    const varighetMin = heltall(k, 'varighetMin', 1, MAKS_VARIGHET);
    const tempoBpm = heltall(k, 'tempoBpm', 1, 400);
    const ny = {
        tittel: tittel ?? (sang ? sang.tittel : punkt.tittel),
        type: type ?? punkt.type,
        sangId,
        arrangementId: sangId === punkt.sangId ? punkt.arrangementId : null,
        toneart: tekst(k, 'toneart', 20) ?? punkt.egenToneart,
        tempoBpm: tempoBpm === undefined ? punkt.egenTempoBpm : tempoBpm,
        taktart: tekst(k, 'taktart', 10) ?? punkt.egenTaktart,
        notat: tekst(k, 'notat', MAKS_INFORMASJON) ?? punkt.notat,
        varighetMin: varighetMin === undefined ? punkt.varighetMin : varighetMin,
    };

    const for_ = await meetingsRepo.oppdaterPunkt(req.tenant.id, mote.id, punkt.id, ny);
    if (!for_) return feil(res, 404, 'finnes-ikke');
    let rollerEndret = false;
    if (roller.ider !== undefined) {
        const satt = await punktRollerRepo.sett(punkt.id, roller.ider, roller.gyldige);
        rollerEndret = satt.length !== punkt.rolleIder.length || satt.some((id) => !punkt.rolleIder.includes(id));
    }
    if (for_.endret || rollerEndret) {
        await aktivitet.logg(req, res, 'plan.punktEndret', { mote: aktivitet.moteVerdi(mote), punkt: ny.tittel, erOvelse: punkt.erOvelse });
        await varsling.varsleOmOmtaler(req.tenant, mote, req.apiBruker.id, {
            nyTekst: ny.notat, gammelTekst: punkt.notat, personer: await usersRepo.hentAlle(req.tenant.id), hvor: { punkt: ny.tittel }, fraNavn: fraNavn(req),
        });
        await kringkastOppdatering(mote.id);
    }
    res.json({ ok: true, punkt: punktSvar(await meetingsRepo.finn(req.tenant.id, mote.id), punkt.id) });
}));

router.delete('/moter/:id/kjoreplan/:punktId', ...skriv('moter-skriv', ['kjoreplan'], async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return feil(res, 404, 'finnes-ikke');
    const punkt = meetingsRepo.allePunkter(mote).find((p) => p.id === Number(req.params.punktId));
    if (!punkt) return feil(res, 404, 'finnes-ikke');
    // Som «Slett punktet» i appen: filene på disk først (radene går med punktet, filene gjør ikke det), og er det en
    // bolk, også filene til punktene inni (v1.106).
    if (await slettMedFiler(req, mote, punkt)) {
        await aktivitet.logg(req, res, 'plan.punktSlettet', { mote: aktivitet.moteVerdi(mote), punkt: punkt.tittel, erOvelse: punkt.erOvelse });
    }
    await kringkastOppdatering(mote.id);
    res.json({ ok: true });
}));

// ---------- Sangbiblioteket ----------

/** Feltene til en sang fra kroppen. `tekst` og `chordpro` er to måter å sende teksten på, aldri begge. */
function lesSangFelter(k, { ny }) {
    const felter = {
        tittel: tekst(k, 'tittel', 255, { pakrevd: ny || k.tittel !== undefined }),
        artist: tekst(k, 'artist', 255),
        ccliNummer: tekst(k, 'ccli', 32),
        standardToneart: tekst(k, 'toneart', 20),
        standardTempoBpm: heltall(k, 'tempoBpm', 1, 400),
        standardTaktart: tekst(k, 'taktart', 10),
    };
    if (k.tekst !== undefined && k.chordpro !== undefined) ugyldig('tekst');
    const raTekst = tekst(k, 'tekst', MAKS_TEKST);
    const chordpro = tekst(k, 'chordpro', MAKS_TEKST);
    if (raTekst !== undefined) felter.chordproTekst = raTekst ? tekstTilChordPro(raTekst) : '';
    else if (chordpro !== undefined) felter.chordproTekst = chordpro;
    return felter;
}

/** Sangen slik lese-API-et viser den: aldri teksten. */
function sangSvar(rad) {
    return {
        id: rad.id, tittel: rad.tittel, artist: rad.artist || '', ccli: rad.ccli_nummer || '',
        toneart: rad.standard_toneart || '', tempoBpm: rad.standard_tempo_bpm || null, taktart: rad.standard_taktart || '', arkivert: !!rad.arkivert,
    };
}

/** Bare feltene som er sendt, oppå sangen som står (null-verdiene fra `tekst`/`heltall` tømmer feltet). */
function slaSammen(rad, felter) {
    const data = sangerRepo.somData(rad);
    for (const [navn, verdi] of Object.entries(felter)) if (verdi !== undefined) data[navn] = verdi === null ? '' : verdi;
    return data;
}

async function loggSanger(req, res, ny, endret) {
    if (ny + endret > 0) await aktivitet.logg(req, res, 'sang.api', { ny, endret });
}

router.post('/sanger', ...skriv('sanger-skriv', ['sanger'], async (req, res) => {
    const felter = lesSangFelter(req.body, { ny: true });
    const id = await sangerRepo.opprett(req.tenant.id, slaSammen({}, felter), null);
    await loggSanger(req, res, 1, 0);
    res.status(201).json({ ok: true, sang: sangSvar(await sangerRepo.finn(req.tenant.id, id)) });
}));

router.patch('/sanger/:id', ...skriv('sanger-skriv', ['sanger'], async (req, res) => {
    const rad = await sangerRepo.finn(req.tenant.id, req.params.id);
    if (!rad) return feil(res, 404, 'finnes-ikke');
    const endret = await sangerRepo.oppdater(req.tenant.id, rad.id, slaSammen(rad, lesSangFelter(req.body, { ny: false })));
    await loggSanger(req, res, 0, endret ? 1 : 0);
    res.json({ ok: true, endret, sang: sangSvar(await sangerRepo.finn(req.tenant.id, rad.id)) });
}));

const ccliTall = (verdi) => String(verdi || '').replace(/\D/g, '');
const tittelNokkel = (verdi) => String(verdi || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Sangen en innsendt sang er: `id` når den er sendt, ellers CCLI-nummeret, ellers tittelen. Flere treff er `tvetydig`
 * (ingenting endres), men en sang som ikke er arkivert, går foran arkiverte. Sanger laget i den samme forespørselen, er
 * ikke med: to sanger med samme tittel i Lys skal bli to sanger her, ikke én.
 */
function finnIgjen(bibliotek, s) {
    const velg = (treff) => {
        if (treff.length <= 1) return treff[0] || null;
        const aktive = treff.filter((r) => !r.arkivert);
        return aktive.length === 1 ? aktive[0] : 'tvetydig';
    };
    const ccli = ccliTall(s.ccliNummer);
    if (ccli) {
        const treff = velg(bibliotek.filter((r) => ccliTall(r.ccli_nummer) === ccli));
        if (treff) return treff;
    }
    return velg(bibliotek.filter((r) => tittelNokkel(r.tittel) === tittelNokkel(s.tittel)));
}

router.post('/sanger/synk', ...skriv('sanger-skriv', ['sanger'], async (req, res) => {
    const liste = req.body.sanger;
    if (!Array.isArray(liste) || liste.length === 0 || liste.length > MAKS_SANGER_PER_SYNK) ugyldig('sanger');
    // Alle sjekkes først, hver for seg: en sang med feil i et felt får sin egen feil, og resten lagres.
    const innsendt = liste.map((s, nr) => {
        if (!s || typeof s !== 'object' || Array.isArray(s)) return { nr, feil: 'felt', felt: 'sanger' };
        try {
            const id = s.id === undefined || s.id === null ? null : Number.isInteger(s.id) && s.id > 0 ? s.id : ugyldig('id');
            return { nr, id, felter: lesSangFelter(s, { ny: true }) };
        } catch (e) {
            if (e instanceof Ugyldig) return { nr, feil: 'felt', felt: e.felt };
            throw e;
        }
    });

    const resultat = await sangerRepo.medSynkLaas(req.tenant.id, async () => {
        const bibliotek = await sangerRepo.hentForSynk(req.tenant.id);
        const ut = [];
        for (const s of innsendt) {
            if (s.feil) {
                ut.push({ nr: s.nr, handling: 'feil', feil: s.feil, felt: s.felt });
                continue;
            }
            const treff = s.id ? bibliotek.find((r) => r.id === s.id) || 'mangler' : finnIgjen(bibliotek, s.felter);
            if (treff === 'mangler') ut.push({ nr: s.nr, handling: 'feil', feil: 'finnes-ikke', id: s.id });
            else if (treff === 'tvetydig') ut.push({ nr: s.nr, handling: 'tvetydig' });
            else if (treff) {
                const rad = await sangerRepo.finn(req.tenant.id, treff.id);
                const endret = await sangerRepo.oppdater(req.tenant.id, rad.id, slaSammen(rad, s.felter));
                ut.push({ nr: s.nr, handling: endret ? 'endret' : 'uendret', id: rad.id });
            } else {
                const id = await sangerRepo.opprett(req.tenant.id, slaSammen({}, s.felter), null);
                ut.push({ nr: s.nr, handling: 'ny', id });
            }
        }
        return ut;
    });
    if (!resultat) return feil(res, 409, 'opptatt');
    await loggSanger(req, res, resultat.filter((r) => r.handling === 'ny').length, resultat.filter((r) => r.handling === 'endret').length);
    res.json({ ok: true, sanger: resultat });
}));

module.exports = router;
module.exports.lesJson = lesJson;
module.exports.tekstTilChordPro = tekstTilChordPro;
/** Grensene, til testene (API-dokumentasjonen skal si det samme). */
module.exports.GRENSER = { MAKS_KROPP, MAKS_SANGER_PER_SYNK, MAKS_TEKST, MAKS_INFORMASJON, MAKS_ROLLER, MAKS_PERSONER, MAKS_VARIGHET };
