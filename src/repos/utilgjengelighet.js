const { pool } = require('../db');

async function hentForBruker(tenantId, userId) {
    const [rader] = await pool.query(
        'SELECT * FROM utilgjengelighet WHERE tenant_id = ? AND user_id = ? ORDER BY dato_fra',
        [tenantId, userId]
    );
    return rader;
}

async function leggTil(tenantId, userId, { datoFra, datoTil, notat }) {
    await pool.query(
        'INSERT INTO utilgjengelighet (tenant_id, user_id, dato_fra, dato_til, notat) VALUES (?, ?, ?, ?, ?)',
        [tenantId, userId, datoFra, datoTil, notat || null]
    );
}

async function slett(tenantId, userId, id) {
    // AND user_id = ? — sikrer at man kun kan slette sine EGNE oppføringer
    await pool.query('DELETE FROM utilgjengelighet WHERE tenant_id = ? AND user_id = ? AND id = ?', [tenantId, userId, id]);
}

/** Alle bruker-id-er i tenanten som har meldt seg utilgjengelige på en gitt dato. */
async function hentUtilgjengeligeUserIder(tenantId, dato) {
    const [rader] = await pool.query(
        'SELECT DISTINCT user_id FROM utilgjengelighet WHERE tenant_id = ? AND ? BETWEEN dato_fra AND dato_til',
        [tenantId, dato]
    );
    return rader.map((r) => r.user_id);
}

module.exports = { hentForBruker, leggTil, slett, hentUtilgjengeligeUserIder };
