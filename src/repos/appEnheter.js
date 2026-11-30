/**
 * «Logg inn med Showflow» for Lys (v1.99, migrering 092). All SQL for innloggingene og maskinene bor her.
 *
 * Flyten (som innlogging på en TV): Lys ber om en innlogging (`startInnlogging`) og får en hemmelig ENHETSKODE (bare den
 * vet Lys) og en kort BRUKERKODE som står i Lys og på godkjenningssiden. Personen åpner siden i nettleseren, logger inn
 * med kontoen, sjekker at koden er den samme og godkjenner for én organisasjon (`godkjenn`). Lys spør med enhetskoden til
 * den er godkjent, og henter da en nøkkel ÉN gang (`hentNokkel`): maskinen lages først da, så nøkkelen aldri står i
 * klartekst i databasen.
 *
 * Fire ting å vite:
 *  1. Kodene lagres som sha256 (enhetskoden) og i klartekst (brukerkoden: den er kort, gyldig i `GYLDIG_MIN` minutter og
 *     bare til å se på). Godkjenning og henting er betingede UPDATE-er, så to samtidige gir én maskin.
 *  2. `finnVedNokkel` leser personen og organisasjonen ved hver forespørsel: deaktivert, skjult eller en annen
 *     organisasjon gir null. Rollen sjekker kallstedet (src/routes/apiApp.js).
 *  3. Maskinene slettes med personen og organisasjonen (CASCADE).
 *  4. `ryddUtlopte({ bare })`: vilkårene står i spørringen, og `bare` avgrenser i testene (lærdommen 13. okt).
 */
const crypto = require('crypto');
const { pool } = require('../db');

const GYLDIG_MIN = 10;
// Uten tegn som ligner hverandre (0/O, 1/I/L, 5/S, 2/Z, 8/B).
const ALFABET = 'ACDEFGHJKMNPQRTUVWXY34679';
const hash = (verdi) => crypto.createHash('sha256').update(String(verdi)).digest('hex');
const NOKKEL_FORMAT = /^lys_[A-Za-z0-9_-]{43}$/;
const ENHETSKODE_FORMAT = /^[A-Za-z0-9_-]{43}$/;

function lagBrukerkode() {
    const bytes = crypto.randomBytes(8);
    return [...bytes].map((b) => ALFABET[b % ALFABET.length]).join('');
}

/** Brukerkoden slik den skrives inn: store bokstaver, uten bindestrek og mellomrom. Ugyldig = null. */
function rensBrukerkode(raa) {
    const kode = String(raa || '').toUpperCase().replace(/[\s-]/g, '');
    return kode.length === 8 && [...kode].every((c) => ALFABET.includes(c)) ? kode : null;
}

const visBrukerkode = (kode) => `${kode.slice(0, 4)}-${kode.slice(4)}`;

/** Ny innlogging. Gir { brukerkode, enhetskode } i klartekst (eneste gang enhetskoden finnes i klartekst). */
async function startInnlogging({ navn, plattform, versjon }) {
    for (let forsok = 0; forsok < 5; forsok++) {
        const brukerkode = lagBrukerkode();
        const enhetskode = crypto.randomBytes(32).toString('base64url');
        try {
            await pool.query(
                `INSERT INTO app_innlogginger (enhetskode_hash, brukerkode, navn, plattform, versjon, utloper)
                 VALUES (?, ?, ?, ?, ?, NOW() + INTERVAL ? MINUTE)`,
                [hash(enhetskode), brukerkode, navn, plattform, versjon, GYLDIG_MIN]
            );
            return { brukerkode, enhetskode };
        } catch (e) {
            // En brukerkode som finnes fra før (sjelden): ny kode.
            if (e.code !== 'ER_DUP_ENTRY') throw e;
        }
    }
    throw new Error('Fant ingen ledig brukerkode');
}

/** En innlogging som venter og ikke er utløpt, til godkjenningssiden. */
async function finnVentende(brukerkode) {
    const kode = rensBrukerkode(brukerkode);
    if (!kode) return null;
    const [[rad]] = await pool.query(
        "SELECT id, brukerkode, navn, plattform, versjon FROM app_innlogginger WHERE brukerkode = ? AND status = 'venter' AND utloper > NOW()",
        [kode]
    );
    return rad || null;
}

/** Godkjent for én person i én organisasjon. Betinget: gir true bare for en som ventet og ikke var utløpt. */
async function godkjenn(brukerkode, tenantId, userId) {
    const [res] = await pool.query(
        `UPDATE app_innlogginger SET status = 'godkjent', tenant_id = ?, user_id = ?
          WHERE brukerkode = ? AND status = 'venter' AND utloper > NOW()`,
        [tenantId, userId, rensBrukerkode(brukerkode)]
    );
    return res.affectedRows > 0;
}

