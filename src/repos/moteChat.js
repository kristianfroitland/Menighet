const { pool } = require('../db');

/** Meldingene i ett møte. Alt er tenant-scopet via mote_meldinger.tenant_id. */

const MAKS_LENGDE = 2000;

async function hentMeldinger(tenantId, meetingId, etterId = 0) {
    const [rader] = await pool.query(
        `SELECT m.id, m.tekst, m.opprettet, m.user_id, u.navn AS avsender
         FROM mote_meldinger m
         LEFT JOIN users u ON u.id = m.user_id
         WHERE m.tenant_id = ? AND m.meeting_id = ? AND m.id > ?
         ORDER BY m.id`,
        [tenantId, meetingId, Number(etterId) || 0]
    );
    return rader;
}

async function send(tenantId, meetingId, userId, tekst) {
    const rensket = String(tekst || '').trim().slice(0, MAKS_LENGDE);
    if (!rensket) return null;
    const [res] = await pool.query(
        'INSERT INTO mote_meldinger (tenant_id, meeting_id, user_id, tekst) VALUES (?, ?, ?, ?)',
        [tenantId, meetingId, userId, rensket]
    );
    return { id: res.insertId, tekst: rensket };
}

/** Hvem andre enn avsenderen som deltar i samtalen — mottakerne av varselet. */
async function hentDeltakere(meetingId, utenomUserId) {
    const [rader] = await pool.query(
        `SELECT DISTINCT user_id FROM (
            SELECT user_id FROM tildelinger WHERE meeting_id = ?
            UNION
            SELECT user_id FROM mote_meldinger WHERE meeting_id = ? AND user_id IS NOT NULL
         ) AS d WHERE user_id IS NOT NULL AND user_id <> ?`,
        [meetingId, meetingId, utenomUserId || 0]
    );
    return rader.map((r) => r.user_id);
}

async function markerLest(userId, meetingId, sisteId) {
    await pool.query(
        `INSERT INTO mote_chat_lest (user_id, meeting_id, siste_lest_id) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE siste_lest_id = GREATEST(siste_lest_id, VALUES(siste_lest_id))`,
        [userId, meetingId, Number(sisteId) || 0]
    );
}

/** { meetingId: antallUleste } for alle møter denne brukeren deltar i. */
async function ulestePerMote(tenantId, userId) {
    if (!userId) return {};
    const [rader] = await pool.query(
        `SELECT m.meeting_id, COUNT(*) AS antall
         FROM mote_meldinger m
         LEFT JOIN mote_chat_lest l ON l.meeting_id = m.meeting_id AND l.user_id = ?
         WHERE m.tenant_id = ? AND m.user_id <> ? AND m.id > COALESCE(l.siste_lest_id, 0)
         GROUP BY m.meeting_id`,
        [userId, tenantId, userId]
    );
    const kart = {};
    for (const r of rader) kart[r.meeting_id] = r.antall;
    return kart;
}

module.exports = { hentMeldinger, send, hentDeltakere, markerLest, ulestePerMote, MAKS_LENGDE };
