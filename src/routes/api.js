/**
 * API for Stream Deck via Bitfocus Companion (v1.77): `/t/<slug>/api/v1/...`, med personens egen nøkkel (Min konto).
 *
 *   GET  /live                 det som kjøres nå: punktet, tiden igjen, neste, «Ferdig ca.» (flate felt for Companion)
 *   POST /live/neste|forrige|stopp   som knappene i styringen (src/styringHandling.js)
 *   POST /live/tid?endring=±1|±5     som tidsjusteringen i styringen
 *   ?mote=<id> velger møtet; uten velges dagens (se `velgMote`).
 *
 * Seks ting å vite:
 *  1. Nøkkelen er ENESTE vei inn: `Authorization: Bearer <nøkkel>` eller `?nokkel=`. Økten leses aldri, så API-et kan ikke
 *     brukes fra en annen nettside med noens informasjonskapsler (ingen CSRF å beskytte).
 *  2. Rolle og status leses fra databasen hver gang (`finnVedApiNokkel`): deaktivert eller nedgradert = avvist med én gang.
 *  3. Bare én styrer (repos/styring.js): en knapp fra Stream Deck er et trykk fra personen selv, og styrer en annen, blir
 *     svaret 409 med navnet. GET endrer ingenting (`les`).
 *  4. Feilene er koder, ikke setninger: Companion viser dem ikke, og de er de samme på alle språk.
 *  5. Alt svarer JSON (v1.96): også uten modulen Kjøreplan (`modul`) og når noe kaster (`intern`), som lese-API-et.
 *  6. Dokumentert i juss/<nb|en>/api.md («Stream Deck, Companion og OBS»). test-tilgang krever at feiltabellen der er
 *     nøyaktig kodene i denne fila, og at grensene er `GRENSER`; test-api at felttabellen er nøyaktig feltene i svaret.
 *     **Et nytt felt, en ny kode eller en ny grense: skriv det i dokumentasjonen på begge språk.**
 */
const express = require('express');
const router = express.Router({ mergeParams: true });
const { pool } = require('../db');
const usersRepo = require('../repos/users');
const { innenfor } = require('../ratelimit');
const meetingsRepo = require('../repos/meetings');
const bolker = require('../bolker');
const styringRepo = require('../repos/styring');
const styringHandling = require('../styringHandling');
const aktivitet = require('../aktivitet');
const { kringkastOppdatering } = require('../ws');
const { punktTider, iDag, jsonForScript, tilId } = require('../helpers');
const { lagOversetter } = require('../i18n');
const { harModul } = require('../moduler');

const ROLLER = ['admin', 'ansatt', 'moteleder'];
const TIDSJUSTERINGER = [-5, -1, 1, 5];
// Companion spør gjerne hvert sekund eller oftere; dette er godt over det, men stopper en løpsk løkke.
const MAKS_PER_MINUTT = 600;
const MAKS_FEIL_PER_MINUTT = 60;
// Alt fra samme adresse, også med gyldige nøkler: flere Companion-maskiner bak samme ruter.
const MAKS_PER_IP = MAKS_FEIL_PER_MINUTT * 20;

// Høyst `maks` i minuttet, delt mellom prosessene (v1.95, src/ratelimit.js).
async function forMange(nokkel, maks) {
    return !(await innenfor(`streamdeck:${nokkel}`, maks, 60000));
}

const feil = (res, status, kode, mer = {}) => res.status(status).json({ ok: false, feil: kode, ...mer });

router.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!harModul(req.tenant, 'kjoreplan')) return feil(res, 404, 'modul');
    // Fra Lys (v1.99, src/routes/apiApp.js): maskinens nøkkel, personen og rollen er alt sjekket. Lys følger og styrer
    // møtet som personen selv, uten den personlige Stream Deck-nøkkelen.
    if (req.appTilgang) {
        const a = req.appTilgang;
        req.apiBruker = { id: a.brukerId, navn: a.navn, rolle: a.rolle, sprak: a.sprak };
        req.apiNokkel = '';
        return next();
    }
    const fraHode = (req.get('authorization') || '').match(/^Bearer\s+(\S+)$/i);
    const nokkel = fraHode ? fraHode[1] : typeof req.query.nokkel === 'string' ? req.query.nokkel : '';
    if (await forMange(`ip:${req.ip}`, MAKS_PER_IP)) return feil(res, 429, 'for-mange');
    const bruker = await usersRepo.finnVedApiNokkel(req.tenant.id, nokkel);
    if (!bruker) {
        if (await forMange(`feil:${req.ip}`, MAKS_FEIL_PER_MINUTT)) return feil(res, 429, 'for-mange');
        return feil(res, 401, 'nokkel');
    }
    if (!ROLLER.includes(bruker.rolle)) return feil(res, 403, 'tilgang');
    if (await forMange(`bruker:${bruker.id}`, MAKS_PER_MINUTT)) return feil(res, 429, 'for-mange');
    req.apiBruker = bruker;
    req.apiNokkel = nokkel;
    next();
});

