/**
 * Det prosessene deler (v1.95): en buss for hendelser, takstgrenser og låser.
 *
 * Uten REDIS_URL er appen ÉN prosess, som før: bussen sender ingenting (det finnes ingen andre å sende til), og grensene og
 * låsene står i minnet. Med REDIS_URL kan appen kjøre i flere prosesser («Prosesser» i Nodedash, hver på sin port): det én prosess gjør, som
 * de andre må få vite (en ny status i live, en chatmelding, hvem som er inne i intercomen, lyden), går gjennom Redis.
 *
 * Fire ting å vite:
 *  1. `publiser` sender bare til de ANDRE prosessene. Den som publiserer, har alltid gjort det samme lokalt først, så en
 *     prosess alene oppfører seg nøyaktig som før, og ingen venter på Redis for å få sin egen endring.
 *  2. Rekkefølgen er Redis' rekkefølge per kanal. Alt går på én kanal (`buss`), lyden på en egen (`lyd`), så en status og
 *     en oppdatering som bygger på den, kommer fram i den rekkefølgen de ble sendt.
 *  3. Er Redis nede, kaster ingenting: grensene og låsene faller tilbake til minnet i prosessen med en gang (strengere er det
 *     ikke), og en hendelse som ikke kom fram, er tapt. Live og intercomen henter alt på nytt ved neste endring.
 *  4. Nøklene har et prefiks (`REDIS_PREFIKS`, standard «showflow»), så flere installasjoner kan dele én Redis.
 */
const crypto = require('crypto');

const PROSESS = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
const prefiks = () => `${process.env.REDIS_PREFIKS || 'showflow'}:`;

let redis = null; // kommandoer og publisering
let sub = null; // abonnementet (en tilkobling som abonnerer, kan ikke gjøre noe annet)
let pa = false;
const lyttere = new Map(); // navn -> [fn(data)]
let lydLytter = null; // fn(Buffer)

/** Er prosessen koblet til de andre (REDIS_URL, og Redis har svart, ved oppstart eller ved et senere forsøk)? */
function erDelt() {
    return pa;
}

/**
 * Kobler til Redis når REDIS_URL er satt. Kalles én gang ved oppstart (server.js). Svarer ikke Redis, starter appen likevel,
 * som én prosess: bedre enn en app som ikke starter. Feilen havner i feilloggen.
 */
async function start() {
    const url = process.env.REDIS_URL;
    if (!url || pa) return pa;
    const Redis = require('ioredis');
    // protocol 2: ioredis 6 bruker RESP3 som standard; vi bruker den velprøvde protokollen fra 5.x.
    const valg = { protocol: 2, lazyConnect: true, maxRetriesPerRequest: 2, connectTimeout: 5000 };
    // Ingen kø for kommandoene (1.109.1): mens Redis er borte, avvises de med en gang, og grensene og låsene faller tilbake
    // til minnet (se 3 øverst). Med køen ventet hvert kall til ioredis ga opp, opptil 15 s, så Stream Deck, Lys, chatten og
    // e-posten hang så lenge Redis var nede. ioredis kobler til igjen av seg selv, og abonnementet tas opp igjen.
    redis = new Redis(url, { ...valg, enableOfflineQueue: false });
    sub = new Redis(url, valg);
    // Én linje i feilloggen per feil (den grupperer), ikke et ufanget unntak som tar ned prosessen.
    redis.on('error', (feil) => console.error('Redis (kommandoer):', feil.message));
    sub.on('error', (feil) => console.error('Redis (abonnement):', feil.message));
    try {
        await redis.connect();
        await sub.connect();
        sub.on('messageBuffer', (kanal, data) => mottak(kanal.toString(), data));
        await sub.subscribe(`${prefiks()}buss`, `${prefiks()}lyd`);
        pa = true;
    } catch (feil) {
        console.error('Redis svarte ikke; prøver igjen om 15 sekunder:', feil.message);
        for (const k of [redis, sub]) try { k.disconnect(); } catch { /* lukket */ }
        redis = null;
        sub = null;
        // Prøver igjen til den svarer: ellers ble en prosess som startet mens Redis var nede, stående alene til neste omstart.
        if (!nyttForsok) {
            nyttForsok = setTimeout(() => {
                nyttForsok = null;
                start().then((ok) => { if (ok) for (const fn of vedTilkobling) Promise.resolve().then(fn).catch(() => {}); });
            }, Number(process.env.REDIS_NYTT_FORSOK_MS) || 15000);
            nyttForsok.unref();
        }
    }
    return pa;
}

let nyttForsok = null;
const vedTilkobling = [];
/** Noe som skal gjøres når Redis svarer etter at prosessen startet uten (intercomens blokk av kilder). */
function naarTilkoblet(fn) {
    vedTilkobling.push(fn);
}

/** Kobler fra (ved avslutning og i testene). */
async function stopp() {
    if (nyttForsok) clearTimeout(nyttForsok);
    nyttForsok = null;
    if (!pa) return;
    pa = false;
    for (const k of [sub, redis]) {
        try { await k.quit(); } catch { /* allerede lukket */ }
    }
    redis = null;
    sub = null;
}

