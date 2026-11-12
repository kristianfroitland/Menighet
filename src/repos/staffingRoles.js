const { pool } = require('../db');

// Samme liste som migrations/003_standardroller_eksisterende_tenants.sql —
// brukes ved opprettelse av NYE tenants, migreringen dekker eksisterende.
const STANDARDROLLER = ['Lyd', 'Data', 'Lovsang', 'Taler', 'Møteleder'];
// En prøveperiode registrert på engelsk (v1.85) fikk de norske navnene.
const STANDARDROLLER_EN = ['Sound', 'Slides', 'Worship', 'Speaker', 'Service leader'];

async function seedStandardroller(tenantId, sprak = 'nb') {
    let rekkefolge = 1;
    for (const navn of sprak === 'en' ? STANDARDROLLER_EN : STANDARDROLLER) {
        await pool.query('INSERT INTO staffing_roles (tenant_id, navn, rekkefolge) VALUES (?, ?, ?)', [tenantId, navn, rekkefolge]);
        rekkefolge++;
    }
}

/**
 * Organisasjonens roller: innstillingene, matrisen, vanlige roller, maler. IKKE typer lagt til på ett møte (v1.69).
 * Det som viser eller lagrer bemanningen på et bestemt møte, MÅ bruke `hentForMote`: skjemaet bygger hele
 * bemanningen fra lista, så en type som mangler der, ville mistet folkene sine ved neste lagring.
 */
async function hentAlle(tenantId) {
    const [rader] = await pool.query('SELECT * FROM staffing_roles WHERE tenant_id = ? AND meeting_id IS NULL ORDER BY rekkefolge', [tenantId]);
    return rader;
}

/** Rollene som gjelder dette møtet: organisasjonens, uten dem som er fjernet herfra, og møtets egne sist. */
async function hentForMote(tenantId, meetingId) {
    const [rader] = await pool.query(
        `SELECT * FROM staffing_roles WHERE tenant_id = ? AND (meeting_id IS NULL OR meeting_id = ?)
            AND NOT EXISTS (SELECT 1 FROM mote_roller_av a WHERE a.meeting_id = ? AND a.role_id = staffing_roles.id)
            ORDER BY meeting_id IS NOT NULL, rekkefolge, id`,
        [tenantId, meetingId, meetingId]
    );
    return rader;
}

/** Organisasjonens roller som er fjernet fra dette møtet. */
async function hentFjernetFraMote(tenantId, meetingId) {
    const [rader] = await pool.query(
        `SELECT r.* FROM mote_roller_av a JOIN staffing_roles r ON r.id = a.role_id
            WHERE r.tenant_id = ? AND a.meeting_id = ? ORDER BY r.rekkefolge, r.id`,
        [tenantId, meetingId]
    );
    return rader;
}

/** { møte-id: Set(rolle-id) } for tabellene med mange møter (matrisen, søndagsskolen). */
async function hentFjernetForMoter(tenantId, meetingIder) {
    const fjernet = {};
    if (meetingIder.length === 0) return fjernet;
    const [rader] = await pool.query(
        `SELECT a.meeting_id, a.role_id FROM mote_roller_av a JOIN meetings m ON m.id = a.meeting_id
            WHERE m.tenant_id = ? AND a.meeting_id IN (?)`,
        [tenantId, meetingIder]
    );
    for (const r of rader) (fjernet[r.meeting_id] = fjernet[r.meeting_id] || new Set()).add(r.role_id);
    return fjernet;
}

/**
 * Tar en av organisasjonens roller bort fra ett møte. Merkingen på møtets punkter går også: rollen
 * finnes ikke her lenger, og et punkt med bare den rollen ville ellers vært skjult for alle som bruker «mine punkter».
 */
async function fjernFraMote(tenantId, meetingId, roleId) {
    const [resultat] = await pool.query(
        `INSERT IGNORE INTO mote_roller_av (meeting_id, role_id)
            SELECT m.id, r.id FROM meetings m JOIN staffing_roles r ON r.tenant_id = m.tenant_id
            WHERE m.tenant_id = ? AND m.id = ? AND r.id = ? AND r.meeting_id IS NULL`,
        [tenantId, meetingId, roleId]
    );
    if (resultat.affectedRows === 0) return;
    await pool.query(
        `DELETE ir FROM kjoreplan_item_roller ir JOIN kjoreplan_items k ON k.id = ir.kjoreplan_item_id
            WHERE k.meeting_id = ? AND ir.role_id = ?`,
        [meetingId, roleId]
    );
}

async function leggTilbakePaMote(tenantId, meetingId, roleId) {
    await pool.query(
        `DELETE a FROM mote_roller_av a JOIN meetings m ON m.id = a.meeting_id
            WHERE m.tenant_id = ? AND a.meeting_id = ? AND a.role_id = ?`,
        [tenantId, meetingId, roleId]
    );
}

/** Alle, også alle møtenes egne: til navnene der flere møter vises (kalenderen, møtelista). Viser bare det som er bemannet. */
async function hentMedMoteRoller(tenantId) {
    const [rader] = await pool.query('SELECT * FROM staffing_roles WHERE tenant_id = ? ORDER BY meeting_id IS NOT NULL, rekkefolge, id', [tenantId]);
    return rader;
}

const samme = (a, b) => a.trim().toLocaleLowerCase('nb') === b.trim().toLocaleLowerCase('nb');

