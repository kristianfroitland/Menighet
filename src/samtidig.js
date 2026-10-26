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
 */
const DATO = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Oslo' });

const naa = new Map();    // tenantId -> antall tilkoblet nå
const topper = new Map(); // `${tenantId}|${dato}` -> høyeste siden sist skrevet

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
    const antall = (naa.get(id) || 0) + 1;
    naa.set(id, antall);
    merk(id, antall, tid);
    let apen = true;
    return function frakoble() {
        if (!apen) return;
        apen = false;
        const igjen = (naa.get(id) || 1) - 1;
        if (igjen > 0) naa.set(id, igjen);
        else naa.delete(id);
    };
}

function antallNaa(tenantId) {
    return naa.get(Number(tenantId)) || 0;
}

/**
 * Skriver toppene siden sist med `lagre(tenantId, dato, maks)` og tømmer lista. De som
 * fortsatt er koblet til teller med for dagen i dag (en tilkobling som står over
 * midnatt). Feiler lagringen, legges det som ikke ble skrevet tilbake til neste gang.
 */
async function skrivTopper(lagre, tid = new Date()) {
    for (const [id, antall] of naa) merk(id, antall, tid);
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
