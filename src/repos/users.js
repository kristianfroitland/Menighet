const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('../db');

const INVITASJON_VARIGHET_MS = 7 * 24 * 60 * 60 * 1000; // 7 dager

/**
 * Kontoen (v1.64, migrering 061): passord, tofaktor og gjettingssperren er FELLES for personens
 * rader i alle organisasjoner, og ligger i `kontoer` (én per e-postadresse). Lesingen henter dem
 * fra kontoen under de gamle feltnavnene, så koden som leser `bruker.passord_hash`,
 * `totp_aktivert` osv. virker uendret (en senere kolonne med samme navn vinner i mysql2).
 * `andre_medlemskap` = personens rader i ANDRE organisasjoner: er den over 0, kan ikke
 * organisasjonens admin røre passordet, tofaktor eller sperren (bare personen selv og
 * master-admin) — ellers kunne én organisasjons admin ta over kontoen i en annen.
 * `andre_aktive` = de av dem som er aktive: en invitasjonslenke admin har sett, kan ikke sette
 * et passord på en konto som er i bruk et annet sted (src/routes/invite.js).
 */
const MED_KONTO = `SELECT u.*, k.passord_hash AS passord_hash, k.totp_hemmelighet AS totp_hemmelighet,
       k.totp_aktivert AS totp_aktivert, k.totp_reservekoder AS totp_reservekoder,
       k.feilede_innlogginger AS feilede_innlogginger, k.laast_ute_til AS laast_ute_til,
       k.sperret AS konto_sperret, k.bekreftet AS konto_bekreftet,
       (SELECT COUNT(*) FROM users a WHERE a.konto_id = u.konto_id AND a.id <> u.id) AS andre_medlemskap,
       (SELECT COUNT(*) FROM users a WHERE a.konto_id = u.konto_id AND a.id <> u.id AND a.status = 'active') AS andre_aktive
  FROM users u LEFT JOIN kontoer k ON k.id = u.konto_id`;

// Bare A-Z gjøres om: toLowerCase() gjør også for eksempel Kelvin-tegnet (U+212A) om til «k», og da
// ble to ulike adresser samme konto. `kontoer.epost` er utf8mb4_bin av samme grunn (se migrering 061).
const normEpost = (epost) => String(epost || '').trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
const sammeEpost = (a, b) => !!normEpost(a) && normEpost(a) === normEpost(b);

async function hentAlle(tenantId) {
    const [rader] = await pool.query(`${MED_KONTO} WHERE u.tenant_id = ? AND u.skjult = FALSE ORDER BY u.navn`, [tenantId]);
    return rader;
}

async function finn(tenantId, id) {
    const [rader] = await pool.query(`${MED_KONTO} WHERE u.tenant_id = ? AND u.id = ?`, [tenantId, id]);
    return rader[0] || null;
}

async function finnVedEpost(tenantId, epost) {
    const e = normEpost(epost);
    if (!e) return null;
    const [rader] = await pool.query(`${MED_KONTO} WHERE u.tenant_id = ? AND LOWER(u.epost) = ? ORDER BY u.id LIMIT 1`, [tenantId, e]);
    return rader[0] || null;
}

// ---------- Kontoen (v1.64) ----------

async function finnKontoVedEpost(epost) {
    const e = normEpost(epost);
    if (!e) return null;
    const [rader] = await pool.query('SELECT * FROM kontoer WHERE epost = ?', [e]);
    return rader[0] || null;
}

async function finnKonto(id) {
    const [rader] = await pool.query('SELECT * FROM kontoer WHERE id = ?', [id]);
    return rader[0] || null;
}

/**
 * Kontoen til e-posten i en organisasjon — lages hvis den mangler. Ikke for demoene (de deler
 * oppdiktede adresser) eller uten e-post: da null.
 */
async function sikreKonto(tenantId, epost) {
    const e = normEpost(epost);
    if (!e) return null;
    const [[t]] = await pool.query('SELECT demo_utloper FROM tenants WHERE id = ?', [tenantId]);
    if (!t || t.demo_utloper) return null;
    // En konto uten noen rad igjen er glemt (organisasjonen slettet, timesjobben har ikke ryddet
    // ennå): den starter på nytt, så ingen arver et gammelt passord, en sperre eller tofaktor.
    // En konto som nettopp er laget av et samtidig kall, har ingenting å nullstille.
    await pool.query(
        `UPDATE kontoer k SET passord_hash = NULL, bekreftet = FALSE, feilede_innlogginger = 0, laast_ute_til = NULL,
                sperret = FALSE, totp_hemmelighet = NULL, totp_aktivert = FALSE, totp_reservekoder = NULL
          WHERE k.epost = ? AND NOT EXISTS (SELECT 1 FROM users u WHERE u.konto_id = k.id)`,
        [e]
    );
    await pool.query('INSERT IGNORE INTO kontoer (epost) VALUES (?)', [e]);
    const konto = await finnKontoVedEpost(e);
    return konto ? konto.id : null;
}

