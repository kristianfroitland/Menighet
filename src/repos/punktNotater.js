const { pool } = require('../db');

/** { kjoreplanItemId: notat } for ALLE punkter i ett møte — for visning i møtevisning/live. */
async function hentForBrukerOgMote(tenantId, userId, meetingId) {
    const [rader] = await pool.query(
        `SELECT pn.kjoreplan_item_id, pn.notat FROM punkt_notater pn
         JOIN kjoreplan_items ki ON ki.id = pn.kjoreplan_item_id
         WHERE pn.tenant_id = ? AND pn.user_id = ? AND ki.meeting_id = ?`,
        [tenantId, userId, meetingId]
    );
    const kart = {};
    for (const r of rader) kart[r.kjoreplan_item_id] = r.notat;
    return kart;
}

/** Ett enkelt punkts notat for én bruker — brukt av live-kringkastingen (per tilkoblet klient). */
async function hentEtt(userId, kjoreplanItemId) {
    if (!userId || !kjoreplanItemId) return '';
    const [rader] = await pool.query(
        'SELECT notat FROM punkt_notater WHERE user_id = ? AND kjoreplan_item_id = ?',
        [userId, kjoreplanItemId]
    );
    return rader[0] ? rader[0].notat : '';
}

async function settNotat(tenantId, userId, kjoreplanItemId, notat) {
    const tekst = (notat || '').trim();
    if (!tekst) {
        await pool.query('DELETE FROM punkt_notater WHERE tenant_id = ? AND user_id = ? AND kjoreplan_item_id = ?', [
            tenantId,
            userId,
            kjoreplanItemId,
        ]);
        return;
    }
    await pool.query(
        `INSERT INTO punkt_notater (tenant_id, user_id, kjoreplan_item_id, notat) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE notat = VALUES(notat)`,
        [tenantId, userId, kjoreplanItemId, tekst]
    );
}

module.exports = { hentForBrukerOgMote, hentEtt, settNotat };
