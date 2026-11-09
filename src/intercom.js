/**
 * Intercom (v1.81): walkie-talkie med kanaler, over WebSocket (`/ws/intercom`).
 *
 * Serveren er bare et sentralbord: den tar imot lyd fra den som snakker og sender den videre til dem som lytter på
 * kanalen. Den pakker aldri ut lyden, og lagrer den aldri. Hvem som lytter og snakker på hva, står bare i minnet
 * (appen er én prosess, som resten av ws.js).
 *
 * To slags tilkoblinger, bestemt av tokenet (src/liveAuth.js):
 *  - «bruker»: en person i appen. Lytter på et sett kanaler og snakker på et sett, med én knapp (ptt).
 *  - «base»: en PC med lydkort koblet til et kablet intercomanlegg (admin, eller med i gruppen «Basestasjoner»). Har opptil
 *    MAKS_PORTER porter, én kanal hver; hver port har sin egen lyd inn og ut, og snakker bare på sin kanal.
 *
 * Fem ting å vite:
 *  1. Lyd sendes bare videre mens avsenderen har sagt at de snakker (`ptt`), så det som vises som «snakker», er
 *     nøyaktig det som går ut. Ingen kan lytte i skjul eller snakke uten at det vises.
 *  2. Avsenderens identitet (`kilde`) setter serveren, aldri klienten.
 *  3. Rammene har fast lengde (public/intercom/kodek.js: 4 byte hode + IMA ADPCM, 20 ms ved 16 kHz). Alt annet kastes.
 *  4. En mottaker som ikke klarer å ta unna (`bufferedAmount`), mister rammer i stedet for at serveren fyller minnet.
 *  5. Hvert minutt sjekkes alle som er koblet til, mot databasen: deaktivert, slettet, mistet basetilgangen, modulen
 *     slått av, organisasjonen stengt eller prøveperioden ute → koblet fra. Ellers kunne en som ble fjernet,
 *     fortsatt lytte så lenge tilkoblingen sto.
 *
 * Lukkekoder klienten forstår: 4001 ingen tilgang, 4003 stengt (modul/organisasjon), 4009 for mange tilkoblet.
 */
const { WebSocketServer } = require('ws');
const intercomRepo = require('./repos/intercom');
const usersRepo = require('./repos/users');
const tenantsRepo = require('./repos/tenants');
const samtidig = require('./samtidig');
const { verifiserIntercomToken } = require('./liveAuth');

const RAMME_BYTES = 164; // = IntercomKodek.BYTES
const INN_LENGDE = 4 + RAMME_BYTES; // type, port, sekvens (2), ramme
const MAKS_PORTER = 8;
/** Basestasjonen: admin, eller med i gruppen «Basestasjoner» (`users.intercom_base`). Samme regel som kreverIntercomBase. */
const kanBase = (p) => !!p && (p.rolle === 'admin' || !!p.intercom_base);
const BUFFER_GRENSE = 32 * 1024;
const KALL_PAUSE_MS = 2000;
const STATUS_FORSINKELSE_MS = 50;
const KODE = { tilgang: 4001, stengt: 4003, fullt: 4009 };

const maksPerOrg = () => Number(process.env.INTERCOM_MAKS_PER_ORG) || 40;
const MAKS_PER_PERSON = 4;

const rom = new Map(); // tenantId -> { klienter: Set<ws>, kanaler: Map<id, navn>, nesteKilde, statusTimer }

const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

/** Tokenbøtte: `rate` per sekund, høyst `maks` på lager. Gir false når den er tom. */
function lagBotte(rate, maks) {
    return { rate, maks, igjen: maks, sist: Date.now() };
}
function ta(botte) {
    const naa = Date.now();
    botte.igjen = Math.min(botte.maks, botte.igjen + ((naa - botte.sist) / 1000) * botte.rate);
    botte.sist = naa;
    if (botte.igjen < 1) return false;
    botte.igjen -= 1;
    return true;
}