/** Radens konto — knyttes til (og lages) ved behov. Ikke for skjulte rader og demoer: null. */
async function kontoForRad(userId) {
    const [[rad]] = await pool.query('SELECT id, tenant_id, epost, skjult, konto_id FROM users WHERE id = ?', [userId]);
    if (!rad) return null;
    if (rad.konto_id) return rad.konto_id;
    if (rad.skjult) return null;
    const kontoId = await sikreKonto(rad.tenant_id, rad.epost);
    if (kontoId) await pool.query('UPDATE users SET konto_id = ? WHERE id = ? AND konto_id IS NULL', [kontoId, userId]);
    return kontoId;
}

/** Kontoen til en rad, uten å lage noe (null hvis raden ikke har en). */
async function kontoIdFor(userId) {
    const [[rad]] = await pool.query('SELECT konto_id FROM users WHERE id = ?', [userId]);
    return rad ? rad.konto_id : null;
}

/**
 * Hvor personen er med: aktive rader i aktive organisasjoner (ikke demoer), til valget etter
 * innlogging på showflow.church.
 */
async function medlemskap(kontoId) {
    const [rader] = await pool.query(
        `SELECT u.id, u.tenant_id, u.rolle, u.navn, u.epost, u.sprak, u.tema, t.slug, t.navn AS tenant_navn,
                t.custom_domain, ts.site_navn
           FROM users u JOIN tenants t ON t.id = u.tenant_id JOIN tenant_settings ts ON ts.tenant_id = t.id
          WHERE u.konto_id = ? AND u.status = 'active' AND u.skjult = FALSE AND t.status = 'active' AND t.demo_utloper IS NULL
          ORDER BY ts.site_navn, t.id`,
        [kontoId]
    );
    return rader;
}

/**
 * En person som allerede har en BEKREFTET konto, legges til i en ny organisasjon: aktiv med
 * én gang, uten invitasjon og uten nytt passord (valgt av brukeren). Kallstedet sjekker at
 * kontoen er bekreftet — se `bekreftet` i migrering 061.
 */
