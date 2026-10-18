/**
 * Datoene i en møteserie — ren logikk, ingen database.
 *
 * Datoer er «YYYY-MM-DD»-strenger hele veien og regnes i UTC, ikke lokal tid:
 * en serie «hver søndag» skal aldri hoppe en dag når sommertiden slutter
 * (25. oktober 2026 er et døgn på 25 timer i Oslo). Klokkeslettet ligger på
 * møtet og har ingenting med dette å gjøre.
 *
 * Mønstre:
 *   - uke:    hver `intervall`. uke (1–4) fra startdatoen
 *   - maaned: den `ukeIMaaned`. ukedagen i måneden (1–4), eller -1 = siste
 * Ukedagen er alltid startdatoens.
 */

const DAG_MS = 24 * 60 * 60 * 1000;

/** Hvor langt fram møtene legges inn. Et halvår: frivillige settes gjerne opp for et halvår om gangen. */
const HORISONT_DAGER = 182;

const INTERVALLER = [1, 2, 3, 4];
const UKER_I_MAANED = [1, 2, 3, 4, -1];

function tilMs(dato) {
    const [a, m, d] = String(dato).split('-').map(Number);
    return Date.UTC(a, m - 1, d);
}

function fraMs(ms) {
    return new Date(ms).toISOString().slice(0, 10);
}

function erDato(dato) {
    if (typeof dato !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dato)) return false;
    return fraMs(tilMs(dato)) === dato; // avviser 2026-02-30 o.l.
}

function leggTilDager(dato, dager) {
    return fraMs(tilMs(dato) + dager * DAG_MS);
}

function ukedagFor(dato) {
    return new Date(tilMs(dato)).getUTCDay();
}

/** Den n-te (1–4) eller siste (-1) `ukedag` i måneden. */
function nteUkedag(aar, maaned0, ukedag, n) {
    if (n === -1) {
        const siste = new Date(Date.UTC(aar, maaned0 + 1, 0));
        const tilbake = (siste.getUTCDay() - ukedag + 7) % 7;
        return fraMs(siste.getTime() - tilbake * DAG_MS);
    }
    const forste = new Date(Date.UTC(aar, maaned0, 1));
    const fram = (ukedag - forste.getUTCDay() + 7) % 7;
    return fraMs(forste.getTime() + (fram + (n - 1) * 7) * DAG_MS);
}

/** Hvilken uke i måneden en dato er (1–5). */
function ukeIMaanedFor(dato) {
    return Math.ceil(Number(dato.slice(8, 10)) / 7);
}

/** Er datoen den siste av sin ukedag i måneden? */
function erSisteIMaaned(dato) {
    return leggTilDager(dato, 7).slice(0, 7) !== dato.slice(0, 7);
}

/**
 * Alle møtedatoer i serien fra og med `fra` til og med `til`, innenfor
 * seriens egen start- og sluttdato.
 */
function datoerForSerie(serie, fra, til) {
    const start = serie.startDato;
    const slutt = serie.sluttDato && serie.sluttDato < til ? serie.sluttDato : til;
    const forste = fra > start ? fra : start;
    if (forste > slutt) return [];

    const ut = [];
    if (serie.monster === 'maaned') {
        const n = Number(serie.ukeIMaaned);
        let aar = Number(forste.slice(0, 4));
        let m0 = Number(forste.slice(5, 7)) - 1;
        for (let vakt = 0; vakt < 1000; vakt++) {
            const dato = nteUkedag(aar, m0, serie.ukedag, n);
            if (dato > slutt) break;
            if (dato >= forste) ut.push(dato);
            m0++;
            if (m0 === 12) { m0 = 0; aar++; }
        }
        return ut;
    }

    // Uke: hopp rett til første forekomst på eller etter `forste`, i takt med
    // startdatoen (annenhver uke skal ikke skifte uke fordi `fra` gjorde det).
    const steg = 7 * (Number(serie.intervall) || 1);
    const avstand = Math.round((tilMs(forste) - tilMs(start)) / DAG_MS);
    let dato = leggTilDager(start, Math.ceil(avstand / steg) * steg);
    for (let vakt = 0; vakt < 1000 && dato <= slutt; vakt++) {
        ut.push(dato);
        dato = leggTilDager(dato, steg);
    }
    return ut;
}

/**
 * Sjekker og normaliserer det som kommer fra skjemaet. Returnerer
 * `{ feil }` eller `{ serie }` — ingenting ugyldig kommer forbi hit.
 */
function lesMonster({ gjentas, startDato, sluttDato }) {
    if (!erDato(startDato)) return { feil: 'dato' };
    if (sluttDato && !erDato(sluttDato)) return { feil: 'slutt' };
    if (sluttDato && sluttDato < startDato) return { feil: 'slutt' };
    const ukedag = ukedagFor(startDato);
    const felles = { ukedag, startDato, sluttDato: sluttDato || null };

    const uke = /^uke([1-4])$/.exec(gjentas || '');
    if (uke) return { serie: { ...felles, monster: 'uke', intervall: Number(uke[1]), ukeIMaaned: null } };
    if (gjentas === 'maaned') {
        const n = ukeIMaanedFor(startDato);
        // En 5. forekomst finnes ikke hver måned — den blir «siste».
        return { serie: { ...felles, monster: 'maaned', intervall: 1, ukeIMaaned: n === 5 ? -1 : n } };
    }
    if (gjentas === 'maanedSiste') {
        if (!erSisteIMaaned(startDato)) return { feil: 'monster' };
        return { serie: { ...felles, monster: 'maaned', intervall: 1, ukeIMaaned: -1 } };
    }
    return { feil: 'monster' };
}

function ukedagNavn(ukedag, t) {
    const sprak = t && t.sprak ? t.sprak : 'nb';
    // 4. januar 1970 var en søndag.
    const d = new Date(Date.UTC(1970, 0, 4 + ukedag));
    return d.toLocaleDateString(sprak === 'en' ? 'en-GB' : sprak, { weekday: 'long', timeZone: 'UTC' });
}

/** «Hver søndag», «Annenhver søndag», «Første søndag i måneden» … */
function beskrivMonster(serie, t) {
    const dag = ukedagNavn(serie.ukedag, t);
    let tekst;
    if (serie.monster === 'maaned') {
        const nr = { 1: t('serie.nr1'), 2: t('serie.nr2'), 3: t('serie.nr3'), 4: t('serie.nr4') }[serie.ukeIMaaned] || t('serie.nrSiste');
        tekst = t('serie.maanedlig').replace('{nr}', nr).replace('{dag}', dag);
    } else if (Number(serie.intervall) === 1) {
        tekst = t('serie.hverUke').replace('{dag}', dag);
    } else if (Number(serie.intervall) === 2) {
        tekst = t('serie.annenhverUke').replace('{dag}', dag);
    } else {
        tekst = t('serie.hverNUke').replace('{n}', serie.intervall).replace('{dag}', dag);
    }
    return tekst.charAt(0).toUpperCase() + tekst.slice(1);
}

module.exports = {
    HORISONT_DAGER, INTERVALLER, UKER_I_MAANED,
    datoerForSerie, lesMonster, beskrivMonster, ukedagNavn,
    leggTilDager, erDato, ukedagFor, erSisteIMaaned, ukeIMaanedFor,
};
