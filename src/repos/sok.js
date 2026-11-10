const { pool } = require('../db');
const { likeMonster } = require('../sok');

/**
 * Søk i én organisasjon. Hvert ord må treffe (et sted), og alt går gjennom
 * møtets/personens/sangens egen tenant_id — ingen spørring kan nå en annen
 * organisasjon.
 *
 * Bare det alle innloggede allerede kan se, søkes i: møtenes tittel,
 * beskrivelse, møteplan og bemanning, personenes NAVN (aldri e-post eller
 * telefon — da kunne et medlem ha funnet ut om en adresse finnes), og
 * sangbiblioteket. Ikke chat, personlige notater, designbestillinger eller meny.
 */

/**
 * Møter, `retning` 'kommende' (nærmeste først) eller 'tidligere' (nyeste
 * først). Returnerer høyst `grense` + 1 rader, så kallstedet vet om det finnes
 * flere.
 */
/**
 * `medUtkast`: også kjøreplaner som ikke er publisert (v1.82). Bare for møteredigerere; for andre treffer et søk aldri et
 * punkt i et utkast, og punktene vises ikke.
 */
async function moter(tenantId, { ord, dato }, { idag, retning, grense = 30, medUtkast = false }) {
    if (ord.length === 0 && !dato) return [];
    const vilkar = ['m.tenant_id = ?', retning === 'kommende' ? 'm.dato >= ?' : 'm.dato < ?'];
    const verdier = [tenantId, idag];
    for (const o of ord) {
        const l = likeMonster(o);
        vilkar.push(`(m.tittel LIKE ? OR m.notat LIKE ?
            OR (${medUtkast ? 'TRUE' : 'm.plan_publisert'} AND EXISTS (SELECT 1 FROM kjoreplan_items k LEFT JOIN sanger s ON s.id = k.sang_id
                        WHERE k.meeting_id = m.id AND (k.tittel LIKE ? OR k.notat LIKE ? OR s.tittel LIKE ? OR s.artist LIKE ?)))
            OR EXISTS (SELECT 1 FROM tildelinger t JOIN users u ON u.id = t.user_id JOIN staffing_roles r ON r.id = t.role_id
                        WHERE t.meeting_id = m.id AND (u.navn LIKE ? OR r.navn LIKE ?)))`);
        verdier.push(l, l, l, l, l, l, l, l);
    }
    if (dato && dato.aar) { vilkar.push('YEAR(m.dato) = ?'); verdier.push(dato.aar); }
    if (dato && dato.maaned) { vilkar.push('MONTH(m.dato) = ?'); verdier.push(dato.maaned); }
    if (dato && dato.dag) { vilkar.push('DAY(m.dato) = ?'); verdier.push(dato.dag); }
    const rekkefolge = retning === 'kommende' ? 'm.dato ASC, m.tid ASC' : 'm.dato DESC, m.tid DESC';
    const [rader] = await pool.query(
        `SELECT m.id, m.dato, m.tid, m.tittel, m.notat, m.serie_id, m.plan_publisert FROM meetings m
          WHERE ${vilkar.join(' AND ')} ORDER BY ${rekkefolge} LIMIT ?`,
        [...verdier, grense + 1]
    );
    if (rader.length === 0) return rader;

    // Det som trengs for å vise HVOR det traff: møteplanen og bemanningen.
    const ider = rader.map((r) => r.id);
    const [punkter] = await pool.query(
        `SELECT k.meeting_id, COALESCE(s.tittel, k.tittel) AS tittel FROM kjoreplan_items k
           LEFT JOIN sanger s ON s.id = k.sang_id WHERE k.meeting_id IN (?) ORDER BY k.rekkefolge`, [ider]);
    const [bemanning] = await pool.query(
        `SELECT t.meeting_id, u.navn, r.navn AS rolle FROM tildelinger t
           JOIN users u ON u.id = t.user_id JOIN staffing_roles r ON r.id = t.role_id
          WHERE t.meeting_id IN (?) ORDER BY r.navn, u.navn`, [ider]);
    for (const r of rader) {
        r.tid = String(r.tid || '').slice(0, 5);
        r.punkter = medUtkast || r.plan_publisert ? punkter.filter((p) => p.meeting_id === r.id).map((p) => p.tittel) : [];
        r.bemanning = bemanning.filter((b) => b.meeting_id === r.id).map((b) => `${b.rolle}: ${b.navn}`);
    }
    return rader;
}

