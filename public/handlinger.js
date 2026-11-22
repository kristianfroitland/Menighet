/**
 * Det som før sto som onclick/onsubmit/onchange/onerror i malene (v1.72). Innholdssikkerhetspolicyen tillater ikke
 * lenger skript i attributter (bare filer fra appen og skript med sidens engangskode, se server.js), så malene
 * bruker data-attributter, og dette skriptet gjør det samme for hele appen:
 *
 *   data-bekreft="tekst"     på et skjema (eller en knapp i det): spør før det sendes
 *   data-skjulbar="nøkkel"   et kort som kan skjules for godt, med en knapp data-skjul-husk="nøkkel" inni
 *   data-send-ved-endring    på et felt: sender skjemaet når valget endres
 *   data-skriv-ut            på en knapp: skriver ut siden
 *   data-kopier="felt-id"    på en knapp: kopierer feltets verdi, med data-kopiert som kvittering
 *   data-reserve="id"        på et bilde: skjules når det ikke kan vises, og elementet med id-en vises
 *   data-uleste="n"          på bjella: tallet på app-ikonet (v1.96.1), se oppdaterAppMerke
 *
 * Og filer på iPhone og iPad som app på hjemskjermen (`navigator.standalone`): der åpner iOS en fil på appens egen
 * adresse inni app-vinduet, også med target="_blank", og det er ingen vei tilbake. Der åpnes i stedet et lite ark i
 * appen som henter fila og gir den til delingsarket (Arkiver i Filer, Skriv ut, send). Tekstene kommer fra
 * data-tekster på <script>-taggen (partials/head.ejs), siden fila ikke har oversetteren.
 *
 * Lastes i <head> uten defer, så lytteren for bilder som feiler, står klar før det første bildet lastes.
 * Alt annet lytter på dokumentet og virker derfor også for det som legges til senere.
 */
