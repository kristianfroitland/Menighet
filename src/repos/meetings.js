const { pool } = require('../db');
const punktRoller = require('./punktRoller');
const { startsvarFor } = require('./tenants');
const webhooks = require('../webhooks');
const liveTider = require('./liveTider');
const sceneBeskjed = require('../sceneBeskjed');
const bolker = require('../bolker');

// Kolonnen er en ENUM: en annen verdi ga «Data truncated» og en 500 (v1.62). Ukjent → «annet».
// 'bolk' (v1.106) er en boks med punkter inni, se src/bolker.js.
const PUNKTTYPER = ['sang', 'tale', 'bonn', 'nadverd', 'pause', 'annonsering', 'annet', 'bolk'];
const punktType = (type) => (PUNKTTYPER.includes(type) ? type : 'annet');

/**
 * Ett kjøreplanpunkt, med sangbibliotek-arven allerede løst opp.
 *
 * Er punktet koblet til en biblioteksang (`sang_id`), fungerer punktets egne
 * toneart/tempo/taktart som OVERSTYRING for akkurat dette møtet — er de tomme,
 * arves sangens standardverdi. Uten sangkobling er punktets verdi verdien selv,
 * nøyaktig som før biblioteket fantes.
 *
 * Både den ferdig oppløste verdien (`toneart`) og den faktiske overstyringen
 * (`egenToneart`) sendes ut. Redigeringsskjemaet MÅ bruke `egen*`-feltene:
 * viste det den arvede verdien i inputfeltet, ville det å bare åpne og lagre et
 * punkt stilltiende gjort arven om til en permanent overstyring, slik at en
 * senere endring av sangens standardtoneart ikke lenger slo gjennom.
 */
function tilPunktObjekt(p) {
    return {
        id: p.id,
        sangId: p.sang_id || null,
        // Biblioteket er fasit på tittelen når punktet er koblet til en sang,
        // slik at en rettet skrivefeil slår gjennom overalt. Den lagrede
        // tittelen på punktet er reserve for når sangen er slettet (FK-en er
        // ON DELETE SET NULL, så punktet overlever som fritekst).
        tittel: p.sang_tittel || p.tittel,
        artist: p.sang_artist || '',
        ccliNummer: p.sang_ccli_nummer || '',
        chordproTekst: p.arr_chordpro_tekst || p.sang_chordpro_tekst || '',
        arrangementId: p.arrangement_id || null,
        arrangementNavn: p.arr_navn || '',
        arrangementSekvens: p.arr_sekvens || '',
        type: p.type,
        // Arven går i tre lag nå: punktets egen overstyring vinner, deretter
        // arrangementet, og til slutt sangens standard. Et arrangement er
        // nettopp «samme sang, men slik» — så det skal slå gjennom over
        // sangen, men aldri over det noen har satt for akkurat dette møtet.
        toneart: p.toneart || p.arr_toneart || p.standard_toneart || '',
        tempoBpm: p.tempo_bpm || p.arr_tempo_bpm || p.standard_tempo_bpm || null,
        taktart: p.taktart || p.arr_taktart || p.standard_taktart || '',
        // Sangens EGEN toneart, uavhengig av hva dette møtet spiller den i.
        // Akkordarket er skrevet i denne — skal det vises i en annen toneart,
        // må det transponeres FRA her.
        sangToneart: p.arr_toneart || p.standard_toneart || '',
        egenToneart: p.toneart || '',
        egenTempoBpm: p.tempo_bpm || null,
        egenTaktart: p.taktart || '',
        notat: p.notat || '',
        varighetMin: p.varighet_min,
        erOvelse: !!p.er_ovelse,
        // Bolken punktet står i (v1.106), og om den som har Lovsang får fylle bolken (bare på en bolk).
        bolkId: p.forelder_id || null,
        lovsangFyller: !!p.lovsang_fyller,
        // Hvilke bemanningsroller punktet angår. Tom liste = angår alle.
        rolleIder: p.rolleIder || [],
    };
}

function tilMoteObjekt(m, punkter, tildelinger) {
    const egne = punkter.filter((p) => p.meeting_id === m.id).map(tilPunktObjekt);
    return {
        id: m.id,
        dato: m.dato,
        tid: (m.tid || '').slice(0, 5),
        tittel: m.tittel || '',
        notat: m.notat || '',
        aktivtPunktId: m.aktivt_punkt_id,
        aktivtPunktStartetAt: m.aktivt_punkt_startet_at,
        // Beskjeden på sceneklokka (v1.97, src/sceneBeskjed.js), renset også når den leses.
        sceneBeskjed: sceneBeskjed.fraDb(m.scene_beskjed),
        // Kjøreplanen som utkast (v1.82, src/planUtkast.js). Mangler kolonnen i en spørring, regnes planen som publisert.
        planPublisert: m.plan_publisert === undefined ? true : !!m.plan_publisert,
        kalenderAvlyst: !!m.kalender_avlyst,
        serieId: m.serie_id || null,
        planToppbilde: m.plan_toppbilde || null,
        planLogo: m.plan_logo || null,
        // NULL = følger Merkevare, '' = valgt å vise alt. Se planbilder.valgteSkjul.
        planSkjul: m.plan_skjul === undefined ? null : m.plan_skjul,
        // Teksten på siste linje under punktene (v1.71). NULL = «Ferdig ca.».
        sluttTekst: m.slutt_tekst || null,
        ovelseSluttTekst: m.ovelse_slutt_tekst || null,
        // Øvelsen før møtet (v1.67) er en egen liste. Alt som leser `kjoreplan` — live, styringen,
        // notestativet, EasyWorship, kalenderen — ser dermed bare selve møtet uten å vite om den.
        // Skal noe redigere et punkt uansett hvor det står, bruk `allePunkter`.
        // Hele lista, med bolkene (v1.106): hver bolk har `innhold: { antall, minutter }`. Det som kjøres, er `livePunkter`.
        kjoreplan: bolker.berik(egne.filter((p) => !p.erOvelse)),
        ovelse: m.ovelse_tid
            ? { dato: m.ovelse_dato, tid: m.ovelse_tid.slice(0, 5), punkter: bolker.berik(egne.filter((p) => p.erOvelse)) }
            : null,
        // Hva som kjøres live (v1.75): øvelsen bare når det finnes en. Se `livePunkter`.
        liveOvelse: !!(m.live_ovelse && m.ovelse_tid),
        tildelinger: tildelinger
            .filter((t) => t.meeting_id === m.id)
            .map((t) => ({ id: t.id, roleId: t.role_id, userId: t.user_id, svar: t.svar || 'venter', svarNotat: t.svar_notat || '' })),
    };
}

/** Møtets punkter og øvelsens. */
function allePunkter(mote) {
    return mote.ovelse ? [...mote.ovelse.punkter, ...mote.kjoreplan] : mote.kjoreplan;
}

/**
 * Punktene som kjøres live (v1.75): øvelsens når styreren har valgt den, ellers møtets. Alt i styringen, live-visningen,
 * sceneklokka og kontrollrommet bruker denne, så det aktive punktet alltid hører til lista som vises.
 */
function livePunkter(mote) {
    // En bolk med innhold kjøres ikke selv: punktene inni gjør det, med `bolk: { id, tittel, nr, antall }` (v1.106).
    return bolker.kjorbare(liveListe(mote));
}

/** Hele lista for det som kjøres live (møtet eller øvelsen), med bolkene: den livePunkter lages av. */
function liveListe(mote) {
    return mote.liveOvelse && mote.ovelse ? mote.ovelse.punkter : mote.kjoreplan;
}

