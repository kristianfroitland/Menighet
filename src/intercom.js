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
 *  6. Tilgang per kanal (v1.83): «alle» eller bare de som er lagt til (admin og basestasjonen alltid), `ws.tilgang`.
 *     Hver person får sin EGEN status (`statusFor`): bare kanalene de får bruke, og ingen direkte samtaler mellom andre.
 *  7. Varsel (bjella og push) til dem som er lagt til i en kanal når noen begynner å snakke eller kaller der, og de ikke er
 *     inne i intercomen (høyst én gang per AKTIVITET_PAUSE_MS per kanal og person). Direkte (`direkteTil`): lyden går bare
 *     til den ene personens tilkoblinger; er de ikke inne, kan et kall sende «X vil snakke med deg».
 *
 *  8. Uten internett (v1.89): enhetene på samme nett har direkte forbindelser til hverandre (WebRTC, datakanal), som tar
 *     over når serveren ikke svarer. Serveren formidler bare oppkoblingen (`rtc`) mellom to tilkoblinger i samme
 *     organisasjon, og forteller hver tilkobling hvem den kan lenke seg til og hvilke kanaler de har felles (`lokalt` i
 *     statusen). Hver tilkobling har en fast id (`lokalId`), laget av en hemmelighet nettleseren velger og bundet til
 *     personen, så den er den samme etter en ny oppkobling og kan ikke lages av en annen. Den som blir kastet ut, står i
 *     `ute`, og de andre lukker lenken dit. Se public/intercom/lokal.js.
 *
 *  9. Flere prosesser (v1.95, src/delt.js): hver prosess har sine egne tilkoblinger (`r.klienter`) og et SPEIL av dem i de
 *     andre prosessene (`speil`), som hver prosess sender gjennom Redis når noe endres hos den (`endret` → `planDeling`) og
 *     hvert 5. sekund. Statusen, grensene, reserven og «er inne» regnes over begge (`alle`); lyd, kall og meldinger leveres
 *     bare til egne tilkoblinger, og det samme sendes til de andre prosessene, som leverer til sine etter de samme reglene.
 *     Kildene (16 bit) deles i blokker, én per prosess, så to prosesser aldri gir samme kilde. Uten Redis er speilet tomt,
 *     og alt er som før.
 *
 * Lukkekoder klienten forstår: 4001 ingen tilgang, 4003 stengt (modul/organisasjon), 4009 for mange tilkoblet. 1012 betyr
 * at prosessen starter på nytt (en ny versjon); klienten kobler til igjen og havner i en annen prosess.
 */
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { config } = require('./config');
const intercomRepo = require('./repos/intercom');
const usersRepo = require('./repos/users');
const tenantsRepo = require('./repos/tenants');
const samtidig = require('./samtidig');
const varsling = require('./varsling');
const delt = require('./delt');
const { verifiserIntercomToken } = require('./liveAuth');
const { avvis, oppgrader } = require('./wsAvslag');

const RAMME_BYTES = 164; // = IntercomKodek.BYTES
const INN_LENGDE = 4 + RAMME_BYTES; // type, port, sekvens (2), ramme
const MAKS_PORTER = 8;
/** Basestasjonen: admin, eller med i gruppen «Basestasjoner» (`users.intercom_base`). Samme regel som kreverIntercomBase. */
const kanBase = (p) => !!p && (p.rolle === 'admin' || !!p.intercom_base);
const BUFFER_GRENSE = 32 * 1024;
const KALL_PAUSE_MS = 2000;
// Varsel til dem som er lagt til i en kanal (v1.83): høyst så ofte per kanal og person. Et kall og et direkte kall oftere.
const AKTIVITET_PAUSE_MS = () => Number(process.env.INTERCOM_VARSEL_MS) || 10 * 60 * 1000;
const KALL_VARSEL_PAUSE_MS = 60 * 1000;
const STATUS_FORSINKELSE_MS = 50;
const KODE = { tilgang: 4001, stengt: 4003, fullt: 4009 };

const maksPerOrg = () => Number(process.env.INTERCOM_MAKS_PER_ORG) || 40;
const MAKS_PER_PERSON = 4;

// Uten internett (v1.89). INTERCOM_LOKAL=0 slår reserven av uten en ny utgave. De første LOKAL_MAKS tilkoblingene i en
// organisasjon lenker seg til hverandre (alle til alle, så tallet må være lite). En som er kastet ut, huskes i UTE_MS.
const lokalPa = () => process.env.INTERCOM_LOKAL !== '0';
const lokalMaks = () => Number(process.env.INTERCOM_LOKAL_MAKS) || 16;
const UTE_MS = 15 * 60 * 1000;
const SDP_MAKS = 6000;

/**
 * Tilkoblingens id i reserven: den samme så lenge siden står oppe (hemmeligheten velges av nettleseren), og bundet til
 * organisasjonen, personen og typen, så ingen annen kan lage den.
 */
function lokalIdFor(ws, nokkel) {
    if (typeof nokkel !== 'string' || !/^[a-f0-9]{32}$/.test(nokkel)) return null;
    return crypto.createHmac('sha256', config.sessionSecret)
        .update(`intercom-lokal:${ws.tenantId}:${ws.userId}:${ws.base ? 'b' : 'p'}:${nokkel}`).digest('hex').slice(0, 20);
}

