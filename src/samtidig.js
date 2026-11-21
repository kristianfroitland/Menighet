/**
 * Samtidig bruk per organisasjon (v1.60): hvor mange som er koblet til i sanntid
 * akkurat nå — live-visning, notestativ, styring og chat over WebSocket (src/ws.js)
 * — og det høyeste antallet per dag. Grunnlaget for prisen etter «samtidig bruk»
 * (se /master/ressursbruk).
 *
 * I minnet, som resten av ws.js (appen er én prosess), og skrevet til
 * ressursbruk_dag hvert minutt av server.js (`skrivTopper`). En omstart mister
 * høyst det siste minuttets topp. Dagen er norsk tid, så et møte som går over
 * midnatt UTC ikke deles i to.
 *
 * Flere prosesser (v1.95, src/delt.js): hver prosess sender sine tall til de andre når de endres (samlet over et halvt
 * sekund) og hvert 10. sekund. Antallet nå og toppen regnes ut av SUMMEN over alle prosessene; tall fra en prosess som
 * ikke har sagt fra på 30 sekunder, teller ikke. Alle prosessene skriver toppene sine (`GREATEST`, så det tåler at flere
 * skriver det samme).
 */
const delt = require('./delt');
const DATO = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Oslo' });

const naa = new Map();    // tenantId -> antall tilkoblet nå, i DENNE prosessen
const topper = new Map(); // `${tenantId}|${dato}` -> høyeste siden sist skrevet
const andre = new Map();  // prosess -> { tid, antall: { tenantId: n } } (v1.95)
const ANDRE_MAKS_ALDER_MS = 30000;

/** Tilkoblet nå i organisasjonen, i alle prosessene. */
function totalt(id) {
    let n = naa.get(id) || 0;
    const grense = Date.now() - ANDRE_MAKS_ALDER_MS;
    for (const [prosess, a] of andre) {
        if (a.tid < grense) andre.delete(prosess);
        else n += Number(a.antall[id]) || 0;
    }
    return n;
}

let delTimer = null;
function planDeling() {
    if (!delt.erDelt() || delTimer) return;
    delTimer = setTimeout(() => {
        delTimer = null;
        delt.publiser('samtidig', { prosess: delt.PROSESS, antall: Object.fromEntries(naa) });
    }, 500);
    delTimer.unref();
}
setInterval(() => {
    if (delt.erDelt()) delt.publiser('samtidig', { prosess: delt.PROSESS, antall: Object.fromEntries(naa) });
}, 10000).unref();

delt.lytt('samtidig', (d) => {
    if (!d || typeof d.prosess !== 'string' || !d.antall || typeof d.antall !== 'object') return;
    andre.set(d.prosess, { tid: Date.now(), antall: d.antall });
    for (const id of Object.keys(d.antall)) merk(Number(id), totalt(Number(id)));
});

function dagen(tid = new Date()) {
    return DATO.format(tid);
}

function merk(id, antall, tid) {
    const nokkel = `${id}|${dagen(tid)}`;
    if (antall > (topper.get(nokkel) || 0)) topper.set(nokkel, antall);
}

/**
 * Én tilkobling åpnet. Returnerer funksjonen som lukker den — trygg å kalle flere
 * ganger (en socket kan få både «error» og «close»).
 */
function koble(tenantId, tid = new Date()) {
    const id = Number(tenantId);
    if (!Number.isInteger(id) || id <= 0) return () => {};
    naa.set(id, (naa.get(id) || 0) + 1);
    merk(id, totalt(id), tid);
    planDeling();
    let apen = true;
    return function frakoble() {
        if (!apen) return;
        apen = false;
        const igjen = (naa.get(id) || 1) - 1;
        if (igjen > 0) naa.set(id, igjen);
        else naa.delete(id);
        planDeling();
    };
}

function antallNaa(tenantId) {
    return totalt(Number(tenantId));
}

/**
 * Skriver toppene siden sist med `lagre(tenantId, dato, maks)` og tømmer lista. De som
 * fortsatt er koblet til teller med for dagen i dag (en tilkobling som står over
 * midnatt). Feiler lagringen, legges det som ikke ble skrevet tilbake til neste gang.
 */
async function skrivTopper(lagre, tid = new Date()) {
    const ider = new Set(naa.keys());
    for (const a of andre.values()) for (const id of Object.keys(a.antall)) ider.add(Number(id));
    for (const id of ider) {
        const n = totalt(id);
        if (n > 0) merk(id, n, tid);
    }
    const ventende = [...topper.entries()];
    topper.clear();
    for (let i = 0; i < ventende.length; i++) {
        const [nokkel, maks] = ventende[i];
        const [id, dato] = nokkel.split('|');
        try {
            await lagre(Number(id), dato, maks);
        } catch (feil) {
            for (const [n, m] of ventende.slice(i)) {
                if (m > (topper.get(n) || 0)) topper.set(n, m);
            }
            throw feil;
        }
    }
    return ventende.length;
}

module.exports = { koble, antallNaa, skrivTopper, dagen };