/** Når det som kjøres live, begynner: { del, dato, tid }. */
function liveStart(mote) {
    return mote.liveOvelse && mote.ovelse
        ? { del: 'ovelse', dato: mote.ovelse.dato, tid: mote.ovelse.tid }
        : { del: 'mote', dato: mote.dato, tid: mote.tid };
}

/** Bytter mellom møtet og øvelsen live. Det aktive punktet hører til den andre lista, så det nullstilles. */
async function settLiveDel(tenantId, id, ovelse) {
    const [res] = await pool.query(
        `UPDATE meetings SET live_ovelse = ?, aktivt_punkt_id = NULL, aktivt_punkt_startet_at = NULL
          WHERE tenant_id = ? AND id = ? AND (? = FALSE OR ovelse_tid IS NOT NULL)`,
        [!!ovelse, tenantId, id, !!ovelse]
    );
    // Det som gikk, sluttet nå (v1.97, src/repos/liveTider.js).
    if (res.affectedRows > 0) await liveTider.lukk(null, id, liveTider.utc(Date.now()));
}

async function hentPunkterOgTildelinger(moteIder) {
    if (moteIder.length === 0) return { punkter: [], tildelinger: [] };
    // Sangdataene hentes i samme spørring som punktene, slik at arven fra
    // biblioteket (se tilPunktObjekt) kan løses opp synkront uten et ekstra
    // rundturs-oppslag per punkt.
    const [punkter] = await pool.query(
        `SELECT k.*, s.tittel AS sang_tittel, s.artist AS sang_artist,
                s.ccli_nummer AS sang_ccli_nummer, s.chordpro_tekst AS sang_chordpro_tekst,
                s.standard_toneart, s.standard_tempo_bpm, s.standard_taktart,
                a.navn AS arr_navn, a.toneart AS arr_toneart, a.tempo_bpm AS arr_tempo_bpm,
                a.taktart AS arr_taktart, a.chordpro_tekst AS arr_chordpro_tekst,
                a.sekvens AS arr_sekvens
           FROM kjoreplan_items k
           LEFT JOIN sanger s ON s.id = k.sang_id
           LEFT JOIN sang_arrangementer a ON a.id = k.arrangement_id
          WHERE k.meeting_id IN (?)
          ORDER BY k.rekkefolge`,
        [moteIder]
    );
    const [tildelinger] = await pool.query('SELECT * FROM tildelinger WHERE meeting_id IN (?)', [moteIder]);
    const rollerPerPunkt = await punktRoller.hentForPunkter(punkter.map((p) => p.id));
    for (const p of punkter) p.rolleIder = rollerPerPunkt[p.id] || [];
    return { punkter, tildelinger };
}

/** Alle møter for en tenant, sortert kronologisk, med kjøreplan+bemanning innebygd. */
async function hentAlle(tenantId) {
    const [moter] = await pool.query('SELECT * FROM meetings WHERE tenant_id = ? ORDER BY dato, tid', [tenantId]);
    if (moter.length === 0) return [];
    const { punkter, tildelinger } = await hentPunkterOgTildelinger(moter.map((m) => m.id));
    return moter.map((m) => tilMoteObjekt(m, punkter, tildelinger));
}

/**
 * Kommende møter fra og med `fraDato`, med kjøreplan og bemanning (v1.72): forsiden, søndagsskolen og
 * bemanningsmatrisen viser bare det som kommer, og hentAlle() hentet hele historikken for å kaste den.
 * `antall` er et tak (null = alle som kommer).
 */
async function hentKommende(tenantId, fraDato, antall = null) {
    const [moter] = antall === null
        ? await pool.query('SELECT * FROM meetings WHERE tenant_id = ? AND dato >= ? ORDER BY dato, tid, id', [tenantId, fraDato])
        : await pool.query('SELECT * FROM meetings WHERE tenant_id = ? AND dato >= ? ORDER BY dato, tid, id LIMIT ?', [tenantId, fraDato, antall]);
    if (moter.length === 0) return [];
    const { punkter, tildelinger } = await hentPunkterOgTildelinger(moter.map((m) => m.id));
    return moter.map((m) => tilMoteObjekt(m, punkter, tildelinger));
}

/** Møtene én person står oppført på, også de som har vært (v1.72): kalenderfeeden. */
async function hentForPerson(tenantId, userId) {
    const [moter] = await pool.query(
        `SELECT * FROM meetings WHERE tenant_id = ?
            AND id IN (SELECT meeting_id FROM tildelinger WHERE user_id = ?)
          ORDER BY dato, tid, id`,
        [tenantId, userId]
    );
    if (moter.length === 0) return [];
    const { punkter, tildelinger } = await hentPunkterOgTildelinger(moter.map((m) => m.id));
    return moter.map((m) => tilMoteObjekt(m, punkter, tildelinger));
}

/**
 * Møtene en enhet lagrer for bruk uten nett (v1.107, src/routes/utenNett.js): de personen står på (ikke takket nei) der
 * møtet eller øvelsen er mellom `fra` og `til`, og møtene i `ekstra` (åpnet på enheten) som ikke er over. Høyst 30.
 */
async function hentForUtenNett(tenantId, userId, { fra, til, ekstra = [] }) {
    const apnet = ekstra.length ? ekstra : [0];
    const [moter] = await pool.query(
        `SELECT * FROM meetings WHERE tenant_id = ?
            AND ((id IN (SELECT meeting_id FROM tildelinger WHERE user_id = ? AND svar <> 'avslatt')
                  AND (dato BETWEEN ? AND ? OR ovelse_dato BETWEEN ? AND ?))
              OR (id IN (?) AND dato >= ?))
          ORDER BY dato, tid, id
          LIMIT 30`,
        [tenantId, userId, fra, til, fra, til, apnet, fra]
    );
    if (moter.length === 0) return [];
    const { punkter, tildelinger } = await hentPunkterOgTildelinger(moter.map((m) => m.id));
    return moter.map((m) => tilMoteObjekt(m, punkter, tildelinger));
}

/**
 * Lovsangsbolkene i en periode (v1.106), til forsiden for den med Lovsang: bolker merket «Lovsang kan fylle», også i et
 * utkast (Lovsang ser utkastene) og i øvelsen, ikke på møter kalenderen har avlyst. `antall`/`minutter` er punktene inni.
 */
async function hentLovsangsbolker(tenantId, fraDato, tilDato) {
    const [rader] = await pool.query(
        `SELECT m.id AS moteId, m.dato, TIME_FORMAT(m.tid, '%H:%i') AS tid, m.tittel AS moteTittel,
                b.id AS bolkId, b.tittel AS bolkTittel, b.varighet_min AS budsjett, b.er_ovelse AS erOvelse,
                COUNT(c.id) AS antall, COALESCE(SUM(c.varighet_min), 0) AS minutter
           FROM kjoreplan_items b
           JOIN meetings m ON m.id = b.meeting_id
           LEFT JOIN kjoreplan_items c ON c.forelder_id = b.id
          WHERE m.tenant_id = ? AND b.type = 'bolk' AND b.lovsang_fyller = TRUE
            AND m.dato BETWEEN ? AND ? AND m.kalender_avlyst = FALSE
          GROUP BY b.id
          ORDER BY m.dato, m.tid, m.id, b.er_ovelse DESC, b.rekkefolge`,
        [tenantId, fraDato, tilDato]
    );
    // COUNT/SUM kommer som tekst fra mysql2 (se matplanleggingen i CLAUDE.md).
    return rader.map((r) => ({
        moteId: r.moteId, dato: r.dato, tid: r.tid, moteTittel: r.moteTittel || '', bolkId: r.bolkId, bolkTittel: r.bolkTittel,
        budsjett: r.budsjett || null, erOvelse: !!r.erOvelse, antall: Number(r.antall), minutter: Number(r.minutter),
    }));
}

