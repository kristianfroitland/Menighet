const { pool } = require('../db');
const { iDag } = require('../helpers');
const { datoerForSerie, leggTilDager, HORISONT_DAGER } = require('../moteserie');
const meetingsRepo = require('./meetings');
const malerRepo = require('./kjoreplanMaler');
const matRepo = require('./mat');
const punktRoller = require('./punktRoller');
const staffingRepo = require('./staffingRoles');
const webhooks = require('../webhooks');

/**
 * Møteserier: «hver søndag kl. 11». Migrering 051.
 *
 * Serien er en OPPSKRIFT, ikke møtene selv. `fyllFram` lager vanlige
 * møterader et halvår fram (HORISONT_DAGER), og timesjobben i server.js
 * holder det halvåret fylt. Tre regler:
 *
 *  1. **Et slettet møte kommer aldri tilbake.** Nye møter lages bare etter
 *     `generert_til`, så en sommerpause eller en avlyst søndag blir borte.
 *  2. **Endre hele serien rører bare det som fortsatt er seriens.** Et
 *     kommende møte der tittel/tid/beskrivelse er endret for seg, beholder
 *     sin egen verdi (`<=>` mot seriens GAMLE verdi). Tidligere møter røres
 *     aldri.
 *  3. **Å stoppe eller korte ned en serie sletter bare urørte møter** —
 *     kommende møter ingen er satt opp på, uten chat, notater, vedlegg,
 *     besøkstall, søndagsskole, meny eller designbestilling. Resten blir
 *     stående som vanlige møter. (Ingen vedlegg betyr også ingen filer på
 *     disk å rydde, så slettingen kan skje rett i databasen.)
 *
 * Duplikater hindres med en radlås på serien (`FOR UPDATE`) mens den fylles:
 * timesjobben og en admin som lagrer samtidig venter på hverandre.
 */

function tilSerieObjekt(r) {
    return {
        id: r.id,
        tittel: r.tittel || '',
        tid: String(r.tid || '').slice(0, 5),
        notat: r.notat || '',
        monster: r.monster,
        intervall: r.intervall,
        ukeIMaaned: r.uke_i_maaned,
        ukedag: r.ukedag,
        startDato: r.start_dato,
        sluttDato: r.slutt_dato || null,
        kjoreplanMalId: r.kjoreplan_mal_id || null,
        generertTil: r.generert_til || null,
        antallKommende: r.antall_kommende !== undefined ? Number(r.antall_kommende) : undefined,
    };
}

async function hentAlle(tenantId, { idag = iDag() } = {}) {
    const [rader] = await pool.query(
        `SELECT s.*, (SELECT COUNT(*) FROM meetings m WHERE m.serie_id = s.id AND m.dato >= ?) AS antall_kommende
           FROM moteserier s WHERE s.tenant_id = ? ORDER BY s.ukedag, s.tid, s.id`,
        [idag, tenantId]
    );
    return rader.map(tilSerieObjekt);
}

async function finn(tenantId, id, { idag = iDag() } = {}) {
    const [rader] = await pool.query(
        `SELECT s.*, (SELECT COUNT(*) FROM meetings m WHERE m.serie_id = s.id AND m.dato >= ?) AS antall_kommende
           FROM moteserier s WHERE s.tenant_id = ? AND s.id = ?`,
        [idag, tenantId, id]
    );
    return rader[0] ? tilSerieObjekt(rader[0]) : null;
}

/** En kjøreplanmal må høre til samme organisasjon — ellers ingen mal. */
async function gyldigMal(tenantId, malId) {
    if (!malId) return null;
    const mal = await malerRepo.finn(tenantId, malId);
    return mal ? mal.id : null;
}

