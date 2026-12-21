/**
 * Tellingene til oversikten (v1.110, src/oversikt.js). Bare tellinger og korte lister med tak: siden lastes av admin flere
 * ganger om dagen, og ingenting her skal hente hele møter med kjøreplan og bemanning (som `meetingsRepo.hentAlle`).
 * Hver funksjon tar `tenantId` først, som alle repoer. COUNT og SUM kommer som tekst fra mysql2: `Number(...)`.
 */
const { pool } = require('../db');

/** Invitasjoner som ikke er tatt i bruk (ikke master-adminens skjulte rad, ikke gjester), og hvor mange av dem som har gått ut. */
async function invitasjoner(tenantId) {
    const [[rad]] = await pool.query(
        `SELECT COUNT(*) AS invitert, COALESCE(SUM(invite_expires_at < NOW()), 0) AS utlopt
           FROM users WHERE tenant_id = ? AND status = 'invited' AND skjult = FALSE`,
        [tenantId]
    );
    return { invitert: Number(rad.invitert) || 0, utlopt: Number(rad.utlopt) || 0 };
}

/** Webhooker som er stoppet etter for mange feil på rad (ikke dem admin har stoppet selv). */
async function stoppedeWebhooks(tenantId) {
    const [[rad]] = await pool.query(
        "SELECT COUNT(*) AS n FROM webhooks WHERE tenant_id = ? AND aktiv = FALSE AND stoppet_grunn = 'feil'",
        [tenantId]
    );
    return Number(rad.n) || 0;
}

module.exports = { invitasjoner, stoppedeWebhooks };
