/**
 * Notater i kjøreplanen uten nett (v1.107): den rene logikken. Ingen database.
 *
 * - `tilData`: det enheten får lagret om ett møte. En HVITELISTE: hvert felt bygges for seg, aldri `{ ...mote }`, så et nytt
 *   felt på møteobjektet (e-post, svar, en beskjed) aldri havner på en iPad av seg selv. `mote` må komme fra
 *   `planUtkast.forLeser`: en plan som er skjult for leseren, gir ingen punkter og ingen notater.
 * - `slaSammen`: et notat skrevet uten nett kommer tilbake. Ingenting av det personen skrev, skal forsvinne, og et nyere
 *   notat skal aldri overskrives: er notatet endret et annet sted siden enheten hentet det, beholdes begge tekstene.
 * - `formaterSkrevet`: tidspunktet i linja «Skrevet uten nett …», i norsk tid.
 */
const helpers = require('./helpers');

function tilPunkt(p, start, t) {
    return {
        id: p.id,
        tittel: p.tittel || '',
        type: p.type || 'annet',
        typeNavn: helpers.kjoreplanTypeNavn(p.type, t),
        start: start || null,
        varighetMin: p.varighetMin > 0 ? p.varighetMin : null,
        notat: p.notat || '',
        toneart: p.toneart || '',
        bolkId: p.bolkId || null,
    };
}

function tilPunkter(tid, punkter, t) {
    const tider = helpers.punktTider(tid, punkter);
    return punkter.map((p, i) => tilPunkt(p, tider ? tider.starter[i] : null, t));
}

/** Bare strenger, under tallnøkler (punktenes id-er). */
function rensNotater(kart) {
    const ut = {};
    for (const [id, tekst] of Object.entries(kart || {})) {
        if (/^\d+$/.test(id) && typeof tekst === 'string' && tekst !== '') ut[id] = tekst;
    }
    return ut;
}

function rensDelte(kart) {
    const ut = {};
    for (const [id, liste] of Object.entries(kart || {})) {
        if (!/^\d+$/.test(id) || !Array.isArray(liste)) continue;
        const rader = liste.map((d) => ({ navn: String(d.navn || ''), notat: String(d.notat || '') })).filter((d) => d.notat);
        if (rader.length) ut[id] = rader;
    }
    return ut;
}

/**
 * MoteData: { id, tittel, dato, tid, info, adresse, planSkjult, punkter, ovelse, mineNotater, mittMoteNotat, delteNotater }.
 * `mineNotater` er { [punktId]: tekst }, `delteNotater` { [punktId]: [{ navn, notat }] }.
 */
/** Hvem et eget notat deles med: rollenes navn (aldri id-ene), som møtesiden viser dem. */
function rensDeling(d) {
    return { alle: !!(d && d.alle), roller: d && Array.isArray(d.rolleNavn) ? d.rolleNavn.map(String) : [] };
}

/**
 * `egneMedDeling` er `punktNotaterRepo.hentEgneMedDeling`: `deling` per punkt med eget notat, og `husketDeling`, den et
 * nytt notat får (synk-ruta lagrer uten delingsvalg, så et nytt notat får det huskede, som i live-visningen).
 */
function tilData(mote, { base = '', t, mineNotater, mittMoteNotat, delteNotater, egneMedDeling } = {}) {
    const skjult = !!mote.planSkjult;
    const deling = {};
    if (!skjult) {
        for (const [id, d] of Object.entries((egneMedDeling && egneMedDeling.perPunkt) || {})) {
            if (/^\d+$/.test(id)) deling[id] = rensDeling(d);
        }
    }
    return {
        id: mote.id,
        tittel: mote.tittel || '',
        dato: mote.dato,
        tid: mote.tid || '',
        info: mote.notat || '',
        adresse: `${base}/mote/${mote.id}`,
        planSkjult: skjult,
        punkter: skjult ? [] : tilPunkter(mote.tid, mote.kjoreplan || [], t),
        ovelse: !skjult && mote.ovelse
            ? { dato: mote.ovelse.dato, tid: mote.ovelse.tid, punkter: tilPunkter(mote.ovelse.tid, mote.ovelse.punkter || [], t) }
            : null,
        mineNotater: skjult ? {} : rensNotater(mineNotater),
        mittMoteNotat: skjult ? '' : String(mittMoteNotat || ''),
        delteNotater: skjult ? {} : rensDelte(delteNotater),
        deling,
        husketDeling: rensDeling(skjult || !egneMedDeling ? null : egneMedDeling.husket),
    };
}

/**
 * `naa` er det serveren har nå, `fra` teksten enheten startet fra, `ny` det som ble skrevet uten nett. Sammenligningen er
 * på trimmet tekst, så et linjeskift på slutten ikke teller som en endring.
 */
function slaSammen({ naa, fra, ny, overskrift }) {
    const n = String(naa == null ? '' : naa).trim();
    const f = String(fra == null ? '' : fra).trim();
    const y = String(ny == null ? '' : ny).trim();
    if (y === n) return { tekst: y, slattSammen: false };
    if (n === f) return { tekst: y, slattSammen: false };
    // Endret et annet sted. Slettet uten nett: det andre stedet sin tekst står (den er nyere enn slettingen visste om).
    if (!y) return { tekst: n, slattSammen: true };
    if (!n) return { tekst: y, slattSammen: false };
    return { tekst: `${n}\n\n${overskrift}\n${y}`, slattSammen: true };
}

/** «15. des., 18:40» / «15 Dec, 18:40» i norsk tid. Et ugyldig tidspunkt blir nå, et ukjent språk norsk. */
function formaterSkrevet(ms, sprak) {
    const tall = Number(ms);
    const d = new Date(Number.isFinite(tall) ? tall : Date.now());
    const valg = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Oslo' };
    try {
        return d.toLocaleString(sprak === 'en' ? 'en-GB' : sprak || 'nb', valg);
    } catch (_) {
        return d.toLocaleString('nb', valg);
    }
}

module.exports = { tilData, slaSammen, formaterSkrevet };
