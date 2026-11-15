const { pool } = require('../db');
const { FLYTT_OVELSEN } = require('./meetings');
const matRepo = require('./mat');
const webhooks = require('../webhooks');

async function hentFeed(tenantId) {
    const [rader] = await pool.query('SELECT * FROM tenant_kalender_feed WHERE tenant_id = ?', [tenantId]);
    if (rader[0]) return rader[0];
    // Tenants opprettet før kalenderimporten fantes har ingen rad ennå.
    await pool.query('INSERT IGNORE INTO tenant_kalender_feed (tenant_id) VALUES (?)', [tenantId]);
    const [nye] = await pool.query('SELECT * FROM tenant_kalender_feed WHERE tenant_id = ?', [tenantId]);
    return nye[0] || null;
}

async function lagreFeed(tenantId, { url, aktivert }) {
    await hentFeed(tenantId); // sørger for at raden finnes
    await pool.query('UPDATE tenant_kalender_feed SET url = ?, aktivert = ? WHERE tenant_id = ?', [
        url || null,
        !!aktivert,
        tenantId,
    ]);
}

async function lagreSynkResultat(tenantId, feilmelding) {
    await pool.query('UPDATE tenant_kalender_feed SET sist_synkronisert = NOW(), siste_feil = ? WHERE tenant_id = ?', [
        feilmelding || null,
        tenantId,
    ]);
}

async function tenantsMedAktivFeed() {
    const [rader] = await pool.query(
        `SELECT f.tenant_id FROM tenant_kalender_feed f
         JOIN tenants t ON t.id = f.tenant_id
         WHERE f.aktivert = TRUE AND f.url IS NOT NULL AND t.status = 'active'`
    );
    return rader.map((r) => r.tenant_id);
}

/**
 * Tar imot én forekomst fra kalenderen og plasserer den riktig:
 *  - Finnes den allerede som godkjent møte → oppdater det som er endret I
 *    KALENDEREN siden sist, og fjern eventuell avlyst-markering (hendelsen er
 *    tilbake i kalenderen). Se `kalender_*`-kolonnene (migrering 064).
 *  - Finnes den som forslag → hold forslaget oppdatert.
 *  - Ellers → nytt forslag til godkjenning.
 * Avviste forslag røres ikke; admin har sagt nei, og da skal den ikke
 * dukke opp igjen ved hver synkronisering.
 */
async function registrerForekomst(tenantId, { nokkel, tittel, dato, tid }) {
    const [moter] = await pool.query(
        `SELECT id, dato, tid, tittel, kalender_avlyst, kalender_dato, kalender_tid, kalender_tittel
           FROM meetings WHERE tenant_id = ? AND ekstern_nokkel = ?`,
        [tenantId, nokkel]
    );
    if (moter[0]) {
        const m = moter[0];
        // Et felt endres bare når KALENDERENS verdi er endret siden sist. Sammenlignet synken med møtets
        // verdi, ble det noen hadde endret her skrevet over ved hver eneste synk. Ingen «sist sett» (møter
        // fra før migrering 064): bare husk verdiene, for en forskjell nå kan være en endring gjort for hånd.
        const sett = m.kalender_tid !== null;
        const nyDato = sett && String(m.kalender_dato) !== dato;
        const nyTid = sett && String(m.kalender_tid).slice(0, 5) !== tid.slice(0, 5);
        const nyTittel = sett && (m.kalender_tittel || '') !== (tittel || '');
        const endretMote = nyDato || nyTid || nyTittel || !!m.kalender_avlyst;

        await pool.query(
            `UPDATE meetings SET ${nyDato ? `${FLYTT_OVELSEN}, dato = ?,` : ''} ${nyTid ? 'tid = ?,' : ''} ${nyTittel ? 'tittel = ?,' : ''}
                    kalender_avlyst = FALSE, kalender_dato = ?, kalender_tid = ?, kalender_tittel = ? WHERE id = ?`,
            [...(nyDato ? [dato, dato] : []), ...(nyTid ? [tid] : []), ...(nyTittel ? [tittel || null] : []), dato, tid, tittel || null, m.id]
        );
        if (endretMote) await webhooks.moter(tenantId, 'mote.endret', [m.id], 'kalender');
        return endretMote ? 'oppdatert-mote' : 'uendret';
    }

    const [forslag] = await pool.query(
        'SELECT id, avvist FROM kalender_forslag WHERE tenant_id = ? AND ekstern_nokkel = ?',
        [tenantId, nokkel]
    );
    if (forslag[0]) {
        if (forslag[0].avvist) return 'avvist';
        await pool.query('UPDATE kalender_forslag SET tittel = ?, dato = ?, tid = ? WHERE id = ?', [
            tittel,
            dato,
            tid,
            forslag[0].id,
        ]);
        return 'uendret';
    }

    await pool.query(
        'INSERT INTO kalender_forslag (tenant_id, ekstern_nokkel, tittel, dato, tid) VALUES (?, ?, ?, ?, ?)',
        [tenantId, nokkel, tittel, dato, tid]
    );
    return 'nytt-forslag';
}

/**
 * Rydder opp i det som ikke lenger finnes i kalenderen. Kun FRAMTIDIGE møter
 * markeres som avlyst — historikken skal stå urørt (Google beholder ikke
 * nødvendigvis gamle hendelser like lenge som vi vil beholde møtereferatet).
 */
