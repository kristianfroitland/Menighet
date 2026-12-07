const { pool } = require('../db');
const punktRoller = require('./punktRoller');
const bolker = require('../bolker');

/** Gjenbrukbare kjøreplaner. Alt er tenant-scopet via kjoreplan_maler.tenant_id. */

async function hentAlle(tenantId) {
    const [rader] = await pool.query(
        `SELECT m.*, (SELECT COUNT(*) FROM kjoreplan_mal_items i WHERE i.mal_id = m.id) AS antallPunkter
         FROM kjoreplan_maler m WHERE m.tenant_id = ? ORDER BY m.navn`,
        [tenantId]
    );
    return rader;
}

async function finn(tenantId, id) {
    const [rader] = await pool.query('SELECT * FROM kjoreplan_maler WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    if (!rader[0]) return null;
    const [punkter] = await pool.query(
        'SELECT * FROM kjoreplan_mal_items WHERE mal_id = ? ORDER BY rekkefolge, id',
        [id]
    );
    const rollerPerPunkt = await punktRoller.hentForMalPunkter(punkter.map((p) => p.id));
    for (const p of punkter) {
        p.rolleIder = rollerPerPunkt[p.id] || [];
        // Bolkene (v1.104): som på møtets punkter.
        p.bolkId = p.forelder_id || null;
        p.lovsangFyller = !!p.lovsang_fyller;
    }
    return { ...rader[0], punkter };
}

/**
 * Lagrer et helt sett punkter som en ny mal. Kjøres i én transaksjon —
 * en halvferdig mal (navn uten punkter) er verre enn ingen mal.
 */
async function opprettMedPunkter(tenantId, { navn, notat, ovelse = null }, punkter) {
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        // `ovelse` er { tid, dager } fra `ovelseFraMote`. Uten den blir øvelsens punkter ikke med (se kallstedet).
        const [res] = await tilkobling.query(
            'INSERT INTO kjoreplan_maler (tenant_id, navn, notat, ovelse_tid, ovelse_dager) VALUES (?, ?, ?, ?, ?)',
            [tenantId, navn, notat || null, ovelse ? ovelse.tid : null, ovelse ? ovelse.dager : 0]
        );
        const malId = res.insertId;
        // Bolkene (v1.104): forelderen er indeksen til bolken i den samme lista, satt når alle radene finnes.
        const forelder = bolker.forelderIndekser(punkter);
        const nyeIder = [];
        let i = 1;
        for (const p of punkter) {
            const erBolk = p.type === 'bolk';
            // Merk `egen*`-feltene: en mal skal lagre punktets OVERSTYRING, ikke
            // den verdien som tilfeldigvis ble arvet fra biblioteket da malen
            // ble laget. Lagret vi den arvede verdien, ville malen fryse
            // sangens datidige standardtoneart inn som en permanent
            // overstyring, og en senere endring av sangen ville ikke slå
            // gjennom. For punkter uten sangkobling er `egen*` og den vanlige
            // verdien uansett den samme.
            const [radRes] = await tilkobling.query(
                `INSERT INTO kjoreplan_mal_items (mal_id, tittel, type, sang_id, toneart, tempo_bpm, taktart, notat, varighet_min, rekkefolge, er_ovelse,
                                                  lovsang_fyller)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    malId, p.tittel, p.type || 'annet', (!erBolk && p.sangId) || null,
                    (p.egenToneart !== undefined ? p.egenToneart : p.toneart) || null,
                    (p.egenTempoBpm !== undefined ? p.egenTempoBpm : p.tempoBpm) || null,
                    (p.egenTaktart !== undefined ? p.egenTaktart : p.taktart) || null,
                    p.notat || null, p.varighetMin || null, i++, !!(ovelse && p.erOvelse), erBolk && !!p.lovsangFyller,
                ]
            );
            nyeIder.push(radRes.insertId);
            // Rollemerkingen må bli med, ellers mister man den hver gang en
            // kjøreplan gjenbrukes via mal — og da er merkingen i praksis
            // verdiløs for menigheter som bruker samme oppsett hver søndag.
            await punktRoller.settForMalPunkt(tilkobling, radRes.insertId, p.rolleIder);
        }
        for (let n = 0; n < punkter.length; n++) {
            const f = forelder[n];
            if (f === null || !!punkter[f].erOvelse !== !!punkter[n].erOvelse) continue;
            await tilkobling.query('UPDATE kjoreplan_mal_items SET forelder_id = ? WHERE id = ? AND mal_id = ?', [nyeIder[f], nyeIder[n], malId]);
        }
        await tilkobling.commit();
        return malId;
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

async function giNyttNavn(tenantId, id, navn, notat) {
    await pool.query('UPDATE kjoreplan_maler SET navn = ?, notat = ? WHERE tenant_id = ? AND id = ?', [
        navn,
        notat || null,
        tenantId,
        id,
    ]);
}

async function slett(tenantId, id) {
    await pool.query('DELETE FROM kjoreplan_maler WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}

/** Hele dager mellom to datoer (ÅÅÅÅ-MM-DD), uten tidssone. */
function dagerMellom(fra, til) {
    return Math.round((Date.parse(`${til}T00:00:00Z`) - Date.parse(`${fra}T00:00:00Z`)) / 86400000);
}

/** Øvelsen slik malen lagrer den: klokkeslett og avstand i dager til møtet. Null uten øvelse. */
function ovelseFraMote(mote) {
    if (!mote.ovelse) return null;
    return { tid: mote.ovelse.tid, dager: dagerMellom(mote.dato, mote.ovelse.dato) };
}

/**
 * Punktene i malen slik `meetingsRepo.leggTilPunkter` vil ha dem. Et øvelsespunkt blir bare et
 * øvelsespunkt når møtet får en øvelse (`medOvelse`); ellers ville det blitt usynlig, for
 * `tilMoteObjekt` viser bare øvelsens punkter når det finnes et klokkeslett.
 */
function punkterFraMal(mal, medOvelse) {
    const valgte = mal.punkter.filter((p) => medOvelse || !p.er_ovelse);
    // Bolkene (v1.104): indeksen regnes ETTER filtreringen, så et punkt bare mister bolken når bolken også er borte.
    const forelder = bolker.forelderIndekser(valgte.map((p) => ({ id: p.id, type: p.type, bolkId: p.forelder_id || null })));
    return valgte.map((p, i) => ({
        tittel: p.tittel, type: p.type, sangId: p.sang_id, toneart: p.toneart,
        tempoBpm: p.tempo_bpm, taktart: p.taktart, notat: p.notat,
        varighetMin: p.varighet_min, rolleIder: p.rolleIder || [], erOvelse: !!p.er_ovelse,
        forelderIndeks: forelder[i], lovsangFyller: !!p.lovsang_fyller,
    }));
}

/** Malens øvelse for et møte på `dato` (ÅÅÅÅ-MM-DD): { dato, tid } eller null. */
function ovelseForDato(mal, dato) {
    if (!mal.ovelse_tid) return null;
    const d = new Date(`${dato}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + Number(mal.ovelse_dager || 0));
    return { dato: d.toISOString().slice(0, 10), tid: String(mal.ovelse_tid).slice(0, 5) };
}

module.exports = { hentAlle, finn, opprettMedPunkter, giNyttNavn, slett, ovelseFraMote, punkterFraMal, ovelseForDato };
