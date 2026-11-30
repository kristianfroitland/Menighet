const { pool } = require('../db');

/**
 * Sangbiblioteket — gjenbrukbare sanger per organisasjon.
 *
 * En sang eier sine egne akkordark og øvingsspor (se kjoreplan_vedlegg.sang_id),
 * slik at de lastes opp ÉN gang og følger med hver gang sangen settes opp på et
 * møte. Kjøreplanpunktet peker til sangen med `sang_id` og kan overstyre
 * toneart/tempo/taktart for akkurat det møtet.
 *
 * Alt er tenant-scopet via sanger.tenant_id, og tenantId er alltid første
 * argument — samme konvensjon som resten av repo-laget.
 */

function normaliser(felt, maksLengde) {
    const verdi = (felt || '').trim();
    return verdi ? verdi.slice(0, maksLengde) : null;
}

/** Tempo er et tall, ikke tekst — samme grenser som kjøreplanpunktene bruker. */
function normaliserTempo(tempoBpm) {
    const tall = parseInt(tempoBpm, 10);
    if (!Number.isInteger(tall) || tall <= 0 || tall > 400) return null;
    return tall;
}

function tilFelter(data) {
    return [
        (data.tittel || '').trim().slice(0, 255),
        normaliser(data.artist, 255),
        normaliser(data.ccliNummer, 32),
        normaliser(data.standardToneart, 20),
        normaliserTempo(data.standardTempoBpm),
        normaliser(data.standardTaktart, 10),
        typeof data.chordproTekst === 'string' && data.chordproTekst.trim() ? data.chordproTekst : null,
        normaliser(data.notat, 65535),
    ];
}

/**
 * Hele biblioteket, med bruksstatistikk per sang.
 *
 * «Sist brukt» og «antall ganger» kommer fra kjøreplanpunktene som peker hit —
 * derfor er det ingen teller å holde oppdatert noe sted, tallet kan ikke bli
 * feil. Arkiverte sanger tas med kun når `inkluderArkiverte` er satt, slik at
 * en sang menigheten har lagt bort ikke fyller opp søket i møteredigeringen.
 */
async function hentAlle(tenantId, { inkluderArkiverte = false, sok = '' } = {}) {
    const betingelser = ['s.tenant_id = ?'];
    const parametre = [tenantId];

    if (!inkluderArkiverte) betingelser.push('s.arkivert = FALSE');

    const sokeTekst = (sok || '').trim();
    if (sokeTekst) {
        betingelser.push('(s.tittel LIKE ? OR s.artist LIKE ?)');
        // LIKE-jokertegn i brukerens egen tekst escapes, ellers ville en
        // søketekst med % matchet alt.
        const monster = `%${sokeTekst.replace(/[\\%_]/g, (t) => '\\' + t)}%`;
        parametre.push(monster, monster);
    }

    const [rader] = await pool.query(
        `SELECT s.*,
                (SELECT COUNT(*) FROM kjoreplan_vedlegg v WHERE v.sang_id = s.id) AS antallVedlegg,
                (SELECT COUNT(*) FROM kjoreplan_items k WHERE k.sang_id = s.id AND k.er_ovelse = FALSE) AS antallGanger,
                (SELECT MAX(m.dato) FROM kjoreplan_items k
                   JOIN meetings m ON m.id = k.meeting_id
                  WHERE k.sang_id = s.id AND k.er_ovelse = FALSE) AS sistBrukt
           FROM sanger s
          WHERE ${betingelser.join(' AND ')}
          ORDER BY s.tittel`,
        parametre
    );
    return rader;
}

