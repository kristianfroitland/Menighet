const crypto = require('crypto');
const { pool } = require('../db');

const INVITASJON_VARIGHET_MS = 7 * 24 * 60 * 60 * 1000; // 7 dager

async function hentAlle(tenantId) {
    const [rader] = await pool.query('SELECT * FROM users WHERE tenant_id = ? AND skjult = FALSE ORDER BY navn', [tenantId]);
    return rader;
}

async function finn(tenantId, id) {
    const [rader] = await pool.query('SELECT * FROM users WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    return rader[0] || null;
}

async function finnVedEpost(tenantId, epost) {
    const e = (epost || '').trim().toLowerCase();
    if (!e) return null;
    const [rader] = await pool.query('SELECT * FROM users WHERE tenant_id = ? AND LOWER(epost) = ?', [tenantId, e]);
    return rader[0] || null;
}

/**
 * Finner alle organisasjoner (slug+navn) der denne e-posten har en konto —
 * brukt av "skriv inn e-posten din"-oppslaget på forsiden, slik at brukeren
 * slipper å vite/skrive inn organisasjonens adresse selv. Demoene (v1.58) er
 * utenfor: alle har de samme oppdiktede adressene, og lista skal ikke vise dem.
 */
async function finnTenantsForEpost(epost) {
    const e = (epost || '').trim().toLowerCase();
    if (!e) return [];
    const [rader] = await pool.query(
        `SELECT t.slug, t.navn FROM users u
         JOIN tenants t ON t.id = u.tenant_id
         WHERE LOWER(u.epost) = ? AND t.status = 'active' AND t.demo_utloper IS NULL`,
        [e]
    );
    return rader;
}

/**
 * Slår opp en bruker via engangslenken. Brukes både til å AKSEPTERE en
 * invitasjon og til å SETTE NYTT PASSORD for en allerede aktiv bruker — samme
 * mekanisme, så vi kan ikke kreve status='invited' her lenger. Deaktiverte
 * kontoer utelates bevisst: en gammel lenke skal ikke kunne vekke opp igjen
 * en konto en admin har stengt (eller som ble låst av gjettingssperren).
 */
async function finnVedInviteToken(token) {
    if (!token) return null;
    const [rader] = await pool.query(
        "SELECT * FROM users WHERE invite_token = ? AND status <> 'disabled' AND invite_expires_at > NOW()",
        [token]
    );
    return rader[0] || null;
}

/** Oppretter en invitert bruker (roster-oppføring + fremtidig innlogging i ett). */
async function opprettInvitasjon(tenantId, { navn, epost, telefon, notat, rolle }) {
    const token = crypto.randomBytes(32).toString('hex');
    const utlopstid = new Date(Date.now() + INVITASJON_VARIGHET_MS);
    const [resultat] = await pool.query(
        `INSERT INTO users (tenant_id, navn, epost, telefon, notat, rolle, status, invite_token, invite_expires_at)
         VALUES (?, ?, ?, ?, ?, ?, 'invited', ?, ?)`,
        [tenantId, navn, epost, telefon || null, notat || null, rolle || 'member', token, utlopstid]
    );
    return { id: resultat.insertId, inviteToken: token };
}

async function regenererInvitasjon(tenantId, id) {
    const token = crypto.randomBytes(32).toString('hex');
    const utlopstid = new Date(Date.now() + INVITASJON_VARIGHET_MS);
    await pool.query(
        `UPDATE users SET invite_token = ?, invite_expires_at = ?, status = 'invited'
         WHERE tenant_id = ? AND id = ?`,
        [token, utlopstid, tenantId, id]
    );
    return token;
}

/**
 * Lager en engangslenke for å sette nytt passord på en EKSISTERENDE bruker,
 * uten å røre status (i motsetning til regenererInvitasjon, som sender en
 * konto tilbake til 'invited'). Brukes av admin sin «Send nytt passord».
 */
async function lagPassordLenke(tenantId, id) {
    const token = crypto.randomBytes(32).toString('hex');
    const utlopstid = new Date(Date.now() + INVITASJON_VARIGHET_MS);
    await pool.query(
        'UPDATE users SET invite_token = ?, invite_expires_at = ? WHERE tenant_id = ? AND id = ?',
        [token, utlopstid, tenantId, id]
    );
    return token;
}

async function settPassordOgAktiver(userId, passordHash) {
    // Nullstiller også gjettingssperren: den som beviselig eier lenken (og
    // dermed e-postkontoen) skal ikke arve en teller fra mislykkede forsøk.
    await pool.query(
        `UPDATE users SET passord_hash = ?, status = 'active', invite_token = NULL, invite_expires_at = NULL,
                          feilede_innlogginger = 0, laast_ute_til = NULL
         WHERE id = ?`,
        [passordHash, userId]
    );
}

async function aktiverViaSso(userId) {
    await pool.query(
        `UPDATE users SET status = 'active', invite_token = NULL, invite_expires_at = NULL WHERE id = ?`,
        [userId]
    );
}

async function oppdater(tenantId, id, { navn, epost, telefon, notat, rolle }) {
    await pool.query(
        'UPDATE users SET navn = ?, epost = ?, telefon = ?, notat = ?, rolle = ? WHERE tenant_id = ? AND id = ?',
        [navn, epost, telefon || null, notat || null, rolle || 'member', tenantId, id]
    );
}

/**
 * Admin setter et passord direkte på en bruker. Nullstiller gjettingssperren
 * og aktiverer kontoen — hele poenget er som regel å få inn igjen noen som
 * står fast, og da hjelper det lite å sette passordet uten å åpne kontoen.
 *
 * Merk at dette er svakere enn engangslenken («Send nytt passord»): her
 * kjenner administratoren passordet, så det bør byttes av brukeren selv
 * etterpå. Lenkevarianten er fortsatt førstevalget når brukeren kan motta
 * e-post.
 */
async function settPassordSomAdmin(tenantId, id, passordHash) {
    await pool.query(
        `UPDATE users SET passord_hash = ?, status = 'active', invite_token = NULL, invite_expires_at = NULL,
                          feilede_innlogginger = 0, laast_ute_til = NULL
         WHERE tenant_id = ? AND id = ?`,
        [passordHash, tenantId, id]
    );
}

async function settStatus(tenantId, id, status) {
    await pool.query('UPDATE users SET status = ? WHERE tenant_id = ? AND id = ?', [status, tenantId, id]);
}

// ---------- Personlig kalendernøkkel (migrering 050) ----------
//
// Erstatter organisasjonens felles feed-nøkkel for den personlige lenken — se
// migrations/050_personlig_kalendernokkel.sql for hvorfor. Lagres i klartekst
// (som feed_nokkel) fordi lenken skal kunne vises igjen på forsiden.

function nyKalenderNokkel() {
    return crypto.randomBytes(24).toString('base64url');
}

/** Personens nøkkel. Lages første gang den trengs. */
async function hentEllerLagKalenderNokkel(tenantId, userId) {
    const [rader] = await pool.query('SELECT kalender_nokkel FROM users WHERE tenant_id = ? AND id = ?', [tenantId, userId]);
    if (!rader[0]) return null;
    if (rader[0].kalender_nokkel) return rader[0].kalender_nokkel;
    const nokkel = nyKalenderNokkel();
    // `AND kalender_nokkel IS NULL`: to samtidige førstegangsvisninger skal ikke
    // gi to ulike lenker, der den ene slutter å virke med én gang.
    await pool.query('UPDATE users SET kalender_nokkel = ? WHERE tenant_id = ? AND id = ? AND kalender_nokkel IS NULL', [nokkel, tenantId, userId]);
    const [etter] = await pool.query('SELECT kalender_nokkel FROM users WHERE tenant_id = ? AND id = ?', [tenantId, userId]);
    return etter[0] ? etter[0].kalender_nokkel : null;
}

/** «Lag ny lenke»: den gamle slutter å virke i samme øyeblikk. */
async function byttKalenderNokkel(tenantId, userId) {
    const nokkel = nyKalenderNokkel();
    const [res] = await pool.query('UPDATE users SET kalender_nokkel = ? WHERE tenant_id = ? AND id = ?', [nokkel, tenantId, userId]);
    return res.affectedRows > 0 ? nokkel : null;
}

/**
 * Hvem eier denne nøkkelen — i DENNE organisasjonen, og bare hvis kontoen er
 * aktiv? En deaktivert eller slettet persons kalender slutter å oppdatere seg.
 */
async function finnVedKalenderNokkel(tenantId, nokkel) {
    if (!nokkel || typeof nokkel !== 'string' || nokkel.length > 64) return null;
    const [rader] = await pool.query(
        "SELECT * FROM users WHERE tenant_id = ? AND kalender_nokkel = ? AND status = 'active'",
        [tenantId, nokkel]
    );
    return rader[0] || null;
}

/** Hører denne brukeren til denne organisasjonen? Brukt av WebSocket-auth. */
async function finnesITenant(tenantId, userId) {
    const [rader] = await pool.query('SELECT 1 FROM users WHERE tenant_id = ? AND id = ? LIMIT 1', [tenantId, userId]);
    return rader.length > 0;
}

async function settSprak(tenantId, id, sprak) {
    await pool.query('UPDATE users SET sprak = ? WHERE tenant_id = ? AND id = ?', [sprak || null, tenantId, id]);
}

// Utseende (v1.55): 'lys' eller 'mork'; alt annet lagres som NULL = automatisk.
const TEMAER = ['lys', 'mork'];
function gyldigTema(tema) {
    return TEMAER.includes(tema) ? tema : null;
}
async function settTema(tenantId, id, tema) {
    await pool.query('UPDATE users SET tema = ? WHERE tenant_id = ? AND id = ?', [gyldigTema(tema), tenantId, id]);
}

/**
 * De som kan godkjenne kalenderforslag (samme tilgangsnivå som
 * /admin-kalender krever). Brukes av synken, som ikke har noen innlogget
 * bruker å utlede mottakere fra.
 */
async function hentGodkjennere(tenantId) {
    const [rader] = await pool.query(
        "SELECT id FROM users WHERE tenant_id = ? AND status = 'active' AND skjult = FALSE AND rolle IN ('admin','ansatt')",
        [tenantId]
    );
    return rader.map((r) => r.id);
}

// ---------- Design (migrering 048) ----------

/**
 * Hva denne personen kan gjøre i designbestillingene. Hentes fra databasen på
 * hver forespørsel og legges IKKE i sesjonskaken: en admin som tar tilgangen
 * fra noen skal virke med én gang, ikke først når personen logger inn på nytt
 * (sesjonen varer i 30 dager).
 */
async function hentDesignTilgang(tenantId, userId) {
    if (!userId) return { kanBestille: false, erDesigner: false };
    const [rader] = await pool.query(
        'SELECT kan_bestille_design, er_designer FROM users WHERE tenant_id = ? AND id = ? AND status = \'active\'',
        [tenantId, userId]
    );
    const r = rader[0];
    return { kanBestille: Boolean(r && r.kan_bestille_design), erDesigner: Boolean(r && r.er_designer) };
}

async function settDesignTilgang(tenantId, id, { kanBestille, erDesigner }) {
    await pool.query(
        'UPDATE users SET kan_bestille_design = ?, er_designer = ? WHERE tenant_id = ? AND id = ?',
        [kanBestille ? 1 : 0, erDesigner ? 1 : 0, tenantId, id]
    );
}

/** De som skal varsles om nye bestillinger. Kun aktive kontoer — en invitert har ingen innlogging å se varselet fra. */
async function hentDesignere(tenantId) {
    const [rader] = await pool.query(
        "SELECT id FROM users WHERE tenant_id = ? AND status = 'active' AND skjult = FALSE AND er_designer = TRUE",
        [tenantId]
    );
    return rader.map((r) => r.id);
}

// ---------- Tofaktor (TOTP) ----------

/**
 * Lagrer hemmeligheten UTEN å slå på tofaktor ennå. Brukeren må først bevise
 * at appen faktisk virker ved å taste en gyldig kode — ellers ville en
 * feilskannet QR låst dem ute ved neste innlogging.
 */
async function settTotpHemmelighet(tenantId, userId, kryptertHemmelighet) {
    await pool.query(
        'UPDATE users SET totp_hemmelighet = ?, totp_aktivert = FALSE WHERE tenant_id = ? AND id = ?',
        [kryptertHemmelighet, tenantId, userId]
    );
}

async function aktiverTotp(tenantId, userId, reservekoderHash) {
    await pool.query(
        'UPDATE users SET totp_aktivert = TRUE, totp_reservekoder = ? WHERE tenant_id = ? AND id = ?',
        [reservekoderHash, tenantId, userId]
    );
}

async function slaAvTotp(tenantId, userId) {
    await pool.query(
        'UPDATE users SET totp_aktivert = FALSE, totp_hemmelighet = NULL, totp_reservekoder = NULL WHERE tenant_id = ? AND id = ?',
        [tenantId, userId]
    );
}

/** Brukes når en reservekode er brukt opp — den skal aldri kunne brukes igjen. */
async function settReservekoder(userId, reservekoderHash) {
    await pool.query('UPDATE users SET totp_reservekoder = ? WHERE id = ?', [reservekoderHash || null, userId]);
}

async function finnVedId(id) {
    const [rader] = await pool.query('SELECT * FROM users WHERE id = ?', [id]);
    return rader[0] || null;
}

// ---------- Sperre mot passordgjetting ----------

/** Registrerer ETT mislykket forsøk og iverksetter sperre/deaktivering. */
async function registrerFeiletInnlogging(userId, tilstand) {
    if (tilstand.deaktiver) {
        await pool.query(
            "UPDATE users SET feilede_innlogginger = ?, laast_ute_til = NULL, status = 'disabled' WHERE id = ?",
            [tilstand.antall, userId]
        );
        return;
    }
    await pool.query('UPDATE users SET feilede_innlogginger = ?, laast_ute_til = ? WHERE id = ?', [
        tilstand.antall,
        tilstand.laastUteTil,
        userId,
    ]);
}

/** Vellykket innlogging — nullstiller telleren. */
async function nullstillFeiledeInnlogginger(userId) {
    await pool.query('UPDATE users SET feilede_innlogginger = 0, laast_ute_til = NULL WHERE id = ?', [userId]);
}

/**
 * Admin låser opp en konto som ble sperret av gjettingssperren: teller og
 * utestengelse nullstilles, og kontoen settes aktiv igjen.
 */
async function lasOpp(tenantId, id) {
    await pool.query(
        "UPDATE users SET feilede_innlogginger = 0, laast_ute_til = NULL, status = 'active' WHERE tenant_id = ? AND id = ?",
        [tenantId, id]
    );
}

async function slett(tenantId, id) {
    await pool.query('DELETE FROM users WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}

/** { userId: [roleId, ...] } for hele tenanten — brukt til visning/søk i bemanningsskjemaet. */
async function hentVanligeRoller(tenantId) {
    const [rader] = await pool.query(
        `SELECT uvr.user_id, uvr.role_id FROM user_vanlige_roller uvr
         JOIN users u ON u.id = uvr.user_id WHERE u.tenant_id = ?`,
        [tenantId]
    );
    const kart = {};
    for (const r of rader) {
        (kart[r.user_id] = kart[r.user_id] || []).push(r.role_id);
    }
    return kart;
}

async function settVanligeRoller(tenantId, userId, roleIds) {
    const bruker = await finn(tenantId, userId);
    if (!bruker) return;
    await pool.query('DELETE FROM user_vanlige_roller WHERE user_id = ?', [userId]);
    for (const roleId of roleIds) {
        await pool.query('INSERT IGNORE INTO user_vanlige_roller (user_id, role_id) VALUES (?, ?)', [userId, roleId]);
    }
}

/**
 * Skjult systembruker for master-admin i denne tenanten — opprettes lazily
 * første gang master-admin besøker tenanten, gjenbrukes deretter (nøkkel:
 * synteisk e-post basert på master-admin-id, kolliderer aldri med en ekte
 * invitert bruker). Vises ALDRI i Personer-lista eller bemanningssøket
 * (ekskludert via `skjult = FALSE`-filteret i `hentAlle`), men har en ekte
 * `id` slik at fravær, private notater og live-token kan knyttes til den.
 */
async function finnEllerOpprettMasterAdminBruker(tenantId, epost, navn) {
    const e = epost.trim().toLowerCase();
    const [rader] = await pool.query(
        'SELECT * FROM users WHERE tenant_id = ? AND skjult = TRUE AND LOWER(epost) = ?',
        [tenantId, e]
    );
    if (rader[0]) return rader[0];
    const [resultat] = await pool.query(
        `INSERT INTO users (tenant_id, navn, epost, rolle, status, skjult)
         VALUES (?, ?, ?, 'admin', 'active', TRUE)`,
        [tenantId, navn, e]
    );
    return { id: resultat.insertId, tenant_id: tenantId, navn, epost: e, rolle: 'admin', status: 'active', skjult: true };
}

/**
 * Retter navnet på den skjulte master-admin-raden.
 *
 * Egen funksjon, ikke `oppdater()`: den tar imot e-post og rolle fra et skjema
 * og ville dermed kunne endre mer enn navnet på en rad som ikke skal røres av
 * noen.
 */
async function settNavnPaaSkjultBruker(tenantId, id, navn) {
    await pool.query(
        'UPDATE users SET navn = ? WHERE tenant_id = ? AND id = ? AND skjult = TRUE',
        [String(navn).slice(0, 255), tenantId, id]
    );
}

module.exports = {
    hentEllerLagKalenderNokkel, byttKalenderNokkel, finnVedKalenderNokkel,
    settNavnPaaSkjultBruker,
    hentAlle,
    finn,
    finnVedEpost,
    finnTenantsForEpost,
    finnVedInviteToken,
    opprettInvitasjon,
    regenererInvitasjon,
    lagPassordLenke,
    settPassordOgAktiver,
    settPassordSomAdmin,
    hentGodkjennere,
    hentDesignTilgang,
    settDesignTilgang,
    hentDesignere,
    settSprak,
    settTema,
    gyldigTema,
    finnesITenant,
    settTotpHemmelighet,
    aktiverTotp,
    slaAvTotp,
    settReservekoder,
    finnVedId,
    registrerFeiletInnlogging,
    nullstillFeiledeInnlogginger,
    lasOpp,
    aktiverViaSso,
    oppdater,
    settStatus,
    slett,
    hentVanligeRoller,
    settVanligeRoller,
    finnEllerOpprettMasterAdminBruker,
};