/** `serie` er et objekt fra moteserie.lesMonster, pluss tittel/tid/notat/mal. */
async function opprett(tenantId, serie, opprettetAv) {
    const malId = await gyldigMal(tenantId, serie.kjoreplanMalId);
    const [res] = await pool.query(
        `INSERT INTO moteserier (tenant_id, tittel, tid, notat, monster, intervall, uke_i_maaned, ukedag,
                                 start_dato, slutt_dato, kjoreplan_mal_id, opprettet_av)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            tenantId, serie.tittel || null, serie.tid, serie.notat || null, serie.monster, serie.intervall,
            serie.ukeIMaaned, serie.ukedag, serie.startDato, serie.sluttDato || null, malId, opprettetAv || null,
        ]
    );
    return res.insertId;
}

/** Setter inn kjøreplanmalens punkter i et nytt møte — samme som «Importer mal» på møtesiden. */
async function brukMal(tenantId, moteId, malId) {
    if (!malId) return;
    const mal = await malerRepo.finn(tenantId, malId);
    if (!mal || (mal.punkter.length === 0 && !mal.ovelse_tid)) return;
    // Øvelsen fra malen (v1.74). Et nytt møte i serien har ingen fra før. `urorteEtter` regner den ikke
    // som en endring så lenge den er lik malens.
    const mote = await meetingsRepo.finn(tenantId, moteId);
    if (!mote) return;
    const ovelse = !mote.ovelse ? malerRepo.ovelseForDato(mal, mote.dato) : null;
    if (ovelse) await meetingsRepo.settOvelse(tenantId, moteId, ovelse);
    const kilde = malerRepo.punkterFraMal(mal, !!(mote.ovelse || ovelse));
    if (kilde.length === 0) return;
    const nyeIder = await meetingsRepo.leggTilPunkter(tenantId, moteId, kilde);
    if (!kilde.some((p) => p.rolleIder.length > 0)) return;
    const gyldige = (await staffingRepo.hentAlle(tenantId)).map((r) => r.id);
    for (let i = 0; i < nyeIder.length; i++) {
        if (kilde[i].rolleIder.length > 0) await punktRoller.sett(nyeIder[i], kilde[i].rolleIder, gyldige);
    }
}

/**
 * Lager møtene som mangler fram til horisonten. Returnerer id-ene til de nye.
 * `idag` kan settes av testene for å spole tiden fram.
 */
async function fyllFram(tenantId, serieId, { idag = iDag() } = {}) {
    const horisont = leggTilDager(idag, HORISONT_DAGER);
    const nyeIder = [];
    let serie;
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        const [rader] = await tilkobling.query(
            'SELECT * FROM moteserier WHERE tenant_id = ? AND id = ? FOR UPDATE', [tenantId, serieId]
        );
        if (!rader[0]) { await tilkobling.rollback(); return []; }
        serie = tilSerieObjekt(rader[0]);

        // Påfylling går aldri bakover i tid: ble slutten satt til en dato som
        // har vært og så fjernet igjen, skal ikke en søndag admin slettet i
        // mellomtiden dukke opp i fortiden. (Første utfylling følger startdatoen.)
        const etterForrige = serie.generertTil ? leggTilDager(serie.generertTil, 1) : serie.startDato;
        const fra = serie.generertTil && etterForrige < idag ? idag : etterForrige;
        const til = serie.sluttDato && serie.sluttDato < horisont ? serie.sluttDato : horisont;
        if (fra <= til) {
            const datoer = datoerForSerie(serie, fra, til);
            // Et møte serien beholdt da den ble kortet ned, og som nå havner
            // innenfor igjen, skal ikke få en tvilling.
            const [finnes] = await tilkobling.query(
                'SELECT dato FROM meetings WHERE serie_id = ? AND dato BETWEEN ? AND ?', [serie.id, fra, til]
            );
            const opptatt = new Set(finnes.map((r) => r.dato));
            for (const dato of datoer) {
                if (opptatt.has(dato)) continue;
                const [res] = await tilkobling.query(
                    'INSERT INTO meetings (tenant_id, dato, tid, tittel, notat, serie_id) VALUES (?, ?, ?, ?, ?, ?)',
                    [tenantId, dato, serie.tid, serie.tittel || null, serie.notat || null, serie.id]
                );
                nyeIder.push(res.insertId);
            }
            await tilkobling.query('UPDATE moteserier SET generert_til = ? WHERE id = ?', [til, serie.id]);
        }
        await tilkobling.commit();
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }

    // Etter commit: malene settes inn med egne tilkoblinger, og fremmednøkkelen
    // mot et møte som ikke er committet ennå ville ventet på vår egen lås.
    for (const id of nyeIder) {
        await matRepo.kopierMalTilMote(tenantId, id);
        await brukMal(tenantId, id, serie.kjoreplanMalId);
    }
    await webhooks.moter(tenantId, 'mote.opprettet', nyeIder, 'serie');
    return nyeIder;
}

/** Møtene slik de er før en sletting, til webhookene (v1.91): etterpå finnes de ikke å slå opp. */
async function raderFor(tilkobling, ider) {
    if (!ider || ider.length === 0) return [];
    const [rader] = await tilkobling.query('SELECT id, dato, tid, tittel, kalender_avlyst FROM meetings WHERE id IN (?) ORDER BY dato, id', [ider]);
    return rader;
}

/** Kommende møter i serien som ingen har gjort noe med ennå — se regel 3 øverst. */
async function urorteEtter(tilkobling, tenantId, serieId, etter) {
    const [rader] = await tilkobling.query(
        `SELECT m.id FROM meetings m
           JOIN moteserier s ON s.id = m.serie_id
           LEFT JOIN kjoreplan_maler mal ON mal.id = s.kjoreplan_mal_id
          WHERE m.tenant_id = ? AND m.serie_id = ? AND m.dato > ?
            AND (m.ovelse_tid IS NULL
                 OR (m.ovelse_tid = mal.ovelse_tid AND m.ovelse_dato = DATE_ADD(m.dato, INTERVAL mal.ovelse_dager DAY)))
            AND m.plan_toppbilde IS NULL AND m.plan_logo IS NULL AND m.plan_skjul IS NULL
            AND m.slutt_tekst IS NULL AND m.ovelse_slutt_tekst IS NULL
            AND NOT EXISTS (SELECT 1 FROM staffing_roles r WHERE r.meeting_id = m.id)
            AND NOT EXISTS (SELECT 1 FROM mote_roller_av a WHERE a.meeting_id = m.id)
            AND NOT EXISTS (SELECT 1 FROM tildelinger t WHERE t.meeting_id = m.id)
            AND NOT EXISTS (SELECT 1 FROM mote_meldinger c WHERE c.meeting_id = m.id)
            AND NOT EXISTS (SELECT 1 FROM mote_notater n WHERE n.meeting_id = m.id)
            AND NOT EXISTS (SELECT 1 FROM besokstall b WHERE b.meeting_id = m.id)
            AND NOT EXISTS (SELECT 1 FROM mote_sondagsskole s WHERE s.meeting_id = m.id)
            AND NOT EXISTS (SELECT 1 FROM mat_mote f WHERE f.meeting_id = m.id)
            AND NOT EXISTS (SELECT 1 FROM design_bestillinger d WHERE d.meeting_id = m.id)
            AND NOT EXISTS (SELECT 1 FROM intercom_kanaler ik WHERE ik.meeting_id = m.id)
            AND NOT EXISTS (SELECT 1 FROM kjoreplan_items k JOIN kjoreplan_vedlegg v ON v.kjoreplan_item_id = k.id
                             WHERE k.meeting_id = m.id)`,
        [tenantId, serieId, etter]
    );
    return rader.map((r) => r.id);
}

async function tellKommende(tilkobling, serieId, etter) {
    const [[{ antall }]] = await tilkobling.query(
        'SELECT COUNT(*) AS antall FROM meetings WHERE serie_id = ? AND dato > ?', [serieId, etter]
    );
    return Number(antall);
}

/**
 * Endrer hele serien. Gjelder kommende møter (fra og med i dag) som fortsatt
 * har seriens gamle verdi — se regel 2 øverst. Kjøreplanmalen gjelder bare
 * møter som lages heretter.
 */
async function oppdater(tenantId, serieId, { tittel, tid, notat, sluttDato, kjoreplanMalId }, { idag = iDag() } = {}) {
    const malId = await gyldigMal(tenantId, kjoreplanMalId);
    let endrede = [];
    let slettede = [];
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        const [rader] = await tilkobling.query(
            'SELECT * FROM moteserier WHERE tenant_id = ? AND id = ? FOR UPDATE', [tenantId, serieId]
        );
        if (!rader[0]) { await tilkobling.rollback(); return null; }
        const gammel = rader[0];
        const nyTittel = tittel || null;
        const nyNotat = notat || null;
        const nySlutt = sluttDato || null;

        await tilkobling.query(
            'UPDATE moteserier SET tittel = ?, tid = ?, notat = ?, slutt_dato = ?, kjoreplan_mal_id = ? WHERE id = ?',
            [nyTittel, tid, nyNotat, nySlutt, malId, serieId]
        );

        // Til webhookene (v1.91): hvilke kommende møter som faktisk fikk en annen tittel, tid eller beskrivelse.
        const bilde = async () => (await tilkobling.query(
            'SELECT id, tittel, tid, notat FROM meetings WHERE tenant_id = ? AND serie_id = ? AND dato >= ?', [tenantId, serieId, idag]))[0];
        const forEndring = new Map((await bilde()).map((r) => [r.id, JSON.stringify([r.tittel, String(r.tid), r.notat])]));
        let oppdatert = 0;
        for (const [kolonne, ny, gml] of [['tittel', nyTittel, gammel.tittel], ['tid', tid, gammel.tid], ['notat', nyNotat, gammel.notat]]) {
            const [res] = await tilkobling.query(
                `UPDATE meetings SET ${kolonne} = ? WHERE tenant_id = ? AND serie_id = ? AND dato >= ? AND ${kolonne} <=> ?`,
                [ny, tenantId, serieId, idag, gml]
            );
            oppdatert = Math.max(oppdatert, res.affectedRows);
        }
        endrede = (await bilde()).filter((r) => forEndring.get(r.id) !== JSON.stringify([r.tittel, String(r.tid), r.notat])).map((r) => r.id);

        // Kortet ned: urørte møter etter ny slutt forsvinner, og utfyllingen
        // starter derfra igjen hvis slutten senere flyttes ut.
        let slettet = 0;
        let beholdt = 0;
        if (nySlutt && (!gammel.slutt_dato || nySlutt < gammel.slutt_dato)) {
            const grense = nySlutt > idag ? nySlutt : idag;
            const ider = await urorteEtter(tilkobling, tenantId, serieId, grense);
            slettede = await raderFor(tilkobling, ider);
            if (ider.length > 0) await tilkobling.query('DELETE FROM meetings WHERE id IN (?)', [ider]);
            slettet = ider.length;
            beholdt = await tellKommende(tilkobling, serieId, grense);
            if (gammel.generert_til && nySlutt < gammel.generert_til) {
                await tilkobling.query('UPDATE moteserier SET generert_til = ? WHERE id = ?', [nySlutt, serieId]);
            }
        }
        await tilkobling.commit();
        await webhooks.moter(tenantId, 'mote.endret', endrede, 'serie');
        await webhooks.moter(tenantId, 'mote.slettet', slettede, 'serie');
        return { oppdatert, slettet, beholdt };
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

/**
 * Stopper serien: urørte møter etter i dag slettes, serien selv slettes, og
 * resten (tidligere møter, og kommende der noe er gjort) blir vanlige møter.
 */
async function stopp(tenantId, serieId, { idag = iDag() } = {}) {
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        const [rader] = await tilkobling.query(
            'SELECT id FROM moteserier WHERE tenant_id = ? AND id = ? FOR UPDATE', [tenantId, serieId]
        );
        if (!rader[0]) { await tilkobling.rollback(); return null; }
        const ider = await urorteEtter(tilkobling, tenantId, serieId, idag);
        const slettede = await raderFor(tilkobling, ider);
        if (ider.length > 0) await tilkobling.query('DELETE FROM meetings WHERE id IN (?)', [ider]);
        const beholdt = await tellKommende(tilkobling, serieId, idag);
        await tilkobling.query('DELETE FROM moteserier WHERE tenant_id = ? AND id = ?', [tenantId, serieId]);
        await tilkobling.commit();
        await webhooks.moter(tenantId, 'mote.slettet', slettede, 'serie');
        return { slettet: ider.length, beholdt };
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

/**
 * Timesjobben: fyller fram alle serier som ikke når horisonten ennå. Én
 * series feil stopper ikke de andre. Returnerer antall nye møter.
 */
let rundePagar = false;
async function fyllFramAlle({ idag = iDag() } = {}) {
    if (rundePagar) return 0;
    rundePagar = true;
    try {
        const horisont = leggTilDager(idag, HORISONT_DAGER);
        const [rader] = await pool.query(
            `SELECT s.id, s.tenant_id FROM moteserier s JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active'
              WHERE s.generert_til IS NULL OR s.generert_til < LEAST(COALESCE(s.slutt_dato, ?), ?)`,
            [horisont, horisont]
        );
        // Uten møtemoduler (v1.63) lages ingen nye møter; serien fortsetter når de slås på igjen.
        const moduler = await require('./tenants').hentModulerForAlle();
        let antall = 0;
        for (const r of rader) {
            if (!require('./tenants').harModulIKart(moduler, r.tenant_id, 'moter')) continue;
            try {
                antall += (await fyllFram(r.tenant_id, r.id, { idag })).length;
            } catch (feil) {
                console.error(`Møteserie ${r.id} (org ${r.tenant_id}) kunne ikke fylles fram:`, feil.message);
            }
        }
        return antall;
    } finally {
        rundePagar = false;
    }
}

module.exports = { hentAlle, finn, opprett, fyllFram, oppdater, stopp, fyllFramAlle, brukMal };
