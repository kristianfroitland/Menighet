const express = require('express');
const cookieSession = require('cookie-session');
const compression = require('compression');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const { config, sjekkOppsett, oppstartsAdvarsler } = require('./src/config');
const { pool } = require('./src/db');

const feil = sjekkOppsett();
if (feil.length > 0) {
    console.error('\nShowflow kan ikke starte — sjekk .env:\n');
    feil.forEach((f) => console.error('  - ' + f));
    console.error('\nSe .env.example for veiledning.\n');
    process.exit(1);
}

const advarsler = oppstartsAdvarsler();
if (advarsler.length > 0) {
    console.warn('\nAdvarsel — appen kjører, men sjekk dette:\n');
    advarsler.forEach((a) => console.warn('  - ' + a));
    console.warn('');
}

// Feilloggen (src/feillogg.js): fra her av havner console.error også i
// master-panelet. Etter oppsettsjekken — uten gyldig .env finnes ingen database.
const feillogg = require('./src/feillogg');
feillogg.installer();

const masterAdminsRepo = require('./src/repos/masterAdmins');
const tenantsRepo = require('./src/repos/tenants');
const { resolveTenant, demoSperre, proveSperre, kreverModul } = require('./src/middleware/tenant');
const { lagOversetter, tilgjengeligeSprak } = require('./src/i18n');
const { visFeil } = require('./src/feilside');
const { lagHelsesjekk } = require('./src/helsesjekk');

const app = express();

// Først av alt: hver forespørsel husker seg selv, så en feil som logges hvor
// som helst under den vet hvilken organisasjon og side det gjaldt.
app.use(feillogg.mellomvare);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Brukes av varselbjella, som ligger i en partial inkludert fra hver eneste
// innloggede side — da er app.locals riktigere enn å sende den med fra 20 ruter.
app.locals.formaterVarselTid = require('./src/helpers').formaterVarselTid;
app.locals.rolleEtikett = require('./src/helpers').rolleEtikett;
app.locals.jsonForScript = require('./src/helpers').jsonForScript;
app.locals.appVersjon = require('./src/config').appVersjon;
// /style.css?v=<avtrykk> i malene, så filene kan ligge i nettleseren til de endres (src/eiendeler.js).
app.locals.eiendel = require('./src/eiendeler').eiendel;
// harModul(tenant, 'chat') i malene: om organisasjonen har modulen (v1.63, src/moduler.js).
app.locals.harModul = require('./src/moduler').harModul;
// Lenken til personvernerklæringen i bunnteksten (v1.90): null til dokumentet er publisert.
app.locals.jussLenke = require('./src/juss').lenke;
// Riktig protokoll, vert og klient-IP bak reverse proxyen — men bare fra proxyer vi
// faktisk står bak (TRUST_PROXY, standard loopback; se src/config.js).
app.set('trust proxy', require('./src/config').config.trustProxy);

// Sier «Express» til hele verden uten å gi noen noe igjen for det.
app.disable('x-powered-by');

// De gamle adressene (GAMLE_DOMENER) sendes til den nye (BASE_URL), unntatt
// kalenderfeeden — se src/flytting.js. Før alt annet, også de statiske filene.
app.use(require('./src/flytting').mellomvare);

/**
 * Sikkerhetshoder.
 *
 * Ingen av dem erstatter noe appen allerede gjør — de er et lag til, for det
 * tilfellet at noe annet svikter.
 *
 * `Referrer-Policy: same-origin` er den viktigste her: ICS-feeden har nøkkelen
 * sin i URL-en (`?nokkel=…`), og tenant-logoen kan peke til en ekstern
 * server. Uten dette ville nettleseren sendt hele adressen — nøkkelen inkludert
 * — i Referer-headeren til den eksterne verten.
 *
 * Skript (v1.72): bare filer fra appen selv, og innebygde `<script>` med sidens engangskode
 * (`nonce="<%= locals.nonce %>"`, ny for hver side). Et skript noen klarer å skrive inn på en
 * side (XSS), har ikke koden, og kjøres ikke — heller ikke onclick/onerror og lignende i
 * attributter, så malene bruker data-attributter som public/handlinger.js tar seg av.
 * **Et nytt innebygd skript må ha nonce-attributtet.** test-crawl sjekker hver side.
 * Stiler tillater fortsatt `unsafe-inline` (mange `style="…"`); de kan ikke kjøre kode.
 * Ellers: `default-src 'self'` stopper innlasting fra fremmede verter, `object-src
 * 'none'` stenger plugins, `base-uri 'self'` hindrer at en injisert <base>
 * omdirigerer alle relative URL-er, og `form-action 'self'` hindrer at et
 * skjema posteres til en angripers server.
 *
 * `img-src` slipper gjennom https: fordi en kunde kan legge inn sin egen logo
 * fra sin egen webserver (Innstillinger → Merkevare).
 */
