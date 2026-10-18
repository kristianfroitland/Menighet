const { pool } = require('../db');

/**
 * Den enkeltes egen lesetoneart per biblioteksang.
 *
 * Privat på samme måte som notatene og merknadene: alltid nøklet på
 * (bruker, sang), og aldri synlig for andre. At du leser sangen med capo
 * angår ikke resten av bandet.
 */

async function hentForBruker(tenantId, userId, sangIder) {
    const unike = [...new Set((sangIder || []).filter(Boolean))];
    if (unike.length === 0) return {};
    const [rader] = await pool.query(
        'SELECT sang_id, toneart FROM bruker_sang_toneart WHERE tenant_id = ? AND user_id = ? AND sang_id IN (?)',
        [tenantId, userId, unike]
    );
    const kart = {};
    for (const r of rader) kart[r.sang_id] = r.toneart;
    return kart;
}

async function sett(tenantId, userId, sangId, toneart) {
    const verdi = (toneart || '').trim().slice(0, 20);
    if (!verdi) return slett(tenantId, userId, sangId);
    await pool.query(
        `INSERT INTO bruker_sang_toneart (tenant_id, user_id, sang_id, toneart) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE toneart = VALUES(toneart)`,
        [tenantId, userId, sangId, verdi]
    );
}

async function slett(tenantId, userId, sangId) {
    await pool.query(
        'DELETE FROM bruker_sang_toneart WHERE tenant_id = ? AND user_id = ? AND sang_id = ?',
        [tenantId, userId, sangId]
    );
}

module.exports = { hentForBruker, sett, slett };
