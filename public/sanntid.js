/*
 * Sanntidstilkoblingen til live-visningen, notestativet, presentasjonen og chatten (v1.102.1).
 *
 * Tokenet i adressen varer i seks timer, og serveren svarer 401 på et utgått token (403 når personen ikke lenger har
 * tilgang). Nettleseren viser ikke statuskoden til en WebSocket som ble avvist, bare at den lukket seg, så før hvert
 * nytt forsøk hentes en ny adresse fra `tokenUrl`, med økende ventetid (1,5 s, 2,25 s, … høyst 15 s, ±20 % så ikke
 * alle kommer samtidig etter en ny versjon). Før prøvde sidene den samme adressen igjen og igjen.
 *
 * Svarer `tokenUrl` at økta er borte (sendt til innloggingen) eller at siden ikke finnes lenger (401/403/404, og 410 for
 * en gjestelenke som er slått av eller utløpt, v1.109), eller
 * lukker serveren med 4001 (personen er deaktivert), lastes siden på nytt, høyst én gang i minuttet: da ser personen
 * innloggingen eller feilsiden i stedet for en side som aldri oppdateres. Uten svar fra serveren (nettet er borte, eller
 * 5xx) prøves den gamle adressen, så siden kommer seg av seg selv når nettet er tilbake. Sceneklokka og intercomen har
 * hver sin utgave av det samme (moteScene.ejs, intercom/klient.js).
 *
 * Bruk: var forbindelse = kobleSanntid({ wsUrl, tokenUrl, melding: function (data) { … }, apnet: function () { … } });
 * forbindelse.send(tekst) gir false når den ikke er åpen.
 */
(function () {
    'use strict';
    var MAKS_MS = 15000;
    var LASTET_NOKKEL = 'showflow-sanntid-lastet';

    function kobleSanntid(valg) {
        var wsUrl = valg.wsUrl || '';
        var forsok = 0;
        var socket = null;
        var timer = null;
        var stoppet = false;

        function ventetid() {
            return Math.round(Math.min(MAKS_MS, 1000 * Math.pow(1.5, forsok) * (0.8 + Math.random() * 0.4)));
        }

        /** Laster siden på nytt, men ikke hvis det er gjort det siste minuttet (da prøver den videre). */
        function lastPaNytt() {
            var sist = 0;
            try { sist = Number(sessionStorage.getItem(LASTET_NOKKEL)) || 0; } catch (e) { /* privat modus */ }
            if (Date.now() - sist < 60000) return false;
            try { sessionStorage.setItem(LASTET_NOKKEL, String(Date.now())); } catch (e) { /* privat modus */ }
            stoppet = true;
            clearTimeout(timer);
            location.reload();
            return true;
        }

        function nyAdresse() {
            if (!valg.tokenUrl) return Promise.resolve();
            return fetch(valg.tokenUrl, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
                .then(function (svar) {
                    if (svar.redirected || svar.status === 401 || svar.status === 403 || svar.status === 404 || svar.status === 410) {
                        lastPaNytt();
                        return null;
                    }
                    return svar.ok ? svar.json() : null;
                })
                .then(function (d) {
                    if (d && typeof d.wsUrl === 'string' && d.wsUrl.indexOf('/ws/') === 0) wsUrl = d.wsUrl;
                })
                .catch(function () { /* ikke noe svar: den gamle adressen prøves */ });
        }

        function igjen() {
            if (stoppet) return;
            forsok++;
            clearTimeout(timer);
            timer = setTimeout(function () { nyAdresse().then(apne); }, ventetid());
        }

        function apne() {
            if (stoppet) return;
            if (!wsUrl) { igjen(); return; }
            var ws = new WebSocket((location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + wsUrl);
            socket = ws;
            ws.addEventListener('open', function () {
                if (socket !== ws) return;
                forsok = 0;
                if (valg.apnet) valg.apnet();
            });
            ws.addEventListener('message', function (e) {
                var data;
                try { data = JSON.parse(e.data); } catch (feil) { return; }
                valg.melding(data);
            });
            ws.addEventListener('close', function (e) {
                if (socket !== ws) return;
                socket = null;
                if (e && e.code === 4001 && lastPaNytt()) return;
                igjen();
            });
            ws.addEventListener('error', function () {
                try { ws.close(); } catch (feil) { /* lukket */ }
            });
        }

        apne();
        return {
            send: function (tekst) {
                if (!socket || socket.readyState !== 1) return false;
                try { socket.send(tekst); } catch (e) { return false; }
                return true;
            },
            apen: function () { return !!socket && socket.readyState === 1; },
        };
    }

    window.kobleSanntid = kobleSanntid;
})();
