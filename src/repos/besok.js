/**
 * Besøksstatistikken for de offentlige sidene (v1.102, migrering 093). Se src/besok.js for hva som telles og hvorfor.
 * Tabellene hører ikke til noen organisasjon. Ingen IP-adresser lagres.
 */
const crypto = require('crypto');
const { pool } = require('../db');

/** Raden for en sidevisning eller hendelse lagres så lenge (to år), uten noe som peker på en person. */
const LAGRES_DAGER = 730;

/** Dagens nøkkel (laget første gang den trengs). Samme for alle prosessene, så en besøkende er én også bak nginx. */
async function saltFor(dag) {
    await pool.query('INSERT IGNORE INTO nettsted_besok_salt (dag, salt) VALUES (?, ?)', [dag, crypto.randomBytes(32).toString('hex')]);
    const [[rad]] = await pool.query('SELECT salt FROM nettsted_besok_salt WHERE dag = ?', [dag]);
    return rad.salt;
}

/** Gir true første gang koden er sett i dag. */
async function merkBesokende(dag, kode) {
    const [res] = await pool.query('INSERT IGNORE INTO nettsted_besok_dag (dag, kode) VALUES (?, ?)', [dag, kode]);
    return res.affectedRows === 1;
}

async function lagre({ dag, hendelse, sti, kilde, enhet, sprak, ny }) {
    const [res] = await pool.query(
        'INSERT INTO nettsted_besok (dag, hendelse, sti, kilde, enhet, sprak, ny) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [dag, hendelse, sti, kilde, enhet, sprak, !!ny]
    );
    return res.insertId;
}

/**
 * Tallene for dagene fra og med `fra` til og med `til` (norske datoer): per dag, per side, kildene, enhetene, språkene og
 * hendelsene. Tallene er tall (SUM gir tekst i mysql2).
 */
async function statistikk(fra, til) {
    const tall = (rader, ...felt) => rader.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, felt.includes(k) ? Number(v || 0) : v])));
    const [perDag] = await pool.query(
        `SELECT DATE_FORMAT(dag, '%Y-%m-%d') AS dag, SUM(hendelse = 'side') AS visninger, SUM(ny) AS unike
           FROM nettsted_besok WHERE dag BETWEEN ? AND ? GROUP BY dag ORDER BY dag`, [fra, til]);
    const gruppe = async (kolonne, grense = 20) => tall((await pool.query(
        `SELECT ${kolonne} AS navn, COUNT(*) AS visninger, SUM(ny) AS unike FROM nettsted_besok
          WHERE dag BETWEEN ? AND ? AND hendelse = 'side' AND ${kolonne} IS NOT NULL AND ${kolonne} <> ''
          GROUP BY ${kolonne} ORDER BY visninger DESC, navn LIMIT ?`, [fra, til, grense]))[0], 'visninger', 'unike');
    const [hendelser] = await pool.query(
        `SELECT hendelse AS navn, COUNT(*) AS antall FROM nettsted_besok WHERE dag BETWEEN ? AND ? AND hendelse <> 'side'
          GROUP BY hendelse ORDER BY hendelse`, [fra, til]);
    return {
        perDag: tall(perDag, 'visninger', 'unike'),
        sider: await gruppe('sti'),
        kilder: await gruppe('kilde', 15),
        enheter: await gruppe('enhet'),
        sprak: await gruppe('sprak'),
        hendelser: Object.fromEntries(hendelser.map((h) => [h.navn, Number(h.antall)])),
    };
}

/**
 * Kodene og nøklene fra før i dag, og radene eldre enn `LAGRES_DAGER`. Vilkårene står i spørringene; `bare` (dager for
 * kodene og nøklene, id-er for radene) avgrenser i testene, så en ødelagt spørring bare treffer testens egne rader. En tom
 * liste i `bare` hopper over den delen.
 */
async function rydd(iDag, { bare } = {}) {
    const ekstra = (felt, liste) => (liste ? ` AND ${felt} IN (?)` : '');
    const verdier = (grunn, liste) => (liste ? [grunn, liste] : [grunn]);
    let n = 0;
    if (!bare || (bare.dager && bare.dager.length)) {
        n += (await pool.query(`DELETE FROM nettsted_besok_dag WHERE dag < ?${ekstra('dag', bare && bare.dager)}`, verdier(iDag, bare && bare.dager)))[0].affectedRows;
        n += (await pool.query(`DELETE FROM nettsted_besok_salt WHERE dag < ?${ekstra('dag', bare && bare.dager)}`, verdier(iDag, bare && bare.dager)))[0].affectedRows;
    }
    if (!bare || (bare.ider && bare.ider.length)) {
        n += (await pool.query(`DELETE FROM nettsted_besok WHERE dag < DATE_SUB(?, INTERVAL ? DAY)${ekstra('id', bare && bare.ider)}`,
            bare && bare.ider ? [iDag, LAGRES_DAGER, bare.ider] : [iDag, LAGRES_DAGER]))[0].affectedRows;
    }
    return n;
}

module.exports = { LAGRES_DAGER, saltFor, merkBesokende, lagre, statistikk, rydd };
