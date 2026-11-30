/**
 * Webhooks (v1.91): Showflow sier fra til en adresse organisasjonen har valgt, når noe endres.
 *
 * Seks ting å vite:
 *  1. `utlos(tenantId, type, lagData)` legger hendelsen i køen (webhook_leveringer) for hver aktiv webhook som vil ha
 *     den. `lagData` kalles BARE når noen vil ha hendelsen, så de fleste organisasjonene (uten webhooks) betaler med
 *     ett oppslag. Den kaster aldri: en feil her skal aldri stoppe det brukeren gjorde (feilen går til feilloggen).
 *  2. Hendelsene utløses der dataene endres, ikke i rutene, så alle veier inn er med: appen, faste møter,
 *     kalenderimporten, API-et og Stream Deck. Se `utlos(` i src/repos (meetings, moteserier, kalender).
 *  3. Leveringen (`kjor`) går i bakgrunnen: hvert 15. sekund, og med én gang etter en hendelse. Hver levering er en POST
 *     med JSON, signert med webhookens nøkkel (`Showflow-Signatur: t=<unix>,v1=<hmac-sha256 av "<t>.<innhold>">`).
 *     Svar 2xx = levert. Ellers nye forsøk etter `VENT_MIN`, og etter siste forsøk `feilet`. Feiler `STOPP_ETTER`
 *     leveringer på rad, stoppes webhooken (admin kan starte den igjen).
 *  4. Adressen er en kundes: sendingen går gjennom `sendTrygt` (src/tryggHenting.js): bare https, ingen interne
 *     adresser (sjekket i DNS ved tilkoblingen), ingen omdirigeringer, frist og grense på svaret.
 *  5. Innholdet har navn på møter, roller og personer, aldri e-post, telefon eller notater. Leveringene ryddes etter
 *     `LAGRES_DAGER`.
 *  6. Én prosess (som resten av appen): `kjorer` hindrer at to runder går samtidig i samme prosess, og `taTilSending`
 *     er betinget, så to prosesser heller aldri sender samme rad.
 */
const crypto = require('crypto');
const repo = require('./repos/integrasjoner');
const { sendTrygt } = require('./tryggHenting');
const { config } = require('./config');
const { pool } = require('./db');

/** Hendelsene en webhook kan velge. Rekkefølgen er visningsrekkefølgen. */
const HENDELSER = ['mote.opprettet', 'mote.endret', 'mote.slettet', 'bemanning.endret', 'bemanning.svar', 'plan.publisert'];
/** Minutter før forsøk 2, 3, … Etter siste forsøk er det over (omtrent ett døgn og åtte timer i alt). */
const VENT_MIN = [1, 5, 30, 120, 360, 1440];
const STOPP_ETTER = 5;
const LAGRES_DAGER = 30;
const TIDSFRIST_MS = 10000;

let automatisk = false;
let kjorer = false;
let planlagt = false;

/** Møtet slik det står i en hendelse. `url` bare når BASE_URL er satt (ellers vet vi ikke adressen). */
function moteData(slug, m) {
    const base = (config.baseUrlOverride || '').replace(/\/$/, '');
    return {
        id: m.id,
        dato: String(m.dato).slice(0, 10),
        tid: String(m.tid || '').slice(0, 5),
        tittel: m.tittel || '',
        avlyst: !!(m.kalender_avlyst ?? m.kalenderAvlyst),
        url: base ? `${base}/t/${slug}/mote/${m.id}` : null,
    };
}

/**
 * Legger en hendelse i køen. `lagData(slug)` gir data for én hendelse, en liste (én hendelse hver), eller null.
 * Gir antall leveringer som ble lagt i køen.
 */
