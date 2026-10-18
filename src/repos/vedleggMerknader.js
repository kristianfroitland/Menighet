const { pool } = require('../db');

/**
 * Private merknader (frihåndsstreker + tekstpunkter) på et vedlegg.
 * ALLTID scopet til (vedlegg, bruker) — det finnes ingen delt/offentlig
 * merknad. Se migreringen for begrunnelsen.
 */

async function hent(tenantId, vedleggId, userId) {
    const [rader] = await pool.query(
        'SELECT data FROM vedlegg_merknader WHERE tenant_id = ? AND vedlegg_id = ? AND user_id = ?',
        [tenantId, vedleggId, userId]
    );
    return rader[0] ? rader[0].data : null;
}

/** { vedleggId: data } for et helt sett vedlegg i ett kall — brukt når Stand-siden lastes. */
async function hentForVedlegg(tenantId, vedleggIds, userId) {
    if (!vedleggIds || vedleggIds.length === 0) return {};
    const [rader] = await pool.query(
        'SELECT vedlegg_id, data FROM vedlegg_merknader WHERE tenant_id = ? AND vedlegg_id IN (?) AND user_id = ?',
        [tenantId, vedleggIds, userId]
    );
    const kart = {};
    for (const r of rader) kart[r.vedlegg_id] = r.data;
    return kart;
}

async function lagre(tenantId, vedleggId, userId, dataJson) {
    await pool.query(
        `INSERT INTO vedlegg_merknader (tenant_id, vedlegg_id, user_id, data) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE data = VALUES(data)`,
        [tenantId, vedleggId, userId, dataJson]
    );
}

module.exports = { hent, hentForVedlegg, lagre };