const lagCsp = (nonce) => [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    // Skriftene ligger i public/fonter (v1.90). Før ble de hentet fra Google Fonts, og da
    // fikk Google IP-adressen til alle som åpnet en side. Ingen fremmede verter her.
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data: https:",
    "media-src 'self'",
    "connect-src 'self' ws: wss:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // 'self', ikke 'none': Notestativet viser PDF-noter i en <iframe> mot
    // appens EGEN vedleggsrute, og frame-ancestors gjelder det dokumentet som
    // blir rammet inn. Med 'none' ville nettleseren nektet å vise notene, og
    // musikeren satt igjen med tomme rammer. 'self' stopper fortsatt at en
    // fremmed side legger appen i en usynlig ramme.
    "frame-ancestors 'self'",
].join('; ');

app.use((req, res, next) => {
    res.locals.nonce = crypto.randomBytes(16).toString('base64');
    res.set('Content-Security-Policy', lagCsp(res.locals.nonce));
    // frame-ancestors dekker moderne nettlesere; X-Frame-Options er for de
    // eldre. Uten dette kunne appen legges i en usynlig ramme og en admin
    // lures til å trykke «Slett valgte» uten å se hva de traff.
    // SAMEORIGIN av samme grunn som frame-ancestors 'self' over.
    res.set('X-Frame-Options', 'SAMEORIGIN');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    // Ingenting i appen bruker kamera, mikrofon eller posisjon, unntatt sceneklokka (v1.78), som åpner for kamera selv
    // (`helpers.KAMERA_TILLATT`) så et capture card kan vises der, og intercomen (v1.81, `MIKROFON_TILLATT`).
    res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()');
    // Kun over ekte HTTPS. Sendes den over http, ignorerer nettleseren den
    // uansett — men da er den også bare støy i loggen. Bevisst UTEN preload:
    // det er en enveisdør som er vanskelig å komme ut av igjen.
    if (req.secure) {
        res.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    }
    next();
});

// Skrive-API-et (v1.98): sangtekster i bulk trenger mer enn 64 kB, og en feil i JSON-en skal svare med JSON. Bare
// skriveadressene (/api/v1/moter og /api/v1/sanger); kroppen er lest når parserne under kommer dit.
app.use(require('./src/routes/apiSkriv').lesJson);
app.use(express.urlencoded({ extended: false }));
// Chatten sender meldinger, reaksjoner og lesekvitteringer som JSON via fetch.
// Grensen er satt bevisst: den største lovlige kroppen her er én chatmelding
// på 4000 tegn, ikke en filopplasting (de går gjennom multer).
app.use(express.json({ limit: '64kb' }));
// Express 5 lar req.body være undefined når ingen av parserne over tok imot forespørselen (en GET, eller en
// POST med en annen type). Express 4 ga et tomt objekt, og rutene leser req.body.x uten å sjekke (v1.73).
app.use((req, res, next) => {
    if (req.body === undefined) req.body = {};
    next();
});
// Komprimering (v1.61): nginx i Nodedash komprimerer bare HTML, så style.css (112 kB) og
// skriptene gikk ukomprimert. compression tar bare typer som lønner seg (tekst, JSON,
// SVG …) — ikke bilder, lyd, PDF eller zip — og rører ikke WebSocket-oppgraderingene.
app.use(compression());
app.use(express.static(path.join(__dirname, 'public'), { setHeaders: require('./src/eiendeler').settHurtigbuffer }));

// Alt som ikke er en offentlig fil, er privat (v1.64.5). En mellomlagring foran appen (Cloudflare) tar vare på
// svar etter ENDELSEN i adressen (.pdf, .csv, .zip) når svaret ikke sier noe annet, uansett om det krevde
// innlogging: uten denne kunne neste besøkende fått dataeksporten eller programmet fra Cloudflare.
// Under static, så offentlige filer beholder sitt. Ruter som setter noe eget, overstyrer.
app.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-cache');
    next();
});

app.use(
    cookieSession({
        name: 'tk_sesjon',
        secret: config.sessionSecret,
        // 30 dager. Dette er en app frivillige åpner én gang i uka for å se
        // om de står oppført på søndag — 24 timer betydde i praksis at man
        // logget inn på nytt HVER gang. Cookien er httpOnly og sameSite=lax,
        // og «Logg ut» sletter den umiddelbart.
        maxAge: 30 * 24 * 60 * 60 * 1000,
        httpOnly: true,
        sameSite: 'lax',
        // secure er bevisst IKKE satt her (ikke 'auto' — det er ikke en reell
        // verdi i 'cookies'-biblioteket og blir tolket som alltid true). Når
        // secure er udefinert autodetekterer biblioteket selv fra
        // req.protocol, som med "trust proxy" på respekterer
        // X-Forwarded-Proto fra reverse proxyen.
    })
);