async function utlos(tenantId, type, lagData) {
    try {
        if (!HENDELSER.includes(type) && type !== 'ping') throw new Error(`Ukjent webhook-hendelse: ${type}`);
        const mottakere = await repo.abonnenter(tenantId, type);
        if (mottakere.length === 0) return 0;
        const data = await lagData(mottakere[0].slug);
        const liste = (Array.isArray(data) ? data : [data]).filter(Boolean);
        let lagt = 0;
        for (const d of liste) {
            const hendelse = konvolutt(mottakere[0].slug, type, d);
            for (const w of mottakere) {
                if (await repo.leggIKo(w.id, { hendelseId: hendelse.id, type, innhold: JSON.stringify(hendelse) })) lagt++;
            }
        }
        if (lagt) planlegg();
        return lagt;
    } catch (feil) {
        console.error('Webhook-hendelsen ble ikke lagt i køen:', feil);
        return 0;
    }
}

function konvolutt(slug, type, data) {
    return { id: crypto.randomUUID(), type, tidspunkt: new Date().toISOString(), organisasjon: slug, data };
}

/** Signaturen mottakeren kan sjekke: HMAC-SHA256 av «<t>.<innhold>» med webhookens nøkkel. */
function signer(hemmelighet, tidspunkt, innhold) {
    return crypto.createHmac('sha256', hemmelighet).update(`${tidspunkt}.${innhold}`).digest('hex');
}

/** Sender én levering. Gir { levert, httpStatus, feilkode }. Skriver utfallet selv. */
async function leverEn(rad, { tillatPrivat = false } = {}) {
    const w = await repo.finnWebhookMedHemmeligheter(rad.webhook_id);
    if (!w || !w.aktiv || !w.url || !w.hemmelighet) {
        await repo.merkAvbrutt(rad.id);
        return { levert: false, httpStatus: null, feilkode: 'stoppet' };
    }
    const t = Math.floor(Date.now() / 1000);
    let httpStatus = null;
    let feilkode = null;
    try {
        const svar = await sendTrygt(w.url, {
            body: rad.innhold,
            // WEBHOOK_TIDSFRIST_MS bare for testene (som ikke vil vente 10 sekunder på en mottaker som ikke svarer).
            tidsavbruddMs: Number(process.env.WEBHOOK_TIDSFRIST_MS) || TIDSFRIST_MS,
            tillatPrivat,
            headers: {
                'User-Agent': 'Showflow-Webhook/1.0',
                'Showflow-Hendelse': rad.type,
                'Showflow-Levering': rad.hendelse_id,
                'Showflow-Signatur': `t=${t},v1=${signer(w.hemmelighet, t, rad.innhold)}`,
            },
        });
        httpStatus = svar.status;
        if (httpStatus < 200 || httpStatus >= 300) feilkode = 'status';
    } catch (feil) {
        feilkode = feil.kode || 'ukjent';
    }
    const levert = feilkode === null;
    if (levert) {
        await repo.merkLevert(rad.id, httpStatus);
    } else {
        const forsokEtter = rad.forsok + 1;
        await repo.merkFeil(rad.id, { httpStatus, feilkode, omMinutter: forsokEtter <= VENT_MIN.length ? VENT_MIN[forsokEtter - 1] : null });
    }
    // Teller bare leveringer som er ferdige: levert, eller feilet etter siste forsøk. En test (ping) teller ikke.
    if (rad.type !== 'ping' && (levert || rad.forsok + 1 > VENT_MIN.length)) {
        if (await repo.registrerUtfall(w.id, levert, STOPP_ETTER)) {
            console.warn(`Webhook ${w.id} stoppet etter ${STOPP_ETTER} leveringer som feilet på rad.`);
        }
    }
    return { levert, httpStatus, feilkode };
}

/**
 * Sender det som er forfalt. `bare` (webhook-id-er) og `tillatPrivat` brukes bare av testene. Runder til køen er tom
 * eller tiden er brukt opp, med høyst `samtidig` mottakere om gangen.
 */
