/*
 * Personvelgeren i bemanningsmatrisen og på søndagsskolesiden (v1.88), og «Legg til som gjest» i den (v1.109).
 *
 * De som har rollen blant sine «Vanlige roller», står først når en celle åpnes, og resten etter. Rekkefølgen
 * innenfor hver gruppe er som lista kom (etter navn). `delt` er sann når begge gruppene har noen: bare da får
 * de hver sin overskrift, ellers ser lista ut som før.
 */
(function () {
    window.personerForRolle = function (personer, rolleId) {
        var faste = [];
        var andre = [];
        (personer || []).forEach(function (p) {
            ((p.roller || []).indexOf(Number(rolleId)) !== -1 ? faste : andre).push(p);
        });
        return { faste: faste, andre: andre, delt: faste.length > 0 && andre.length > 0 };
    };

    /*
     * «Legg til som gjest» i velgeren (v1.109): feltet `[data-gjest-navn]` og knappen `[data-gjest-legg-til]` sender navnet
     * til `valg.url` (src/routes/gjester.js). Finnes det en gjest med samme navn, får vi den. `valg.lagtTil` får personen
     * ({ id, navn, roller: [], gjest: true }) og legger den i lista; `valg.feilet` sier fra når det ikke gikk.
     * Enter i feltet gjør det samme som knappen.
     */
    window.kobleGjestIVelger = function (velger, valg) {
        var felt = velger.querySelector('[data-gjest-navn]');
        var knapp = velger.querySelector('[data-gjest-legg-til]');
        if (!felt || !knapp) return;
        function send() {
            var navn = felt.value.trim();
            if (!navn) { felt.focus(); return; }
            knapp.disabled = true;
            fetch(valg.url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ csrf: valg.csrf, navn: navn }),
            }).then(function (r) {
                if (!r.ok) throw new Error('avvist');
                return r.json();
            }).then(function (d) {
                knapp.disabled = false;
                felt.value = '';
                valg.lagtTil({ id: d.id, navn: d.navn, roller: [], gjest: true });
            }).catch(function () {
                knapp.disabled = false;
                valg.feilet();
            });
        }
        knapp.addEventListener('click', send);
        felt.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                send();
            }
        });
    };
})();
