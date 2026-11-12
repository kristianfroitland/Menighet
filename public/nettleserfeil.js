/* Registrer bare plasseringen og typen til ufangede JavaScript-feil. */
(function () {
    'use strict';

    const { url, csrf, side } = document.currentScript.dataset;
    const rapportert = new Set();
    const feiltyper = new Set(['Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError', 'URIError', 'EvalError', 'AggregateError']);

    function rapporter(hendelse, feil, kilde, linje, kolonne) {
        if (!kilde || rapportert.size >= 5 || !Number.isInteger(linje) || linje < 1) return;
        let adresse;
        try { adresse = new URL(kilde); } catch { return; }
        if (adresse.origin !== location.origin) return;

        let fil = '';
        if (adresse.pathname !== location.pathname) {
            // En fil må være et skript appen faktisk har lastet på denne siden.
            const lastet = Array.from(document.scripts).some((skript) =>
                skript.src && skript.src.split(/[?#]/, 1)[0] === adresse.origin + adresse.pathname);
            if (!lastet || !/^\/(?:intercom\/)?[a-z0-9-]+\.js$/.test(adresse.pathname)) return;
            fil = adresse.pathname;
        }

        const type = feil && feiltyper.has(feil.name) ? feil.name : 'Error';
        const data = { side, hendelse, type, fil, linje, kolonne };
        const nokkel = JSON.stringify(data);
        if (rapportert.has(nokkel)) return;
        rapportert.add(nokkel);
        fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            referrerPolicy: 'no-referrer',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ csrf, ...data }),
        }).catch(() => {});
    }

    window.addEventListener('error', (e) => {
        if (e instanceof ErrorEvent) rapporter('feil', e.error, e.filename, e.lineno, e.colno);
    });

    window.addEventListener('unhandledrejection', (e) => {
        const feil = e.reason;
        if (!(feil instanceof Error) || typeof feil.stack !== 'string') return;
        // Nettleserne bruker ulike rammeformater. URL og posisjon leses lokalt.
        for (const ramme of feil.stack.slice(0, 4000).split('\n')) {
            const treff = ramme.match(/(?:^|[@(\s])(https?:\/\/[^\s)]+):(\d+):(\d+)\)?$/);
            if (!treff) continue;
            rapporter('promise', feil, treff[1], Number(treff[2]), Number(treff[3]));
            break;
        }
    });
})();
