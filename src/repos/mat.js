/**
 * Matplanlegging: kjøkkentjeneste som bemanningsrolle (v1.43).
 *
 * Tre ting verdt å vite før du endrer noe her:
 *
 * 1. Oppgavemalen er ÉN flat liste per organisasjon, ikke navngitte
 *    varianter som kjøreplan-maler — matlaget har typisk én fast rutine.
 *    Den kopieres inn i et møte ved opprettelse (`kopierMalTilMote`, kalt
 *    fra `src/routes/admin.js`), og møtets rader i `mat_oppgaver` er
 *    deretter HELT LØSREVET fra malen: å endre eller slette en mal-linje
 *    rører aldri allerede opprettede møter, og omvendt. Derfor er malens
 *    rader ekte slettet ved fjerning (ingen historikk som besøkskategoriene
 *    trenger å bevare — den historikken ligger i `mat_oppgaver` selv).
 * 2. `hvemHarTilgang` er den ENE regelen for hvem som ser matboksen på et
 *    møte: admin/ansatt, eller en bruker tildelt en rolle merket
 *    `er_matrolle` PÅ NETTOPP DETTE MØTET. Brukes både av ruten (håndhever)
 *    og av selve visningen — send ALLTID med denne, ikke la malen avgjøre
 *    synlighet på egen hånd (samme lærdom som designbestillingene).
 * 3. `foreslattAntall` er en LESEHJELP, ikke lagret data: den regner ut et
 *    forslag fra snittet av besøkstall for de siste møtene med SAMME TITTEL
 *    (så «Familiegudstjeneste» ikke blander seg med en vanlig søndag), og
 *    lagres aldri i `mat_mote.forventet_antall` med mindre noen aktivt
 *    lagrer et tall. Endres besøkstallene i ettertid, endrer forslaget seg
 *    automatisk — det ville IKKE skjedd hvis forslaget var kopiert inn ved
 *    lagring.
 */
const { pool } = require('../db');

const MAKS_OPPGAVER = 100; // vern mot en uendelig liste ved et uhell, ikke en reell begrensning
const HISTORIKK_MOTER = 8; // antall tidligere møter forslaget regnes fra

// ---------- Tilgang ----------

/**
 * Rene funksjon uten sideeffekt, brukt av BÅDE ruten og malen — se punkt 2
 * i filkommentaren over.
 */
function hvemHarTilgang(bruker, mote, matRolleIder) {
    if (!bruker) return false;
    if (bruker.rolle === 'admin' || bruker.rolle === 'ansatt') return true;
    if (!matRolleIder || matRolleIder.size === 0) return false;
    return mote.tildelinger.some((t) => t.userId === bruker.id && matRolleIder.has(t.roleId));
}

// ---------- Oppgavemal (Innstillinger → Oppsett) ----------

async function hentMaler(tenantId) {
    const [rader] = await pool.query(
        'SELECT id, tekst, rekkefolge FROM mat_oppgave_maler WHERE tenant_id = ? ORDER BY rekkefolge, id',
        [tenantId]
    );
    return rader;
}

async function leggTilMal(tenantId, tekst) {
    const rent = String(tekst || '').trim().slice(0, 255);
    if (!rent) return null;
    const [antall] = await pool.query('SELECT COUNT(*) AS n FROM mat_oppgave_maler WHERE tenant_id = ?', [tenantId]);
    if (antall[0].n >= MAKS_OPPGAVER) return null;
    const [[{ storste }]] = await pool.query(
        'SELECT COALESCE(MAX(rekkefolge), -1) AS storste FROM mat_oppgave_maler WHERE tenant_id = ?',
        [tenantId]
    );
    const [res] = await pool.query(
        'INSERT INTO mat_oppgave_maler (tenant_id, tekst, rekkefolge) VALUES (?, ?, ?)',
        [tenantId, rent, storste + 1]
    );
    return res.insertId;
}

async function endreMal(tenantId, id, tekst) {
    const rent = String(tekst || '').trim().slice(0, 255);
    if (!rent) return false;
    const [res] = await pool.query('UPDATE mat_oppgave_maler SET tekst = ? WHERE tenant_id = ? AND id = ?', [rent, tenantId, id]);
    return res.affectedRows > 0;
}