app.use(require('./src/oktSikkerhet').kontroller);

/**
 * Forlenger økta ved bruk.
 *
 * cookie-session 2.x skriver bare cookien på nytt når selve økta ENDRES, og
 * har ingen «rolling»-innstilling. Uten dette hadde utløpet vært regnet fra
 * INNLOGGING, ikke fra siste bruk: en som brukte appen daglig ble likevel
 * kastet ut på dagen 30 — midt i noe.
 *
 * Vi stempler økta på nytt maks én gang i døgnet. Det er nok til å skyve
 * utløpet framover, og slipper en Set-Cookie på hver eneste respons.
 */
const FORNY_ETTER_MS = 24 * 60 * 60 * 1000;
app.use((req, res, next) => {
    const okt = req.session;
    if (okt && (okt.user || okt.masterAdmin)) {
        const naa = Date.now();
        if (!okt.fornyet || naa - okt.fornyet > FORNY_ETTER_MS) okt.fornyet = naa;
    }
    next();
});

/**
 * Oppdager en reverse proxy som ikke videresender X-Forwarded-Proto.
 *
 * Da tror appen at alt kommer over http, og sesjonscookien blir ALDRI merket
 * Secure — den sendes i klartekst hvis noen når appen over http. Feilen er
 * usynlig i drift: alt fungerer, cookien mangler bare beskyttelsen sin.
 *
 * X-Forwarded-For uten X-Forwarded-Proto er den tydelige signaturen: noe står
 * foran oss og videresender, men har glemt protokollen. Vi advarer ÉN gang,
 * ikke per forespørsel — en logg full av samme linje blir bare støy.
 */
let harAdvartOmProto = false;
app.use((req, res, next) => {
    if (!harAdvartOmProto && req.headers['x-forwarded-for'] && !req.headers['x-forwarded-proto']) {
        harAdvartOmProto = true;
        console.warn(
            '\nAdvarsel: forespørsler kommer gjennom en proxy, men uten X-Forwarded-Proto.\n' +
                '  Da kan ikke appen se at trafikken er HTTPS, og sesjonscookien blir aldri merket Secure.\n' +
                '  Legg dette i nginx-konfigurasjonen for domenet, i location-blokken som proxyer til appen:\n' +
                '      proxy_set_header X-Forwarded-Proto $scheme;\n'
        );
    }
    next();
});

// Gjør sesjonen tilgjengelig i alle EJS-views uten å måtte sende den hver gang
app.use((req, res, next) => {
    res.locals.session = req.session;
    // Standard oversetter for ALLE sider, også de som rendres før en bruker er
    // kjent (innlogging, «velg organisasjon»). Tenant-middlewaren bytter den
    // ut med brukerens eget språk så snart vi vet hvem som er innlogget.
    // Super-admin har ingen `session.user` — bare `session.masterAdmin`. Uten
    // det andre leddet her sto /master-området alltid på norsk uansett hva
    // som lå lagret, og master_admins.sprak var en kolonne ingen leste.
    const okt = req.session || {};
    res.locals.t = lagOversetter(
        (okt.user && okt.user.sprak) || (okt.masterAdmin && okt.masterAdmin.sprak)
    );
    res.locals.innstillingssider = require('./src/innstillinger').innstillingssider;
    res.locals.sprakValg = tilgjengeligeSprak();
    res.locals.valgtSprak = res.locals.t.sprak;
    // Utseende (v1.55): 'lys'/'mork' når personen har valgt selv, ellers null — da
    // følger siden telefonens eller maskinens innstilling (prefers-color-scheme).
    res.locals.tema = (okt.user && okt.user.tema) || null;
    next();
});

// Helsesjekken for vaktbikkja — uten innlogging, og 503 når databasen ikke svarer
// (src/helsesjekk.js).
app.get('/healthz', lagHelsesjekk({ sporring: () => pool.query('SELECT 1') }));

