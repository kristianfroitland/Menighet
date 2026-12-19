/**
 * Live på gjestesiden (v1.109, views/gjest.ejs): følger møtet over den samme sanntidskanalen som live-visningen, med gjestens
 * eget token (src/liveAuth.js#lagGjesteToken), gjennom public/sanntid.js. Merker punktet som går nå og viser «Nå» og
 * «Neste». Alt skrives med textContent: titlene er tekst noen har skrevet.
 *
 * Slås lenken av eller byttes, lukker serveren tilkoblingen med 4001, og siden laster seg på nytt (sanntid.js) og viser at
 * lenken ikke virker lenger. Blir kjøreplanen et utkast, eller publisert, mens siden står åpen, lastes den også på nytt.
 */
(function () {
    'use strict';
    var boks = document.getElementById('gjest-live');
    if (!boks || typeof window.kobleSanntid !== 'function') return;
    var naa = document.getElementById('gjest-naa');
    var nesteRad = document.getElementById('gjest-neste-rad');
    var neste = document.getElementById('gjest-neste');
    var planSkjult = boks.getAttribute('data-plan-skjult') === '1';

    function merk(id) {
        var punkter = document.querySelectorAll('[data-punkt]');
        for (var i = 0; i < punkter.length; i++) {
            var aktiv = id !== null && id !== undefined && punkter[i].getAttribute('data-punkt') === String(id);
            punkter[i].classList.toggle('punkt-aktiv', aktiv);
            if (aktiv) punkter[i].setAttribute('aria-current', 'step');
            else punkter[i].removeAttribute('aria-current');
        }
    }

    window.kobleSanntid({
        wsUrl: boks.getAttribute('data-ws-url'),
        tokenUrl: boks.getAttribute('data-token-url'),
        melding: function (d) {
            if (!d || d.type || d.feil) return;
            if (!!d.planSkjult !== planSkjult) {
                location.reload();
                return;
            }
            merk(d.aktivtPunktId);
            if (d.aktivt) {
                naa.textContent = d.aktivt.tittel || '';
                boks.hidden = false;
            } else {
                boks.hidden = true;
            }
            if (d.aktivt && d.neste) {
                neste.textContent = d.neste.tittel || '';
                nesteRad.hidden = false;
            } else {
                nesteRad.hidden = true;
            }
        },
    });
})();
