/**
 * Skjemaene i kjøreplanen (v1.106: flyttet hit fra moteKjoreplan.ejs, så siden for en bolk bruker det samme): typevalget,
 * sangvelgeren og dra-og-slipp. Leser `REDIGER_TEKST` (rekkefolgeFeilet, mistetKontakt), som siden setter i et skript FØR
 * denne fila.
 */
/**
 * Toneart/tempo/taktart er kun relevant for sanger — å vise dem for et
 * punkt av type «Pause» eller «Annonsering» var bare forvirrende støy
 * («hvorfor har en kaffepause et tempo?»). Skjules/vises live når admin
 * bytter type i nedtrekksmenyen, i tillegg til riktig starttilstand basert
 * på punktets faktiske type ved sidelasting.
 */
(function () {
    function oppdater(velger) {
        var skjema = velger.closest('form');
        var felt = skjema.querySelector('[data-musikk-felt]');
        if (felt) felt.hidden = velger.value !== 'sang';
        // «Lovsang kan fylle denne» gjelder bare en bolk (v1.106).
        var bolkFelt = skjema.querySelector('[data-bolk-felt]');
        if (bolkFelt) bolkFelt.hidden = velger.value !== 'bolk';
    }
    document.querySelectorAll('[data-type-velger]').forEach(function (velger) {
        oppdater(velger);
        velger.addEventListener('change', function () { oppdater(velger); });
    });
})();

/**
 * Sangvelger: søker i sangbiblioteket og kobler punktet til en biblioteksang.
 *
 * Når en sang velges settes også tittelen på punktet, slik at raden i
 * kjøreplanen leser riktig med én gang — og slik at punktet fortsatt har en
 * fornuftig tittel hvis sangen en dag slettes fra biblioteket (da nullstilles
 * bare koblingen, ikke teksten).
 */
(function () {
    document.querySelectorAll('[data-sangvelger]').forEach(function (velger) {
        var sokUrl = velger.dataset.sokUrl;
        var skjult = velger.querySelector('[data-sang-id]');
        var valgtBoks = velger.querySelector('[data-sang-valgt]');
        var navnEl = velger.querySelector('[data-sang-navn]');
        var sokBoks = velger.querySelector('[data-sang-sok]');
        var input = velger.querySelector('[data-sang-input]');
        var treffliste = velger.querySelector('[data-sang-treff]');
        var skjema = velger.closest('form');
        var tittelFelt = skjema.querySelector('input[name="tittel"]');
        var timer = null;

        function visValgt(navn) {
            navnEl.textContent = navn;
            valgtBoks.hidden = false;
            sokBoks.hidden = true;
            treffliste.hidden = true;
        }

        velger.querySelector('[data-sang-frikoble]').addEventListener('click', function () {
            skjult.value = '';
            valgtBoks.hidden = true;
            sokBoks.hidden = false;
            input.value = '';
        });

        function sok() {
            var q = input.value.trim();
            if (!q) { treffliste.hidden = true; return; }
            fetch(sokUrl + '?q=' + encodeURIComponent(q), { credentials: 'same-origin' })
                .then(function (r) { return r.ok ? r.json() : []; })
                .then(function (treff) {
                    treffliste.innerHTML = '';
                    if (treff.length === 0) { treffliste.hidden = true; return; }
                    treff.forEach(function (s) {
                        var li = document.createElement('li');
                        var knapp = document.createElement('button');
                        knapp.type = 'button';
                        knapp.className = 'sangvelger-treff-knapp';
                        var detaljer = [s.artist, s.toneart, s.tempoBpm ? '♩ ' + s.tempoBpm : '']
                            .filter(Boolean).join(' · ');
                        knapp.textContent = s.tittel + (detaljer ? ' — ' + detaljer : '');
                        knapp.addEventListener('click', function () {
                            skjult.value = s.id;
                            if (tittelFelt) tittelFelt.value = s.tittel;
                            visValgt(s.tittel + (s.artist ? ' · ' + s.artist : ''));
                        });
                        li.appendChild(knapp);
                        treffliste.appendChild(li);
                    });
                    treffliste.hidden = false;
                })
                .catch(function () { treffliste.hidden = true; });
        }

        input.addEventListener('input', function () {
            clearTimeout(timer);
            timer = setTimeout(sok, 250);
        });
        // Enter i søkefeltet skal ikke sende inn hele punkt-skjemaet.
        input.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); sok(); }
        });
    });
})();