async function avvis(brukerkode) {
    const [res] = await pool.query(
        "UPDATE app_innlogginger SET status = 'avvist' WHERE brukerkode = ? AND status = 'venter'", [rensBrukerkode(brukerkode)]);
    return res.affectedRows > 0;
}

/**
 * Lys spør med enhetskoden. Gir { status: 'venter' }, { status: 'avvist' }, { status: 'ugyldig' } (ukjent, utløpt eller
 * allerede hentet), eller { status: 'klar', nokkel, enhetId, tenantId, userId } én gang.
 */
async function hentNokkel(enhetskode) {
    if (typeof enhetskode !== 'string' || !ENHETSKODE_FORMAT.test(enhetskode)) return { status: 'ugyldig' };
    const [[rad]] = await pool.query(
        'SELECT id, status, tenant_id, user_id, navn, plattform, versjon, utloper > NOW() AS gyldig FROM app_innlogginger WHERE enhetskode_hash = ?',
        [hash(enhetskode)]
    );
    if (!rad || !rad.gyldig || rad.status === 'hentet') return { status: 'ugyldig' };
    if (rad.status === 'venter' || rad.status === 'avvist') return { status: rad.status };
    // Godkjent: bare den første som kommer hit, lager maskinen.
    const [res] = await pool.query("UPDATE app_innlogginger SET status = 'hentet' WHERE id = ? AND status = 'godkjent'", [rad.id]);
    if (res.affectedRows === 0) return { status: 'ugyldig' };
    const nokkel = 'lys_' + crypto.randomBytes(32).toString('base64url');
    const [ny] = await pool.query(
        'INSERT INTO app_enheter (tenant_id, user_id, navn, plattform, versjon, token_hash) VALUES (?, ?, ?, ?, ?, ?)',
        [rad.tenant_id, rad.user_id, rad.navn, rad.plattform, rad.versjon, hash(nokkel)]
    );
    return { status: 'klar', nokkel, enhetId: ny.insertId, tenantId: rad.tenant_id, userId: rad.user_id, navn: rad.navn };
}

/**
 * Maskinen og personen bak nøkkelen, i DENNE organisasjonen, bare når personen er aktiv og ikke skjult. «Sist brukt»
 * skrives høyst én gang i minuttet; versjonen Lys sender, lagres når den er ny.
 */
async function finnVedNokkel(tenantId, nokkel, versjon = null) {
    if (typeof nokkel !== 'string' || !NOKKEL_FORMAT.test(nokkel)) return null;
    const [[rad]] = await pool.query(
        `SELECT e.id AS enhetId, e.navn AS enhetNavn, e.versjon, u.id AS userId, u.navn, u.rolle, u.sprak
           FROM app_enheter e JOIN users u ON u.id = e.user_id
          WHERE e.tenant_id = ? AND e.token_hash = ? AND u.tenant_id = e.tenant_id AND u.status = 'active' AND u.skjult = FALSE`,
        [tenantId, hash(nokkel)]
    );
    if (!rad) return null;
    await pool.query(
        `UPDATE app_enheter SET sist_brukt = NOW(), versjon = COALESCE(?, versjon)
          WHERE id = ? AND (sist_brukt IS NULL OR sist_brukt < NOW() - INTERVAL 1 MINUTE OR NOT (versjon <=> COALESCE(?, versjon)))`,
        [versjon, rad.enhetId, versjon]
    );
    return rad;
}

/** Personens egne maskiner (Min konto). */
async function hentForBruker(tenantId, userId) {
    const [rader] = await pool.query(
        'SELECT id, navn, plattform, versjon, laget, sist_brukt FROM app_enheter WHERE tenant_id = ? AND user_id = ? ORDER BY laget DESC, id DESC',
        [tenantId, userId]
    );
    return rader;
}

/** Kobler fra en av personens egne maskiner. Gir navnet (til aktivitetsloggen), eller null når den ikke var personens. */
async function slett(tenantId, userId, id) {
    const [[rad]] = await pool.query('SELECT navn FROM app_enheter WHERE tenant_id = ? AND user_id = ? AND id = ?', [tenantId, userId, id]);
    if (!rad) return null;
    await pool.query('DELETE FROM app_enheter WHERE tenant_id = ? AND user_id = ? AND id = ?', [tenantId, userId, id]);
    return rad.navn;
}

/** Innlogginger som gikk ut for over et døgn siden. `bare` (id-er) bare i testene. */
async function ryddUtlopte({ bare } = {}) {
    if (bare !== undefined && bare.length === 0) return 0;
    const [res] = await pool.query(
        `DELETE FROM app_innlogginger WHERE utloper < NOW() - INTERVAL 1 DAY${bare ? ' AND id IN (?)' : ''}`, bare ? [bare] : []);
    return res.affectedRows;
}

module.exports = {
    GYLDIG_MIN, rensBrukerkode, visBrukerkode, startInnlogging, finnVentende, godkjenn, avvis, hentNokkel, finnVedNokkel,
    hentForBruker, slett, ryddUtlopte,
};