async function leggTilEksisterende(tenantId, kontoId, { navn, epost, telefon, notat, rolle }) {
    const [resultat] = await pool.query(
        `INSERT INTO users (tenant_id, navn, epost, telefon, notat, rolle, status, konto_id)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
        [tenantId, navn, epost, telefon || null, notat || null, rolle || 'member', kontoId]
    );
    return resultat.insertId;
}

/** Gikk lenken bare på e-post (ikke vist for admin)? Da beviser den at personen eier adressen. */
async function merkLenke(tenantId, id, kunEpost) {
    await pool.query('UPDATE users SET lenke_kun_epost = ? WHERE tenant_id = ? AND id = ?', [kunEpost ? 1 : 0, tenantId, id]);
}

/** Tar bort en lenke som ikke kom ut på e-post (1.103: en delt konto får aldri en lenke admin kan se). */
async function fjernPassordLenke(tenantId, id) {
    await pool.query(
        'UPDATE users SET invite_token = NULL, invite_expires_at = NULL, lenke_kun_epost = FALSE WHERE tenant_id = ? AND id = ?',
        [tenantId, id]
    );
}

/** Riktig passord for kontoen? (Ved å godta en invitasjon med passordet man har.) */
async function sjekkKontoPassord(kontoId, passord) {
    const konto = kontoId ? await finnKonto(kontoId) : null;
    return !!(konto && konto.passord_hash && await bcrypt.compare(passord || '', konto.passord_hash));
}

/**
 * Kontoer uten noen rad igjen (personen slettet overalt, organisasjonen slettet). `bare`
 * (konto-id-er) er for testene: da slettes aldri noe utenfor dem, selv om vilkåret skulle
 * være feil (se lærdommen fra 13. okt 2026 i CLAUDE.md).
 */
async function ryddKontoer({ bare = null } = {}) {
    if (bare && !bare.length) return 0;
    const [r] = bare
        ? await pool.query('DELETE FROM kontoer WHERE id IN (?) AND NOT EXISTS (SELECT 1 FROM users u WHERE u.konto_id = kontoer.id)', [bare])
        : await pool.query('DELETE FROM kontoer WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.konto_id = kontoer.id)');
    return r.affectedRows;
}

/**
 * Slår opp en bruker via engangslenken. Brukes både til å AKSEPTERE en
 * invitasjon og til å SETTE NYTT PASSORD for en allerede aktiv bruker — samme
 * mekanisme, så vi kan ikke kreve status='invited' her lenger. Deaktiverte
 * kontoer utelates bevisst: en gammel lenke skal ikke kunne vekke opp igjen
 * en konto en admin har stengt (eller som ble låst av gjettingssperren). Fra 1.64 ligger
 * sperren på kontoen (`sperret`), og den sjekkes her av samme grunn. En gjest (v1.109) har aldri
 * en lenke, og en som likevel står på raden, virker ikke: gjesten skal aldri kunne logge inn.
 */
async function finnVedInviteToken(token) {
    if (!token) return null;
    const [rader] = await pool.query(
        `${MED_KONTO} WHERE u.invite_token = ? AND u.status NOT IN ('disabled', 'gjest') AND u.invite_expires_at > NOW()
           AND (k.sperret IS NULL OR k.sperret = FALSE)`,
        [token]
    );
    return rader[0] || null;
}

/**
 * Oppretter en invitert bruker (roster-oppføring + fremtidig innlogging i ett). Raden knyttes
 * til kontoen for e-posten med én gang (lages hvis den mangler): da teller invitasjonen som et
 * medlemskap, og ingen annen organisasjons admin kan bytte passordet mens den venter.
 */
async function opprettInvitasjon(tenantId, { navn, epost, telefon, notat, rolle }) {
    const token = crypto.randomBytes(32).toString('hex');
    const utlopstid = new Date(Date.now() + INVITASJON_VARIGHET_MS);
    const kontoId = await sikreKonto(tenantId, epost);
    const [resultat] = await pool.query(
        `INSERT INTO users (tenant_id, navn, epost, telefon, notat, rolle, status, invite_token, invite_expires_at, konto_id)
         VALUES (?, ?, ?, ?, ?, ?, 'invited', ?, ?, ?)`,
        [tenantId, navn, epost, telefon || null, notat || null, rolle || 'member', token, utlopstid, kontoId]
    );
    return { id: resultat.insertId, inviteToken: token };
}

async function regenererInvitasjon(tenantId, id) {
    const token = crypto.randomBytes(32).toString('hex');
    const utlopstid = new Date(Date.now() + INVITASJON_VARIGHET_MS);
    await pool.query(
        `UPDATE users SET invite_token = ?, invite_expires_at = ?, status = 'invited', lenke_kun_epost = FALSE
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
        'UPDATE users SET invite_token = ?, invite_expires_at = ?, lenke_kun_epost = FALSE WHERE tenant_id = ? AND id = ?',
        [token, utlopstid, tenantId, id]
    );
    return token;
}

/**
 * Setter kontoens passord og aktiverer raden (invitasjon eller nytt passord via lenken).
 * `bekreftet`: lenken gikk bare på e-post — se `bekreftet` i migrering 061. Nullstiller også
 * gjettingssperren: den som eier lenken, skal ikke arve en teller fra mislykkede forsøk.
 */
async function settPassordOgAktiver(userId, passordHash, { bekreftet = false } = {}) {
    const kontoId = await kontoForRad(userId);
    if (!kontoId) throw new Error('raden kan ikke ha en konto (skjult, demo eller uten e-post)');
    await pool.query(
        `UPDATE kontoer SET passord_hash = ?, bekreftet = ?, feilede_innlogginger = 0, laast_ute_til = NULL, sperret = FALSE
         WHERE id = ?`,
        [passordHash, bekreftet ? 1 : 0, kontoId]
    );
    await aktiverRad(userId);
}

/**
 * Etter innlogging med SSO (v1.64): har kontoen et UBEKREFTET passord og er i bruk i en annen
 * organisasjon, fjernes passordet. SSO beviser at personen eier adressen; et ubekreftet passord
 * kan en admin ha satt eller sett, og skal ikke følge personen inn i flere organisasjoner.
 * Personen kan sette et nytt med «Glemt passord» (det blir da bekreftet). Svarer om noe ble fjernet.
 */