/**
 * Dra-og-slipp av kjøreplanpunkter.
 *
 * Bruker pointer events, ikke HTML5 drag-and-drop: sistnevnte fungerer ikke
 * på berøringsskjermer, og halvparten av brukerne planlegger møtet på mobil.
 * Opp/ned-knappene står igjen som fullverdig alternativ — dra-og-slipp er en
 * snarvei, ikke eneste vei.
 *
 * Bolker (v1.106): punktene i en bolk står i en egen liste inni bolkens rad. Hver liste sorterer bare sine egne rader
 * (direkte barn), så en bolk flyttes med innholdet, og et punkt dras ikke ut av bolken her (det gjøres med «Bolk» i
 * punktets skjema). Svaret har hele planens rekkefølge (`ider`), så klokkeslettene settes på hver rad etter id.
 */
document.querySelectorAll('.kjoreplan-sorterbar').forEach(function (liste) {
    var url = liste.dataset.sorterUrl;
    var csrf = liste.dataset.csrf;
    var drar = null;
    var startY = 0;
    var flyttet = false;

    function rader() {
        return Array.prototype.slice.call(liste.querySelectorAll(':scope > .kjoreplan-rad'));
    }

    function radUnder(y) {
        return rader().find(function (rad) {
            if (rad === drar) return false;
            var r = rad.getBoundingClientRect();
            return y >= r.top && y <= r.bottom;
        });
    }

    liste.addEventListener('pointerdown', function (e) {
        var handtak = e.target.closest('.kjoreplan-rad > .dra-handtak');
        if (!handtak) return;
        var rad = handtak.closest('.kjoreplan-rad');
        // En rad i en bolk tilhører den indre lista: den ytre skal ikke ta den.
        if (!rad || rad.parentElement !== liste) return;
        drar = rad;
        startY = e.clientY;
        flyttet = false;
        drar.classList.add('drar');
        // Fanger pekeren slik at dragingen fortsetter selv om markøren
        // forlater raden — uten dette «slipper» elementet ved raske bevegelser.
        handtak.setPointerCapture(e.pointerId);
        e.preventDefault();
    });

    liste.addEventListener('pointermove', function (e) {
        if (!drar) return;
        if (Math.abs(e.clientY - startY) > 4) flyttet = true;
        var over = radUnder(e.clientY);
        if (!over) return;
        var r = over.getBoundingClientRect();
        var underMidten = e.clientY > r.top + r.height / 2;
        liste.insertBefore(drar, underMidten ? over.nextSibling : over);
    });

    function avslutt() {
        if (!drar) return;
        drar.classList.remove('drar');
        drar = null;
        if (!flyttet) return;
        lagreRekkefolge();
    }
    // På dokumentet, ikke lista: raden flyttes i siden mens den dras, og da slipper nettleseren pekerfangsten. Slippes
    // knappen utenfor lista (under kanten av skjermen), skal dragingen likevel avsluttes og lagres.
    document.addEventListener('pointerup', avslutt);
    document.addEventListener('pointercancel', avslutt);

    function lagreRekkefolge() {
        var ider = rader().map(function (rad) { return rad.dataset.punktId; });
        liste.classList.add('lagrer');
        var kropp = 'csrf=' + encodeURIComponent(csrf) + '&rekkefolge=' + encodeURIComponent(ider.join(','));
        fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: kropp,
            credentials: 'same-origin'
        }).then(function (svar) {
            liste.classList.remove('lagrer');
            if (!svar.ok) {
                // Rekkefølgen i databasen er nå ukjent for oss; last på nytt
                // så skjermen viser det som faktisk er lagret.
                alert(REDIGER_TEKST.rekkefolgeFeilet);
                location.reload();
                return;
            }
            oppdaterPilKnapper();
            return svar.json().then(function (data) {
                if (data && data.tider && data.ider) oppdaterKlokker(data.ider, data.tider.starter);
            });
        }).catch(function () {
            liste.classList.remove('lagrer');
            alert(REDIGER_TEKST.mistetKontakt);
            location.reload();
        });
    }

    // Pilene er slått av på første/siste rad — det må følge den nye rekkefølgen.
    function oppdaterPilKnapper() {
        var alle = rader();
        alle.forEach(function (rad, i) {
            var knapper = rad.querySelectorAll(':scope > .rad-knapper button');
            if (knapper[0]) knapper[0].disabled = i === 0;
            if (knapper[1]) knapper[1].disabled = i === alle.length - 1;
        });
    }

    // Klokkeslettene følger også rekkefølgen. Serveren har regnet dem ut, i planens rekkefølge (`ider`), også for
    // radene i bolkene og i den ytre lista når en bolk ble flyttet.
    function oppdaterKlokker(ider, starter) {
        var plan = liste.closest('.kjoreplan-topp') || liste;
        plan.querySelectorAll('.kjoreplan-rad').forEach(function (rad) {
            var i = ider.indexOf(Number(rad.dataset.punktId));
            var klokke = rad.querySelector(':scope > .punkt-innhold > .punkt-klokke');
            if (klokke && i !== -1 && starter[i]) klokke.textContent = starter[i];
        });
    }
});
