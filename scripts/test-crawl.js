/**
 * Gjennomgang av hele appen, slik brukerne ser den.
 *
 * `test-tilgang` og `test-sikkerhet` tester regler og angrep, side for side.
 * Denne tester det ingen av dem gjør: at HVER side en rolle kan nå, faktisk
 * virker. Den logger inn som hver rolle (og som master-admin), følger hver
 * lenke den finner på sidene, og feiler på:
 *
 *   - feilsider (5xx) — det brukeren opplever som «Det oppsto en uventet feil»
 *   - døde lenker (404)
 *   - lenker rollen får se, men ikke åpne (403, eller sendt til innlogging)
 *   - sider der <html lang> ikke er brukerens språk
 *   - feil i serverloggen mens den går (også de som ikke gir en feilside)
 *
 * Admin går i tillegg gjennom alt på alle åtte språk: en tekst som mangler i
 * én språkfil, eller en mal som bare virker på norsk, gir feilside der.
 *
 * Kjøres med: npm run test-crawl. Starter sin egen server på en ledig port og
 * lager sin egen organisasjon (`zz-crawl-`), som slettes til slutt. Følger
 * bare lenker (GET); skjemaer og knapper er de andre testenes jobb. Hopper
 * over «Logg ut», og PDF-en sjekkes én gang for seg (den starter en nettleser).
 */

require('dotenv').config();
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const meetingsRepo = require('../src/repos/meetings');
const staffingRepo = require('../src/repos/staffingRoles');
const henvendelserRepo = require('../src/repos/henvendelser');
const designRepo = require('../src/repos/design');
const matRepo = require('../src/repos/mat');
const sangerRepo = require('../src/repos/sanger');
const samtalerRepo = require('../src/repos/samtaler');
const besokRepo = require('../src/repos/besokstall');
const malerRepo = require('../src/repos/kjoreplanMaler');
const serierRepo = require('../src/repos/moteserier');
const { iDag } = require('../src/helpers');
const { leggTilDager } = require('../src/moteserie');
const { MODULER } = require('../src/moduler');

const PREFIKS = 'zz-crawl-';
const PASSORD = 'Testpassord123!';
const SPRAK = ['nb', 'en', 'da', 'sv', 'de', 'es', 'pl', 'uk'];

// Samme lenke med ulike tall/verdier er samme side: /mote/12 og /mote/13,
// ?maaned=2026-10 og ?maaned=2026-11. Høyst så mange av hver — ellers ville
// «neste måned» i kalenderen aldri ta slutt.
const PER_MONSTER = 3;
const MAKS_SIDER = 500;

let bestått = 0;
const feilet = [];

function sjekk(beskrivelse, faktisk, forventet) {
    const a = JSON.stringify(faktisk);
    const b = JSON.stringify(forventet);
    if (a === b) bestått++;
    else feilet.push(`${beskrivelse}\n      forventet: ${b}\n      fikk:      ${a}`);
}

/** Følger omdirigeringene på samme server. Gir siste svar, med adressen det kom fra i `endelig`. */
async function folg(okt, sti, basis) {
    let endelig = sti;
    let r = await okt.hent(endelig);
    for (let hopp = 0; hopp < 5 && r.status >= 300 && r.status < 400 && r.sted; hopp++) {
        const neste = new URL(r.sted, basis + endelig);
        if (neste.origin !== basis) break;
        endelig = neste.pathname + neste.search;
        r = await okt.hent(endelig);
    }
    return Object.assign(r, { endelig });
}

function lagOkt(basis) {
    const kaker = new Map();
    return {
        async hent(sti, valg = {}) {
            const headere = Object.assign({}, valg.headers);
            if (kaker.size > 0) headere.cookie = [...kaker].map(([k, v]) => `${k}=${v}`).join('; ');
            const svar = await fetch(basis + sti, { method: valg.method || 'GET', headers: headere, body: valg.body, redirect: 'manual' });
            for (const satt of svar.headers.getSetCookie ? svar.headers.getSetCookie() : []) {
                const [par] = satt.split(';');
                const skille = par.indexOf('=');
                kaker.set(par.slice(0, skille), par.slice(skille + 1));
            }
            const type = svar.headers.get('content-type') || '';
            const tekst = /text|json|xml|calendar/.test(type) ? await svar.text() : (await svar.arrayBuffer(), '');
            return { status: svar.status, type, tekst, sted: svar.headers.get('location'), csp: svar.headers.get('content-security-policy') || '' };
        },
        async post(sti, data, valg = {}) {
            return this.hent(sti, { method: 'POST', body: new URLSearchParams(data).toString(), headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, valg.headers) });
        },
    };
}

/** Lenker på en side, som stier på samme server (uten #). */
function lenkerFra(html, fraSti, basis) {
    const ut = [];
    // Ikke «lenker» inne i skript (f.eks. '<a href="' + url + '">' som bygges i JS).
    const synlig = html.replace(/<script\b[\s\S]*?<\/script>/gi, '');
    for (const m of synlig.matchAll(/<a\b[^>]*\bhref="([^"]+)"/gi)) {
        const raa = m[1].replace(/&amp;/g, '&');
        if (/^(mailto|tel|webcal|javascript|data):/i.test(raa) || raa.startsWith('#')) continue;
        let url;
        try { url = new URL(raa, basis + fraSti); } catch { continue; }
        if (url.origin !== basis) continue;
        ut.push(url.pathname + url.search);
    }
    return ut;
}

/**
 * Tilgjengelighet (v1.50), sjekket i HTML-en slik serveren sender den:
 * én <main>, hopp-lenke der det er meny, unike id-er (ellers peker en <label
 * for> til feil felt), ledetekst på alle felt, navn på alle knapper, lenker og
 * <summary>, og alt-tekst på bilder. Det som krever at siden tegnes (kontrast,
 * størrelse på trykkflater) sjekkes ikke her.
 */
