/**
 * Intercom (v1.81): kanalene. Selve sanntidsdelen (hvem lytter og snakker på hva) står i src/intercom.js, i minnet.
 *
 * Kanalene slettes ekte: ingenting annet peker på dem. En som står og lytter på en kanal som slettes, mister den med
 * én gang (`intercom.oppdaterKanaler`, kalt fra ruten).
 */
const { pool } = require('../db');
const { iDag } = require('../helpers');

const MAKS_KANALER = 16;
const MAKS_NAVN = 40;

function rensNavn(navn) {
    return String(navn || '').replace(/\s+/g, ' ').trim().slice(0, MAKS_NAVN);
}

const tilKanal = (r) => ({
    id: r.id, navn: r.navn, rekkefolge: r.rekkefolge, tilgang: r.tilgang === 'medlemmer' ? 'medlemmer' : 'alle', moteId: r.meeting_id || null,
});

/**
 * Kanalene i intercomen nå: de faste, og (v1.93) kanalene på et møte som er i dag eller har øvelsen i dag (norsk dato). Møtets
 * kanaler står først: på en slik dag er det dem det gjelder. Alt som kobler folk til kanaler (sentralbordet, sidene,
 * basestasjonen), bruker denne; Innstillinger → Intercom-kanaler viser bare de faste (`hentFasteKanaler`).
 */
async function hentKanaler(tenantId, idag = iDag()) {
    const [rader] = await pool.query(
        `SELECT k.id, k.navn, k.rekkefolge, k.tilgang, k.meeting_id FROM intercom_kanaler k LEFT JOIN meetings m ON m.id = k.meeting_id
          WHERE k.tenant_id = ? AND (k.meeting_id IS NULL OR m.dato = ? OR m.ovelse_dato = ?)
          ORDER BY k.meeting_id IS NULL, k.meeting_id, k.rekkefolge, k.id`,
        [tenantId, idag, idag]
    );
    return rader.map(tilKanal);
}

/** De faste kanalene (Innstillinger → Intercom-kanaler), uten møtenes. */
async function hentFasteKanaler(tenantId) {
    const [rader] = await pool.query(
        'SELECT id, navn, rekkefolge, tilgang, meeting_id FROM intercom_kanaler WHERE tenant_id = ? AND meeting_id IS NULL ORDER BY rekkefolge, id',
        [tenantId]
    );
    return rader.map(tilKanal);
}

/**
 * Tilgang per kanal (v1.83): de som er lagt til, per kanal. Map kanalId -> Map userId -> varsle (bool). Bare aktive,
 * ikke skjulte personer i organisasjonen.
 */
async function hentMedlemmer(tenantId) {
    const [rader] = await pool.query(
        `SELECT m.kanal_id, m.user_id, m.varsle FROM intercom_medlemmer m
           JOIN intercom_kanaler k ON k.id = m.kanal_id
           JOIN users u ON u.id = m.user_id
          WHERE k.tenant_id = ? AND u.tenant_id = k.tenant_id AND u.status = 'active'`,
        [tenantId]
    );
    const kart = new Map();
    for (const r of rader) {
        if (!kart.has(r.kanal_id)) kart.set(r.kanal_id, new Map());
        kart.get(r.kanal_id).set(r.user_id, !!r.varsle);
    }
    return kart;
}

/** Rollene hver kanal har (v1.92): Map kanalId -> [roleId]. Til skjemaet. */
async function hentKanalRoller(tenantId) {
    const [rader] = await pool.query(
        `SELECT kr.kanal_id, kr.role_id FROM intercom_kanal_roller kr JOIN intercom_kanaler k ON k.id = kr.kanal_id
          WHERE k.tenant_id = ? ORDER BY kr.role_id`,
        [tenantId]
    );
    const kart = new Map();
    for (const r of rader) {
        if (!kart.has(r.kanal_id)) kart.set(r.kanal_id, []);
        kart.get(r.kanal_id).push(r.role_id);
    }
    return kart;
}

