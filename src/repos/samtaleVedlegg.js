const { pool } = require('../db');

/** Filer delt i en samtale (migrering 038). */

async function opprett(tenantId, { samtaleId, meldingId, opprinneligNavn, lagretFilnavn, mimetype, storrelseBytes }) {
    const [res] = await pool.query(
        `INSERT INTO samtale_vedlegg
           (tenant_id, samtale_id, melding_id, opprinnelig_navn, lagret_filnavn, mimetype, storrelse_bytes)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [tenantId, samtaleId, meldingId, opprinneligNavn.slice(0, 255), lagretFilnavn, mimetype, storrelseBytes]
    );
    return res.insertId;
}

async function finn(tenantId, id) {
    const [rader] = await pool.query(
        'SELECT * FROM samtale_vedlegg WHERE tenant_id = ? AND id = ?', [tenantId, id]
    );
    return rader[0] || null;
}

module.exports = { opprett, finn };
