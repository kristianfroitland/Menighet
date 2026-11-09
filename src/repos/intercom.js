/**
 * Intercom (v1.81): kanalene. Selve sanntidsdelen (hvem lytter og snakker på hva) står i src/intercom.js, i minnet.
 *
 * Kanalene slettes ekte: ingenting annet peker på dem. En som står og lytter på en kanal som slettes, mister den med
 * én gang (`intercom.oppdaterKanaler`, kalt fra ruten).
 */
const { pool } = require('../db');

const MAKS_KANALER = 16;
const MAKS_NAVN = 40;

function rensNavn(navn) {
    return String(navn || '').replace(/\s+/g, ' ').trim().slice(0, MAKS_NAVN);
}

async function hentKanaler(tenantId) {
    const [rader] = await pool.query(
        'SELECT id, navn, rekkefolge, tilgang FROM intercom_kanaler WHERE tenant_id = ? ORDER BY rekkefolge, id',
        [tenantId]
    );
    return rader.map((r) => ({ id: r.id, navn: r.navn, rekkefolge: r.rekkefolge, tilgang: r.tilgang === 'medlemmer' ? 'medlemmer' : 'alle' }));
}

/**
 * Tilgang per kanal (v1.83): de som er lagt til, per kanal. Map kanalId -> Map userId -> varsle (bool). Bare aktive,
 * ikke skjulte personer i organisasjonen.
 */
async function hentMedlemmer(tenantId) {
    const [rader] = await pool.query(
        `SELECT m.kanal_id, m.user_id, m.varsle FROM intercom_medlemmer m
           JOIN intercom_kanaler k ON k.id = m.kanal_id
           JOIN users u ON u.id = m.user_id
          WHERE k.tenant_id = ? AND u.tenant_id = k.tenant_id AND u.status = 'active'`,
        [tenantId]
    );
    const kart = new Map();
    for (const r of rader) {
        if (!kart.has(r.kanal_id)) kart.set(r.kanal_id, new Map());
        kart.get(r.kanal_id).set(r.user_id, !!r.varsle);
    }
    return kart;
}

/**
 * Regelen for hvem som får bruke en kanal (v1.83), ÉN plass: admin alltid, ellers «alle»-kanaler og kanaler personen er
 * lagt til i. Basestasjonen (admin eller gruppen «Basestasjoner») kobler sammen alle kanalene og får alle.
 */
function harTilgang(kanal, medlemmer, userId, { admin = false, base = false } = {}) {
    if (admin || base || kanal.tilgang !== 'medlemmer') return true;
    const m = medlemmer.get(kanal.id);
    return !!m && m.has(userId);
}

/** Kanalene personen får bruke, med `medlem` (lagt til) og `varsle` (sitt eget valg). Til sidene. */
async function kanalerFor(tenantId, userId, { admin = false, base = false } = {}) {
    const [kanaler, medlemmer] = await Promise.all([hentKanaler(tenantId), hentMedlemmer(tenantId)]);
    return kanaler
        .filter((k) => harTilgang(k, medlemmer, userId, { admin, base }))
        .map((k) => {
            const m = medlemmer.get(k.id);
            return { ...k, medlem: !!m && m.has(userId), varsle: !!m && m.get(userId) === true };
        });
}

