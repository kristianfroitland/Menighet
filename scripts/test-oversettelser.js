#!/usr/bin/env node
/**
 * Regresjonstest for oversettelsene. Ingen database, ingen server.
 *
 * Hvorfor den finnes: 1.40.1 meldte at «alle oversettelseskategorier er null»,
 * og det stemte ikke — rundt førti maler og en rekke tekster i klient-JS skrev
 * fortsatt norsk til brukere som hadde valgt engelsk. Ingenting i `npm test`
 * kunne si fra, fordi ingen test leste malene. Denne gjør det.
 *
 *   1. Alle språkfiler har nøklene fra nb.json. Polsk og ukrainsk kan ha egne flertallsformer.
 *   2. Plassholdere ({n}, {navn} …) er like i alle språk for hver nøkkel.
 *   3. Ingen verdi er tom eller lik sin egen nøkkel.
 *   4. Hver t('nøkkel') i maler og kode finnes (også i ternære uttrykk).
 *   5. Tekster som havner i confirm('…') har ingen rette apostrofer eller
 *      bakslash — de bryter ut av strengen i nettleseren.
 *   6. Ingen bokstavelig tekst i malene: verken mellom tagger, i tekstattributter,
 *      inne i <%= … ? '…' : '…' %> eller i confirm('…').
 *   7. Ingen norsk tekst i inline-<script> eller public/*.js, utenom konsollmeldinger.
 *   9. Aktivitetsloggen: hver handling har tekst, og hver aktivitet.logg(…) bruker en som finnes.
 *  10. Salgssiden (locales/salg/): samme oppbygning og plassholdere på engelsk og norsk,
 *      ingen tom tekst, bare <strong>/<em>/<b>, og malen finner hver tekst (v1.57).
 *   8. Ingen setninger i svar fra serverkoden (server.js, src/): det som sendes med
 *      .send(…), som feil:/melding: til en mal, til en vis…()-funksjon eller legges i
 *      en …meldinger-liste, skal komme fra t() — på ALLE språk, ikke bare norsk (v1.51).
 *  11. PDF-er (filene som bruker pdfkit): ingen bokstavelig tekst i .text(…) eller andre steder i
 *      fila, og den ekte program-PDF-en er på riktig språk uten manglende tegn, på alle åtte (v1.66.1).
 *
 * Punkt 6 og 7 er heuristikker, ikke bevis: de fanger den vanlige feilen (en
 * norsk setning limt rett inn), ikke alle tenkelige. Ting som med rette står
 * uoversatt står i UNNTAK under — legg dem til der med en grunn, ikke ved å
 * svekke sjekken.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROT = path.join(__dirname, '..');
const SPRAK = ['nb', 'da', 'sv', 'en', 'de', 'es', 'pl', 'uk'];

// Bokstavelig tekst som SKAL stå uoversatt: produktnavn, tekniske ord som leverandørene
// selv bruker, eksempeladresser i placeholder, HTML-entiteter og CSS-klasser i uttrykk.
const UNNTAK = new Set([
    'Admin', '&times;', 'BPM', 'Port', 'SMTP-host', 'Client ID', 'Client secret',
    'Client ID (Application ID)', 'Redirect-URI', 'Outlook:', 'WLG Media', 'Møteplanlegger', 'Showflow',
    'kirken-din.no', 'post@wlg.no', 'navn@epost.no', 'kari@epost.no', 'din@epost.no', 'common',
    // Verdien i <meta name="color-scheme"> (head.ejs, v1.55) — et CSS-nøkkelord, ikke tekst.
    'light dark',
    'design-frist forsinket', 'target="_blank" rel="noopener"',
    // Oppskriften for Companion i Min konto (v1.77): HTTP-hodet, adressene og JSON-feltene i API-et er de samme på alle språk.
    'Authorization: Bearer &lt; &gt;', 'POST live/neste', 'live/forrige', 'live/stopp', 'live/tid?endring=1', 'GET live', 'punkt', 'igjen', 'neste', 'ferdig_ca', 'klokke', '/obs?nokkel=&lt; &gt;',
]);
const ER_URL = /^https?:\/\//;

let feil = 0;
let kjort = 0;
function sjekk(beskrivelse, faktisk, forventet) {
    kjort++;
    const a = JSON.stringify(faktisk);
    const b = JSON.stringify(forventet);
    if (a !== b) {
        feil++;
        console.error(`  FEIL: ${beskrivelse}\n        fikk      ${a}\n        forventet ${b}`);
    }
}

function lesRekursivt(mappe, endelse) {
    return fs.readdirSync(mappe, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(mappe, e.name);
        if (e.isDirectory()) return e.name === 'node_modules' ? [] : lesRekursivt(p, endelse);
        return p.endsWith(endelse) ? [p] : [];
    });
}
const rel = (p) => path.relative(ROT, p);
const les = (p) => fs.readFileSync(p, 'utf8');

const L = {};
for (const k of SPRAK) L[k] = JSON.parse(les(path.join(ROT, 'locales', k + '.json')));
const nb = L.nb;
const plassholdere = (s) => (String(s).match(/\{\w+\}/g) || []).sort();

const maler = lesRekursivt(path.join(ROT, 'views'), '.ejs');
const kode = [...lesRekursivt(path.join(ROT, 'src'), '.js'), path.join(ROT, 'server.js')];

// ---------------------------------------------------------------- 1–3: språkfilene
console.log('Språkfilene');
for (const k of SPRAK.slice(1)) {
    const mangler = Object.keys(nb).filter((n) => !(n in L[k]));
    const ekstra = [];
    const avvik = [];
    for (const [nokkel, tekst] of Object.entries(L[k])) {
        const grunnnokkel = nokkel.slice(0, -3);
        const egenFlertallsform = ['pl', 'uk'].includes(k) && nokkel.endsWith('Faa') &&
            grunnnokkel in nb && `${grunnnokkel}En` in nb;
        if (!(nokkel in nb) && !egenFlertallsform) {
            ekstra.push(nokkel);
        } else if (JSON.stringify(plassholdere(tekst)) !== JSON.stringify(plassholdere(nb[egenFlertallsform ? grunnnokkel : nokkel]))) {
            avvik.push(nokkel);
        }
    }
    sjekk(`${k}: har alle nøklene fra nb og bare gyldige flertallsvarianter`, { mangler: mangler.slice(0, 5), ekstra: ekstra.slice(0, 5) }, { mangler: [], ekstra: [] });
    sjekk(`${k}: plassholderne er de samme som i nb`, avvik.slice(0, 5), []);
}
for (const k of SPRAK) {
    const tomme = Object.entries(L[k]).filter(([n, v]) => !String(v).trim() || v === n).map(([n]) => n);
    sjekk(`${k}: ingen tomme verdier og ingen verdi lik nøkkelen`, tomme.slice(0, 5), []);
}

// t(nøkkel, { n }) velger En, Faa eller grunnformen. .replace('{n}', …) velger ingen variant.
console.log('Entall og flertall');
{
    const medEntall = Object.keys(nb).filter((k) => k.endsWith('En') && (k.slice(0, -2) in nb)).map((k) => k.slice(0, -2));
    sjekk('hver tekst med entall har {n} i både entall og flertall', medEntall.filter((k) => !nb[k].includes('{n}') && !nb[k + 'En'].includes('{n}')), []);
    const replaceKall = [];
    for (const fil of [...maler, ...kode]) {
        const src = les(fil);
        for (const k of medEntall) {
            if (src.includes(`t('${k}').replace(`) || src.includes(`t('${k}En')`) || src.includes(`t('${k}Faa')`)) replaceKall.push(`${rel(fil)}: ${k}`);
        }
    }
    sjekk('tekster med tallvarianter kalles med t(nøkkel, { n })', replaceKall, []);
    const { lagOversetter } = require('../src/i18n');
    const tNb = lagOversetter('nb');
    sjekk('t() velger entall for 1 og flertall ellers', [tNb('svar.ventendeTittel', { n: 1 }), tNb('svar.ventendeTittel', { n: 2 })],
        [nb['svar.ventendeTittelEn'].replace('{n}', '1'), nb['svar.ventendeTittel'].replace('{n}', '2')]);
    const tall = [0, 1, 2, 4, 5, 12, 14, 21, 22];
    const tPl = lagOversetter('pl');
    sjekk('polsk bruker riktig form for blant annet 2, 12, 21 og 22', tall.map((n) => tPl('svar.ventendeTittel', { n })),
        ['0 spotkań', '1 spotkanie', '2 spotkania', '4 spotkania', '5 spotkań', '12 spotkań', '14 spotkań', '21 spotkań', '22 spotkania']
            .map((tekst) => `Masz ${tekst} bez odpowiedzi`));
    const tUk = lagOversetter('uk');
    sjekk('ukrainsk bruker riktig form og beholder hele tallet i entallsformen', tall.map((n) => tUk('sang.brukt', { n })),
        ['0 разів', '1 раз', '2 рази', '4 рази', '5 разів', '12 разів', '14 разів', '21 раз', '22 рази']
            .map((tekst) => `Використано ${tekst}`));
    sjekk('språk med samme ordform for flere antall bruker grunnformen', tPl('feillogg.antall', { n: '22' }), '22 razy');
}

// ---------------------------------------------------------------- 4: hver nøkkel som brukes finnes
console.log('Nøkler i bruk');
// Finner t( … ) med balanserte parenteser og plukker ut alle 'a.b'-strenger, så også
// t(x ? 'a.b' : 'c.d') og t('a.b', { n: liste.length }) regnes med.
function nokler(kilde) {
    const funn = [];
    const re = /(^|[^\w.$])t\(/g;
    let m;
    while ((m = re.exec(kilde))) {
        let dybde = 1;
        let i = m.index + m[0].length;
        const start = i;
        while (i < kilde.length && dybde > 0 && i - start < 600) {
            const c = kilde[i];
            if (c === '(') dybde++;
            else if (c === ')') dybde--;
            i++;
        }
        const arg = kilde.slice(start, i - 1);
        // Bare argumentet FØR et evt. objekt — ellers kan en streng inni { } regnes som nøkkel.
        const forObjekt = arg.split(/,\s*\{/)[0];
        for (const s of forObjekt.matchAll(/'([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_]+)+)'/g)) funn.push(s[1]);
    }
    return funn;
}
const udefinerte = new Map();
let antallBrukt = 0;
for (const f of [...maler, ...kode]) {
    for (const n of nokler(les(f))) {
        antallBrukt++;
        if (!(n in nb)) udefinerte.set(n, rel(f));
    }
}
sjekk(`alle ${antallBrukt} t('nøkkel') finnes i nb.json`, [...udefinerte].slice(0, 8), []);

// ---------------------------------------------------------------- 5: confirm()
console.log('confirm()-tekster');
const confirmNokler = new Set();
for (const f of [...maler, ...kode]) {
    for (const m of les(f).matchAll(/confirm\('<%=\s*t\('([^']+)'/g)) confirmNokler.add(m[1]);
}
for (const k of SPRAK) {
    const farlige = [...confirmNokler].filter((n) => /['"\\]/.test(L[k][n] || ''));
    sjekk(`${k}: ${confirmNokler.size} confirm-tekster uten rette apostrofer, anførselstegn eller bakslash`, farlige, []);
}

// ---------------------------------------------------------------- 6: bokstavelig tekst i malene
console.log('Bokstavelig tekst i maler');
const ORD = /[A-Za-zÆØÅæøå]{3,}/;
function utenSkript(src) {
    return src
        .replace(/<%#[\s\S]*?%>/g, '')
        .replace(/<script[\s\S]*?<\/script>/g, ' ')
        .replace(/<style[\s\S]*?<\/style>/g, ' ')
        .replace(/<!--[\s\S]*?-->/g, ' ');
}
function tekstIMal(src) {
    const funn = [];
    const s = utenSkript(src);
    const ren = s.replace(/<%[\s\S]*?%>/g, ' ');
    for (const m of ren.matchAll(/>([^<>]+)</g)) {
        const t = m[1].split(/\s+/).join(' ').trim();
        if (ORD.test(t)) funn.push(['mellom tagger', t]);
    }
    for (const m of ren.matchAll(/\b(placeholder|title|aria-label|alt)="([^"]*)"/g)) {
        const t = m[2].trim();
        if (ORD.test(t)) funn.push([m[1], t]);
    }
    for (const m of s.matchAll(/<%[=-]([\s\S]*?)%>/g)) {
        const uttrykk = m[1];
        // Et uttrykk med t() er trygt så lenge det ikke også har en bokstavelig tekst i en ternær.
        if (/\bt\(/.test(uttrykk) && !/\?\s*'[^']*[A-Za-zÆØÅæøå]{3,}/.test(uttrykk)) continue;
        for (const q of uttrykk.matchAll(/'([^']*)'/g)) {
            const t = q[1];
            if (ORD.test(t) && t.trim().includes(' ') && !/^[a-z0-9_.\-/#:]+$/.test(t)) funn.push(['i uttrykk', t]);
        }
    }
    for (const m of s.matchAll(/confirm\('([^'<]*[A-Za-zÆØÅæøå]{3,}[^']*)'/g)) funn.push(['confirm', m[1]]);
    // <% … %> havner også på siden: «Ikke satt» sto her i moteProgram.ejs til 1.66.1. SVG-biter er ikke tekst.
    for (const m of s.matchAll(/<%(?![=-])([\s\S]*?)%>/g)) {
        for (const q of m[1].matchAll(/'([^'\n]*)'/g)) {
            const t = q[1].trim();
            if (ORD.test(t) && !/[<>="]/.test(t) && (/\s/.test(t) || /^[A-ZÆØÅ]/.test(t))) funn.push(['i kode', t]);
        }
    }
    return funn.filter(([, t]) => !UNNTAK.has(t) && !ER_URL.test(t) && !/^https?:\/\/|^\S+@\S+$/.test(t) && !/^…?\/\S*$/.test(t));
}
const hardkodet = [];
for (const f of maler) for (const [hvor, t] of tekstIMal(les(f))) hardkodet.push(`${rel(f)} [${hvor}] ${t.slice(0, 50)}`);
sjekk(`ingen bokstavelig tekst i ${maler.length} maler (utenom unntakene)`, hardkodet.slice(0, 8), []);

// ---------------------------------------------------------------- 7: klient-JS
console.log('Norsk tekst i klient-JS');
// Et ord teller bare når det står for seg selv: «velg» i en id som «velg-alle-moter» er kode, ikke tekst.
const NORSK_ORD = '(?:ikke|klarte|kunne|lagre|lagret|lagrer|slett|slette|valgt|valgte|ingen|velg|avbryt|prøv|kopiert|siden|mistet|søk|fjern|godta|avvis|forslag|møte|tilbake)';
const NORSK = new RegExp('[æøåÆØÅ]|(?<![\\w\\-.#])' + NORSK_ORD + '(?![\\w\\-.])', 'i');
// Ser strengen ut som tekst en bruker leser? Ord med mellomrom, æøå, eller ett ord med stor forbokstav.
// Ikke: id-er, klassenavn og selektorer (små bokstaver, bindestrek, punktum, hakeparenteser).
const SER_UT_SOM_TEKST = (s) => /\s/.test(s) || /[æøåÆØÅ]/.test(s) || /^[A-ZÆØÅ][a-zæøå]{2,}[!.…:]?$/.test(s);
const utenKommentarer = (js) => js.replace(/(?<![:'"\\])\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
function jsStrenger(js) {
    js = utenKommentarer(js);
    const ut = [];
    for (const m of js.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) ut.push(m[1] || m[2] || m[3] || '');
    return ut;
}
function norskIJs(js) {
    // Konsollmeldinger er til utvikleren, ikke brukeren — dem hopper vi over.
    const uten = js.split('\n').filter((l) => !/console\.(log|warn|error|info)\(/.test(l)).join('\n');
    return jsStrenger(uten)
        .map((s) => s.replace(/<[^>]*>/g, ' ').replace(/<[^>]*$/, ' ').replace(/^[^<]*>/, ' ').trim()) // HTML-biter: bare teksten mellom taggene teller
        .filter((s) => s.length >= 3 && SER_UT_SOM_TEKST(s) && NORSK.test(s) && !UNNTAK.has(s));
}
const jsFunn = [];
for (const f of maler) {
    const src = les(f).replace(/<%[\s\S]*?%>/g, ' ');
    for (const m of src.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
        for (const s of norskIJs(m[1])) jsFunn.push(`${rel(f)}: ${s.slice(0, 60)}`);
    }
}
// sw.js har en egen liten ordbok på åtte språk (en service worker har ikke t()) og er bevisst utelatt.
for (const f of lesRekursivt(path.join(ROT, 'public'), '.js')) {
    if (f.endsWith('sw.js') || f.endsWith('.min.js')) continue;
    for (const s of norskIJs(les(f))) jsFunn.push(`${rel(f)}: ${s.slice(0, 60)}`);
}
sjekk('ingen norsk tekst i inline-skript eller public/*.js (utenom konsollmeldinger og sw.js)', jsFunn.slice(0, 8), []);

// sw.js: hvert språk må ha alle fire tekstene, ellers får en bruker en tom offline-side.
const sw = les(path.join(ROT, 'public', 'sw.js'));
const swBlokk = (sw.match(/const TEKSTER = \{([\s\S]*?)\n\};/) || [])[1] || '';
for (const k of SPRAK) {
    const linje = (swBlokk.match(new RegExp('^\\s*' + k + ':\\s*\\{(.*)\\},?\\s*$', 'm')) || [])[1] || '';
    const felt = ['tittel', 'tekst', 'igjen', 'varsel'].filter((f) => !new RegExp('\\b' + f + ":\\s*'[^']+'").test(linje));
    sjekk(`sw.js: ${k} har tittel, tekst, igjen og varsel`, felt, []);
}

// ---------------------------------------------------------------- 8: serverkoden
console.log('Tekst i svar fra serverkoden');
// Før 1.51 sto «Fant ikke møtet.», «Du har ikke tilgang …» og innloggingsfeilene som
// faste norske setninger her — sjekk 6 og 7 leser bare maler og klient-JS. Enhver
// setning (stor forbokstav + mellomrom) teller, uansett språk: en engelsk setning
// er like feil for en norsk bruker. Konsollmeldinger og kommentarer er til utvikleren.
const SETNING = (s) => /^[A-ZÆØÅ]/.test(s) && /\s/.test(s);
const serverFunn = [];
for (const f of [path.join(ROT, 'server.js'), ...lesRekursivt(path.join(ROT, 'src'), '.js')]) {
    les(f).split('\n').forEach((linje, i) => {
        if (/console\.(log|warn|error|info)\(|^\s*(\/\/|\*)/.test(linje)) return;
        // …meldinger.push('…'): slik samles feilene i et skjema (v1.52, opprett organisasjon).
        for (const m of linje.matchAll(/\.send\((.*)$|\b(?:feil|melding):\s*(.*)$|\bvis[A-Z]\w*\((.*)$|\b\w*[mM]eldinger?\.push\((.*)$/g)) {
            const rest = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').replace(/\s\/\/.*$/, '');
            for (const s of jsStrenger(rest)) {
                if (SETNING(s) && !UNNTAK.has(s)) serverFunn.push(`${rel(f)}:${i + 1}: ${s.slice(0, 60)}`);
            }
        }
    });
}
sjekk('ingen setninger i svar fra server.js og src/ (bruk t())', serverFunn.slice(0, 8), []);

// ---------------------------------------------------------------- 9: aktivitetsloggen
console.log('Aktivitetsloggen');
// Nøklene står i en tabell (src/aktivitetstekst.js), ikke i t('…')-kall, så sjekk 4
// ser dem ikke. Og en skrivefeil i en handling i en rute ville bare gitt en feil i
// loggen — i drift (v1.54).
const aktivitetstekst = require(path.join(ROT, 'src', 'aktivitetstekst'));
const aktivitetNokler = [...Object.values(aktivitetstekst.HANDLINGER).map((h) => h.nokkel), ...Object.values(aktivitetstekst.KATEGORIER)];
sjekk('hver handling og kategori har tekst i nb.json', aktivitetNokler.filter((k) => !(k in L.nb)), []);
const brukteHandlinger = [];
for (const f of [path.join(ROT, 'server.js'), ...lesRekursivt(path.join(ROT, 'src'), '.js')]) {
    const kode = les(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const m of kode.matchAll(/aktivitet\.logg\(\s*req\s*,\s*res\s*,\s*([^,)]+)/g)) {
        for (const h of m[1].matchAll(/'([^']+)'/g)) brukteHandlinger.push([rel(f), h[1]]);
    }
}
sjekk('hver aktivitet.logg(…) i koden bruker en handling som finnes', brukteHandlinger.filter(([, h]) => !aktivitetstekst.HANDLINGER[h]).map((x) => x.join(': ')), []);
sjekk('...og skanningen fant kallene (ellers beviser den ingenting)', brukteHandlinger.length > 30, true);

// ---------------------------------------------------------------- 10: salgssiden
console.log('Salgssiden');
// Salgssiden (v1.57) har egne tekstfiler (locales/salg/en.json og nb.json), skrevet
// med omhu på to språk. Malen henter alt derfra, så det som må holde er at de to har
// samme oppbygning, at ingen tekst mangler, og at formateringen er trygg.
const salgstekst = require(path.join(ROT, 'src', 'salgstekst'));
const S = salgstekst.TEKSTER;
const blader = (v, sti = '') => (v && typeof v === 'object'
    ? Object.entries(v).flatMap(([k, x]) => blader(x, Array.isArray(v) ? `${sti}[${k}]` : (sti ? `${sti}.${k}` : k)))
    : [[sti, v]]);
const formen = (v) => (Array.isArray(v) ? v.map(formen) : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, formen(x)])) : typeof v);
sjekk('en.json og nb.json har nøyaktig samme oppbygning (nøkler, lister, typer)', JSON.stringify(formen(S.nb)) === JSON.stringify(formen(S.en)), true);
const alleSalg = [...blader(S.en).map(([k, v]) => ['en', k, v]), ...blader(S.nb).map(([k, v]) => ['nb', k, v])];
sjekk('ingen tom tekst', alleSalg.filter(([, , v]) => typeof v === 'string' && !v.trim()).map(([s, k]) => `${s}: ${k}`), []);
sjekk('bare <strong>, <em> og <b> uten attributter',
    alleSalg.filter(([, , v]) => typeof v === 'string' && /<(?!\/?(strong|em|b)>)/.test(v)).map(([s, k]) => `${s}: ${k}`), []);
const nbBlader = Object.fromEntries(blader(S.nb));
const plass = (v) => [...String(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
sjekk('samme plassholdere ({epost}, {a} …) på begge språk',
    blader(S.en).filter(([k, v]) => typeof v === 'string' && plass(v) !== plass(nbBlader[k])).map(([k]) => k), []);
sjekk('formateringen escaper alt annet', [
    salgstekst.medFormatering('<strong>x</strong> og <em>y</em>'),
    salgstekst.medFormatering('<script>alert(1)</script>'),
    salgstekst.medFormatering('<b onclick="x">z</b>'),
    salgstekst.utenFormatering('<b>a</b> <em>b</em>'),
], ['<strong>x</strong> og <em>y</em>', '&lt;script&gt;alert(1)&lt;/script&gt;', '&lt;b onclick=&quot;x&quot;&gt;z</b>', 'a b']);
// Malen tegnes på begge språk med en vakt som noterer hver tekst den ber om og ikke
// finner. Et ikon som mangler, gir «undefined» i utdataene og fanges også.
const ejs = require(path.join(ROT, 'node_modules', 'ejs'));
const demoPersonas = Object.keys(require(path.join(ROT, 'src', 'demodata')).PERSONAS);
const { jsonForScript } = require(path.join(ROT, 'src', 'helpers'));
const { eiendel } = require(path.join(ROT, 'src', 'eiendeler'));
// Lenkene til personvernerklæringen, vilkårene og databehandleravtalen (v1.90), så de delene av sidene også tegnes.
const JUSS_LENKER = ['personvern', 'vilkar', 'databehandleravtale'].map((nokkel) => ({ nokkel, href: '/' + nokkel }));
for (const sprak of salgstekst.SPRAK) {
    const mangler = [];
    const vakt = (obj, sti) => new Proxy(obj, {
        get(mal, nokkel) {
            if (typeof nokkel === 'symbol' || nokkel === 'toJSON') return mal[nokkel];
            if (!(nokkel in mal)) mangler.push(`${sti}.${String(nokkel)}`);
            const v = mal[nokkel];
            return v && typeof v === 'object' ? vakt(v, `${sti}.${String(nokkel)}`) : v;
        },
    });
    let html = '';
    let demoHtml = '';
    let jussHtml = '';
    let lysHtml = '';
    try {
        html = ejs.render(les(path.join(ROT, 'views', 'salg.ejs')), {
            s: vakt(S[sprak], 's'), sprak, m: salgstekst.medFormatering, base: 'https://x.test', kanonisk: 'https://x.test/',
            annenSti: '/no', annetSprak: 'nb', strukturert: [], kontaktEpost: 'post@x.test', jsonForScript, eiendel, jussLenker: JUSS_LENKER,
        });
        // /demo (v1.58): samme tekstfiler. Med en beskjed, så den delen også tegnes.
        demoHtml = ejs.render(les(path.join(ROT, 'views', 'demo.ejs')), {
            s: vakt(S[sprak], 's'), sprak, m: salgstekst.medFormatering, base: 'https://x.test', kanonisk: 'https://x.test/demo',
            hjem: '/', annenSti: '/demo?lang=nb', annetSprak: 'nb', beskjed: 'utlopt', personas: demoPersonas, csrf: 'x', eiendel, jussLenker: JUSS_LENKER,
        });
        // Sidene for personvernerklæringen, vilkårene og databehandleravtalen (v1.90, views/juss.ejs): samme tekstfiler.
        // Som et utkast med åpne punkter, og med lenker til de andre, så hver del av siden tegnes.
        jussHtml = ejs.render(les(path.join(ROT, 'views', 'juss.ejs')), {
            s: vakt(S[sprak], 's'), sprak, hjem: '/', kanonisk: 'https://x.test/vilkar', annenSti: '/terms', annetSprak: 'en', forhandsvisning: true,
            versjonstekst: 'v', andre: JUSS_LENKER.slice(1), eiendel,
            dok: { tittel: 'T', html: '<p>x</p>', apne: ['[AVKLARES: x]'], overskrifter: [1, 2, 3].map((n) => ({ id: 'del-' + n, tekst: 'Del ' + n })) },
        });
        // Nedlastingssiden for Lys (v1.100): én gang med begge utgavene og én uten (siden svarte ikke), så hver del tegnes.
        const utgave = (forhand) => ({ versjon: '0.8.0', bygg: 17, url: 'https://x.test/f', bytes: 7864320, sha256: 'a'.repeat(64), forhandsversjon: forhand, minimumMacos: '14', minimumWindows: '11' });
        for (const utgaver of [{ mac: utgave(false), windows: utgave(true), side: 'https://x.test/' }, { mac: null, windows: null, side: null }]) {
            lysHtml += ejs.render(les(path.join(ROT, 'views', 'salgLys.ejs')), {
                s: vakt(S[sprak], 's'), sprak, m: salgstekst.medFormatering, fyll: (t, v) => String(t).replace(/\{(\w+)\}/g, (_, k) => v[k]),
                base: 'https://x.test', kanonisk: 'https://x.test/lys', hjem: '/', annenSti: '/no/lys', annetSprak: 'nb', utgaver,
                storrelse: () => '7.5 MB', strukturert: [], jsonForScript, eiendel, jussLenker: JUSS_LENKER,
            });
        }
    } catch (e) {
        mangler.push(`malen kastet: ${e.message.split('\n')[0]}`);
    }
    sjekk(`${sprak}: salgssiden og /demo finner hver tekst de bruker`, [...new Set(mangler)], []);
    sjekk(`${sprak}: ingen «undefined» i sidene, og <html lang="${S[sprak].meta.lang}">`,
        [html.includes('undefined') || demoHtml.includes('undefined') || jussHtml.includes('undefined') || lysHtml.includes('undefined'),
            html.includes(`<html lang="${S[sprak].meta.lang}">`), demoHtml.includes(`<html lang="${S[sprak].meta.lang}">`), lysHtml.includes(`<html lang="${S[sprak].meta.lang}">`)],
        [false, true, true, true]);
}
sjekk('sidene for personvern, vilkår og databehandleravtale har et navn på hvert dokument, og versjonslinja har plass til versjon og dato',
    salgstekst.SPRAK.map((sprak) => [Object.keys(S[sprak].juss.navn).sort().join(','), /\{versjon\}.*\{dato\}/.test(S[sprak].juss.versjon)]),
    salgstekst.SPRAK.map(() => ['api,databehandleravtale,personvern,vilkar', true]));
sjekk('/demo har tekst for nøyaktig de fire rollene demoen kan lages som',
    salgstekst.SPRAK.map((sprak) => Object.keys(S[sprak].demo.personas).sort().join(',')), salgstekst.SPRAK.map(() => [...demoPersonas].sort().join(',')));

// ---------------------------------------------------------------- 11: PDF-er
console.log('Tekst i PDF-er');
// Sjekk 8 ser ikke inn i en PDF: program-PDF-en var norsk for alle til 1.66.1. To av tekstene gikk
// dessuten utenom .text(…) (en hjelpefunksjon og en variabel), så hele fila leses, ikke bare kallene.
const NOKKEL = /^[a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_]+)+$/;
const pdfFiler = kode.filter((f) => /require\('pdfkit'\)/.test(les(f)));
/** Strengene i en kodebit, med ${…} tatt ut av malstrenger og lest for seg. Oversettelsesnøkler er ikke tekst. */
function bokstaveligeStrenger(js) {
    return jsStrenger(js)
        .flatMap((s) => [s.replace(/\$\{[^}]*\}/g, ' '), ...[...s.matchAll(/\$\{([^}]*)\}/g)].flatMap((m) => jsStrenger(m[1]))])
        .filter((s) => /\p{L}{2,}/u.test(s) && !NOKKEL.test(s) && !UNNTAK.has(s.trim()));
}
/** Første argument i hvert .text(…): det er teksten, resten er plassering og valg. */
function tekstArgumenter(js) {
    return [...js.matchAll(/\.text\(/g)].map((m) => {
        const start = m.index + m[0].length;
        let i = start;
        let dybde = 0;
        let streng = null;
        for (; i < js.length; i++) {
            const c = js[i];
            if (streng) {
                if (c === '\\') i++;
                else if (c === streng) streng = null;
            } else if (`'"\``.includes(c)) streng = c;
            else if ('([{'.includes(c)) dybde++;
            else if (')]}'.includes(c) && dybde === 0) break;
            else if (')]}'.includes(c)) dybde--;
            else if (c === ',' && dybde === 0) break;
        }
        return js.slice(start, i);
    });
}
const pdfFunn = [];
let antallTekstKall = 0;
for (const f of pdfFiler) {
    const js = utenKommentarer(les(f).split('\n').filter((l) => !/console\.(log|warn|error|info)\(/.test(l)).join('\n'));
    for (const arg of tekstArgumenter(js)) {
        antallTekstKall++;
        for (const s of bokstaveligeStrenger(arg)) pdfFunn.push(`${rel(f)} [.text] ${s.trim().slice(0, 50)}`);
    }
    // Også utenfor .text(…), men da må det se ut som tekst, på ethvert språk: 'center' og 'data' er kode.
    for (const s of bokstaveligeStrenger(js).map((x) => x.trim())) {
        if (/\s/.test(s) || /[^\x00-\x7F]/.test(s) || /^\p{Lu}\p{Ll}{2,}[!.…:]?$/u.test(s)) pdfFunn.push(`${rel(f)} [i fila] ${s.slice(0, 50)}`);
    }
}
sjekk('ingen bokstavelig tekst i filene som lager PDF (bruk t())', [...new Set(pdfFunn)].slice(0, 8), []);
sjekk('...og skanningen fant programmet og kallene (ellers beviser den ingenting)',
    [pdfFiler.map(rel).includes(path.join('src', 'programPdf.js')), antallTekstKall > 10], [true, true]);

// Den ekte PDF-en på alle språk. Trenger verken database eller server.
const { lagProgramPdf, utenManglendeTegn } = require(path.join(ROT, 'src', 'programPdf'));
const { lagOversetter } = require(path.join(ROT, 'src', 'i18n'));
const { formaterDato, kjoreplanTypeNavn, punktTider } = require(path.join(ROT, 'src', 'helpers'));
const { pdfLinjer } = require('./testhjelp');
async function programPaa(sprak, kjoreplan) {
    const mote = {
        dato: '2099-06-07', tid: '11:00', tittel: 'X', notat: '', kjoreplan,
        // Person 2 finnes ikke: da står «ikke satt» i stedet for navnet.
        tildelinger: [{ roleId: 1, userId: 2 }],
    };
    return pdfLinjer(await lagProgramPdf({
        mote, roller: [{ id: 1, navn: 'Y' }], personer: [], tenant: { settings: { siteNavn: 'Z' } }, formaterDato, kjoreplanTypeNavn,
        finnPerson: (personer, id) => personer.find((p) => p.id === id), tider: punktTider(mote.tid, kjoreplan), t: lagOversetter(sprak),
    }));
}
async function sjekkPdfPaaAlleSprak() {
    const TYPER = ['annet', 'annonsering', 'bonn', 'nadverd', 'pause', 'sang', 'tale'];
    const punkter = TYPER.map((type) => ({ tittel: 'P', type, varighetMin: 5, notat: '' }));
    for (const sprak of SPRAK) {
        const t = lagOversetter(sprak);
        const [fullt, tomt] = [await programPaa(sprak, punkter), await programPaa(sprak, [])];
        const dato = `${formaterDato('2099-06-07', t)} · 11:00`;
        const venter = [t('program.medvirkende'), t('motenav.program'), t('motevisning.ikkeSatt'), t('live.ferdigCa'), dato,
            'P', t('felles.antallMinutter', { n: 5 }), ...TYPER.map((type) => t('type.' + type).toUpperCase())];
        sjekk(`${sprak}: hver tekst står i PDF-en`, venter.filter((tekst) => !fullt.includes(tekst)), []);
        sjekk(`${sprak}: «ingen punkter» når møtet er tomt`, tomt.includes(t('mote.ingenPunkter')), true);
        sjekk(`${sprak}: fonten har hvert tegn`, [...fullt, ...tomt].filter((l) => l.includes('\0')), []);
    }
}

// Emoji og andre symboler fonten ikke har, tas bort før teksten tegnes (v1.110.1): til da ble «Julefest 🎄» en tittel med en
// tom firkant bak. Mellomrommet emojien etterlater, tas bort med den. Bokstaver og tall fonten ikke har (et navn på kinesisk),
// står som firkanter: da ser man at noe står der, og et navn forsvinner aldri fra «Medvirkende».
function sjekkTegnFontenMangler() {
    sjekk('programPdf har utenManglendeTegn', typeof utenManglendeTegn, 'function');
    if (typeof utenManglendeTegn !== 'function') return;
    const harTegn = (kodepunkt) => kodepunkt < 0x2000;
    const tilfeller = [
        ['Julefest 🎄', 'Julefest'], ['🎄 Julefest', 'Julefest'], ['Jul 🎄 fest', 'Jul fest'], ['🎄🎅 Jul', 'Jul'],
        ['🎄 🎅 Jul', 'Jul'], ['Jul 🎄 🎅', 'Jul'], ['Julefest 🎄!', 'Julefest!'], ['Kari 👍🏽, Ola', 'Kari, Ola'],
        ['(🎄 jul)', '(jul)'], ['Linje 🎄\n🎅 to', 'Linje\nto'], ['1️⃣ Første', '1 Første'], ['👨‍👩‍👧 Familie', 'Familie'],
        ['🇳🇴 Nasjonaldag', 'Nasjonaldag'], ['王伟 🎄', '王伟'], ['Sang ① 🎄', 'Sang ①'], ['a\tb 🎄', 'a\tb'], ['🎄', ''],
        ['  to mellomrom, ingen emoji ', '  to mellomrom, ingen emoji '], ['Æøå ŁĄ Їжак', 'Æøå ŁĄ Їжак'],
    ];
    sjekk('utenManglendeTegn: emoji og symboler borte, med mellomrommet de etterlater; bokstaver står',
        tilfeller.filter(([inn, ut]) => utenManglendeTegn(inn, harTegn) !== ut).map(([inn, ut]) => [inn, utenManglendeTegn(inn, harTegn), ut]), []);
}

// Den ekte PDF-en: med emoji i alt brukerne skriver skal den bli NØYAKTIG den samme som uten. Det fanger også høyden pdfkit
// regner ut for informasjonsboksen og radene i «Medvirkende», og et mellomrom som flytter en midtstilt overskrift.
async function sjekkEmojiIPdfen() {
    const strommer = (pdf) => [...pdf.toString('latin1').matchAll(/stream\n([\s\S]*?)\nendstream/g)].map((m) => {
        try { return zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1'); } catch { return m[1]; }
    });
    const lag = ({ siteNavn, tittel, notat, punkter, rolle, kari }) => {
        const kjoreplan = punkter.map(([tittelP, type, varighetMin, notatP]) => ({ tittel: tittelP, type, varighetMin, notat: notatP }));
        const mote = { dato: '2099-12-24', tid: '16:00', tittel, notat, kjoreplan, tildelinger: [{ roleId: 1, userId: 2 }, { roleId: 1, userId: 3 }] };
        return lagProgramPdf({
            mote, roller: [{ id: 1, navn: rolle }], personer: [{ id: 2, navn: kari }, { id: 3, navn: '王伟' }], tenant: { settings: { siteNavn } },
            formaterDato, kjoreplanTypeNavn, finnPerson: (personer, id) => personer.find((p) => p.id === id),
            tider: punktTider(mote.tid, kjoreplan), t: lagOversetter('nb'),
        });
    };
    const medEmoji = await lag({
        siteNavn: 'Menighet 🎄', tittel: '🎄 Julefest 🎅🏽',
        notat: `Ta med pepperkaker 🍪\n😀 og godt humør\n${'🎁'.repeat(300)}Takk`,
        punkter: [['👨‍👩‍👧 Familiegudstjeneste', 'annet', 5, 'Husk ❤️ og 🇳🇴'], ['1️⃣ Første sang', 'sang', 4, ''], ['Bønn 🙏', 'bonn', 3, '☺️ smil']],
        rolle: 'Lyd 🔊', kari: 'Kari 👍🏽',
    });
    const utenEmoji = await lag({
        siteNavn: 'Menighet', tittel: 'Julefest', notat: 'Ta med pepperkaker\nog godt humør\nTakk',
        punkter: [['Familiegudstjeneste', 'annet', 5, 'Husk og'], ['1 Første sang', 'sang', 4, ''], ['Bønn', 'bonn', 3, '☺ smil']],
        rolle: 'Lyd', kari: 'Kari',
    });
    const [med, uten] = [strommer(medEmoji), strommer(utenEmoji)];
    sjekk('PDF-en med emoji i navnet, tittelen, informasjonen, punktene, rollen og personen er den samme som uten',
        [med.length === uten.length, med.filter((s, i) => s !== uten[i]).length], [true, 0]);
    sjekk('...og et navn fonten ikke har bokstavene til, står der som firkanter', pdfLinjer(medEmoji).filter((l) => l.includes('\0')), ['Kari, \0\0']);
}

// Språkarkene (v1.95, scripts/sprakark.js): det appens CSV skriver, leses tilbake uendret, også semikolon, anførselstegn,
// linjeskift og Excel-vernet foran «+», og salgssidens nøstede tekster blir flate nøkler med samme verdi.
{
    const { lesCsv, flat } = require('./sprakark');
    const { tilCsv } = require('../src/eksport');
    const verdier = ['vanlig', 'med; semikolon', 'med "anførsel"', 'to\nlinjer', '+ Ny samtale', 'æøå {n}'];
    const rader = verdier.map((v, i) => ({ Nøkkel: `k${i}`, Norsk: v, Rettelse: v }));
    const tilbake = lesCsv(tilCsv(rader, ['Nøkkel', 'Norsk', 'Rettelse']));
    sjekk('språkark: CSV-en leses tilbake med de samme tekstene', tilbake.map((r) => [r.Nøkkel, r.Norsk]), rader.map((r) => [r.Nøkkel, r.Norsk.startsWith('+') ? `'${r.Norsk}` : r.Norsk]));
    sjekk('språkark: salgssidens tekster som flate nøkler', flat({ a: { b: 'x', c: ['y', { d: 'z' }] } }), { 'a.b': 'x', 'a.c[0]': 'y', 'a.c[1].d': 'z' });
}

sjekkPdfPaaAlleSprak().then(sjekkTegnFontenMangler).then(sjekkEmojiIPdfen).catch((e) => sjekk(`PDF-en kunne lages: ${e.message}`, false, true)).then(() => {
    console.log('');
    if (feil === 0) {
        console.log(`Alle ${kjort} sjekker gikk gjennom.`);
    } else {
        console.error(`${feil} av ${kjort} sjekker FEILET.`);
        process.exit(1);
    }
});
