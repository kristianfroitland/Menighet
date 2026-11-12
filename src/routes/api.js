/**
 * API for Stream Deck via Bitfocus Companion (v1.77): `/t/<slug>/api/v1/...`, med personens egen nøkkel (Min konto).
 *
 *   GET  /live                 det som kjøres nå: punktet, tiden igjen, neste, «Ferdig ca.» (flate felt for Companion)
 *   POST /live/neste|forrige|stopp   som knappene i styringen (src/styringHandling.js)
 *   POST /live/tid?endring=±1|±5     som tidsjusteringen i styringen
 *   ?mote=<id> velger møtet; uten velges dagens (se `velgMote`).
 *
 * Fire ting å vite:
 *  1. Nøkkelen er ENESTE vei inn: `Authorization: Bearer <nøkkel>` eller `?nokkel=`. Økten leses aldri, så API-et kan ikke
 *     brukes fra en annen nettside med noens informasjonskapsler (ingen CSRF å beskytte).
 *  2. Rolle og status leses fra databasen hver gang (`finnVedApiNokkel`): deaktivert eller nedgradert = avvist med én gang.
 *  3. Bare én styrer (repos/styring.js): en knapp fra Stream Deck er et trykk fra personen selv, og styrer en annen, blir
 *     svaret 409 med navnet. GET endrer ingenting (`les`).
 *  4. Feilene er koder, ikke setninger: Companion viser dem ikke, og de er de samme på alle språk.
 */
const express = require('express');
const router = express.Router({ mergeParams: true });
const { pool } = require('../db');
const usersRepo = require('../repos/users');
const meetingsRepo = require('../repos/meetings');
const styringRepo = require('../repos/styring');
const styringHandling = require('../styringHandling');
const aktivitet = require('../aktivitet');
const { kringkastOppdatering } = require('../ws');
const { punktTider, iDag, jsonForScript } = require('../helpers');
const { lagOversetter } = require('../i18n');

const ROLLER = ['admin', 'ansatt', 'moteleder'];
const TIDSJUSTERINGER = [-5, -1, 1, 5];
// Companion spør gjerne hvert sekund eller oftere; dette er godt over det, men stopper en løpsk løkke.
const MAKS_PER_MINUTT = 600;
const MAKS_FEIL_PER_MINUTT = 60;

const teller = new Map();
function forMange(nokkel, maks) {
    const naa = Date.now();
    const rad = teller.get(nokkel);
    if (!rad || naa - rad.start > 60000) {
        teller.set(nokkel, { start: naa, antall: 1 });
        if (teller.size > 10000) for (const [k, v] of teller) if (naa - v.start > 60000) teller.delete(k);
        return false;
    }
    rad.antall++;
    return rad.antall > maks;
}

const feil = (res, status, kode, mer = {}) => res.status(status).json({ ok: false, feil: kode, ...mer });

router.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const fraHode = (req.get('authorization') || '').match(/^Bearer\s+(\S+)$/i);
    const nokkel = fraHode ? fraHode[1] : typeof req.query.nokkel === 'string' ? req.query.nokkel : '';
    if (forMange(`ip:${req.ip}`, MAKS_FEIL_PER_MINUTT * 20)) return feil(res, 429, 'for-mange');
    const bruker = await usersRepo.finnVedApiNokkel(req.tenant.id, nokkel);
    if (!bruker) {
        if (forMange(`feil:${req.ip}`, MAKS_FEIL_PER_MINUTT)) return feil(res, 429, 'for-mange');
        return feil(res, 401, 'nokkel');
    }
    if (!ROLLER.includes(bruker.rolle)) return feil(res, 403, 'tilgang');
    if (forMange(`bruker:${bruker.id}`, MAKS_PER_MINUTT)) return feil(res, 429, 'for-mange');
    req.apiBruker = bruker;
    req.apiNokkel = nokkel;
    next();
});

/**
 * Møtet: `?mote=<id>` i organisasjonen, ellers et møte der noe går (i dag eller i går), ellers det siste av dagens møter
 * som begynner innen tre timer (så et show kl. 18 velges utover ettermiddagen etter gudstjenesten kl. 11), ellers dagens første.
 */
async function velgMote(req) {
    if (req.query.mote !== undefined) return meetingsRepo.finn(req.tenant.id, req.query.mote);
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
    const aktivt = i === -1 ? null : liste[i];
    const neste = aktivt ? liste[i + 1] || (start.del === 'ovelse' ? mote.kjoreplan[0] : null) || null : liste[0] || null;
    const startet = aktivt && mote.aktivtPunktStartetAt ? Date.parse(String(mote.aktivtPunktStartetAt).replace(' ', 'T') + 'Z') : null;
    const igjenSek = aktivt && aktivt.varighetMin && startet ? Math.round((startet + aktivt.varighetMin * 60000 - naa) / 1000) : null;
    const etterMin = aktivt ? liste.slice(i + 1).reduce((sum, p) => sum + (p.varighetMin || 0), 0) : 0;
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

module.exports = router;