/** Hvem som er lagt til i kanalen, og om bare de får bruke den. Bare personer i organisasjonen tas med. */
async function settTilgang(tenantId, kanalId, { tilgang, userIder }) {
    const [[kanal]] = await pool.query('SELECT id FROM intercom_kanaler WHERE tenant_id = ? AND id = ?', [tenantId, kanalId]);
    if (!kanal) return false;
    await pool.query('UPDATE intercom_kanaler SET tilgang = ? WHERE id = ?', [tilgang === 'medlemmer' ? 'medlemmer' : 'alle', kanal.id]);
    const onsket = [...new Set((userIder || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    const [gyldige] = onsket.length
        ? await pool.query('SELECT id FROM users WHERE tenant_id = ? AND id IN (?) AND skjult = FALSE', [tenantId, onsket])
        : [[]];
    const ider = gyldige.map((r) => r.id);
    // De som allerede er med, beholder sitt eget valg om varsel.
    if (ider.length) await pool.query('DELETE FROM intercom_medlemmer WHERE kanal_id = ? AND user_id NOT IN (?)', [kanal.id, ider]);
    else await pool.query('DELETE FROM intercom_medlemmer WHERE kanal_id = ?', [kanal.id]);
    for (const id of ider) await pool.query('INSERT IGNORE INTO intercom_medlemmer (kanal_id, user_id) VALUES (?, ?)', [kanal.id, id]);
    return true;
}

/** Personens eget valg om varsel på en kanal de er lagt til i. Gir false når de ikke er lagt til. */
async function settVarsle(tenantId, kanalId, userId, varsle) {
    const [res] = await pool.query(
        `UPDATE intercom_medlemmer m JOIN intercom_kanaler k ON k.id = m.kanal_id SET m.varsle = ?
          WHERE k.tenant_id = ? AND m.kanal_id = ? AND m.user_id = ?`,
        [varsle ? 1 : 0, tenantId, kanalId, userId]
    );
    return res.affectedRows > 0;
}

/** Personene i organisasjonen (id og navn), til tilgangsskjemaet og «Direkte». Aktive og ikke skjulte. */
async function hentPersonerIOrg(tenantId) {
    const [rader] = await pool.query(
        "SELECT id, navn FROM users WHERE tenant_id = ? AND status = 'active' AND skjult = FALSE ORDER BY navn", [tenantId]);
    return rader.map((r) => ({ id: r.id, navn: r.navn }));
}

/** Gir id-en, null ved tomt navn, eller 'fullt' når organisasjonen har MAKS_KANALER. */
async function opprettKanal(tenantId, navn) {
    const rent = rensNavn(navn);
    if (!rent) return null;
    const [[{ antall, storste }]] = await pool.query(
        'SELECT COUNT(*) AS antall, COALESCE(MAX(rekkefolge), -1) AS storste FROM intercom_kanaler WHERE tenant_id = ?',
        [tenantId]
    );
    if (Number(antall) >= MAKS_KANALER) return 'fullt';
    const [res] = await pool.query(
        'INSERT INTO intercom_kanaler (tenant_id, navn, rekkefolge) VALUES (?, ?, ?)',
        [tenantId, rent, Number(storste) + 1]
    );
    return res.insertId;
}

async function endreKanal(tenantId, id, navn) {
    const rent = rensNavn(navn);
    if (!rent) return false;
    const [res] = await pool.query('UPDATE intercom_kanaler SET navn = ? WHERE tenant_id = ? AND id = ?', [rent, tenantId, id]);
    return res.affectedRows > 0;
}

async function slettKanal(tenantId, id) {
    const [res] = await pool.query('DELETE FROM intercom_kanaler WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    return res.affectedRows > 0;
}

async function flyttKanal(tenantId, id, retning) {
    const alle = await hentKanaler(tenantId);
    const i = alle.findIndex((k) => k.id === Number(id));
    const j = retning === 'opp' ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= alle.length) return false;
    // Nummererer hele lista på nytt: to kanaler med lik rekkefølge (laget samtidig) kunne ellers ikke byttes.
    [alle[i], alle[j]] = [alle[j], alle[i]];
    for (let n = 0; n < alle.length; n++) {
        await pool.query('UPDATE intercom_kanaler SET rekkefolge = ? WHERE tenant_id = ? AND id = ?', [n, tenantId, alle[n].id]);
    }
    return true;
}

/**
 * Til den periodiske sjekken av dem som er koblet til (intercom, og fra 1.83.1 live og chat i src/ws.js): navn, status,
 * rolle og basetilgang, for de oppgitte personene i
 * én organisasjon. Personer som ikke finnes (slettet), står ikke i kartet.
 */
async function hentPersoner(tenantId, brukerIder) {
    if (!brukerIder.length) return new Map();
    const [rader] = await pool.query(
        'SELECT id, navn, rolle, status, intercom_base FROM users WHERE tenant_id = ? AND id IN (?)',
        [tenantId, brukerIder]
    );
    return new Map(rader.map((r) => [r.id, r]));
}

/** Organisasjonene som fortsatt kan bruke intercomen: aktive, og ikke en prøveperiode som er ute. */
async function hentOrganisasjoner(tenantIder) {
    if (!tenantIder.length) return new Map();
    const [rader] = await pool.query(
        `SELECT id, status, (prove_utloper IS NOT NULL AND prove_utloper <= NOW()) AS prove_ute
           FROM tenants WHERE id IN (?)`,
        [tenantIder]
    );
    return new Map(rader.map((r) => [r.id, { aktiv: r.status === 'active', proveUte: !!Number(r.prove_ute) }]));
}

module.exports = { MAKS_KANALER, MAKS_NAVN, rensNavn, hentKanaler, hentMedlemmer, harTilgang, kanalerFor, settTilgang, settVarsle, hentPersonerIOrg, opprettKanal, endreKanal, slettKanal, flyttKanal, hentPersoner, hentOrganisasjoner };
