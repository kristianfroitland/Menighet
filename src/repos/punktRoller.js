const { pool } = require('../db');

/**
 * Hvilke bemanningsroller hvert kjøreplanpunkt angår.
 *
 * Et punkt uten rader her angår ALLE — se migrering 030 for hvorfor det er
 * det riktige standardvalget.
 *
 * Tabellen har ingen egen tenant_id: begge fremmednøklene peker på
 * tenant-scopede tabeller, og alle kallsteder har allerede slått opp møtet
 * (og dermed tenant-tilhørigheten) før de kommer hit.
 */

/** { punktId: [roleId, ...] } for et helt sett punkter i ett kall. */
async function hentForPunkter(kjoreplanItemIds) {
    const unike = [...new Set((kjoreplanItemIds || []).filter(Boolean))];
    if (unike.length === 0) return {};
    const [rader] = await pool.query(
        'SELECT kjoreplan_item_id, role_id FROM kjoreplan_item_roller WHERE kjoreplan_item_id IN (?)',
        [unike]
    );
    const kart = {};
    for (const r of rader) {
        (kart[r.kjoreplan_item_id] = kart[r.kjoreplan_item_id] || []).push(r.role_id);
    }
    return kart;
}

/**
 * Erstatter rollemerkingen for ett punkt.
 *
 * `gyldigeRolleIder` kommer fra kallstedet, som har hentet rollene
 * tenant-scopet. Uten den silen kunne en manipulert skjemaverdi merket
 * punktet med en rolle fra en annen organisasjon — fremmednøkkelen alene
 * ville godtatt det, siden den bare krever at rollen finnes.
 */
async function sett(kjoreplanItemId, roleIds, gyldigeRolleIder) {
    const gyldige = new Set(gyldigeRolleIder);
    const rene = [...new Set((roleIds || []).map(Number).filter((id) => gyldige.has(id)))];

    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        await tilkobling.query('DELETE FROM kjoreplan_item_roller WHERE kjoreplan_item_id = ?', [kjoreplanItemId]);
        for (const roleId of rene) {
            await tilkobling.query(
                'INSERT IGNORE INTO kjoreplan_item_roller (kjoreplan_item_id, role_id) VALUES (?, ?)',
                [kjoreplanItemId, roleId]
            );
        }
        await tilkobling.commit();
        return rene;
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

// ---------- Maler ----------

async function hentForMalPunkter(malItemIds) {
    const unike = [...new Set((malItemIds || []).filter(Boolean))];
    if (unike.length === 0) return {};
    const [rader] = await pool.query(
        'SELECT mal_item_id, role_id FROM kjoreplan_mal_item_roller WHERE mal_item_id IN (?)',
        [unike]
    );
    const kart = {};
    for (const r of rader) {
        (kart[r.mal_item_id] = kart[r.mal_item_id] || []).push(r.role_id);
    }
    return kart;
}

/** Brukes når en kjøreplan lagres som mal — kjøres på samme tilkobling som resten. */
async function settForMalPunkt(tilkobling, malItemId, roleIds) {
    for (const roleId of [...new Set((roleIds || []).map(Number).filter(Boolean))]) {
        await tilkobling.query(
            'INSERT IGNORE INTO kjoreplan_mal_item_roller (mal_item_id, role_id) VALUES (?, ?)',
            [malItemId, roleId]
        );
    }
}

module.exports = { hentForPunkter, sett, hentForMalPunkter, settForMalPunkt };
