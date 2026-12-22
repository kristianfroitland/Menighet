const { pool } = require('../db');

/**
 * Feilloggen (migrering 052). Gjelder hele installasjonen, ikke én
 * organisasjon — derfor ingen tenantId først, som masterAdmins-repoet. Bare
 * master-admin ser den (routes/masterAdmin.js). Innsamlingen står i
 * src/feillogg.js.
 */

/**
 * Legger til `antall` forekomster av en feil. Samme fingeravtrykk → samme rad
 * (antall øker, siste forekomst oppdateres). Var feilen markert som løst og
 * skjer igjen, er den tilbake på lista. Tidene settes av databasen (NOW()),
 * så Node og databasen aldri blandes med hver sin tidssone: `forstSek` og
 * `sistSek` er hvor mange sekunder siden feilen skjedde første og siste gang
 * (1.109.1: feil som ventet mens databasen var borte, skrives senere). «Sist
 * sett» går aldri bakover, også når en annen prosess skriver en eldre forekomst.
 */
async function lagre(rad) {
    const forstSek = Math.max(0, Math.round(Number(rad.forstSek) || 0));
    const sistSek = Math.max(0, Math.round(Number(rad.sistSek) || 0));
    await pool.query(
        `INSERT INTO feillogg (fingeravtrykk, kilde, melding, stack, metode, sti, siste_tenant_id, antall, varsel_fra_antall, forste_gang, sist_sett)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NOW() - INTERVAL ? SECOND, NOW() - INTERVAL ? SECOND)
         ON DUPLICATE KEY UPDATE
            varsel_fra_antall = IF(lost_tid IS NOT NULL, antall, varsel_fra_antall),
            lost_tid = NULL,
            antall = antall + VALUES(antall),
            sist_sett = GREATEST(sist_sett, VALUES(sist_sett)),
            melding = VALUES(melding),
            stack = COALESCE(VALUES(stack), stack),
            metode = VALUES(metode),
            sti = VALUES(sti),
            siste_tenant_id = VALUES(siste_tenant_id)`,
        [rad.fingeravtrykk, rad.kilde, rad.melding, rad.stack, rad.metode, rad.sti,
            rad.tenantId || null, rad.antall, forstSek, sistSek]
    );
}

async function hentVarselventende(grense = 50) {
    const [rader] = await pool.query(
        `SELECT id, kilde, antall - varsel_fra_antall AS antall, varsel_fra_antall
           FROM feillogg WHERE lost_tid IS NULL AND varsel_fra_antall IS NOT NULL
          ORDER BY id LIMIT ?`, [grense]
    );
    return rader;
}

async function markerVarslet(rader) {
    if (!rader.length) return;
    // En feil kan ha blitt løst og åpnet på nytt mens e-posten ble sendt.
    await pool.query(
        'UPDATE feillogg SET varsel_fra_antall = NULL WHERE (id, varsel_fra_antall) IN (?)',
        [rader.map((rad) => [rad.id, rad.varsel_fra_antall])]
    );
}

const VELG = `SELECT f.*, t.navn AS tenant_navn, t.slug AS tenant_slug
                FROM feillogg f LEFT JOIN tenants t ON t.id = f.siste_tenant_id`;

async function hentAapne() {
    const [rader] = await pool.query(`${VELG} WHERE f.lost_tid IS NULL ORDER BY f.sist_sett DESC`);
    return rader;
}

/** Feil for én organisasjon, fra døgnet før `tidspunkt` og fram til nå. Til feilmeldingene i innboksen (v1.70). */
async function hentForOrganisasjon(tenantId, tidspunkt, grense = 10) {
    const [rader] = await pool.query(
        `SELECT f.antall, f.melding, f.stack, f.metode, f.sti, UNIX_TIMESTAMP(f.sist_sett) AS sist_unix FROM feillogg f
            WHERE f.siste_tenant_id = ? AND f.sist_sett >= ? - INTERVAL 1 DAY ORDER BY f.sist_sett DESC LIMIT ?`,
        [tenantId, tidspunkt, grense]
    );
    return rader;
}

async function hentLoste(grense = 50) {
    const [rader] = await pool.query(`${VELG} WHERE f.lost_tid IS NOT NULL ORDER BY f.lost_tid DESC LIMIT ?`, [grense]);
    return rader;
}

async function antallAapne() {
    const [[{ antall }]] = await pool.query('SELECT COUNT(*) AS antall FROM feillogg WHERE lost_tid IS NULL');
    return Number(antall);
}

async function markerLost(id) {
    const [res] = await pool.query('UPDATE feillogg SET lost_tid = NOW() WHERE id = ? AND lost_tid IS NULL', [id]);
    return res.affectedRows > 0;
}

async function markerAlleLost() {
    const [res] = await pool.query('UPDATE feillogg SET lost_tid = NOW() WHERE lost_tid IS NULL');
    return res.affectedRows;
}

async function slettLoste() {
    const [res] = await pool.query('DELETE FROM feillogg WHERE lost_tid IS NOT NULL');
    return res.affectedRows;
}

/** Glemmer feil som ikke er sett på `dager` dager, og holder tabellen under `maksRader`. */
async function rydd({ dager = 90, maksRader = 500 } = {}) {
    await pool.query('DELETE FROM feillogg WHERE sist_sett < NOW() - INTERVAL ? DAY', [dager]);
    const [[{ antall }]] = await pool.query('SELECT COUNT(*) AS antall FROM feillogg');
    const forMange = Number(antall) - maksRader;
    if (forMange > 0) {
        await pool.query('DELETE FROM feillogg ORDER BY sist_sett ASC LIMIT ?', [forMange]);
    }
}

module.exports = { lagre, hentVarselventende, markerVarslet, hentAapne, hentForOrganisasjon, hentLoste, antallAapne, markerLost, markerAlleLost, slettLoste, rydd };