const tenantRouter = express.Router({ mergeParams: true });
tenantRouter.use(resolveTenant);
tenantRouter.use(demoSperre);
tenantRouter.use(proveSperre);
tenantRouter.use('/', require('./src/routes/tenantAuth'));
tenantRouter.use('/demo', require('./src/routes/demoRolle'));
tenantRouter.use('/', require('./src/routes/index'));
// Oversikten (v1.110): det som venter, for admin, ansatt og møteleder. Ikke bak en modul; kortene følger modulene selv.
tenantRouter.use('/oversikt', require('./src/routes/oversikt'));
// Moduler (v1.63): en del organisasjonen ikke har, gir 404 (kreverModul). «moter» er på når
// minst én møtemodul er det; delene inni de felles møterutene stenges i rutene selv.
// `/admin` er dit en admin sendes etter innlogging, fra valget av organisasjon og fra «Gå til admin» i /master.
// Uten møtemoduler finnes ingen møteliste, og da er forsiden hjemmet — en feilside her stengte admin ute fra hele
// organisasjonen (1.63–1.65.0). Alt UNDER /admin er fortsatt 404.
tenantRouter.get('/admin', (req, res, next) => (app.locals.harModul(req.tenant, 'moter') ? next() : res.redirect(`${req.tenant.basePath}/`)));
tenantRouter.use('/admin', kreverModul('moter'), require('./src/routes/admin'));
tenantRouter.use('/admin-roller', kreverModul('bemanning', 'sondagsskole', 'mat'), require('./src/routes/adminStaffingRoles'));
tenantRouter.use('/admin-personer', require('./src/routes/adminUsers'));
tenantRouter.use('/admin-sso', require('./src/routes/adminSso'));
tenantRouter.use('/admin-merkevare', require('./src/routes/adminMerkevare'));
tenantRouter.use('/admin-url', require('./src/routes/adminUrl'));
tenantRouter.use('/admin-kalender', kreverModul('moter'), require('./src/routes/adminKalender'));
tenantRouter.use('/admin-maler', kreverModul('kjoreplan'), require('./src/routes/adminMaler'));
// Før /admin-sanger (v1.105): «Hent sanger fra sangbibliotek», se src/sangkilder/.
tenantRouter.use('/admin-sanger/hent', kreverModul('sanger'), require('./src/routes/adminSangkilder'));
tenantRouter.use('/admin-sanger', kreverModul('sanger'), require('./src/routes/adminSanger'));
tenantRouter.use('/notestativ', kreverModul('sanger'), require('./src/routes/notestativ'));
tenantRouter.use('/design', kreverModul('design'), require('./src/routes/design'));
tenantRouter.use('/admin-besok', kreverModul('besok'), require('./src/routes/adminBesok'));
tenantRouter.use('/admin-oppsett', require('./src/routes/adminOppsett'));
tenantRouter.use('/innstillinger', require('./src/routes/innstillinger'));
// Innstillingene lå tidligere på /admin-visning. Bokmerker og lenker
// i gamle e-poster skal fortsatt lande riktig sted.
tenantRouter.get('/admin-visning', (req, res) => res.redirect(`${req.tenant.basePath}/admin-oppsett`));
tenantRouter.use('/admin-eksport', require('./src/routes/adminEksport'));
tenantRouter.use('/admin-aktivitet', require('./src/routes/adminAktivitet'));
// API-nøkler og webhooks (v1.91): bare admin, se src/routes/adminIntegrasjoner.js.
tenantRouter.use('/admin-integrasjoner', kreverModul('integrasjoner'), require('./src/routes/adminIntegrasjoner'));
tenantRouter.use('/chat', kreverModul('chat'), require('./src/routes/chat'));
tenantRouter.use('/push', require('./src/routes/push'));
tenantRouter.use('/sondagsskole', kreverModul('sondagsskole'), require('./src/routes/sondagsskole'));
// Gjester (v1.109): «Legg til som gjest» fra bemanningsvelgerne (møtet, matrisen, søndagsskolen).
tenantRouter.use('/gjester', kreverModul('bemanning', 'sondagsskole'), require('./src/routes/gjester'));
tenantRouter.use('/mote/:moteId/chat', kreverModul('chat'), require('./src/routes/moteChat'));
tenantRouter.use('/mote', kreverModul('moter'), require('./src/routes/moteVisning'));
// Siden for en bolk (v1.106): før mote.js, som slipper inn bare møteredigerere. Lovsang fyller lovsangsbolkene her.
tenantRouter.use('/mote', kreverModul('moter'), require('./src/routes/bolk'));
tenantRouter.use('/mote', kreverModul('moter'), require('./src/routes/mote'));
tenantRouter.use('/feed.ics', kreverModul('bemanning'), require('./src/routes/feed'));
tenantRouter.use('/live', kreverModul('kjoreplan'), require('./src/routes/moteLive'));
// Gjestesiden (v1.109): uten innlogging, med møtets hemmelige lenke. Stengt i demoene (DEMO_SPERRET).
tenantRouter.use('/gjest', kreverModul('kjoreplan'), require('./src/routes/gjest'));
tenantRouter.use('/kontrollrom', kreverModul('kjoreplan'), require('./src/routes/kontrollrom'));
// Notater i kjøreplanen uten nett (v1.107): møtene til enheten og skallet service workeren tar vare på.
tenantRouter.use('/uten-nett', kreverModul('kjoreplan'), require('./src/routes/utenNett'));
// Lese-API-et med organisasjonens nøkler (v1.91, src/routes/apiData.js). Først: det svarer bare på sine egne adresser,
// og resten går videre til Stream Deck-API-et under. Modulen sjekkes i ruten, så den kan svare med JSON.
tenantRouter.use('/api/v1', require('./src/routes/apiData'));
// Skrive-API-et (v1.98, src/routes/apiSkriv.js): samme nøkler, egne omfang. Heller ikke det har en «alt annet».
tenantRouter.use('/api/v1', require('./src/routes/apiSkriv'));
// App-API-et for Lys (v1.99, src/routes/apiApp.js): personens nøkkel fra «Logg inn med Showflow», og så de samme lese- og
// skriverutene og live-adressene (Stream Deck-API-et, som også gir JSON for en adresse som ikke finnes) med personens tilgang.
{
    const apiApp = require('./src/routes/apiApp');
    tenantRouter.use('/api/app/v1', apiApp.autentiser, apiApp, require('./src/routes/apiData'), require('./src/routes/apiSkriv'), require('./src/routes/api'));
}
// Stream Deck / Companion (v1.77): bare med personens nøkkel, aldri økten. Se src/routes/api.js. Modulen Kjøreplan sjekkes
// i ruten fra 1.96, så den kan svare med JSON som lese-API-et.
tenantRouter.use('/api/v1', require('./src/routes/api'));
// Intercom (v1.81): sidene og kanalene. Lyden går over /ws/intercom (src/intercom.js).
tenantRouter.use('/intercom', kreverModul('intercom'), require('./src/routes/intercom'));
tenantRouter.use('/oauth', require('./src/routes/oauthCallback'));
tenantRouter.use('/invite', require('./src/routes/invite'));
tenantRouter.use('/mine-datoer', kreverModul('bemanning'), require('./src/routes/mineDatoer'));
tenantRouter.use('/sok', require('./src/routes/sok'));
tenantRouter.use('/min-konto', require('./src/routes/minKonto'));
tenantRouter.use('/feilmelding', require('./src/routes/feilmelding'));
tenantRouter.use('/nettleserfeil', require('./src/routes/nettleserfeil'));
tenantRouter.use('/varsler', require('./src/routes/varsler'));
tenantRouter.use('/endringslogg', require('./src/routes/endringslogg'));

