const { pool } = require('../db');

/**
 * Designbestillinger (migrering 048).
 *
 * To regler går igjen i hele denne filen, begge hentet fra chatten
 * (repos/samtaler.js):
 *
 * 1. `tenantId` først, som i alle andre repos.
 * 2. **Tilgangen ligger i spørringen, ikke i kallstedet.** En bestilling er
 *    synlig for bestilleren og for designerne — ingen andre, heller ikke en
 *    admin som ikke selv er merket som designer. Derfor finnes det ingen
 *    «hent bestilling uten bruker»-funksjon her å komme til å kalle ved et
 *    uhell: alle lesinger tar en `bruker` og filtrerer på den.
 *
 * `bruker` er alltid `{ id, erDesigner }`, og `erDesigner` MÅ komme fra
 * databasen (res.locals.designTilgang), aldri fra sesjonskaken — en admin
 * kan ha tatt tilgangen fra noen etter at de logget inn.
 */

// Validert her og ikke som ENUM i databasen: en ny type skal kunne legges til
// uten en skjemaendring. Rekkefølgen er rekkefølgen i nedtrekket.
const TYPER = ['plakat', 'sosiale_medier', 'lysbilde', 'trykksak', 'video', 'annet'];
const STATUSER = ['ny', 'pagar', 'levert', 'avbrutt'];

const MAKS_TITTEL = 200;
const MAKS_BESKRIVELSE = 5000;
const MAKS_KOMMENTAR = 4000;
// Hvor mange ferdige bestillinger listen viser før «vis alle».
const FERDIGE_I_LISTEN = 30;

function renTekst(verdi, maks) {
    return String(verdi === undefined || verdi === null ? '' : verdi).trim().slice(0, maks);
}

