/**
 * Tidene fra et møte som er kjørt live (v1.97, migrering 090): når hvert punkt startet og sluttet. Grunnlaget for
 * «Tidsbruk» (src/tidsbruk.js), der man ser hvor møtet sprakk og hvor det tok inn tid.
 *
 * Tre ting å vite:
 *  1. Skrives BARE av `registrer`, som meetingsRepo.settAktivtPunkt kaller i sin transaksjon, etter låsen på møteraden.
 *     Alt som setter det aktive punktet (kontrollrommet, Stream Deck, API-et), går dit, så tallene er de samme uansett
 *     hvor det ble trykket. `lukk` brukes der det aktive punktet nulles på andre måter (bytte mellom møtet og øvelsen).
 *  2. Kontrollrommet sender TILSTANDEN mange ganger (src/routes/mote.js, /styring/synk). Samme punkt med samme starttid
 *     er derfor ingen endring. Trykk gjort uten nett kommer fram som den siste tilstanden: punktene imellom ser vi ikke.
 *  3. `planlagt_min` er varigheten da punktet startet, før noen la til eller trakk fra minutter underveis.
 */
const { pool } = require('../db');

/**
 * Det aktive punktet går fra `for` til `til` (inne i en transaksjon med låsen på møtet). `til.startetAt` og `naaAt` er
 * UTC-tekster ('YYYY-MM-DD HH:MM:SS'), som meetings.aktivt_punkt_startet_at.
 */
async function registrer(tilkobling, tenantId, meetingId, { for: fra, til, naaAt }) {
    if (fra.punktId === til.punktId && fra.startetAt === til.startetAt) return;
    // Det som går nå, slutter når det neste starter (eller nå, ved Stopp). Aldri før det startet.
    await lukk(tilkobling, meetingId, til.punktId ? til.startetAt : naaAt);
    if (!til.punktId) return;
    await tilkobling.query(
        `INSERT INTO live_tider (tenant_id, meeting_id, kjoreplan_item_id, er_ovelse, tittel, planlagt_min, startet_at)
         SELECT ?, meeting_id, id, er_ovelse, tittel, varighet_min, ? FROM kjoreplan_items WHERE id = ? AND meeting_id = ?`,
        [tenantId, til.startetAt, til.punktId, meetingId]
    );
}

async function lukk(tilkobling, meetingId, sluttAt) {
    await (tilkobling || pool).query(
        'UPDATE live_tider SET sluttet_at = GREATEST(startet_at, ?) WHERE meeting_id = ? AND sluttet_at IS NULL',
        [sluttAt, meetingId]
    );
}

/** Alle tidene for ett møte i organisasjonen, i rekkefølgen de skjedde. */
async function hentForMote(tenantId, meetingId) {
    const [rader] = await pool.query(
        `SELECT id, kjoreplan_item_id AS punktId, er_ovelse AS erOvelse, tittel, planlagt_min AS planlagtMin,
                startet_at AS startetAt, sluttet_at AS sluttetAt
           FROM live_tider WHERE tenant_id = ? AND meeting_id = ? ORDER BY startet_at, id`,
        [tenantId, meetingId]
    );
    return rader.map((r) => ({ ...r, erOvelse: !!r.erOvelse }));
}

/** UTC-tekst for et tidspunkt i ms, som i meetings.aktivt_punkt_startet_at. */
function utc(ms) {
    return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

module.exports = { registrer, lukk, hentForMote, utc };
