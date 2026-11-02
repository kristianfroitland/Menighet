/* Samtalene i innboksen og feilmeldingene (v1.70): nye meldinger hentes av seg selv, og «Kopier til Claude». */
(function () {
    var vindu = document.querySelector('[data-samtale]');
    if (vindu) {
        var egen = vindu.dataset.egen;
        var navn = { kunde: vindu.dataset.navnKunde, msp: vindu.dataset.navnMsp };
        var opptatt = false;

        var tilBunn = function () { vindu.scrollTop = vindu.scrollHeight; };

        var sisteId = function () {
            var alle = vindu.querySelectorAll('[data-melding]');
            return alle.length ? Number(alle[alle.length - 1].dataset.melding) : 0;
        };

        var tegn = function (m) {
            var tom = vindu.querySelector('[data-tom]');
            if (tom) tom.remove();
            var rad = document.createElement('div');
            rad.className = 'chat-melding' + (m.fra === egen ? ' egen' : '');
            rad.dataset.melding = m.id;
            var meta = document.createElement('div');
            meta.className = 'chat-meta';
            meta.textContent = navn[m.fra] + ' · ' + m.tid;
            var tekst = document.createElement('div');
            tekst.className = 'chat-tekst';
            tekst.textContent = m.tekst;
            rad.appendChild(meta);
            rad.appendChild(tekst);
            vindu.appendChild(rad);
        };

        var hent = function () {
            if (document.hidden || opptatt) return;
            opptatt = true;
            fetch(vindu.dataset.oppdater + '?etter=' + sisteId(), { headers: { Accept: 'application/json' } })
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (data) {
                    if (!data || data.meldinger.length === 0) return;
                    data.meldinger.forEach(tegn);
                    tilBunn();
                })
                .catch(function () { /* prøver igjen om litt */ })
                .then(function () { opptatt = false; });
        };

        tilBunn();
        setInterval(hent, 10000);
    }

    var kopier = document.querySelector('[data-kopier]');
    if (kopier) {
        var kilde = document.getElementById(kopier.dataset.kopier);
        var ferdig = function () { kopier.textContent = kopier.dataset.kopiert; };
        kopier.addEventListener('click', function () {
            var reserve = function () {
                var detaljer = kilde.closest('details');
                if (detaljer) detaljer.open = true;
                kilde.select();
                if (document.execCommand('copy')) ferdig();
            };
            if (navigator.clipboard) navigator.clipboard.writeText(kilde.value).then(ferdig, reserve);
            else reserve();
        });
    }
})();
