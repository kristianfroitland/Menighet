const { config } = require('./config');
const bolker = require('./bolker');

const DAGER = ['søndag', 'mandag', 'tirsdag', 'onsdag', 'torsdag', 'fredag', 'lørdag'];
const MAANEDER = ['', 'januar', 'februar', 'mars', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'desember'];

/** Formaterer en dato (YYYY-MM-DD) pent på norsk, f.eks. "søndag 16. august 2026". */
/**
 * «søndag 23. august 2026». Tar imot oversetteren (res.locals.t) og bruker
 * nettleserens egen datoformatering for andre språk enn norsk — engelsk
 * skriver «Sunday 23 August 2026», ikke den norske formen med punktum.
 * Uten `t` brukes norsk, som før: funksjonen kalles også fra PDF, ICS og
 * e-post, der det ikke finnes noen innlogget bruker å hente språk fra.
 */
/**
 * Stor forbokstav på FØRSTE tegn, resten urørt.
 *
 * Dette lå tidligere som `text-transform: capitalize` i CSS, men den regelen
 * traff hvert ord — «tirsdag 25. august» ble «Tirsdag 25. August», som er feil
 * på norsk, svensk, dansk, polsk, spansk og ukrainsk. Verre: de samme
 * CSS-klassene brukes også på rollenavn, personnavn og kjøreplanpunkter, så
 * tekst brukeren selv hadde skrevet ble skrevet om på skjermen. Her treffer
 * det bare datoen, og bare den første bokstaven.
 */
function medStorForbokstav(tekst) {
    return tekst ? tekst.charAt(0).toUpperCase() + tekst.slice(1) : tekst;
}

function formaterDato(dato, t) {
    const [aar, maaned, dag] = dato.split('-').map(Number);
    const d = new Date(aar, maaned - 1, dag);
    if (typeof t === 'function' && t.sprak && t.sprak !== 'nb') {
        return medStorForbokstav(d.toLocaleDateString(t.sprak === 'en' ? 'en-GB' : t.sprak, {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
            year: 'numeric',
        }));
    }
    return medStorForbokstav(`${DAGER[d.getDay()]} ${d.getDate()}. ${MAANEDER[d.getMonth() + 1]} ${d.getFullYear()}`);
}

const KJOREPLAN_TYPE_NAVN = {
    sang: 'Sang',
    tale: 'Tale',
    bonn: 'Bønn',
    nadverd: 'Nattverd',
    pause: 'Pause',
    annonsering: 'Annonsering',
    annet: 'Annet',
};

/**
 * Navnet på en kjøreplan-type. Tar imot oversetteren (res.locals.t) slik at
 * «Sang»/«Song» følger brukerens språk. Uten den brukes standardspråket —
 * funksjonen kalles også fra PDF- og ICS-genereringen, som ikke har en
 * innlogget bruker å hente språk fra.
 */
function kjoreplanTypeNavn(type, t) {
    const nokkel = 'type.' + (type || 'annet');
    if (typeof t === 'function') return t(nokkel);
    const i18n = require('./i18n');
    return i18n.oversett(i18n.STANDARD, nokkel);
}

/**
 * Finner nettadressen til DENNE forespørselen — kan være det delte
 * hoveddomenet ELLER et av tenant-enes egendomener, så host-informasjon
 * fra selve forespørselen må alltid vinne når den finnes. BASE_URL brukes
 * KUN som siste utvei hvis host-headeren av en eller annen grunn mangler
 * helt (skjer i praksis ikke for ekte HTTP-forespørsler). Var tidligere
 * omvendt (BASE_URL vant alltid) — det var riktig i enkelt-kunde-versjonen
 * med kun ÉTT domene, men i multi-tenant med egendomener ga det feil
 * adresse (alltid hoveddomenet) for enhver forespørsel på en kundes eget
 * domene — bl.a. feil vert i den personlige abonnements-lenken på
 * forsiden. Funnet ved faktisk feilsøking av en "usikker tilkobling"-
 * advarsel i Kalender-appen som viste seg å skyldes feil domene i lenken,
 * ikke webcal-skjemaet.
 */