async function glemUbekreftetPassord(userId) {
    const [[rad]] = await pool.query(`${MED_KONTO} WHERE u.id = ?`, [userId]);
    if (!rad || !rad.konto_id || !rad.passord_hash || rad.konto_bekreftet || !(Number(rad.andre_aktive) > 0)) return false;
    await pool.query('UPDATE kontoer SET passord_hash = NULL WHERE id = ? AND bekreftet = FALSE', [rad.konto_id]);
    return true;
}

/** Aktiverer raden uten å røre kontoen (godtatt med passordet man har, eller via SSO). */
async function aktiverRad(userId) {
    await pool.query(
        `UPDATE users SET status = 'active', invite_token = NULL, invite_expires_at = NULL, lenke_kun_epost = FALSE WHERE id = ?`,
        [userId]
    );
}

async function aktiverViaSso(userId) {
    await kontoForRad(userId);
    await aktiverRad(userId);
}

/**
 * Endrer personen i organisasjonen. E-posten er kontoens nøkkel, så den har egne regler (v1.64):
 * en adresse som tilhører en ANNEN konto, kan ikke settes (da kunne en admin koble sin egen rad
 * til en annens konto), og en konto som brukes i flere organisasjoner, beholder adressen sin.
 * Svarer { ok } eller { feil: 'epostOpptatt' | 'epostDelt' }.
 */
/** De svakere tilgangene personen også er krysset av for (se src/tilganger.js). */
async function settEkstraTilganger(tenantId, id, ekstra) {
    await pool.query('UPDATE users SET ekstra_tilganger = ? WHERE tenant_id = ? AND id = ?', [ekstra.join(','), tenantId, id]);
}

// ---------- SSO-koblinger (v1.72, migrering 071) ----------

/** Raden en leverandørs faste id er koblet til i organisasjonen, med kontoens verdier som `finn`. */
async function finnVedSso(tenantId, leverandor, eksternId) {
    const [rader] = await pool.query(
        'SELECT user_id FROM user_sso_koblinger WHERE tenant_id = ? AND leverandor = ? AND ekstern_id = ?',
        [tenantId, leverandor, String(eksternId)]
    );
    return rader.length ? finn(tenantId, rader[0].user_id) : null;
}

/** Den faste id-en raden er koblet til hos leverandøren, eller null. */
async function ssoKobling(tenantId, userId, leverandor) {
    const [rader] = await pool.query('SELECT ekstern_id FROM user_sso_koblinger WHERE tenant_id = ? AND user_id = ? AND leverandor = ?', [tenantId, userId, leverandor]);
    return rader.length ? rader[0].ekstern_id : null;
}

/** Kobler raden til leverandørens faste id. Usann når id-en allerede er koblet til en annen rad (to samtidige). */
async function kobleSso(tenantId, userId, leverandor, eksternId) {
    const [res] = await pool.query(
        `INSERT IGNORE INTO user_sso_koblinger (user_id, tenant_id, leverandor, ekstern_id)
         SELECT id, tenant_id, ?, ? FROM users WHERE tenant_id = ? AND id = ?`,
        [leverandor, String(eksternId), tenantId, userId]
    );
    return res.affectedRows > 0;
}

/** Leverandørene hver rad i organisasjonen er koblet til: { userId: ['google', …] }. */
async function hentSsoKoblinger(tenantId) {
    const [rader] = await pool.query('SELECT user_id, leverandor FROM user_sso_koblinger WHERE tenant_id = ? ORDER BY leverandor', [tenantId]);
    const kart = {};
    for (const r of rader) (kart[r.user_id] = kart[r.user_id] || []).push(r.leverandor);
    return kart;
}

async function fjernSsoKoblinger(tenantId, userId) {
    await pool.query('DELETE FROM user_sso_koblinger WHERE tenant_id = ? AND user_id = ?', [tenantId, userId]);
}