async function kjor({ bare = null, tillatPrivat = false, samtidig = 10, maksMs = 60000 } = {}) {
    if (bare && !bare.length) return 0;
    if (kjorer && !bare) return 0;
    if (!bare) kjorer = true;
    const slutt = Date.now() + maksMs;
    let sendt = 0;
    try {
        await repo.slippHengende({ bare });
        while (Date.now() < slutt) {
            const rader = await repo.hentForfalte(samtidig, bare);
            if (rader.length === 0) break;
            const egne = [];
            for (const r of rader) if (await repo.taTilSending(r.id)) egne.push(r);
            if (egne.length === 0) break;
            await Promise.all(egne.map((r) => leverEn(r, { tillatPrivat }).catch((feil) => console.error('Webhook-levering feilet:', feil))));
            sendt += egne.length;
        }
    } finally {
        if (!bare) kjorer = false;
    }
    return sendt;
}

/** Kjører køen snart (etter en hendelse), bare i serveren. Testene kaller `kjor` selv. */
function planlegg() {
    if (!automatisk || planlagt) return;
    planlagt = true;
    setTimeout(() => {
        planlagt = false;
        kjor().catch((feil) => console.error('Webhook-køen feilet:', feil));
    }, 200).unref();
}

/**
 * Fra server.js: køen hvert 15. sekund, og rydding av gamle leveringer hver time. Med flere prosesser (v1.95) gjør bare
 * lederen dette (src/leder.js); en hendelse sendes likevel med én gang fra prosessen der den skjedde (`planlegg`), og
 * `taTilSending` er betinget, så to som sender samtidig, aldri sender det samme.
 */
function startTimere() {
    automatisk = true;
    const leder = require('./leder');
    setInterval(() => {
        if (leder.erLeder()) kjor().catch((feil) => console.error('Webhook-køen feilet:', feil));
    }, Number(process.env.WEBHOOK_INTERVALL_MS) || 15000).unref();
    setInterval(() => {
        if (leder.erLeder()) repo.ryddLeveringer(LAGRES_DAGER).catch((feil) => console.error('Rydding av webhook-leveringer feilet:', feil.message));
    }, 60 * 60 * 1000).unref();
}

/**
 * «Send en test» fra siden: en `ping` legges i køen og sendes med én gang, så admin ser svaret. Gir utfallet, eller
 * null når webhooken ikke finnes eller er stoppet.
 */
async function sendTest(tenantId, webhookId, { slug, tillatPrivat = false } = {}) {
    const w = await repo.finnWebhook(tenantId, webhookId);
    if (!w || !w.aktiv) return null;
    const hendelse = konvolutt(slug, 'ping', { webhook: { id: w.id, navn: w.navn } });
    const id = await repo.leggIKo(w.id, { hendelseId: hendelse.id, type: 'ping', innhold: JSON.stringify(hendelse) });
    if (!id || !(await repo.taTilSending(id))) return null;
    const rad = await repo.finnLevering(tenantId, w.id, id);
    // Testen prøves bare én gang: feiler den, er den ferdig (ikke nye forsøk i bakgrunnen).
    const utfall = await leverEn({ ...rad, forsok: VENT_MIN.length }, { tillatPrivat });
    return utfall;
}

// ---------- Hendelsene, med dataene de har ----------
// Kalles fra repoene ETTER at endringen er lagret (etter commit der det er en transaksjon).

/** Møtene slik de står nå, i organisasjonen. */
async function moteRader(tenantId, ider) {
    if (!ider || ider.length === 0) return [];
    const [rader] = await pool.query(
        'SELECT id, dato, tid, tittel, kalender_avlyst FROM meetings WHERE tenant_id = ? AND id IN (?) ORDER BY dato, tid, id', [tenantId, ider]);
    return rader;
}

/**
 * Møter som er laget, endret eller slettet: én hendelse per møte. `moterEllerIder` er rader (id, dato, tid, tittel,
 * kalender_avlyst), tatt vare på FØR en sletting, eller id-er som slås opp nå. `kilde`: app, serie, kalender eller api (v1.98).
 */
