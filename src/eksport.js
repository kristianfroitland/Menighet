const { pool } = require('./db');

/**
 * Eksport av en organisasjons data som CSV.
 *
 * Finnes av to grunner: kunden skal kunne ta med seg dataene sine hvis de
 * slutter, og GDPR gir dem rett til å få dem utlevert i et maskinlesbart
 * format. CSV framfor JSON fordi mottakeren som regel vil åpne det i Excel.
 *
 * Private notater er BEVISST utelatt. De er personlige for hver enkelt, ikke
 * organisasjonens data, og en admin skal ikke kunne laste dem ned.
 */

/**
 * RFC 4180: doble anførselstegn dobles, og felt med skilletegn siteres.
 *
 * Og ingen formler (v1.62): Excel og LibreOffice regner ut en celle som begynner med
 * = + - @ (eller tab/linjeskift), også fra en CSV. Et sangnavn eller personnavn som
 * «=HYPERLINK(…)» ble da en lenke i admins regneark. En apostrof foran gjør det til tekst.
 * Rene tall («-5», «12») står urørt.
 */
function felt(verdi) {
    if (verdi === null || verdi === undefined) return '';
    let s = String(verdi);
    if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+([.,]\d+)?$/.test(s)) s = "'" + s;
    return /[",\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function tilCsv(rader, kolonner) {
    const linjer = [kolonner.map(felt).join(';')];
    for (const r of rader) {
        linjer.push(kolonner.map((k) => felt(r[k])).join(';'));
    }
    // BOM foran: uten den viser Excel på Windows «Ã¸» i stedet for «ø».
    // Semikolon som skilletegn av samme grunn — norsk Excel forventer det.
    return '﻿' + linjer.join('\r\n') + '\r\n';
}

async function personer(tenantId) {
    const [rader] = await pool.query(
        `SELECT navn, epost, telefon, rolle, ekstra_tilganger, status, notat, opprettet
         FROM users WHERE tenant_id = ? AND skjult = FALSE ORDER BY navn`,
        [tenantId]
    );
    return tilCsv(rader, ['navn', 'epost', 'telefon', 'rolle', 'ekstra_tilganger', 'status', 'notat', 'opprettet']);
}

async function moter(tenantId) {
    const [rader] = await pool.query(
        `SELECT m.dato, m.tid, m.tittel, m.notat,
                CASE WHEN m.kalender_avlyst THEN 'ja' ELSE 'nei' END AS avlyst,
                (SELECT COUNT(*) FROM kjoreplan_items k WHERE k.meeting_id = m.id AND k.er_ovelse = FALSE) AS antall_punkter,
                m.ovelse_dato, m.ovelse_tid
         FROM meetings m WHERE m.tenant_id = ? ORDER BY m.dato, m.tid`,
        [tenantId]
    );
    return tilCsv(rader, ['dato', 'tid', 'tittel', 'notat', 'avlyst', 'antall_punkter', 'ovelse_dato', 'ovelse_tid']);
}

async function bemanning(tenantId) {
    const [rader] = await pool.query(
        `SELECT m.dato, m.tid, m.tittel AS mote, r.navn AS rolle, u.navn AS person,
                u.epost, td.svar, td.svar_notat
         FROM tildelinger td
         JOIN meetings m ON m.id = td.meeting_id
         JOIN staffing_roles r ON r.id = td.role_id
         JOIN users u ON u.id = td.user_id
         WHERE m.tenant_id = ? ORDER BY m.dato, r.rekkefolge, u.navn`,
        [tenantId]
    );
    return tilCsv(rader, ['dato', 'tid', 'mote', 'rolle', 'person', 'epost', 'svar', 'svar_notat']);
}

async function kjoreplaner(tenantId) {
    const [rader] = await pool.query(
        `SELECT m.dato, m.tittel AS mote, k.rekkefolge, k.tittel AS punkt, k.type,
                k.varighet_min, k.notat, CASE WHEN k.er_ovelse THEN 'ja' ELSE 'nei' END AS ovelse
         FROM kjoreplan_items k
         JOIN meetings m ON m.id = k.meeting_id
         WHERE m.tenant_id = ? ORDER BY m.dato, k.rekkefolge`,
        [tenantId]
    );
    return tilCsv(rader, ['dato', 'mote', 'rekkefolge', 'punkt', 'type', 'varighet_min', 'notat', 'ovelse']);
}

/**
 * Besøkstall, én rad per møte og kategori.
 *
 * Lang form («tidy data») framfor én kolonne per kategori: kategoriene er
 * menighetens egne og kan endres over tid, så et fast kolonnesett ville
 * betydd at fila endret form når noen la til en kategori. Den pivoterte
 * versjonen finnes på /admin-besok/rapport.csv for dem som vil ha den.
 */
async function besokstall(tenantId) {
    const [rader] = await pool.query(
        `SELECT m.dato, m.tid, m.tittel, k.navn AS kategori, b.antall
           FROM besokstall b
           JOIN meetings m ON m.id = b.meeting_id
           JOIN besok_kategorier k ON k.id = b.kategori_id
          WHERE m.tenant_id = ?
          ORDER BY m.dato, m.tid, k.rekkefolge, k.id`,
        [tenantId]
    );
    return tilCsv(rader, ['dato', 'tid', 'tittel', 'kategori', 'antall']);
}

const TYPER = {
    personer: { lag: personer, filnavn: 'personer' },
    moter: { lag: moter, filnavn: 'moter' },
    bemanning: { lag: bemanning, filnavn: 'bemanning' },
    kjoreplaner: { lag: kjoreplaner, filnavn: 'kjoreplaner' },
    besokstall: { lag: besokstall, filnavn: 'besokstall' },
};

module.exports = { TYPER, tilCsv, felt };