function mottak(kanal, data) {
    if (kanal === `${prefiks()}lyd`) {
        // [lengde på avsenderen][avsenderen][lyden]
        const n = data[0];
        if (data.length < 1 + n || data.toString('utf8', 1, 1 + n) === PROSESS) return;
        if (lydLytter) {
            try { lydLytter(data.subarray(1 + n)); } catch (feil) { console.error('Buss (lyd):', feil.message); }
        }
        return;
    }
    let m;
    try { m = JSON.parse(data.toString()); } catch { return; }
    if (!m || m.p === PROSESS || typeof m.n !== 'string') return;
    for (const fn of lyttere.get(m.n) || []) {
        try {
            const svar = fn(m.d);
            if (svar && typeof svar.catch === 'function') svar.catch((feil) => console.error(`Buss (${m.n}):`, feil.message));
        } catch (feil) {
            console.error(`Buss (${m.n}):`, feil.message);
        }
    }
}

/** Lytter på en hendelse fra de andre prosessene. */
function lytt(navn, fn) {
    if (!lyttere.has(navn)) lyttere.set(navn, []);
    lyttere.get(navn).push(fn);
}

/** Sender en hendelse til de ANDRE prosessene (se 1 øverst). Uten Redis: ingenting. Kaster aldri. */
function publiser(navn, data) {
    if (!pa) return;
    redis.publish(`${prefiks()}buss`, JSON.stringify({ p: PROSESS, n: navn, d: data })).catch(() => { /* se 3 øverst */ });
}

/** Intercomens lyd (binær, se src/intercom.js) til de andre prosessene. */
function publiserLyd(buffer) {
    if (!pa) return;
    const avsender = Buffer.from(PROSESS);
    redis.publish(`${prefiks()}lyd`, Buffer.concat([Buffer.from([avsender.length]), avsender, buffer])).catch(() => {});
}

function lyttLyd(fn) {
    lydLytter = fn;
}

// ---------- Takstgrenser ----------

// I minnet: brukt uten Redis, og når Redis ikke svarer (se 3 øverst).
const botter = new Map();
function innenforHer(nokkel, maks, vinduMs) {
    const naa = Date.now();
    const tider = (botter.get(nokkel) || []).filter((t) => naa - t < vinduMs);
    if (tider.length >= maks) {
        botter.set(nokkel, tider);
        return false;
    }
    tider.push(naa);
    botter.set(nokkel, tider);
    return true;
}
const RYDD_MS = 10 * 60 * 1000;
setInterval(() => {
    const grense = Date.now() - RYDD_MS;
    for (const [n, tider] of botter) if (tider.every((t) => t < grense)) botter.delete(n);
}, RYDD_MS).unref();

// Glidende vindu, som i minnet: tidspunktene i en sortert mengde, de eldre enn vinduet fjernes først.
const INNENFOR_SKRIPT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, tonumber(ARGV[1]) - tonumber(ARGV[2]))
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return 1`;

/**
 * Er handlingen innenfor grensen (høyst `maks` i løpet av `vinduMs`)? Gir true og teller den, eller false. Delt mellom
 * prosessene med Redis, ellers i minnet. `nokkel` bør si både hvem og hva.
 */
async function innenfor(nokkel, maks, vinduMs) {
    if (!pa) return innenforHer(nokkel, maks, vinduMs);
    try {
        const svar = await redis.eval(INNENFOR_SKRIPT, 1, `${prefiks()}grense:${nokkel}`, Date.now(), vinduMs, maks, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`);
        return svar === 1;
    } catch {
        return innenforHer(nokkel, maks, vinduMs);
    }
}

// ---------- Låser ----------

const laaserHer = new Set();
const SLIPP_SKRIPT = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;

/**
 * Tar låsen `navn` hvis ingen har den, i høyst `ms` (så en prosess som dør midt i, ikke holder den for alltid). Gir en
 * funksjon som slipper den, eller null når noen andre har den. Delt med Redis, ellers i minnet.
 */
async function taLaas(navn, ms) {
    const slippHer = () => { laaserHer.delete(navn); };
    if (!pa) {
        if (laaserHer.has(navn)) return null;
        laaserHer.add(navn);
        return slippHer;
    }
    const merke = crypto.randomBytes(8).toString('hex');
    const nokkel = `${prefiks()}laas:${navn}`;
    try {
        if ((await redis.set(nokkel, merke, 'PX', ms, 'NX')) !== 'OK') return null;
    } catch {
        if (laaserHer.has(navn)) return null;
        laaserHer.add(navn);
        return slippHer;
    }
    return async () => {
        try { await redis.eval(SLIPP_SKRIPT, 1, nokkel, merke); } catch { /* utløper av seg selv */ }
    };
}

/** Første gang `navn` sees i løpet av `ms`? (Varsler som ikke skal sendes oftere enn …) Delt med Redis, ellers i minnet. */
const sistSett = new Map();
async function forsteGang(navn, ms) {
    if (pa) {
        try {
            return (await redis.set(`${prefiks()}en:${navn}`, '1', 'PX', ms, 'NX')) === 'OK';
        } catch { /* som i minnet */ }
    }
    const naa = Date.now();
    if (naa - (sistSett.get(navn) || 0) < ms) return false;
    sistSett.set(navn, naa);
    if (sistSett.size > 50000) for (const [n, t] of sistSett) if (naa - t > ms) sistSett.delete(n);
    return true;
}

/** Et tall som øker for hver gang (intercomens blokk av kilder, se src/intercom.js). Null uten Redis. */
async function teller(navn) {
    if (!pa) return null;
    try { return await redis.incr(`${prefiks()}teller:${navn}`); } catch { return null; }
}

module.exports = { PROSESS, start, stopp, naarTilkoblet, erDelt, lytt, publiser, publiserLyd, lyttLyd, innenfor, taLaas, forsteGang, teller };