/**
 * Tilkoblingene som er med i reserven: de første med en id, i den rekkefølgen de kom. Over alle prosessene (v1.95), sortert
 * på når de kom, så hver prosess kommer fram til det samme nettet.
 */
function lokaltNett(r) {
    const kandidater = alle(r).filter((c) => c.lokalId && c.readyState === 1)
        .sort((a, b) => (a.kom || 0) - (b.kom || 0) || String(a.id || '').localeCompare(String(b.id || '')));
    return new Set(kandidater.slice(0, lokalMaks()));
}

/**
 * Bare adresser på lokalnettet i et tilbud om en direkte forbindelse. Nettleseren legger ved ALLE adressene sine, også en
 * offentlig IPv6-adresse: uten dette fikk de andre i organisasjonen adressen til en som sitter hjemme, og «reserven» kunne
 * gått over internett (og sagt «klar» om en som ikke er på nettet i kirken). Slipper gjennom: private IPv4-adresser,
 * lenkelokale og unike lokale IPv6-adresser, og nettleserens skjulte navn (`<uuid>.local`, som bare kan slås opp på samme
 * nett). `c=`-linja har enhetens foretrukne adresse og nulles; forbindelsen bruker bare kandidatene.
 */
const PRIVAT_V4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/;
function lokalAdresse(adresse) {
    const a = String(adresse || '').toLowerCase();
    if (/^[a-f0-9-]{8,64}\.local$/.test(a)) return true;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(a)) return PRIVAT_V4.test(a);
    return /^(fe[89ab][0-9a-f]|f[cd][0-9a-f]{2}):[0-9a-f:]+$/.test(a);
}
function rensSdp(sdp) {
    return sdp.split(/\r?\n/).map((linje) => {
        if (linje.startsWith('c=')) return 'c=IN IP4 0.0.0.0';
        if (!linje.startsWith('a=candidate:')) return linje;
        // a=candidate:<id> <komponent> <transport> <prioritet> <adresse> <port> typ <type> ...
        const d = linje.split(' ');
        return d[6] === 'typ' && d[7] === 'host' && lokalAdresse(d[4]) ? linje : null;
    }).filter((linje) => linje !== null).join('\r\n');
}

/** To personer kan alltid snakke direkte. En basestasjon lenkes bare til dem den har en kanal felles med. */
function kanLenke(a, b) {
    if (!a.base && !b.base) return true;
    for (const k of a.tilgang) if (b.tilgang.has(k)) return true;
    return false;
}

// tenantId -> { tenantId, klienter: Set<ws> (bare DENNE prosessens), kanaler: Map<id, {id, navn, tilgang}>,
//              medlemmer: Map<kanalId, Map<userId, varsle>>, rolletilgang: Map<kanalId, Set<userId>> (v1.92), basePath,
//              nesteKilde, statusTimer, delTimer }
const rom = new Map();

// Tilkoblingene i de ANDRE prosessene (v1.95): tenantId -> Map<prosess, { tid, klienter: [speil] }>. Et speil som ikke er
// fornyet på SPEIL_MAKS_ALDER_MS, er borte (prosessen døde uten å si fra).
const speil = new Map();
// Kortere i testene (test-prosesser).
const SPEIL_MAKS_ALDER_MS = Number(process.env.INTERCOM_SPEIL_MS) || 15000;
const DEL_HVERT_MS = Number(process.env.INTERCOM_DEL_MS) || 5000;
// Egne tilkoblinger etter id, for meldinger fra de andre prosessene (`ic:send`, `ic:kast`).
const lokale = new Map();
let lopenr = 0;
// Kildene denne prosessen gir (se 9 øverst). Uten Redis: hele rommet.
let kildeFra = 1;
let kildeTil = 65535;
// Kastet ut av reserven (v1.89), per organisasjon: lokalId -> tid. Utenfor rommet, så det gjelder også et rom som lages senere.
const uteKart = new Map();
function uteFor(tenantId) {
    if (!uteKart.has(tenantId)) uteKart.set(tenantId, new Map());
    return uteKart.get(tenantId);
}

function speilFor(tenantId) {
    const per = speil.get(tenantId);
    if (!per) return [];
    const grense = Date.now() - SPEIL_MAKS_ALDER_MS;
    const ut = [];
    for (const [prosess, s] of per) {
        if (s.tid < grense) per.delete(prosess);
        else ut.push(...s.klienter);
    }
    if (!per.size) speil.delete(tenantId);
    return ut;
}

/** Alle i rommet: denne prosessens tilkoblinger og speilet av de andres. */
function alle(r) {
    return r.tenantId === undefined ? [...r.klienter] : [...r.klienter, ...speilFor(r.tenantId)];
}

function tilSpeil(c) {
    return {
        id: c.id, kom: c.kom, userId: c.userId, navn: c.navn, base: c.base, admin: c.admin, tilgang: [...c.tilgang],
        lytter: [...c.lytter], snakker: [...c.snakker], ptt: c.ptt, porter: c.porter, kilde: c.kilde, direkteTil: c.direkteTil,
        lokalId: c.lokalId,
    };
}

function fraSpeil(d, prosess) {
    return {
        ...d, fjern: true, prosess, readyState: 1, porter: Array.isArray(d.porter) ? d.porter : [],
        tilgang: new Set(d.tilgang), lytter: new Set(d.lytter), snakker: new Set(d.snakker),
    };
}

