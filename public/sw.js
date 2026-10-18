/**
 * Service worker.
 *
 * To oppgaver, bevisst ikke flere:
 *
 *  1. Ta imot push-varsler når appen er lukket. Dette er hele grunnen til at
 *     filen finnes — uten en service worker finnes det ingen måte for
 *     nettleseren å vekke appen på.
 *
 *  2. Vise en enkel «ingen nett»-side i stedet for nettleserens dinosaur når
 *     man åpner appen uten dekning.
 *
 * Det er BEVISST ingen caching av sider eller data. Appen handler om hvem som
 * står oppført akkurat nå og hvor langt møtet har kommet; en tre timer gammel
 * kjøreplan servert fra cache ville vært verre enn en feilmelding. Å cache
 * riktig her krever en gjennomtenkt invalidering vi ikke trenger ennå.
 */

const VERSJON = 'v2';
const SKALL = 'skall-' + VERSJON;

/**
 * Tekstene i offline-siden og i et varsel uten egen tekst. En service worker
 * har ikke sidens oversetter (t()), så de få ordene som trengs ligger her,
 * valgt etter nettleserens språk. Ukjent språk gir norsk — samme reserve som
 * resten av appen bruker.
 */
const TEKSTER = {
    nb: { tittel: 'Ingen forbindelse', tekst: 'Møteplanen krever nett for å vise hvem som står oppført akkurat nå.', igjen: 'Prøv igjen', varsel: 'Du har et nytt varsel.' },
    en: { tittel: 'No connection', tekst: 'The meeting plan needs a connection to show who is scheduled right now.', igjen: 'Try again', varsel: 'You have a new notification.' },
    da: { tittel: 'Ingen forbindelse', tekst: 'Mødeplanen kræver netforbindelse for at vise, hvem der står opført lige nu.', igjen: 'Prøv igen', varsel: 'Du har en ny notifikation.' },
    sv: { tittel: 'Ingen anslutning', tekst: 'Mötesplanen kräver nätverk för att visa vem som är uppsatt just nu.', igjen: 'Försök igen', varsel: 'Du har en ny avisering.' },
    de: { tittel: 'Keine Verbindung', tekst: 'Der Ablaufplan braucht eine Verbindung, um anzuzeigen, wer gerade eingeteilt ist.', igjen: 'Erneut versuchen', varsel: 'Du hast eine neue Benachrichtigung.' },
    es: { tittel: 'Sin conexión', tekst: 'El plan de la reunión necesita conexión para mostrar quién está asignado ahora mismo.', igjen: 'Reintentar', varsel: 'Tienes una notificación nueva.' },
    pl: { tittel: 'Brak połączenia', tekst: 'Plan spotkania wymaga połączenia z internetem, aby pokazać, kto jest teraz przydzielony.', igjen: 'Spróbuj ponownie', varsel: 'Masz nowe powiadomienie.' },
    uk: { tittel: 'Немає зʼєднання', tekst: 'Плану зустрічі потрібне зʼєднання, щоб показати, хто призначений просто зараз.', igjen: 'Спробувати ще раз', varsel: 'У вас нове сповіщення.' },
};

function sprakKode() {
    const kode = String((self.navigator && self.navigator.language) || 'nb').slice(0, 2).toLowerCase();
    if (kode === 'no' || kode === 'nn') return 'nb';
    return TEKSTER[kode] ? kode : 'nb';
}

// Kun det som trengs for å vise offline-siden. Ingen HTML-sider.
function offlineHtml() {
    const kode = sprakKode();
    const t = TEKSTER[kode];
    return `<!doctype html><html lang="${kode}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t.tittel}</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fbf9f4;
       color:#24221d;font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;padding:2rem}
  .boks{max-width:22rem;text-align:center}
  h1{font-size:1.3rem;margin:0 0 .6rem}
  p{margin:0 0 1.2rem;color:#666054;line-height:1.5}
  button{background:#1f3a2e;color:#fff;border:0;border-radius:10px;
         padding:.8rem 1.4rem;font-size:1rem;font-weight:600;cursor:pointer}
</style></head><body><div class="boks">
  <h1>${t.tittel}</h1>
  <p>${t.tekst}</p>
  <button onclick="location.reload()">${t.igjen}</button>
</div></body></html>`;
}

self.addEventListener('install', (e) => {
    e.waitUntil(
        caches.open(SKALL)
            .then((c) => c.put('/offline', new Response(offlineHtml(), {
                headers: { 'Content-Type': 'text/html; charset=utf-8' },
            })))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys()
            .then((navn) => Promise.all(navn.filter((n) => n !== SKALL).map((n) => caches.delete(n))))
            .then(() => self.clients.claim())
    );
});

/**
 * Kun vanlige sidenavigasjoner fanges opp. API-kall, bilder og lydfiler går
 * rett til nettet og feiler som vanlig — det er riktig oppførsel for dem.
 */
self.addEventListener('fetch', (e) => {
    if (e.request.mode !== 'navigate') return;
    e.respondWith(
        fetch(e.request).catch(() => caches.match('/offline'))
    );
});

// ---------- Push ----------

self.addEventListener('push', (e) => {
    let data = {};
    try {
        data = e.data ? e.data.json() : {};
    } catch (feil) {
        // Kommer det et signal uten lesbar nyttelast, er «noe har skjedd»
        // fortsatt bedre enn ingenting.
        data = {};
    }
    const tittel = data.tittel || 'Showflow';
    const valg = {
        body: data.tekst || TEKSTER[sprakKode()].varsel,
        icon: '/ikon-192.png',
        badge: '/ikon-192.png',
        // Samler varsler om samme sak i én, i stedet for en stabel med tjue.
        tag: data.lenke || 'varsel',
        renotify: true,
        data: { lenke: data.lenke || '/' },
    };
    if (typeof data.merke === 'number' && 'setAppBadge' in self.navigator) {
        self.navigator.setAppBadge(data.merke).catch(() => {});
    }
    e.waitUntil(self.registration.showNotification(tittel, valg));
});

/**
 * Trykk på varselet skal lande der saken er — og gjenbruke en fane som
 * allerede står åpen, i stedet for å åpne en ny hver gang.
 */
self.addEventListener('notificationclick', (e) => {
    e.notification.close();
    const mal = (e.notification.data && e.notification.data.lenke) || '/';
    e.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((vinduer) => {
            for (const v of vinduer) {
                if ('focus' in v) {
                    if ('navigate' in v) v.navigate(mal).catch(() => {});
                    return v.focus();
                }
            }
            return self.clients.openWindow(mal);
        })
    );
});
