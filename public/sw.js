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
 *
 * Unntaket er kontrollrommet (v1.72), som skal virke uten nett: sidene hentes
 * fra nettet når det går, og fra lageret ellers, så appen kan åpnes uten nett.
 * Sidene er bare skall uten noe personlig i seg; møtet selv ligger i
 * localStorage (public/kontrollrom.js). Stilarket, skriptet og ikonene lagres
 * også, siden et skall uten dem ikke er til å bruke.
 *
 * Det samme gjelder notatene i kjøreplanen uten nett (v1.107): en side i en organisasjon som ikke kan hentes, blir
 * skallet `/uten-nett` (uten noe personlig i seg; public/uten-nett.js tegner møtet fra localStorage). Siden legger
 * skallet og filene i lageret selv, så service workeren lagrer ingen sider her.
 */

const VERSJON = 'v3';
const SKALL = 'skall-' + VERSJON;
// Uten versjon i navnet: en ny service worker skal ikke slette det kontrollrommet trenger uten nett.
const KONTROLLROM = 'kontrollrom-1';
// /t/<organisasjon>/kontrollrom…, eller /kontrollrom… på et egendomene.
const KONTROLLROM_SIDE = /^(\/t\/[^/]+)?\/kontrollrom(\/|$)/;
const KONTROLLROM_FILER = ['/style.css', '/kontrollrom.js', '/handlinger.js', '/favicon.svg', '/ikon.svg', '/ikon-192.png', '/ikon-512.png'];
const MAKS_SIDER = 60;
// Notater i kjøreplanen uten nett (v1.107, public/uten-nett.js): skallet og filene det bruker. Siden fyller lageret selv.
const UTEN_NETT = 'uten-nett-1';
const UTEN_NETT_FILER = ['/style.css', '/uten-nett.js', '/handlinger.js', '/favicon.svg', '/ikon.svg'];
// /t/<organisasjon>, eller ingenting på et egendomene.
const ORGANISASJON = /^(\/t\/[^/]+)(\/|$)/;

/**
 * Tekstene i offline-siden og i et varsel uten egen tekst. En service worker
 * har ikke sidens oversetter (t()), så de få ordene som trengs ligger her,
 * valgt etter nettleserens språk. Ukjent språk gir norsk — samme reserve som
 * resten av appen bruker.
 */
const TEKSTER = {
    nb: { tittel: 'Ingen forbindelse', tekst: 'Møteplanen krever nett for å vise hvem som står oppført akkurat nå.', igjen: 'Prøv igjen', varsel: 'Du har et nytt varsel.' },
    en: { tittel: 'No connection', tekst: 'The service plan needs a connection to show who is scheduled right now.', igjen: 'Try again', varsel: 'You have a new notification.' },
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
            .then((navn) => Promise.all(navn.filter((n) => n !== SKALL && n !== KONTROLLROM && n !== UTEN_NETT).map((n) => caches.delete(n))))
            .then(() => self.clients.claim())
    );
});

/** Kontrollrommets sider: fra nettet når det går, og da lagret. Bare ekte sider, ikke en omdirigering til innloggingen. */
async function kontrollromSide(foresporsel) {
    const lager = await caches.open(KONTROLLROM);
    try {
        const svar = await fetch(foresporsel);
        if (svar.ok && svar.type === 'basic') {
            await lager.put(foresporsel.url, svar.clone());
            const nokler = await lager.keys();
            const sider = nokler.filter((n) => KONTROLLROM_SIDE.test(new URL(n.url).pathname));
            for (const gammel of sider.slice(0, Math.max(0, sider.length - MAKS_SIDER))) await lager.delete(gammel);
        }
        return svar;
    } catch (feil) {
        return (await lager.match(foresporsel.url)) || (await caches.match('/offline')) || Response.error();
    }
}

/**
 * Filene kontrollrommet trenger. Med ?v= (avtrykket, se src/eiendeler.js) er innholdet alltid det samme, så de tas
 * fra lageret først. Uten nett holder en annen versjon av samme fil: en side fra lageret kan vise til en eldre.
 */
async function kontrollromFil(foresporsel) {
    const lager = await caches.open(KONTROLLROM);
    const url = new URL(foresporsel.url);
    if (url.searchParams.has('v')) {
        const treff = await lager.match(foresporsel);
        if (treff) return treff;
    }
    try {
        const svar = await fetch(foresporsel);
        if (svar.ok && svar.type === 'basic') {
            for (const gammel of await lager.keys()) {
                if (new URL(gammel.url).pathname === url.pathname) await lager.delete(gammel);
            }
            await lager.put(foresporsel, svar.clone());
        }
        return svar;
    } catch (feil) {
        return (await lager.match(foresporsel)) || (await lager.match(foresporsel, { ignoreSearch: true }))
            || (await reserve(foresporsel)) || Response.error();
    }
}

/** En fil fra et hvilket som helst av lagrene, helst nøyaktig samme versjon. */
async function reserve(foresporsel) {
    return (await caches.match(foresporsel)) || (await caches.match(foresporsel, { ignoreSearch: true }));
}

/**
 * En side uten nett (v1.107): i en organisasjon er det skallet for uten nett når enheten har det (det tegner møtet fra
 * lagringen i nettleseren), ellers «Ingen forbindelse».
 */
async function sideUtenNett(url) {
    const treff = url.pathname.match(ORGANISASJON);
    const base = treff ? treff[1] : '';
    return (await caches.match(base + '/uten-nett', { cacheName: UTEN_NETT })) || (await caches.match('/offline')) || Response.error();
}

/** Filene skallet bruker: fra nettet når det går, ellers fra lageret. */
async function utenNettFil(foresporsel) {
    try {
        return await fetch(foresporsel);
    } catch (feil) {
        return (await reserve(foresporsel)) || Response.error();
    }
}

/**
 * Ellers fanges bare vanlige sidenavigasjoner opp. API-kall, bilder og lydfiler går
 * rett til nettet og feiler som vanlig — det er riktig oppførsel for dem.
 */
self.addEventListener('fetch', (e) => {
    const url = new URL(e.request.url);
    if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
    if (e.request.mode === 'navigate') {
        if (KONTROLLROM_SIDE.test(url.pathname)) {
            e.respondWith(kontrollromSide(e.request));
            return;
        }
        e.respondWith(fetch(e.request).catch(() => sideUtenNett(url)));
        return;
    }
    if (KONTROLLROM_FILER.includes(url.pathname)) e.respondWith(kontrollromFil(e.request));
    else if (UTEN_NETT_FILER.includes(url.pathname)) e.respondWith(utenNettFil(e.request));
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
        // Samler varsler om samme sak i én, i stedet for en stabel med tjue. `sak` fra 1.96.1, der `lenke` er varselet
        // selv (/varsler/<id>, som merker det lest), og ville gitt hvert varsel sin egen tag.
        tag: data.sak || data.lenke || 'varsel',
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
