const { pool } = require('../db');
const punktRoller = require('./punktRoller');

/** Gjenbrukbare kjøreplaner. Alt er tenant-scopet via kjoreplan_maler.tenant_id. */

async function hentAlle(tenantId) {
    const [rader] = await pool.query(
        `SELECT m.*, (SELECT COUNT(*) FROM kjoreplan_mal_items i WHERE i.mal_id = m.id) AS antallPunkter
         FROM kjoreplan_maler m WHERE m.tenant_id = ? ORDER BY m.navn`,
        [tenantId]
    );
    return rader;
}

async function finn(tenantId, id) {
    const [rader] = await pool.query('SELECT * FROM kjoreplan_maler WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    if (!rader[0]) return null;
    const [punkter] = await pool.query(
        'SELECT * FROM kjoreplan_mal_items WHERE mal_id = ? ORDER BY rekkefolge, id',
        [id]
    );
    const rollerPerPunkt = await punktRoller.hentForMalPunkter(punkter.map((p) => p.id));
    for (const p of punkter) p.rolleIder = rollerPerPunkt[p.id] || [];
    return { ...rader[0], punkter };
}

/**
 * Lagrer et helt sett punkter som en ny mal. Kjøres i én transaksjon —
 * en halvferdig mal (navn uten punkter) er verre enn ingen mal.
 */
async function opprettMedPunkter(tenantId, { navn, notat }, punkter) {
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        const [res] = await tilkobling.query(
            'INSERT INTO kjoreplan_maler (tenant_id, navn, notat) VALUES (?, ?, ?)',
            [tenantId, navn, notat || null]
        );
        const malId = res.insertId;
        let i = 1;
        for (const p of punkter) {
            // Merk `egen*`-feltene: en mal skal lagre punktets OVERSTYRING, ikke
            // den verdien som tilfeldigvis ble arvet fra biblioteket da malen
            // ble laget. Lagret vi den arvede verdien, ville malen fryse
            // sangens datidige standardtoneart inn som en permanent
            // overstyring, og en senere endring av sangen ville ikke slå
            // gjennom. For punkter uten sangkobling er `egen*` og den vanlige
            // verdien uansett den samme.
            const [radRes] = await tilkobling.query(
                `INSERT INTO kjoreplan_mal_items (mal_id, tittel, type, sang_id, toneart, tempo_bpm, taktart, notat, varighet_min, rekkefolge)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    malId, p.tittel, p.type || 'annet', p.sangId || null,
                    (p.egenToneart !== undefined ? p.egenToneart : p.toneart) || null,
                    (p.egenTempoBpm !== undefined ? p.egenTempoBpm : p.tempoBpm) || null,
                    (p.egenTaktart !== undefined ? p.egenTaktart : p.taktart) || null,
                    p.notat || null, p.varighetMin || null, i++,
                ]
            );
            // Rollemerkingen må bli med, ellers mister man den hver gang en
            // kjøreplan gjenbrukes via mal — og da er merkingen i praksis
            // verdiløs for menigheter som bruker samme oppsett hver søndag.
            await punktRoller.settForMalPunkt(tilkobling, radRes.insertId, p.rolleIder);
        }
        await tilkobling.commit();
        return malId;
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

async function giNyttNavn(tenantId, id, navn, notat) {
    await pool.query('UPDATE kjoreplan_maler SET navn = ?, notat = ? WHERE tenant_id = ? AND id = ?', [
        navn,
        notat || null,
        tenantId,
        id,
    ]);
}

async function slett(tenantId, id) {
    await pool.query('DELETE FROM kjoreplan_maler WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}

module.exports = { hentAlle, finn, opprettMedPunkter, giNyttNavn, slett };