function grunnUrlFraForesporsel(req) {
    // Står det flere proxyer foran (f.eks. Cloudflare + nginx), kan headerne
    // være kommaseparerte lister («https, http»). Den første er klientens.
    const forste = (verdi) => String(verdi || '').split(',')[0].trim();
    const oppgitt = forste(req.headers['x-forwarded-proto']);
    const host = forste(req.headers['x-forwarded-host']) || req.get('host');
    // Sier ikke proxyen hvilken protokoll klienten brukte, men adressen er et
    // ekte domene uten portnummer, står vi bak nginx med https. Det er akkurat
    // tilfellet med egendomenene aaPanel lager: de setter Host, men ikke
    // X-Forwarded-Proto — og invitasjoner, passordlenker og SSO fikk http://
    // (SSO feilet med «redirect_uri mismatch»). Står det uttrykkelig http,
    // respekteres det; localhost og vert:port (direkte mot Node) er som før.
    // En gammel adresse appen har flyttet fra (v1.59): lenker vi lager — også de
    // inni kalenderfeeden, som fortsatt svarer der — skal peke til den nye.
    const { erGammeltDomene, nyAdresse } = require('./flytting');
    if (host && erGammeltDomene(host)) return nyAdresse();
    const ektePublikVert = host && !/:\d+$/.test(host) && !erLokalVert(host);
    const protokoll = oppgitt || (ektePublikVert ? 'https' : req.protocol);
    if (host) return `${protokoll}://${host}`;
    if (config.baseUrlOverride) return config.baseUrlOverride.replace(/\/$/, '');
    return '';
}

/** Utvikling og testing: localhost, IP-adresser og RFC 2606-navn. Alt annet er en ekte, offentlig vert. */
function erLokalVert(vert) {
    const v = String(vert || '').toLowerCase();
    return v === 'localhost' || v.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(v)
        || ['.localhost', '.local', '.test', '.invalid', '.example'].some((s) => v.endsWith(s));
}

/**
 * Lenkene for å abonnere på en kalenderfeed i de vanlige kalenderappene.
 *
 * Forsiden hadde ÉN knapp med `webcal://`. Det skjemaet forstås bare av Apple
 * Kalender (og Outlook på Windows, hvis det er installert) — på Android, i
 * Chrome og i den nedlastbare appen skjedde det ingenting når man trykket,
 * ingen feilmelding heller. Nå får hver tjeneste sin egen lenke i det formatet
 * den faktisk forstår.
 *
 * **Alltid https for en ekte vert.** Mangler `X-Forwarded-Proto` i nginx
 * (typisk for egendomener aaPanel har satt opp — se DEPLOY.md), tror appen at
 * forespørselen kom over http selv når nettleseren brukte https, og lenken ble
 * `http://`. Et abonnement over http sender feed-nøkkelen i klartekst, og
 * Google, Outlook og Apple advarer eller nekter. Lokale verter (utvikling)
 * beholder http.
 *
 * `grunnUrl` er f.eks. `https://kirken.no`, `feedSti` alt fra `/…/feed.ics?…`.
 */