// Egendomene (f.eks. betesda-eiken.no): hvis Host-headeren matcher en
// registrert tenant, kjøres HELE tenant-ruteren direkte på roten av det
// domenet — ingen /t/<slug>/-prefiks. MÅ stå FØR de generelle '/'-rutene
// under, ellers fanger de opp roten på ALLE domener (inkludert
// egendomener) siden Express matcher etter registreringsrekkefølge, ikke
// Host-header — funnet ved faktisk testing: et egendomenes rot viste
// "skriv inn e-posten din" i stedet for kundens egen innlogging/merkevare.
app.use(async (req, res, next) => {
    const vertsnavn = (req.hostname || '').toLowerCase();
    if (!vertsnavn) return next();
    let tenant;
    try {
        tenant = await tenantsRepo.hentTenantVedCustomDomain(vertsnavn);
    } catch (feil) {
        return next(feil);
    }
    if (!tenant || tenant.status !== 'active') return next();

    // MSP-panelet hører KUN hjemme på hovedinstallasjonens domene. Uten denne
    // sperren faller /master videre til master-ruteren under og svarer med
    // super-admin-innloggingen på hvert eneste kundedomene — unødvendig
    // angrepsflate, og forvirrende for kunden som ser vårt panel på sitt navn.
    if (req.path === '/master' || req.path.startsWith('/master/')) {
        return visFeil(res, 404);
    }

    req.tenant = tenant;
    res.locals.tenant = tenant;
    tenantRouter.handle(req, res, next);
});

// Innloggingen med kontoen på /logg-inn (v1.64), salgssiden (`/`, `/no`), robots.txt, sitemap.xml og
// demoskjemaet (v1.57). Etter egendomene-mellomvaren over: på en menighets eget domene skal ingen av
// disse vises.
app.use(require('./src/routes/konto'));
// «Logg inn med Showflow» for Lys (v1.99): det Lys kaller, og godkjenningen i nettleseren.
app.use(require('./src/routes/appInnlogging'));
app.use('/henvendelse', require('./src/routes/henvendelse'));
app.use('/prov', require('./src/routes/prov'));
app.use(require('./src/routes/juss'));
app.use(require('./src/routes/salg'));

