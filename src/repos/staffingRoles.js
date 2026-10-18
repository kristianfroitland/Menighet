const { pool } = require('../db');

// Samme liste som migrations/003_standardroller_eksisterende_tenants.sql —
// brukes ved opprettelse av NYE tenants, migreringen dekker eksisterende.
const STANDARDROLLER = ['Lyd', 'Data', 'Lovsang', 'Taler', 'Møteleder'];

async function seedStandardroller(tenantId) {
    let rekkefolge = 1;
    for (const navn of STANDARDROLLER) {
        await pool.query('INSERT INTO staffing_roles (tenant_id, navn, rekkefolge) VALUES (?, ?, ?)', [tenantId, navn, rekkefolge]);
        rekkefolge++;
    }
}

async function hentAlle(tenantId) {
    const [rader] = await pool.query('SELECT * FROM staffing_roles WHERE tenant_id = ? ORDER BY rekkefolge', [tenantId]);
    return rader;
}

async function finn(tenantId, id) {
    const [rader] = await pool.query('SELECT * FROM staffing_roles WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    return rader[0] || null;
}

/**
 * Gruppene en rolle kan høre til. NULL = hovedmøtet, som er alt som fantes før
 * søndagsskolen kom til. Listen siles mot ved lagring, slik at en verdi fra et
 * skjema aldri kan bli en ny gruppe ved et uhell.
 */
const GRUPPER = ['sondagsskole'];

function gyldigGruppe(gruppe) {
    return GRUPPER.includes(gruppe) ? gruppe : null;
}

async function opprett(tenantId, navn, gruppe, erMatrolle) {
    const [[{ storste }]] = await pool.query(
        'SELECT COALESCE(MAX(rekkefolge), 0) AS storste FROM staffing_roles WHERE tenant_id = ?',
        [tenantId]
    );
    await pool.query(
        'INSERT INTO staffing_roles (tenant_id, navn, gruppe, er_matrolle, rekkefolge) VALUES (?, ?, ?, ?, ?)',
        [tenantId, navn, gyldigGruppe(gruppe), !!erMatrolle, storste + 1]
    );
}

async function oppdaterNavn(tenantId, id, navn, gruppe, erMatrolle) {
    // `gruppe`/`erMatrolle` === undefined betyr «ikke oppgitt» — da røres de
    // ikke. Det skiller et skjema som bare endrer navnet fra ett som også
    // flytter rollen ut av søndagsskolen eller av/på som matrolle.
    if (gruppe === undefined && erMatrolle === undefined) {
        await pool.query('UPDATE staffing_roles SET navn = ? WHERE tenant_id = ? AND id = ?', [navn, tenantId, id]);
        return;
    }
    const felter = ['navn = ?'];
    const verdier = [navn];
    if (gruppe !== undefined) { felter.push('gruppe = ?'); verdier.push(gyldigGruppe(gruppe)); }
    if (erMatrolle !== undefined) { felter.push('er_matrolle = ?'); verdier.push(!!erMatrolle); }
    verdier.push(tenantId, id);
    await pool.query(`UPDATE staffing_roles SET ${felter.join(', ')} WHERE tenant_id = ? AND id = ?`, verdier);
}

/** Rollene i én gruppe. `null` gir hovedmøtets roller. */
async function hentIGruppe(tenantId, gruppe) {
    const [rader] = await pool.query(
        gruppe === null
            ? 'SELECT * FROM staffing_roles WHERE tenant_id = ? AND gruppe IS NULL ORDER BY rekkefolge'
            : 'SELECT * FROM staffing_roles WHERE tenant_id = ? AND gruppe = ? ORDER BY rekkefolge',
        gruppe === null ? [tenantId] : [tenantId, gruppe]
    );
    return rader;
}

async function slett(tenantId, id) {
    await pool.query('DELETE FROM staffing_roles WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}

async function flytt(tenantId, id, retning) {
    const roller = await hentAlle(tenantId);
    const indeks = roller.findIndex((r) => r.id === Number(id));
    if (indeks === -1) return;
    const bytte = retning === 'opp' ? indeks - 1 : indeks + 1;
    if (bytte < 0 || bytte >= roller.length) return;

    const a = roller[indeks];
    const b = roller[bytte];
    await pool.query('UPDATE staffing_roles SET rekkefolge = ? WHERE id = ?', [b.rekkefolge, a.id]);
    await pool.query('UPDATE staffing_roles SET rekkefolge = ? WHERE id = ?', [a.rekkefolge, b.id]);
}

module.exports = {
    GRUPPER,
    hentIGruppe, hentAlle, finn, opprett, oppdaterNavn, slett, flytt, seedStandardroller };