function tilgjengelighetsfunn(html) {
    const ren = html.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
    const attr = (tag, navn) => { const m = new RegExp(`\\s${navn}\\s*=\\s*"([^"]*)"`, 'i').exec(tag); return m ? m[1] : null; };
    const har = (tag, navn) => new RegExp(`\\s${navn}(\\s|=|>|/)`, 'i').test(tag);
    const synligTekst = (indre) => indre.replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
        .replace(/<img\b[^>]*\salt="([^"]*)"[^>]*>/gi, ' $1 ').replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;|&#160;/g, ' ').trim();
    const navngitt = (tag, indre) => !!(synligTekst(indre || '') || (attr(tag, 'aria-label') || '').trim()
        || attr(tag, 'aria-labelledby') || (attr(tag, 'title') || '').trim());
    const kort = (tag) => tag.replace(/\s+/g, ' ').slice(0, 90);
    const funn = [];

    const antallMain = (ren.match(/<main\b/gi) || []).length;
    if (antallMain !== 1) funn.push(`${antallMain} <main>-elementer (skal være 1)`);
    const ider = [...ren.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    const dobbelt = [...new Set(ider.filter((id, i) => ider.indexOf(id) !== i))];
    if (dobbelt.length) funn.push(`samme id flere ganger: ${dobbelt.join(', ')}`);
    if (/<nav\b/i.test(ren) && !(/class="hopp-lenke"[^>]*href="#innhold"/.test(ren) && ider.includes('innhold'))) {
        funn.push('meny uten hopp-lenke til #innhold');
    }

    const forIder = new Set([...ren.matchAll(/<label\b[^>]*\sfor="([^"]+)"/gi)].map((m) => m[1]));
    const iLabel = new Set();
    for (const m of ren.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/gi)) {
        for (const k of m[1].matchAll(/<(input|select|textarea)\b[^>]*>/gi)) iLabel.add(k[0]);
    }
    for (const m of ren.matchAll(/<(input|select|textarea)\b[^>]*>/gi)) {
        const tag = m[0];
        const type = (attr(tag, 'type') || 'text').toLowerCase();
        if (m[1].toLowerCase() === 'input' && ['hidden', 'submit', 'button', 'reset', 'image'].includes(type)) continue;
        const id = attr(tag, 'id');
        if (!((id && forIder.has(id)) || iLabel.has(tag) || navngitt(tag, ''))) funn.push(`felt uten ledetekst: ${kort(tag)}`);
    }
    for (const [, navn, attrs, indre] of ren.matchAll(/<(button|summary)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
        const tag = `<${navn}${attrs}>`;
        // `hidden`: verken synlig eller lest opp før skriptet viser den (og fyller inn teksten).
        if (!har(tag, 'hidden') && !navngitt(tag, indre)) funn.push(`${navn} uten navn: ${kort(tag)}`);
    }
    for (const [, attrs, indre] of ren.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
        const tag = `<a${attrs}>`;
        if (har(tag, 'href') && !navngitt(tag, indre)) funn.push(`lenke uten navn: ${kort(tag)}`);
    }
    for (const [tag] of ren.matchAll(/<img\b[^>]*>/gi)) {
        if (!har(tag, 'alt')) funn.push(`bilde uten alt: ${kort(tag)}`);
    }
    // aria-label på et element uten rolle (span/div) leses ikke opp av de fleste
    // skjermlesere. Et symbol som «?» eller «⚠» trenger role="img" (eller skjult tekst).
    for (const [tag] of ren.matchAll(/<(span|div)\b[^>]*\saria-label="[^"]*"[^>]*>/gi)) {
        if (!har(tag, 'role')) funn.push(`aria-label uten rolle: ${kort(tag)}`);
    }
    // `<%= x ? 'aria-current="page"' : '' %>` escaper sitattegnene, og nettleseren
    // leser verdien som «"page"» MED sitattegn — ugyldig for skjermleseren, og en
    // id som ikke finnes for getElementById. Attributter skrives med `<% if %>`.
    for (const [treff] of ren.matchAll(/\s[a-z][\w-]*=&#34;[^\s>]*/gi)) {
        funn.push(`attributt med escapede sitattegn: ${kort(treff.trim())}`);
    }
    return funn;
}

/**
 * Lagt på hjemskjermen (iPhone) eller installert fra Chrome/Edge har appen verken tilbakeknapp eller adressefelt
 * (v1.71.1). To ting gjør at man blir stående fast:
 *  - en side uten meny og uten en lenke tilbake (←)
 *  - en lenke til en fil på vår egen adresse (PDF, kalender, EasyWorship, vedlegg, eksport) som åpnes i selve
 *    app-vinduet. Med target="_blank" åpnes den i et eget vindu med «Ferdig»-knapp.
 */
const FIL_LENKE = /\.(pdf|ewsx|csv|zip|ics)(\?|$)|\/vedlegg\/\d|\/bilde\/|\/fil\/\d|\/filer\/\d/i;
function navigasjonsfunn(html, basis, sti) {
    const ren = html.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
    const funn = [];
    const harMeny = /class="[^"]*\b(admin-nav|mote-nav|bunnmeny)\b/.test(ren);
    // En lenke med ← foran, eller en lukkeknapp merket `data-tilbake` (✕ på live, styring og notestativ).
    const harTilbake = /<a\b[^>]*>\s*(?:<[^>]+>\s*)*←/.test(ren) || /<a\b[^>]*\sdata-tilbake[\s>=]/.test(ren);
    // /master er startsiden i master-panelet: der er det ikke noe å gå tilbake til.
    // Gjestesiden (v1.109) er heller ingen del av appen: gjesten har ingenting å gå tilbake til.
    if (!harMeny && !harTilbake && sti !== '/master' && !/^\/t\/[^/]+\/gjest\/[^/]+$/.test(sti.split('?')[0])) {
        funn.push('ingen meny og ingen lenke tilbake (← eller data-tilbake)');
    }
    for (const m of ren.matchAll(/<a\b([^>]*)\bhref="([^"]+)"([^>]*)>/gi)) {
        const raa = m[2].replace(/&amp;/g, '&');
        if (/^(mailto|tel|webcal|javascript|data):/i.test(raa) || raa.startsWith('#')) continue;
        let url;
        try { url = new URL(raa, basis + sti); } catch { continue; }
        if (url.origin !== basis || !FIL_LENKE.test(url.pathname + url.search)) continue;
        if (!/\btarget="_blank"/.test(m[1] + m[3])) funn.push(`fil åpnes i app-vinduet: ${url.pathname.replace(/^\/t\/[^/]+/, '').replace(/\d+/g, ':n')}`);
    }
    return [...new Set(funn)];
}

/**
 * Skriptene og sikkerhetsreglene (v1.72): CSP-en tillater bare skript fra appen og innebygde skript med sidens
 * engangskode. Hver side må derfor ha en kode i hodet som er ny for hver forespørsel, ikke `unsafe-inline`, alle
 * innebygde `<script>` med akkurat den koden, og ingen onclick/onsubmit/onerror og lignende i attributtene, som
 * nettleseren ellers stille ville latt være å kjøre.
 */
function skriptfunn(html, csp) {
    const funn = [];
    const skript = (/(?:^|;)\s*script-src ([^;]*)/.exec(csp) || [])[1] || '';
    const nonce = (/'nonce-([^']+)'/.exec(skript) || [])[1];
    if (!nonce) funn.push('ingen engangskode i CSP-en');
    if (/unsafe-inline/.test(skript)) funn.push("script-src tillater 'unsafe-inline'");
    for (const m of html.matchAll(/<script\b([^>]*)>/gi)) {
        if (/\bsrc=/.test(m[1])) continue;
        const kode = (/\bnonce="([^"]*)"/.exec(m[1]) || [])[1];
        if (!nonce || kode !== nonce) funn.push(`innebygd skript uten sidens engangskode: <script${m[1].slice(0, 40)}>`);
    }
    const uten = html.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
    for (const m of uten.matchAll(/<[a-z][^>]*?\s(on[a-z]+)=/gi)) funn.push(`${m[1]}= i en attributt (kjøres ikke)`);
    return [...new Set(funn)];
}

function monster(sti) {
    const u = new URL(sti, 'http://x');
    const nokler = [...u.searchParams.keys()].sort().join('&');
    return u.pathname.replace(/\/\d+(?=\/|$)/g, '/:n').replace(/\/[A-Za-z0-9_-]{20,}(?=\/|$)/g, '/:nokkel') + (nokler ? '?' + nokler : '');
}