/** Denne prosessens tilkoblinger i rommet, til de andre prosessene (kort etter en endring, og hvert DEL_HVERT_MS). */
function planDeling(r) {
    if (!delt.erDelt() || r.tenantId === undefined || r.delTimer) return;
    r.delTimer = setTimeout(() => {
        r.delTimer = null;
        delDenne(r.tenantId, r);
    }, 20);
}
function delDenne(tenantId, r) {
    const klienter = r ? [...r.klienter].filter((c) => c.readyState === 1).map(tilSpeil) : [];
    delt.publiser('ic:rom', { prosess: delt.PROSESS, tenantId, klienter });
}

/** Noe er endret hos en av DENNE prosessens tilkoblinger: ny status til egne, og speilet til de andre prosessene. */
function endret(r) {
    planStatus(r);
    planDeling(r);
}

// 8192: et tilbud om en direkte forbindelse (v1.89) er noen kB på en maskin med mange nettverkskort. Lyden er 168 byte.
const wss = new WebSocketServer({ noServer: true, maxPayload: 8192 });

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
    // 16 bit i lydrammene. Hopper over 0 og en som er i bruk (etter 65 535 tilkoblinger i samme rom). Med flere prosesser
    // (v1.95) bare innenfor denne prosessens blokk, så de andre aldri gir den samme.
    const iBruk = new Set();
    for (const c of r.klienter) {
        if (c.kilde) iBruk.add(c.kilde);
        for (const p of c.porter) if (p) iBruk.add(p.kilde);
    }
    do {
        r.nesteKilde = r.nesteKilde < kildeFra || r.nesteKilde >= kildeTil ? kildeFra : r.nesteKilde + 1;
    } while (iBruk.has(r.nesteKilde));
    return r.nesteKilde;
}

/** Kanalene denne tilkoblingen får bruke, med om personen er lagt til og vil ha varsel. */
function kanalListe(r, ws) {
    return [...r.kanaler.values()].filter((k) => ws.tilgang.has(k.id)).map((k) => {
        const m = r.medlemmer.get(k.id);
        return { id: k.id, navn: k.navn, medlem: !!m && m.has(ws.userId), varsle: !!m && m.get(ws.userId) === true };
    });
}

/** Hvilke kanaler tilkoblingen får bruke (regelen står i intercomRepo.harTilgang), og det den ikke lenger får, tas bort. */
function beregnTilgang(r, ws) {
    ws.tilgang = new Set([...r.kanaler.values()]
        .filter((k) => intercomRepo.harTilgang(k, r.medlemmer, ws.userId, { admin: ws.admin, base: ws.base, roller: r.rolletilgang }))
        .map((k) => k.id));
    ws.lytter = new Set([...ws.lytter].filter((k) => ws.tilgang.has(k)));
    ws.snakker = new Set([...ws.snakker].filter((k) => ws.tilgang.has(k)));
    ws.porter = ws.porter.map((p) => (p && ws.tilgang.has(p.kanal) ? p : null));
}

/** De oppgitte id-ene som er kanaler tilkoblingen får bruke, unike, i rekkefølgen kanalene har. */
function gyldigeKanaler(r, raa, ws) {
    if (!Array.isArray(raa)) return [];
    const onsket = new Set(raa.slice(0, 64).map(Number));
    return [...r.kanaler.keys()].filter((id) => onsket.has(id) && ws.tilgang.has(id));
}

/**
 * Statusen slik `seer` skal se den: bare kanalene seeren får bruke, og ingen direkte samtale mellom andre. Den som får
 * en direkte samtale, ser `direkte: true` på den som snakker (og ikke at den snakker på en kanal).
 */
function statusFor(r, seer, nett) {
    const synlig = (k) => seer.tilgang.has(k);
    const personer = [];
    for (const c of alle(r)) {
        if (c.base) {
            c.porter.forEach((p, i) => {
                if (!p || !synlig(p.kanal)) return;
                personer.push({
                    kilde: p.kilde, navn: c.navn, base: true, port: i, lokalId: c.lokalId || undefined,
                    lytter: p.motta ? [p.kanal] : [], snakker: p.send ? [p.kanal] : [], ptt: p.ptt,
                });
            });
        } else {
            const direkte = !!c.direkteTil;
            personer.push({
                kilde: c.kilde, userId: c.userId, navn: c.navn, base: false, lokalId: c.lokalId || undefined,
                lytter: [...c.lytter].filter(synlig), snakker: direkte ? [] : [...c.snakker].filter(synlig),
                ptt: c.ptt && !direkte,
                direkte: direkte && c.ptt && c.direkteTil === seer.userId ? true : undefined,
            });
        }
    }
    const status = { type: 'status', kanaler: kanalListe(r, seer), personer };
    // Reserven (v1.89): hvem seeren kan lenke seg til, med kanalene de to har felles, og hvem som er kastet ut.
    if (nett) {
        status.lokalt = {
            meg: seer.lokalId || null,
            andre: nett.has(seer)
                ? [...nett].filter((c) => c !== seer && kanLenke(seer, c))
                    .map((c) => ({ id: c.lokalId, userId: c.userId, navn: c.navn, base: c.base, tilgang: [...c.tilgang].filter(synlig) }))
                : [],
            ute: [...uteFor(r.tenantId).keys()],
        };
    }
    return status;
}

