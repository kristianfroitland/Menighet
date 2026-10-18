/**
 * Bro mellom den nedlastbare appen og serveren for push-varsler.
 *
 * Denne filen serveres av NETTSTEDET, ikke pakket inn i app-binæret. Appen
 * laster nettstedet i en webview, så broen oppdateres sammen med resten av
 * appen — uten en ny runde gjennom App Store.
 *
 * I en vanlig nettleser gjør filen ingenting: `window.Capacitor` finnes ikke,
 * og Web Push (se partials/pushOppsett.ejs) tar seg av varslene der i stedet.
 */
(function () {
    var C = window.Capacitor;
    if (!C || !C.isNativePlatform || !C.isNativePlatform()) return;

    var Push = C.Plugins && C.Plugins.PushNotifications;
    var App = C.Plugins && C.Plugins.App;
    if (!Push) return;

    /* Serveren legger disse på <body> for innloggede sider. Er de ikke der, er
       vi ikke innlogget ennå, og da finnes det ingen bruker å knytte enheten til. */
    var kropp = document.body;
    var registrerUrl = kropp.getAttribute('data-native-push-url');
    var csrf = kropp.getAttribute('data-native-push-csrf');
    if (!registrerUrl || !csrf) return;

    var plattform = C.getPlatform ? C.getPlatform() : 'ukjent';

    /* Tokenet endrer seg av og til (appen installeres om, Firebase roterer).
       Vi husker det siste vi sendte, slik at vi ikke sender det samme på nytt
       ved hver eneste sidelasting. */
    var LAGER = 'nativePushToken';

    Push.addListener('registration', function (t) {
        var token = t && t.value;
        if (!token) return;
        try {
            if (localStorage.getItem(LAGER) === token) return;
        } catch (e) { /* privat modus e.l. — send heller én gang for mye */ }

        fetch(registrerUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ csrf: csrf, token: token, plattform: plattform }),
        }).then(function (r) {
            if (!r.ok) throw new Error('avvist');
            try { localStorage.setItem(LAGER, token); } catch (e) {}
        }).catch(function () {
            // Neste sidelasting prøver igjen; tokenet er ikke lagret.
        });
    });

    Push.addListener('registrationError', function (feil) {
        console.error('Klarte ikke registrere for push:', feil && feil.error);
    });

    /* Trykk på et varsel skal lande der saken er, ikke bare åpne appen. */
    Push.addListener('pushNotificationActionPerformed', function (h) {
        var lenke = h && h.notification && h.notification.data && h.notification.data.lenke;
        if (lenke) location.assign(lenke);
    });

    /* Tillatelsen spørres om ved oppstart. iOS viser systemdialogen én gang;
       sier brukeren nei, må de skru det på i Innstillinger etterpå. */
    Push.checkPermissions().then(function (p) {
        if (p.receive === 'granted') return Push.register();
        if (p.receive === 'prompt' || p.receive === 'prompt-with-rationale') {
            return Push.requestPermissions().then(function (svar) {
                if (svar.receive === 'granted') return Push.register();
            });
        }
    }).catch(function () { /* plugin ikke tilgjengelig */ });

    /* Android sitt tilbake-knappetrykk skal gå tilbake i historikken, ikke
       lukke appen med én gang — ellers mister man plassen sin i møteplanen. */
    if (App && App.addListener) {
        App.addListener('backButton', function (e) {
            if (e.canGoBack || history.length > 1) history.back();
            else App.exitApp();
        });
    }
})();
