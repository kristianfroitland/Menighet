/**
 * Feil som faktisk blir sett.
 *
 * Før 1.47 havnet uventede feil bare i serverloggen, og ingen visste hva
 * kundene støtte på. Nå samles de i tabellen `feillogg` og vises for
 * master-admin under /master/feil.
 *
 * Kilder:
 *   - feilside: en forespørsel endte på «Det oppsto en uventet feil» (500)
 *   - logget:   noe ble fanget og skrevet med console.error (en e-post som ikke
 *               gikk, en fil som mangler på disk, et push-varsel som feilet …)
 *   - prosess:  et løfte ingen tok imot (unhandledRejection)
 *   - nettleser: feiltype og kodeplassering fra notestativet eller chatten
 *
 * console.error fanges på ETT sted (installer()), så de over 30 stedene i
 * koden som allerede melder fra, blir med uten å røres — og nye blir med av
 * seg selv. Hvilken organisasjon og side det gjaldt, hentes fra forespørselen
 * feilen skjedde under (AsyncLocalStorage, satt av `mellomvare`).
 *
 * Tre hensyn:
 *   - **Personvern:** e-postadresser og nøkler vaskes bort før lagring, og
 *     stien lagres uten spørreparametre (kalenderlenkens ?k= står der).
 *   - **Ingen storm i databasen:** samme feil samles i minnet og skrives samlet
 *     hvert 5. sekund (antall += n), og høyst 100 ulike feil per runde. Svarer
 *     ikke databasen, står de igjen til den svarer (1.109.1, se tomNaa).
 *   - **Feilloggen gir aldri selv en feil:** alt er pakket inn, og feil i
 *     lagringen skrives rett til den ekte console.error, ikke tilbake hit.
 */

const crypto = require('crypto');
const path = require('path');
const util = require('util');
const { AsyncLocalStorage } = require('async_hooks');
const feilloggRepo = require('./repos/feillogg');

const kontekst = new AsyncLocalStorage();
const ROT = path.join(__dirname, '..') + path.sep;
const FLUSH_MS = Number(process.env.FEILLOGG_FLUSH_MS) || 5000;
const MAKS_MELDING = 1000;
const MAKS_STACK = 4000;
const MAKS_ULIKE_PER_RUNDE = 100;
const RYDD_HVER_MS = 60 * 60 * 1000;

let ventende = new Map();
let timer = null;
let sistRyddet = 0;
let iOpptak = false;
let ekteConsoleError = console.error.bind(console);

/**
 * Fjerner e-postadresser og nøkler fra en tekst. En nøkkel er tilfeldig: lang
 * heksadesimal (invitasjoner), eller 20+ tegn med store OG små bokstaver OG
 * tall (kalendernøkler, bcrypt). Et vanlig navn som «familiegudstjeneste-2026-10»
 * har bare små bokstaver og står urørt.
 */
function vask(tekst) {
    return String(tekst == null ? '' : tekst)
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<e-post>')
        .replace(/\b[A-Fa-f0-9]{32,}\b/g, '<nøkkel>')
        .replace(/[A-Za-z0-9_-]{20,}/g, (m) => (/[A-Z]/.test(m) && /[a-z]/.test(m) && /\d/.test(m) ? '<nøkkel>' : m));
}

/** Stien uten spørreparametre, vasket. */
function renSti(url) {
    const bare = String(url || '').split('?')[0].split('#')[0];
    return vask(bare).slice(0, 500) || null;
}

/** Kortere stack: stier relativt til prosjektet, uten tomme linjer. */
function kortStack(stack) {
    return vask(String(stack).split(ROT).join('')).split('\n').filter((l) => l.trim()).join('\n');
}

/**
 * Samme feil = samme fingeravtrykk: kilde + meldingen med tall byttet ut
 * (så «Vedlegg 12 mangler» og «Vedlegg 13 mangler» er én) + første linje i
 * stacken som peker inn i appens egen kode. Stien er IKKE med: samme feil i
 * en felles hjelpefunksjon fra ti ulike sider er én feil.
 */