function kalenderLenker(grunnUrl, feedSti, kalenderNavn) {
    let base = String(grunnUrl || '');
    const m = /^http:\/\/([^/]+)/i.exec(base);
    if (m && !erLokalVert(m[1].replace(/:\d+$/, ''))) base = 'https://' + base.slice('http://'.length);
    const https = base + feedSti;
    const webcal = https.replace(/^https?:\/\//i, 'webcal://');
    const navn = encodeURIComponent(kalenderNavn || '');
    return {
        https,
        apple: webcal,
        google: 'https://calendar.google.com/calendar/render?cid=' + encodeURIComponent(webcal),
        outlook365: 'https://outlook.office.com/calendar/0/addfromweb?url=' + encodeURIComponent(https) + '&name=' + navn,
        outlookCom: 'https://outlook.live.com/calendar/0/addfromweb?url=' + encodeURIComponent(https) + '&name=' + navn,
    };
}

/**
 * Kort, relativ tid til varsellista («3 t siden»). Relativt heller enn
 * absolutt fordi varsler nesten alltid leses kort tid etter de kom — da sier
 * «5 min siden» mer enn et klokkeslett.
 */
function formaterVarselTid(tidspunkt, t) {
    // t sendes inn fra malen (res.locals.t). Uteblir den, brukes standard-
    // språket — funksjonen skal ikke kunne krasje en side den pynter på.
    const i18n = require('./i18n');
    const oversett = typeof t === 'function' ? t : (n, v) => i18n.oversett(i18n.STANDARD, n, v);
    const da = new Date(tidspunkt);
    if (Number.isNaN(da.getTime())) return '';
    const sekunder = Math.max(0, Math.floor((Date.now() - da.getTime()) / 1000));
    if (sekunder < 60) return oversett('varsel.naaNettopp');
    const minutter = Math.floor(sekunder / 60);
    if (minutter < 60) return oversett('varsel.minSiden', { n: minutter });
    const timer = Math.floor(minutter / 60);
    if (timer < 24) return oversett('varsel.tSiden', { n: timer });
    const dager = Math.floor(timer / 24);
    if (dager < 7) return oversett('varsel.dSiden', { n: dager });
    const sprak = typeof t === 'function' && t.sprak === 'en' ? 'en-GB' : 'nb-NO';
    return da.toLocaleDateString(sprak, { day: 'numeric', month: 'short' });
}

/**
 * Menneskelig navn på en auth-rolle. Brukes i profilmenyen og personlista.
 *
 * Tar oversetteren inn som argument i stedet for å slå den opp selv: `t` er
 * bundet til DENNE brukerens språk og settes per forespørsel, så en global
 * ville gitt feil språk til alle andre enn den som lastet den først.
 * Uten `t` (kall fra bakgrunnsjobber) faller den tilbake på norsk.
 */
function rolleEtikett(rolle, t) {
    const nokkel = { admin: 'niva.admin', ansatt: 'niva.ansatt', moteleder: 'niva.moteleder',
                     sondagsskoleleder: 'niva.sondagsskoleleder', lovsang: 'niva.lovsang', member: 'niva.member' }[rolle] || 'niva.member';
    if (typeof t === 'function') return t(nokkel);
    return { admin: 'Admin', ansatt: 'Ansatt', moteleder: 'Møteleder',
             sondagsskoleleder: 'Søndagsskoleleder', lovsang: 'Lovsang', member: 'Bruker' }[rolle] || 'Bruker';
}

/**
 * JSON som skal stå INNE i en <script>-blokk i en EJS-mal.
 *
 * JSON.stringify alene er ikke nok: en streng som inneholder «</script>»
 * avslutter script-taggen midt i dataene, og alt etter det tolkes som HTML.
 * Det var en reell stored XSS her — et personnavn satt til
 * «</script><img src=x onerror=…>» kjørte i nettleseren til alle som åpnet
 * møteredigeringen, og lot en «ansatt» handle som «admin».
 *
 * < og > escapes til \u003c/\u003e (fortsatt gyldig JSON, samme verdi når
 * det parses), & for sikkerhets skyld, og U+2028/U+2029 som er gyldige i
 * JSON men ulovlige linjeskift i JavaScript-kildekode.
 */
function jsonForScript(verdi) {
    return JSON.stringify(verdi === undefined ? null : verdi)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

/**
 * Er dette en trygg intern sti å sende brukeren til?
 *
 * `sti.startsWith('/')` alene er IKKE nok: «//ondt.example.com» begynner med
 * skråstrek, men er en protokoll-relativ URL som nettleseren sender rett ut
 * av tjenesten — en åpen viderekobling. Backslash avvises også, siden flere
 * nettlesere normaliserer «/\» til «//».
 *
 * Returnerer stien hvis den er trygg, ellers `reserve`.
 */
function trygLokalSti(sti, reserve) {
    if (typeof sti !== 'string' || sti === '') return reserve;
    if (sti[0] !== '/') return reserve;
    if (sti[1] === '/' || sti[1] === '\\') return reserve;
    if (sti.includes('\\')) return reserve;
    return sti;
}

/**
 * Kortformer til lister, der formaterDato() («søndag 16. august 2026») ville
 * tatt for mye plass. Hver tar oversetteren og gir en funksjon, slik at språket
 * følger brukeren i stedet for serveren.
 */
function nettleserSprak(t) {
    const kode = t && t.sprak ? t.sprak : 'nb';
    return kode === 'en' ? 'en-GB' : kode;
}

/**
 * «8. desember 2026» / «8 December 2026», uten ukedag (v1.73): til en dato midt i en setning, der formaterDato
 * sin ukedag med stor forbokstav blir feil på norsk («til Tirsdag 8. desember»). `dato` er «YYYY-MM-DD».
 */
function datoISetning(dato, t) {
    const d = new Date(String(dato).slice(0, 10) + 'T12:00:00Z');
    if (Number.isNaN(d.getTime())) return String(dato);
    return d.toLocaleDateString(nettleserSprak(t), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Dagens dato som «YYYY-MM-DD» i serverens lokale tid (ikke UTC, som ville skifte dag for tidlig om natten). */
function iDag() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** «16. aug». Året tas bare med når det ikke er inneværende år. */
function lagKortDato(t) {
    const sprak = nettleserSprak(t);
    return (dato) => {
        const [aar, maaned, dag] = String(dato || '').slice(0, 10).split('-').map(Number);
        const d = new Date(aar, maaned - 1, dag);
        if (Number.isNaN(d.getTime())) return '';
        const valg = { day: 'numeric', month: 'short' };
        if (aar !== new Date().getFullYear()) valg.year = 'numeric';
        return d.toLocaleDateString(sprak, valg);
    };
}

/** «16. aug., 14:32» fra en DATETIME-streng («2026-08-16 14:32:07»). */
function lagTidspunkt(t) {
    const sprak = nettleserSprak(t);
    return (verdi) => {
        const d = new Date(String(verdi || '').replace(' ', 'T'));
        if (Number.isNaN(d.getTime())) return '';
        return d.toLocaleString(sprak, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    };
}

/** «2,3 MB» / «480 kB». Desimaltegnet følger språket. */
function lagStorrelse(t) {
    const sprak = nettleserSprak(t);
    return (bytes) => {
        const n = Number(bytes) || 0;
        if (n >= 1024 * 1024) return `${(n / 1048576).toLocaleString(sprak, { maximumFractionDigits: 1 })} MB`;
        return `${Math.max(1, Math.round(n / 1024)).toLocaleString(sprak)} kB`;
    };
}

/**
 * En dato fra et skjema: «ÅÅÅÅ-MM-DD» som finnes i kalenderen. MariaDB avviser 30. februar
 * med en feil (500), og gjør «99-03-15» stille om til 1999 — derfor sjekkes det her (v1.62).
 */
function gyldigDato(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return false;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** Et klokkeslett fra et skjema: «tt:mm» (00:00–23:59), med eller uten sekunder. */
function gyldigTid(s) {
    return /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(String(s || ''));
}

/**
 * Klokkeslettet hvert punkt i møteplanen begynner: møtets start pluss varighetene foran det. Et punkt uten
 * varighet teller som 0 minutter, som i live-visningen. Har INGEN punkter varighet, finnes det ikke noe å
 * regne på, og svaret er null i stedet for samme klokkeslett på alt. `slutt` er det samme som «Ferdig ca.»
 * i live-visningen før møtet har begynt (views/moteLive.ejs: oppdaterSluttanslag) — hold reglene like.
 */
function punktTider(tid, punkter) {
    // Bolker (v1.106): det som kjøres, teller. En bolk med innhold legger ikke til tid selv (punktene inni gjør det), og
    // får klokkeslettet til sitt første punkt. En tom bolk teller sin egen tid, som et vanlig punkt.
    const kjores = new Set(bolker.kjorbare(punkter).map((p) => p.id));
    if (!gyldigTid(tid) || !punkter.some((p) => kjores.has(p.id) && p.varighetMin > 0)) return null;
    const klokka = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
    const [timer, minutter] = tid.split(':').map(Number);
    let naa = timer * 60 + minutter;
    const starter = punkter.map((p) => {
        const start = klokka(naa);
        if (kjores.has(p.id) && p.varighetMin > 0) naa += p.varighetMin;
        return start;
    });
    return { starter, slutt: klokka(naa) };
}

/** Hvor mange minutter øvelsen går inn i møtet (0 = ferdig i tide). Med dato: øvelsen kan være dagen før. */
function ovelseOverlapp(mote) {
    if (!mote.ovelse) return 0;
    const ms = (dato, tid) => Date.parse(`${dato}T${tid}:00Z`);
    const varighet = bolker.minutter(mote.ovelse.punkter);
    return Math.max(0, Math.round((ms(mote.ovelse.dato, mote.ovelse.tid) + varighet * 60000 - ms(mote.dato, mote.tid)) / 60000));
}

// Sceneklokka (v1.78) viser video fra et capture card: bare der åpnes kameraet, og bare for appens egen adresse.
const KAMERA_TILLATT = 'camera=(self), microphone=(), geolocation=(), interest-cohort=()';
// Intercomen (v1.81) trenger mikrofonen: bare der åpnes den.
const MIKROFON_TILLATT = 'camera=(), microphone=(self), geolocation=(), interest-cohort=()';

/**
 * En id fra et skjema eller en adresse: et positivt heltall, ellers null (v1.88). `Number('abc')` er NaN, som mysql2
 * skriver rett inn i spørringen («Unknown column 'NaN'»): feilsiden i stedet for «finnes ikke».
 */
function tilId(verdi) {
    const tekst = typeof verdi === 'number' ? String(verdi) : typeof verdi === 'string' ? verdi.trim() : '';
    if (!/^\d{1,15}$/.test(tekst)) return null;
    const n = Number(tekst);
    return n > 0 ? n : null;
}

module.exports = {
    tilId,
    KAMERA_TILLATT, MIKROFON_TILLATT,
    gyldigDato, gyldigTid, punktTider, ovelseOverlapp,
    iDag, lagKortDato, lagTidspunkt, lagStorrelse, datoISetning,
    formaterVarselTid,
    trygLokalSti,
    jsonForScript,
    rolleEtikett, formaterDato, kjoreplanTypeNavn, grunnUrlFraForesporsel,
    erLokalVert, kalenderLenker };