app.use('/master', require('./src/routes/masterAdmin'));

app.use('/t/:tenantSlug', tenantRouter);

app.use((req, res) => {
    visFeil(res, 404);
});

/**
 * Siste skanse for feil fra rutene. Alle rutere er bygget med lagRouter()
 * (se src/ruter.js), som sender både synkrone og async-feil hit i stedet for
 * å la forespørselen henge uten svar. Se feilbehandler() i src/feillogg.js.
 */
app.use(feillogg.feilbehandler);

// Dette er en delt installasjon for flere tenants — en uventet feil i én
// forespørsel (f.eks. en Puppeteer-krasj) skal aldri ta ned serveren for
// ALLE tenants. Fanger opp det som måtte glippe gjennom try/catch i rutene.
process.on('unhandledRejection', (feil) => {
    feillogg.registrer({ kilde: 'prosess', feil });
    feillogg.utenOpptak(() => console.error('Ufanget feil i en forespørsel (prosessen fortsetter):', feil));
});

const server = http.createServer(app);
require('./src/ws').settOpp(server);

masterAdminsRepo
    .sikreBootstrap(config.masterAdmin)
    .catch((feil) => console.error('Klarte ikke bootstrappe master-admin:', feil.message));

// Tidsjobbene (v1.95, src/leder.js): med flere prosesser kjører bare én av dem jobbene. Med én prosess er den alltid lederen.
const leder = require('./src/leder');
const somLeder = (jobb) => () => { if (leder.erLeder()) jobb(); };

// Én oppsummering om gangen, med antall per feil fra feilloggen.
const feilvarsler = require('./src/feilvarsler');
setInterval(() => {
    if (!leder.erLeder()) return;
    feilvarsler.kjor().catch((feil) => {
        feillogg.utenOpptak(() => console.error('Feilvarseljobben feilet:', feil.message));
    });
}, 5 * 60 * 1000).unref();

/**
 * Henter inn møter fra kundenes eksterne kalendere (se src/kalenderimport.js).
 * Kjøres én gang kort tid etter oppstart, deretter hver time. Feil for én
 * kunde stoppes inne i synkroniseringen og lagres på kundens egen feed-rad,
 * slik at én ødelagt kalenderlenke aldri stopper importen for de andre.
 *
 * Med flere prosesser (v1.95) kjører bare lederen den (src/leder.js), og hver
 * organisasjon har en delt lås, så «Synkroniser nå» ikke kolliderer med den.
 */
const SYNK_INTERVALL_MS = 60 * 60 * 1000;
const { synkroniserAlle } = require('./src/kalenderimport');

function kjorPaaminnelser() {
    require('./src/paaminnelser')
        .kjorAlle()
        .then((n) => {
            if (n > 0) console.log(`Sendte ${n} påminnelse(r) om kommende møter.`);
        })
        .catch((feil) => console.error('Påminnelsesjobben feilet:', feil.message));
}

function kjorKalendersynk() {
    synkroniserAlle()
        .then((antall) => {
            if (antall > 0) console.log(`Kalendersynk kjørt for ${antall} organisasjon(er).`);
        })
        .catch((feil) => console.error('Kalendersynk feilet:', feil.message));
}
setTimeout(somLeder(kjorKalendersynk), 30 * 1000).unref();
setInterval(somLeder(kjorKalendersynk), SYNK_INTERVALL_MS).unref();

// Påminnelser rir på samme time-rytme som kalendersynken. Forskjøvet et par
// minutter, slik at de to jobbene ikke banker på databasen samtidig.
setTimeout(somLeder(kjorPaaminnelser), 2 * 60 * 1000).unref();
setInterval(somLeder(kjorPaaminnelser), SYNK_INTERVALL_MS).unref();

// Faste møter: holder et halvår med møter lagt inn framover (se
// src/repos/moteserier.js). Stort sett ingenting å gjøre — det skjer noe én
// gang i døgnet per serie, når horisonten flytter seg en dag.
function kjorSerier() {
    require('./src/repos/moteserier')
        .fyllFramAlle()
        .then((n) => {
            if (n > 0) console.log(`La inn ${n} møte(r) fra faste serier.`);
        })
        .catch((feil) => console.error('Serie-jobben feilet:', feil.message));
}
setTimeout(somLeder(kjorSerier), 60 * 1000).unref();
setInterval(somLeder(kjorSerier), SYNK_INTERVALL_MS).unref();

