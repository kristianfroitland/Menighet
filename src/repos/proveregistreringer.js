/**
 * Prøveperioder fra «Bestill en demo» (v1.73, migrering 072). Se src/proveperiode.js.
 *
 * En registrering er det skjemaet sendte, med en hemmelig lenke (`token`) som går på e-post. Den kan brukes én gang,
 * innen LENKE_DAGER; vilkåret står i spørringene, så en gammel eller brukt lenke kan aldri lage en organisasjon.
 */
const crypto = require('crypto');
const { pool } = require('../db');

const LENKE_DAGER = 7;

async function opprett({ navn, kirke, epost, sprak, henvendelseId }) {
    const token = crypto.randomBytes(32).toString('hex');
    await pool.query(
        'INSERT INTO proveregistreringer (token, navn, kirke, epost, sprak, henvendelse_id) VALUES (?, ?, ?, ?, ?, ?)',
        [token, navn, kirke, epost, sprak === 'nb' ? 'nb' : 'en', henvendelseId || null]
    );
    return token;
}

/** Hvor mange registreringer en adresse har fått de siste `timer` timene: grensen mot å bruke skjemaet mot andre. */
async function antallSiste(epost, timer) {
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM proveregistreringer WHERE epost = ? AND opprettet > NOW() - INTERVAL ? HOUR', [epost, timer]);
    return Number(n);
}

/** En lenke som fortsatt kan brukes, eller null. */
async function finnGyldig(token) {
    if (!/^[a-f0-9]{64}$/.test(String(token || ''))) return null;
    const [rader] = await pool.query(
        'SELECT * FROM proveregistreringer WHERE token = ? AND brukt IS NULL AND opprettet > NOW() - INTERVAL ? DAY',
        [token, LENKE_DAGER]
    );
    return rader[0] || null;
}

/** En lenke som allerede er brukt, med organisasjonen den laget (til «allerede startet»). */
/** Språket på registreringen bak en lenke, uansett om den er gyldig, brukt eller gått ut (v1.85): siden skal ha det. */
async function sprakFor(token) {
    if (!/^[a-f0-9]{64}$/.test(String(token || ''))) return null;
    const [[rad]] = await pool.query('SELECT sprak FROM proveregistreringer WHERE token = ?', [token]);
    return rad ? rad.sprak : null;
}

async function finnBrukt(token) {
    if (!/^[a-f0-9]{64}$/.test(String(token || ''))) return null;
    const [rader] = await pool.query(
        `SELECT r.*, t.slug FROM proveregistreringer r JOIN tenants t ON t.id = r.tenant_id
          WHERE r.token = ? AND r.brukt IS NOT NULL`, [token]
    );
    return rader[0] || null;
}

/** Tar lenken i bruk: nøyaktig én vinner, også når den sendes to ganger samtidig. */
async function taIBruk(token) {
    const [r] = await pool.query(
        'UPDATE proveregistreringer SET brukt = NOW() WHERE token = ? AND brukt IS NULL AND opprettet > NOW() - INTERVAL ? DAY',
        [token, LENKE_DAGER]
    );
    return r.affectedRows === 1;
}

/** Noe feilet etter taIBruk: lenken kan brukes igjen. */
async function slippIgjen(token) {
    await pool.query('UPDATE proveregistreringer SET brukt = NULL WHERE token = ? AND tenant_id IS NULL', [token]);
}

async function settTenant(token, tenantId) {
    await pool.query('UPDATE proveregistreringer SET tenant_id = ? WHERE token = ?', [tenantId, token]);
}

/** Prøveperioden som startet fra en henvendelse i innboksen (den nyeste), med organisasjonen. */
async function forHenvendelse(henvendelseId) {
    const [rader] = await pool.query(
        `SELECT r.opprettet, r.brukt, t.id AS tenant_id, t.slug, t.prove_utloper
           FROM proveregistreringer r LEFT JOIN tenants t ON t.id = r.tenant_id
          WHERE r.henvendelse_id = ? ORDER BY r.id DESC LIMIT 1`, [henvendelseId]
    );
    return rader[0] || null;
}

/** Henvendelsen en prøveorganisasjon startet fra, så påminnelsen kan vises i innboksen. */
async function henvendelseFor(tenantId) {
    const [rader] = await pool.query('SELECT henvendelse_id FROM proveregistreringer WHERE tenant_id = ? AND henvendelse_id IS NOT NULL ORDER BY id DESC LIMIT 1', [tenantId]);
    return rader.length ? rader[0].henvendelse_id : null;
}

/** Aktive administratorer i organisasjonen (ikke master-adminens skjulte rader): de som får påminnelsene. */
async function adminerFor(tenantId) {
    const [rader] = await pool.query(
        "SELECT navn, epost, sprak FROM users WHERE tenant_id = ? AND rolle = 'admin' AND status = 'active' AND skjult = FALSE",
        [tenantId]
    );
    return rader;
}

/** Ubrukte lenker etter en måned, og alt etter at en prøveperiode i alle fall er slettet. */
async function rydd() {
    const [r] = await pool.query(
        `DELETE FROM proveregistreringer
          WHERE (tenant_id IS NULL AND opprettet < NOW() - INTERVAL 30 DAY) OR opprettet < NOW() - INTERVAL 120 DAY`
    );
    return r.affectedRows;
}

module.exports = { opprett, antallSiste, finnGyldig, finnBrukt, sprakFor, taIBruk, slippIgjen, settTenant, forHenvendelse, henvendelseFor, adminerFor, rydd, LENKE_DAGER };
