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
        'SELECT id, navn, rekkefolge FROM intercom_kanaler WHERE tenant_id = ? ORDER BY rekkefolge, id',
        [tenantId]
    );
    return rader.map((r) => ({ id: r.id, navn: r.navn, rekkefolge: r.rekkefolge }));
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
 * Til den periodiske sjekken av dem som er koblet til: navn, status, rolle og basetilgang, for de oppgitte personene i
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

module.exports = { MAKS_KANALER, MAKS_NAVN, rensNavn, hentKanaler, opprettKanal, endreKanal, slettKanal, flyttKanal, hentPersoner, hentOrganisasjoner };