// .zip: utleveringen (master-admin) — testet for seg i test-sikkerhet, og er ingen side.
const HOPP_OVER = [/\/logg-ut$/, /\.pdf$/, /\.zip$/, /\.(css|js|png|jpe?g|svg|ico|webmanifest|woff2?)$/, /^\/uploads\//];

/**
 * Følger lenker fra `start`. `innenfor` avgjør hvilke stier som hører til
 * gjennomgangen (tenantens sider, eller /master). `prov` er lenker UT av gjennomgangen som
 * skal virke, men ikke følges videre: «Gå til admin» fra /master til hver organisasjon.
 */
async function gjennomga(okt, start, { rolle, sprak, innenfor, basis, prov }) {
    // Flere startsider: søkeresultater er sider ingen lenke fører til (skjemaet
    // sender dem), men lenkene I dem skal også holde.
    const starter = Array.isArray(start) ? start : [start];
    const ko = starter.map((s) => [s, '(start)']);
    const sett = new Set(starter);
    const perMonster = new Map();
    const utenfor = new Map();
    const funn = { feilside: [], dod: [], nektet: [], innlogging: [], lang: [], tilgjengelighet: new Map(), navigasjon: new Map(), skript: new Map() };
    const engangskoder = new Set();
    let besokt = 0;
    while (ko.length > 0 && besokt < MAKS_SIDER) {
        const [sti, fra] = ko.shift();
        besokt++;
        let r = await okt.hent(sti);
        let endelig = sti;
        for (let hopp = 0; hopp < 5 && r.status >= 300 && r.status < 400 && r.sted; hopp++) {
            const neste = new URL(r.sted, basis + endelig);
            if (neste.origin !== basis) break;
            endelig = neste.pathname + neste.search;
            if (/\/logg-inn$|^\/master$/.test(neste.pathname) && !/^\/master/.test(starter[0])) {
                funn.innlogging.push(`${sti} (fra ${fra})`);
                break;
            }
            r = await okt.hent(endelig);
        }
        if (r.status >= 500) funn.feilside.push(`${r.status} ${sti} (fra ${fra})`);
        else if (r.status === 404) funn.dod.push(`${sti} (fra ${fra})`);
        else if (r.status === 403) funn.nektet.push(`${sti} (fra ${fra})`);
        if (r.status !== 200 || !/text\/html/.test(r.type)) continue;

        const lang = (r.tekst.match(/<html[^>]*\blang="([^"]*)"/i) || [])[1];
        if (lang !== undefined && lang !== sprak) funn.lang.push(`${sti}: lang="${lang}"`);
        for (const f of tilgjengelighetsfunn(r.tekst)) {
            if (!funn.tilgjengelighet.has(f)) funn.tilgjengelighet.set(f, monster(endelig));
        }
        for (const f of navigasjonsfunn(r.tekst, basis, endelig)) {
            const nokkel = `${monster(endelig)}: ${f}`;
            if (!funn.navigasjon.has(nokkel)) funn.navigasjon.set(nokkel, true);
        }
        for (const f of skriptfunn(r.tekst, r.csp)) {
            const nokkel = `${monster(endelig)}: ${f}`;
            if (!funn.skript.has(nokkel)) funn.skript.set(nokkel, true);
        }
        const kode = (/'nonce-([^']+)'/.exec(r.csp) || [])[1];
        if (kode && engangskoder.has(kode)) funn.skript.set(`${monster(endelig)}: samme engangskode som en annen side`, true);
        if (kode) engangskoder.add(kode);

        for (const lenke of lenkerFra(r.tekst, endelig, basis)) {
            if (prov && prov(lenke) && !utenfor.has(lenke)) utenfor.set(lenke, endelig);
            if (sett.has(lenke) || !innenfor(lenke) || HOPP_OVER.some((re) => re.test(new URL(lenke, 'http://x').pathname))) continue;
            const m = monster(lenke);
            if ((perMonster.get(m) || 0) >= PER_MONSTER) continue;
            perMonster.set(m, (perMonster.get(m) || 0) + 1);
            sett.add(lenke);
            ko.push([lenke, endelig]);
        }
    }
    for (const [lenke, fra] of utenfor) {
        const r = await folg(okt, lenke, basis);
        if (r.status >= 500) funn.feilside.push(`${r.status} ${lenke} (fra ${fra})`);
        else if (r.status !== 200) funn.dod.push(`${r.status} ${lenke} (fra ${fra})`);
    }
    const navn = `${rolle}${sprak !== 'nb' ? ` (${sprak})` : ''}`;
    console.log(`  ${navn.padEnd(24)} ${String(besokt).padStart(4)} sider, ${perMonster.size} ulike`);
    // CRAWL_VIS=1 viser hvilke sider som ble nådd — for å se hva gjennomgangen dekker.
    if (process.env.CRAWL_VIS) console.log([...perMonster.keys()].sort().map((m) => '      ' + m.replace(/^\/t\/[^/]+/, '')).join('\n'));
    sjekk(`${navn}: ingen feilsider`, funn.feilside, []);
    sjekk(`${navn}: ingen døde lenker`, funn.dod, []);
    sjekk(`${navn}: ingen lenker rollen ikke får åpne (403)`, funn.nektet, []);
    sjekk(`${navn}: ingen lenker som sender til innlogging`, funn.innlogging, []);
    sjekk(`${navn}: <html lang> er brukerens språk`, funn.lang, []);
    sjekk(`${navn}: ingen blindvei som installert app (vei tilbake, filer i eget vindu)`,
        [...funn.navigasjon.keys()].map((k) => k.replace(/^\/t\/[^/]+/, '')).slice(0, 40), []);
    sjekk(`${navn}: skript bare med sidens engangskode, og ingen onclick i attributtene`,
        [...funn.skript.keys()].map((k) => k.replace(/^\/t\/[^/]+/, '')).slice(0, 40), []);
    sjekk(`${navn}: landemerker, ledetekster og navn på knapper og lenker`,
        [...funn.tilgjengelighet].slice(0, 25).map(([f, side]) => `${side}: ${f}`), []);
    return besokt;
}

// ---------- Testdata: en organisasjon med litt av alt ----------