function sendJson(ws, melding) {
    if (ws.readyState !== 1) return;
    try { ws.send(JSON.stringify(melding)); } catch { /* på vei ned */ }
}

function planStatus(r) {
    if (r.statusTimer) return;
    r.statusTimer = setTimeout(() => {
        r.statusTimer = null;
        const grense = Date.now() - UTE_MS;
        const ute = uteFor(r.tenantId);
        for (const [id, tid] of ute) if (tid < grense) ute.delete(id);
        const nett = lokalPa() ? lokaltNett(r) : null;
        for (const c of r.klienter) {
            if (c.readyState === 1) {
                try { c.send(JSON.stringify(statusFor(r, c, nett))); } catch { /* på vei ned */ }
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
        if (port !== 0 || !ws.ptt) return;
        kilde = ws.kilde;
        if (ws.direkteTil) kanaler = null;
        else if (ws.snakker.size === 0) return;
        else kanaler = [...ws.snakker];
    }
    const botte = ws.lydBotter[port] || (ws.lydBotter[port] = lagBotte(60, 60));
    if (!ta(botte)) return;
    const ramme = data.subarray(4);
    lever(r, ws, kilde, data[2], data[3], kanaler, ws.direkteTil, ramme);
    if (delt.erDelt()) delt.publiserLyd(pakkLyd(ws.tenantId, kilde, data[2], data[3], kanaler, ws.direkteTil, ramme));
}

/**
 * Lyden til denne prosessens tilkoblinger: på kanalene til dem som lytter der, eller direkte (v1.83) bare til den ene
 * personens tilkoblinger (ingen kanaler i hodet, n = 0). Aldri til avsenderen selv (null når lyden kom fra en annen prosess).
 */
function lever(r, avsender, kilde, s0, s1, kanaler, direkteTil, ramme) {
    if (!kanaler) {
        for (const c of r.klienter) {
            if (c === avsender || c.base || c.userId !== direkteTil || c.readyState !== 1 || c.bufferedAmount > BUFFER_GRENSE) continue;
            const ut = Buffer.allocUnsafe(6 + RAMME_BYTES);
            ut[0] = 1;
            ut.writeUInt16BE(kilde, 1);
            ut[3] = s0;
            ut[4] = s1;
            ut[5] = 0;
            ramme.copy(ut, 6, 0, RAMME_BYTES);
            try { c.send(ut, { binary: true }); } catch { /* på vei ned */ }
        }
        return;
    }
    for (const c of r.klienter) {
        if (c === avsender || c.readyState !== 1) continue;
        const treff = mottarPa(c, kanaler);
        if (!treff.length || c.bufferedAmount > BUFFER_GRENSE) continue;
        const ut = Buffer.allocUnsafe(6 + 4 * treff.length + RAMME_BYTES);
        ut[0] = 1;
        ut.writeUInt16BE(kilde, 1);
        ut[3] = s0;
        ut[4] = s1;
        ut[5] = treff.length;
        treff.forEach((k, i) => ut.writeUInt32BE(k, 6 + 4 * i));
        ramme.copy(ut, 6 + 4 * treff.length, 0, RAMME_BYTES);
        try { c.send(ut, { binary: true }); } catch { /* på vei ned */ }
    }
}

/** Lyden til de andre prosessene: [organisasjon u32][kilde u16][sekvens 2][n u8, 255 = direkte][kanaler u32 × n | person u32][ramme]. */
function pakkLyd(tenantId, kilde, s0, s1, kanaler, direkteTil, ramme) {
    const n = kanaler ? kanaler.length : 1;
    const ut = Buffer.allocUnsafe(10 + 4 * n + RAMME_BYTES);
    ut.writeUInt32BE(tenantId, 0);
    ut.writeUInt16BE(kilde, 4);
    ut[6] = s0;
    ut[7] = s1;
    ut[8] = kanaler ? kanaler.length : 255;
    ut[9] = 0;
    if (kanaler) kanaler.forEach((k, i) => ut.writeUInt32BE(k, 10 + 4 * i));
    else ut.writeUInt32BE(direkteTil, 10);
    ramme.copy(ut, 10 + 4 * n, 0, RAMME_BYTES);
    return ut;
}

function lydFraAndre(pakke) {
    if (pakke.length < 10 + RAMME_BYTES) return;
    const r = rom.get(pakke.readUInt32BE(0));
    if (!r) return;
    const n = pakke[8];
    const antall = n === 255 ? 1 : n;
    if (pakke.length !== 10 + 4 * antall + RAMME_BYTES) return;
    const kanaler = n === 255 ? null : Array.from({ length: n }, (_, i) => pakke.readUInt32BE(10 + 4 * i));
    const direkteTil = n === 255 ? pakke.readUInt32BE(10) : null;
    lever(r, null, pakke.readUInt16BE(4), pakke[6], pakke[7], kanaler, direkteTil, pakke.subarray(10 + 4 * antall));
}

function melding(ws, m) {
    const r = rom.get(ws.tenantId);
    if (!r || !m || typeof m !== 'object') return;
    switch (m.type) {
        case 'lytt':
            if (ws.base) return;
            ws.lytter = new Set(gyldigeKanaler(r, m.kanaler, ws));
            break;
        case 'snakk':
            if (ws.base) return;
            ws.snakker = new Set(gyldigeKanaler(r, m.kanaler, ws));
            break;
        case 'ptt': {
            const paa = m.paa === true;
            if (ws.base) {
                const p = ws.porter[Number(m.port)];
                if (!p) return;
                const ny = paa && p.send;
                if (p.ptt === ny) return;
                p.ptt = ny;
                if (ny) varsleAktivitet(r, ws, [p.kanal], 'aktivitet');
            } else {
                if (ws.ptt === paa) return;
                ws.ptt = paa;
                if (paa && !ws.direkteTil) varsleAktivitet(r, ws, [...ws.snakker], 'aktivitet');
            }
            break;
        }
        case 'puls':
            // Klientens egen sjekk av at serveren svarer (v1.89): uten svar på to pulser regner den nettet som borte.
            sendJson(ws, { type: 'puls' });
            return;
        case 'lokal': {
            // Tilkoblingen melder seg til reserven. Samme id fra før er den samme siden som har koblet til på nytt:
            // den gamle tilkoblingen er død (nettet falt ut), også om serveren ikke har merket det ennå.
            if (!lokalPa()) return;
            const id = lokalIdFor(ws, m.nokkel);
            if (!id || ws.lokalId === id) return;
            for (const c of alle(r)) {
                if (c !== ws && c.lokalId === id) {
                    c.lokalId = null;
                    // I en annen prosess (v1.95): den prosessen lukker den.
                    if (c.fjern) delt.publiser('ic:kast', { prosess: c.prosess, id: c.id });
                    else try { c.terminate(); } catch { /* allerede nede */ }
                }
            }
            ws.lokalId = id;
            uteFor(ws.tenantId).delete(id);
            break;
        }
        case 'rtc': {
            // Oppkoblingen av en direkte forbindelse: bare et tilbud eller et svar, bare til en tilkobling i samme
            // organisasjon som avsenderen kan lenkes til, bare med adresser på lokalnettet (rensSdp), og avsenderen
            // (`fra`) settes her, aldri av klienten.
            if (!ws.lokalId || !ta(ws.rtcBotte) || typeof m.til !== 'string') return;
            const sdp = m.data && m.data.sdp;
            if (!sdp || (sdp.type !== 'offer' && sdp.type !== 'answer') || typeof sdp.sdp !== 'string' || sdp.sdp.length > SDP_MAKS) return;
            const nett = lokaltNett(r);
            if (!nett.has(ws)) return;
            const renset = rensSdp(sdp.sdp);
            for (const c of nett) {
                if (c !== ws && c.lokalId === m.til && kanLenke(ws, c)) {
                    const ut = { type: 'rtc', fra: ws.lokalId, data: { sdp: { type: sdp.type, sdp: renset } } };
                    if (c.fjern) delt.publiser('ic:send', { prosess: c.prosess, id: c.id, melding: ut });
                    else sendJson(c, ut);
                }
            }
            return;
        }
        case 'direkte':
            // Til én person (v1.83). Sjekkes mot databasen (aktiv, i organisasjonen); knappen slippes ved bytte.
            if (ws.base) return;
            settDirekte(r, ws, m.til).catch(() => {});
            return;
        case 'varsle': {
            // Personens eget valg om varsel på en kanal de er lagt til i (v1.83).
            const kanal = Number(m.kanal);
            const medl = r.medlemmer.get(kanal);
            if (ws.base || !medl || !medl.has(ws.userId)) return;
            const paa = m.paa === true;
            intercomRepo.settVarsle(ws.tenantId, kanal, ws.userId, paa)
                .then((ok) => {
                    if (!ok) return;
                    medl.set(ws.userId, paa);
                    planStatus(r);
                    // De andre prosessene leser medlemmene på nytt (v1.95).
                    delt.publiser('ic:kanaler', { tenantId: ws.tenantId });
                })
                .catch(() => {});
            return;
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
            const naa = Date.now();
            if (naa - (ws.sistKall || 0) < KALL_PAUSE_MS) return;
            if (m.til !== undefined) {
                // Direkte kall (v1.83): blinker hos personen hvis de er inne, ellers et varsel.
                const til = Number(m.til);
                if (ws.base || !Number.isInteger(til) || til === ws.userId) return;
                ws.sistKall = naa;
                kallDirekte(r, ws, til).catch(() => {});
                return;
            }
            const kanal = Number(m.kanal);
            if (!r.kanaler.has(kanal) || !ws.tilgang.has(kanal)) return;
            ws.sistKall = naa;
            const ut = { type: 'kall', kanal, navn: ws.navn, kilde: ws.base ? null : ws.kilde };
            for (const c of r.klienter) {
                if (c !== ws && !c.base && c.lytter.has(kanal)) sendJson(c, ut);
            }
            delt.publiser('ic:kall', { tenantId: ws.tenantId, kanal, ut });
            varsleAktivitet(r, ws, [kanal], 'kall');
            return;
        }
        default:
            return;
    }
    endret(r);
}

/** Er personen inne i intercomen (en vanlig tilkobling, ikke en basestasjon), i hvilken som helst prosess? */
function erInne(r, userId) {
    for (const c of alle(r)) if (!c.base && c.userId === userId && c.readyState === 1) return true;
    return false;
}

/** Ikke oftere enn `pause` per nøkkel, delt mellom prosessene (src/delt.js). Gir true når det er lov nå (og merker det). */
function slipperGjennom(nokkel, pause) {
    return delt.forsteGang(`intercom:${nokkel}`, pause);
}

/**
 * Varsel til dem som er lagt til i kanalene og vil ha varsel, men ikke er inne (se 7 øverst). `hva`: 'aktivitet' (noen
 * begynte å snakke) eller 'kall'. Kaster aldri: et varsel som ikke kom fram, skal ikke stoppe lyden.
 */
function varsleAktivitet(r, ws, kanaler, hva) {
    for (const kanal of kanaler) {
        const medl = r.medlemmer.get(kanal);
        const k = r.kanaler.get(kanal);
        if (!medl || !k) continue;
        for (const [userId, varsle] of medl) {
            if (!varsle || userId === ws.userId || erInne(r, userId)) continue;
            slipperGjennom(`${userId}:${kanal}:${hva}`, hva === 'kall' ? KALL_VARSEL_PAUSE_MS : AKTIVITET_PAUSE_MS())
                .then((lov) => lov && varsling.varsleOmIntercom(ws.tenantId, r.basePath, userId, ws.userId, hva, { navn: ws.navn, kanal: k.navn }, kanal))
                .catch((feil) => console.error('Intercom: varselet feilet:', feil.message));
        }
    }
}

async function personIOrg(tenantId, userId) {
    const p = await usersRepo.finn(tenantId, userId);
    return p && p.status === 'active' && !p.skjult ? p : null;
}

async function settDirekte(r, ws, raa) {
    const til = raa === null || raa === undefined || raa === '' ? null : Number(raa);
    if (til !== null && (!Number.isInteger(til) || til === ws.userId || !(await personIOrg(ws.tenantId, til)))) return;
    if (ws.direkteTil === til) return;
    ws.direkteTil = til;
    ws.ptt = false;
    endret(r);
}

async function kallDirekte(r, ws, til) {
    if (!(await personIOrg(ws.tenantId, til))) return;
    const ut = { type: 'kall', direkte: true, navn: ws.navn, kilde: ws.kilde, userId: ws.userId };
    for (const c of r.klienter) {
        if (!c.base && c.userId === til && c.readyState === 1) sendJson(c, ut);
    }
    delt.publiser('ic:kallDirekte', { tenantId: ws.tenantId, til, ut });
    if (!erInne(r, til) && await slipperGjennom(`${til}:direkte:${ws.userId}`, KALL_VARSEL_PAUSE_MS)) {
        await varsling.varsleOmIntercom(ws.tenantId, r.basePath, til, ws.userId, 'direkte', { navn: ws.navn }, null);
    }
}

/** Lukker med en kode klienten forstår. `terminate` etter et sekund, i tilfelle den andre siden aldri svarer. */
function kast(ws, kode) {
    // Reserven (v1.89): de andre lukker den direkte forbindelsen til en som er kastet ut. Uten dette kunne en som er
    // deaktivert, fortsatt høre de andre direkte.
    if (ws.lokalId && kode !== KODE.fullt) {
        const tid = Date.now();
        uteFor(ws.tenantId).set(ws.lokalId, tid);
        delt.publiser('ic:ute', { tenantId: ws.tenantId, lokalId: ws.lokalId, tid });
    }
    try { ws.close(kode); } catch { /* allerede lukket */ }
    setTimeout(() => { try { ws.terminate(); } catch { /* lukket */ } }, 1000).unref();
}

async function haandter(req, socket, head, url) {
    // Hvert nei er et HTTP-svar, ikke bare en lukket socket (v1.102.1, src/wsAvslag.js).
    const v = verifiserIntercomToken(url.searchParams.get('token') || '');
    if (!v) return avvis(socket, 401);
    let bruker;
    let tenant;
    let kanaler;
    let medlemmer;
    let rolletilgang;
    try {
        [bruker, tenant, kanaler, medlemmer, rolletilgang] = await Promise.all([
            usersRepo.finn(v.tenantId, v.userId),
            tenantsRepo.hentTenantVedId(v.tenantId),
            intercomRepo.hentKanaler(v.tenantId),
            intercomRepo.hentMedlemmer(v.tenantId),
            intercomRepo.hentRolletilgang(v.tenantId),
        ]);
    } catch {
        return avvis(socket, 503);
    }
    const stengt = !tenant || tenant.status !== 'active' || !tenant.moduler.has('intercom') || (tenant.prove && tenant.prove.utlopt);
    const ingenTilgang = !bruker || bruker.status !== 'active' || (v.base && !kanBase(bruker));
    if (stengt || ingenTilgang) return avvis(socket, 403);

    oppgrader(wss, req, socket, head, (ws) => {
        if (!rom.has(v.tenantId)) rom.set(v.tenantId, { tenantId: v.tenantId, klienter: new Set(), kanaler: new Map(), medlemmer: new Map(), rolletilgang: new Map(), nesteKilde: 0, statusTimer: null, delTimer: null });
        const r = rom.get(v.tenantId);
        r.kanaler = new Map(kanaler.map((k) => [k.id, k]));
        r.medlemmer = medlemmer;
        r.rolletilgang = rolletilgang;
        r.basePath = tenant.basePath;
        // De andre i rommet kan ha fått eller mistet kanaler siden sist (ruten varsler bare når noen er koblet til).
        for (const c of r.klienter) beregnTilgang(r, c);

        // Grensene gjelder alle prosessene (v1.95).
        const iRommet = alle(r);
        let antallPerson = 0;
        for (const c of iRommet) if (c.userId === v.userId) antallPerson++;
        if (iRommet.length >= maksPerOrg() || antallPerson >= MAKS_PER_PERSON) {
            kast(ws, KODE.fullt);
            if (!r.klienter.size) rom.delete(v.tenantId);
            return;
        }

        Object.assign(ws, {
            id: `${delt.PROSESS}:${++lopenr}`,
            kom: Date.now(),
            tenantId: v.tenantId,
            userId: v.userId,
            navn: String(bruker.navn || '').slice(0, 80),
            base: v.base,
            admin: bruker.rolle === 'admin',
            direkteTil: null,
            tilgang: new Set(),
            lytter: new Set(),
            snakker: new Set(),
            ptt: false,
            porter: [],
            kilde: 0,
            lydBotter: [],
            meldingBotte: lagBotte(20, 40),
            // Oppkoblingen av reserven har sin egen bøtte: to meldinger per lenke, og mange lenker på en gang.
            rtcBotte: lagBotte(10, 80),
            lokalId: null,
            lever: true,
        });
        if (!v.base) ws.kilde = nyKilde(r);
        beregnTilgang(r, ws);
        r.klienter.add(ws);
        lokale.set(ws.id, ws);
        const frakoble = samtidig.koble(v.tenantId);

        ws.on('pong', () => { ws.lever = true; });
        ws.on('error', () => ws.terminate());
        ws.on('close', () => {
            frakoble();
            r.klienter.delete(ws);
            lokale.delete(ws.id);
            if (r.klienter.size === 0) {
                if (r.statusTimer) clearTimeout(r.statusTimer);
                if (r.delTimer) clearTimeout(r.delTimer);
                if (rom.get(v.tenantId) === r) rom.delete(v.tenantId);
                // De andre prosessene: ingen her lenger.
                if (delt.erDelt()) delDenne(v.tenantId, null);
            } else {
                endret(r);
            }
        });
        ws.on('message', (data, erBinaer) => {
            if (erBinaer) return lyd(ws, data);
            if (!ta(ws.meldingBotte)) return;
            let m;
            try { m = JSON.parse(data.toString()); } catch { return; }
            melding(ws, m);
        });

        sendJson(ws, { type: 'velkommen', kilde: ws.kilde || null, userId: ws.userId, base: ws.base, navn: ws.navn, kanaler: kanalListe(r, ws), maksPorter: MAKS_PORTER, lokal: lokalPa() });
        endret(r);
    });
}

/**
 * Kalles fra ruten når kanalene eller tilgangen er endret: alle som er koblet til, får den nye lista (og mister det de
 * ikke lenger får bruke) med én gang.
 */
async function oppdaterKanaler(tenantId) {
    // De andre prosessene gjør det samme for sine (v1.95).
    delt.publiser('ic:kanaler', { tenantId: Number(tenantId) });
    await lastKanaler(tenantId);
}

async function lastKanaler(tenantId) {
    const r = rom.get(Number(tenantId));
    if (!r) return;
    const [kanaler, medlemmer, rolletilgang] = await Promise.all([
        intercomRepo.hentKanaler(tenantId), intercomRepo.hentMedlemmer(tenantId), intercomRepo.hentRolletilgang(tenantId),
    ]);
    r.kanaler = new Map(kanaler.map((k) => [k.id, k]));
    r.medlemmer = medlemmer;
    r.rolletilgang = rolletilgang;
    for (const c of r.klienter) beregnTilgang(r, c);
    endret(r);
}

/** Sjekken hvert minutt (se 5 øverst). Eksportert, så testene kan kjøre den uten å vente. */
async function sjekkAlle() {
    if (!rom.size) return;
    // Et øyeblikksbilde FØR databasen spørres (v1.89), og bare de som står i det, sjekkes. Den som kobler til mens vi venter
    // på svaret, finnes ikke i svaret: før ble den kastet ut som «stengt» (et nytt rom) eller «ingen tilgang» (en ny person i
    // et rom), og de kodene prøver ikke klienten igjen etter. Den som kom til underveis, sjekkes i neste runde.
    const bilde = [...rom].map(([tenantId, r]) => ({ tenantId, r, klienter: [...r.klienter] }));
    const [organisasjoner, moduler] = await Promise.all([
        intercomRepo.hentOrganisasjoner(bilde.map((b) => b.tenantId)),
        tenantsRepo.hentModulerForAlle(),
    ]);
    for (const { tenantId, r, klienter } of bilde) {
        const org = organisasjoner.get(tenantId);
        const stengt = !org || !org.aktiv || org.proveUte || !tenantsRepo.harModulIKart(moduler, tenantId, 'intercom');
        const personer = await intercomRepo.hentPersoner(tenantId, [...new Set(klienter.map((c) => c.userId))]);
        let erEndret = false;
        // Tilgang med roller (v1.92) og kanalene på et møte (v1.93): dagens bemanning og datoen endrer seg uten at noen rører
        // kanalene, og et møtes kanaler kommer og går med dagen. Leses på nytt, og bare når noe faktisk er endret, regnes tilgangen
        // ut på nytt (for dem i øyeblikksbildet; en som kom til underveis, tas neste runde).
        if (!stengt) {
            const [nyeKanaler, nye] = await Promise.all([intercomRepo.hentKanaler(tenantId), intercomRepo.hentRolletilgang(tenantId)]);
            const tekst = (kart) => JSON.stringify([...kart].map(([k, sett]) => [k, [...sett].sort((a, b) => a - b)]).sort((a, b) => a[0] - b[0]));
            const kanalTekst = (liste) => JSON.stringify(liste.map((k) => [k.id, k.navn, k.tilgang]));
            if (kanalTekst(nyeKanaler) !== kanalTekst([...r.kanaler.values()]) || tekst(nye) !== tekst(r.rolletilgang || new Map())) {
                r.kanaler = new Map(nyeKanaler.map((k) => [k.id, k]));
                r.rolletilgang = nye;
                for (const c of klienter) if (r.klienter.has(c)) beregnTilgang(r, c);
                erEndret = true;
            }
        }
        for (const c of klienter) {
            const p = personer.get(c.userId);
            if (stengt) kast(c, KODE.stengt);
            else if (!p || p.status !== 'active' || (c.base && !kanBase(p))) kast(c, KODE.tilgang);
            else {
                if (p.navn !== c.navn) {
                    c.navn = String(p.navn || '').slice(0, 80);
                    erEndret = true;
                }
                // Ny rolle (admin får alle kanalene, en som ikke lenger er admin, mister de lukkede).
                if ((p.rolle === 'admin') !== c.admin) {
                    c.admin = p.rolle === 'admin';
                    beregnTilgang(r, c);
                    erEndret = true;
                }
            }
        }
        if (erEndret) endret(r);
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
    // Flere prosesser (v1.95): speilet av egne tilkoblinger fornyes, og speil fra prosesser som har sluttet å si fra, fjernes.
    setInterval(() => {
        if (!delt.erDelt()) return;
        for (const [tenantId, r] of rom) if (r.tenantId !== undefined) delDenne(tenantId, r);
        const grense = Date.now() - SPEIL_MAKS_ALDER_MS;
        for (const [tenantId, per] of speil) {
            let borte = false;
            for (const [prosess, s] of per) if (s.tid < grense) { per.delete(prosess); borte = true; }
            if (!per.size) speil.delete(tenantId);
            const r = rom.get(tenantId);
            if (borte && r) planStatus(r);
        }
    }, DEL_HVERT_MS).unref();
}

/** Ved oppstart med Redis (server.js): denne prosessens blokk av kilder (se 9 øverst). 64 blokker à 1023. */
async function startDelt() {
    const n = await delt.teller('intercom:blokk');
    if (!n) return;
    const blokk = n % 64;
    kildeFra = blokk * 1024 + 1;
    kildeTil = blokk * 1024 + 1023;
}

/** Ved avslutning: de andre prosessene får vite at ingen er her lenger, og egne tilkoblinger lukkes med 1012 (kom igjen). */
function avslutt() {
    for (const [tenantId] of rom) if (delt.erDelt()) delDenne(tenantId, null);
    for (const c of wss.clients) {
        try { c.close(1012); } catch { /* lukket */ }
    }
}

// ---------- Det som kommer fra de andre prosessene (v1.95) ----------
delt.lytt('ic:rom', (d) => {
    const tenantId = Number(d.tenantId);
    if (!Number.isInteger(tenantId) || typeof d.prosess !== 'string' || !Array.isArray(d.klienter)) return;
    if (!speil.has(tenantId)) speil.set(tenantId, new Map());
    if (d.klienter.length) speil.get(tenantId).set(d.prosess, { tid: Date.now(), klienter: d.klienter.map((k) => fraSpeil(k, d.prosess)) });
    else speil.get(tenantId).delete(d.prosess);
    const r = rom.get(tenantId);
    if (r) planStatus(r);
});
delt.lyttLyd(lydFraAndre);
delt.lytt('ic:kall', (d) => {
    const r = rom.get(Number(d.tenantId));
    if (!r) return;
    for (const c of r.klienter) if (!c.base && c.lytter.has(d.kanal)) sendJson(c, d.ut);
});
delt.lytt('ic:kallDirekte', (d) => {
    const r = rom.get(Number(d.tenantId));
    if (!r) return;
    for (const c of r.klienter) if (!c.base && c.userId === d.til && c.readyState === 1) sendJson(c, d.ut);
});
delt.lytt('ic:send', (d) => {
    if (d.prosess !== delt.PROSESS) return;
    const ws = lokale.get(d.id);
    if (ws) sendJson(ws, d.melding);
});
delt.lytt('ic:kast', (d) => {
    if (d.prosess !== delt.PROSESS) return;
    const ws = lokale.get(d.id);
    if (!ws) return;
    ws.lokalId = null;
    try { ws.terminate(); } catch { /* allerede nede */ }
});
delt.lytt('ic:ute', (d) => {
    if (typeof d.lokalId === 'string') uteFor(Number(d.tenantId)).set(d.lokalId, Number(d.tid) || Date.now());
});
delt.lytt('ic:kanaler', (d) => lastKanaler(d.tenantId));

// `rom` er med for testene (minuttsjekken prøves med liksom-tilkoblinger).
module.exports = { haandter, oppdaterKanaler, sjekkAlle, startTimere, startDelt, avslutt, MAKS_PORTER, RAMME_BYTES, KODE, SDP_MAKS, rom };
