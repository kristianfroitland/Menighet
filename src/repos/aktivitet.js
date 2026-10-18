const { pool } = require('../db');

/**
 * Aktivitetsloggen (v1.54). Se src/aktivitet.js (skriving) og
 * src/aktivitetstekst.js (teksten). Alt er tenant-scopet.
 */

async function lagre(tenantId, { userId, brukerNavn, handling, verdier }) {
    await pool.query(
        'INSERT INTO aktivitetslogg (tenant_id, user_id, bruker_navn, handling, verdier) VALUES (?, ?, ?, ?, ?)',
        [tenantId, userId || null, String(brukerNavn || '').slice(0, 255), handling, verdier ? JSON.stringify(verdier) : null]
    );
}

/**
 * De nyeste radene, eventuelt bare noen handlinger (et filter). Returnerer også
 * antallet som finnes, så siden kan si «50 av 312».
 */
async function hent(tenantId, { grense = 50, handlinger = null } = {}) {
    const filter = handlinger ? ' AND handling IN (?)' : '';
    const parametre = handlinger ? [tenantId, handlinger] : [tenantId];
    const [[rader], [[{ antall }]]] = await Promise.all([
        pool.query(
            `SELECT id, user_id, bruker_navn, handling, verdier, opprettet FROM aktivitetslogg
             WHERE tenant_id = ?${filter} ORDER BY opprettet DESC, id DESC LIMIT ?`,
            [...parametre, grense]
        ),
        pool.query(`SELECT COUNT(*) AS antall FROM aktivitetslogg WHERE tenant_id = ?${filter}`, parametre),
    ]);
    return { rader, antall: Number(antall) || 0 };
}

/** Sletter rader eldre enn `dager` (timesjobben i server.js). Loggen har navn — den skal ikke vokse for alltid. */
async function rydd({ dager = 365 } = {}) {
    const [r] = await pool.query('DELETE FROM aktivitetslogg WHERE opprettet < NOW() - INTERVAL ? DAY', [dager]);
    return r.affectedRows;
}

module.exports = { lagre, hent, rydd };