/** Egne kommende vakter med roller, til Fravær. Henter bare det lista viser. */
async function hentKommendeVakter(tenantId, userId, fraDato) {
    const [rader] = await pool.query(
        `SELECT m.id, m.dato, m.tid, m.tittel, m.ovelse_dato, m.ovelse_tid, r.navn AS rolle
           FROM tildelinger t
           JOIN meetings m ON m.id = t.meeting_id
           JOIN staffing_roles r ON r.id = t.role_id AND r.tenant_id = m.tenant_id
          WHERE m.tenant_id = ? AND t.user_id = ? AND m.dato >= ?
            AND m.kalender_avlyst = FALSE AND t.svar <> 'avslatt'
          ORDER BY m.dato, m.tid, m.id, r.rekkefolge, r.id`,
        [tenantId, userId, fraDato]
    );
    const vakter = new Map();
    for (const rad of rader) {
        if (!vakter.has(rad.id)) {
            vakter.set(rad.id, {
                id: rad.id, dato: rad.dato, tid: rad.tid.slice(0, 5), tittel: rad.tittel,
                ovelse: rad.ovelse_tid && rad.ovelse_dato >= fraDato
                    ? { dato: rad.ovelse_dato, tid: rad.ovelse_tid.slice(0, 5) }
                    : null,
                roller: [],
            });
        }
        vakter.get(rad.id).roller.push(rad.rolle);
    }
    return [...vakter.values()];
}

/**
 * Møtene «Kopier fra» i redigeringen kan velge (v1.72): bare de med punkter i selve møtet, aldri `unntattId`,
 * nyeste først. Bare det lista viser, ikke hele møtene.
 */
async function hentKopierbare(tenantId, unntattId, antall = 25) {
    const [rader] = await pool.query(
        `SELECT m.id, m.dato, m.tittel, COUNT(k.id) AS punkter
           FROM meetings m JOIN kjoreplan_items k ON k.meeting_id = m.id AND k.er_ovelse = FALSE
          WHERE m.tenant_id = ? AND m.id <> ?
          GROUP BY m.id, m.dato, m.tid, m.tittel
          ORDER BY m.dato DESC, m.tid, m.id
          LIMIT ?`,
        [tenantId, unntattId, antall]
    );
    return rader.map((r) => ({ id: r.id, dato: r.dato, tittel: r.tittel || null, antallPunkter: Number(r.punkter) }));
}

/**
 * Møtelista på «Planlegg møte», i biter (v1.51). Før hentet ruten hentAlle() —
 * ALLE møtene med kjøreplan og bemanning — og siden ble 512 KB med 200 møter,
 * det meste av det gamle møter bak en lukket knapp.
 *
 * `iDag` (YYYY-MM-DD) teller som kommende, som før. Kommende: nærmest først.
 * Tidligere: nyest først. Antallene er for hele organisasjonen, så lista kan si
 * «20 av 134».
 */
async function hentForListe(tenantId, iDag, { kommende = 30, tidligere = 20 } = {}) {
    const [[kRader], [tRader], [[antall]]] = await Promise.all([
        pool.query('SELECT * FROM meetings WHERE tenant_id = ? AND dato >= ? ORDER BY dato, tid, id LIMIT ?',
            [tenantId, iDag, kommende]),
        pool.query('SELECT * FROM meetings WHERE tenant_id = ? AND dato < ? ORDER BY dato DESC, tid DESC, id DESC LIMIT ?',
            [tenantId, iDag, tidligere]),
        pool.query('SELECT SUM(dato >= ?) AS kommende, SUM(dato < ?) AS tidligere FROM meetings WHERE tenant_id = ?',
            [iDag, iDag, tenantId]),
    ]);
    const { punkter, tildelinger } = await hentPunkterOgTildelinger([...kRader, ...tRader].map((m) => m.id));
    return {
        kommende: kRader.map((m) => tilMoteObjekt(m, punkter, tildelinger)),
        tidligere: tRader.map((m) => tilMoteObjekt(m, punkter, tildelinger)),
        // SUM kommer som streng fra mysql2 (og NULL uten møter) — se CHANGELOG 1.43.0.
        antallKommende: Number(antall.kommende) || 0,
        antallTidligere: Number(antall.tidligere) || 0,
    };
}