// Aktivitetsloggen har navn i seg og skal ikke vokse for alltid: rader eldre
// enn ett år slettes (se src/repos/aktivitet.js).
function kjorAktivitetsrydding() {
    require('./src/repos/aktivitet')
        .rydd()
        .then((n) => {
            if (n > 0) console.log(`Ryddet ${n} rad(er) eldre enn ett år fra aktivitetsloggen.`);
        })
        .catch((feil) => console.error('Rydding av aktivitetsloggen feilet:', feil.message));
}
setTimeout(somLeder(kjorAktivitetsrydding), 3 * 60 * 1000).unref();
setInterval(somLeder(kjorAktivitetsrydding), SYNK_INTERVALL_MS).unref();

// Demoene fra /demo (v1.58) slettes når tiden er ute, med filene sine. Hvert kvarter:
// en utløpt demo er allerede stengt (resolveTenant sender til /demo), dette rydder
// bare databasen.
function kjorDemorydding() {
    require('./src/demo')
        .ryddUtlopte()
        .then((n) => {
            if (n > 0) console.log(`Slettet ${n} utløpt(e) demo(er).`);
        })
        .catch((feil) => console.error('Rydding av demoer feilet:', feil.message));
}
setTimeout(somLeder(kjorDemorydding), 90 * 1000).unref();
setInterval(somLeder(kjorDemorydding), 15 * 60 * 1000).unref();

// Prøveperiodene fra salgssiden (v1.73, src/proveperiode.js): påminnelser 7 dager og 1 dag før, og sletting 60 dager
// etter at de gikk ut. Stengingen selv skjer i proveSperre, i det øyeblikket tiden er ute.
function kjorProveperioder() {
    require('./src/proveperiode')
        .kjor()
        .then(({ sendt, slettet }) => {
            if (sendt || slettet) console.log(`Prøveperioder: ${sendt} påminnelse(r) sendt, ${slettet} slettet.`);
        })
        .catch((feil) => console.error('Prøveperiodene feilet:', feil.message));
}
setTimeout(somLeder(kjorProveperioder), 4 * 60 * 1000).unref();
setInterval(somLeder(kjorProveperioder), SYNK_INTERVALL_MS).unref();

// Ressursbruk (v1.60, /master/ressursbruk): dagens høyeste samtidige bruk skrives hvert
// minutt (src/samtidig.js), lagringen måles hver sjette time (src/lagring.js — bare
// lesing), og dagstopper eldre enn to år ryddes med timesjobbene.
function skrivSamtidig() {
    const ressursRepo = require('./src/repos/ressursbruk');
    require('./src/samtidig')
        .skrivTopper(ressursRepo.registrerTopp)
        .catch((feil) => console.error('Samtidig bruk ble ikke lagret:', feil.message));
}
setInterval(skrivSamtidig, Number(process.env.SAMTIDIG_SKRIV_MS) || 60 * 1000).unref();

function malLagring() {
    require('./src/lagring')
        .malAlle()
        .catch((feil) => console.error('Måling av lagring feilet:', feil.message));
}
setTimeout(somLeder(malLagring), 4 * 60 * 1000).unref();
setInterval(somLeder(malLagring), 6 * 60 * 60 * 1000).unref();

function ryddRessursbruk() {
    require('./src/repos/ressursbruk')
        .rydd()
        .catch((feil) => console.error('Rydding av ressursbruk feilet:', feil.message));
}
setInterval(somLeder(ryddRessursbruk), SYNK_INTERVALL_MS).unref();

// Henvendelser fra kontaktskjemaet (v1.90): slettes to år etter siste melding, som personvernerklæringen sier.
function ryddHenvendelser() {
    require('./src/repos/henvendelser')
        .ryddGamle()
        .then((antall) => {
            if (antall) console.log(`Henvendelser: ${antall} eldre enn to år slettet.`);
        })
        .catch((feil) => console.error('Rydding av henvendelser feilet:', feil.message));
}
setTimeout(somLeder(ryddHenvendelser), 5 * 60 * 1000).unref();
setInterval(somLeder(ryddHenvendelser), SYNK_INTERVALL_MS).unref();

// Webhooks (v1.91, src/webhooks.js): køen sendes hvert 15. sekund og med én gang etter en hendelse, og leveringer
// eldre enn 30 dager ryddes hver time.
require('./src/webhooks').startTimere();

// Kontoer uten noen rad igjen (v1.64): personen er slettet i alle organisasjonene sine.
function ryddKontoer() {
    require('./src/repos/users')
        .ryddKontoer()
        .catch((feil) => console.error('Rydding av kontoer feilet:', feil.message));
}
setInterval(somLeder(ryddKontoer), SYNK_INTERVALL_MS).unref();

// Innlogginger fra Lys som gikk ut for over et døgn siden (v1.99, src/repos/appEnheter.js).
function ryddAppInnlogginger() {
    require('./src/repos/appEnheter')
        .ryddUtlopte()
        .catch((feil) => console.error('Rydding av innlogginger fra Lys feilet:', feil.message));
}
setInterval(somLeder(ryddAppInnlogginger), SYNK_INTERVALL_MS).unref();

