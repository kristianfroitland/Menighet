/**
 * Innboksen hos MSP-admin (v1.70): henvendelser fra kontaktskjemaet og feilmeldinger fra kundene.
 *
 * Tre veier inn, med hver sin grense, og vilkåret står i spørringen:
 *   - master-admin ser alt (`finn`, `liste`) og bruker dette bare bak kreverMasterAdmin
 *   - en person ser bare sine egne feilmeldinger (`finnForBruker`, `listeForBruker`), heller ikke
 *     organisasjonens admin ser andres
 *   - en kunde uten konto kommer inn med den hemmelige lenken fra e-posten (`finnVedToken`)
 */
const crypto = require('crypto');
const { pool } = require('../db');

const MED_ORGANISASJON = `SELECT h.*, t.navn AS tenant_navn, t.slug AS tenant_slug,
        UNIX_TIMESTAMP(h.opprettet) AS opprettet_unix, UNIX_TIMESTAMP(h.sist_melding) AS sist_unix,
        (SELECT m.tekst FROM henvendelse_meldinger m WHERE m.henvendelse_id = h.id ORDER BY m.id DESC LIMIT 1) AS siste_tekst
    FROM henvendelser h LEFT JOIN tenants t ON t.id = h.tenant_id`;

async function opprett(felter, tekst) {
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        const [resultat] = await tilkobling.query('INSERT INTO henvendelser SET ?', [felter]);
        if (tekst) {
            await tilkobling.query('INSERT INTO henvendelse_meldinger (henvendelse_id, fra, tekst) VALUES (?, ?, ?)', [resultat.insertId, 'kunde', tekst]);
        }
        await tilkobling.commit();
        return resultat.insertId;
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

function opprettKontakt({ navn, kirke, epost, telefon, storrelse, melding }, sprak) {
    return opprett({
        type: 'kontakt', navn, kirke, epost, telefon: telefon || null, storrelse, sprak,
        token: crypto.randomBytes(32).toString('hex'),
    }, melding);
}

function opprettFeil(tenantId, bruker, { tekst, side, nettleser, versjon, sprak }) {
    return opprett({
        type: 'feil', tenant_id: tenantId, user_id: bruker.id, navn: bruker.navn || '', epost: bruker.epost || '',
        rolle: bruker.rolle, side, nettleser, versjon, sprak,
    }, tekst);
}

/** En melding fra kunden: saken åpnes igjen og står som ulest. */
async function fraKunde(id, tekst) {
    await pool.query('INSERT INTO henvendelse_meldinger (henvendelse_id, fra, tekst) VALUES (?, ?, ?)', [id, 'kunde', tekst]);
    await pool.query("UPDATE henvendelser SET ulest = TRUE, status = 'apen', sist_melding = NOW() WHERE id = ?", [id]);
}

async function fraMsp(id, tekst) {
    const [resultat] = await pool.query('INSERT INTO henvendelse_meldinger (henvendelse_id, fra, tekst) VALUES (?, ?, ?)', [id, 'msp', tekst]);
    await pool.query('UPDATE henvendelser SET sist_melding = NOW() WHERE id = ?', [id]);
    return resultat.insertId;
}

async function settEpostStatus(id, meldingId, status) {
    await pool.query('UPDATE henvendelse_meldinger SET epost_status = ? WHERE henvendelse_id = ? AND id = ?', [status, id, meldingId]);
}

async function finnSvarSomFeilet(id, meldingId) {
    const [rader] = await pool.query(
        "SELECT * FROM henvendelse_meldinger WHERE henvendelse_id = ? AND id = ? AND fra = 'msp' AND epost_status = 'feilet'",
        [id, meldingId]
    );
    return rader[0] || null;
}

async function meldinger(id, etter = 0) {
    const [rader] = await pool.query(
        'SELECT id, fra, tekst, epost_status, UNIX_TIMESTAMP(opprettet) AS unix FROM henvendelse_meldinger WHERE henvendelse_id = ? AND id > ? ORDER BY id',
        [id, Number(etter) || 0]
    );
    return rader;
}

// ---------- Master-admin ----------

async function liste(status) {
    const [rader] = await pool.query(`${MED_ORGANISASJON} WHERE h.status = ? ORDER BY h.ulest DESC, h.sist_melding DESC, h.id DESC LIMIT 200`, [status]);
    return rader;
}

async function finn(id) {
    const [rader] = await pool.query(`${MED_ORGANISASJON} WHERE h.id = ?`, [Number(id) || 0]);
    return rader[0] || null;
}

async function antallUleste() {
    const [[{ antall }]] = await pool.query('SELECT COUNT(*) AS antall FROM henvendelser WHERE ulest = TRUE');
    return Number(antall);
}

async function merkLest(id) {
    await pool.query('UPDATE henvendelser SET ulest = FALSE WHERE id = ? AND ulest = TRUE', [id]);
}

/** Tilbake i innboksen som ulest og åpen, f.eks. når en prøveperiode snart går ut (v1.73). */
async function merkUlest(id) {
    await pool.query("UPDATE henvendelser SET ulest = TRUE, status = 'apen', sist_melding = NOW() WHERE id = ?", [id]);
}

async function settStatus(id, status) {
    await pool.query('UPDATE henvendelser SET status = ? WHERE id = ?', [status, id]);
}

async function slett(id) {
    await pool.query('DELETE FROM henvendelser WHERE id = ?', [id]);
}

/** Så lenge lagres en henvendelse fra kontaktskjemaet etter siste melding. Tallet står i personvernerklæringen. */
const LAGRES_DAGER = 730;

/**
 * Sletter henvendelser fra kontaktskjemaet der siste melding er eldre enn to år (v1.90). Før ble de liggende til
 * MSP-admin slettet dem for hånd. Vilkårene står i spørringen: bare typen «kontakt» (en feilmelding følger
 * organisasjonen den kom fra), og bare etter alderen. Meldingene i samtalen følger med (CASCADE).
 *
 * `bare` avgrenser til bestemte id-er og brukes av testene: en test skal bare kunne treffe sine egne rader, også
 * når spørringen er ødelagt (lærdommen 13. okt 2026).
 */
async function ryddGamle({ bare } = {}) {
    if (bare && !bare.length) return 0;
    const [resultat] = await pool.query(
        `DELETE FROM henvendelser
          WHERE type = 'kontakt' AND sist_melding < NOW() - INTERVAL ? DAY${bare ? ' AND id IN (?)' : ''}`,
        bare ? [LAGRES_DAGER, bare] : [LAGRES_DAGER]
    );
    return resultat.affectedRows;
}

// ---------- Personen selv ----------

async function listeForBruker(tenantId, userId) {
    const [rader] = await pool.query(
        `${MED_ORGANISASJON} WHERE h.type = 'feil' AND h.tenant_id = ? AND h.user_id = ? ORDER BY h.sist_melding DESC, h.id DESC LIMIT 50`,
        [tenantId, userId]
    );
    return rader;
}

async function finnForBruker(tenantId, userId, id) {
    const [rader] = await pool.query(
        `${MED_ORGANISASJON} WHERE h.type = 'feil' AND h.tenant_id = ? AND h.user_id = ? AND h.id = ?`,
        [tenantId, userId, Number(id) || 0]
    );
    return rader[0] || null;
}

// ---------- Kunden uten konto ----------

async function finnVedToken(token) {
    if (!/^[0-9a-f]{64}$/.test(String(token))) return null;
    const [rader] = await pool.query(`${MED_ORGANISASJON} WHERE h.type = 'kontakt' AND h.token = ?`, [token]);
    return rader[0] || null;
}

module.exports = {
    opprettKontakt, opprettFeil, fraKunde, fraMsp, settEpostStatus, finnSvarSomFeilet, meldinger,
    liste, finn, antallUleste, merkLest, merkUlest, settStatus, slett, ryddGamle, LAGRES_DAGER, listeForBruker, finnForBruker, finnVedToken,
};