async function lagOrganisasjon() {
    const slug = PREFIKS + Math.random().toString(36).slice(2, 8);
    const T = await tenantsRepo.opprett({ slug, navn: 'Gjennomgang', kalenderDomene: 'crawl.test', opprettetAv: null });
    const hash = bcrypt.hashSync(PASSORD, 4);

    await staffingRepo.opprett(T, 'Lyd');
    await staffingRepo.opprett(T, 'Hobby', 'sondagsskole');
    await staffingRepo.opprett(T, 'Kjøkken', null, true);
    const roller = await staffingRepo.hentAlle(T);
    const lyd = roller.find((r) => r.navn === 'Lyd').id;
    const hobby = roller.find((r) => r.navn === 'Hobby').id;
    const kjokken = roller.find((r) => r.navn === 'Kjøkken').id;

    const brukere = {};
    for (const [nokkel, rolle] of [['admin', 'admin'], ['ansatt', 'ansatt'], ['moteleder', 'moteleder'],
        ['sondagsskoleleder', 'sondagsskoleleder'], ['medlem', 'member'], ['kokk', 'member'], ['designer', 'member'], ['bestiller', 'member'], ['lovsang', 'member']]) {
        const u = await usersRepo.opprettInvitasjon(T, { navn: `Crawl ${nokkel} Æøå`, epost: `${nokkel}@${slug}.test`, rolle });
        await usersRepo.settPassordOgAktiver(u.id, hash);
        brukere[nokkel] = u.id;
    }
    await usersRepo.settDesignTilgang(T, brukere.designer, { kanBestille: false, erDesigner: true });
    await usersRepo.settDesignTilgang(T, brukere.bestiller, { kanBestille: true, erDesigner: false });
    // Lovsang (v1.106): en medlem som fyller lovsangsbolkene og bruker sangbiblioteket.
    await usersRepo.settEkstraTilganger(T, brukere.lovsang, ['lovsang']);

    const sang = await sangerRepo.opprett(T, {
        tittel: 'Blåbærsang', artist: 'Ærlig Ørn', standardToneart: 'G', standardTempoBpm: 72, standardTaktart: '4/4',
        chordproTekst: '{title: Blåbærsang}\n{start_of_verse}\n[G]Høst og [C]vår, [D]år etter [G]år\n{end_of_verse}',
    }, brukere.admin);

    await matRepo.leggTilMal(T, 'Sett på kaffe');
    await malerRepo.opprettMedPunkter(T, { navn: 'Vanlig søndag' }, [{ tittel: 'Velkommen', type: 'annet' }, { tittel: 'Tale', type: 'tale' }]);
    // Integrasjoner (v1.91): en nøkkel og en webhook med en levering som feilet og en som kom fram, så lista, webhookens side
    // og leveringene tegnes. Adressen kan ikke nås (.invalid), og ingen leveringer venter.
    const intRepo = require('../src/repos/integrasjoner');
    await intRepo.lagNokkel(T, { navn: 'Crawl-nøkkel', omfang: ['moter', 'personer'], lagetAv: brukere.admin });
    const crawlHook = await intRepo.lagWebhook(T, { navn: 'Crawl-webhook', url: 'https://hooks.crawl.invalid/x', vert: 'hooks.crawl.invalid', hendelser: ['mote.opprettet'] });
    await pool.query(
        `INSERT INTO webhook_leveringer (webhook_id, hendelse_id, type, innhold, status, forsok, http_status, feilkode, sist_forsok)
         VALUES (?, 'a', 'mote.opprettet', '{}', 'feilet', 7, 500, 'status', NOW()), (?, 'b', 'ping', '{}', 'levert', 1, 200, NULL, NOW())`,
        [crawlHook.id, crawlHook.id]);
    const kategori = await besokRepo.opprettKategori(T, 'Voksne');
    // Egen logo, så også bildene sjekkes (alt-tekst) — uten logo tegnes ingen <img>.
    await tenantsRepo.lagreMerkevare(T, { logoUrl: '/ikon-192.png', logoUrlNegativ: '/ikon-192.png', fargePrimaer: '', fargeAksent: '' });

    const idag = iDag();
    const kommende = await meetingsRepo.opprett(T, { dato: leggTilDager(idag, 7), tid: '11:00', tittel: 'Gudstjeneste æøå', notat: 'Nattverd @Crawl medlem' });
    await meetingsRepo.leggTilPunkter(T, kommende, [
        { tittel: 'Blåbærsang', type: 'sang', sangId: sang },
        { tittel: 'Tale om håp', type: 'tale', varighetMin: 20 },
    ]);
    // En lovsangsbolk med en sang inni (v1.106): bolken, siden for den og forsidens liste tegnes.
    await meetingsRepo.leggTilPunkter(T, kommende, [
        { tittel: 'Lovsang æøå', type: 'bolk', varighetMin: 15, lovsangFyller: true },
        { tittel: 'Blåbærsang i bolken', type: 'sang', sangId: sang, varighetMin: 5, forelderIndeks: 0 },
    ]);
    // Øvelse og bilder: ellers tegnes aldri feltene og bildene, og ingen sjekk kunne feilet på dem.
    await meetingsRepo.settOvelse(T, kommende, { dato: leggTilDager(idag, 6), tid: '18:00' });
    await meetingsRepo.leggTilPunkter(T, kommende, [
        { tittel: 'Lydsjekk', type: 'annet', varighetMin: 20, erOvelse: true },
        { tittel: 'Blåbærsang på øvelse', type: 'sang', sangId: sang, erOvelse: true },
    ]);
    await staffingRepo.opprettForMote(T, kommende, 'Kamera');
    // En intercomkanal på møtet med en rolle (v1.93): ellers tegnes aldri skjemaet for kanalen og rollene på redigeringssiden.
    const icRepo = require('../src/repos/intercom');
    const moteKanal = await icRepo.opprettMoteKanal(T, kommende, 'Kamera/TV');
    await icRepo.lagreMoteKanal(T, kommende, moteKanal, { navn: 'Kamera/TV', rolleIder: [lyd] });
    await meetingsRepo.settPlanbilde(T, kommende, 'toppbilde', 'a.png');
    await tenantsRepo.settPlanbilde(T, 'logo', 'b.png');
    // Gjester (v1.109): en gjest på møtet (delen under Personer tegnes) og lenken til gjestene, så crawleren når gjestesiden
    // fra møtesiden. Forrige søndags lenke er utløpt (teksten for det tegnes, og siden gir 410).
    const gjest = (await usersRepo.opprettGjest(T, 'Crawl Gjest æøå')).id;
    await meetingsRepo.settTildelinger(T, kommende, [
        { roleId: lyd, userId: brukere.medlem }, { roleId: kjokken, userId: brukere.kokk }, { roleId: hobby, userId: brukere.sondagsskoleleder },
        { roleId: lyd, userId: gjest },
    ]);
    await meetingsRepo.settGjestNokkel(T, kommende, require('../src/gjestelenke').lagNokkel());
    await matRepo.kopierMalTilMote(T, kommende);
    // Møtet er «i gang»: ellers tegnes aldri styringens aktive rad (og id-en den
    // ruller til), og en feil i den kunne ikke fanges (1.51).
    await meetingsRepo.settAktivtPunkt(T, kommende, (await meetingsRepo.finn(T, kommende)).kjoreplan[0].id);

    const tidligere = await meetingsRepo.opprett(T, { dato: leggTilDager(idag, -7), tid: '11:00', tittel: 'Forrige søndag', notat: '' });
    await meetingsRepo.settTildelinger(T, tidligere, [{ roleId: lyd, userId: brukere.medlem }]);
    await meetingsRepo.settGjestNokkel(T, tidligere, require('../src/gjestelenke').lagNokkel());
    await besokRepo.settForMote(T, tidligere, { [kategori]: '42' }, brukere.admin);

    const serie = await serierRepo.opprett(T, {
        tittel: 'Bønnemøte', tid: '19:00', notat: '', monster: 'uke', intervall: 1, ukeIMaaned: null,
        ukedag: new Date(leggTilDager(idag, 3) + 'T12:00:00Z').getUTCDay(), startDato: leggTilDager(idag, 3), sluttDato: null,
    }, brukere.admin);
    await serierRepo.fyllFram(T, serie);

    await designRepo.opprett(T, { bestiltAv: brukere.bestiller, meetingId: kommende, type: 'plakat', tittel: 'Plakat til høsttakkefest', beskrivelse: 'Gjerne oransje', frist: '' });

    const samtale = await samtalerRepo.finnEllerOpprettDirekte(T, brukere.medlem, brukere.admin);
    await samtalerRepo.send(T, samtale, brukere.medlem, 'Hei! Kan jeg bytte søndag?');

    // En rolle fjernet fra ett møte: ellers tegnes aldri streken i matrisen og «Legg tilbake» (v1.69).
    const [[serieMote]] = await pool.query('SELECT id FROM meetings WHERE serie_id = ? ORDER BY dato LIMIT 1', [serie]);
    await staffingRepo.fjernFraMote(T, serieMote.id, lyd);
    // Oversikten (v1.110): et utkast og en invitasjon som ikke er tatt i bruk, så kortene har linjer med lenker (bemanningen og
    // møtene uten kjøreplan har det fra før). Uten dem ville ingen lenke i linjene blitt fulgt.
    await pool.query('UPDATE meetings SET plan_publisert = FALSE WHERE id = ?', [serieMote.id]);
    await usersRepo.opprettInvitasjon(T, { navn: 'Crawl invitert', epost: `invitert@${slug}.test`, rolle: 'member' });

    // Innboksen (v1.70): en feilmelding og et kontaktskjema, så samtalesidene nås. Et svar som ikke gikk ut: «Send på nytt».
    const feilmelding = await henvendelserRepo.opprettFeil(T, { id: brukere.medlem, navn: 'Medlem', epost: 'medlem@zz-crawl.test', rolle: 'member' },
        { tekst: 'Knappen virker ikke på mobil æøå', side: `/t/${slug}/`, nettleser: 'Testleser', versjon: '1', sprak: 'nb' });
    const svarMelding = await henvendelserRepo.fraMsp(feilmelding, 'Takk, vi ser på det.');
    await henvendelserRepo.settEpostStatus(feilmelding, svarMelding, 'feilet');
    await henvendelserRepo.opprettKontakt({ navn: 'Kari Kontakt', kirke: 'Testkirken', epost: 'kari@zz-crawl.test', telefon: '12345678', storrelse: 'Under 25', melding: 'Hei, vi vil se en demo.' }, 'nb');

    return { T, slug, brukere, kommende };
}

async function ryddBort() {
    await pool.query("DELETE FROM henvendelser WHERE epost LIKE '%@zz-crawl.test'");
    const [rader] = await pool.query('SELECT id FROM tenants WHERE slug LIKE ?', [PREFIKS + '%']);
    // Feilloggens rader fra testorganisasjonene: på organisasjon (før den slettes og
    // blir NULL), på sti, eller på «(org <id>)» i meldingen — det siste fanger også
    // rader som ble lagret uten forespørsel.
    for (const r of rader) {
        await pool.query('DELETE FROM feillogg WHERE siste_tenant_id = ? OR melding LIKE ?', [r.id, `%(org ${r.id})%`]);
    }
    for (const r of rader) await pool.query('DELETE FROM tenants WHERE id = ?', [r.id]);
    await pool.query('DELETE FROM master_admins WHERE epost LIKE ?', [PREFIKS + '%']);
    await pool.query('DELETE FROM feillogg WHERE sti LIKE ? OR melding LIKE ?', [`/t/${PREFIKS}%`, `%${PREFIKS}%`]);
    // Testpersonenes kontoer (v1.64), nå uten rader: bare ved id, og bare de uten rader.
    const [kontoer] = await pool.query('SELECT id FROM kontoer WHERE epost LIKE ?', [`%${PREFIKS}%`]);
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
    return rader.length;
}

