const { pool } = require('../db');

/** Det løpende, per-møte private notatet for én bruker (uavhengig av aktivt punkt). */
async function hent(userId, meetingId) {
    if (!userId || !meetingId) return '';
    const [rader] = await pool.query('SELECT notat FROM mote_notater WHERE user_id = ? AND meeting_id = ?', [userId, meetingId]);
    return rader[0] ? rader[0].notat : '';
}

async function settNotat(tenantId, userId, meetingId, notat) {
    const tekst = (notat || '').trim();
    if (!tekst) {
        await pool.query('DELETE FROM mote_notater WHERE tenant_id = ? AND user_id = ? AND meeting_id = ?', [tenantId, userId, meetingId]);
        return;
    }
    await pool.query(
        `INSERT INTO mote_notater (tenant_id, user_id, meeting_id, notat) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE notat = VALUES(notat)`,
        [tenantId, userId, meetingId, tekst]
    );
}

module.exports = { hent, settNotat };
