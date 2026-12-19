/**
 * Lenken til gjestene (v1.109, docs/superpowers/specs/2026-12-19-gjester-design.md): én hemmelig lenke per møte,
 * `/t/<menighet>/gjest/<nøkkel>`, som viser kjøreplanen og live uten innlogging til og med to dager etter møtet.
 *
 * Ren, uten database. Nøkkelen står i klartekst på møtet (`meetings.gjest_nokkel`, som kalenderlenkene: den må kunne
 * vises og kopieres igjen). `avtrykk` er det gjestens live-token bindes til, så et token dør når lenken byttes.
 *
 * `tilSide` er HVITELISTEN for det gjesten ser: hvert felt bygges for seg, aldri `{ ...mote }`. Et nytt felt på møtet
 * kommer ikke med før det legges inn her, og da må det være noe en gjest uten konto skal se (aldri navn i bemanningen,
 * notater fra personer, sangtekst, vedlegg, e-post).
 */
const crypto = require('crypto');
const { punktTider, kjoreplanTypeNavn } = require('./helpers');

const GYLDIG_DAGER = 2;
const NOKKEL = /^[a-f0-9]{64}$/;

function lagNokkel() {
    return crypto.randomBytes(32).toString('hex');
}

function erNokkel(verdi) {
    return typeof verdi === 'string' && NOKKEL.test(verdi);
}

function avtrykk(nokkel) {
    return crypto.createHash('sha256').update(String(nokkel)).digest('hex').slice(0, 32);
}

/** Siste dag lenken virker: møtets dato + to dager ('YYYY-MM-DD', regnet som kalenderdager). */
function gyldigTil(dato) {
    const ms = Date.parse(`${String(dato).slice(0, 10)}T00:00:00Z`) + GYLDIG_DAGER * 86400000;
    return new Date(ms).toISOString().slice(0, 10);
}

/** Virker lenken på `iDag` (norsk dato, 'YYYY-MM-DD')? Fra den lages til og med `gyldigTil`. */
function erGyldig(dato, iDag) {
    return !!dato && String(iDag) <= gyldigTil(dato);
}

function tilPunkt(p, start, t) {
    return {
        id: p.id,
        tittel: p.tittel || '',
        typeNavn: kjoreplanTypeNavn(p.type, t),
        typeKey: p.type || 'annet',
        start: start || null,
        varighetMin: p.varighetMin > 0 ? p.varighetMin : null,
        notat: p.notat || '',
        // Et gjesteband trenger tonearten (spec 11); bare på sanger.
        toneart: p.type === 'sang' && p.toneart ? p.toneart : null,
        bolkId: p.bolkId || null,
    };
}

function liste(tid, punkter, t) {
    const tider = punktTider(tid, punkter);
    return punkter.map((p, i) => tilPunkt(p, tider ? tider.starter[i] : null, t));
}

/**
 * Det gjestesiden viser. `mote` kommer fra `planUtkast.forLeser(mote, 'gjest', …)`: er planen et utkast, er punktene
 * borte (`planSkjult`), og da vises verken punkter eller øvelse.
 */
function tilSide(mote, { t } = {}) {
    const skjult = !!mote.planSkjult;
    return {
        tittel: mote.tittel || '',
        dato: mote.dato,
        tid: mote.tid || '',
        info: mote.notat || '',
        planSkjult: skjult,
        punkter: skjult ? [] : liste(mote.tid, mote.kjoreplan || [], t),
        ovelse: skjult || !mote.ovelse ? null : { dato: mote.ovelse.dato, tid: mote.ovelse.tid, punkter: liste(mote.ovelse.tid, mote.ovelse.punkter || [], t) },
    };
}

module.exports = { GYLDIG_DAGER, lagNokkel, erNokkel, avtrykk, gyldigTil, erGyldig, tilSide };