function moter(tenantId, type, moterEllerIder, kilde) {
    if (!moterEllerIder || moterEllerIder.length === 0) return Promise.resolve(0);
    return utlos(tenantId, type, async (slug) => {
        const liste = typeof moterEllerIder[0] === 'object' ? moterEllerIder : await moteRader(tenantId, moterEllerIder);
        return liste.map((m) => ({ mote: moteData(slug, m), kilde }));
    });
}

/** Navn på roller og personer i organisasjonen, som { id, navn }. */
async function navnPa(tenantId, rolleIder, personIder) {
    const [roller] = rolleIder.length ? await pool.query('SELECT id, navn FROM staffing_roles WHERE tenant_id = ? AND id IN (?)', [tenantId, rolleIder]) : [[]];
    const [personer] = personIder.length ? await pool.query('SELECT id, navn FROM users WHERE tenant_id = ? AND id IN (?)', [tenantId, personIder]) : [[]];
    const finn = (liste, id) => ({ id, navn: (liste.find((x) => x.id === id) || {}).navn || '' });
    return { rolle: (id) => finn(roller, id), person: (id) => finn(personer, id) };
}

/**
 * Bemanningen på et møte er lagret på nytt. `forListe`: [{ roleId, userId }] slik den var. Det som står i databasen NÅ,
 * er fasit for hva som ble lagt til (ikke det skjemaet ba om: en ugyldig rad lagres aldri). Ingen hendelse uten endring.
 */
function bemanning(tenantId, moteId, forListe) {
    const nokkel = (x) => `${x.roleId}:${x.userId}`;
    return utlos(tenantId, 'bemanning.endret', async (slug) => {
        const [mote] = await moteRader(tenantId, [moteId]);
        if (!mote) return null;
        const [na] = await pool.query('SELECT role_id, user_id FROM tildelinger WHERE meeting_id = ?', [moteId]);
        const etter = na.map((r) => ({ roleId: r.role_id, userId: r.user_id }));
        const forSett = new Set(forListe.map(nokkel));
        const etterSett = new Set(etter.map(nokkel));
        const lagtTil = etter.filter((x) => !forSett.has(nokkel(x)));
        const fjernet = forListe.filter((x) => !etterSett.has(nokkel(x)));
        if (lagtTil.length === 0 && fjernet.length === 0) return null;
        const alle = [...lagtTil, ...fjernet];
        const n = await navnPa(tenantId, [...new Set(alle.map((x) => x.roleId))], [...new Set(alle.map((x) => x.userId))]);
        const vis = (x) => ({ rolle: n.rolle(x.roleId), person: n.person(x.userId) });
        return { mote: moteData(slug, mote), lagtTil: lagtTil.map(vis), fjernet: fjernet.map(vis) };
    });
}

/** Noen har svart på en vakt. Svarets merknad er med i appen, men ikke her: den kan være personlig («syk»). */
function svar(tenantId, moteId, roleId, userId, verdi) {
    return utlos(tenantId, 'bemanning.svar', async (slug) => {
        const [mote] = await moteRader(tenantId, [moteId]);
        if (!mote) return null;
        const n = await navnPa(tenantId, [roleId], [userId]);
        return { mote: moteData(slug, mote), rolle: n.rolle(roleId), person: n.person(userId), svar: verdi };
    });
}

/** Kjøreplanen er publisert (v1.82: den var et utkast). */
function planPublisert(tenantId, moteId) {
    return utlos(tenantId, 'plan.publisert', async (slug) => {
        const [mote] = await moteRader(tenantId, [moteId]);
        return mote ? { mote: moteData(slug, mote) } : null;
    });
}

module.exports = {
    HENDELSER, VENT_MIN, STOPP_ETTER, LAGRES_DAGER,
    utlos, moter, moteRader, moteData, bemanning, svar, planPublisert, signer, leverEn, kjor, planlegg, startTimere, sendTest,
};