/**
 * Møtet: `?mote=<id>` i organisasjonen, ellers et møte der noe går (i dag eller i går), ellers det siste av dagens møter
 * som begynner innen tre timer (så et show kl. 18 velges utover ettermiddagen etter gudstjenesten kl. 11), ellers dagens første.
 */
async function velgMote(req) {
    // Bare et tall (v1.96): `?mote=1&mote=2` ble en liste, som mysql2 skrev rett inn i spørringen («id = '1', '2'»), altså 500.
    if (req.query.mote !== undefined) {
        const id = tilId(req.query.mote);
        return id ? meetingsRepo.finn(req.tenant.id, id) : null;
    }
    const idag = iDag();
    const [igang] = await pool.query(
        `SELECT id FROM meetings WHERE tenant_id = ? AND aktivt_punkt_id IS NOT NULL AND dato BETWEEN DATE_SUB(?, INTERVAL 1 DAY) AND ?
          ORDER BY aktivt_punkt_startet_at DESC LIMIT 1`, [req.tenant.id, idag, idag]);
    if (igang[0]) return meetingsRepo.finn(req.tenant.id, igang[0].id);
    const [dagens] = await pool.query(
        `SELECT id, tid, ovelse_dato, ovelse_tid, live_ovelse FROM meetings
          WHERE tenant_id = ? AND dato = ? AND kalender_avlyst = FALSE ORDER BY tid, id`, [req.tenant.id, idag]);
    if (dagens.length === 0) return null;
    // I minutter etter midnatt (norsk tid), så tre timer fram fra kl. 22 også tar med kveldens siste.
    const minutter = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
    const grense = minutter(osloKlokke(Date.now())) + 180;
    const start = (m) => String(m.live_ovelse && m.ovelse_tid && String(m.ovelse_dato) === idag ? m.ovelse_tid : m.tid).slice(0, 5);
    const aktuelle = dagens.filter((m) => minutter(start(m)) <= grense);
    return meetingsRepo.finn(req.tenant.id, (aktuelle.length ? aktuelle[aktuelle.length - 1] : dagens[0]).id);
}

function osloKlokke(ms) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(ms);
}

function minSek(sekunder) {
    const abs = Math.abs(Math.round(sekunder));
    const t = Math.floor(abs / 3600);
    const toSiffer = (n) => String(n).padStart(2, '0');
    const tekst = (t > 0 ? `${t}:${toSiffer(Math.floor((abs % 3600) / 60))}` : String(Math.floor(abs / 60))) + ':' + toSiffer(abs % 60);
    return (sekunder < 0 ? '−' : '') + tekst;
}

/** Det Companion viser: flate felt med ferdig formaterte tekster, og tallene for dem som vil regne selv. */
async function status(req, mote) {
    const naa = Date.now();
    const start = meetingsRepo.liveStart(mote);
    const liste = meetingsRepo.livePunkter(mote);
    const i = liste.findIndex((p) => p.id === mote.aktivtPunktId);
    // En bolk som fikk innhold mens den gikk (v1.106): den er det som går, og «neste» er det første punktet inni.
    const iGang = i === -1 ? bolker.aktivBolk(meetingsRepo.liveListe(mote), mote.aktivtPunktId) : null;
    const forBolk = iGang ? liste.findIndex((p) => p.id === iGang.forsteId) : -1;
    const aktivt = i !== -1 ? liste[i] : forBolk !== -1 ? iGang.bolk : null;
    const etter = forBolk !== -1 ? liste.slice(forBolk) : liste.slice(i + 1);
    // Etter øvelsen: det første som kjøres i møtet.
    const neste = aktivt ? etter[0] || (start.del === 'ovelse' ? bolker.kjorbare(mote.kjoreplan)[0] : null) || null : liste[0] || null;
    const startet = aktivt && mote.aktivtPunktStartetAt ? Date.parse(String(mote.aktivtPunktStartetAt).replace(' ', 'T') + 'Z') : null;
    const igjenSek = aktivt && aktivt.varighetMin && startet ? Math.round((startet + aktivt.varighetMin * 60000 - naa) / 1000) : null;
    // Hvor lenge punktet har gått (v1.96): det eneste tallet for et punkt uten varighet, som en tale uten fast lengde.
    const bruktSek = aktivt && startet ? Math.max(0, Math.round((naa - startet) / 1000)) : null;
    const etterMin = aktivt ? etter.reduce((sum, p) => sum + (p.varighetMin || 0), 0) : 0;
    let ferdig = '';
    if (aktivt && startet) {
        ferdig = osloKlokke(Math.max(naa, startet + (aktivt.varighetMin || 0) * 60000) + etterMin * 60000).slice(0, 5);
    } else {
        const tider = punktTider(start.tid, liste);
        ferdig = tider ? tider.slutt : '';
    }
    const styring = await styringRepo.les(req.tenant.id, mote.id, req.apiBruker.id);
    return {
        ok: true,
        mote: { id: mote.id, tittel: mote.tittel || '', dato: mote.dato, tid: mote.tid },
        del: start.del,
        punkt: aktivt ? aktivt.tittel : '',
        nr: aktivt ? i + 1 : 0,
        antall: liste.length,
        neste: neste ? neste.tittel : '',
        igjen: igjenSek === null ? '' : minSek(igjenSek),
        igjen_sek: igjenSek,
        over_tid: igjenSek !== null && igjenSek < 0,
        brukt: bruktSek === null ? '' : minSek(bruktSek),
        brukt_sek: bruktSek,
        ferdig_ca: ferdig,
        klokke: osloKlokke(naa),
        startet: startet ? new Date(startet).toISOString() : null,
        styrer: styring.styrer || null,
        kan_styre: !!styring.min,
    };
}