async function slettMal(tenantId, id) {
    await pool.query('DELETE FROM mat_oppgave_maler WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}

async function flyttMal(tenantId, id, retning) {
    const alle = await hentMaler(tenantId);
    const i = alle.findIndex((m) => m.id === Number(id));
    const j = retning === 'opp' ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= alle.length) return;
    await pool.query('UPDATE mat_oppgave_maler SET rekkefolge = ? WHERE tenant_id = ? AND id = ?', [j, tenantId, alle[i].id]);
    await pool.query('UPDATE mat_oppgave_maler SET rekkefolge = ? WHERE tenant_id = ? AND id = ?', [i, tenantId, alle[j].id]);
}

/**
 * Kopierer malens rader inn i et NYTT møte. Kalles fra møteopprettelsen —
 * se filkommentaren punkt 1 for hvorfor dette er en engangs-kopi og ikke en
 * levende kobling til malen.
 */
async function kopierMalTilMote(tenantId, meetingId) {
    const maler = await hentMaler(tenantId);
    if (maler.length === 0) return;
    for (const m of maler) {
        await pool.query(
            'INSERT INTO mat_oppgaver (meeting_id, tekst, rekkefolge) VALUES (?, ?, ?)',
            [meetingId, m.tekst, m.rekkefolge]
        );
    }
}

// ---------- Møtets egne data ----------

/** Sjekker at møtet faktisk hører til tenanten — hindrer at en id fra en annen organisasjon treffer. */
async function gyldigMote(tenantId, meetingId) {
    const [rader] = await pool.query('SELECT id FROM meetings WHERE tenant_id = ? AND id = ?', [tenantId, meetingId]);
    return rader.length > 0;
}

async function hentOppgaver(tenantId, meetingId) {
    if (!(await gyldigMote(tenantId, meetingId))) return [];
    const [rader] = await pool.query(
        'SELECT id, tekst, rekkefolge, fullfort, fullfort_av, fullfort_tid FROM mat_oppgaver WHERE meeting_id = ? ORDER BY rekkefolge, id',
        [meetingId]
    );
    return rader.map((r) => ({ ...r, fullfort: !!r.fullfort }));
}

async function hentMeny(tenantId, meetingId) {
    if (!(await gyldigMote(tenantId, meetingId))) return { meny: '', forventetAntall: null };
    const [rader] = await pool.query(
        `SELECT mm.meny, mm.forventet_antall FROM mat_mote mm
           JOIN meetings m ON m.id = mm.meeting_id
          WHERE m.tenant_id = ? AND mm.meeting_id = ?`,
        [tenantId, meetingId]
    );
    const r = rader[0];
    return { meny: r ? r.meny || '' : '', forventetAntall: r ? r.forventet_antall : null };
}

async function settMeny(tenantId, meetingId, meny, brukerId) {
    if (!(await gyldigMote(tenantId, meetingId))) return;
    const rent = String(meny || '').trim().slice(0, 2000);
    await pool.query(
        `INSERT INTO mat_mote (meeting_id, meny, oppdatert_av) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE meny = VALUES(meny), oppdatert_av = VALUES(oppdatert_av)`,
        [meetingId, rent || null, brukerId || null]
    );
}

/** Tomt felt sletter det lagrede tallet — matboksen viser da forslaget igjen, ikke 0. */
async function settForventetAntall(tenantId, meetingId, antallRaa, brukerId) {
    if (!(await gyldigMote(tenantId, meetingId))) return;
    const tekst = String(antallRaa == null ? '' : antallRaa).trim();
    const antall = tekst === '' ? null : Number(tekst);
    if (tekst !== '' && (!Number.isInteger(antall) || antall < 0 || antall > 100000)) return;
    await pool.query(
        `INSERT INTO mat_mote (meeting_id, forventet_antall, oppdatert_av) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE forventet_antall = VALUES(forventet_antall), oppdatert_av = VALUES(oppdatert_av)`,
        [meetingId, antall, brukerId || null]
    );
}

/**
 * Snittet av totalt besøkstall (alle kategorier summert) for de siste
 * `HISTORIKK_MOTER` møtene med SAMME TITTEL som holdes FØR dette møtets
 * dato — «Familiegudstjeneste» skal ikke dra ned snittet for en vanlig
 * søndag. Returnerer null uten historikk, i stedet for et misvisende 0.
 */
async function foreslattAntall(tenantId, meetingId) {
    const [motet] = await pool.query('SELECT tittel, dato FROM meetings WHERE tenant_id = ? AND id = ?', [tenantId, meetingId]);
    if (motet.length === 0) return null;
    const { tittel, dato } = motet[0];
    const [rader] = await pool.query(
        `SELECT m.id, COALESCE(SUM(b.antall), NULL) AS sum
           FROM meetings m
           LEFT JOIN besokstall b ON b.meeting_id = m.id
          WHERE m.tenant_id = ? AND m.tittel <=> ? AND m.dato < ? AND m.id <> ?
          GROUP BY m.id
         HAVING sum IS NOT NULL
          ORDER BY m.dato DESC
          LIMIT ?`,
        [tenantId, tittel, dato, meetingId, HISTORIKK_MOTER]
    );
    if (rader.length === 0) return null;
    // mysql2 returnerer SUM(...) som en STRENG (DECIMAL-resultat), ikke et
    // tall — `sum + r.sum` uten Number() ville gjort dette til
    // strengsammenslåing («0» + «70» + «80» + «60» = «0708060»), og delt et
    // helt feil tall på antall møter. Fanget ved faktisk testing i
    // nettleseren (forslaget viste 236020), ikke ved kodelesing.
    const snitt = rader.reduce((sum, r) => sum + Number(r.sum), 0) / rader.length;
    return Math.round(snitt);
}

async function leggTilOppgave(tenantId, meetingId, tekst) {
    if (!(await gyldigMote(tenantId, meetingId))) return null;
    const rent = String(tekst || '').trim().slice(0, 255);
    if (!rent) return null;
    const [antall] = await pool.query('SELECT COUNT(*) AS n FROM mat_oppgaver WHERE meeting_id = ?', [meetingId]);
    if (antall[0].n >= MAKS_OPPGAVER) return null;
    const [[{ storste }]] = await pool.query(
        'SELECT COALESCE(MAX(rekkefolge), -1) AS storste FROM mat_oppgaver WHERE meeting_id = ?',
        [meetingId]
    );
    const [res] = await pool.query(
        'INSERT INTO mat_oppgaver (meeting_id, tekst, rekkefolge) VALUES (?, ?, ?)',
        [meetingId, rent, storste + 1]
    );
    return res.insertId;
}

async function settFullfort(tenantId, meetingId, oppgaveId, fullfort, brukerId) {
    await pool.query(
        `UPDATE mat_oppgaver o
           JOIN meetings m ON m.id = o.meeting_id
            SET o.fullfort = ?, o.fullfort_av = ?, o.fullfort_tid = ?
          WHERE m.tenant_id = ? AND o.meeting_id = ? AND o.id = ?`,
        [fullfort ? 1 : 0, fullfort ? (brukerId || null) : null, fullfort ? new Date() : null, tenantId, meetingId, oppgaveId]
    );
}

async function slettOppgave(tenantId, meetingId, oppgaveId) {
    await pool.query(
        `DELETE o FROM mat_oppgaver o
           JOIN meetings m ON m.id = o.meeting_id
          WHERE m.tenant_id = ? AND o.meeting_id = ? AND o.id = ?`,
        [tenantId, meetingId, oppgaveId]
    );
}

async function flyttOppgave(tenantId, meetingId, oppgaveId, retning) {
    if (!(await gyldigMote(tenantId, meetingId))) return;
    const alle = await hentOppgaver(tenantId, meetingId);
    const i = alle.findIndex((o) => o.id === Number(oppgaveId));
    const j = retning === 'opp' ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= alle.length) return;
    await pool.query('UPDATE mat_oppgaver SET rekkefolge = ? WHERE meeting_id = ? AND id = ?', [j, meetingId, alle[i].id]);
    await pool.query('UPDATE mat_oppgaver SET rekkefolge = ? WHERE meeting_id = ? AND id = ?', [i, meetingId, alle[j].id]);
}

module.exports = {
    hvemHarTilgang,
    hentMaler, leggTilMal, endreMal, slettMal, flyttMal, kopierMalTilMote,
    hentOppgaver, hentMeny, settMeny, settForventetAntall, foreslattAntall,
    leggTilOppgave, settFullfort, slettOppgave, flyttOppgave,
};