async function finn(tenantId, id) {
    const [rader] = await pool.query('SELECT * FROM sanger WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    return rader[0] || null;
}

/** { id: sang } for et helt sett sang-id-er i ett kall — brukt når en kjøreplan lastes. */
async function hentForIder(tenantId, ider) {
    const unike = [...new Set((ider || []).filter(Boolean))];
    if (unike.length === 0) return {};
    const [rader] = await pool.query('SELECT * FROM sanger WHERE tenant_id = ? AND id IN (?)', [tenantId, unike]);
    const kart = {};
    for (const r of rader) kart[r.id] = r;
    return kart;
}

async function opprett(tenantId, data, opprettetAv) {
    const [res] = await pool.query(
        `INSERT INTO sanger (tenant_id, tittel, artist, ccli_nummer, standard_toneart,
                             standard_tempo_bpm, standard_taktart, chordpro_tekst, notat, opprettet_av)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [tenantId, ...tilFelter(data), opprettetAv || null]
    );
    return res.insertId;
}

/** Gir true når noe faktisk ble endret (skrive-API-et svarer «uendret» ellers). */
async function oppdater(tenantId, id, data) {
    const [res] = await pool.query(
        `UPDATE sanger SET tittel = ?, artist = ?, ccli_nummer = ?, standard_toneart = ?,
                           standard_tempo_bpm = ?, standard_taktart = ?, chordpro_tekst = ?, notat = ?
         WHERE tenant_id = ? AND id = ?`,
        [...tilFelter(data), tenantId, id]
    );
    return res.changedRows > 0;
}

/** En rad fra databasen som data til `oppdater`, så en endring av ett felt beholder resten (skrive-API-et, v1.98). */
function somData(rad) {
    return {
        tittel: rad.tittel, artist: rad.artist, ccliNummer: rad.ccli_nummer, standardToneart: rad.standard_toneart,
        standardTempoBpm: rad.standard_tempo_bpm, standardTaktart: rad.standard_taktart, chordproTekst: rad.chordpro_tekst, notat: rad.notat,
    };
}

/** Hele biblioteket uten tekstene, til å finne igjen sanger i skrive-API-ets synkronisering (v1.98). */
async function hentForSynk(tenantId) {
    const [rader] = await pool.query(
        'SELECT id, tittel, ccli_nummer, arkivert FROM sanger WHERE tenant_id = ? ORDER BY id', [tenantId]);
    return rader;
}

/**
 * Kjører `fn` med en lås på organisasjonens sangbibliotek (MariaDB GET_LOCK, så den gjelder alle prosessene). Uten den
 * kunne to synkroniseringer samtidig begge ha laget den samme sangen. Låsen hører til tilkoblingen og slippes før den går
 * tilbake til poolen. Gir null når låsen ikke kom innen 10 sekunder.
 */
async function medSynkLaas(tenantId, fn) {
    const tilkobling = await pool.getConnection();
    const navn = `showflow:sangsynk:${Number(tenantId)}`;
    try {
        const [[{ fikk }]] = await tilkobling.query('SELECT GET_LOCK(?, 10) AS fikk', [navn]);
        if (fikk !== 1) return null;
        try {
            return await fn();
        } finally {
            await tilkobling.query('SELECT RELEASE_LOCK(?)', [navn]);
        }
    } finally {
        tilkobling.release();
    }
}

async function settArkivert(tenantId, id, arkivert) {
    await pool.query('UPDATE sanger SET arkivert = ? WHERE tenant_id = ? AND id = ?', [!!arkivert, tenantId, id]);
}

/**
 * Sletter en sang for godt. Kjøreplanpunkter som pekte hit beholdes med
 * tittelen sin som fritekst (FK er ON DELETE SET NULL) — historiske møter skal
 * aldri endre seg fordi noen ryddet i biblioteket. Vedleggene til sangen
 * forsvinner derimot (ON DELETE CASCADE); kallstedet må slette filene fra disk
 * FØR dette kalles, ellers blir de liggende foreldreløse.
 */
async function slett(tenantId, id) {
    await pool.query('DELETE FROM sanger WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}

/** Hvilke møter sangen har vært brukt på — nyeste først. */
async function hentHistorikk(tenantId, id, grense = 25) {
    const [rader] = await pool.query(
        `SELECT m.id, m.dato, m.tittel, k.toneart
           FROM kjoreplan_items k
           JOIN meetings m ON m.id = k.meeting_id
          WHERE k.sang_id = ? AND m.tenant_id = ? AND k.er_ovelse = FALSE
          ORDER BY m.dato DESC
          LIMIT ?`,
        [id, tenantId, grense]
    );
    return rader;
}

/**
 * Bruksrapport for en periode — grunnlaget for CCLI-rapportering.
 *
 * Datoene hentes som egne rader og grupperes i JS i stedet for med
 * GROUP_CONCAT: den har en standardgrense på 1024 tegn, og en sang brukt
 * ofte nok gjennom et år ville fått datolisten stille avkortet. En rapport
 * som mangler data uten å si fra er verre enn ingen rapport.
 */
async function hentBruksrapport(tenantId, fraDato, tilDato) {
    const [rader] = await pool.query(
        `SELECT s.id, s.tittel, s.artist, s.ccli_nummer, m.dato
           FROM kjoreplan_items k
           JOIN meetings m ON m.id = k.meeting_id
           JOIN sanger s ON s.id = k.sang_id
          WHERE m.tenant_id = ? AND m.dato >= ? AND m.dato <= ? AND k.er_ovelse = FALSE
          ORDER BY s.tittel, m.dato`,
        [tenantId, fraDato, tilDato]
    );

    const perSang = new Map();
    for (const r of rader) {
        if (!perSang.has(r.id)) {
            perSang.set(r.id, {
                id: r.id, tittel: r.tittel, artist: r.artist || '',
                ccliNummer: r.ccli_nummer || '', antall: 0, datoer: [],
            });
        }
        const s = perSang.get(r.id);
        s.antall++;
        s.datoer.push(r.dato instanceof Date ? r.dato.toISOString().slice(0, 10) : String(r.dato).slice(0, 10));
    }

    // Sanger som er sunget uten å være koblet til biblioteket kan ikke
    // rapporteres — de har verken CCLI-nummer eller forfatter. Antallet
    // returneres slik at rapporten kan si fra i stedet for å late som den
    // er komplett.
    const [[{ ukoblede }]] = await pool.query(
        `SELECT COUNT(*) AS ukoblede
           FROM kjoreplan_items k
           JOIN meetings m ON m.id = k.meeting_id
          WHERE m.tenant_id = ? AND m.dato >= ? AND m.dato <= ?
            AND k.type = 'sang' AND k.sang_id IS NULL AND k.er_ovelse = FALSE`,
        [tenantId, fraDato, tilDato]
    );

    const linjer = [...perSang.values()].sort((a, b) => b.antall - a.antall || a.tittel.localeCompare(b.tittel, 'nb'));
    return { linjer, ukoblede: Number(ukoblede) || 0 };
}

module.exports = { hentAlle, finn, hentForIder, opprett, oppdater, somData, hentForSynk, medSynkLaas, settArkivert, slett, hentHistorikk, hentBruksrapport };
