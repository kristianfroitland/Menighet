/**
 * Statiske filer med fingeravtrykk (v1.61).
 *
 * `eiendel('/style.css')` gir `/style.css?v=<10 tegn av SHA-256 av fila>`. Adressen endres
 * når innholdet endres, så nettleseren kan beholde fila i et år uten å spørre igjen.
 * Før spurte den om style.css (112 kB) ved hver eneste sidevisning (max-age=0).
 *
 * Det lange hurtigbufferet gis bare når ?v= er fingeravtrykket fila har NÅ. En gammel
 * side som ber om en ny fil med det gamle avtrykket (eller en som skriver hva som helst),
 * får vanlig revalidering — ellers kunne en utdatert adresse bli husket med feil innhold.
 * Uten ?v= er alt som før (ETag og max-age=0), så ikoner og sw.js er urørt.
 *
 * Avtrykket regnes på nytt når fila endres på disken (endret-tid eller størrelse), så en
 * dev-server viser ny CSS uten omstart. Ellers huskes det.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PUBLIC = path.join(__dirname, '..', 'public');
const FONTER = path.join(PUBLIC, 'fonter') + path.sep;
const ETT_AAR = 'public, max-age=31536000, immutable';
const minne = new Map(); // full sti → { mtimeMs, size, v }

function avtrykk(fil) {
    const st = fs.statSync(fil);
    let m = minne.get(fil);
    if (!m || m.mtimeMs !== st.mtimeMs || m.size !== st.size) {
        m = { mtimeMs: st.mtimeMs, size: st.size, v: crypto.createHash('sha256').update(fs.readFileSync(fil)).digest('hex').slice(0, 10) };
        minne.set(fil, m);
    }
    return m.v;
}

/** Adressen til en fil i public/ med fingeravtrykk. Finnes ikke fila, adressen som den er. */
function eiendel(sti) {
    const fil = path.join(PUBLIC, sti);
    if (!sti.startsWith('/') || !fil.startsWith(PUBLIC + path.sep)) return sti;
    try {
        return `${sti}?v=${avtrykk(fil)}`;
    } catch {
        return sti;
    }
}

/** `setHeaders` for express.static: et år når ?v= er filas avtrykk nå, ellers som før. */
function settHurtigbuffer(res, fil) {
    // Skriftfilene (v1.90) har versjonen i navnet (fraunces-latin-v38.woff2), så innholdet bak et navn endres
    // aldri. CSS kan ikke bruke eiendel(), så de får et år ut fra navnet.
    if (fil.startsWith(FONTER) && fil.endsWith('.woff2')) {
        res.setHeader('Cache-Control', ETT_AAR);
        return;
    }
    const v = res.req && res.req.query ? res.req.query.v : undefined;
    if (typeof v !== 'string') return;
    try {
        if (v === avtrykk(fil)) res.setHeader('Cache-Control', ETT_AAR);
    } catch { /* fila forsvant mellom oppslag og svar — vanlig revalidering */ }
}

module.exports = { eiendel, settHurtigbuffer, ETT_AAR };
