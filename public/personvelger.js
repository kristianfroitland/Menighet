/*
 * Personvelgeren i bemanningsmatrisen og på søndagsskolesiden (v1.88).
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
})();
