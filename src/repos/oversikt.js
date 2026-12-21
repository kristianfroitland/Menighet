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

/** Møtene i perioden som kalenderen ikke har avlyst. `m` er aliaset i spørringen. */
const I_PERIODEN = 'm.tenant_id = ? AND m.dato BETWEEN ? AND ? AND m.kalender_avlyst = FALSE';
const MOTE_FELT = "m.id, m.dato, TIME_FORMAT(m.tid, '%H:%i') AS tid, m.tittel";

/**
 * Rollene som mangler folk på møtene fra og med `fra` til og med `til`: én rad per hull, i møtenes rekkefølge.
 * En rolle på et møte er organisasjonens eller møtets egen, minus dem som er fjernet fra møtet (mote_roller_av). Den mangler
 * folk når ingen står i den med et annet svar enn nei, eller bare noen som er deaktivert (de kommer ikke, og kan ikke svare);
 * `avbud` sier at noen har sagt nei. NB: matrisen regner begge som fylt (antallHull i routes/admin.js); her er de hull, fordi
 * det er det noen må gjøre noe med.
 */
async function hullIBemanning(tenantId, fra, til) {
    const [rader] = await pool.query(
        `SELECT ${MOTE_FELT}, r.navn,
                EXISTS (SELECT 1 FROM tildelinger t WHERE t.meeting_id = m.id AND t.role_id = r.id AND t.svar = 'avslatt') AS avbud
           FROM meetings m
           JOIN staffing_roles r ON r.tenant_id = m.tenant_id AND (r.meeting_id IS NULL OR r.meeting_id = m.id)
          WHERE ${I_PERIODEN}
            AND NOT EXISTS (SELECT 1 FROM mote_roller_av a WHERE a.meeting_id = m.id AND a.role_id = r.id)
            AND NOT EXISTS (SELECT 1 FROM tildelinger t JOIN users u ON u.id = t.user_id
                             WHERE t.meeting_id = m.id AND t.role_id = r.id AND t.svar <> 'avslatt' AND u.status <> 'disabled')
          ORDER BY m.dato, m.tid, m.id, r.meeting_id IS NOT NULL, r.rekkefolge, r.id
          LIMIT 500`,
        [tenantId, fra, til]
    );
    return rader.map((r) => ({ id: r.id, dato: r.dato, tid: r.tid, tittel: r.tittel, navn: r.navn, avbud: !!Number(r.avbud) }));
}

/** Vaktene i perioden som venter på svar (i roller som fortsatt gjelder møtet, hos personer som ikke er deaktivert). */
async function ventendeSvar(tenantId, fra, til) {
    const [[rad]] = await pool.query(
        `SELECT COUNT(*) AS n
           FROM tildelinger t
           JOIN meetings m ON m.id = t.meeting_id
           JOIN users u ON u.id = t.user_id
          WHERE ${I_PERIODEN} AND t.svar = 'venter' AND u.status <> 'disabled'
            AND NOT EXISTS (SELECT 1 FROM mote_roller_av a WHERE a.meeting_id = m.id AND a.role_id = t.role_id)`,
        [tenantId, fra, til]
    );
    return Number(rad.n) || 0;
}

/** Møtene i perioden der kjøreplanen er et utkast (meetings.plan_publisert, v1.82). */
async function planUtkast(tenantId, fra, til) {
    const [rader] = await pool.query(
        `SELECT ${MOTE_FELT} FROM meetings m WHERE ${I_PERIODEN} AND m.plan_publisert = FALSE ORDER BY m.dato, m.tid, m.id LIMIT 200`,
        [tenantId, fra, til]
    );
    return rader;
}

/** Møtene i perioden uten et eneste punkt i selve møtets kjøreplan (øvelsens punkter teller ikke). */
async function utenKjoreplan(tenantId, fra, til) {
    const [rader] = await pool.query(
        `SELECT ${MOTE_FELT} FROM meetings m
          WHERE ${I_PERIODEN}
            AND NOT EXISTS (SELECT 1 FROM kjoreplan_items k WHERE k.meeting_id = m.id AND k.er_ovelse = FALSE)
          ORDER BY m.dato, m.tid, m.id LIMIT 200`,
        [tenantId, fra, til]
    );
    return rader;
}

/**
 * Kalenderimporten: forslagene som venter (de samme `kalenderRepo.hentForslag` viser), og om siste henting feilet mens
 * importen er på. Feilteksten selv gis ikke ut: den er en feilmelding fra serveren.
 */
async function kalenderStatus(tenantId) {
    const [[forslag]] = await pool.query('SELECT COUNT(*) AS n FROM kalender_forslag WHERE tenant_id = ? AND avvist = FALSE', [tenantId]);
    const [[feed]] = await pool.query(
        'SELECT COUNT(*) AS n FROM tenant_kalender_feed WHERE tenant_id = ? AND aktivert = TRUE AND siste_feil IS NOT NULL', [tenantId]);
    return { forslag: Number(forslag.n) || 0, feil: Number(feed.n) > 0 };
}

/**
 * Møtene fra og med `fra` til og med `til` uten et eneste besøkstall, eller null når menigheten ikke teller besøk: ingen
 * kategori som ikke er arkivert, eller aldri registrert et tall. Et manglende tall er ikke null (CLAUDE.md, «besokstall»),
 * så et møte uten rader regnes aldri som 0 her heller.
 */
async function besokMangler(tenantId, fra, til) {
    const [[bruk]] = await pool.query(
        `SELECT EXISTS (SELECT 1 FROM besok_kategorier WHERE tenant_id = ? AND arkivert = FALSE) AS kategorier,
                EXISTS (SELECT 1 FROM besokstall b JOIN meetings m ON m.id = b.meeting_id WHERE m.tenant_id = ?) AS tall`,
        [tenantId, tenantId]
    );
    if (!Number(bruk.kategorier) || !Number(bruk.tall)) return null;
    const [rader] = await pool.query(
        `SELECT ${MOTE_FELT} FROM meetings m
          WHERE ${I_PERIODEN}
            AND NOT EXISTS (SELECT 1 FROM besokstall b WHERE b.meeting_id = m.id)
          ORDER BY m.dato DESC, m.tid DESC, m.id DESC LIMIT 200`,
        [tenantId, fra, til]
    );
    return rader;
}

module.exports = { invitasjoner, stoppedeWebhooks, hullIBemanning, ventendeSvar, planUtkast, utenKjoreplan, kalenderStatus, besokMangler };