async function markerBortfalte(tenantId, aktiveNokler) {
    const iDag = new Date().toISOString().slice(0, 10);

    // Hvilke møter som RAMMES må leses FØR oppdateringen — etterpå er de ikke
    // lenger til å skille fra møter som allerede var markert avlyst, og da har
    // vi ingen liste å varsle de oppsatte ut fra.
    const vilkaar = aktiveNokler.length === 0 ? '' : ' AND ekstern_nokkel NOT IN (?)';
    const parametre = aktiveNokler.length === 0 ? [tenantId, iDag] : [tenantId, iDag, aktiveNokler];

    const [rammede] = await pool.query(
        `SELECT id, dato, tid, tittel FROM meetings
         WHERE tenant_id = ? AND ekstern_nokkel IS NOT NULL AND dato >= ?
           AND kalender_avlyst = FALSE` + vilkaar,
        parametre
    );

    if (aktiveNokler.length === 0) {
        await pool.query('DELETE FROM kalender_forslag WHERE tenant_id = ? AND avvist = FALSE', [tenantId]);
    } else {
        await pool.query(
            'DELETE FROM kalender_forslag WHERE tenant_id = ? AND avvist = FALSE AND ekstern_nokkel NOT IN (?)',
            [tenantId, aktiveNokler]
        );
    }

    await pool.query(
        `UPDATE meetings SET kalender_avlyst = TRUE
         WHERE tenant_id = ? AND ekstern_nokkel IS NOT NULL AND dato >= ?
           AND kalender_avlyst = FALSE` + vilkaar,
        parametre
    );
    // Til webhookene (v1.91): møtet finnes fortsatt, men er borte fra kalenderen.
    await webhooks.moter(tenantId, 'mote.endret', rammede.map((r) => ({ ...r, kalender_avlyst: 1 })), 'kalender');
    return rammede;
}

async function hentForslag(tenantId) {
    const [rader] = await pool.query(
        'SELECT * FROM kalender_forslag WHERE tenant_id = ? AND avvist = FALSE ORDER BY dato, tid',
        [tenantId]
    );
    return rader;
}

async function finnForslag(tenantId, id) {
    const [rader] = await pool.query('SELECT * FROM kalender_forslag WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    return rader[0] || null;
}

/** Gjør et forslag om til et ekte møte, i én transaksjon. */
async function godta(tenantId, forslag) {
    const tilkobling = await pool.getConnection();
    let nyMoteId;
    try {
        await tilkobling.beginTransaction();
        const [resultat] = await tilkobling.query(
            `INSERT INTO meetings (tenant_id, dato, tid, tittel, ekstern_nokkel, kalender_dato, kalender_tid, kalender_tittel)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [tenantId, forslag.dato, forslag.tid, forslag.tittel || null, forslag.ekstern_nokkel, forslag.dato, forslag.tid, forslag.tittel || null]
        );
        nyMoteId = resultat.insertId;
        await tilkobling.query('DELETE FROM kalender_forslag WHERE id = ?', [forslag.id]);
        await tilkobling.commit();
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
    // Utenfor transaksjonen, på delingspoolen — samme mønster som møter
    // opprettet manuelt i src/routes/admin.js. No-op uten en mal satt opp.
    await matRepo.kopierMalTilMote(tenantId, nyMoteId);
    await webhooks.moter(tenantId, 'mote.opprettet', [nyMoteId], 'kalender');
    return nyMoteId;
}

/** Avvist forslag beholdes (markert), slik at det ikke kommer tilbake ved neste synk. */
async function avvis(tenantId, id) {
    await pool.query('UPDATE kalender_forslag SET avvist = TRUE WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}

async function godtaAlle(tenantId) {
    const forslag = await hentForslag(tenantId);
    for (const f of forslag) {
        await godta(tenantId, f);
    }
    return forslag.length;
}

/**
 * Godtar et utvalg forslag.
 *
 * Id-ene kommer fra et skjema, så de slås opp mot tenanten i stedet for å
 * brukes rått — ellers kunne en id fra en annen kunde godtas herfra.
 */
async function godtaFlere(tenantId, ider) {
    const gyldige = [...new Set((ider || []).map(Number).filter(Number.isInteger))];
    if (gyldige.length === 0) return 0;
    const [forslag] = await pool.query(
        'SELECT * FROM kalender_forslag WHERE tenant_id = ? AND avvist = FALSE AND id IN (?)',
        [tenantId, gyldige]
    );
    for (const f of forslag) {
        await godta(tenantId, f);
    }
    return forslag.length;
}

/** Avviser et utvalg forslag. Samme siling som over. */
async function avvisFlere(tenantId, ider) {
    const gyldige = [...new Set((ider || []).map(Number).filter(Number.isInteger))];
    if (gyldige.length === 0) return 0;
    const [res] = await pool.query(
        'UPDATE kalender_forslag SET avvist = TRUE WHERE tenant_id = ? AND id IN (?)',
        [tenantId, gyldige]
    );
    return res.affectedRows;
}

/** Bruker-id-ene som er satt opp på et møte — mottakerne av avlysningsvarselet. */
async function hentBemannedeUserIder(meetingId) {
    const [rader] = await pool.query('SELECT DISTINCT user_id FROM tildelinger WHERE meeting_id = ?', [meetingId]);
    return rader.map((r) => r.user_id);
}

module.exports = {
    hentBemannedeUserIder,
    hentFeed,
    lagreFeed,
    lagreSynkResultat,
    tenantsMedAktivFeed,
    registrerForekomst,
    markerBortfalte,
    hentForslag,
    finnForslag,
    godta,
    avvis,
    godtaAlle,
    godtaFlere,
    avvisFlere,
};