/**
 * Hvem som får bruke en kanal på grunn av en rolle (v1.92): Map kanalId -> Set userId. Rollen som vanlig rolle, eller
 * rollen på et møte (eller en øvelse) i dag, norsk dato, når personen ikke har takket nei. Bare aktive, ikke skjulte personer.
 * «I dag» endrer seg, og det gjør bemanningen: intercomen leser dette på nytt hvert minutt (src/intercom.js#sjekkAlle).
 */
async function hentRolletilgang(tenantId, idag = iDag()) {
    const [rader] = await pool.query(
        `SELECT DISTINCT kr.kanal_id, u.id AS user_id
           FROM intercom_kanal_roller kr
           JOIN intercom_kanaler k ON k.id = kr.kanal_id
           JOIN users u ON u.tenant_id = k.tenant_id
          WHERE k.tenant_id = ? AND k.meeting_id IS NULL AND u.status = 'active' AND u.skjult = FALSE
            AND (EXISTS (SELECT 1 FROM user_vanlige_roller v WHERE v.user_id = u.id AND v.role_id = kr.role_id)
              OR EXISTS (SELECT 1 FROM tildelinger t JOIN meetings m ON m.id = t.meeting_id
                          WHERE t.user_id = u.id AND t.role_id = kr.role_id AND m.tenant_id = k.tenant_id
                            AND (m.dato = ? OR m.ovelse_dato = ?) AND t.svar <> 'avslatt'))`,
        [tenantId, idag, idag]
    );
    // Kanalene på et møte (v1.93): de som står på møtet og ikke har takket nei, i en av kanalens roller, eller alle på møtet når
    // kanalen ikke har roller. Bare møter som er i dag eller har øvelsen i dag (de andre er ikke i intercomen uansett).
    const [paMote] = await pool.query(
        `SELECT DISTINCT k.id AS kanal_id, t.user_id
           FROM intercom_kanaler k
           JOIN meetings m ON m.id = k.meeting_id
           JOIN tildelinger t ON t.meeting_id = m.id
           JOIN users u ON u.id = t.user_id
          WHERE k.tenant_id = ? AND m.tenant_id = k.tenant_id AND (m.dato = ? OR m.ovelse_dato = ?) AND t.svar <> 'avslatt'
            AND u.tenant_id = k.tenant_id AND u.status = 'active' AND u.skjult = FALSE
            AND (NOT EXISTS (SELECT 1 FROM intercom_kanal_roller kr WHERE kr.kanal_id = k.id)
                 OR EXISTS (SELECT 1 FROM intercom_kanal_roller kr WHERE kr.kanal_id = k.id AND kr.role_id = t.role_id))`,
        [tenantId, idag, idag]
    );
    const kart = new Map();
    for (const r of [...rader, ...paMote]) {
        if (!kart.has(r.kanal_id)) kart.set(r.kanal_id, new Set());
        kart.get(r.kanal_id).add(r.user_id);
    }
    return kart;
}

/**
 * Regelen for hvem som får bruke en kanal (v1.83), ÉN plass: admin alltid, ellers «alle»-kanaler, kanaler personen er
 * lagt til i, og (v1.92) kanaler med en rolle personen har (`roller`, fra hentRolletilgang). Basestasjonen (admin eller
 * gruppen «Basestasjoner») kobler sammen alle kanalene og får alle.
 */
function harTilgang(kanal, medlemmer, userId, { admin = false, base = false, roller = null } = {}) {
    if (admin || base || kanal.tilgang !== 'medlemmer') return true;
    const m = medlemmer.get(kanal.id);
    if (m && m.has(userId)) return true;
    const r = roller && roller.get(kanal.id);
    return !!r && r.has(userId);
}