function nyKilde(r) {
    // 16 bit i lydrammene. Hopper over 0 og en som er i bruk (etter 65 535 tilkoblinger i samme rom).
    const iBruk = new Set();
    for (const c of r.klienter) {
        if (c.kilde) iBruk.add(c.kilde);
        for (const p of c.porter) if (p) iBruk.add(p.kilde);
    }
    do {
        r.nesteKilde = (r.nesteKilde % 65535) + 1;
    } while (iBruk.has(r.nesteKilde));
    return r.nesteKilde;
}

function kanalListe(r) {
    return [...r.kanaler].map(([id, navn]) => ({ id, navn }));
}

/** De oppgitte id-ene som er kanaler i rommet, unike, i rekkefølgen kanalene har. */
function gyldigeKanaler(r, raa) {
    if (!Array.isArray(raa)) return [];
    const onsket = new Set(raa.slice(0, 64).map(Number));
    return [...r.kanaler.keys()].filter((id) => onsket.has(id));
}

function status(r) {
    const personer = [];
    for (const c of r.klienter) {
        if (c.base) {
            c.porter.forEach((p, i) => {
                if (!p) return;
                personer.push({
                    kilde: p.kilde, navn: c.navn, base: true, port: i,
                    lytter: p.motta ? [p.kanal] : [], snakker: p.send ? [p.kanal] : [], ptt: p.ptt,
                });
            });
        } else {
            personer.push({ kilde: c.kilde, navn: c.navn, base: false, lytter: [...c.lytter], snakker: [...c.snakker], ptt: c.ptt });
        }
    }
    return { type: 'status', kanaler: kanalListe(r), personer };
}

function sendJson(ws, melding) {
    if (ws.readyState !== 1) return;
    try { ws.send(JSON.stringify(melding)); } catch { /* på vei ned */ }
}

function planStatus(r) {
    if (r.statusTimer) return;
    r.statusTimer = setTimeout(() => {
        r.statusTimer = null;
        const tekst = JSON.stringify(status(r));
        for (const c of r.klienter) {
            if (c.readyState === 1) {
                try { c.send(tekst); } catch { /* på vei ned */ }
            }
        }
    }, STATUS_FORSINKELSE_MS);
}

/** Kanalene i `kanaler` som mottakeren tar imot lyd på. */
function mottarPa(c, kanaler) {
    if (c.base) {
        const treff = [];
        for (const p of c.porter) {
            if (p && p.motta && kanaler.includes(p.kanal) && !treff.includes(p.kanal)) treff.push(p.kanal);
        }
        return treff;
    }
    return kanaler.filter((k) => c.lytter.has(k));
}

function lyd(ws, data) {
    const r = rom.get(ws.tenantId);
    if (!r || data.length !== INN_LENGDE || data[0] !== 1) return;
    // Hodet i selve rammen: forrige verdi (int16) og trinn (0–88), så en byte som alltid er 0.
    if (data[6] > 88 || data[7] !== 0) return;
    const port = data[1];
    let kilde;
    let kanaler;
    if (ws.base) {
        const p = ws.porter[port];
        if (!p || !p.send || !p.ptt) return;
        kilde = p.kilde;
        kanaler = [p.kanal];
    } else {
        if (port !== 0 || !ws.ptt || ws.snakker.size === 0) return;
        kilde = ws.kilde;
        kanaler = [...ws.snakker];
    }
    const botte = ws.lydBotter[port] || (ws.lydBotter[port] = lagBotte(60, 60));
    if (!ta(botte)) return;
    for (const c of r.klienter) {
        if (c === ws || c.readyState !== 1) continue;
        const treff = mottarPa(c, kanaler);
        if (!treff.length || c.bufferedAmount > BUFFER_GRENSE) continue;
        const ut = Buffer.allocUnsafe(6 + 4 * treff.length + RAMME_BYTES);
        ut[0] = 1;
        ut.writeUInt16BE(kilde, 1);
        ut[3] = data[2];
        ut[4] = data[3];
        ut[5] = treff.length;
        treff.forEach((k, i) => ut.writeUInt32BE(k, 6 + 4 * i));
        data.copy(ut, 6 + 4 * treff.length, 4);
        try { c.send(ut, { binary: true }); } catch { /* på vei ned */ }
    }
}

