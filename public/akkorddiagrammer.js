/**
 * Gitargrep for akkorddiagram-stripen i Notestativet.
 *
 * To kilder, i denne rekkefølgen:
 *  1. En håndkuratert tabell med de åpne grepene alle kan (C, G, Em, D7 …).
 *     Disse må være håndskrevet — en generator ville gitt teknisk korrekte,
 *     men unødvendig vanskelige grep der det finnes et opplagt åpent.
 *  2. Barré-fallback ut fra E-form og A-form for alt annet. Bevisst kun to
 *     former, ikke en full CAGED-generator: to former er alltid spillbare og
 *     alltid forutsigbare, og velger vi den som havner lavest på halsen får
 *     man i praksis grepet en gitarist ville valgt selv.
 *
 * Finnes ikke akkorden i noen av delene (rare kvaliteter som «add9#11»),
 * returneres null og visningen dropper bare diagrammet — det er ikke en feil.
 *
 * Kjører både i nettleser og Node, av samme grunn som public/akkordteori.js.
 */
(function (root, fabrikk) {
    var api = fabrikk();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Akkorddiagrammer = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var HALVTONER = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
    var KVALITETER = ['dur', 'm', '7', 'maj7', 'm7', 'sus2', 'sus4'];

    /**
     * Kvalitetsskrivemåter folk faktisk bruker, samlet til vårt lille sett.
     * Nødvendig fordi tekst limt inn fra andre verktøy skriver samme akkord
     * på mange måter («maj7», «M7», «Δ7»).
     */
    function normaliserKvalitet(kvalitet) {
        var k = String(kvalitet || '').trim().replace(/△|Δ/g, 'maj');
        if (k === '') return 'dur';
        if (/^(m|min|-)$/i.test(k)) return 'm';
        if (/^7$/.test(k)) return '7';
        if (/^(maj7|M7|maj)$/.test(k)) return 'maj7';
        if (/^(m7|min7|-7)$/i.test(k)) return 'm7';
        if (/^sus2$/i.test(k)) return 'sus2';
        if (/^(sus4|sus)$/i.test(k)) return 'sus4';
        return null;
    }

    function tilHalvtone(tone) {
        var treff = String(tone || '').replace(/♯/g, '#').replace(/♭/g, 'b').match(/^([A-G])([#b]?)$/);
        if (!treff) return null;
        var verdi = HALVTONER[treff[1]];
        if (treff[2] === '#') verdi++;
        if (treff[2] === 'b') verdi--;
        return ((verdi % 12) + 12) % 12;
    }

    // -1 = ikke spill strengen, 0 = løs streng. Rekkefølge: lav E → høy e.
    var APNE = {
        'C|dur': [-1, 3, 2, 0, 1, 0],
        'C|7': [-1, 3, 2, 3, 1, 0],
        'C|maj7': [-1, 3, 2, 0, 0, 0],
        'A|dur': [-1, 0, 2, 2, 2, 0],
        'A|m': [-1, 0, 2, 2, 1, 0],
        'A|7': [-1, 0, 2, 0, 2, 0],
        'A|m7': [-1, 0, 2, 0, 1, 0],
        'A|maj7': [-1, 0, 2, 1, 2, 0],
        'A|sus2': [-1, 0, 2, 2, 0, 0],
        'A|sus4': [-1, 0, 2, 2, 3, 0],
        'G|dur': [3, 2, 0, 0, 0, 3],
        'G|7': [3, 2, 0, 0, 0, 1],
        'G|maj7': [3, 2, 0, 0, 0, 2],
        'E|dur': [0, 2, 2, 1, 0, 0],
        'E|m': [0, 2, 2, 0, 0, 0],
        'E|7': [0, 2, 0, 1, 0, 0],
        'E|m7': [0, 2, 0, 0, 0, 0],
        'E|maj7': [0, 2, 1, 1, 0, 0],
        'E|sus4': [0, 2, 2, 2, 0, 0],
        'D|dur': [-1, -1, 0, 2, 3, 2],
        'D|m': [-1, -1, 0, 2, 3, 1],
        'D|7': [-1, -1, 0, 2, 1, 2],
        'D|m7': [-1, -1, 0, 2, 1, 1],
        'D|maj7': [-1, -1, 0, 2, 2, 2],
        'D|sus2': [-1, -1, 0, 2, 3, 0],
        'D|sus4': [-1, -1, 0, 2, 3, 3],
    };

    // Grunntonen ligger på 6. streng (lav E).
    var E_FORM = {
        dur: [0, 2, 2, 1, 0, 0],
        m: [0, 2, 2, 0, 0, 0],
        '7': [0, 2, 0, 1, 0, 0],
        maj7: [0, 2, 1, 1, 0, 0],
        m7: [0, 2, 0, 0, 0, 0],
        sus4: [0, 2, 2, 2, 0, 0],
        sus2: null, // finnes ikke som brukbar E-form; A-formen brukes i stedet
    };

    // Grunntonen ligger på 5. streng (A).
    var A_FORM = {
        dur: [-1, 0, 2, 2, 2, 0],
        m: [-1, 0, 2, 2, 1, 0],
        '7': [-1, 0, 2, 0, 2, 0],
        maj7: [-1, 0, 2, 1, 2, 0],
        m7: [-1, 0, 2, 0, 1, 0],
        sus4: [-1, 0, 2, 2, 3, 0],
        sus2: [-1, 0, 2, 2, 0, 0],
    };

    function flyttForm(form, band) {
        return form.map(function (b) { return b === -1 ? -1 : b + band; });
    }

    /**
     * Grep for én akkord, eller null.
     * `kvalitet` er alt etter grunntonen slik det står i akkordarket («m7»).
     */
    function finn(grunntone, kvalitet) {
        var kv = normaliserKvalitet(kvalitet);
        if (!kv) return null;

        var halvtone = tilHalvtone(grunntone);
        if (halvtone === null) return null;

        // 1. Åpent grep hvis vi har et. Bare de rene tonenavnene (C, D, E …)
        //    finnes i tabellen — «Bb» har ikke noe åpent grep og faller
        //    naturlig gjennom til barré under.
        var apen = APNE[String(grunntone).replace(/♯/g, '#').replace(/♭/g, 'b') + '|' + kv];
        if (apen) return { posisjoner: apen.slice(), barre: null, barreFra: 0 };

        // 2. Barré. Velger den formen som havner lavest på halsen — det er
        //    grepet en gitarist ville tatt.
        var bandE = ((halvtone - 4) % 12 + 12) % 12;
        var bandA = ((halvtone - 9) % 12 + 12) % 12;

        var kandidater = [];
        if (E_FORM[kv] && bandE >= 1) kandidater.push({ form: E_FORM[kv], band: bandE, fra: 0 });
        if (A_FORM[kv] && bandA >= 1) kandidater.push({ form: A_FORM[kv], band: bandA, fra: 1 });
        if (kandidater.length === 0) return null;

        kandidater.sort(function (a, b) { return a.band - b.band; });
        var valgt = kandidater[0];
        return {
            posisjoner: flyttForm(valgt.form, valgt.band),
            barre: valgt.band,
            barreFra: valgt.fra,
        };
    }


    return { finn: finn, normaliserKvalitet: normaliserKvalitet, KVALITETER: KVALITETER };
});