async function oppdater(tenantId, id, { navn, epost, telefon, notat, rolle }) {
    const rad = await finn(tenantId, id);
    if (!rad) return { feil: 'finnes' };
    const ny = normEpost(epost);
    if (ny !== normEpost(rad.epost)) {
        const annen = await finnKontoVedEpost(ny);
        if (annen && annen.id !== rad.konto_id) return { feil: 'epostOpptatt' };
        if (rad.konto_id && Number(rad.andre_medlemskap) > 0) return { feil: 'epostDelt' };
        // Ny adresse: personen må bevise den på nytt før kontoen legges til andre steder.
        if (rad.konto_id && ny) await pool.query('UPDATE kontoer SET epost = ?, bekreftet = FALSE WHERE id = ?', [ny, rad.konto_id]);
        // Raden gjelder nå en annen adresse, og kanskje en annen person: koblingen til SSO-kontoen følger ikke med (v1.72).
        await fjernSsoKoblinger(tenantId, id);
    }
    await pool.query(
        'UPDATE users SET navn = ?, epost = ?, telefon = ?, notat = ?, rolle = ? WHERE tenant_id = ? AND id = ?',
        [navn, epost, telefon || null, notat || null, rolle || 'member', tenantId, id]
    );
    return { ok: true };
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
    if (!(await finnesITenant(tenantId, id))) return;
    const kontoId = await kontoForRad(id);
    if (!kontoId) return;
    // Admin kjenner passordet: kontoen er ikke bekreftet (se migrering 061).
    await pool.query(
        `UPDATE kontoer SET passord_hash = ?, bekreftet = FALSE, feilede_innlogginger = 0, laast_ute_til = NULL, sperret = FALSE
         WHERE id = ?`,
        [passordHash, kontoId]
    );
    await aktiverRad(id);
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

// ---------- Nøkkel for Stream Deck / Companion (v1.77, migrering 075) ----------
// Bare en hash lagres; nøkkelen vises én gang. Den hører til raden i én organisasjon, og hva den får gjøre, avgjøres av
// radens rolle og status ved HVER forespørsel (routes/api.js), som økten (revaliderBruker).

const hashApiNokkel = (nokkel) => crypto.createHash('sha256').update(String(nokkel)).digest('hex');

/** Lager (eller bytter) personens nøkkel. Svarer nøkkelen i klartekst, eller null hvis raden ikke finnes. */
async function lagApiNokkel(tenantId, userId) {
    const nokkel = crypto.randomBytes(32).toString('hex');
    const [res] = await pool.query(
        'UPDATE users SET api_nokkel_hash = ?, api_nokkel_laget = NOW(), api_nokkel_brukt = NULL WHERE tenant_id = ? AND id = ?',
        [hashApiNokkel(nokkel), tenantId, userId]
    );
    return res.affectedRows > 0 ? nokkel : null;
}

async function slettApiNokkel(tenantId, userId) {
    await pool.query(
        'UPDATE users SET api_nokkel_hash = NULL, api_nokkel_laget = NULL, api_nokkel_brukt = NULL WHERE tenant_id = ? AND id = ?',
        [tenantId, userId]
    );
}

/** Når nøkkelen ble laget og sist brukt (til «Min konto»), aldri selve hashen. */
async function apiNokkelInfo(tenantId, userId) {
    const [rader] = await pool.query(
        'SELECT api_nokkel_laget AS laget, api_nokkel_brukt AS brukt FROM users WHERE tenant_id = ? AND id = ? AND api_nokkel_hash IS NOT NULL',
        [tenantId, userId]
    );
    return rader[0] || null;
}

/** Eieren av nøkkelen i DENNE organisasjonen, bare en aktiv, synlig rad. */
async function finnVedApiNokkel(tenantId, nokkel) {
    if (typeof nokkel !== 'string' || !/^[a-f0-9]{64}$/.test(nokkel)) return null;
    const [rader] = await pool.query(
        `SELECT id, tenant_id, navn, rolle, sprak FROM users
          WHERE tenant_id = ? AND api_nokkel_hash = ? AND status = 'active' AND skjult = FALSE`,
        [tenantId, hashApiNokkel(nokkel)]
    );
    if (!rader[0]) return null;
    // «Sist brukt», høyst én skriving i minuttet: Companion spør hvert sekund.
    await pool.query(
        'UPDATE users SET api_nokkel_brukt = NOW() WHERE id = ? AND (api_nokkel_brukt IS NULL OR api_nokkel_brukt < NOW() - INTERVAL 1 MINUTE)',
        [rader[0].id]
    );
    return rader[0];
}

/**
 * Hvem eier denne nøkkelen — i DENNE organisasjonen, og bare hvis kontoen er
 * aktiv? En deaktivert eller slettet persons kalender slutter å oppdatere seg.
 */
async function finnVedKalenderNokkel(tenantId, nokkel) {
    if (!nokkel || typeof nokkel !== 'string' || nokkel.length > 64) return null;
    const [rader] = await pool.query(
        `${MED_KONTO} WHERE u.tenant_id = ? AND u.kalender_nokkel = ? AND u.status = 'active'`,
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

/** Intercom (v1.81): er personen med i gruppen «Basestasjoner»? Bare en aktiv rad teller. */
async function hentIntercomBase(tenantId, userId) {
    if (!userId) return false;
    const [[r]] = await pool.query(
        "SELECT intercom_base FROM users WHERE tenant_id = ? AND id = ? AND status = 'active'",
        [tenantId, userId]
    );
    return Boolean(r && r.intercom_base);
}

async function settIntercomBase(tenantId, id, paa) {
    await pool.query('UPDATE users SET intercom_base = ? WHERE tenant_id = ? AND id = ?', [paa ? 1 : 0, tenantId, id]);
}

/**
 * Kalenderkortet på forsiden (v1.84): når personens kalender sist hentet den personlige feeden. Skrives høyst én gang i døgnet
 * (kalendere henter ofte), og leses av forsiden: før første henting står kortet øverst.
 */
async function merkKalenderHentet(tenantId, userId) {
    await pool.query(
        `UPDATE users SET kalender_hentet = NOW()
          WHERE tenant_id = ? AND id = ? AND (kalender_hentet IS NULL OR kalender_hentet < NOW() - INTERVAL 1 DAY)`,
        [tenantId, userId]
    );
}

async function harHentetKalender(tenantId, userId) {
    const [[r]] = await pool.query('SELECT kalender_hentet FROM users WHERE tenant_id = ? AND id = ?', [tenantId, userId]);
    return !!(r && r.kalender_hentet);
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
// Tofaktor ligger på kontoen (v1.64): slås den på, gjelder den i alle personens organisasjoner.
async function kontoITenant(tenantId, userId) {
    return (await finnesITenant(tenantId, userId)) ? kontoForRad(userId) : null;
}

// Aktiv tofaktor må slås av gjennom den passordbeskyttede ruten først.
// Betingelsen i UPDATE beskytter også mot samtidige oppsettsforespørsler.
async function settTotpHemmelighet(tenantId, userId, kryptertHemmelighet) {
    const kontoId = await kontoITenant(tenantId, userId);
    if (!kontoId) return false;
    const [resultat] = await pool.query('UPDATE kontoer SET totp_hemmelighet = ?, totp_aktivert = FALSE WHERE id = ? AND totp_aktivert = FALSE', [kryptertHemmelighet, kontoId]);
    return resultat.affectedRows > 0;
}

async function aktiverTotp(tenantId, userId, reservekoderHash) {
    const kontoId = await kontoITenant(tenantId, userId);
    if (!kontoId) return;
    await pool.query('UPDATE kontoer SET totp_aktivert = TRUE, totp_reservekoder = ? WHERE id = ?', [reservekoderHash, kontoId]);
}

async function slaAvTotp(tenantId, userId) {
    const kontoId = await kontoITenant(tenantId, userId);
    if (!kontoId) return;
    await pool.query('UPDATE kontoer SET totp_aktivert = FALSE, totp_hemmelighet = NULL, totp_reservekoder = NULL WHERE id = ?', [kontoId]);
}

/** Brukes når en reservekode er brukt opp — den skal aldri kunne brukes igjen. */
async function settReservekoder(userId, reservekoderHash) {
    const kontoId = await kontoIdFor(userId);
    if (kontoId) await pool.query('UPDATE kontoer SET totp_reservekoder = ? WHERE id = ?', [reservekoderHash || null, kontoId]);
}

async function finnVedId(id) {
    const [rader] = await pool.query(`${MED_KONTO} WHERE u.id = ?`, [id]);
    return rader[0] || null;
}

// ---------- Sperre mot passordgjetting ----------

/**
 * Registrerer ETT mislykket forsøk og iverksetter sperre. Sperren ligger på kontoen (v1.64): den
 * som gjetter passordet via én organisasjon, er sperret i alle — det er kontoen som angripes.
 * `deaktiver` (for mange forsøk) gir `sperret`, som en admin (eller master) må låse opp.
 */
async function registrerFeiletInnlogging(userId, tilstand) {
    const kontoId = await kontoIdFor(userId);
    if (kontoId) await registrerFeiletKonto(kontoId, tilstand);
}

/** Det samme rett på kontoen (innloggingen på showflow.church, som ikke har noen rad ennå). */
async function registrerFeiletKonto(kontoId, tilstand) {
    if (tilstand.deaktiver) {
        await pool.query('UPDATE kontoer SET feilede_innlogginger = ?, laast_ute_til = NULL, sperret = TRUE WHERE id = ?', [tilstand.antall, kontoId]);
        return;
    }
    await pool.query('UPDATE kontoer SET feilede_innlogginger = ?, laast_ute_til = ? WHERE id = ?', [tilstand.antall, tilstand.laastUteTil, kontoId]);
}

/** Vellykket innlogging — nullstiller telleren. */
async function nullstillFeiledeInnlogginger(userId) {
    const kontoId = await kontoIdFor(userId);
    if (kontoId) await nullstillKonto(kontoId);
}

async function nullstillKonto(kontoId) {
    await pool.query('UPDATE kontoer SET feilede_innlogginger = 0, laast_ute_til = NULL WHERE id = ?', [kontoId]);
}

async function settReservekoderKonto(kontoId, reservekoderHash) {
    await pool.query('UPDATE kontoer SET totp_reservekoder = ? WHERE id = ?', [reservekoderHash || null, kontoId]);
}

/**
 * Admin låser opp en konto som ble sperret av gjettingssperren: teller, utestengelse og sperre
 * nullstilles på kontoen, og raden settes aktiv igjen.
 */
async function lasOpp(tenantId, id) {
    if (!(await finnesITenant(tenantId, id))) return;
    const kontoId = await kontoIdFor(id);
    if (kontoId) await pool.query('UPDATE kontoer SET feilede_innlogginger = 0, laast_ute_til = NULL, sperret = FALSE WHERE id = ?', [kontoId]);
    await pool.query("UPDATE users SET status = 'active' WHERE tenant_id = ? AND id = ?", [tenantId, id]);
}

/** Sletter personen i organisasjonen — og kontoen, hvis den ikke har noen rader igjen. */
async function slett(tenantId, id) {
    const kontoId = (await finnesITenant(tenantId, id)) ? await kontoIdFor(id) : null;
    await pool.query('DELETE FROM users WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    if (kontoId) await ryddKontoer({ bare: [kontoId] });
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
/**
 * Master-adminens egen rad i organisasjonen, hvis hen også er en person her (for eksempel designer
 * hos en kunde). Bare en aktiv, vanlig rad, og bare NØYAKTIG samme adresse: `users.epost` har vanlig
 * sortering, der kåri@x.no og kari@x.no er like, og en kundes admin skal ikke kunne gjøre
 * master-adminen til en annen rad.
 */
async function finnMasterAdminsEgenRad(tenantId, epost) {
    const e = normEpost(epost);
    if (!e) return null;
    const [rader] = await pool.query(
        "SELECT id, navn, epost, sprak, tema FROM users WHERE tenant_id = ? AND skjult = FALSE AND status = 'active' AND LOWER(epost) = ?",
        [tenantId, e]
    );
    return rader.find((r) => sammeEpost(r.epost, e)) || null;
}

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

// ---------- Gjester (v1.109, migrering 096) ----------

const GJEST_MAKS_NAVN = 255;

/** Navnet slik en gjest lagres: uten mellomrom rundt, kortet til kolonnens lengde (tegn, ikke UTF-16-enheter). */
function rensGjestNavn(navn) {
    const t = String(navn == null ? '' : navn).trim();
    return Array.from(t).slice(0, GJEST_MAKS_NAVN).join('').trim();
}

/**
 * En gjest: en person uten konto og uten e-post (status 'gjest', alltid rollen member). Finnes det en gjest med nøyaktig
 * samme navn (uten forskjell på store og små bokstaver), gis den i stedet (`ny: false`), så et dobbeltklikk aldri gir to.
 * Under en navngitt lås per organisasjon (på en egen tilkobling, sluppet før den går tilbake til poolen): ellers kunne to
 * samtidige begge ha sett at gjesten manglet. Tomt navn gir null.
 *
 * Sammenligningen gjøres i koden: `users.navn` har en sortering der «Åse» og «Ase» er like.
 */
async function opprettGjest(tenantId, navn) {
    const rent = rensGjestNavn(navn);
    if (!rent) return null;
    const laas = `teknikerkalender:gjest:${Number(tenantId)}`;
    const tilkobling = await pool.getConnection();
    try {
        const [[{ fikk }]] = await tilkobling.query('SELECT GET_LOCK(?, 5) AS fikk', [laas]);
        if (Number(fikk) !== 1) throw new Error('Fikk ikke låsen for gjester innen 5 s');
        try {
            const [like] = await tilkobling.query(
                "SELECT id, navn FROM users WHERE tenant_id = ? AND status = 'gjest' AND navn = ? ORDER BY id", [tenantId, rent]);
            const finnes = like.find((r) => r.navn.toLowerCase() === rent.toLowerCase());
            if (finnes) return { id: finnes.id, ny: false };
            const [resultat] = await tilkobling.query(
                "INSERT INTO users (tenant_id, navn, epost, rolle, status) VALUES (?, ?, NULL, 'member', 'gjest')", [tenantId, rent]);
            return { id: resultat.insertId, ny: true };
        } finally {
            await tilkobling.query('SELECT RELEASE_LOCK(?)', [laas]);
        }
    } finally {
        tilkobling.release();
    }
}

/** Nytt navn på en gjest (v1.109). Bare en rad som er gjest; tomt navn endrer ingenting. */
async function endreGjestNavn(tenantId, id, navn) {
    const rent = rensGjestNavn(navn);
    if (!rent) return false;
    const [r] = await pool.query("UPDATE users SET navn = ? WHERE tenant_id = ? AND id = ? AND status = 'gjest'", [rent, tenantId, id]);
    return r.affectedRows > 0;
}

/**
 * En gjest inviteres med e-post (v1.109): SAMME rad (id, møtene, historikken) blir invitert, med en lenke som
 * `opprettInvitasjon` og knyttet til kontoen for adressen. Betinget på at raden fortsatt er en gjest, så to samtidige
 * invitasjoner gir én. Gir tokenet, eller null når raden ikke (lenger) er en gjest.
 */
async function gjestTilInvitert(tenantId, id, epost) {
    const token = crypto.randomBytes(32).toString('hex');
    const utlopstid = new Date(Date.now() + INVITASJON_VARIGHET_MS);
    const kontoId = await sikreKonto(tenantId, epost);
    const [r] = await pool.query(
        `UPDATE users SET epost = ?, konto_id = ?, status = 'invited', invite_token = ?, invite_expires_at = ?, lenke_kun_epost = FALSE
          WHERE tenant_id = ? AND id = ? AND status = 'gjest'`,
        [epost, kontoId, token, utlopstid, tenantId, id]
    );
    return r.affectedRows > 0 ? token : null;
}

/**
 * En gjest med en bekreftet konto (eller master-adminen selv) blir aktiv med én gang (v1.109), som
 * `leggTilEksisterende` for en ny person. Betinget på at raden fortsatt er en gjest.
 */
async function gjestTilAktiv(tenantId, id, kontoId, epost) {
    const [r] = await pool.query(
        `UPDATE users SET epost = ?, konto_id = ?, status = 'active', invite_token = NULL, invite_expires_at = NULL
          WHERE tenant_id = ? AND id = ? AND status = 'gjest'`,
        [epost, kontoId, tenantId, id]
    );
    return r.affectedRows > 0;
}

module.exports = {
    lagApiNokkel, slettApiNokkel, apiNokkelInfo, finnVedApiNokkel,
    finnVedSso, ssoKobling, kobleSso, hentSsoKoblinger, fjernSsoKoblinger,
    finnKontoVedEpost, finnKonto, sikreKonto, kontoForRad, kontoIdFor, medlemskap, leggTilEksisterende,
    merkLenke, fjernPassordLenke, sjekkKontoPassord, ryddKontoer, aktiverRad, glemUbekreftetPassord, registrerFeiletKonto, nullstillKonto, settReservekoderKonto,
    hentEllerLagKalenderNokkel, byttKalenderNokkel, finnVedKalenderNokkel,
    settNavnPaaSkjultBruker,
    opprettGjest,
    endreGjestNavn,
    gjestTilInvitert,
    gjestTilAktiv,
    rensGjestNavn,
    hentAlle,
    finn,
    finnVedEpost,
    finnVedInviteToken,
    opprettInvitasjon,
    regenererInvitasjon,
    lagPassordLenke,
    settPassordOgAktiver,
    settPassordSomAdmin,
    hentGodkjennere,
    hentDesignTilgang,
    hentIntercomBase,
    settIntercomBase,
    merkKalenderHentet,
    harHentetKalender,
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
    settEkstraTilganger,
    settStatus,
    slett,
    hentVanligeRoller,
    settVanligeRoller,
    finnEllerOpprettMasterAdminBruker,
    finnMasterAdminsEgenRad,
    sammeEpost,
};