function melding(ws, m) {
    const r = rom.get(ws.tenantId);
    if (!r || !m || typeof m !== 'object') return;
    switch (m.type) {
        case 'lytt':
            if (ws.base) return;
            ws.lytter = new Set(gyldigeKanaler(r, m.kanaler));
            break;
        case 'snakk':
            if (ws.base) return;
            ws.snakker = new Set(gyldigeKanaler(r, m.kanaler));
            break;
        case 'ptt': {
            const paa = m.paa === true;
            if (ws.base) {
                const p = ws.porter[Number(m.port)];
                if (!p) return;
                const ny = paa && p.send;
                if (p.ptt === ny) return;
                p.ptt = ny;
            } else {
                if (ws.ptt === paa) return;
                ws.ptt = paa;
            }
            break;
        }
        case 'porter': {
            if (!ws.base || !Array.isArray(m.porter)) return;
            const brukt = new Set();
            const nye = [];
            m.porter.slice(0, MAKS_PORTER).forEach((raa, i) => {
                const kanal = Number(raa && raa.kanal);
                if (!r.kanaler.has(kanal) || brukt.has(kanal)) { nye[i] = null; return; }
                brukt.add(kanal);
                const gammel = ws.porter[i];
                nye[i] = {
                    kanal,
                    send: raa.send !== false,
                    motta: raa.motta !== false,
                    ptt: false,
                    // Samme port på samme kanal beholder kilden, så de andre ikke ser en ny «person» hver gang
                    // basestasjonen justerer noe.
                    kilde: gammel && gammel.kanal === kanal ? gammel.kilde : nyKilde(r),
                };
            });
            ws.porter = nye;
            break;
        }
        case 'kall': {
            const kanal = Number(m.kanal);
            if (!r.kanaler.has(kanal)) return;
            const naa = Date.now();
            if (naa - (ws.sistKall || 0) < KALL_PAUSE_MS) return;
            ws.sistKall = naa;
            const ut = { type: 'kall', kanal, navn: ws.navn, kilde: ws.base ? null : ws.kilde };
            for (const c of r.klienter) {
                if (c !== ws && !c.base && c.lytter.has(kanal)) sendJson(c, ut);
            }
            return;
        }
        default:
            return;
    }
    planStatus(r);
}

/** Lukker med en kode klienten forstår. `terminate` etter et sekund, i tilfelle den andre siden aldri svarer. */
function kast(ws, kode) {
    try { ws.close(kode); } catch { /* allerede lukket */ }
    setTimeout(() => { try { ws.terminate(); } catch { /* lukket */ } }, 1000).unref();
}

async function haandter(req, socket, head, url) {
    const v = verifiserIntercomToken(url.searchParams.get('token') || '');
    if (!v) {
        socket.destroy();
        return;
    }
    let bruker;
    let tenant;
    let kanaler;
    try {
        [bruker, tenant, kanaler] = await Promise.all([
            usersRepo.finn(v.tenantId, v.userId),
            tenantsRepo.hentTenantVedId(v.tenantId),
            intercomRepo.hentKanaler(v.tenantId),
        ]);
    } catch {
        socket.destroy();
        return;
    }
    const stengt = !tenant || tenant.status !== 'active' || !tenant.moduler.has('intercom') || (tenant.prove && tenant.prove.utlopt);
    const ingenTilgang = !bruker || bruker.status !== 'active' || (v.base && !kanBase(bruker));
    if (stengt || ingenTilgang) {
        socket.destroy();
        return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
        if (!rom.has(v.tenantId)) rom.set(v.tenantId, { klienter: new Set(), kanaler: new Map(), nesteKilde: 0, statusTimer: null });
        const r = rom.get(v.tenantId);
        r.kanaler = new Map(kanaler.map((k) => [k.id, k.navn]));

        let antallPerson = 0;
        for (const c of r.klienter) if (c.userId === v.userId) antallPerson++;
        if (r.klienter.size >= maksPerOrg() || antallPerson >= MAKS_PER_PERSON) {
            kast(ws, KODE.fullt);
            if (!r.klienter.size) rom.delete(v.tenantId);
            return;
        }

        Object.assign(ws, {
            tenantId: v.tenantId,
            userId: v.userId,
            navn: String(bruker.navn || '').slice(0, 80),
            base: v.base,
            lytter: new Set(),
            snakker: new Set(),
            ptt: false,
            porter: [],
            kilde: 0,
            lydBotter: [],
            meldingBotte: lagBotte(20, 40),
            lever: true,
        });
        if (!v.base) ws.kilde = nyKilde(r);
        r.klienter.add(ws);
        const frakoble = samtidig.koble(v.tenantId);

        ws.on('pong', () => { ws.lever = true; });
        ws.on('error', () => ws.terminate());
        ws.on('close', () => {
            frakoble();
            r.klienter.delete(ws);
            if (r.klienter.size === 0) {
                if (r.statusTimer) clearTimeout(r.statusTimer);
                if (rom.get(v.tenantId) === r) rom.delete(v.tenantId);
            } else {
                planStatus(r);
            }
        });
        ws.on('message', (data, erBinaer) => {
            if (erBinaer) return lyd(ws, data);
            if (!ta(ws.meldingBotte)) return;
            let m;
            try { m = JSON.parse(data.toString()); } catch { return; }
            melding(ws, m);
        });

        sendJson(ws, { type: 'velkommen', kilde: ws.kilde || null, base: ws.base, navn: ws.navn, kanaler: kanalListe(r), maksPorter: MAKS_PORTER });
        planStatus(r);
    });
}