async function ledigPort() {
    return new Promise((los) => {
        const s = net.createServer();
        s.listen(0, () => { const p = s.address().port; s.close(() => los(p)); });
    });
}

async function ventPaaServer(basis) {
    for (let i = 0; i < 60; i++) {
        try { if ((await fetch(basis + '/', { redirect: 'manual' })).status) return true; } catch { /* ikke oppe ennå */ }
        await new Promise((r) => setTimeout(r, 250));
    }
    return false;
}

/**
 * Mørk modus (v1.55): kontrasten regnes ut fra style.css selv — variablene i :root
 * (lys), i :root[data-tema="mork"] (mørk), med color-mix løst opp. Mørk modus lager
 * overskrift- og lenkefargen som en tone av organisasjonens EGEN farge, så de prøves
 * med flere merkefarger enn standardgrønt. Siden tegnes ikke her; det er
 * fargeparene appen er bygget av som sjekkes.
 */
function fargesjekk() {
    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
    const blokk = (start) => {
        const i = css.indexOf(start);
        if (i < 0) return '';
        const a = css.indexOf('{', i);
        for (let j = a, d = 0; j < css.length; j++) {
            if (css[j] === '{') d++;
            if (css[j] === '}' && --d === 0) return css.slice(a + 1, j);
        }
        return '';
    };
    const variabler = (tekst) => Object.fromEntries([...tekst.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
    const lys = variabler(blokk(':root {'));
    const mork = variabler(blokk(':root[data-tema="mork"] {'));
    const auto = variabler(blokk(':root:not([data-tema="lys"]) {'));
    const utskrift = variabler(blokk(':root, :root[data-tema] {'));

    const hex = (h) => {
        h = h.replace('#', '');
        if (h.length === 3) h = h.split('').map((c) => c + c).join('');
        return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    };
    const los = (verdi, kart, dybde = 0) => {
        if (dybde > 10) throw new Error('sirkulær variabel: ' + verdi);
        const v = String(verdi).trim();
        let m;
        if ((m = v.match(/^var\(--([\w-]+)\)$/))) return los(kart[m[1]], kart, dybde + 1);
        if ((m = v.match(/^color-mix\(in srgb,\s*(.+?)\s+(\d+)%,\s*(.+)\)$/))) {
            const a = los(m[1], kart, dybde + 1);
            const b = los(m[3], kart, dybde + 1);
            return a.map((x, i) => x * (m[2] / 100) + b[i] * (1 - m[2] / 100));
        }
        if (/^#[0-9a-f]{3,6}$/i.test(v)) return hex(v);
        throw new Error('kan ikke tolke fargen «' + v + '»');
    };
    const lum = (rgb) => {
        const [r, g, b] = rgb.map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const kontrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    // [tekst, bakgrunn] — det appen faktisk setter sammen (se reglene i style.css).
    const PAR = [
        ['tekst', 'papir'], ['tekst', 'flate'], ['tekst-lys', 'flate'], ['tekst-lys', 'papir'], ['tekst-lys', 'papir-mork'],
        ['overskrift', 'flate'], ['overskrift', 'papir-mork'], ['lenke', 'flate'], ['lenke', 'papir'],
        ['varsel-tekst', 'flate'], ['lampe-mork', 'flate'],
        ['ok-tekst', 'ok-bg'], ['feil-tekst', 'feil-bg'], ['info-tekst', 'info-bg'],
    ];
    const FASTE = [['#fff', 'grantre'], ['#fff', 'varsel'], ['#2b1c04', 'lampe'], ['#2b1c04', 'lampe-lys']];
    const svake = (kart, navn) => [...PAR.map(([f, b]) => [`var(--${f})`, `var(--${b})`]), ...FASTE.map(([f, b]) => [f, `var(--${b})`])]
        .map(([f, b]) => [f, b, kontrast(los(f, kart), los(b, kart))])
        .filter(([, , k]) => k < 4.5)
        .map(([f, b, k]) => `${navn}: ${f} på ${b} = ${k.toFixed(2)}`);

    console.log('\nMørk modus');
    sjekk('fargene er definert: lys, mørk, automatisk og utskrift', [Object.keys(lys).length > 10, Object.keys(mork).length > 10,
        Object.keys(auto).length, Object.keys(utskrift).length > 10], [true, true, Object.keys(mork).length, true]);
    sjekk('kontrast minst 4,5:1 for tekstparene i lys modus', svake(lys, 'lys'), []);
    // Merkefargene til organisasjonene kan være hva som helst — mørk modus skal tåle dem.
    const merker = [lys.grantre, '#1d4ed8', '#7c2d12', '#6b21a8', '#0f766e'];
    sjekk('kontrast minst 4,5:1 i mørk modus, også med andre merkefarger enn grønt',
        merker.flatMap((merke) => svake({ ...lys, ...mork, grantre: merke }, `mørk ${merke}`)).filter((f) => !/#fff på var\(--grantre\)/.test(f) || f.includes(lys.grantre)), []);
    sjekk('automatisk mørk (telefonens innstilling) og valgt mørk har nøyaktig de samme fargene',
        Object.keys({ ...mork, ...auto }).filter((k) => mork[k] !== auto[k]), []);
    sjekk('utskrift setter tilbake hver farge mørk modus endrer, til den lyse verdien',
        Object.keys(mork).filter((k) => utskrift[k] !== lys[k]), []);
    // Linjene mellom rader (v1.88): --papir-mork som linje var 1,07:1 mot kortet i mørk modus, altså usynlig.
    const linjer = (kart, navn, minst) => ['flate', 'papir'].map((b) => [b, kontrast(los('var(--skille)', kart), los(`var(--${b})`, kart))])
        .filter(([, k]) => k < minst).map(([b, k]) => `${navn}: --skille på --${b} = ${k.toFixed(2)}`);
    sjekk('skillelinjene synes mot kortet og bakgrunnen: minst 1,1:1 i lys modus og 1,5:1 i mørk',
        [...linjer(lys, 'lys', 1.1), ...merker.flatMap((merke) => linjer({ ...lys, ...mork, grantre: merke }, `mørk ${merke}`, 1.5))], []);
    sjekk('ingen linje tegnes med --papir-mork (en flatefarge, usynlig som linje i mørk modus): bruk --skille',
        [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(border[\w-]*|outline)\s*:[^;{}]*var\(--papir-mork\)/g)].map((m) => m[0].slice(0, 60)), []);
    // Lys live-modus lånte --papir/--tekst og ble mørk da appen var mørk (funnet i 1.55).
    const liveLys = variabler(blokk('.live-bakgrunn.live-lys {'));
    sjekk('lys live-modus bruker ingen app-farger som mørk modus bytter',
        Object.entries(liveLys).filter(([, v]) => [...v.matchAll(/var\(--([\w-]+)\)/g)].some((m) => m[1] in mork)).map(([k]) => k), []);
    // Live-variablene finnes bare inni live-sidene (.live-bakgrunn). En regel for rene
    // ELEMENTER (input, select, textarea, a …) gjelder hele appen, og der er de udefinert:
    // skjemafeltene brukte var(--live-tekst) og var gjennomsiktige ellers (funnet i 1.55).
    const globaleMedLive = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(([, velger, kropp]) => /var\(--live-/.test(kropp) && velger.split(',').every((v) => !/[.#]/.test(v)))
        .map(([, velger]) => velger.trim().replace(/\s+/g, ' ').slice(0, 60));
    sjekk('ingen regel for hele appen (rene elementer som input/select) bruker live-variabler', globaleMedLive, []);
}

/**
 * Skriftene (v1.90) ligger i public/fonter. Før ble de hentet fra Google Fonts, og da fikk Google IP-adressen til
 * alle som åpnet en side: personvernerklæringen sier nå at ingen andre enn vi og Cloudflare ser besøket. Her
 * sjekkes at ingen mal og ikke noe stilark henter et stilark eller en skrift fra en fremmed vert, og at hver
 * skriftfil reglene peker på, finnes (en adresse som ikke finnes, gir bare systemskrift, uten feil).
 */
function skriftsjekk() {
    const rot = path.join(__dirname, '..');
    const filerI = (mappe, endelse) => fs.readdirSync(path.join(rot, mappe), { recursive: true })
        .filter((f) => String(f).endsWith(endelse)).map((f) => path.join(mappe, String(f)));
    const kilder = [...filerI('views', '.ejs'), ...filerI('public', '.css')];
    const fremmede = [];
    const mangler = [];
    const familier = new Set();
    let antall = 0;
    for (const fil of kilder) {
        const tekst = fs.readFileSync(path.join(rot, fil), 'utf8');
        if (/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(tekst)
            || /@import\s+(url\()?\s*['"]?(https?:)?\/\//i.test(tekst)
            || /<link\b[^>]*rel=["']?(stylesheet|preconnect|preload)[^>]*href=["']?(https?:)?\/\//i.test(tekst)
            || /<link\b[^>]*href=["']?(https?:)?\/\/[^>]*rel=["']?(stylesheet|preconnect|preload)/i.test(tekst)
            || /url\(\s*['"]?(https?:)?\/\/[^)]*\.(woff2?|ttf|otf)/i.test(tekst)) fremmede.push(fil);
        for (const regel of tekst.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
            const familie = (regel[1].match(/font-family:\s*['"]?([^;'"]+)/) || [])[1];
            for (const m of regel[1].matchAll(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/g)) {
                antall++;
                familier.add(familie);
                if (!/^\/fonter\/[a-z0-9-]+-v\d+\.woff2$/.test(m[1]) || !fs.existsSync(path.join(rot, 'public', m[1]))) mangler.push(`${fil}: ${m[1]}`);
            }
        }
    }
    sjekk('ingen mal og ikke noe stilark henter stiler eller skrifter fra en fremmed vert (Google Fonts)', fremmede, []);
    sjekk('hver skriftfil reglene peker på, ligger i public/fonter med versjonen i navnet', [mangler, antall > 0], [[], true]);
    sjekk('...og appens tre skrifter har regler', [...familier].sort(), ['Fraunces', 'Inter', 'Work Sans']);
    const lisenser = fs.readdirSync(path.join(rot, 'public', 'fonter')).filter((f) => /^OFL-.*\.txt$/.test(f));
    sjekk('...med lisensen (SIL OFL) ved siden av filene', lisenser.sort(), ['OFL-fraunces.txt', 'OFL-inter.txt', 'OFL-worksans.txt']);
}

async function kjor(basis, org, serverlogg) {
    fargesjekk();
    skriftsjekk();

    const B = `/t/${org.slug}`;
    const iOrg = (sti) => sti.startsWith(B + '/') || sti === B;
    // Forsiden, og søk som treffer møter, personer og sanger i testdataene.
    const starter = [B + '/', ...['Blåbær', 'Crawl', 'æøå', 'mai'].map((q) => `${B}/sok?q=${encodeURIComponent(q)}`)];
    const logginn = async (nokkel) => {
        const o = lagOkt(basis);
        await o.post(B + '/logg-inn', { epost: `${nokkel}@${org.slug}.test`, passord: PASSORD });
        return o;
    };

    console.log('\nHver rolle, på norsk');
    for (const rolle of ['admin', 'ansatt', 'moteleder', 'sondagsskoleleder', 'medlem', 'kokk', 'designer', 'bestiller', 'lovsang']) {
        const antall = await gjennomga(await logginn(rolle), starter, { rolle, sprak: 'nb', innenfor: iOrg, basis });
        sjekk(`${rolle}: gjennomgangen kom forbi forsiden`, antall > 10, true);
    }

    console.log('\nAdmin på alle språk');
    for (const sprak of SPRAK.filter((s) => s !== 'nb')) {
        await usersRepo.settSprak(org.T, org.brukere.admin, sprak);
        await gjennomga(await logginn('admin'), starter, { rolle: 'admin', sprak, innenfor: iOrg, basis });
    }
    await usersRepo.settSprak(org.T, org.brukere.admin, 'nb');

    // Mørk modus valgt (v1.55): hver side tegnes fortsatt, med data-tema og color-scheme.
    const utenValg = (await (await logginn('admin')).hent(B + '/')).tekst;
    sjekk('uten eget valg: ingen data-tema, color-scheme følger telefonen, og logoen er en <picture> med den negative for mørk',
        [/<html[^>]*data-tema/.test(utenValg), utenValg.includes('name="color-scheme" content="light dark"'), /<picture><source srcset="[^"]+" media="\(prefers-color-scheme: dark\)">/.test(utenValg)],
        [false, true, true]);
    await usersRepo.settTema(org.T, org.brukere.admin, 'mork');
    const morkOkt = await logginn('admin');
    await gjennomga(morkOkt, starter, { rolle: 'admin (mørk)', sprak: 'nb', innenfor: iOrg, basis });
    const morkSide = (await morkOkt.hent(B + '/')).tekst;
    sjekk('valgt mørk: <html data-tema="mork">, color-scheme dark, og logoen uten <picture> (valget vinner over telefonen)',
        [/<html[^>]*data-tema="mork"/.test(morkSide), morkSide.includes('name="color-scheme" content="dark"'), morkSide.includes('<picture>')], [true, true, false]);
    await usersRepo.settTema(org.T, org.brukere.admin, null);

    // Moduler (v1.63): organisasjoner med bare noen funksjoner, med de SAMME dataene som over
    // (møter med bemanning, sanger, chat, designbestillinger). En meny eller side som lenker
    // til noe som er slått av, gir 404 her — «døde lenker». Den siste har også noe skjult av
    // organisasjonen selv (nivå org).
    console.log('\nModuler: bare noen funksjoner');
    for (const [navn, masterAv, orgAv, roller] of [
        ['bare design', MODULER.filter((m) => m !== 'design'), [], ['admin', 'medlem', 'designer', 'bestiller']],
        ['bare bemanning', MODULER.filter((m) => m !== 'bemanning'), [], ['admin', 'moteleder', 'medlem']],
        ['uten bemanning', ['bemanning', 'sondagsskole', 'besok', 'mat', 'design'], ['chat'], ['admin', 'moteleder', 'medlem']],
    ]) {
        const o = await lagOrganisasjon();
        await tenantsRepo.settModulerAv(o.T, 'master', masterAv);
        if (orgAv.length) await tenantsRepo.settModulerAv(o.T, 'org', orgAv);
        const BO = `/t/${o.slug}`;
        const iO = (sti) => sti.startsWith(BO + '/') || sti === BO;
        for (const rolle of roller) {
            const okt = lagOkt(basis);
            const inn = await okt.post(BO + '/logg-inn', { epost: `${rolle}@${o.slug}.test`, passord: PASSORD });
            sjekk(`${navn}: ${rolle} havner på en side som virker etter innloggingen`, (await folg(okt, inn.sted, basis)).status, 200);
            await gjennomga(okt, [BO + '/', ...['Blåbær', 'Crawl'].map((q) => `${BO}/sok?q=${encodeURIComponent(q)}`)],
                { rolle: `${navn}: ${rolle}`, sprak: 'nb', innenfor: iO, basis });
        }
    }

    console.log('\nMaster-admin');
    const epost = `${PREFIKS}master@system.test`;
    await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)', [epost, bcrypt.hashSync(PASSORD, 4), 'Crawl Master']);
    const master = lagOkt(basis);
    await master.post('/master/logg-inn', { epost, passord: PASSORD });
    await gjennomga(master, '/master', { rolle: 'master (panel)', sprak: 'nb', innenfor: (s) => s.startsWith('/master'), prov: (s) => s.startsWith('/t/'), basis });
    await gjennomga(master, starter, { rolle: 'master (i org)', sprak: 'nb', innenfor: iOrg, basis });

    // Salgssiden og «finn organisasjonen din» (v1.57): offentlige sider, uten innlogging.
    console.log('\nSalgssiden (uinnlogget)');
    const besokende = lagOkt(basis);
    for (const [sti, sprak] of [['/?lang=en', 'en'], ['/no', 'nb'], ['/logg-inn', 'nb']]) {
        const r = await besokende.hent(sti);
        const lang = (r.tekst.match(/<html[^>]*\blang="([^"]*)"/i) || [])[1];
        sjekk(`${sti}: 200, <html lang="${sprak}">, landemerker, ledetekster og navn`, [r.status, lang, tilgjengelighetsfunn(r.tekst)], [200, sprak, []]);
        // Lenker, stilark, skript og ikoner på siden — alt på samme server skal svare.
        const filer = [...r.tekst.matchAll(/<(?:link|script)\b[^>]*\s(?:href|src)="(\/[^"/][^"]*)"/gi)].map((m) => m[1]);
        const doede = [];
        for (const mal of [...new Set([...lenkerFra(r.tekst, sti, basis), ...filer])]) {
            const svar = await besokende.hent(mal);
            if (svar.status !== 200) doede.push(`${svar.status} ${mal}`);
        }
        sjekk(`${sti}: hver lenke og fil på siden svarer`, doede, []);
    }

    // Demoen (v1.58): /demo, og så hver side i en ekte demo for alle fire rollene. En
    // lenke til en sperret side (e-post, SSO, egendomene, import) ville gitt 403 her.
    console.log('\nDemoen (hver rolle)');
    const demoOkt = lagOkt(basis);
    const demoSide = await demoOkt.hent('/demo?lang=nb');
    sjekk('/demo: 200, <html lang="nb">, landemerker, ledetekster og navn',
        [demoSide.status, (demoSide.tekst.match(/<html[^>]*\blang="([^"]*)"/i) || [])[1], tilgjengelighetsfunn(demoSide.tekst)], [200, 'nb', []]);
    const csrfI = (html) => (html.match(/name="csrf" value="([a-f0-9]+)"/) || [])[1];
    // Kanalene intercomsiden gir personen (window.INTERCOM.kanaler i partials/intercomSkript).
    const kanalerFor = (html) => (JSON.parse((/kanaler: (\[[^\n]*\]),\n/.exec(html) || [0, '[]'])[1]) || []).map((k) => k.navn);
    const laget = await demoOkt.post('/demo', { csrf: csrfI(demoSide.tekst), persona: 'admin', lang: 'nb' });
    const demoSlug = (/^\/t\/(demo-[0-9a-f]+)\/$/.exec(laget.sted || '') || [])[1];
    sjekk('demoen lages', !!demoSlug, true);
    if (demoSlug) {
        const demoMote = (await demoOkt.hent(`/t/${demoSlug}/admin`)).tekst.match(new RegExp(`/t/${demoSlug}/mote/(\\d+)`));
        sjekk('demoen viser ikke skjemaet for bilder: den kan ikke laste opp',
            [(await demoOkt.hent(`/t/${demoSlug}/mote/${demoMote[1]}/rediger`)).tekst.includes('/planbilde/'), (await demoOkt.hent(`/t/${demoSlug}/admin-merkevare`)).tekst.includes('/admin-merkevare/bilde/')], [false, false]);
        try {
            const DB = `/t/${demoSlug}`;
            const iDemo = (s) => s === DB || s.startsWith(DB + '/') || s.startsWith(DB + '?');
            for (const persona of ['admin', 'moteleder', 'musiker', 'frivillig']) {
                if (persona !== 'admin') {
                    const forside = await demoOkt.hent(DB + '/');
                    await demoOkt.post(DB + '/demo/bytt', { csrf: csrfI(forside.tekst), persona });
                }
                await gjennomga(demoOkt, [DB + '/'], { rolle: `demo: ${persona}`, sprak: 'nb', innenfor: iDemo, basis });
            }
            // Innholdet (v1.85): intercomen har tre kanaler (to bare for dem som er lagt til), og én kjøreplan er utkast.
            const [[demoOrg]] = await pool.query('SELECT id FROM tenants WHERE slug = ?', [demoSlug]);
            const [[ic]] = await pool.query("SELECT COUNT(*) AS n, SUM(tilgang = 'medlemmer') AS lukket FROM intercom_kanaler WHERE tenant_id = ?", [demoOrg.id]);
            const [[utkast]] = await pool.query('SELECT COUNT(*) AS n FROM meetings WHERE tenant_id = ? AND plan_publisert = FALSE', [demoOrg.id]);
            sjekk('demoen har intercomen (tre kanaler, to lukkede) og én kjøreplan som utkast', [Number(ic.n), Number(ic.lukket), Number(utkast.n)], [3, 2, 1]);
            // Én lovsangsbolk (v1.106) med to salmer fra biblioteket inni.
            const [demoBolker] = await pool.query(
                `SELECT b.id, b.lovsang_fyller AS lovsang, (SELECT COUNT(*) FROM kjoreplan_items c WHERE c.forelder_id = b.id AND c.sang_id IS NOT NULL) AS sanger
                   FROM kjoreplan_items b JOIN meetings m ON m.id = b.meeting_id WHERE m.tenant_id = ? AND b.type = 'bolk'`, [demoOrg.id]);
            sjekk('demoen har én lovsangsbolk med to sanger inni', demoBolker.map((b) => [!!b.lovsang, Number(b.sanger)]), [[true, 2]]);
            sjekk('...og den frivillige ser den åpne kanalen og Lyd, ikke Lys', kanalerFor((await demoOkt.hent(DB + '/intercom')).tekst), ['Produksjon', 'Lyd']);
        } finally {
            await pool.query("DELETE FROM tenants WHERE slug = ? AND slug LIKE 'demo-%'", [demoSlug]);
        }
    }

    // Salgssiden, demoen og prøvelenken på flere språk (v1.85): «Prøv som …» på engelsk ga en feilside fra 1.58 til 1.83.1,
    // og ingen test så det, for alt over er norsk.
    console.log('\nSalgssiden, demoen og prøvelenken på flere språk');
    const htmlLang = (html) => (html.match(/<html[^>]*\blang="([^"]*)"/i) || [])[1];
    for (const [sti, sprakHode, lang, status] of [
        ['/', null, 'en', 200], ['/no', null, 'nb', 200], ['/demo?lang=en', null, 'en', 200],
        ['/demo', 'de-DE,de;q=0.9', 'en', 200], ['/demo', 'nb-NO,nb;q=0.9', 'nb', 200],
        // En ukjent prøvelenke følger salgssiden: norsk når nettleseren vil ha det, ellers engelsk.
        ['/prov/' + '0'.repeat(64), 'nb-NO,nb;q=0.9', 'nb', 404], ['/prov/' + '0'.repeat(64), 'pl-PL,pl;q=0.9', 'en', 404],
    ]) {
        const svar = await lagOkt(basis).hent(sti, { headers: sprakHode ? { 'Accept-Language': sprakHode } : {} });
        sjekk(`${sti.slice(0, 20)}${sprakHode ? ' (' + sprakHode.slice(0, 5) + ')' : ''}: ${status}, <html lang="${lang}">, landemerker og ledetekster`,
            [svar.status, htmlLang(svar.tekst), tilgjengelighetsfunn(svar.tekst)], [status, lang, []]);
    }
    // Personvernerklæringen, vilkårene og databehandleravtalen (v1.90, src/juss.js): serveren har testens egne
    // dokumenter, alle publisert, så sidene og lenkene dit (salgssiden over, og bunnteksten i appen) er med her.
    console.log('\nPersonvern, vilkår og databehandleravtale');
    for (const [sti, lang] of [['/personvern', 'nb'], ['/vilkar', 'nb'], ['/databehandleravtale', 'nb'], ['/privacy', 'en'], ['/terms', 'en'], ['/dpa', 'en']]) {
        const svar = await besokende.hent(sti);
        sjekk(`${sti}: 200, <html lang="${lang}">, landemerker, en vei tilbake og ingen skript uten engangskode`,
            [svar.status, htmlLang(svar.tekst), tilgjengelighetsfunn(svar.tekst), navigasjonsfunn(svar.tekst, basis, sti), skriptfunn(svar.tekst, svar.csp)],
            [200, lang, [], [], []]);
        const filer = [...svar.tekst.matchAll(/<(?:link|script)\b[^>]*\s(?:href|src)="(\/[^"/][^"]*)"/gi)].map((m) => m[1]);
        const doede = [];
        for (const mal of [...new Set([...lenkerFra(svar.tekst, sti, basis), ...filer])]) {
            const r = await besokende.hent(mal);
            if (r.status !== 200) doede.push(`${r.status} ${mal}`);
        }
        sjekk(`${sti}: hver lenke og fil på siden svarer`, doede, []);
    }
    const lenkerTil = async (okt, sti) => [...new Set([...(await okt.hent(sti)).tekst.matchAll(/<a\b[^>]*href="(\/(?:personvern|vilkar|databehandleravtale|privacy|terms|dpa))"/g)].map((m) => m[1]))].sort();
    sjekk('salgssiden lenker til de tre dokumentene på sitt språk, og appen til personvernerklæringen',
        [await lenkerTil(besokende, '/no'), await lenkerTil(besokende, '/?lang=en'), await lenkerTil(besokende, '/logg-inn')],
        [['/databehandleravtale', '/personvern', '/vilkar'], ['/dpa', '/privacy', '/terms'], ['/personvern']]);

    // En engelsk demo i en tysk nettleser: personene får tysk, og hver side i demoen svarer på tysk.
    const enOkt = lagOkt(basis);
    const tysk = { headers: { 'Accept-Language': 'de-DE,de;q=0.9' } };
    const enSide = await enOkt.hent('/demo?lang=en', tysk);
    const enLaget = await enOkt.post('/demo', { csrf: csrfI(enSide.tekst), persona: 'musiker', lang: 'en' }, tysk);
    const enSlug = (/^\/t\/(demo-[0-9a-f]+)\/$/.exec(enLaget.sted || '') || [])[1];
    sjekk('en engelsk demo lages fra en tysk nettleser', !!enSlug, true);
    if (enSlug) {
        try {
            const DE = `/t/${enSlug}`;
            await gjennomga(enOkt, [DE + '/'], { rolle: 'demo (engelsk, tysk nettleser): musiker', sprak: 'de', innenfor: (x) => x === DE || x.startsWith(DE + '/') || x.startsWith(DE + '?'), basis });
            sjekk('...med engelske kanalnavn i intercomen', kanalerFor((await enOkt.hent(DE + '/intercom')).tekst), ['Production']);
        } finally {
            await pool.query("DELETE FROM tenants WHERE slug = ? AND slug LIKE 'demo-%'", [enSlug]);
        }
    }
    // En nettleser som sier «hva som helst» (`*`): engelsk, ikke det første i lista (dansk).
    const stjerneOkt = lagOkt(basis);
    const stjerne = { headers: { 'Accept-Language': '*' } };
    const stjerneSide = await stjerneOkt.hent('/demo?lang=en', stjerne);
    const stjerneSlug = (/^\/t\/(demo-[0-9a-f]+)\/$/.exec((await stjerneOkt.post('/demo', { csrf: csrfI(stjerneSide.tekst), persona: 'musiker', lang: 'en' }, stjerne)).sted || '') || [])[1];
    if (stjerneSlug) {
        const [[person]] = await pool.query("SELECT u.sprak FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE t.slug = ? AND u.epost = 'amalie@demo.invalid'", [stjerneSlug]);
        await pool.query("DELETE FROM tenants WHERE slug = ? AND slug LIKE 'demo-%'", [stjerneSlug]);
        sjekk('en engelsk demo fra en nettleser uten språkønske (*) får engelsk', person && person.sprak, 'en');
    } else sjekk('en engelsk demo fra en nettleser uten språkønske (*) lages', false, true);

    // Endringsloggen (v1.81): avsnittene i CHANGELOG.md vises på siden, ikke bare punktlistene.
    const { hentUtgivelser } = require('../src/endringslogg');
    const forsteAvsnitt = hentUtgivelser().flatMap((u) => u.seksjoner.flatMap((x) => x.avsnitt))[0] || '';
    const endringer = await (await logginn('medlem')).hent(`${B}/endringslogg`);
    sjekk('endringsloggen i appen viser avsnittene fra CHANGELOG.md', [endringer.status, !!forsteAvsnitt && endringer.tekst.includes(forsteAvsnitt)], [200, true]);

    console.log('\nProgram-PDF (starter en nettleser)');
    const pdf = await (await logginn('admin')).hent(`${B}/mote/${org.kommende}/program.pdf`);
    sjekk('programmet lastes ned som PDF', [pdf.status, pdf.type.split(';')[0]], [200, 'application/pdf']);
    // Lenken følges også av gjennomgangen over (for hver rolle som ser programsiden).
    const ewsx = await (await logginn('admin')).hent(`${B}/mote/${org.kommende}/easyworship.ewsx`);
    sjekk('sangene lastes ned til EasyWorship', [ewsx.status, ewsx.type], [200, 'application/octet-stream']);

    // Feil som ble logget uten å gi en feilside (fanget og svelget) er også feil.
    await new Promise((r) => setTimeout(r, 300));
    const logg = serverlogg();
    const feillinjer = logg.split('\n').filter((l) => /error|feil(et|er)?\b|klarte ikke|uventet|unhandled/i.test(l)
        && !/ADVARSEL|migrering/i.test(l));
    sjekk('serverloggen har ingen feil under gjennomgangen', feillinjer.slice(0, 10), []);
}

// Tilgjengelighetssjekken brukes også av test-kontoer (v1.64) for sider crawleren ikke når.
module.exports = { tilgjengelighetsfunn, navigasjonsfunn, skriptfunn };

if (require.main === module) (async () => {
    let kode = 0;
    let server = null;
    let logg = '';
    let jussMappe = null;
    try {
        const gamle = await ryddBort();
        if (gamle > 0) console.log(`(ryddet bort ${gamle} testorganisasjon(er) fra en tidligere kjøring)`);
        const org = await lagOrganisasjon();

        const port = await ledigPort();
        const basis = `http://127.0.0.1:${port}`;
        console.log(`(starter egen server på port ${port})`);
        jussMappe = require('./testhjelp').lagJussMappe();
        server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
            // JUSS_MAPPE (v1.90): testens egne dokumenter, alle publisert, så sidene og lenkene dit er med i gjennomgangen.
            env: Object.assign({}, process.env, { PORT: String(port), FEILLOGG_FLUSH_MS: '100', JUSS_MAPPE: jussMappe.mappe }),
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        server.stdout.on('data', (d) => { logg += d; });
        server.stderr.on('data', (d) => { logg += d; });
        if (!(await ventPaaServer(basis))) throw new Error('serveren startet ikke innen tidsfristen');
        const loggFra = logg.length; // oppstartsmeldinger teller ikke
        await kjor(basis, org, () => logg.slice(loggFra));
    } catch (feil) {
        feilet.push('Uventet feil under kjøring: ' + feil.stack);
    } finally {
        if (server) {
            // Vent til den har avsluttet: feilloggen skriver det som venter ved SIGTERM,
            // og det må være ferdig før ryddingen under.
            const ferdig = server.exitCode === null ? new Promise((r) => { server.once('exit', r); setTimeout(r, 3000); }) : null;
            server.kill();
            if (ferdig) await ferdig;
        }
        if (process.env.TEST_SERVERLOGG) fs.writeFileSync(process.env.TEST_SERVERLOGG, logg);
        const ryddet = await ryddBort();
        console.log(`\n(ryddet bort ${ryddet} testorganisasjon(er))`);
    }

    if (feilet.length === 0) {
        console.log(`\nAlle ${bestått} sjekker gikk gjennom.`);
    } else {
        console.log(`\n${bestått} gikk gjennom, ${feilet.length} FEILET:\n`);
        for (const f of feilet) console.log('  ✗ ' + f + '\n');
        kode = 1;
    }
    await pool.end();
    process.exit(kode);
})();