/**
 * OBS-kilde (v1.80, views/obs.ejs): en side til en nettleserkilde i OBS, med nøkkelen i adressen siden OBS ikke kan logge inn.
 * `?vis=` er en liste av punkt, tid, neste og klokke (hvitliste), `?plass=oppe` flytter feltet opp, og `?mote=` følger med.
 */
const OBS_VIS = ['punkt', 'tid', 'neste', 'klokke'];
router.get('/obs', (req, res) => {
    const vis = String(req.query.vis || 'punkt,tid').split(',').filter((v) => OBS_VIS.includes(v));
    const mote = /^\d{1,10}$/.test(String(req.query.mote || '')) ? `?mote=${req.query.mote}` : '';
    res.render('obs', {
        t: lagOversetter(req.apiBruker.sprak),
        vis,
        plass: req.query.plass === 'oppe' ? 'oppe' : 'nede',
        adresse: `${req.tenant.basePath}/api/v1/live${mote}`,
        nokkel: req.apiNokkel,
        jsonForScript,
    });
});

router.get('/live', async (req, res) => {
    const mote = await velgMote(req);
    if (!mote) return feil(res, 404, 'ingen-mote');
    res.json(await status(req, mote));
});

/** En knapp: bare den som styrer (eller ingen styrer ennå, så blir personen det, som i styringen). */
async function somStyrer(req, res) {
    const mote = await velgMote(req);
    if (!mote) { feil(res, 404, 'ingen-mote'); return null; }
    const styring = await styringRepo.puls(req.tenant.id, mote.id, req.apiBruker.id);
    if (!styring || !styring.min) { feil(res, 409, 'annen-styrer', { styrer: (styring && styring.styrer) || null }); return null; }
    return mote;
}

router.post('/live/tid', async (req, res) => {
    const endring = Number(req.query.endring !== undefined ? req.query.endring : (req.body || {}).endring);
    if (!TIDSJUSTERINGER.includes(endring)) return feil(res, 400, 'handling');
    const mote = await somStyrer(req, res);
    if (!mote) return;
    const punkt = await meetingsRepo.justerAktivtPunkt(req.tenant.id, mote.id, endring);
    if (punkt) await aktivitet.logg(req, res, 'plan.punktEndret', { mote: aktivitet.moteVerdi(mote), punkt: punkt.tittel, erOvelse: punkt.erOvelse });
    await kringkastOppdatering(mote.id);
    res.json(await status(req, await meetingsRepo.finn(req.tenant.id, mote.id)));
});

router.post('/live/:handling', async (req, res) => {
    if (!['neste', 'forrige', 'stopp'].includes(req.params.handling)) return feil(res, 400, 'handling');
    const mote = await somStyrer(req, res);
    if (!mote) return;
    await styringHandling.utfor(req.tenant.id, mote, req.params.handling);
    await kringkastOppdatering(mote.id);
    res.json(await status(req, await meetingsRepo.finn(req.tenant.id, mote.id)));
});

router.use((req, res) => feil(res, 404, 'finnes-ikke'));

// En feil i en rute (eller i nøkkelsjekken over) blir JSON, ikke appens feilside: Companion kan ikke lese en HTML-side.
// Fire parametre, også `next` som ikke brukes: ellers er det ikke en feilbehandler for Express.
// eslint-disable-next-line no-unused-vars
router.use((err, req, res, next) => {
    console.error('API-feil (Stream Deck):', err);
    if (!res.headersSent) feil(res, 500, 'intern');
});

module.exports = router;
module.exports.GRENSER = { MAKS_PER_MINUTT, MAKS_FEIL_PER_MINUTT, MAKS_PER_IP };