function fingeravtrykk(kilde, melding, stack, gruppering) {
    const normalisert = melding.replace(/\d+/g, '#').slice(0, 300);
    const ramme = (stack || '').split('\n').find((l) => /\bat\b/.test(l) && !/node_modules|node:/.test(l)) || '';
    const grunnlag = `${kilde}|${normalisert}|${ramme.replace(/:\d+:\d+\)?$/, '').trim()}`;
    return crypto.createHash('sha1').update(gruppering ? `${grunnlag}|${gruppering}` : grunnlag).digest('hex');
}

function planlegg() {
    if (timer) return;
    timer = setTimeout(() => { tomNaa().catch(() => {}); }, FLUSH_MS);
    if (timer.unref) timer.unref();
}

/**
 * Registrerer én forekomst. Kaster aldri.
 * `feil` er et Error-objekt (eller hva som helst som ble kastet), `tekst` en
 * ferdig melding (fra console.error). `req` hentes fra konteksten om den ikke
 * er oppgitt.
 */
function registrer({ kilde = 'logget', feil, tekst, req, gruppering } = {}) {
    try {
        const r = req || (kontekst.getStore() || {}).req || null;
        const raaMelding = tekst || (feil && feil.message) || String(feil);
        const melding = vask(raaMelding).slice(0, MAKS_MELDING);
        const stack = feil && feil.stack ? kortStack(feil.stack).slice(0, MAKS_STACK) : null;
        const fa = fingeravtrykk(kilde, melding, stack, gruppering);
        const rad = ventende.get(fa);
        const sted = {
            metode: r ? r.method : null,
            sti: r ? renSti(r.originalUrl || r.url) : null,
            tenantId: r && r.tenant ? r.tenant.id : null,
        };
        const naa = Date.now();
        if (rad) {
            rad.antall++;
            Object.assign(rad, sted, { melding, stack: stack || rad.stack, sist: naa });
        } else if (ventende.size < MAKS_ULIKE_PER_RUNDE) {
            ventende.set(fa, { fingeravtrykk: fa, kilde, melding, stack, antall: 1, forst: naa, sist: naa, ...sted });
        }
        planlegg();
    } catch {
        // Feilloggen skal aldri selv være årsaken til en feil.
    }
}

// Feil som betyr at databasen ikke svarer (en omstart av MariaDB eller maskinen). Da står feilene igjen i minnet til den svarer.
// En annen feil gjelder den ene raden, som droppes som før, så den ikke stenger for alle de andre.
const BORTE = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE',
    'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_SEQUENCE_TIMEOUT', 'ER_CON_COUNT_ERROR', 'ER_SERVER_SHUTDOWN']);
const databasenErBorte = (feil) => !!feil && (feil.fatal === true || BORTE.has(feil.code));
const sekunderSiden = (tid) => (tid ? Math.max(0, Math.round((Date.now() - tid) / 1000)) : 0);
let lagringFeiler = false;

/** Det som ikke ble skrevet, først, og det som har kommet til i mellomtiden, lagt sammen med det (høyst 100 ulike). */
function leggTilbake(gamle) {
    const nye = ventende;
    ventende = new Map(gamle.map((g) => [g.fingeravtrykk, g]));
    for (const n of nye.values()) {
        const g = ventende.get(n.fingeravtrykk);
        if (g) Object.assign(g, n, { antall: g.antall + n.antall, forst: g.forst, stack: n.stack || g.stack });
        else if (ventende.size < MAKS_ULIKE_PER_RUNDE) ventende.set(n.fingeravtrykk, n);
    }
}

/**
 * Skriver det som venter til databasen. Brukt av timeren, og av testene.
 *
 * Svarer ikke databasen (1.109.1), står denne og resten av feilene igjen i minnet og prøves på nytt om FLUSH_MS, til
 * den svarer, med tidene de skjedde (`forst`/`sist`). Før ble de kastet: et brudd på mer enn 5 s kom aldri med i
 * feilloggen, bare slutten av et kort et. Runden stopper ved første slike feil, så en database som ikke svarer, ikke
 * får ett forsøk per feil.
 */