/** Kanalene personen får bruke, med `medlem` (lagt til) og `varsle` (sitt eget valg). Til sidene. */
async function kanalerFor(tenantId, userId, { admin = false, base = false } = {}) {
    const [kanaler, medlemmer, roller] = await Promise.all([hentKanaler(tenantId), hentMedlemmer(tenantId), hentRolletilgang(tenantId)]);
    return kanaler
        .filter((k) => harTilgang(k, medlemmer, userId, { admin, base, roller }))
        .map((k) => {
            const m = medlemmer.get(k.id);
            return { ...k, medlem: !!m && m.has(userId), varsle: !!m && m.get(userId) === true };
        });
}

/**
 * Hvem som er lagt til i kanalen, og om bare de får bruke den. Bare personer i organisasjonen tas med. `rolleIder` (v1.92):
 * kanalens roller, bare organisasjonens egne (ikke et møtes). `undefined` = rør dem ikke (skjemaet viste dem ikke).
 */
async function settTilgang(tenantId, kanalId, { tilgang, userIder, rolleIder }) {
    const [[kanal]] = await pool.query('SELECT id FROM intercom_kanaler WHERE tenant_id = ? AND id = ? AND meeting_id IS NULL', [tenantId, kanalId]);
    if (!kanal) return false;
    await pool.query('UPDATE intercom_kanaler SET tilgang = ? WHERE id = ?', [tilgang === 'medlemmer' ? 'medlemmer' : 'alle', kanal.id]);
    const onsket = [...new Set((userIder || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    const [gyldige] = onsket.length
        ? await pool.query('SELECT id FROM users WHERE tenant_id = ? AND id IN (?) AND skjult = FALSE', [tenantId, onsket])
        : [[]];
    const ider = gyldige.map((r) => r.id);
    // De som allerede er med, beholder sitt eget valg om varsel.
    if (ider.length) await pool.query('DELETE FROM intercom_medlemmer WHERE kanal_id = ? AND user_id NOT IN (?)', [kanal.id, ider]);
    else await pool.query('DELETE FROM intercom_medlemmer WHERE kanal_id = ?', [kanal.id]);
    for (const id of ider) await pool.query('INSERT IGNORE INTO intercom_medlemmer (kanal_id, user_id) VALUES (?, ?)', [kanal.id, id]);
    if (rolleIder !== undefined) {
        const onsketRoller = [...new Set((rolleIder || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
        const [roller] = onsketRoller.length
            ? await pool.query('SELECT id FROM staffing_roles WHERE tenant_id = ? AND id IN (?) AND meeting_id IS NULL', [tenantId, onsketRoller])
            : [[]];
        await pool.query('DELETE FROM intercom_kanal_roller WHERE kanal_id = ?', [kanal.id]);
        for (const r of roller) await pool.query('INSERT INTO intercom_kanal_roller (kanal_id, role_id) VALUES (?, ?)', [kanal.id, r.id]);
    }
    return true;
}

/** Personens eget valg om varsel på en kanal de er lagt til i. Gir false når de ikke er lagt til. */
async function settVarsle(tenantId, kanalId, userId, varsle) {
    const [res] = await pool.query(
        `UPDATE intercom_medlemmer m JOIN intercom_kanaler k ON k.id = m.kanal_id SET m.varsle = ?
          WHERE k.tenant_id = ? AND m.kanal_id = ? AND m.user_id = ?`,
        [varsle ? 1 : 0, tenantId, kanalId, userId]
    );
    return res.affectedRows > 0;
}

/** Personene i organisasjonen (id og navn), til tilgangsskjemaet og «Direkte». Aktive og ikke skjulte. */
async function hentPersonerIOrg(tenantId) {
    const [rader] = await pool.query(
        "SELECT id, navn FROM users WHERE tenant_id = ? AND status = 'active' AND skjult = FALSE ORDER BY navn", [tenantId]);
    return rader.map((r) => ({ id: r.id, navn: r.navn }));
}

/** Gir id-en, null ved tomt navn, eller 'fullt' når organisasjonen har MAKS_KANALER. */
async function opprettKanal(tenantId, navn) {
    const rent = rensNavn(navn);
    if (!rent) return null;
    const [[{ antall, storste }]] = await pool.query(
        'SELECT COUNT(*) AS antall, COALESCE(MAX(rekkefolge), -1) AS storste FROM intercom_kanaler WHERE tenant_id = ? AND meeting_id IS NULL',
        [tenantId]
    );
    if (Number(antall) >= MAKS_KANALER) return 'fullt';
    const [res] = await pool.query(
        'INSERT INTO intercom_kanaler (tenant_id, navn, rekkefolge) VALUES (?, ?, ?)',
        [tenantId, rent, Number(storste) + 1]
    );
    return res.insertId;
}

async function endreKanal(tenantId, id, navn) {
    const rent = rensNavn(navn);
    if (!rent) return false;
    const [res] = await pool.query('UPDATE intercom_kanaler SET navn = ? WHERE tenant_id = ? AND id = ? AND meeting_id IS NULL', [rent, tenantId, id]);
    return res.affectedRows > 0;
}

async function slettKanal(tenantId, id) {
    const [res] = await pool.query('DELETE FROM intercom_kanaler WHERE tenant_id = ? AND id = ? AND meeting_id IS NULL', [tenantId, id]);
    return res.affectedRows > 0;
}

// ---------- Kanalene på et møte (v1.93) ----------

const MAKS_MOTEKANALER = 8;

/** Møtets kanaler med rollene de har: [{ id, navn, roller: [roleId] }]. */
async function hentMoteKanaler(tenantId, moteId) {
    const [rader] = await pool.query(
        'SELECT id, navn FROM intercom_kanaler WHERE tenant_id = ? AND meeting_id = ? ORDER BY rekkefolge, id', [tenantId, moteId]);
    if (!rader.length) return [];
    const [roller] = await pool.query('SELECT kanal_id, role_id FROM intercom_kanal_roller WHERE kanal_id IN (?) ORDER BY role_id', [rader.map((r) => r.id)]);
    return rader.map((r) => ({ id: r.id, navn: r.navn, roller: roller.filter((x) => x.kanal_id === r.id).map((x) => x.role_id) }));
}

/** Gir id-en, null ved tomt navn eller et møte som ikke er organisasjonens, eller 'fullt' (MAKS_MOTEKANALER). */
async function opprettMoteKanal(tenantId, moteId, navn) {
    const rent = rensNavn(navn);
    if (!rent) return null;
    const [[mote]] = await pool.query('SELECT id FROM meetings WHERE tenant_id = ? AND id = ?', [tenantId, moteId]);
    if (!mote) return null;
    const [[{ antall, storste }]] = await pool.query(
        'SELECT COUNT(*) AS antall, COALESCE(MAX(rekkefolge), -1) AS storste FROM intercom_kanaler WHERE tenant_id = ? AND meeting_id = ?', [tenantId, mote.id]);
    if (Number(antall) >= MAKS_MOTEKANALER) return 'fullt';
    const [res] = await pool.query(
        "INSERT INTO intercom_kanaler (tenant_id, navn, rekkefolge, tilgang, meeting_id) VALUES (?, ?, ?, 'medlemmer', ?)",
        [tenantId, rent, Number(storste) + 1, mote.id]
    );
    return res.insertId;
}

/**
 * Navnet og rollene på en av møtets kanaler. Rollene må gjelde møtet (organisasjonens, eller møtets egne). Ingen roller = alle
 * som står på møtet. Gir false når kanalen ikke er møtets, eller navnet er tomt.
 */
async function lagreMoteKanal(tenantId, moteId, kanalId, { navn, rolleIder }) {
    const rent = rensNavn(navn);
    if (!rent) return false;
    const [res] = await pool.query('UPDATE intercom_kanaler SET navn = ? WHERE tenant_id = ? AND meeting_id = ? AND id = ?', [rent, tenantId, moteId, kanalId]);
    if (res.affectedRows === 0) return false;
    const onsket = [...new Set((rolleIder || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    const [roller] = onsket.length
        ? await pool.query('SELECT id FROM staffing_roles WHERE tenant_id = ? AND id IN (?) AND (meeting_id IS NULL OR meeting_id = ?)', [tenantId, onsket, moteId])
        : [[]];
    await pool.query('DELETE FROM intercom_kanal_roller WHERE kanal_id = ?', [Number(kanalId)]);
    for (const r of roller) await pool.query('INSERT INTO intercom_kanal_roller (kanal_id, role_id) VALUES (?, ?)', [Number(kanalId), r.id]);
    return true;
}

async function slettMoteKanal(tenantId, moteId, kanalId) {
    const [res] = await pool.query('DELETE FROM intercom_kanaler WHERE tenant_id = ? AND meeting_id = ? AND id = ?', [tenantId, moteId, kanalId]);
    return res.affectedRows > 0;
}

async function flyttKanal(tenantId, id, retning) {
    const alle = await hentFasteKanaler(tenantId);
    const i = alle.findIndex((k) => k.id === Number(id));
    const j = retning === 'opp' ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= alle.length) return false;
    // Nummererer hele lista på nytt: to kanaler med lik rekkefølge (laget samtidig) kunne ellers ikke byttes.
    [alle[i], alle[j]] = [alle[j], alle[i]];
    for (let n = 0; n < alle.length; n++) {
        await pool.query('UPDATE intercom_kanaler SET rekkefolge = ? WHERE tenant_id = ? AND id = ?', [n, tenantId, alle[n].id]);
    }
    return true;
}

/**
 * Til den periodiske sjekken av dem som er koblet til (intercom, og fra 1.83.1 live og chat i src/ws.js): navn, status,
 * rolle og basetilgang, for de oppgitte personene i
 * én organisasjon. Personer som ikke finnes (slettet), står ikke i kartet.
 */
async function hentPersoner(tenantId, brukerIder) {
    if (!brukerIder.length) return new Map();
    const [rader] = await pool.query(
        'SELECT id, navn, rolle, status, intercom_base, ekstra_tilganger FROM users WHERE tenant_id = ? AND id IN (?)',
        [tenantId, brukerIder]
    );
    return new Map(rader.map((r) => [r.id, r]));
}

/** Organisasjonene som fortsatt kan bruke intercomen: aktive, og ikke en prøveperiode som er ute. */
async function hentOrganisasjoner(tenantIder) {
    if (!tenantIder.length) return new Map();
    const [rader] = await pool.query(
        `SELECT id, status, (prove_utloper IS NOT NULL AND prove_utloper <= NOW()) AS prove_ute
           FROM tenants WHERE id IN (?)`,
        [tenantIder]
    );
    return new Map(rader.map((r) => [r.id, { aktiv: r.status === 'active', proveUte: !!Number(r.prove_ute) }]));
}

// ---------- Basestasjonens oppsett (v1.86) ----------

const MAKS_BASER = 8;
const MAKS_PORTER = 8;

/**
 * Portene i et basestasjonsoppsett, renset: bare kjente felt, tall innenfor grensene, og bare organisasjonens egne
 * kanaler (en kanal som er slettet eller hører til en annen organisasjon, blir 0 = ikke i bruk). Brukes både når
 * oppsettet lagres og når det leses, så det nettleseren får, alltid har samme form. Gir null uten porter.
 *
 * `inn`/`ut` er nettleserens id for lydkortet (gjelder bare den nettleseren), og `innNavn`/`utNavn` navnet på det:
 * på en annen maskin finner basestasjonen kortet igjen på navnet (public/intercom/base.js#avstem).
 */
function rensPorter(porter, kanalIder) {
    if (!Array.isArray(porter) || !porter.length) return null;
    const tall = (v, min, maks, std) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(maks, Math.max(min, Math.round(n))) : std;
    };
    const tekst = (v, maks) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maks);
    const bryter = (v, std) => (typeof v === 'boolean' ? v : std);
    return porter.slice(0, MAKS_PORTER).map((r) => {
        const p = r && typeof r === 'object' ? r : {};
        const kanal = Number(p.kanal);
        return {
            kanal: kanalIder.has(kanal) ? kanal : 0,
            inn: tekst(p.inn, 128), innNavn: tekst(p.innNavn, 120), innKanal: tall(p.innKanal, 1, 8, 1),
            ut: tekst(p.ut, 128), utNavn: tekst(p.utNavn, 120), utKanal: tall(p.utKanal, 1, 8, 1),
            send: bryter(p.send, true), motta: bryter(p.motta, true), demp: bryter(p.demp, true),
            terskel: tall(p.terskel, -80, -10, -45), forsterkning: tall(p.forsterkning, 0, 400, 100), volum: tall(p.volum, 0, 150, 100),
        };
    });
}

/** Organisasjonens lagrede oppsett: `[{ id, navn, porter }]`, etter navn. Et oppsett som ikke kan leses, hoppes over. */
async function hentBaser(tenantId) {
    const [[rader], kanaler] = await Promise.all([
        pool.query('SELECT id, navn, oppsett FROM intercom_basestasjoner WHERE tenant_id = ? ORDER BY navn, id', [tenantId]),
        hentKanaler(tenantId),
    ]);
    const ider = new Set(kanaler.map((k) => k.id));
    const ut = [];
    for (const r of rader) {
        let porter = null;
        try { porter = rensPorter(JSON.parse(r.oppsett), ider); } catch (e) { /* ødelagt rad */ }
        if (porter) ut.push({ id: r.id, navn: r.navn, porter });
    }
    return ut;
}

/**
 * Lagrer et oppsett under et navn. Finnes navnet, erstattes det (den unike nøkkelen på organisasjon og navn).
 * Gir `{ id }`, eller 'navn' (tomt navn), 'porter' (ingen porter) eller 'fullt' (MAKS_BASER, og navnet er nytt).
 */
async function lagreBase(tenantId, navn, porter) {
    const rent = rensNavn(navn);
    if (!rent) return 'navn';
    const kanaler = await hentKanaler(tenantId);
    const rene = rensPorter(porter, new Set(kanaler.map((k) => k.id)));
    if (!rene) return 'porter';
    const [[finnes]] = await pool.query('SELECT id FROM intercom_basestasjoner WHERE tenant_id = ? AND navn = ?', [tenantId, rent]);
    if (!finnes) {
        const [[{ antall }]] = await pool.query('SELECT COUNT(*) AS antall FROM intercom_basestasjoner WHERE tenant_id = ?', [tenantId]);
        if (Number(antall) >= MAKS_BASER) return 'fullt';
    }
    await pool.query(
        `INSERT INTO intercom_basestasjoner (tenant_id, navn, oppsett) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE navn = VALUES(navn), oppsett = VALUES(oppsett)`,
        [tenantId, rent, JSON.stringify(rene)]
    );
    const [[rad]] = await pool.query('SELECT id FROM intercom_basestasjoner WHERE tenant_id = ? AND navn = ?', [tenantId, rent]);
    return { id: rad.id };
}

async function slettBase(tenantId, id) {
    const [res] = await pool.query('DELETE FROM intercom_basestasjoner WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    return res.affectedRows > 0;
}

module.exports = { MAKS_KANALER, MAKS_MOTEKANALER, MAKS_NAVN, rensNavn, hentKanaler, hentFasteKanaler, hentMoteKanaler, opprettMoteKanal, lagreMoteKanal, slettMoteKanal, hentMedlemmer, hentKanalRoller, hentRolletilgang, harTilgang, kanalerFor, settTilgang, settVarsle, hentPersonerIOrg, opprettKanal, endreKanal, slettKanal, flyttKanal, hentPersoner, hentOrganisasjoner,
    MAKS_BASER, MAKS_PORTER, rensPorter, hentBaser, lagreBase, slettBase };
