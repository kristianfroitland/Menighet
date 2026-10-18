/**
 * Antall besøkende per møte, i kategorier menigheten definerer selv.
 *
 * To ting er verdt å vite før du endrer noe her:
 *
 * 1. Kategorier ARKIVERES, de slettes ikke. Et tall registrert i 2026 skal
 *    fortsatt kunne leses i 2030, selv om menigheten sluttet å telle
 *    «Digitalt» i mellomtiden. Fremmednøkkelen er RESTRICT nettopp for å
 *    hindre at noen sletter historikken ved et uhell.
 * 2. Et manglende tall er IKKE det samme som null. Registrerte ingen noe den
 *    søndagen, skal raden mangle — ikke stå med 0. Ellers ville en glemt
 *    telling sett ut som «ingen kom», og trukket snittet ned.
 */
const { pool } = require('../db');

// ---------- Kategorier ----------

async function hentKategorier(tenantId, { inkluderArkiverte = false } = {}) {
    const [rader] = await pool.query(
        `SELECT id, navn, rekkefolge, arkivert FROM besok_kategorier
          WHERE tenant_id = ? ${inkluderArkiverte ? '' : 'AND arkivert = FALSE'}
          ORDER BY rekkefolge, id`,
        [tenantId]
    );
    return rader.map((r) => ({ ...r, arkivert: !!r.arkivert }));
}

async function opprettKategori(tenantId, navn) {
    const rent = String(navn || '').trim().slice(0, 80);
    if (!rent) return null;
    const [[{ storste }]] = await pool.query(
        'SELECT COALESCE(MAX(rekkefolge), -1) AS storste FROM besok_kategorier WHERE tenant_id = ?',
        [tenantId]
    );
    const [res] = await pool.query(
        'INSERT INTO besok_kategorier (tenant_id, navn, rekkefolge) VALUES (?, ?, ?)',
        [tenantId, rent, storste + 1]
    );
    return res.insertId;
}

async function endreKategori(tenantId, id, navn) {
    const rent = String(navn || '').trim().slice(0, 80);
    if (!rent) return false;
    const [res] = await pool.query(
        'UPDATE besok_kategorier SET navn = ? WHERE tenant_id = ? AND id = ?',
        [rent, tenantId, id]
    );
    return res.affectedRows > 0;
}

async function settArkivert(tenantId, id, arkivert) {
    await pool.query(
        'UPDATE besok_kategorier SET arkivert = ? WHERE tenant_id = ? AND id = ?',
        [arkivert ? 1 : 0, tenantId, id]
    );
}

/** Antall møter som har et tall på denne kategorien — 0 betyr trygg å slette. */
async function antallBrukt(tenantId, id) {
    const [[rad]] = await pool.query(
        `SELECT COUNT(*) AS antall FROM besokstall b
           JOIN besok_kategorier k ON k.id = b.kategori_id
          WHERE k.tenant_id = ? AND b.kategori_id = ?`,
        [tenantId, id]
    );
    return rad.antall;
}

/** Sletter KUN en ubrukt kategori. Er den i bruk, arkiveres den i stedet. */
async function slettKategori(tenantId, id) {
    if ((await antallBrukt(tenantId, id)) > 0) {
        await settArkivert(tenantId, id, true);
        return 'arkivert';
    }
    await pool.query('DELETE FROM besok_kategorier WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    return 'slettet';
}

async function flyttKategori(tenantId, id, retning) {
    const alle = await hentKategorier(tenantId, { inkluderArkiverte: true });
    const i = alle.findIndex((k) => k.id === Number(id));
    const j = retning === 'opp' ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= alle.length) return;
    await pool.query('UPDATE besok_kategorier SET rekkefolge = ? WHERE tenant_id = ? AND id = ?',
        [j, tenantId, alle[i].id]);
    await pool.query('UPDATE besok_kategorier SET rekkefolge = ? WHERE tenant_id = ? AND id = ?',
        [i, tenantId, alle[j].id]);
}

// ---------- Tall per møte ----------

/** { kategoriId: antall } for ett møte. */
async function hentForMote(tenantId, meetingId) {
    const [rader] = await pool.query(
        `SELECT b.kategori_id, b.antall FROM besokstall b
           JOIN meetings m ON m.id = b.meeting_id
          WHERE m.tenant_id = ? AND b.meeting_id = ?`,
        [tenantId, meetingId]
    );
    const kart = {};
    for (const r of rader) kart[r.kategori_id] = r.antall;
    return kart;
}

/**
 * Lagrer tallene for ett møte.
 *
 * `tall` er { kategoriId: verdi }. Et tomt felt betyr «ikke registrert» og
 * sletter raden — se filkommentaren for hvorfor det ikke lagres som 0.
 */
async function settForMote(tenantId, meetingId, tall, brukerId) {
    const gyldige = new Set((await hentKategorier(tenantId, { inkluderArkiverte: true })).map((k) => k.id));
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        for (const [kategoriId, raa] of Object.entries(tall || {})) {
            const id = Number(kategoriId);
            if (!gyldige.has(id)) continue; // en id utenfra skal ikke kunne treffe en annen menighets kategori
            const tekst = String(raa == null ? '' : raa).trim();
            if (tekst === '') {
                await tilkobling.query('DELETE FROM besokstall WHERE meeting_id = ? AND kategori_id = ?',
                    [meetingId, id]);
                continue;
            }
            const antall = Number(tekst);
            if (!Number.isInteger(antall) || antall < 0 || antall > 1000000) continue;
            await tilkobling.query(
                `INSERT INTO besokstall (meeting_id, kategori_id, antall, registrert_av)
                 VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE antall = VALUES(antall),
                                         registrert_av = VALUES(registrert_av),
                                         registrert = CURRENT_TIMESTAMP`,
                [meetingId, id, antall, brukerId || null]
            );
        }
        await tilkobling.commit();
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

/**
 * Alle møter med registrerte tall, nyeste først. Brukes til rapporten og
 * eksporten. Tar med arkiverte kategorier: historikken skal være hel.
 */
async function hentHistorikk(tenantId, { fra = null, til = null } = {}) {
    const vilkaar = ['m.tenant_id = ?'];
    const verdier = [tenantId];
    if (fra) { vilkaar.push('m.dato >= ?'); verdier.push(fra); }
    if (til) { vilkaar.push('m.dato <= ?'); verdier.push(til); }
    const [rader] = await pool.query(
        `SELECT m.id AS moteId, m.dato, m.tid, m.tittel,
                k.id AS kategoriId, k.navn AS kategori, b.antall
           FROM meetings m
           JOIN besokstall b ON b.meeting_id = m.id
           JOIN besok_kategorier k ON k.id = b.kategori_id
          WHERE ${vilkaar.join(' AND ')}
          ORDER BY m.dato DESC, m.tid DESC, k.rekkefolge, k.id`,
        verdier
    );
    // Grupperer til ett objekt per møte, med tallene som en liste.
    const moter = new Map();
    for (const r of rader) {
        if (!moter.has(r.moteId)) {
            moter.set(r.moteId, { moteId: r.moteId, dato: r.dato, tid: r.tid, tittel: r.tittel, tall: [], sum: 0 });
        }
        const m = moter.get(r.moteId);
        m.tall.push({ kategoriId: r.kategoriId, kategori: r.kategori, antall: r.antall });
        m.sum += r.antall;
    }
    return [...moter.values()];
}

module.exports = {
    hentKategorier, opprettKategori, endreKategori, settArkivert,
    antallBrukt, slettKategori, flyttKategori,
    hentForMote, settForMote, hentHistorikk,
};