(function () {
    'use strict';

    var TEKST = {};
    try { TEKST = JSON.parse((document.currentScript && document.currentScript.dataset.tekster) || '{}'); } catch (feil) { TEKST = {}; }

    // Fanges før sidens egne lyttere: sier personen nei, skal ingenting annet skje med skjemaet.
    // `data-bekreft` kan også stå på selve knappen (v1.84): da spør bare den knappen («Kan ikke», ikke «Ja»).
    document.addEventListener('submit', function (e) {
        var skjema = e.target;
        var knapp = e.submitter;
        var tekst = (knapp && knapp.dataset && knapp.dataset.bekreft) || (skjema && skjema.dataset && skjema.dataset.bekreft);
        if (tekst && !window.confirm(tekst)) {
            e.preventDefault();
            e.stopImmediatePropagation();
        }
    }, true);

    // `data-skjul-husk="nøkkel"` på en knapp (v1.84): skjuler nærmeste `[data-skjulbar]` og husker det i nettleseren, så
    // kortet ikke kommer tilbake («Ikke nå»). Det som står bak, finnes alltid også et annet sted på siden.
    function skjulNokkel(n) { return 'showflow-skjult-' + n; }
    document.addEventListener('click', function (e) {
        var knapp = e.target && e.target.closest && e.target.closest('[data-skjul-husk]');
        if (!knapp) return;
        var boks = knapp.closest('[data-skjulbar]');
        if (boks) boks.hidden = true;
        try { localStorage.setItem(skjulNokkel(knapp.dataset.skjulHusk), '1'); } catch (feil) { /* privat vindu */ }
    });
    document.addEventListener('DOMContentLoaded', function () {
        var bokser = document.querySelectorAll('[data-skjulbar]');
        for (var i = 0; i < bokser.length; i++) {
            try { if (localStorage.getItem(skjulNokkel(bokser[i].dataset.skjulbar))) bokser[i].hidden = true; } catch (feil) { /* privat vindu */ }
        }
    });

    document.addEventListener('change', function (e) {
        var felt = e.target;
        if (felt && felt.matches && felt.matches('[data-send-ved-endring]') && felt.form) felt.form.submit();
    });

    function kopier(knapp) {
        var felt = document.getElementById(knapp.dataset.kopier);
        if (!felt) return;
        felt.select();
        if (felt.setSelectionRange) felt.setSelectionRange(0, 99999);
        var kvitter = function () {
            if (!knapp.dataset.kopiert) return;
            var gammel = knapp.textContent;
            knapp.textContent = knapp.dataset.kopiert;
            setTimeout(function () { knapp.textContent = gammel; }, 1500);
        };
        var reserve = function () {
            try { document.execCommand('copy'); } catch (feil) { /* nettleseren sier nei: teksten er i alle fall merket */ }
            kvitter();
        };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(felt.value).then(kvitter, reserve);
        else reserve();
    }

    document.addEventListener('click', function (e) {
        var knapp = e.target && e.target.closest ? e.target.closest('[data-skriv-ut], [data-kopier]') : null;
        if (!knapp) return;
        if (knapp.hasAttribute('data-skriv-ut')) {
            e.preventDefault();
            window.print();
            return;
        }
        kopier(knapp);
    });

    // ---------- Filer på iPhone og iPad som app ----------

    // Samme som test-crawl kaller en fil: PDF, kalender, EasyWorship, CSV, zip, vedlegg og bilder.
    var FIL = /\.(pdf|ewsx|csv|zip|ics)(\?|$)|\/vedlegg\/\d|\/bilde\/|\/fil\/\d|\/filer\/\d/i;

    function filnavn(disposisjon, url) {
        var utf = /filename\*=UTF-8''([^;]+)/i.exec(disposisjon || '');
        if (utf) { try { return decodeURIComponent(utf[1]); } catch (feil) { /* videre */ } }
        var vanlig = /filename="([^"]+)"/i.exec(disposisjon || '');
        return vanlig ? vanlig[1] : (url.pathname.split('/').pop() || 'fil');
    }

    function element(navn, klasse, tekst) {
        var el = document.createElement(navn);
        if (klasse) el.className = klasse;
        if (tekst) el.textContent = tekst;
        return el;
    }

    function visFilArk(url, tittel) {
        var ark = element('dialog', 'fil-ark');
        ark.setAttribute('aria-label', tittel);
        ark.appendChild(element('h2', 'fil-ark-tittel', tittel));
        var status = element('p', 'fil-ark-status', TEKST.henter);
        status.setAttribute('role', 'status');
        ark.appendChild(status);
        var knapper = element('div', 'fil-ark-knapper');
        var del = element('button', 'knapp lampe', TEKST.del);
        del.type = 'button';
        del.disabled = true;
        var lukk = element('button', 'knapp sekundar', TEKST.lukk);
        lukk.type = 'button';
        knapper.appendChild(del);
        knapper.appendChild(lukk);
        ark.appendChild(knapper);
        document.body.appendChild(ark);
        ark.addEventListener('close', function () { ark.remove(); });
        lukk.addEventListener('click', function () { ark.close(); });
        ark.showModal();

        var fil = null;
        fetch(url.href, { credentials: 'same-origin' }).then(function (svar) {
            if (!svar.ok) throw new Error();
            return svar.blob().then(function (innhold) {
                fil = new File([innhold], filnavn(svar.headers.get('content-disposition'), url), { type: innhold.type || 'application/octet-stream' });
                if (!navigator.canShare({ files: [fil] })) throw new Error();
                status.textContent = TEKST.hjelp || '';
                del.disabled = false;
                del.focus();
            });
        }).catch(function () {
            status.textContent = TEKST.feilet;
        });
        // Et eget trykk, så delingsarket har et ferskt trykk å vise seg fra (iOS krever det).
        del.addEventListener('click', function () {
            if (fil) navigator.share({ files: [fil], title: tittel }).catch(function () { /* avbrutt */ });
        });
    }

    if (window.navigator.standalone === true) {
        document.addEventListener('click', function (e) {
            var lenke = e.target && e.target.closest ? e.target.closest('a[target="_blank"][href]') : null;
            if (!lenke || e.defaultPrevented) return;
            var url = new URL(lenke.href, location.href);
            if (url.origin !== location.origin || !FIL.test(url.pathname + url.search)) return;
            // Uten deling (eldre iOS) eller <dialog> går det som før.
            if (!navigator.canShare || typeof HTMLDialogElement === 'undefined') return;
            e.preventDefault();
            visFilArk(url, lenke.textContent.replace(/\s+/g, ' ').trim());
        });
    }

    // Tallet på app-ikonet (v1.96.1): push setter det (sw.js), men bare appen vet når varslene er lest. Hver side med
    // bjella setter det til antallet uleste, og når alt er lest, fjernes tallet og varslene på låseskjermen. Før ble
    // tallet stående for alltid. Skriptet lastes i <head>, så bjella finnes først når dokumentet er lest inn.
    function oppdaterAppMerke() {
        var bjelle = document.querySelector('.varsel-meny[data-uleste]');
        if (!bjelle) return;
        var antall = Number(bjelle.getAttribute('data-uleste')) || 0;
        try {
            if (antall > 0 && navigator.setAppBadge) navigator.setAppBadge(antall).catch(function () {});
            else if (antall === 0 && navigator.clearAppBadge) navigator.clearAppBadge().catch(function () {});
        } catch (feil) { /* nettleseren har ikke tall på ikonet */ }
        if (antall === 0 && navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
            navigator.serviceWorker.getRegistration().then(function (reg) {
                if (!reg || !reg.getNotifications) return;
                return reg.getNotifications().then(function (liste) {
                    liste.forEach(function (n) { n.close(); });
                });
            }).catch(function () {});
        }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', oppdaterAppMerke);
    else oppdaterAppMerke();

    // Bildefeil bobler ikke opp, så lytteren må fange dem på vei ned.
    document.addEventListener('error', function (e) {
        var bilde = e.target;
        if (!bilde || bilde.tagName !== 'IMG' || !bilde.dataset.reserve) return;
        bilde.style.display = 'none';
        var reserve = document.getElementById(bilde.dataset.reserve);
        if (reserve) {
            reserve.hidden = false;
            reserve.style.display = '';
        }
    }, true);
})();