async function finn(tenantId, id) {
    const [moter] = await pool.query('SELECT * FROM meetings WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    if (moter.length === 0) return null;
    const { punkter, tildelinger } = await hentPunkterOgTildelinger([moter[0].id]);
    return tilMoteObjekt(moter[0], punkter, tildelinger);
}

/** `kilde` går til webhookene: 'app', eller 'api' når møtet kom gjennom skrive-API-et (v1.98). */
async function opprett(tenantId, { dato, tid, tittel, notat }, kilde = 'app') {
    // Menighetens valg (Oppsett, v1.82): en ny kjøreplan er utkast til den publiseres. Gjelder alle veier inn (nytt møte,
    // kalenderen, faste møter), siden alle går hit.
    const [resultat] = await pool.query(
        `INSERT INTO meetings (tenant_id, dato, tid, tittel, notat, plan_publisert)
         VALUES (?, ?, ?, ?, ?, NOT COALESCE((SELECT nye_planer_utkast FROM tenant_settings WHERE tenant_id = ?), FALSE))`,
        [tenantId, dato, tid, tittel || null, notat || null, tenantId]
    );
    await webhooks.moter(tenantId, 'mote.opprettet', [resultat.insertId], kilde);
    return resultat.insertId;
}

/**
 * Publiser kjøreplanen eller gjør den til utkast. Betinget: gir true bare når noe faktisk ble endret, så et dobbeltklikk
 * ikke varsler to ganger.
 */
async function settPlanPublisert(tenantId, id, publisert) {
    const [res] = await pool.query(
        'UPDATE meetings SET plan_publisert = ? WHERE tenant_id = ? AND id = ? AND plan_publisert = ?',
        [publisert ? 1 : 0, tenantId, id, publisert ? 0 : 1]
    );
    if (res.affectedRows > 0 && publisert) await webhooks.planPublisert(tenantId, id);
    return res.affectedRows > 0;
}

/** For rutene som bare trenger å vite om planen er publisert (null = møtet finnes ikke i organisasjonen). */
async function erPlanPublisert(tenantId, id) {
    const [[rad]] = await pool.query('SELECT plan_publisert FROM meetings WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    return rad ? !!rad.plan_publisert : null;
}

/**
 * Flyttes møtet til en annen dag, følger øvelsen med (lørdagsøvelsen til en søndagsgudstjeneste).
 * Må stå FØR `dato = ?` i en UPDATE: MariaDB leser kolonnene fra venstre, og DATEDIFF må se den gamle datoen.
 */
const FLYTT_OVELSEN = 'ovelse_dato = DATE_ADD(ovelse_dato, INTERVAL DATEDIFF(?, dato) DAY)';

async function oppdaterDetaljer(tenantId, id, { dato, tid, tittel, notat }, kilde = 'app') {
    await pool.query(
        `UPDATE meetings SET ${FLYTT_OVELSEN}, dato = ?, tid = ?, tittel = ?, notat = ? WHERE tenant_id = ? AND id = ?`,
        [dato, dato, tid, tittel || null, notat || null, tenantId, id]
    );
    await webhooks.moter(tenantId, 'mote.endret', [id], kilde);
}

async function settOvelse(tenantId, id, { dato, tid }) {
    await pool.query('UPDATE meetings SET ovelse_dato = ?, ovelse_tid = ? WHERE tenant_id = ? AND id = ?', [dato, tid, tenantId, id]);
}

/** Fjerner øvelsen med punktene. Filene på disk rydder kallstedet, som for et slettet punkt. */
async function fjernOvelse(tenantId, id) {
    const mote = await finn(tenantId, id);
    if (!mote) return;
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        await tilkobling.query('DELETE FROM kjoreplan_items WHERE meeting_id = ? AND er_ovelse = TRUE', [mote.id]);
        // Kjørte øvelsen live, går live tilbake til møtet (det aktive punktet er slettet med øvelsen).
        await tilkobling.query(
            `UPDATE meetings SET ovelse_dato = NULL, ovelse_tid = NULL, ovelse_slutt_tekst = NULL,
                    aktivt_punkt_id = IF(live_ovelse, NULL, aktivt_punkt_id),
                    aktivt_punkt_startet_at = IF(live_ovelse, NULL, aktivt_punkt_startet_at), live_ovelse = FALSE
              WHERE id = ?`, [mote.id]);
        // Et punkt i øvelsen som gikk, sluttet nå (v1.97). Tidene står, med tittelen, selv om punktene er borte.
        await tilkobling.query('UPDATE live_tider SET sluttet_at = GREATEST(startet_at, ?) WHERE meeting_id = ? AND er_ovelse = TRUE AND sluttet_at IS NULL',
            [liveTider.utc(Date.now()), mote.id]);
        await tilkobling.commit();
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

const PLANBILDE_KOLONNE = { toppbilde: 'plan_toppbilde', logo: 'plan_logo' };

async function settPlanbilde(tenantId, id, type, fil) {
    await pool.query(`UPDATE meetings SET ${PLANBILDE_KOLONNE[type]} = ? WHERE tenant_id = ? AND id = ?`, [fil, tenantId, id]);
}

/** Teksten på siste linje: `del` er 'ovelse' eller 'mote'. Tom tekst = standardteksten. */
async function settSluttTekst(tenantId, id, del, tekst) {
    const kolonne = del === 'ovelse' ? 'ovelse_slutt_tekst' : 'slutt_tekst';
    await pool.query(`UPDATE meetings SET ${kolonne} = ? WHERE tenant_id = ? AND id = ?`, [tekst || null, tenantId, id]);
}

async function settPlanSkjul(tenantId, id, verdier) {
    await pool.query('UPDATE meetings SET plan_skjul = ? WHERE tenant_id = ? AND id = ?', [verdier.join(','), tenantId, id]);
}

/**
 * Registrerer et svar på en tildeling. Kun personen selv kan svare, så
 * user_id er med i WHERE-en — en id fra skjemaet kan ikke brukes til å svare
 * på vegne av noen andre.
 */
/**
 * Svarer «ja» på ALT en person er satt opp på framover og ikke har svart på.
 *
 * En frivillig som settes opp på et halvt år om gangen fikk ellers en liste
 * med tjue møter å bekrefte ett og ett, og svarte i praksis ikke på noen.
 *
 * Rører kun `venter`: har man allerede meldt avbud på en dag, skal ikke en
 * samleknapp overstyre det i stillhet.
 */
async function bekreftAlleVentende(tenantId, userId) {
    const [res] = await pool.query(
        `UPDATE tildelinger t
            JOIN meetings m ON m.id = t.meeting_id
            SET t.svar = 'bekreftet', t.svar_tidspunkt = NOW()
          WHERE m.tenant_id = ? AND t.user_id = ? AND t.svar = 'venter'
            AND m.dato >= CURDATE() AND m.kalender_avlyst = FALSE`,
        [tenantId, userId]
    );
    return res.affectedRows;
}

/** Hvor mange møter framover personen ikke har svart på. */
async function antallVentende(tenantId, userId) {
    const [[rad]] = await pool.query(
        `SELECT COUNT(*) AS antall FROM tildelinger t
            JOIN meetings m ON m.id = t.meeting_id
          WHERE m.tenant_id = ? AND t.user_id = ? AND t.svar = 'venter'
            AND m.dato >= CURDATE() AND m.kalender_avlyst = FALSE`,
        [tenantId, userId]
    );
    return rad.antall;
}

async function settSvar(tenantId, meetingId, userId, roleId, svar, notat) {
    const mote = await finn(tenantId, meetingId);
    if (!mote) return false;
    const [res] = await pool.query(
        `UPDATE tildelinger SET svar = ?, svar_tidspunkt = NOW(), svar_notat = ?
         WHERE meeting_id = ? AND user_id = ? AND role_id = ?`,
        [svar, notat || null, meetingId, userId, roleId]
    );
    if (res.affectedRows > 0) await webhooks.svar(tenantId, meetingId, roleId, userId, svar);
    return res.affectedRows > 0;
}

async function slett(tenantId, id) {
    // Møtet slik det var, til webhooken (v1.91): etter slettingen finnes det ikke å slå opp.
    const for_ = await webhooks.moteRader(tenantId, [id]);
    const [res] = await pool.query('DELETE FROM meetings WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    if (res.affectedRows > 0) await webhooks.moter(tenantId, 'mote.slettet', for_, 'app');
}

/** Erstatter HELE bemanningen for et møte i én transaksjon (ett skjema, én lagre-knapp). */
async function settTildelinger(tenantId, meetingId, tildelinger) {
    // Menigheter som ikke bruker ja/nei får tildelingene ferdig bekreftet.
    const startsvar = await startsvarFor(tenantId);
    const mote = await finn(tenantId, meetingId);
    if (!mote) return;

    let bemanningFor = [];
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();

        // Bemanningen lagres som «slett alt, sett inn på nytt». Da ville et
        // «jeg kommer» gått tapt hver gang noen andre ble lagt til i en helt
        // annen rolle. Derfor tas svarene vare på og settes tilbake på de
        // tildelingene som fortsatt finnes etterpå.
        const [gamle] = await tilkobling.query(
            'SELECT role_id, user_id, svar, svar_tidspunkt, svar_notat FROM tildelinger WHERE meeting_id = ?',
            [meetingId]
        );
        const tidligereSvar = new Map(gamle.map((g) => [`${g.role_id}:${g.user_id}`, g]));
        // En gjest (v1.109) er bekreftet med én gang, også der menigheten bruker ja/nei: ingen kan svare for dem.
        const ider = [...new Set(tildelinger.map((t) => Number(t.userId)))].filter(Number.isInteger);
        const [gjesteRader] = ider.length
            ? await tilkobling.query("SELECT id FROM users WHERE tenant_id = ? AND status = 'gjest' AND id IN (?)", [tenantId, ider])
            : [[]];
        const gjester = new Set(gjesteRader.map((g) => g.id));

        await tilkobling.query('DELETE FROM tildelinger WHERE meeting_id = ?', [meetingId]);
        for (const t of tildelinger) {
            const før = tidligereSvar.get(`${t.roleId}:${t.userId}`);
            await tilkobling.query(
                `INSERT IGNORE INTO tildelinger (meeting_id, role_id, user_id, svar, svar_tidspunkt, svar_notat)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [
                    meetingId,
                    t.roleId,
                    t.userId,
                    før ? før.svar : (gjester.has(Number(t.userId)) ? 'bekreftet' : startsvar),
                    før ? før.svar_tidspunkt : null,
                    før ? før.svar_notat : null,
                ]
            );
        }
        await tilkobling.commit();
        bemanningFor = gamle.map((g) => ({ roleId: g.role_id, userId: g.user_id }));
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
    // Etter commit (v1.91): hvem som ble satt på og tatt av, til webhookene.
    await webhooks.bemanning(tenantId, meetingId, bemanningFor);
}

/**
 * Holder bolkregelen ved like (v1.106, src/bolker.js), sist i transaksjonen som skrev: låser møtets punkter, tar bort
 * forelderen fra et punkt som ikke står i en gyldig bolk i sin egen liste (en bolk som har blitt noe annet, en bolk i en
 * bolk), og skriver `rekkefolge` 1..n i hver liste (møtet og øvelsen) slik at punktene i en bolk står rett etter den.
 * Bare rader som endres, skrives. Da gir alle spørringene som sorterer på `rekkefolge`, riktig liste.
 */
async function ordneIMote(tilkobling, meetingId) {
    const [rader] = await tilkobling.query(
        'SELECT id, type, forelder_id, er_ovelse, rekkefolge FROM kjoreplan_items WHERE meeting_id = ? ORDER BY rekkefolge, id FOR UPDATE',
        [meetingId]
    );
    for (const erOvelse of [false, true]) {
        const liste = rader
            .filter((r) => !!r.er_ovelse === erOvelse)
            .map((r) => ({ id: r.id, type: r.type, bolkId: r.forelder_id, rekkefolge: r.rekkefolge }));
        const foreldrelose = bolker.foreldreloseIder(liste);
        if (foreldrelose.length > 0) {
            await tilkobling.query('UPDATE kjoreplan_items SET forelder_id = NULL WHERE meeting_id = ? AND id IN (?)', [meetingId, foreldrelose]);
        }
        const naa = new Map(liste.map((r) => [r.id, r.rekkefolge]));
        const ordnet = bolker.ordne(liste);
        for (let i = 0; i < ordnet.length; i++) {
            if (naa.get(ordnet[i]) !== i + 1) {
                await tilkobling.query('UPDATE kjoreplan_items SET rekkefolge = ? WHERE id = ? AND meeting_id = ?', [i + 1, ordnet[i], meetingId]);
            }
        }
    }
}

/** Én liste (møtet eller øvelsen), låst, i lagret rekkefølge: { id, type, bolkId }. Må være det første i transaksjonen. */
async function lesListeLaast(tilkobling, meetingId, erOvelse) {
    const [rader] = await tilkobling.query(
        'SELECT id, type, forelder_id FROM kjoreplan_items WHERE meeting_id = ? AND er_ovelse = ? ORDER BY rekkefolge, id FOR UPDATE',
        [meetingId, !!erOvelse]
    );
    return rader.map((r) => ({ id: r.id, type: r.type, bolkId: r.forelder_id }));
}

/** En bolk øverst i lista, ellers null. Et punkt kan bare stå i en slik. */
function gyldigBolk(liste, bolkId) {
    const bolk = liste.find((p) => p.id === Number(bolkId));
    return bolk && bolker.erBolk(bolk) && !bolk.bolkId ? bolk : null;
}

/** Kjører `arbeid(tilkobling)` i en transaksjon, og `ordneIMote` til slutt når arbeidet ikke ga null. */
async function iTransaksjon(meetingId, arbeid) {
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        const svar = await arbeid(tilkobling);
        if (svar === null || svar === undefined) {
            await tilkobling.rollback();
            return svar;
        }
        await ordneIMote(tilkobling, meetingId);
        await tilkobling.commit();
        return svar;
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

/**
 * Nytt punkt bakerst i møtet eller øvelsen, eller bakerst i en bolk (`bolkId`, v1.106). Gir id-en, eller null når møtet
 * ikke finnes eller `bolkId` ikke er en bolk øverst i SAMME liste i samme møte (da lages ingen rad). En bolk står alltid
 * øverst, og «Lovsang kan fylle» (`lovsangFyller`) lagres bare på en bolk.
 */
async function leggTilPunkt(tenantId, meetingId, { tittel, type, sangId, arrangementId, toneart, tempoBpm, taktart, notat, varighetMin, erOvelse, bolkId, lovsangFyller }) {
    const mote = await finn(tenantId, meetingId);
    if (!mote) return null;
    const typen = punktType(type);
    const erBolk = typen === 'bolk';
    // Låsen på lista er det første i transaksjonen: MAX(rekkefolge) leses og brukes mens møtets rader er låst, så to
    // samtidige innleggelser aldri får samme plass. (Den åpenbare «INSERT … SELECT MAX+1 FROM samme tabell» feiler i
    // MariaDB med ER_AUTOINC_READ_FAILED når to treffer samtidig, verifisert.)
    return iTransaksjon(meetingId, async (tilkobling) => {
        const [[{ storste }]] = await tilkobling.query(
            'SELECT COALESCE(MAX(rekkefolge), 0) AS storste FROM kjoreplan_items WHERE meeting_id = ? FOR UPDATE',
            [meetingId]
        );
        let forelder = null;
        if (!erBolk && bolkId !== undefined && bolkId !== null && bolkId !== '') {
            const bolk = gyldigBolk(await lesListeLaast(tilkobling, meetingId, erOvelse), bolkId);
            if (!bolk) return null;
            forelder = bolk.id;
        }
        const [rad] = await tilkobling.query(
            `INSERT INTO kjoreplan_items (meeting_id, tittel, type, sang_id, arrangement_id, toneart, tempo_bpm, taktart, notat, varighet_min,
                                          rekkefolge, er_ovelse, forelder_id, lovsang_fyller)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                meetingId, tittel, typen, (!erBolk && sangId) || null, (!erBolk && arrangementId) || null,
                (toneart || '').trim().slice(0, 20) || null, tempoBpm || null, (taktart || '').trim().slice(0, 10) || null,
                notat || null, varighetMin || null, storste + 1, !!erOvelse, forelder, erBolk && !!lovsangFyller,
            ]
        );
        return rad.insertId;
    });
}

/**
 * Legger et helt sett punkter BAKERST i møtets kjøreplan. Brukes både av
 * malimport og av «kopier fra et annet møte» — begge er «legg til», ikke
 * «erstatt», slik at man aldri mister det som allerede står der ved et uhell.
 *
 * Samme FOR UPDATE-lås som leggTilPunkt: rekkefølgen må være entydig, ellers
 * blir flytting av punkter tvetydig etterpå.
 *
 * Bolker (v1.106): `forelderIndeks` er indeksen til punktets bolk i den SAMME lista (se `bolker.forelderIndekser`), og
 * gjelder bare når den peker på en bolk øverst i samme liste (møtet eller øvelsen). `lovsangFyller` bare på en bolk.
 */
async function leggTilPunkter(tenantId, meetingId, punkter) {
    const mote = await finn(tenantId, meetingId);
    if (!mote || punkter.length === 0) return [];

    return iTransaksjon(meetingId, async (tilkobling) => {
        const [[{ storste }]] = await tilkobling.query(
            'SELECT COALESCE(MAX(rekkefolge), 0) AS storste FROM kjoreplan_items WHERE meeting_id = ? FOR UPDATE',
            [meetingId]
        );
        let neste = storste;
        // Id-ene returneres slik at kallstedet kan feste rollemerking på de
        // nye punktene — bulk-innlegg gir ellers ingen vei tilbake til radene.
        const nyeIder = [];
        for (const p of punkter) {
            neste++;
            const erBolk = punktType(p.type) === 'bolk';
            const [radRes] = await tilkobling.query(
                `INSERT INTO kjoreplan_items (meeting_id, tittel, type, sang_id, toneart, tempo_bpm, taktart, notat, varighet_min, rekkefolge, er_ovelse,
                                              lovsang_fyller)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    meetingId, p.tittel, punktType(p.type), (!erBolk && p.sangId) || null, p.toneart || null,
                    p.tempoBpm || null, p.taktart || null,
                    p.notat || null, p.varighetMin || null, neste, !!p.erOvelse, erBolk && !!p.lovsangFyller,
                ]
            );
            nyeIder.push(radRes.insertId);
        }
        // Forelderen settes når alle radene finnes. En ugyldig peker gir et vanlig punkt.
        for (let i = 0; i < punkter.length; i++) {
            const f = punkter[i].forelderIndeks;
            if (!Number.isInteger(f) || f < 0 || f >= punkter.length || f === i) continue;
            const bolk = punkter[f];
            if (punktType(punkter[i].type) === 'bolk' || punktType(bolk.type) !== 'bolk' || Number.isInteger(bolk.forelderIndeks)) continue;
            if (!!bolk.erOvelse !== !!punkter[i].erOvelse) continue;
            await tilkobling.query('UPDATE kjoreplan_items SET forelder_id = ? WHERE id = ? AND meeting_id = ?', [nyeIder[f], nyeIder[i], meetingId]);
        }
        return nyeIder;
    });
}

/** Lista (møtet eller øvelsen) som det første kjente punktet står i. */
function listeMed(mote, ider) {
    const lister = [mote.kjoreplan, mote.ovelse ? mote.ovelse.punkter : []];
    for (const id of ider) {
        const liste = lister.find((l) => l.some((p) => p.id === id));
        if (liste) return liste;
    }
    return null;
}

/**
 * Setter rekkefølgen ut fra en ordnet liste med punkt-id-er (dra-og-slipp). Id-er som ikke tilhører møtet ignoreres, og
 * punkter som mangler i lista beholder plassen sin bakerst — da kan en utdatert fane ikke slette eller stokke om noe den
 * ikke visste om. Id-ene er søsken på ETT nivå (v1.106, `bolker.nyRekkefolge`): øverste nivå, der en bolk flyttes med
 * innholdet, eller punktene i én bolk. Blandede nivåer eller bolker endrer ingenting og gir false. Gir { erOvelse } når noe
 * endret seg.
 */
async function settRekkefolge(tenantId, meetingId, ordnedeIder) {
    const mote = await finn(tenantId, meetingId);
    if (!mote) return;
    // Én liste om gangen, møtet eller øvelsen: et punkt kan ikke dras over i den andre.
    const ider = ordnedeIder.map(Number);
    const funnet = listeMed(mote, ider);
    if (!funnet) return;
    const erOvelse = funnet[0].erOvelse;
    let avvist = false;
    const svar = await iTransaksjon(meetingId, async (tilkobling) => {
        const liste = await lesListeLaast(tilkobling, meetingId, erOvelse);
        const rekkefolge = bolker.nyRekkefolge(liste, ider);
        if (!rekkefolge) avvist = true;
        if (!rekkefolge || rekkefolge.every((id, i) => id === liste[i].id)) return null;
        for (let n = 0; n < rekkefolge.length; n++) {
            await tilkobling.query('UPDATE kjoreplan_items SET rekkefolge = ? WHERE id = ? AND meeting_id = ?', [n + 1, rekkefolge[n], meetingId]);
        }
        return { erOvelse };
    });
    // false (v1.106) = avvist: id-ene er fra to nivåer eller to bolker (en gammel fane). undefined = ingen endring.
    if (avvist) return false;
    return svar || undefined;
}

/**
 * Endrer et eksisterende punkt. Rekkefølgen røres ikke, bortsett fra bolken (v1.106): `bolkId` undefined = behold, null
 * = ut av bolken (punktet står da rett etter den), en id = inn bakerst i den bolken. En bolk som ikke er en bolk øverst i
 * samme liste, gir null og ingen endring. Blir en bolk noe annet, blir punktene inni vanlige punkter der de står.
 */
async function oppdaterPunkt(tenantId, meetingId, punktId, { tittel, type, sangId, arrangementId, toneart, tempoBpm, taktart, notat, varighetMin, bolkId, lovsangFyller }) {
    const mote = await finn(tenantId, meetingId);
    if (!mote) return null;
    // Punktet må tilhøre DETTE møtet — kjoreplan_items har ingen tenant_id
    // selv, så uten denne sjekken kunne en id fra et annet møte (også en
    // annen kundes) endres herfra.
    const eksisterende = allePunkter(mote).find((p) => p.id === Number(punktId));
    if (!eksisterende) return null;
    const typen = punktType(type);
    const erBolk = typen === 'bolk';

    const svar = await iTransaksjon(meetingId, async (tilkobling) => {
        const liste = await lesListeLaast(tilkobling, meetingId, eksisterende.erOvelse);
        const naa = liste.find((p) => p.id === eksisterende.id);
        if (!naa) return null;
        let forelder = naa.bolkId;
        if (erBolk || bolkId === null || bolkId === '') forelder = null;
        else if (bolkId !== undefined) {
            const bolk = gyldigBolk(liste, bolkId);
            if (!bolk || bolk.id === eksisterende.id) return null;
            forelder = bolk.id;
        }
        let rekkefolge = null;
        // Inn i en annen bolk: bakerst i den (ordneIMote flytter punktet dit).
        if (forelder && forelder !== naa.bolkId) {
            const [[{ storste }]] = await tilkobling.query(
                'SELECT COALESCE(MAX(rekkefolge), 0) AS storste FROM kjoreplan_items WHERE meeting_id = ? FOR UPDATE', [meetingId]);
            rekkefolge = storste + 1;
        }
        // «Lovsang kan fylle»: undefined = behold. Bare en bolk kan ha det.
        const lovsang = !erBolk ? false : lovsangFyller === undefined ? eksisterende.lovsangFyller : !!lovsangFyller;
        const [resultat] = await tilkobling.query(
            `UPDATE kjoreplan_items SET tittel = ?, type = ?, sang_id = ?, arrangement_id = ?, toneart = ?, tempo_bpm = ?, taktart = ?, notat = ?,
                    varighet_min = ?, forelder_id = ?, lovsang_fyller = ?, rekkefolge = COALESCE(?, rekkefolge)
             WHERE id = ? AND meeting_id = ?`,
            [
                tittel, typen, (!erBolk && sangId) || null, (!erBolk && arrangementId) || null, (toneart || '').trim().slice(0, 20) || null,
                tempoBpm || null, (taktart || '').trim().slice(0, 10) || null,
                notat || null, varighetMin || null, forelder, lovsang, rekkefolge, eksisterende.id, meetingId,
            ]
        );
        return resultat.affectedRows ? { ...eksisterende, endret: resultat.changedRows > 0 } : null;
    });
    return svar || null;
}

/**
 * Kjapp endring fra styringen (v1.69). Bare disse feltene, så toneart, sang og roller står, og bare
 * punkter i selve møtet. Tittelen på en biblioteksang kommer fra biblioteket, så den røres ikke.
 */
async function oppdaterPunktKjapt(tenantId, meetingId, punktId, { tittel, varighetMin, notat }) {
    const mote = await finn(tenantId, meetingId);
    if (!mote) return null;
    // Fra styringen: i lista som kjøres live (øvelsen fra 1.75).
    const punkt = livePunkter(mote).find((p) => p.id === Number(punktId));
    if (!punkt) return null;
    const [resultat] = await pool.query('UPDATE kjoreplan_items SET tittel = ?, varighet_min = ?, notat = ? WHERE id = ? AND meeting_id = ?', [
        punkt.sangId ? punkt.tittel : tittel, varighetMin || null, notat || null, punkt.id, mote.id,
    ]);
    return resultat.affectedRows ? { ...punkt, endret: resultat.changedRows > 0 } : null;
}

/** Legger et punkt rett etter det aktive, eller nederst hvis møtet ikke er i gang. */
async function leggTilEtterAktivt(tenantId, meetingId, felter) {
    const forst = await finn(tenantId, meetingId);
    if (!forst) return;
    // I lista som kjøres live: i øvelsen når den kjøres (v1.75). Går et punkt i en bolk, havner det nye i samme bolk,
    // rett etter (v1.106); ellers rett etter det som går, på samme nivå (en bolk som går, får det nye etter seg).
    const aktivt = liveListe(forst).find((p) => p.id === forst.aktivtPunktId);
    const iBolk = aktivt && !bolker.erBolk(aktivt) ? aktivt.bolkId || null : null;
    const id = await leggTilPunkt(tenantId, meetingId, { ...felter, erOvelse: forst.liveOvelse, ...(iBolk ? { bolkId: iBolk } : {}) });
    if (!id) return;
    const nyttPunkt = { id, erOvelse: forst.liveOvelse };
    const mote = await finn(tenantId, meetingId);
    if (!mote || mote.liveOvelse !== forst.liveOvelse) return nyttPunkt;
    // Søsknene: dra-og-slipp-regelen i src/bolker.js flytter bare innenfor ett nivå.
    const ider = liveListe(mote).filter((p) => (p.bolkId || null) === iBolk && p.id !== id).map((p) => p.id);
    const aktiv = ider.indexOf(mote.aktivtPunktId);
    if (aktiv !== -1) {
        ider.splice(aktiv + 1, 0, id);
        await settRekkefolge(tenantId, meetingId, ider);
    }
    return nyttPunkt;
}

/** Endrer varigheten på det aktive punktet. Aldri under ett minutt, og et punkt uten varighet kan bare få mer. */
async function justerAktivtPunkt(tenantId, meetingId, endring) {
    const mote = await finn(tenantId, meetingId);
    const punkt = mote && livePunkter(mote).find((p) => p.id === mote.aktivtPunktId);
    if (!punkt) return;
    const ny = (punkt.varighetMin || 0) + endring;
    if (ny < 1) return;
    const [resultat] = await pool.query('UPDATE kjoreplan_items SET varighet_min = ? WHERE id = ? AND meeting_id = ?', [ny, punkt.id, mote.id]);
    if (resultat.changedRows) return punkt;
}

/** Varighetene på punkter i lista som kjøres live, fra kontrollrommet (v1.72, øvelsen fra 1.75). `endringer`: [[punktId, minutter]]. */
async function settVarigheter(tenantId, meetingId, endringer) {
    const mote = await finn(tenantId, meetingId);
    if (!mote) return [];
    const punkter = new Map(livePunkter(mote).map((p) => [p.id, p]));
    const endret = [];
    for (const [punktId, varighetMin] of endringer) {
        const punkt = punkter.get(punktId);
        if (!punkt) continue;
        const [resultat] = await pool.query('UPDATE kjoreplan_items SET varighet_min = ? WHERE id = ? AND meeting_id = ?', [varighetMin, punktId, mote.id]);
        if (resultat.changedRows) endret.push(punkt);
    }
    return endret;
}

/** Møtene kontrollrommet kan velge mellom (v1.72): fra og med `fraDato`, bare de med punkter i selve møtet. */
async function hentForKontrollrom(tenantId, fraDato, antall = 40) {
    const [rader] = await pool.query(
        `SELECT m.id, m.dato, m.tid, m.tittel, COUNT(k.id) AS punkter
           FROM meetings m JOIN kjoreplan_items k ON k.meeting_id = m.id AND k.er_ovelse = FALSE
          WHERE m.tenant_id = ? AND m.dato >= ?
          GROUP BY m.id, m.dato, m.tid, m.tittel
          ORDER BY m.dato, m.tid, m.id
          LIMIT ?`,
        [tenantId, fraDato, antall]
    );
    return rader.map((r) => ({ id: r.id, dato: r.dato, tid: String(r.tid || '').slice(0, 5), tittel: r.tittel || '', punkter: Number(r.punkter) }));
}

async function slettPunkt(tenantId, meetingId, punktId) {
    const mote = await finn(tenantId, meetingId);
    if (!mote) return;
    const [resultat] = await pool.query('DELETE FROM kjoreplan_items WHERE id = ? AND meeting_id = ?', [punktId, meetingId]);
    // aktivt_punkt_id nulles automatisk av FK ON DELETE SET NULL
    return resultat.affectedRows > 0;
}

/** Opp eller ned ett hakk blant søsknene (v1.106, `bolker.flytt`): en bolk flyttes med innholdet, et punkt i en bolk blir i den. */
async function flyttPunkt(tenantId, meetingId, punktId, retning) {
    const mote = await finn(tenantId, meetingId);
    if (!mote) return;
    const liste = listeMed(mote, [Number(punktId)]);
    if (!liste) return;
    const punkt = liste.find((p) => p.id === Number(punktId));
    const svar = await iTransaksjon(meetingId, async (tilkobling) => {
        const laast = await lesListeLaast(tilkobling, meetingId, punkt.erOvelse);
        const rekkefolge = bolker.flytt(laast, punkt.id, retning);
        if (!rekkefolge) return null;
        for (let n = 0; n < rekkefolge.length; n++) {
            await tilkobling.query('UPDATE kjoreplan_items SET rekkefolge = ? WHERE id = ? AND meeting_id = ?', [n + 1, rekkefolge[n], meetingId]);
        }
        return punkt;
    });
    return svar || undefined;
}

/** Setter aktivt punkt OG tidsstempler når det ble aktivt (grunnlag for nedtelling i live-visningen). */
async function settAktivtPunkt(tenantId, meetingId, punktId, startet = null) {
    // Lagres som en eksplisitt UTC-streng (ikke et JS Date-objekt) slik at
    // vi ikke er avhengige av hvilken tidssone MySQL-tilkoblingen/serveren
    // tilfeldigvis bruker — klienten tolker denne strengen som UTC (se
    // moteLive.ejs), uansett tidssoneoppsett på serveren. `startet` (ms, UTC) er når punktet startet hvis
    // det ikke var nå: kontrollrommet sender tiden et trykk faktisk ble gjort uten nett (v1.72).
    const naa = Date.now();
    const startetAtUtc = punktId ? liveTider.utc(startet === null ? naa : startet) : null;
    // Tidene (v1.97) skrives i samme transaksjon. Låsen på møteraden er det FØRSTE (se mote_styring i CLAUDE.md): to
    // trykk samtidig skal gi to rader etter hverandre, ikke to åpne.
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        const [[rad]] = await tilkobling.query(
            'SELECT aktivt_punkt_id, aktivt_punkt_startet_at FROM meetings WHERE tenant_id = ? AND id = ? FOR UPDATE',
            [tenantId, meetingId]
        );
        if (!rad) {
            await tilkobling.rollback();
            return;
        }
        await liveTider.registrer(tilkobling, tenantId, meetingId, {
            for: { punktId: rad.aktivt_punkt_id, startetAt: rad.aktivt_punkt_startet_at },
            til: { punktId: punktId || null, startetAt: startetAtUtc },
            naaAt: liveTider.utc(naa),
        });
        await tilkobling.query(
            'UPDATE meetings SET aktivt_punkt_id = ?, aktivt_punkt_startet_at = ? WHERE id = ?',
            [punktId || null, startetAtUtc, meetingId]
        );
        await tilkobling.commit();
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

/** Beskjeden på sceneklokka (v1.97). null fjerner den. Renses i src/sceneBeskjed.js også her. */
async function settSceneBeskjed(tenantId, meetingId, beskjed) {
    await pool.query('UPDATE meetings SET scene_beskjed = ? WHERE tenant_id = ? AND id = ?', [sceneBeskjed.tilDb(beskjed), tenantId, meetingId]);
}

/** Brukt av ws.js — trenger tenant sin live_nokkel uten å kjenne tenantId på forhånd. */
async function hentForWs(meetingId) {
    const [rader] = await pool.query(
        `SELECT m.id, m.aktivt_punkt_id, m.aktivt_punkt_startet_at, m.tenant_id, ts.live_nokkel, m.plan_publisert, m.scene_beskjed,
                m.dato, m.tid, m.ovelse_dato, m.ovelse_tid, (m.live_ovelse AND m.ovelse_tid IS NOT NULL) AS kjorer_ovelse
         FROM meetings m
         JOIN tenant_settings ts ON ts.tenant_id = m.tenant_id
         WHERE m.id = ?`,
        [meetingId]
    );
    if (rader.length === 0) return null;
    const rad = rader[0];
    // Lista som kjøres live: øvelsen når styreren har valgt den (v1.75), ellers selve møtet.
    const ovelse = !!rad.kjorer_ovelse;
    // Det som kjøres (v1.106): en bolk med innhold er tatt ut, og punktene inni har `bolk` (src/bolker.js).
    const somPunkt = (r) => ({ id: r.id, tittel: r.tittel, type: r.type, notat: r.notat, varighetMin: r.varighet_min, bolkId: r.forelder_id || null });
    const [punktRader] = await pool.query(
        'SELECT id, tittel, type, notat, varighet_min, forelder_id FROM kjoreplan_items WHERE meeting_id = ? AND er_ovelse = ? ORDER BY rekkefolge, id',
        [meetingId, ovelse]
    );
    const alle = punktRader.map(somPunkt);
    const punkter = bolker.kjorbare(alle);
    // Det aktive punktet er en bolk som fikk innhold mens den gikk: live viser bolken, og «Neste» er det første inni.
    const iGang = bolker.aktivBolk(alle, rad.aktivt_punkt_id);
    const rollerPerPunkt = await punktRoller.hentForPunkter(punkter.map((p) => p.id));
    // Under øvelsen: det første som kjøres i møtet, som «Neste» går over til etter det siste i øvelsen.
    const [forste] = ovelse
        ? bolker.kjorbare((await pool.query(
            'SELECT id, tittel, type, notat, varighet_min, forelder_id FROM kjoreplan_items WHERE meeting_id = ? AND er_ovelse = FALSE ORDER BY rekkefolge, id',
            [meetingId]))[0].map(somPunkt))
        : [];
    const forsteIMotet = forste ? { tittel: forste.tittel, type: forste.type, bolk: forste.bolk || null } : null;

    // Bemanningen trengs for at hver enkelt skal kunne filtrere til SINE
    // punkter i live-visningen — uten den vet klienten ikke hvilke roller
    // brukeren faktisk står oppført på.
    const [tildelinger] = await pool.query(
        'SELECT role_id, user_id FROM tildelinger WHERE meeting_id = ?',
        [meetingId]
    );
    // Navnene trengs for å vise rollemerker i live-visningen; id-ene alene
    // sier ingenting til den som ser på skjermen.
    const [roller] = await pool.query(
        'SELECT id, navn FROM staffing_roles WHERE tenant_id = ?',
        [rad.tenant_id]
    );
    const rolleNavn = {};
    for (const r of roller) rolleNavn[r.id] = r.navn;
    return {
        id: rad.id,
        aktivtPunktId: rad.aktivt_punkt_id,
        aktivtPunktStartetAt: rad.aktivt_punkt_startet_at,
        tenantId: rad.tenant_id,
        liveNokkel: rad.live_nokkel,
        planPublisert: !!rad.plan_publisert,
        sceneBeskjed: sceneBeskjed.fraDb(rad.scene_beskjed),
        // Hva som kjøres, og når det begynner (for «Ferdig ca.» i live-visningen).
        del: ovelse ? 'ovelse' : 'mote',
        forsteIMotet: forsteIMotet || null,
        aktivBolk: iGang ? { id: iGang.bolk.id, tittel: iGang.bolk.tittel, type: 'bolk', notat: iGang.bolk.notat, varighetMin: iGang.bolk.varighetMin, forsteId: iGang.forsteId } : null,
        start: ovelse ? { dato: rad.ovelse_dato, tid: String(rad.ovelse_tid).slice(0, 5) } : { dato: rad.dato, tid: String(rad.tid || '').slice(0, 5) },
        tildelinger: tildelinger.map((t) => ({ roleId: t.role_id, userId: t.user_id })),
        kjoreplan: punkter.map((p) => ({
            id: p.id, tittel: p.tittel, type: p.type, notat: p.notat,
            varighetMin: p.varighetMin,
            ...(p.bolk ? { bolk: p.bolk } : {}),
            rolleIder: rollerPerPunkt[p.id] || [],
            rolleNavn: (rollerPerPunkt[p.id] || []).map((id) => rolleNavn[id]).filter(Boolean),
        })),
    };
}

// ---------- Lenken til gjestene (v1.109, src/gjestelenke.js) ----------
// Nøkkelen er IKKE med i tilMoteObjekt: møteobjektet går til API-et, webhooks, live-statusen og maler for alle som ser møtet.
// Den leses bare her, av møtesiden for den som kan redigere og av gjestesiden.

/**
 * Setter (eller fjerner, med null) møtets nøkkel. `hvisIngen`: bare når møtet ikke har en («Lag lenke», så to trykk ikke lager
 * to lenker der den første aldri ble vist). Gir true når noe ble endret.
 */
async function settGjestNokkel(tenantId, moteId, nokkel, { hvisIngen = false } = {}) {
    const [r] = await pool.query(
        `UPDATE meetings SET gjest_nokkel = ? WHERE tenant_id = ? AND id = ?${hvisIngen ? ' AND gjest_nokkel IS NULL' : ''}`,
        [nokkel, tenantId, moteId]
    );
    return r.affectedRows > 0;
}

/** Møtet en nøkkel hører til: { tenantId, moteId, dato }, eller null. Kallstedet sjekker organisasjonen og gyldigheten. */
async function finnVedGjestNokkel(nokkel) {
    if (typeof nokkel !== 'string' || !/^[a-f0-9]{64}$/.test(nokkel)) return null;
    const [[rad]] = await pool.query('SELECT id, tenant_id, dato FROM meetings WHERE gjest_nokkel = ?', [nokkel]);
    return rad ? { tenantId: rad.tenant_id, moteId: rad.id, dato: rad.dato } : null;
}

/** Lenken på et møte: { nokkel, dato }, eller null når møtet ikke har en (eller ikke finnes i organisasjonen). */
async function gjestelenkeFor(tenantId, moteId) {
    const [[rad]] = await pool.query('SELECT gjest_nokkel, dato FROM meetings WHERE tenant_id = ? AND id = ?', [tenantId, moteId]);
    return rad && rad.gjest_nokkel ? { nokkel: rad.gjest_nokkel, dato: rad.dato } : null;
}

module.exports = {
    PUNKTTYPER,
    settGjestNokkel,
    finnVedGjestNokkel,
    gjestelenkeFor,
    hentLovsangsbolker,
    settSceneBeskjed,
    settPlanPublisert,
    erPlanPublisert,
    hentAlle,
    hentForListe,
    finn,
    opprett,
    oppdaterDetaljer,
    slett,
    settTildelinger,
    settSvar,
    bekreftAlleVentende,
    antallVentende,
    leggTilPunkt,
    leggTilPunkter,
    oppdaterPunkt,
    settRekkefolge,
    slettPunkt,
    flyttPunkt,
    settAktivtPunkt,
    hentForWs,
    allePunkter,
    listeMed,
    oppdaterPunktKjapt,
    leggTilEtterAktivt,
    justerAktivtPunkt,
    settVarigheter,
    hentForKontrollrom,
    hentKommende,
    hentForPerson,
    hentForUtenNett,
    hentKommendeVakter,
    hentKopierbare,
    settOvelse,
    livePunkter,
    liveListe,
    liveStart,
    settLiveDel,
    fjernOvelse,
    settPlanbilde,
    settPlanSkjul,
    settSluttTekst,
    FLYTT_OVELSEN,
};