/** Ny type på ett møte. null hvis møtet ikke finnes, eller en rolle med samme navn allerede gjelder møtet. */
async function opprettForMote(tenantId, meetingId, navn) {
    const [moter] = await pool.query('SELECT id FROM meetings WHERE tenant_id = ? AND id = ?', [tenantId, meetingId]);
    if (moter.length === 0) return null;
    if ((await hentForMote(tenantId, moter[0].id)).some((r) => samme(r.navn, navn))) return null;
    const [resultat] = await pool.query(
        'INSERT INTO staffing_roles (tenant_id, navn, meeting_id, rekkefolge) VALUES (?, ?, ?, 0)',
        [tenantId, navn, moter[0].id]
    );
    return resultat.insertId;
}

/** Sletter en type på ett møte. Vilkårene står i spørringen, så en av organisasjonens roller kan ikke treffes. */
async function slettForMote(tenantId, meetingId, id) {
    await pool.query('DELETE FROM staffing_roles WHERE tenant_id = ? AND meeting_id = ? AND id = ?', [tenantId, meetingId, id]);
}

async function finn(tenantId, id) {
    const [rader] = await pool.query('SELECT * FROM staffing_roles WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    return rader[0] || null;
}

/**
 * Gruppene en rolle kan høre til. NULL = hovedmøtet, som er alt som fantes før
 * søndagsskolen kom til. Listen siles mot ved lagring, slik at en verdi fra et
 * skjema aldri kan bli en ny gruppe ved et uhell.
 */
const GRUPPER = ['sondagsskole'];

function gyldigGruppe(gruppe) {
    return GRUPPER.includes(gruppe) ? gruppe : null;
}

async function opprett(tenantId, navn, gruppe, erMatrolle, erMusiker = false, kanEksportereEasyWorship = false) {
    const [[{ storste }]] = await pool.query(
        'SELECT COALESCE(MAX(rekkefolge), 0) AS storste FROM staffing_roles WHERE tenant_id = ?',
        [tenantId]
    );
    await pool.query(
        `INSERT INTO staffing_roles (tenant_id, navn, gruppe, er_matrolle, er_musikerrolle, kan_eksportere_easyworship, rekkefolge)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [tenantId, navn, gyldigGruppe(gruppe), !!erMatrolle, !!erMusiker, !!kanEksportereEasyWorship, storste + 1]
    );
}

/**
 * `erMusiker` (v1.84): musikerrolle, notestativet er hovedknappen for dem. undefined = ikke oppgitt (modulen Sanger er av, og
 * skjemaet viste ikke valget), og da røres den ikke.
 */
async function oppdaterNavn(tenantId, id, navn, gruppe, erMatrolle, erMusiker, kanEksportereEasyWorship) {
    // `gruppe`/`erMatrolle` === undefined betyr «ikke oppgitt» — da røres de
    // ikke. Det skiller et skjema som bare endrer navnet fra ett som også
    // flytter rollen ut av søndagsskolen eller av/på som matrolle.
    if (gruppe === undefined && erMatrolle === undefined && erMusiker === undefined && kanEksportereEasyWorship === undefined) {
        await pool.query('UPDATE staffing_roles SET navn = ? WHERE tenant_id = ? AND id = ?', [navn, tenantId, id]);
        return;
    }
    const felter = ['navn = ?'];
    const verdier = [navn];
    if (gruppe !== undefined) { felter.push('gruppe = ?'); verdier.push(gyldigGruppe(gruppe)); }
    if (erMatrolle !== undefined) { felter.push('er_matrolle = ?'); verdier.push(!!erMatrolle); }
    if (erMusiker !== undefined) { felter.push('er_musikerrolle = ?'); verdier.push(!!erMusiker); }
    if (kanEksportereEasyWorship !== undefined) {
        felter.push('kan_eksportere_easyworship = ?');
        verdier.push(!!kanEksportereEasyWorship);
    }
    verdier.push(tenantId, id);
    await pool.query(`UPDATE staffing_roles SET ${felter.join(', ')} WHERE tenant_id = ? AND id = ?`, verdier);
}

/** Rollene i én gruppe. `null` gir hovedmøtets roller. */
async function hentIGruppe(tenantId, gruppe) {
    const [rader] = await pool.query(
        gruppe === null
            ? 'SELECT * FROM staffing_roles WHERE tenant_id = ? AND meeting_id IS NULL AND gruppe IS NULL ORDER BY rekkefolge'
            : 'SELECT * FROM staffing_roles WHERE tenant_id = ? AND meeting_id IS NULL AND gruppe = ? ORDER BY rekkefolge',
        gruppe === null ? [tenantId] : [tenantId, gruppe]
    );
    return rader;
}

async function slett(tenantId, id) {
    await pool.query('DELETE FROM staffing_roles WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}

async function flytt(tenantId, id, retning) {
    const roller = await hentAlle(tenantId);
    const indeks = roller.findIndex((r) => r.id === Number(id));
    if (indeks === -1) return;
    const bytte = retning === 'opp' ? indeks - 1 : indeks + 1;
    if (bytte < 0 || bytte >= roller.length) return;

    const a = roller[indeks];
    const b = roller[bytte];
    await pool.query('UPDATE staffing_roles SET rekkefolge = ? WHERE id = ?', [b.rekkefolge, a.id]);
    await pool.query('UPDATE staffing_roles SET rekkefolge = ? WHERE id = ?', [a.rekkefolge, b.id]);
}

module.exports = {
    GRUPPER,
    hentIGruppe, hentAlle, hentForMote, hentMedMoteRoller, opprettForMote, slettForMote, hentFjernetFraMote, hentFjernetForMoter, fjernFraMote, leggTilbakePaMote, finn, opprett, oppdaterNavn, slett, flytt, seedStandardroller };