// Besøksstatistikken (v1.102, src/besok.js): kodene og nøklene fra i går og før, og rader eldre enn to år.
function ryddBesok() {
    require('./src/repos/besok')
        .rydd(require('./src/helpers').iDag())
        .catch((feil) => console.error('Rydding av besøksstatistikken feilet:', feil.message));
}
setTimeout(somLeder(ryddBesok), 6 * 60 * 1000).unref();
setInterval(somLeder(ryddBesok), SYNK_INTERVALL_MS).unref();

// Sangkatalogen (v1.105, src/sangkilder/katalog.js): henter sangbibliotek som lovsang.no rolig, én gang for alle
// organisasjonene. Sjekkes hver time, men gjør noe bare når kilden ikke er sjekket de siste 20 timene.
// SANGKATALOG_HENTING=av (testene, scripts/testhjelp.js) slår av hentingen; SANGKILDER_AV skjuler også kilden.
function kjorSangkatalog() {
    if (process.env.SANGKATALOG_HENTING === 'av') return;
    require('./src/sangkilder/katalog')
        .oppdaterAlle()
        .then((runder) => {
            for (const r of runder) {
                console.log(`Sangkatalogen ${r.kilde}: ${r.hentet} hentet, ${r.feil} feilet, ${r.borte} borte${r.stoppet ? ` (stoppet: ${r.stoppet})` : ''}.`);
            }
        })
        .catch((feil) => console.error('Sangkatalogen feilet:', feil.message));
}
setTimeout(somLeder(kjorSangkatalog), 7 * 60 * 1000).unref();
setInterval(somLeder(kjorSangkatalog), SYNK_INTERVALL_MS).unref();

/**
 * Sier fra hvis skjemaet ikke er oppdatert.
 *
 * Uten dette starter appen som normalt, og så feiler den ENE siden som bruker
 * den nye tabellen med «Det oppsto en uventet feil» — uten noe hint om at
 * årsaken er en glemt `npm run migrate`. Det har skjedd i praksis, og kostet
 * en unødvendig feilsøkingsrunde.
 *
 * Bare en advarsel, ikke en stopp: en app som nekter å starte fordi noe er
 * uanvendt ville vært verre enn en som kjører med en tydelig beskjed i loggen.
 */
async function sjekkMigreringer() {
    const fs = require('fs');
    try {
        const filer = fs.readdirSync(path.join(__dirname, 'migrations'))
            .filter((f) => f.endsWith('.sql'));
        const [rader] = await pool.query('SELECT filename FROM _migrations');
        const anvendte = new Set(rader.map((r) => r.filename));
        const mangler = filer.filter((f) => !anvendte.has(f));
        if (mangler.length > 0) {
            console.warn(
                `\nADVARSEL: ${mangler.length} migrering(er) er IKKE kjørt:\n` +
                mangler.map((f) => '  - ' + f).join('\n') +
                '\n\nSider som bruker de nye tabellene vil feile med «Det oppsto en\n' +
                'uventet feil» til du kjører:  npm run migrate\n'
            );
        }
    } catch (feil) {
        // _migrations finnes ikke ennå (helt ny installasjon), eller databasen
        // er ikke nåbar. Begge deler sier andre sjekker allerede fra om.
        if (feil.code !== 'ER_NO_SUCH_TABLE') {
            console.error('Klarte ikke sjekke migreringsstatus:', feil.message);
        }
    }
}

// Flere prosesser (v1.95): Redis (src/delt.js), hvem som kjører tidsjobbene (src/leder.js) og intercomens kilder, før vi
// tar imot noe. Uten REDIS_URL gjør de ingenting, og appen er én prosess som før.
(async () => {
    const delt = require('./src/delt');
    await delt.start();
    await leder.start();
    if (delt.erDelt()) await require('./src/intercom').startDelt();
    else delt.naarTilkoblet(() => require('./src/intercom').startDelt());
    // Ved en ny versjon (PM2 sender SIGINT): tilkoblingene lukkes med 1012 og kobler til igjen i en annen prosess, og
    // låsen for tidsjobbene slippes, før feilloggen tømmes og prosessen avslutter.
    feillogg.vedAvslutning(async () => {
        server.close();
        require('./src/ws').avslutt();
        await leder.stopp();
        await delt.stopp();
    });
    server.listen(config.port, () => {
        console.log(`Showflow kjører på http://localhost:${config.port}${delt.erDelt() ? ` (prosess ${delt.PROSESS}, delt med Redis)` : ''}`);
        sjekkMigreringer();
    });
})();