/** «YYYY-MM-DD» hvis det er en ekte dato, ellers null. `2026-02-31` er ikke det. */
function gyldigDato(verdi) {
    const s = String(verdi || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const d = new Date(s + 'T00:00:00Z');
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
}

// Hele bestillingen med det visningen trenger. `effektiv_frist` er fristen
// bestilleren oppga, ellers møtets dato — å koble til et møte gir altså en
// frist uten at noen må fylle den ut.
const VALG = `
    SELECT b.*,
           u.navn AS bestiller_navn,
           m.dato AS mote_dato, m.tittel AS mote_tittel,
           COALESCE(b.frist, m.dato) AS effektiv_frist
      FROM design_bestillinger b
      LEFT JOIN users u ON u.id = b.bestilt_av AND u.tenant_id = b.tenant_id
      LEFT JOIN meetings m ON m.id = b.meeting_id AND m.tenant_id = b.tenant_id`;

// Tilgangsvilkåret, brukt i alle lesespørringer. `bestilt_av = ?` er falskt
// når bestilt_av er NULL (slettet bruker), så en foreldreløs bestilling ses
// bare av designerne.
const SYNLIG = '(b.bestilt_av = ? OR ?)';

function gyldigBruker(bruker) {
    return Boolean(bruker && Number.isInteger(Number(bruker.id)) && Number(bruker.id) > 0);
}

function tilId(verdi) {
    const n = Number(verdi);
    return Number.isInteger(n) && n > 0 ? n : null;
}

/** Bestillingen slik DENNE brukeren får se den, eller null. */
async function finnForBruker(tenantId, id, bruker) {
    const bestillingId = tilId(id);
    if (!bestillingId || !gyldigBruker(bruker)) return null;
    const [rader] = await pool.query(
        `${VALG} WHERE b.tenant_id = ? AND b.id = ? AND ${SYNLIG}`,
        [tenantId, bestillingId, bruker.id, bruker.erDesigner ? 1 : 0]
    );
    return rader[0] || null;
}

/**
 * Listen på /design. Åpne bestillinger først (nærmeste frist øverst, de uten
 * frist sist), så de ferdige — nyeste først, begrenset med mindre `alle`.
 */
async function hentListe(tenantId, bruker, { alle = false } = {}) {
    if (!gyldigBruker(bruker)) return { apne: [], ferdige: [], harFlere: false };
    const parametre = [tenantId, bruker.id, bruker.erDesigner ? 1 : 0];

    const [apne] = await pool.query(
        `${VALG}
          WHERE b.tenant_id = ? AND ${SYNLIG} AND b.status IN ('ny','pagar')
          ORDER BY COALESCE(b.frist, m.dato) IS NULL, COALESCE(b.frist, m.dato), b.opprettet`,
        parametre
    );
    // Henter én rad for mye for å vite om det finnes flere, uten et eget
    // COUNT-kall.
    const [ferdigeRader] = await pool.query(
        `${VALG}
          WHERE b.tenant_id = ? AND ${SYNLIG} AND b.status IN ('levert','avbrutt')
          ORDER BY b.endret DESC, b.id DESC
          ${alle ? '' : 'LIMIT ' + (FERDIGE_I_LISTEN + 1)}`,
        parametre
    );
    const harFlere = !alle && ferdigeRader.length > FERDIGE_I_LISTEN;
    return { apne, ferdige: harFlere ? ferdigeRader.slice(0, FERDIGE_I_LISTEN) : ferdigeRader, harFlere };
}

/** Bestillingene til ett møte som denne brukeren får se. */
async function hentForMote(tenantId, meetingId, bruker) {
    const moteId = tilId(meetingId);
    if (!moteId || !gyldigBruker(bruker)) return [];
    const [rader] = await pool.query(
        `${VALG} WHERE b.tenant_id = ? AND b.meeting_id = ? AND ${SYNLIG} ORDER BY b.opprettet`,
        [tenantId, moteId, bruker.id, bruker.erDesigner ? 1 : 0]
    );
    return rader;
}

/**
 * Møtene bestillingsskjemaet kan knyttes til: de neste, og de siste to ukene.
 * En egen lett spørring i stedet for meetings.hentAlle(), som henter hele
 * kjøreplanen og bemanningen for hvert møte — helt unødvendig for et nedtrekk.
 *
 * `inkluderId` tar med møtet en eksisterende bestilling allerede er koblet til,
 * selv om det har passert, slik at nedtrekket ikke stille bytter det ut.
 */
async function hentMoteValg(tenantId, inkluderId) {
    const [rader] = await pool.query(
        `SELECT id, dato, tid, tittel FROM meetings
          WHERE tenant_id = ? AND (dato >= DATE_SUB(CURDATE(), INTERVAL 14 DAY) OR id = ?)
          ORDER BY dato, tid LIMIT 150`,
        [tenantId, tilId(inkluderId) || 0]
    );
    return rader;
}

/** Antall bestillinger som ikke er startet ennå — tallet på menypunktet for designerne. */
async function antallNye(tenantId) {
    const [[rad]] = await pool.query(
        "SELECT COUNT(*) AS antall FROM design_bestillinger WHERE tenant_id = ? AND status = 'ny'",
        [tenantId]
    );
    return rad.antall;
}

// «Nylig levert» teller de siste to ukene. En teller for ALT som noen gang er
// levert blir et stadig større tall uten mening for den som ser på det.
const NYLIG_DAGER = 14;

/**
 * Tallene på kortet på forsiden: hva som venter, pågår, nylig er levert og er
 * forsinket — bare blant bestillinger DENNE brukeren får se (samme vilkår som
 * alle andre lesinger). En bestiller ser altså sine egne, en designer alle.
 *
 * `idag` sendes inn av kallstedet («YYYY-MM-DD», lokal tid) i stedet for at
 * databasen bruker CURDATE(): forsinket-merket på forsiden skal si det samme
 * som merket i listen, som regnes ut i appen.
 */
async function hentSammendrag(tenantId, bruker, idag) {
    const tomt = { ny: 0, pagar: 0, levertNylig: 0, forsinket: 0 };
    if (!gyldigBruker(bruker)) return tomt;
    const [[rad]] = await pool.query(
        `SELECT SUM(b.status = 'ny') AS ny,
                SUM(b.status = 'pagar') AS pagar,
                SUM(b.status = 'levert' AND b.endret >= DATE_SUB(NOW(), INTERVAL ${NYLIG_DAGER} DAY)) AS levert_nylig,
                SUM(b.status IN ('ny','pagar') AND COALESCE(b.frist, m.dato) < ?) AS forsinket
           FROM design_bestillinger b
           LEFT JOIN meetings m ON m.id = b.meeting_id AND m.tenant_id = b.tenant_id
          WHERE b.tenant_id = ? AND ${SYNLIG}`,
        [gyldigDato(idag) || '1000-01-01', tenantId, bruker.id, bruker.erDesigner ? 1 : 0]
    );
    // SUM over ingen rader er NULL, og MariaDB gir tallene som tekst.
    return {
        ny: Number(rad.ny) || 0,
        pagar: Number(rad.pagar) || 0,
        levertNylig: Number(rad.levert_nylig) || 0,
        forsinket: Number(rad.forsinket) || 0,
    };
}

/** Møtet, hvis det finnes i DENNE organisasjonen — ellers null. */
async function gyldigMote(tenantId, meetingId) {
    const id = tilId(meetingId);
    if (!id) return null;
    const [rader] = await pool.query(
        'SELECT id FROM meetings WHERE tenant_id = ? AND id = ?', [tenantId, id]
    );
    return rader.length > 0 ? id : null;
}

/** Felles rensing av skjemafeltene for opprett og oppdater. */
async function rensFelter(tenantId, { meetingId, type, tittel, beskrivelse, frist }) {
    return {
        meetingId: await gyldigMote(tenantId, meetingId),
        type: TYPER.includes(type) ? type : 'annet',
        tittel: renTekst(tittel, MAKS_TITTEL),
        beskrivelse: renTekst(beskrivelse, MAKS_BESKRIVELSE) || null,
        frist: gyldigDato(frist),
    };
}

/** Oppretter en bestilling og returnerer id-en, eller null hvis tittelen mangler. */
async function opprett(tenantId, { bestiltAv, ...skjema }) {
    const f = await rensFelter(tenantId, skjema);
    if (!f.tittel) return null;
    const [res] = await pool.query(
        `INSERT INTO design_bestillinger
           (tenant_id, bestilt_av, meeting_id, type, tittel, beskrivelse, frist)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [tenantId, bestiltAv, f.meetingId, f.type, f.tittel, f.beskrivelse, f.frist]
    );
    return res.insertId;
}

/**
 * Endrer ordlyden på en bestilling. Bare mens den er åpen — en levert eller
 * avbrutt bestilling er et arkiv, ikke noe man skriver om i ettertid. Vilkåret
 * ligger i UPDATE-en så to samtidige handlinger ikke kan snike seg forbi det.
 */
async function oppdater(tenantId, id, skjema) {
    const f = await rensFelter(tenantId, skjema);
    if (!f.tittel) return false;
    const [res] = await pool.query(
        `UPDATE design_bestillinger
            SET meeting_id = ?, type = ?, tittel = ?, beskrivelse = ?, frist = ?
          WHERE tenant_id = ? AND id = ? AND status IN ('ny','pagar')`,
        [f.meetingId, f.type, f.tittel, f.beskrivelse, f.frist, tenantId, id]
    );
    return res.affectedRows > 0;
}

/**
 * Flytter en bestilling fra én av `fra`-statusene til `til`. Returnerer false
 * hvis den IKKE sto i en av dem.
 *
 * Forhåndsvilkåret sjekkes i selve UPDATE-en, ikke ved å lese først: trykker
 * bestilleren «avbryt» i det designeren trykker «lever», skal nøyaktig én av
 * dem vinne, og den andre skal få vite det — ikke at begge lyktes og
 * bestillingen endte i en tilstand ingen ba om.
 */
async function settStatus(tenantId, id, fra, til) {
    if (!STATUSER.includes(til)) return false;
    const [res] = await pool.query(
        'UPDATE design_bestillinger SET status = ? WHERE tenant_id = ? AND id = ? AND status IN (?)',
        [til, tenantId, id, fra]
    );
    return res.affectedRows > 0;
}

/** Sletter hele bestillingen. Returnerer filene som lå på den, så kallstedet kan rydde disken. */
async function slett(tenantId, id) {
    const filer = await hentFiler(tenantId, id);
    await pool.query('DELETE FROM design_bestillinger WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    return filer;
}

// ---------- Tråden ----------

async function leggTilKommentar(tenantId, bestillingId, userId, tekst, hendelse) {
    const ren = renTekst(tekst, MAKS_KOMMENTAR);
    if (!ren && !hendelse) return null;
    const [res] = await pool.query(
        `INSERT INTO design_kommentarer (tenant_id, bestilling_id, user_id, hendelse, tekst)
         VALUES (?, ?, ?, ?, ?)`,
        [tenantId, bestillingId, userId || null, hendelse || null, ren || null]
    );
    return res.insertId;
}

async function hentTrad(tenantId, bestillingId) {
    const [rader] = await pool.query(
        `SELECT k.*, u.navn AS forfatter_navn
           FROM design_kommentarer k
           LEFT JOIN users u ON u.id = k.user_id AND u.tenant_id = k.tenant_id
          WHERE k.tenant_id = ? AND k.bestilling_id = ?
          ORDER BY k.id`,
        [tenantId, bestillingId]
    );
    return rader;
}

// ---------- Filer ----------

async function leggTilFil(tenantId, { bestillingId, rolle, opprinneligNavn, lagretFilnavn, mimetype, storrelseBytes, lastetOppAv }) {
    const [res] = await pool.query(
        `INSERT INTO design_filer
           (tenant_id, bestilling_id, rolle, opprinnelig_navn, lagret_filnavn, mimetype, storrelse_bytes, lastet_opp_av)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [tenantId, bestillingId, rolle === 'levert' ? 'levert' : 'referanse',
            String(opprinneligNavn).slice(0, 255), lagretFilnavn, mimetype, storrelseBytes, lastetOppAv || null]
    );
    return res.insertId;
}

async function hentFiler(tenantId, bestillingId) {
    const [rader] = await pool.query(
        'SELECT * FROM design_filer WHERE tenant_id = ? AND bestilling_id = ? ORDER BY rolle, id',
        [tenantId, bestillingId]
    );
    return rader;
}

/** Filen, bare hvis den hører til DENNE bestillingen — en fil-id alene er ikke nok. */
async function finnFil(tenantId, bestillingId, filId) {
    const id = tilId(filId);
    if (!id) return null;
    const [rader] = await pool.query(
        'SELECT * FROM design_filer WHERE tenant_id = ? AND bestilling_id = ? AND id = ?',
        [tenantId, bestillingId, id]
    );
    return rader[0] || null;
}

async function slettFil(tenantId, bestillingId, filId) {
    await pool.query(
        'DELETE FROM design_filer WHERE tenant_id = ? AND bestilling_id = ? AND id = ?',
        [tenantId, bestillingId, filId]
    );
}

// ---------- Hva får denne brukeren gjøre? ----------

/**
 * Handlingene brukeren har lov til på en bestilling. Én ren funksjon, brukt
 * både av rutene (som håndhever) og malene (som viser knappene) — to
 * kopier av samme regel kommer før eller siden i utakt, og da tilbyr siden en
 * knapp serveren så avviser, eller skjuler en serveren ville godtatt.
 *
 * `b` må komme fra finnForBruker(), altså at brukeren allerede har lov til å SE
 * den. Reglene under handler bare om hva de kan GJØRE.
 */
function hva(b, bruker) {
    const erBestiller = b.bestilt_av !== null && b.bestilt_av !== undefined
        && Number(b.bestilt_av) === Number(bruker.id);
    const erDesigner = Boolean(bruker.erDesigner);
    const apen = b.status === 'ny' || b.status === 'pagar';
    return {
        erBestiller,
        erDesigner,
        kanRedigere: erBestiller && apen,
        kanLeggeVedFiler: erBestiller && apen,
        // «Start» er et eget steg, ikke bare «lever»: bestilleren ser at noen
        // faktisk har tatt oppdraget, og hvem.
        kanStarte: erDesigner && b.status === 'ny',
        // Også på en allerede levert bestilling: en glemt fil skal kunne legges
        // til uten å åpne den på nytt. Statusen røres da ikke (se /lever).
        kanLevere: erDesigner && (apen || b.status === 'levert'),
        kanAvbryte: (erBestiller || erDesigner) && apen,
        kanApneIgjen: (erBestiller || erDesigner) && b.status === 'avbrutt',
        // Kun bestilleren ber om endring: det er bestilleren som avgjør om
        // leveransen er bra nok.
        kanBeOmEndring: erBestiller && b.status === 'levert',
        kanKommentere: erBestiller || erDesigner,
        kanSlette: erDesigner,
    };
}

/**
 * Kan brukeren fjerne akkurat denne filen? Designeren kan rydde i alt; en
 * bestiller kan trekke tilbake sitt EGET referansemateriale så lenge
 * bestillingen er åpen, men aldri røre en levert fil.
 */
function kanSletteFil(fil, b, bruker) {
    const rettigheter = hva(b, bruker);
    if (rettigheter.erDesigner) return true;
    return rettigheter.erBestiller && rettigheter.kanLeggeVedFiler
        && fil.rolle === 'referanse' && Number(fil.lastet_opp_av) === Number(bruker.id);
}

module.exports = {
    TYPER, STATUSER, FERDIGE_I_LISTEN, MAKS_TITTEL, MAKS_BESKRIVELSE, MAKS_KOMMENTAR,
    gyldigDato,
    finnForBruker, hentListe, hentForMote, hentMoteValg, hentSammendrag, antallNye, NYLIG_DAGER,
    opprett, oppdater, settStatus, slett,
    leggTilKommentar, hentTrad,
    leggTilFil, hentFiler, finnFil, slettFil,
    hva, kanSletteFil,
};
