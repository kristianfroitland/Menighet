const { pool } = require('../db');

/**
 * Arrangementer: navngitte versjoner av en sang.
 *
 * Et arrangement arver fra sangen der det ikke sier noe selv — akkurat samme
 * modell som møtepunktets overstyring av toneart. Er `chordpro_tekst` tom,
 * brukes sangens eget ark; er `toneart` tom, brukes sangens standard.
 */

async function hentForSang(tenantId, sangId) {
    const [rader] = await pool.query(
        'SELECT * FROM sang_arrangementer WHERE tenant_id = ? AND sang_id = ? ORDER BY er_standard DESC, navn',
        [tenantId, sangId]
    );
    return rader;
}

/** { sangId: [arrangement, ...] } for et helt sett sanger i ett kall. */
async function hentForSanger(tenantId, sangIder) {
    const unike = [...new Set((sangIder || []).filter(Boolean))];
    if (unike.length === 0) return {};
    const [rader] = await pool.query(
        'SELECT * FROM sang_arrangementer WHERE tenant_id = ? AND sang_id IN (?) ORDER BY er_standard DESC, navn',
        [tenantId, unike]
    );
    const kart = {};
    for (const r of rader) (kart[r.sang_id] = kart[r.sang_id] || []).push(r);
    return kart;
}

async function finn(tenantId, id) {
    const [rader] = await pool.query(
        'SELECT * FROM sang_arrangementer WHERE tenant_id = ? AND id = ?',
        [tenantId, id]
    );
    return rader[0] || null;
}

function lesFelter(data) {
    const tempo = parseInt(data.tempoBpm, 10);
    return [
        (data.navn || '').trim().slice(0, 120),
        (data.toneart || '').trim().slice(0, 20) || null,
        Number.isInteger(tempo) && tempo > 0 && tempo <= 400 ? tempo : null,
        (data.taktart || '').trim().slice(0, 10) || null,
        (data.chordproTekst || '').trim() || null,
        (data.sekvens || '').trim().slice(0, 500) || null,
    ];
}

async function opprett(tenantId, sangId, data) {
    const [res] = await pool.query(
        `INSERT INTO sang_arrangementer (tenant_id, sang_id, navn, toneart, tempo_bpm, taktart, chordpro_tekst, sekvens)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [tenantId, sangId, ...lesFelter(data)]
    );
    return res.insertId;
}

async function oppdater(tenantId, id, data) {
    const felter = lesFelter(data);
    await pool.query(
        `UPDATE sang_arrangementer
            SET navn = ?, toneart = ?, tempo_bpm = ?, taktart = ?, chordpro_tekst = ?, sekvens = ?
          WHERE tenant_id = ? AND id = ?`,
        [...felter, tenantId, id]
    );
}

/**
 * Setter ETT arrangement som standard for sangen.
 *
 * Kjøres i én transaksjon: uten det kunne en avbrutt operasjon etterlatt
 * sangen med to standarder, eller ingen.
 */
async function settStandard(tenantId, sangId, id) {
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        await tilkobling.query(
            'UPDATE sang_arrangementer SET er_standard = FALSE WHERE tenant_id = ? AND sang_id = ?',
            [tenantId, sangId]
        );
        await tilkobling.query(
            'UPDATE sang_arrangementer SET er_standard = TRUE WHERE tenant_id = ? AND sang_id = ? AND id = ?',
            [tenantId, sangId, id]
        );
        await tilkobling.commit();
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

async function slett(tenantId, id) {
    await pool.query('DELETE FROM sang_arrangementer WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}

module.exports = { hentForSang, hentForSanger, finn, opprett, oppdater, settStandard, slett };