/** Kalles fra ruten når admin har endret kanalene: alle som er koblet til, får den nye lista med én gang. */
async function oppdaterKanaler(tenantId) {
    const r = rom.get(Number(tenantId));
    if (!r) return;
    const kanaler = await intercomRepo.hentKanaler(tenantId);
    r.kanaler = new Map(kanaler.map((k) => [k.id, k.navn]));
    for (const c of r.klienter) {
        c.lytter = new Set([...c.lytter].filter((k) => r.kanaler.has(k)));
        c.snakker = new Set([...c.snakker].filter((k) => r.kanaler.has(k)));
        c.porter = c.porter.map((p) => (p && r.kanaler.has(p.kanal) ? p : null));
    }
    planStatus(r);
}

/** Sjekken hvert minutt (se 5 øverst). Eksportert, så testene kan kjøre den uten å vente. */
async function sjekkAlle() {
    if (!rom.size) return;
    const tenantIder = [...rom.keys()];
    const [organisasjoner, moduler] = await Promise.all([
        intercomRepo.hentOrganisasjoner(tenantIder),
        tenantsRepo.hentModulerForAlle(),
    ]);
    for (const [tenantId, r] of rom) {
        const org = organisasjoner.get(tenantId);
        const stengt = !org || !org.aktiv || org.proveUte || !tenantsRepo.harModulIKart(moduler, tenantId, 'intercom');
        const personer = await intercomRepo.hentPersoner(tenantId, [...new Set([...r.klienter].map((c) => c.userId))]);
        let endret = false;
        for (const c of r.klienter) {
            const p = personer.get(c.userId);
            if (stengt) kast(c, KODE.stengt);
            else if (!p || p.status !== 'active' || (c.base && !kanBase(p))) kast(c, KODE.tilgang);
            else if (p.navn !== c.navn) {
                c.navn = String(p.navn || '').slice(0, 80);
                endret = true;
            }
        }
        if (endret) planStatus(r);
    }
}

let startet = false;
function startTimere() {
    if (startet) return;
    startet = true;
    // Hjerteslag (Cloudflare kutter stille tilkoblinger etter 100 s), og en som ikke svarte på forrige, er borte:
    // da forsvinner den fra «hvem er inne» innen ett minutt, ikke når TCP en gang gir opp.
    setInterval(() => {
        for (const c of wss.clients) {
            if (!c.lever) { c.terminate(); continue; }
            c.lever = false;
            try { c.ping(); } catch { /* på vei ned */ }
        }
    }, Number(process.env.WS_HJERTESLAG_MS) || 30000).unref();
    setInterval(() => {
        sjekkAlle().catch((feil) => console.error('Intercom: sjekken av tilkoblede feilet:', feil.message));
    }, Number(process.env.INTERCOM_SJEKK_MS) || 60000).unref();
}

module.exports = { haandter, oppdaterKanaler, sjekkAlle, startTimere, MAKS_PORTER, RAMME_BYTES, KODE };