/** Personer, på navn. Med de neste vaktene, så «når er Kari på lyd?» får svar. */
async function personer(tenantId, ord, { idag, grense = 20 }) {
    if (ord.length === 0) return [];
    const vilkar = ['u.tenant_id = ?', 'u.skjult = FALSE', "u.status <> 'disabled'"];
    const verdier = [tenantId];
    for (const o of ord) { vilkar.push('u.navn LIKE ?'); verdier.push(likeMonster(o)); }
    const [rader] = await pool.query(
        `SELECT u.id, u.navn FROM users u WHERE ${vilkar.join(' AND ')} ORDER BY u.navn LIMIT ?`, [...verdier, grense + 1]);
    if (rader.length === 0) return rader;
    const [vakter] = await pool.query(
        `SELECT t.user_id, m.id AS mote_id, m.dato, m.tid, m.tittel, r.navn AS rolle FROM tildelinger t
           JOIN meetings m ON m.id = t.meeting_id JOIN staffing_roles r ON r.id = t.role_id
          WHERE m.tenant_id = ? AND t.user_id IN (?) AND m.dato >= ? ORDER BY m.dato, m.tid`,
        [tenantId, rader.map((r) => r.id), idag]);
    for (const r of rader) {
        r.vakter = vakter.filter((v) => v.user_id === r.id).slice(0, 3)
            .map((v) => ({ ...v, tid: String(v.tid || '').slice(0, 5) }));
    }
    return rader;
}

/**
 * Sanger i biblioteket: tittel, artist, CCLI-nummer og teksten. Med når den sist ble brukt. `medUtkast` (v1.85): bare
 * møteredigerere får «sist brukt» fra en kjøreplan som er utkast; for andre ville den røpet hva som står i planen.
 */
async function sanger(tenantId, ord, { idag, grense = 20, medUtkast = false }) {
    if (ord.length === 0) return [];
    const vilkar = ['s.tenant_id = ?', 's.arkivert = FALSE'];
    const verdier = [tenantId];
    for (const o of ord) {
        const l = likeMonster(o);
        vilkar.push('(s.tittel LIKE ? OR s.artist LIKE ? OR s.ccli_nummer LIKE ? OR s.chordpro_tekst LIKE ?)');
        verdier.push(l, l, l, l);
    }
    const [rader] = await pool.query(
        `SELECT s.id, s.tittel, s.artist, s.ccli_nummer,
                (SELECT m.id FROM kjoreplan_items k JOIN meetings m ON m.id = k.meeting_id
                  WHERE k.sang_id = s.id AND k.er_ovelse = FALSE AND m.tenant_id = s.tenant_id AND m.dato <= ?
                    AND ${medUtkast ? 'TRUE' : 'm.plan_publisert'}
                  ORDER BY m.dato DESC LIMIT 1) AS sist_mote_id,
                (SELECT MAX(m.dato) FROM kjoreplan_items k JOIN meetings m ON m.id = k.meeting_id
                  WHERE k.sang_id = s.id AND k.er_ovelse = FALSE AND m.tenant_id = s.tenant_id AND m.dato <= ?
                    AND ${medUtkast ? 'TRUE' : 'm.plan_publisert'}) AS sist_brukt
           FROM sanger s WHERE ${vilkar.join(' AND ')} ORDER BY s.tittel LIMIT ?`,
        [idag, idag, ...verdier, grense + 1]
    );
    return rader;
}

module.exports = { moter, personer, sanger };