async function tomNaa() {
    if (timer) {
        clearTimeout(timer);
        timer = null;
    }
    const rader = [...ventende.values()];
    ventende = new Map();
    for (let i = 0; i < rader.length; i++) {
        const rad = rader[i];
        try {
            await feilloggRepo.lagre({ ...rad, forstSek: sekunderSiden(rad.forst), sistSek: sekunderSiden(rad.sist) });
        } catch (feil) {
            if (!databasenErBorte(feil)) {
                ekteConsoleError('Feilloggen kunne ikke lagre en feil:', feil.message);
                continue;
            }
            leggTilbake(rader.slice(i));
            if (!lagringFeiler) ekteConsoleError('Feilloggen kunne ikke lagre feilene, og prøver igjen til databasen svarer:', feil.message);
            lagringFeiler = true;
            planlegg();
            return;
        }
    }
    if (lagringFeiler && rader.length) console.log('Feilloggen: databasen svarer igjen, og feilene som ventet, er lagret.');
    lagringFeiler = false;
    if (Date.now() - sistRyddet > RYDD_HVER_MS) {
        sistRyddet = Date.now();
        try {
            await feilloggRepo.rydd();
        } catch (feil) {
            ekteConsoleError('Feilloggen kunne ikke rydde:', feil.message);
        }
    }
}

/** Hindrer console.error fra `fn` i å havne i feilloggen, også etter await. */
function utenOpptak(fn) {
    return kontekst.run({ ...kontekst.getStore(), utenOpptak: true }, fn);
}

/**
 * Fanger console.error. Utskriften går uendret til serverloggen som før;
 * i tillegg registreres den. Kalles én gang, fra server.js.
 */
function installer() {
    if (console.error.feillogg) return;
    ekteConsoleError = console.error.bind(console);
    const fanget = (...args) => {
        ekteConsoleError(...args);
        if (iOpptak || kontekst.getStore()?.utenOpptak) return;
        iOpptak = true;
        try {
            const feil = args.find((a) => a instanceof Error);
            const tekst = args
                .map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : util.inspect(a, { depth: 2, breakLength: Infinity })))
                .join(' ');
            registrer({ kilde: 'logget', feil, tekst });
        } finally {
            iOpptak = false;
        }
    };
    fanget.feillogg = true;
    console.error = fanget;

    // Det som venter (opptil 5 s) skrives før prosessen avslutter — ellers ble
    // feilene rett før hver omstart borte. Høyst 2 s, så en treg database ikke
    // holder igjen en omstart.
    for (const signal of ['SIGTERM', 'SIGINT']) {
        process.once(signal, () => {
            const avslutt = () => process.exit(0);
            setTimeout(avslutt, 2000).unref();
            // Det andre som skal gjøres før avslutning (v1.95, server.js), samtidig med tømmingen.
            Promise.allSettled([tomNaa(), ...forAvslutning.map((fn) => Promise.resolve().then(fn))]).then(avslutt, avslutt);
        });
    }
}

const forAvslutning = [];
/** Noe som skal gjøres før prosessen avslutter (høyst 2 s til sammen). */
function vedAvslutning(fn) {
    forAvslutning.push(fn);
}

/**
 * Siste skanse for feil fra rutene (brukt av server.js). Detaljene logges og
 * registreres, men vises ALDRI til brukeren — en SQL-feilmelding kan røpe
 * tabellnavn, spørringer og i verste fall data fra andre kunder.
 *
 * En feil med 4xx-status (ugyldig JSON, for stor forespørsel — body-parser
 * setter `status`) er klientens, ikke appens: den får sin egen status og havner
 * ikke i feilloggen. Før 1.47 ble også de besvart med 500.
 */
function feilbehandler(feil, req, res, next) {
    const status = feil && Number(feil.status || feil.statusCode);
    if (status >= 400 && status < 500) {
        if (res.headersSent) return next(feil);
        return require('./feilside').visFeil(res, status === 413 ? 413 : 400);
    }
    registrer({ kilde: 'feilside', feil, req });
    utenOpptak(() => console.error(`Feil i ${req.method} ${renSti(req.originalUrl)}:`, feil));
    if (res.headersSent) return next(feil);
    require('./feilside').visFeil(res, 500);
}

/** Express-mellomvare: husker forespørselen for alt som skjer under den. */
function mellomvare(req, res, next) {
    kontekst.run({ req }, next);
}

module.exports = { vedAvslutning, installer, mellomvare, feilbehandler, registrer, utenOpptak, tomNaa, vask, renSti, fingeravtrykk, _ventende: () => ventende };
