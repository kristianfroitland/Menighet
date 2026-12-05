/**
 * Sikkerhetstester mot en kjørende app.
 *
 * `test-tilgang` sjekker reglene i datalaget. Denne sjekker det som bare kan
 * observeres på HTTP-nivå: hvordan serveren faktisk svarer på angrep.
 *
 * Kjøres med: npm run test-sikkerhet
 *
 * Skriptet starter sin EGEN server på en ledig port og stopper den etterpå,
 * slik at det kan kjøres uten oppsett — og uten å forstyrre en dev-server som
 * allerede står på 3000. Testdataene lever i en organisasjon med prefikset
 * `zz-sec-`, som slettes til slutt (alt kaskaderer fra `tenants`).
 *
 * Angrepene er de samme som ble kjørt for hånd under sikkerhetsgjennomgangen.
 * Poenget med å skrive dem ned er at de da fortsatt kjøres om et halvt år.
 */

require('dotenv').config();
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');
const http = require('http');
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const meetingsRepo = require('../src/repos/meetings');
const staffingRepo = require('../src/repos/staffingRoles');
const designRepo = require('../src/repos/design');
const matRepo = require('../src/repos/mat');
const { LAGRINGSROT } = require('../src/vedlegg');

const PREFIKS = 'zz-sec-';
// aaPanel mot en port ingen lytter på, med en «hemmelig» inngangssti som aldri skal
// vises for en organisasjons admin (se «aaPanel» under).
const AAPANEL_STI = PREFIKS + 'hemmelig-inngang-' + Math.random().toString(36).slice(2, 8);
const PASSORD = 'Testpassord123!';
const NOKKEL_EPOST = 'api-zz-sec-hemmelig';

let bestått = 0;
const feilet = [];

function sjekk(beskrivelse, faktisk, forventet) {
    const a = JSON.stringify(faktisk);
    const b = JSON.stringify(forventet);
    if (a === b) bestått++;
    else feilet.push(`${beskrivelse}\n      forventet: ${b}\n      fikk:      ${a}`);
}

function sjekkSant(beskrivelse, verdi) {
    sjekk(beskrivelse, Boolean(verdi), true);
}

function overskrift(t) { console.log('\n' + t); }

// ---------- Bittelite HTTP-klientlag med informasjonskapsler ----------

function lagOkt(basis) {
    const kaker = new Map();
    return {
        async hent(sti, valg = {}) {
            const headere = Object.assign({}, valg.headers);
            if (kaker.size > 0) {
                headere.cookie = [...kaker].map(([k, v]) => `${k}=${v}`).join('; ');
            }
            const svar = await fetch(basis + sti, {
                method: valg.method || 'GET',
                headers: headere,
                body: valg.body,
                redirect: 'manual',
            });
            for (const satt of svar.headers.getSetCookie ? svar.headers.getSetCookie() : []) {
                const [par] = satt.split(';');
                const skille = par.indexOf('=');
                kaker.set(par.slice(0, skille), par.slice(skille + 1));
            }
            // binaer: rå bytes (en nedlastet fil), i stedet for tekst.
            const data = valg.binaer ? Buffer.from(await svar.arrayBuffer()) : null;
            const tekst = data ? data.toString('latin1') : await svar.text();
            return { status: svar.status, headers: svar.headers, tekst, data, sted: svar.headers.get('location') };
        },
        async post(sti, data, valg = {}) {
            const kropp = data instanceof FormData ? data : new URLSearchParams(data).toString();
            const headere = data instanceof FormData
                ? {} : { 'Content-Type': 'application/x-www-form-urlencoded' };
            return this.hent(sti, { method: 'POST', body: kropp, headers: Object.assign(headere, valg.headers) });
        },
        async postJson(sti, data) {
            return this.hent(sti, {
                method: 'POST',
                body: JSON.stringify(data),
                headers: { 'Content-Type': 'application/json' },
            });
        },
        glem() { kaker.clear(); },
    };
}

/**
 * Én WebSocket-oppkobling over rå TCP (v1.102.1): statuskoden i svaret ('ingen svar' når serveren bare lukket),
 * om svaret har «Connection: close», og om serveren lukket tilkoblingen innen ett sekund. En oppkobling som får 101,
 * står åpen (`lukket: false`) og lukkes av testen.
 */
function wsOppkobling(basis, sti, frist = 3000) {
    const adresse = new URL(basis);
    return new Promise((ok) => {
        const start = Date.now();
        const s = net.connect(Number(adresse.port), adresse.hostname);
        let data = '';
        let ferdig = false;
        const slutt = (lukket) => {
            if (ferdig) return;
            ferdig = true;
            clearTimeout(tidtaker);
            s.destroy();
            const hode = data.split('\r\n\r\n')[0] + '\r\n';
            const kode = (hode.match(/^HTTP\/1\.1 (\d{3}) /) || [])[1];
            ok({ status: kode || (data ? 'ukjent svar' : 'ingen svar'), lukk: /\r\nconnection: close\r\n/i.test(hode), lukket: lukket && Date.now() - start < 1000, data });
        };
        const tidtaker = setTimeout(() => slutt(false), frist);
        s.on('error', () => {});
        s.setEncoding('latin1');
        s.on('data', (d) => {
            data += d;
            if (/^HTTP\/1\.1 101 /.test(data) && data.includes('\r\n\r\n')) setTimeout(() => slutt(false), 300);
        });
        s.on('close', () => slutt(true));
        s.write(`GET ${sti} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
            + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
    });
}

/**
 * public/sanntid.js (v1.102.1) lastet i `vm` med liksom-WebSocket, liksom-fetch og liksom-klokke. Nettleseren viser ikke
 * statuskoden til en avvist oppkobling, så skriptet må hente et nytt token før hvert nytt forsøk, med økende ventetid.
 */
async function provSanntidSkriptet() {
    const vm = require('vm');
    const fil = path.join(__dirname, '..', 'public', 'sanntid.js');
    if (!fs.existsSync(fil)) {
        sjekk('public/sanntid.js finnes', false, true);
        return;
    }
    const kode = fs.readFileSync(fil, 'utf8');
    const tomt = () => new Promise((r) => setImmediate(r));
    function lagMiljo({ sistLastet } = {}) {
        const m = { sockets: [], timere: [], hentinger: [], lastet: 0, tokenSvar: null, lager: new Map() };
        if (sistLastet) m.lager.set('showflow-sanntid-lastet', String(sistLastet));
        class FalskWs {
            constructor(url) { this.url = url; this.readyState = 0; this.lyttere = {}; this.sendt = []; m.sockets.push(this); }
            addEventListener(type, fn) { (this.lyttere[type] = this.lyttere[type] || []).push(fn); }
            send(d) { if (this.readyState !== 1) throw new Error('ikke åpen'); this.sendt.push(d); }
            close() { this.lukk(1006); }
            utlos(type, e) { for (const fn of this.lyttere[type] || []) fn(e); }
            apne() { this.readyState = 1; this.utlos('open', {}); }
            lukk(code) { if (this.readyState === 3) return; this.readyState = 3; this.utlos('close', { code }); }
            melding(data) { this.utlos('message', { data }); }
        }
        let nesteId = 1;
        const kontekst = {
            WebSocket: FalskWs,
            location: { protocol: 'https:', host: 'x.test', reload() { m.lastet++; } },
            sessionStorage: { getItem: (k) => (m.lager.has(k) ? m.lager.get(k) : null), setItem: (k, v) => m.lager.set(k, String(v)) },
            setTimeout: (fn, ms) => { const id = nesteId++; m.timere.push({ id, fn, ms }); return id; },
            clearTimeout: (id) => { m.timere = m.timere.filter((t) => t.id !== id); },
            fetch: (url, valg) => {
                m.hentinger.push([url, valg && valg.credentials]);
                const s = m.tokenSvar;
                if (s === 'nettfeil') return Promise.reject(new TypeError('Failed to fetch'));
                return Promise.resolve({
                    status: s.status, ok: s.status >= 200 && s.status < 300, redirected: !!s.redirected,
                    json: async () => { if (!s.json) throw new SyntaxError('ikke JSON'); return s.json; },
                });
            },
        };
        kontekst.window = kontekst;
        vm.createContext(kontekst);
        vm.runInContext(kode, kontekst, { filename: 'sanntid.js' });
        m.kontekst = kontekst;
        /** Kjører den neste tidtakeren (den eneste som skal stå) og venter til hentingen er ferdig. Gir ventetiden. */
        m.neste = async () => {
            const t = m.timere.shift();
            if (!t) return null;
            t.fn();
            for (let i = 0; i < 6; i++) await tomt();
            return t.ms;
        };
        m.siste = () => m.sockets[m.sockets.length - 1];
        return m;
    }
    const svar = (token) => ({ status: 200, json: { ok: true, wsUrl: `/ws/live?id=1&token=${token}` } });
    const iRom = (ms, grunn) => ms >= Math.min(grunn * 0.8, 15000) && ms <= Math.min(grunn * 1.2, 15000);

    const m = lagMiljo();
    const meldinger = [];
    const k = m.kontekst.window.kobleSanntid({ wsUrl: '/ws/live?id=1&token=A', tokenUrl: '/t/x/live/1/token', melding: (d) => meldinger.push(d) });
    sjekk('kobler til med én gang, med adressen fra siden', m.sockets.map((s) => s.url), ['wss://x.test/ws/live?id=1&token=A']);
    m.sockets[0].apne();
    m.sockets[0].melding('{"aktivtPunktId":3}');
    m.sockets[0].melding('ikke json');
    const sendt = k.send('{"type":"skriver"}');
    sjekk('meldingene leses som JSON (en ødelagt melding hoppes over), og send går mens den er åpen',
        [meldinger, sendt, m.sockets[0].sendt, k.apen()], [[{ aktivtPunktId: 3 }], true, ['{"type":"skriver"}'], true]);

    m.tokenSvar = svar('B');
    m.sockets[0].lukk(1006);
    sjekk('lukket: send gir false, og ingen ny tilkobling eller henting før ventetiden er gått',
        [k.send('x'), k.apen(), m.sockets.length, m.hentinger.length, m.timere.length], [false, false, 1, 0, 1]);
    const v1 = await m.neste();
    sjekk('...så hentes et nytt token (med informasjonskapslene), og den kobler til med DET, ikke det gamle',
        [m.hentinger, m.siste().url], [[['/t/x/live/1/token', 'same-origin']], 'wss://x.test/ws/live?id=1&token=B']);

    // Avvist (serveren svarer 401, nettleseren ser bare at den lukket seg): aldri åpen, og ventetiden øker.
    const ventetider = [v1];
    const tokener = [];
    for (let i = 0; i < 12; i++) {
        m.tokenSvar = svar('T' + i);
        m.siste().lukk(1006);
        ventetider.push(await m.neste());
        tokener.push(m.siste().url.split('token=')[1]);
    }
    const grunner = ventetider.map((_, i) => 1000 * Math.pow(1.5, i + 1));
    sjekk('avvist gang på gang: nytt token hver gang, og ventetiden øker (1,5 s, 2,25 s, …) til høyst 15 s',
        [tokener, ventetider.map((ms, i) => iRom(ms, grunner[i])), Math.max(...ventetider) <= 15000],
        [Array.from({ length: 12 }, (_, i) => 'T' + i), ventetider.map(() => true), true]);

    const forNett = m.siste().url;
    m.tokenSvar = 'nettfeil';
    m.siste().lukk(1006);
    await m.neste();
    const etterNett = m.siste().url;
    m.tokenSvar = { status: 503 };
    m.siste().lukk(1006);
    await m.neste();
    const etter503 = m.siste().url;
    m.tokenSvar = { status: 200, json: { wsUrl: '//ondt.example/ws/live' } };
    m.siste().lukk(1006);
    await m.neste();
    sjekk('uten svar, med 503 eller med en adresse utenfor /ws/: den gamle adressen prøves igjen, og siden lastes ikke på nytt',
        [etterNett, etter503, m.siste().url, m.lastet], [forNett, forNett, forNett, 0]);

    m.siste().apne();
    m.tokenSvar = svar('C');
    m.siste().lukk(1012);
    const etterApen = await m.neste();
    sjekk('har den vært åpen, begynner ventetiden på nytt (en ny versjon av appen, 1012)', iRom(etterApen, 1500), true);

    m.tokenSvar = { status: 200, redirected: true };
    m.siste().lukk(1006);
    const antall = m.sockets.length;
    await m.neste();
    sjekk('økta er borte (sendt til innloggingen): siden lastes på nytt, og den prøver ikke mer',
        [m.lastet, m.sockets.length, m.timere.length], [1, antall, 0]);

    const m404 = lagMiljo();
    m404.kontekst.window.kobleSanntid({ wsUrl: '/ws/chat?token=A', tokenUrl: '/t/x/chat/token', melding() {} });
    m404.tokenSvar = { status: 404 };
    m404.sockets[0].lukk(1006);
    await m404.neste();
    sjekk('møtet finnes ikke lenger (404 fra tokenadressen): siden lastes på nytt', [m404.lastet, m404.timere.length], [1, 0]);

    const nylig = lagMiljo({ sistLastet: Date.now() - 5000 });
    nylig.kontekst.window.kobleSanntid({ wsUrl: '/ws/live?id=1&token=A', tokenUrl: '/t/x/live/1/token', melding() {} });
    nylig.tokenSvar = { status: 200, redirected: true };
    nylig.sockets[0].lukk(1006);
    await nylig.neste();
    sjekk('...men høyst én gang i minuttet: ellers prøver den videre med økende ventetid', [nylig.lastet, nylig.sockets.length], [0, 2]);

    const ute = lagMiljo();
    ute.kontekst.window.kobleSanntid({ wsUrl: '/ws/live?id=1&token=A', tokenUrl: '/t/x/live/1/token', melding() {} });
    ute.sockets[0].apne();
    ute.sockets[0].lukk(4001);
    sjekk('4001 (personen er deaktivert): siden lastes på nytt med én gang', [ute.lastet, ute.timere.length], [1, 0]);
}

/** Testens egne dokumenter (v1.90, lagJussMappe i testhjelp): serveren får mappa i JUSS_MAPPE. */
let jussMappe = null;

/** Plukker ut csrf-tokenet fra et skjema på siden. */
function csrfFra(html) {
    const m = html.match(/name="csrf" value="([a-f0-9]+)"/);
    return m ? m[1] : null;
}

/**
 * POST med en VILKÅRLIG Host-headerverdi, mens tilkoblingen fysisk går til
 * `port` på 127.0.0.1. `fetch()` nekter å sette Host selv (den står på
 * WHATWG sin forbudte hoder-liste), så dette er den eneste måten å teste at
 * `req.hostname`-baserte sjekker (som egendomene-vernet) faktisk virker for
 * et vertsnavn som IKKE er en IP-adresse eller «localhost» — se
 * «Egendomene»-testen under for hvorfor det er nødvendig.
 */
function beMedVertsnavn(port, sti, vertsnavn, { metode = 'GET', felter, kake } = {}) {
    return new Promise((resolve, reject) => {
        const kropp = felter ? new URLSearchParams(felter).toString() : null;
        const headere = { Host: vertsnavn, cookie: kake || '' };
        if (kropp !== null) {
            headere['Content-Type'] = 'application/x-www-form-urlencoded';
            headere['Content-Length'] = Buffer.byteLength(kropp);
        }
        const r = http.request({
            host: '127.0.0.1', port, path: sti, method: metode, headers: headere,
        }, (res) => {
            const deler = [];
            res.on('data', (d) => deler.push(d));
            res.on('end', () => resolve({
                status: res.statusCode,
                tekst: Buffer.concat(deler).toString('utf8'),
                kake: (res.headers['set-cookie'] || []).map((s) => s.split(';')[0]).join('; '),
            }));
        });
        r.on('error', reject);
        if (kropp !== null) r.write(kropp);
        r.end();
    });
}

async function ledigPort() {
    return new Promise((løs) => {
        const s = net.createServer();
        s.listen(0, () => { const p = s.address().port; s.close(() => løs(p)); });
    });
}

async function ventPaaServer(basis, forsok = 60) {
    for (let i = 0; i < forsok; i++) {
        try {
            const r = await fetch(basis + '/', { redirect: 'manual' });
            if (r.status) return true;
        } catch { /* ikke oppe ennå */ }
        await new Promise((r) => setTimeout(r, 250));
    }
    return false;
}

async function ryddBort() {
    // Lenkene til prøveperioden demoskjemaet lager (v1.73): ellers når adressen grensen per døgn neste gang.
    await pool.query("DELETE FROM proveregistreringer WHERE epost LIKE '%@zz-sec.test'");
    const [rader] = await pool.query('SELECT id FROM tenants WHERE slug LIKE ?', [PREFIKS + '%']);
    // Feilloggens rader fra testorganisasjonene: på organisasjon (før den slettes og
    // blir NULL), på sti, eller på «(org <id>)» i meldingen — det siste fanger også
    // rader som ble lagret uten forespørsel.
    for (const r of rader) {
        // …og feil fra master-panelets sider om organisasjonen (/master/tenants/<id>/…), som ikke
        // har noen organisasjon i konteksten.
        await pool.query('DELETE FROM feillogg WHERE siste_tenant_id = ? OR melding LIKE ? OR sti = ? OR sti LIKE ?',
            [r.id, `%(org ${r.id})%`, `/master/tenants/${r.id}`, `/master/tenants/${r.id}/%`]);
    }
    for (const r of rader) {
        await pool.query('DELETE FROM tenants WHERE id = ?', [r.id]);
        // Filer på disk (designleveranser) hører ikke til databasen og går ikke
        // bort når raden slettes. Kun mapper for organisasjonene testen selv har
        // laget (prefikset zz-sec-) fjernes.
        fs.rmSync(path.join(LAGRINGSROT, String(r.id)), { recursive: true, force: true });
    }
    await pool.query('DELETE FROM master_admins WHERE epost LIKE ?', [PREFIKS + '%']);
    await pool.query('DELETE FROM feillogg WHERE sti LIKE ? OR melding LIKE ?', [`/t/${PREFIKS}%`, `%${PREFIKS}%`]);
    // Testpersonenes kontoer (v1.64), nå uten rader: bare ved id, og bare de uten rader.
    const [kontoer] = await pool.query('SELECT id FROM kontoer WHERE epost LIKE ?', [`%${PREFIKS}%`]);
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
    return rader.length;
}

// ---------- Selve testene ----------

// Summen av e-poster smtp2go avviste, i hele feilloggen (samme feil grupperes på tvers av organisasjoner).
let epostFeilFor = 0;
async function epostFeilSum() {
    const [[{ sum }]] = await pool.query("SELECT COALESCE(SUM(antall), 0) AS sum FROM feillogg WHERE melding LIKE 'E-post ble ikke sendt (smtp2go 200)%'");
    return Number(sum);
}

/**
 * Et falskt smtp2go-API (v1.65): tar vare på hver e-post som parsed JSON. En mottaker som begynner med
 * «avvis», får svaret API-et gir når en e-post ikke går ut (200 med failed: 1).
 */
function lagEpostStub() {
    const meldinger = [];
    const server = http.createServer((req, res) => {
        let kropp = '';
        req.setEncoding('utf8');
        req.on('data', (d) => { kropp += d; });
        req.on('end', () => {
            const m = JSON.parse(kropp);
            res.setHeader('Content-Type', 'application/json');
            if (m.to.some((t) => t.startsWith('avvis'))) return res.end(JSON.stringify({ data: { succeeded: 0, failed: 1, failures: ['avvist'] } }));
            meldinger.push(m);
            return res.end(JSON.stringify({ data: { succeeded: 1, failed: 0, failures: [], email_id: 'x' } }));
        });
    });
    return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, port: server.address().port, meldinger })));
}

// Demoer testene lager (v1.58): «demo-»-adresser, ryddes i finally (PREFIKS fanger dem ikke).
const demoSlugger = [];

async function kjor(basis, org, annen, epostStub) {
    const B = `/t/${org.slug}`;
    const okt = lagOkt(basis);

    // ---------------------------------------------------------------
    overskrift('Sikkerhetshoder');
    // ---------------------------------------------------------------
    const forside = await okt.hent(B + '/logg-inn');
    const h = forside.headers;
    sjekkSant('Content-Security-Policy er satt', h.get('content-security-policy'));
    sjekkSant('CSP stenger plugins', (h.get('content-security-policy') || '').includes("object-src 'none'"));
    sjekkSant('CSP begrenser skjemamål', (h.get('content-security-policy') || '').includes("form-action 'self'"));
    sjekk('X-Frame-Options', h.get('x-frame-options'), 'SAMEORIGIN');
    sjekk('X-Content-Type-Options', h.get('x-content-type-options'), 'nosniff');
    // Nøkkelen til ICS-feeden ligger i URL-en; uten dette lekker den i Referer.
    sjekk('Referrer-Policy', h.get('referrer-policy'), 'same-origin');
    sjekkSant('Permissions-Policy er satt', h.get('permissions-policy'));
    sjekk('X-Powered-By røpes ikke', h.get('x-powered-by'), null);
    const helse = await okt.hent('/healthz');
    sjekk('helsesjekken: 200 «ok» uten innlogging når databasen svarer, uten hurtigbuffer',
        [helse.status, helse.tekst, helse.headers.get('cache-control')], [200, 'ok', 'no-store']);
    // Statiske filer (v1.61): komprimert, og et år i nettleseren bare med riktig avtrykk.
    const stilAdresse = (forside.tekst.match(/href="(\/style\.css\?v=[0-9a-f]{10})"/) || [])[1];
    sjekkSant('siden peker på style.css med avtrykk', stilAdresse);
    const stil = await okt.hent(stilAdresse || '/style.css', { headers: { 'Accept-Encoding': 'gzip' } });
    sjekk('style.css med avtrykk: komprimert, et år i nettleseren',
        [stil.status, stil.headers.get('content-encoding'), stil.headers.get('cache-control')],
        [200, 'gzip', require('../src/eiendeler').ETT_AAR]);
    const utenAvtrykk = await okt.hent('/style.css');
    const feilAvtrykk = await okt.hent('/style.css?v=0000000000');
    sjekk('uten avtrykk eller med feil avtrykk: spør igjen hver gang, som før',
        [utenAvtrykk.headers.get('cache-control'), feilAvtrykk.headers.get('cache-control')], ['public, max-age=0', 'public, max-age=0']);
    // Skriftene ligger hos oss (v1.90): ingen fremmede verter i CSP-en, og filene får et år ut fra navnet.
    const csp = h.get('content-security-policy') || '';
    sjekk('CSP: stiler og skrifter bare fra appen selv (ingen Google Fonts)',
        [/style-src [^;]*\bhttps?:/.test(csp), /font-src [^;]*\bhttps?:/.test(csp), /(^|; )font-src 'self'(;|$)/.test(csp)], [false, false, true]);
    const skriftSti = (fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8').match(/url\('(\/fonter\/[^']+\.woff2)'\)/) || [])[1];
    const skrift = await okt.hent(skriftSti || '/fonter/mangler.woff2', { binaer: true });
    sjekk('skriftfilene serveres av appen selv, med et år i nettleseren (versjonen står i navnet)',
        [skrift.status, skrift.headers.get('content-type'), skrift.headers.get('cache-control')], [200, 'font/woff2', require('../src/eiendeler').ETT_AAR]);
    const skriftLisens = await okt.hent('/fonter/OFL-fraunces.txt');
    sjekk('...lisensen ligger ved siden av, uten langt hurtigbuffer', [skriftLisens.status, skriftLisens.headers.get('cache-control')], [200, 'public, max-age=0']);
    const ikon = await okt.hent('/ikon-192.png', { headers: { 'Accept-Encoding': 'gzip' }, binaer: true });
    sjekk('bilder komprimeres ikke på nytt', [ikon.status, ikon.headers.get('content-encoding')], [200, null]);

    // ---------------------------------------------------------------
    overskrift('Uautentisert tilgang');
    // ---------------------------------------------------------------
    for (const sti of ['/', '/admin', '/chat', '/admin-personer', '/varsler', '/min-konto',
                       `/mote/${org.moteId}`, `/live/${org.moteId}`]) {
        const r = await okt.hent(B + sti);
        sjekk(`${sti} sender til innlogging`,
            r.status === 302 && (r.sted || '').endsWith('/logg-inn'), true);
    }
    const utenNokkel = await okt.hent(B + '/feed.ics');
    sjekk('feed.ics uten nøkkel avvises', utenNokkel.status, 403);
    const feilNokkel = await okt.hent(B + '/feed.ics?nokkel=' + 'a'.repeat(64));
    sjekk('feed.ics med feil nøkkel avvises', feilNokkel.status, 403);

    // ---------------------------------------------------------------
    overskrift('Innlogging');
    // ---------------------------------------------------------------
    const finnes = await okt.post(B + '/logg-inn', { epost: org.epost, passord: 'feil' });
    const finnesIkke = await okt.post(B + '/logg-inn', { epost: 'ukjent@ingensteds.local', passord: 'feil' });
    const melding = (t) => (t.match(/class="melding feil">([^<]*)/) || [])[1] || '';
    sjekk('samme feilmelding uansett om kontoen finnes',
        melding(finnes.tekst) === melding(finnesIkke.tekst), true);
    sjekkSant('feilmeldingen røper ikke hva som var galt',
        !/passord er feil|finnes ikke|ukjent bruker/i.test(melding(finnes.tekst)));

    okt.glem();
    const innlogget = await okt.post(B + '/logg-inn', { epost: org.epost, passord: PASSORD });
    sjekk('riktig passord logger inn', innlogget.status, 302);
    const settKake = innlogget.headers.getSetCookie().join(' ');
    sjekkSant('sesjonskaken er httponly', /httponly/i.test(settKake));
    sjekkSant('sesjonskaken har samesite', /samesite/i.test(settKake));
    // Over vanlig http skal Secure IKKE settes — ellers lagrer nettleseren
    // den ikke, og innlogging «lykkes» uten at sesjonen henger med.
    sjekkSant('Secure settes ikke over http', !/secure/i.test(settKake));

    // ---------------------------------------------------------------
    overskrift('Forfalsket sesjon');
    // ---------------------------------------------------------------
    const usignert = lagOkt(basis);
    const nyttlast = Buffer.from(JSON.stringify({
        user: { id: org.adminId, tenantId: org.tenantId, rolle: 'admin', navn: 'X', epost: org.epost },
    })).toString('base64');
    const forfalsket = await usignert.hent(B + '/admin-personer', {
        headers: { cookie: `tk_sesjon=${nyttlast}` },
    });
    sjekk('usignert sesjonskake avvises', forfalsket.status, 302);

    // ---------------------------------------------------------------
    overskrift('På tvers av organisasjoner');
    // ---------------------------------------------------------------
    const annenB = `/t/${annen.slug}`;
    const kryss = await okt.hent(annenB + '/admin');
    sjekk('innlogget i A får ikke Bs adminside',
        kryss.status === 302 && (kryss.sted || '').includes(annen.slug), true);
    const kryssMote = await okt.hent(annenB + `/mote/${annen.moteId}`);
    sjekk('innlogget i A får ikke Bs møte', kryssMote.status, 302);
    // Bs møte-id gjennom As URL må heller ikke gå.
    const smuglet = await okt.hent(B + `/mote/${annen.moteId}`);
    // Fra 1.51 er svaret en 404-side («Fant ikke møtet») i stedet for en stum
    // omdirigering — det samme svaret som for et møte som ikke finnes i det hele tatt.
    const ikkeFunnetMote = await okt.hent(B + '/mote/999999999');
    const utenNonce = (html) => html.replace(/\snonce="[^"]*"/g, '');
    sjekk('Bs møte-id under As sti gir ikke tilgang (samme 404 som et møte som ikke finnes)',
        // Engangskoden for skript (v1.72) er ny for hver side, så den tas ut før sidene sammenlignes.
        [smuglet.status, utenNonce(smuglet.tekst) === utenNonce(ikkeFunnetMote.tekst), smuglet.tekst.includes('Fant ikke møtet')], [404, true, true]);

    // Notestativet uten møte serverer sangbibliotekets filer til alle
    // innloggede — nettopp fordi musikeren ofte bare er «Bruker». Da må
    // vaktholdet på selve filen holde: den må tilhøre DEN sangen i DEN
    // organisasjonen, ellers er ruta en åpen dør til hvilket som helst vedlegg.
    const nsListe = await okt.hent(B + '/notestativ');
    sjekk('notestativet uten møte er åpent for innloggede', nsListe.status, 200);
    const nsFremmed = await okt.hent(B + '/notestativ/999999/vedlegg/1');
    sjekk('ukjent sang i notestativet gir 404', nsFremmed.status, 404);
    const nsUtenOkt = await lagOkt(basis).hent(B + '/notestativ');
    sjekk('notestativet krever innlogging', nsUtenOkt.status, 302);

    // ---------------------------------------------------------------
    overskrift('CSRF');
    // ---------------------------------------------------------------
    const chatSide = await okt.hent(B + '/chat');
    const csrf = csrfFra(chatSide.tekst);
    sjekkSant('fant csrf-token på siden', csrf);

    const dm = await okt.post(B + '/chat/direkte', { csrf, motpartId: org.medlemId });
    const samtaleId = Number((dm.sted || '').split('/').pop());
    sjekkSant('opprettet samtale', Number.isInteger(samtaleId) && samtaleId > 0);

    const utenToken = await okt.postJson(B + `/chat/${samtaleId}/send`, { tekst: 'uten token' });
    sjekk('POST uten csrf-token avvises', utenToken.status, 403);
    const feilToken = await okt.postJson(B + `/chat/${samtaleId}/send`, { csrf: '0'.repeat(32), tekst: 'x' });
    sjekk('POST med feil csrf-token avvises', feilToken.status, 403);

    const samtaleSide = await okt.hent(B + `/chat/${samtaleId}`);
    const csrf2 = csrfFra(samtaleSide.tekst);
    const medToken = await okt.postJson(B + `/chat/${samtaleId}/send`, { csrf: csrf2, tekst: 'med token' });
    sjekk('POST med gyldig token går gjennom', medToken.status, 200);

    // ---------------------------------------------------------------
    overskrift('XSS: serverrendret innhold');
    // ---------------------------------------------------------------
    const NYTTELASTER = [
        '<script>alert(1)</script>',
        '"><img src=x onerror=alert(1)>',
        "'><svg/onload=alert(1)>",
        '</textarea><script>alert(1)</script>',
    ];
    // Møtetittel og notat vises på flere sider, i både tekst og attributter.
    for (const nyttelast of NYTTELASTER) {
        await meetingsRepo.oppdaterDetaljer(org.tenantId, org.moteId, {
            dato: '2099-01-01', tid: '11:00', tittel: nyttelast, notat: nyttelast,
        });
        for (const sti of [`/mote/${org.moteId}`, '/admin', '/']) {
            const side = await okt.hent(B + sti);
            sjekk(`«${nyttelast.slice(0, 22)}…» escapes på ${sti}`,
                side.tekst.includes(nyttelast), false);
        }
    }
    // Rollenavn og personnavn vises i lister og i title-attributter.
    await usersRepo.oppdater(org.tenantId, org.medlemId, {
        navn: '<img src=x onerror=alert(1)>', epost: `medlem@${org.slug}.local`, rolle: 'member',
    });
    const personSide = await okt.hent(B + '/admin-personer');
    sjekk('ondsinnet personnavn escapes',
        personSide.tekst.includes('<img src=x onerror=alert(1)>'), false);

    // Meldinger går til klienten som JSON inni en <script>-blokk.
    const meldingSide = await okt.hent(B + `/chat/${samtaleId}`);
    sjekkSant('ingen rå </script> i den innbakte JSON-en',
        !/<\/script>\s*<script>alert/i.test(meldingSide.tekst));

    // ---------------------------------------------------------------
    overskrift('Katalogtraversering og smugling av id-er');
    // ---------------------------------------------------------------
    for (const sti of ['../../../../etc/passwd', '..%2f..%2f..%2fetc%2fpasswd',
                       '1/../../../etc/passwd', '%2e%2e%2fserver.js']) {
        const r = await okt.hent(B + `/chat/${samtaleId}/vedlegg/${sti}`);
        sjekk(`vedlegg/${sti.slice(0, 24)} gir ikke fil`, r.status === 200, false);
    }
    const fremmedVedlegg = await okt.hent(B + `/chat/${samtaleId}/vedlegg/999999`);
    sjekk('ukjent vedleggs-id gir 404', fremmedVedlegg.status, 404);

    // ---------------------------------------------------------------
    overskrift('Filopplasting');
    // ---------------------------------------------------------------
    const forkledde = [
        ['html-som-png', 'ond.png', 'image/png', '<script>alert(1)</script>'],
        ['svg', 'ond.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'],
        ['html', 'ond.html', 'text/html', '<html><script>alert(1)</script></html>'],
        ['php-endelse', 'ond.php', 'image/png', '\x89PNG\r\n\x1a\n'],
    ];
    for (const [navn, filnavn, type, innhold] of forkledde) {
        const skjema = new FormData();
        skjema.append('csrf', csrf2);
        skjema.append('fil', new Blob([innhold], { type }), filnavn);
        const r = await okt.post(B + `/chat/${samtaleId}/vedlegg`, skjema);
        sjekk(`${navn} avvises`, (r.sted || '').includes('feil='), true);
    }

    // Norske tegn i filnavn: multer leste dem tidligere som latin1, og
    // «Høstfest.png» ble lagret som «HÃ¸stfest.png».
    {
        const pngBytes = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
        const navn = 'Høstfest påmelding æøå.png';
        const skjema = new FormData();
        skjema.append('csrf', csrf2);
        skjema.append('fil', new Blob([pngBytes], { type: 'image/png' }), navn);
        await okt.post(B + `/chat/${samtaleId}/vedlegg`, skjema);
        const [[rad]] = await pool.query(
            'SELECT opprinnelig_navn FROM samtale_vedlegg WHERE tenant_id = ? ORDER BY id DESC LIMIT 1', [org.tenantId]);
        sjekk('norske tegn i filnavn overlever opplasting av chatfil', rad && rad.opprinnelig_navn, navn);
    }

    // ---------------------------------------------------------------
    overskrift('Åpen viderekobling');
    // ---------------------------------------------------------------
    const kontoSide = await okt.hent(B + '/min-konto');
    const csrf3 = csrfFra(kontoSide.tekst);
    for (const ondt of ['https://ondt.example.com', '//ondt.example.com', '/\\ondt.example.com',
                        '\\\\ondt.example.com', 'javascript:alert(1)']) {
        const r = await okt.post(B + '/min-konto/sprak', { csrf: csrf3, sprak: 'nb', tilbake: ondt });
        sjekkSant(`«${ondt.slice(0, 24)}» avvises`,
            !(r.sted || '').includes('ondt.example.com') && !(r.sted || '').startsWith('javascript:'));
    }
    const lovlig = await okt.post(B + '/min-konto/sprak', { csrf: csrf3, sprak: 'nb', tilbake: B + '/admin' });
    sjekkSant('lovlig intern sti godtas', (lovlig.sted || '').endsWith(B + '/admin'));

    // ---------------------------------------------------------------
    overskrift('Feilhåndtering');
    // ---------------------------------------------------------------
    for (const sti of [`/mote/999999`, `/mote/abc/rediger`, `/chat/999999`,
                       `/mote/${org.moteId}/punkt/abc/vedlegg/xyz`]) {
        const r = await okt.hent(B + sti);
        sjekk(`${sti} lekker ingen stacktrace`,
            /at [A-Za-z]+ \(|node_modules|\/Users\/|Error:/.test(r.tekst), false);
    }
    const ukjentTenant = await okt.hent('/t/finnes-ikke-i-det-hele-tatt/');
    sjekk('ukjent organisasjon gir 404', ukjentTenant.status, 404);
    // Feilsidene (1.51): en side på brukerens språk, ikke en norsk tekstlinje.
    sjekkSant('...med en feilside som sier hva som er galt',
        /<main id="innhold">/.test(ukjentTenant.tekst) && ukjentTenant.tekst.includes('Fant ikke denne organisasjonen'));
    const ukjentSti = await okt.hent('/finnes-ikke-heller');
    sjekk('ukjent adresse gir 404 og en feilside', [ukjentSti.status, ukjentSti.tekst.includes('<h1>Fant ikke siden</h1>')], [404, true]);
    await okt.post(B + '/min-konto/sprak', { csrf: csrf3, sprak: 'en', tilbake: B + '/admin' });
    const engelsk = await okt.hent(B + '/mote/999999');
    sjekk('et møte som ikke finnes: 404 på brukerens språk (her engelsk), med <html lang>',
        [engelsk.status, engelsk.tekst.includes('<html lang="en">'), engelsk.tekst.includes('We couldn’t find the service'), engelsk.tekst.includes('Fant ikke')],
        [404, true, true, false]);
    await okt.post(B + '/min-konto/sprak', { csrf: csrf3, sprak: 'nb', tilbake: B + '/admin' });
    sjekk('også redigeringssiden sier fra at møtet ikke finnes (før: stum omdirigering til møtelista)',
        [(await okt.hent(B + '/mote/999999/rediger')).status, (await okt.hent(B + '/mote/999999/stand')).status,
            (await okt.hent(B + '/mote/999999/kjoreplan')).status, (await okt.hent(B + '/mote/999999/ovelse')).status], [404, 404, 404, 404]);

    // ---------------------------------------------------------------
    overskrift('Nyere endepunkter: rolle og tenant');
    // ---------------------------------------------------------------
    // Disse kom til etter at denne testen ble skrevet første gang. Uten dem
    // ville nye ruter vokst inn i appen uten å bli sikkerhetstestet i det hele
    // tatt — som er nøyaktig slik den ene reelle feilen oppsto.

    const medlem = lagOkt(basis);
    await medlem.post(B + '/logg-inn', { epost: org.medlemEpost, passord: PASSORD });
    const ssLeder = lagOkt(basis);
    await ssLeder.post(B + '/logg-inn', { epost: org.ssLederEpost, passord: PASSORD });

    // Et medlem skal ikke komme til noen av planleggingssidene.
    for (const sti of ['/admin', '/admin/matrise', '/sondagsskole', '/admin-roller', '/admin-personer']) {
        const r = await medlem.hent(B + sti);
        sjekk(`medlem avvises fra ${sti}`, r.status === 200, false);
    }
    const avvist = await medlem.hent(B + '/admin');
    sjekk('den som avvises, får 403 og en feilside med vei videre (ikke en tekstlinje)',
        [avvist.status, avvist.tekst.includes('<h1>Ingen tilgang</h1>'), avvist.tekst.includes(`href="${B}/"`)], [403, true, true]);

    // Søndagsskolelederen skal inn på SIN side, men ingen andre.
    sjekk('søndagsskoleleder slipper inn på /sondagsskole',
        (await ssLeder.hent(B + '/sondagsskole')).status, 200);
    for (const sti of ['/admin', '/admin/matrise', '/admin-personer', '/admin-roller']) {
        const r = await ssLeder.hent(B + sti);
        sjekk(`søndagsskoleleder avvises fra ${sti}`, r.status === 200, false);
    }

    // ---------------------------------------------------------------
    // Innstillingssidene: lista brukeren SER må stemme med hva serveren
    // faktisk slipper dem inn på.
    //
    // Filteret i src/innstillinger.js er kosmetikk — det skjuler bare lenker.
    // Går de to fra hverandre, får man enten en lenke som fører til en
    // avvisning, eller verre: en side som er skjult men fortsatt åpen for den
    // som skriver adressen. Derfor sjekkes BEGGE her, ikke bare den ene.
    const ALLE_INNSTILLINGER = ['/admin-roller', '/admin-personer', '/admin-maler',
        '/admin-kalender', '/admin-besok', '/admin-oppsett', '/admin-merkevare',
        '/admin-sso', '/admin-url', '/admin-eksport'];

    async function innstillingerFor(okt) {
        const side = await okt.hent(B + '/innstillinger');
        const vist = side.status === 200
            ? [...new Set((side.tekst.match(/href="[^"]*\/(admin-[a-z]+)"/g) || [])
                .map((h) => '/' + h.split('/').pop().replace('"', '')))]
                .filter((u) => ALLE_INNSTILLINGER.includes(u))
            : [];
        const aapne = [];
        for (const u of ALLE_INNSTILLINGER) {
            if ((await okt.hent(B + u)).status === 200) aapne.push(u);
        }
        return { vist: vist.sort(), aapne: aapne.sort() };
    }

    const ansattOkt = lagOkt(basis);
    await ansattOkt.post(B + '/logg-inn', { epost: org.ansattEpost, passord: PASSORD });
    const moteLederOkt = lagOkt(basis);
    await moteLederOkt.post(B + '/logg-inn', { epost: org.moteLederEpost, passord: PASSORD });

    for (const [navn, okt] of [['ansatt', ansattOkt], ['møteleder', moteLederOkt],
                               ['medlem', medlem], ['søndagsskoleleder', ssLeder]]) {
        const { vist, aapne } = await innstillingerFor(okt);
        sjekk(`${navn}: alt som vises er også åpent`,
            vist.filter((u) => !aapne.includes(u)), []);
        sjekk(`${navn}: ingenting er åpent uten å vises`,
            aapne.filter((u) => !vist.includes(u)), []);
    }

    // Og de to som ikke skal ha noe der, skal ikke engang komme inn på siden.
    sjekk('medlem avvises fra innstillingssiden',
        (await medlem.hent(B + '/innstillinger')).status === 200, false);
    sjekk('søndagsskoleleder avvises fra innstillingssiden',
        (await ssLeder.hent(B + '/innstillinger')).status === 200, false);

    // En ansatt skal komme til sine, men ikke til admins.
    sjekk('ansatt slipper inn på /admin-oppsett',
        (await ansattOkt.hent(B + '/admin-oppsett')).status, 200);
    for (const sti of ['/admin-sso', '/admin-merkevare', '/admin-url', '/admin-eksport']) {
        sjekk(`ansatt avvises fra ${sti}`,
            (await ansattOkt.hent(B + sti)).status === 200, false);
    }

    // Den reelle feilen: en søndagsskoleleder kunne bemanne HOVEDMØTETS roller
    // gjennom søndagsskolens eget endepunkt ved å sende inn en annen rolle-id.
    const ssSide = await ssLeder.hent(B + '/sondagsskole');
    const ssCsrf = (ssSide.tekst.match(/CSRF = "([a-f0-9]+)"/) || [])[1];
    sjekkSant('fant csrf på søndagsskolesiden', ssCsrf);

    const motSsRolle = await ssLeder.postJson(B + '/sondagsskole/bemanning',
        { csrf: ssCsrf, moteId: org.moteId, roleId: org.ssRolleId, userIder: [org.medlemId] });
    sjekk('søndagsskolerolle kan bemannes herfra', motSsRolle.status, 200);

    const motHovedRolle = await ssLeder.postJson(B + '/sondagsskole/bemanning',
        { csrf: ssCsrf, moteId: org.moteId, roleId: org.hovedRolleId, userIder: [org.medlemId] });
    sjekkSant('HOVEDrolle kan IKKE bemannes fra søndagsskolen', motHovedRolle.status !== 200);

    // Etikettene gjelder hele menigheten og skal ikke kunne endres herfra.
    await ssLeder.post(B + '/sondagsskole/etiketter', { csrf: ssCsrf, eldre: 'KAPRET' });
    const etterEtikett = await okt.hent(B + '/sondagsskole');
    sjekk('søndagsskoleleder kan ikke endre kolonnenavn',
        etterEtikett.tekst.includes('KAPRET'), false);

    // CSRF på alt som er nytt.
    const nyeEndepunkter = [
        ['/admin/matrise/bemanning', { moteId: org.moteId, roleId: org.hovedRolleId, userIder: [] }],
        ['/sondagsskole/bemanning', { moteId: org.moteId, roleId: org.ssRolleId, userIder: [] }],
        ['/sondagsskole/tekst', { moteId: org.moteId, tema_eldre: 'x' }],
    ];
    for (const [sti, kropp] of nyeEndepunkter) {
        const r = await okt.postJson(B + sti, kropp);
        sjekk(`${sti} krever csrf`, r.status, 403);
    }

    // Møte-id fra en ANNEN organisasjon må ikke kunne bemannes.
    const matriseSide = await okt.hent(B + '/admin/matrise');
    const mCsrf = (matriseSide.tekst.match(/CSRF = "([a-f0-9]+)"/) || [])[1];
    const fremmedMote = await okt.postJson(B + '/admin/matrise/bemanning',
        { csrf: mCsrf, moteId: annen.moteId, roleId: org.hovedRolleId, userIder: [] });
    sjekkSant('møte fra annen organisasjon avvises i matrisen', fremmedMote.status !== 200);

    const fremmedTekst = await okt.postJson(B + '/sondagsskole/tekst',
        { csrf: ssCsrf, moteId: annen.moteId, tema_eldre: 'lekkasje' });
    sjekkSant('møte fra annen organisasjon avvises i tekstruten', fremmedTekst.status !== 200);

    // Bruker-id fra en annen organisasjon skal stille forkastes, ikke lagres.
    const fremmedBruker = await okt.postJson(B + '/admin/matrise/bemanning',
        { csrf: mCsrf, moteId: org.moteId, roleId: org.hovedRolleId, userIder: [annen.medlemId] });
    if (fremmedBruker.status === 200) {
        const d = JSON.parse(fremmedBruker.tekst);
        sjekk('bruker fra annen organisasjon lagres ikke',
            d.tildelinger.some((t) => t.userId === annen.medlemId), false);
    } else {
        sjekkSant('bruker fra annen organisasjon avvist', true);
    }

    // Chat: hver eneste rute krever csrf, også den minste.
    const chatSide2 = await okt.hent(B + '/chat');
    const chatCsrf2 = csrfFra(chatSide2.tekst);
    const dm2 = await okt.post(B + '/chat/direkte', { csrf: chatCsrf2, motpartId: org.medlemId });
    const sId = Number((dm2.sted || '').split('/').pop());
    const utenTokenLest = await okt.postJson(B + `/chat/${sId}/lest`, { sisteId: 1 });
    sjekk('chat: «marker som lest» krever csrf', utenTokenLest.status, 403);

    // Push-registrering fra en annen bruker sin sesjon skal ikke gå.
    const pushUtenToken = await okt.postJson(B + '/push/abonner', { abonnement: {} });
    sjekk('push-abonnering krever csrf', pushUtenToken.status, 403);
    const nativeUtenToken = await okt.postJson(B + '/push/native', { token: 'x' });
    sjekk('native push-registrering krever csrf', nativeUtenToken.status, 403);

    // «Ja til alle» skal bare treffe egne tildelinger.
    const forsideCsrf = csrfFra((await medlem.hent(B + '/')).tekst);
    const bekreft = await medlem.post(B + '/bekreft-alle', { csrf: forsideCsrf });
    sjekk('«ja til alle» svarer', bekreft.status, 302);
    const [[andres]] = await pool.query(
        `SELECT COUNT(*) AS antall FROM tildelinger t JOIN meetings m ON m.id = t.meeting_id
          WHERE m.tenant_id = ? AND t.user_id <> ? AND t.svar = 'bekreftet'`,
        [org.tenantId, org.medlemId]
    );
    sjekk('«ja til alle» rører ikke andres svar', andres.antall, 0);

    // ---------------------------------------------------------------
    overskrift('Designbestillinger');
    // ---------------------------------------------------------------
    // En ny funksjon der tilgangen avgjøres av to avkryssinger på personen,
    // med opplasting av filer fra brukere. Begge deler er akkurat det som
    // gjerne glipper, så her angripes de over HTTP.
    {
        const png = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
        const logginn = async (epost) => {
            const o = lagOkt(basis);
            await o.post(B + '/logg-inn', { epost, passord: PASSORD });
            return o;
        };
        // Multipart-skjema. csrf står først og filene sist, som i det ekte
        // skjemaet — se kommentaren i views/partials/designSkjema.ejs.
        const skjema = (felter, filer = []) => {
            const fd = new FormData();
            for (const [k, v] of Object.entries(felter)) fd.append(k, v);
            for (const f of filer) fd.append('filer', new Blob([f.innhold], { type: f.type || 'application/octet-stream' }), f.navn);
            return fd;
        };
        const idFra = (r) => Number(((r.sted || '').match(/\/design\/(\d+)/) || [])[1]);
        const bestilling = async (id) => (await pool.query('SELECT * FROM design_bestillinger WHERE id = ?', [id]))[0][0];
        const filerPaa = async (id) => (await pool.query('SELECT * FROM design_filer WHERE bestilling_id = ? ORDER BY id', [id]))[0];
        const antallBestillinger = async () =>
            (await pool.query('SELECT COUNT(*) AS n FROM design_bestillinger WHERE tenant_id = ?', [org.tenantId]))[0][0].n;
        const mappe = (id) => path.join(LAGRINGSROT, String(org.tenantId), 'design', String(id));

        const bestiller = await logginn(org.bestillerEpost);
        const bestiller2 = await logginn(org.bestiller2Epost);
        const designer = await logginn(org.designerEpost);
        const adminOkt = await logginn(org.epost);
        const ansattOkt = await logginn(org.ansattEpost);

        // ---- Adgangsporten ----
        for (const sti of ['/design', '/design/ny', '/design/1', '/design/1/fil/1']) {
            const r = await lagOkt(basis).hent(B + sti);
            sjekk(`uinnlogget: ${sti} sendes til innlogging`,
                r.status === 302 && (r.sted || '').endsWith('/logg-inn'), true);
        }
        const medlemToken = csrfFra((await medlem.hent(B + '/min-konto')).tekst);
        for (const [navn, o] of [['medlem uten avkryssing', medlem], ['admin uten avkryssing', adminOkt]]) {
            for (const sti of ['/design', '/design/ny', '/design/1']) {
                sjekk(`${navn} nektes ${sti}`, (await o.hent(B + sti)).status, 403);
            }
        }
        const foer = await antallBestillinger();
        const nektet = await medlem.post(B + '/design/ny',
            skjema({ csrf: medlemToken, type: 'plakat', tittel: 'Ulovlig' }));
        sjekk('medlem kan ikke bestille selv med gyldig csrf-token', nektet.status, 403);
        sjekk('...og ingenting ble opprettet', await antallBestillinger(), foer);
        sjekk('en admin uten avkryssing kan heller ikke bestille',
            (await adminOkt.post(B + '/design/ny',
                skjema({ csrf: csrfFra((await adminOkt.hent(B + '/admin')).tekst), type: 'plakat', tittel: 'Ulovlig' }))).status, 403);

        // Menypunktet følger tilgangen.
        sjekkSant('bestilleren har «Design» i menyen',
            (await bestiller.hent(B + '/')).tekst.includes(`href="${B}/design"`));
        sjekk('medlem uten avkryssing har det ikke',
            (await medlem.hent(B + '/')).tekst.includes(`href="${B}/design"`), false);

        // ---- Bestille, med referansefil og møte ----
        const nyside = await bestiller.hent(B + '/design/ny');
        sjekk('bestilleren får skjemaet', nyside.status, 200);
        const csrfB = csrfFra(nyside.tekst);
        const ondTittel = 'Høstfest <script>alert(1)</script>';
        const opprettet = await bestiller.post(B + '/design/ny', skjema({
            csrf: csrfB, type: 'plakat', tittel: ondTittel, beskrivelse: '<img src=x onerror=alert(1)>',
            meetingId: String(org.moteId), frist: '',
        }, [{ navn: 'logo.png', innhold: png, type: 'image/png' }]));
        sjekk('bestillingen opprettes', opprettet.status === 302 && /\/design\/\d+\?ny=1$/.test(opprettet.sted || ''), true);
        const id = idFra(opprettet);
        sjekkSant('bestillingen ligger i databasen', id > 0);
        sjekk('den er koblet til møtet', (await bestilling(id)).meeting_id, org.moteId);
        sjekk('referansefilen ble lagret', (await filerPaa(id)).map((f) => f.rolle), ['referanse']);
        sjekkSant('...på disk, i bestillingens egen mappe',
            fs.existsSync(path.join(mappe(id), (await filerPaa(id))[0].lagret_filnavn)));

        const side = await bestiller.hent(B + `/design/${id}`);
        sjekk('bestilleren ser bestillingen', side.status, 200);
        sjekk('tittelen er escapet i HTML (ingen ekte <script>)', side.tekst.includes('<script>alert(1)</script>'), false);
        sjekkSant('...men står der som tekst', side.tekst.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
        sjekk('beskrivelsen er escapet', side.tekst.includes('<img src=x onerror'), false);
        sjekk('bestilleren får ikke lever-skjemaet', side.tekst.includes(`/design/${id}/lever`), false);
        sjekk('...ikke slett-skjemaet', side.tekst.includes(`/design/${id}/slett`), false);
        sjekk('...og ikke «Ta oppdraget»', side.tekst.includes('value="start"'), false);

        // Et møte i en ANNEN organisasjon skal ikke kunne kobles til.
        const fremmedMote = await bestiller.post(B + '/design/ny', skjema({
            csrf: csrfB, type: 'annet', tittel: 'Fremmed møte', meetingId: String(annen.moteId),
        }));
        sjekk('et fremmed møte kobles ikke til', (await bestilling(idFra(fremmedMote))).meeting_id, null);

        // ---- En annen bestiller, og de uten tilgang ----
        const csrf2 = csrfFra((await bestiller2.hent(B + '/design/ny')).tekst);
        const dennesFil = (await filerPaa(id))[0].id;
        sjekk('en annen bestiller får 404 på bestillingen', (await bestiller2.hent(B + `/design/${id}`)).status, 404);
        sjekk('...og på filen', (await bestiller2.hent(B + `/design/${id}/fil/${dennesFil}`)).status, 404);
        for (const [navn, sti, data] of [
            ['kommentar', 'kommentar', { tekst: 'hei' }],
            ['statusendring', 'status', { handling: 'avbryt' }],
            ['levering', 'lever', { tekst: 'hei' }],
            ['sletting', 'slett', {}],
            ['redigering', 'rediger', { tittel: 'Kapret', type: 'plakat' }],
        ]) {
            const r = await bestiller2.post(B + `/design/${id}/${sti}`, { csrf: csrf2, ...data });
            sjekk(`en annen bestiller kan ikke gjøre ${navn} på andres bestilling`, r.status, 404);
        }
        sjekk('...og bestillingen er uendret',
            [(await bestilling(id)).status, (await bestilling(id)).tittel], ['ny', ondTittel]);
        sjekk('den andre bestillerens liste inneholder ikke bestillingen',
            (await bestiller2.hent(B + '/design')).tekst.includes('Høstfest'), false);

        // ---- Designeren ----
        sjekkSant('designeren ser bestillingen i listen', (await designer.hent(B + '/design')).tekst.includes('Høstfest'));
        const sideD = await designer.hent(B + `/design/${id}`);
        sjekk('designeren får åpne den', sideD.status, 200);
        sjekkSant('...og får lever-skjemaet', sideD.tekst.includes(`/design/${id}/lever`));
        sjekkSant('...og slett-skjemaet', sideD.tekst.includes(`/design/${id}/slett`));
        const csrfD = csrfFra(sideD.tekst);

        // Rett handling, feil rolle — med gyldig token, så det er rollen som avvises.
        for (const [navn, sti, data] of [
            ['starte', 'status', { handling: 'start' }],
            ['levere', 'lever', { tekst: 'ferdig' }],
            ['slette', 'slett', {}],
        ]) {
            const r = await bestiller.post(B + `/design/${id}/${sti}`, { csrf: csrfB, ...data });
            sjekk(`bestilleren kan ikke ${navn}`, r.status, 403);
        }
        sjekk('...og status er fortsatt «ny»', (await bestilling(id)).status, 'ny');

        // CSRF
        const utenToken = await designer.post(B + `/design/${id}/status`, { handling: 'start' });
        sjekk('uten csrf-token endres ingenting', [utenToken.status, (await bestilling(id)).status], [302, 'ny']);
        const feilToken = await designer.post(B + `/design/${id}/status`, { csrf: 'a'.repeat(32), handling: 'start' });
        sjekk('med feil csrf-token endres ingenting', [feilToken.status, (await bestilling(id)).status], [302, 'ny']);
        const foerCsrf = await antallBestillinger();
        await bestiller.post(B + '/design/ny', skjema({ type: 'plakat', tittel: 'Uten token' }));
        sjekk('en ny bestilling uten csrf-token lager ingenting', await antallBestillinger(), foerCsrf);

        // Handlinger som ikke finnes skal ikke kunne velte noe.
        for (const h of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', '', 'slett']) {
            const r = await designer.post(B + `/design/${id}/status`, { csrf: csrfD, handling: h });
            sjekk(`ukjent handling «${h}» gir ingen serverfeil`, r.status, 302);
        }
        sjekk('...og status er fortsatt «ny»', (await bestilling(id)).status, 'ny');

        // ---- Start og varsler ----
        const start = await designer.post(B + `/design/${id}/status`, { csrf: csrfD, handling: 'start' });
        sjekk('designeren kan starte', [start.status, (await bestilling(id)).status], [302, 'pagar']);
        // Har du lov, men bestillingen har allerede skiftet status (dobbeltklikk, eller
        // en annen designer var raskere), skal du tilbake til bestillingen med en
        // forklaring — ikke til en rå «ingen tilgang»-side som får en vellykket
        // handling til å se ut som en feil.
        const andreStart = await designer.post(B + `/design/${id}/status`, { csrf: csrfD, handling: 'start' });
        sjekkSant('en andre start sender tilbake med forklaring, ikke 403',
            andreStart.status === 302 && (andreStart.sted || '').includes('feil=status'));
        sjekk('...og det finnes fortsatt bare én startet-hendelse',
            (await pool.query("SELECT COUNT(*) n FROM design_kommentarer WHERE bestilling_id = ? AND hendelse = 'start'", [id]))[0][0].n, 1);
        sjekkSant('...forklaringen vises på siden',
            (await designer.hent(B + `/design/${id}?feil=status`)).tekst.includes('endret av noen andre'));

        const varsler = async (userId, type) => (await pool.query(
            'SELECT * FROM varsler WHERE tenant_id = ? AND user_id = ? AND type = ? ORDER BY id', [org.tenantId, userId, type]))[0];
        const dVarsler = await varsler(org.designerId, 'design');
        sjekkSant('designeren fikk varsel om den nye bestillingen',
            dVarsler.some((v) => (v.lenke || '').endsWith(`/design/${id}`) && v.tekst.includes('har bestilt design')));
        sjekkSant('bestilleren fikk varsel om at arbeidet startet',
            (await varsler(org.bestillerId, 'design')).some((v) => v.tekst.includes('har startet')));
        sjekk('en uten tilgang fikk ingen varsler', (await varsler(org.medlemId, 'design')).length, 0);
        sjekk('bestilleren varsles ikke om sin egen handling',
            (await varsler(org.bestillerId, 'design')).some((v) => v.tekst.includes('har bestilt design')), false);

        // ---- Kommentarer slås sammen i varslene ----
        await bestiller.post(B + `/design/${id}/kommentar`, { csrf: csrfB, tekst: 'Første' });
        await bestiller.post(B + `/design/${id}/kommentar`, { csrf: csrfB, tekst: 'Andre' });
        sjekk('to kommentarer gir ETT ulest kommentarvarsel',
            (await varsler(org.designerId, 'design-kommentar')).filter((v) => !v.lest).length, 1);
        const tomKommentar = await bestiller.post(B + `/design/${id}/kommentar`, { csrf: csrfB, tekst: '   ' });
        sjekkSant('en tom kommentar avvises', (tomKommentar.sted || '').includes('feil=tekst'));

        // ---- Levering med en forkledd fil ved siden av ----
        const lever = await designer.post(B + `/design/${id}/lever`, skjema({ csrf: csrfD, tekst: 'Ferdig!' }, [
            { navn: 'ferdig.png', innhold: png, type: 'image/png' },
            { navn: 'evil.html', innhold: '<script>alert(1)</script>', type: 'text/html' },
        ]));
        sjekkSant('leveringen går gjennom, med beskjed om filen som ble avvist',
            lever.status === 302 && (lever.sted || '').includes('levert=1') && (lever.sted || '').includes('filfeil=type'));
        sjekk('bestillingen er levert', (await bestilling(id)).status, 'levert');
        const filer = await filerPaa(id);
        sjekk('bare den gyldige filen ble lagret',
            filer.filter((f) => f.rolle === 'levert').map((f) => f.opprinnelig_navn), ['ferdig.png']);
        sjekkSant('bestilleren fikk varsel om leveransen',
            (await varsler(org.bestillerId, 'design')).some((v) => v.tekst.includes('er levert')));

        // Levering uten noe å levere skal ikke endre status.
        const tom = await bestiller2.post(B + '/design/ny', skjema({ csrf: csrf2, type: 'annet', tittel: 'Tom levering' }));
        const tomId = idFra(tom);
        const tomLever = await designer.post(B + `/design/${tomId}/lever`, skjema({ csrf: csrfD }));
        sjekkSant('en tom levering avvises', (tomLever.sted || '').includes('feil=tom'));
        sjekk('...og status er uendret', (await bestilling(tomId)).status, 'ny');
        // Bare filer som feiler sjekken, og ingen melding: heller ikke da skal noe leveres.
        const skjultLever = await designer.post(B + `/design/${tomId}/lever`, skjema({ csrf: csrfD },
            [{ navn: 'a.pdf', innhold: '<html>', type: 'application/pdf' }]));
        sjekkSant('bare avviste filer gir ingen levering', (skjultLever.sted || '').includes('filfeil=innhold'));
        sjekk('...og status er uendret også da', (await bestilling(tomId)).status, 'ny');

        // ---- Nedlasting ----
        const levertFil = filer.find((f) => f.rolle === 'levert');
        const filUrl = B + `/design/${id}/fil/${levertFil.id}`;
        const nedlasting = await bestiller.hent(filUrl);
        sjekk('bestilleren kan laste ned den leverte filen', nedlasting.status, 200);
        sjekk('...som riktig type', (nedlasting.headers.get('content-type') || '').startsWith('image/png'), true);
        sjekk('...med nosniff', nedlasting.headers.get('x-content-type-options'), 'nosniff');
        sjekkSant('...vist innebygd', (nedlasting.headers.get('content-disposition') || '').startsWith('inline'));
        sjekkSant('?last=1 tvinger nedlasting',
            ((await bestiller.hent(filUrl + '?last=1')).headers.get('content-disposition') || '').startsWith('attachment'));
        sjekk('medlem uten tilgang får ikke filen', (await medlem.hent(filUrl)).status, 403);
        sjekk('en annen bestiller får ikke filen', (await bestiller2.hent(filUrl)).status, 404);
        sjekkSant('uinnlogget får ikke filen', (await lagOkt(basis).hent(filUrl)).status !== 200);

        // En fil fra EN ANNEN bestilling skal ikke kunne hentes via denne.
        const annenFilId = (await filerPaa(tomId))[0];
        const andresBestilling = await bestiller2.post(B + '/design/ny', skjema({ csrf: csrf2, type: 'annet', tittel: 'Med fil' },
            [{ navn: 'x.png', innhold: png, type: 'image/png' }]));
        const andresId = idFra(andresBestilling);
        const andresFil = (await filerPaa(andresId))[0];
        sjekk('en fil hentes ikke via en annen bestilling enn sin egen',
            (await designer.hent(B + `/design/${id}/fil/${andresFil.id}`)).status, 404);
        sjekk('...men via sin egen går det bra for designeren',
            (await designer.hent(B + `/design/${andresId}/fil/${andresFil.id}`)).status, 200);
        sjekk('en annen organisasjons fil-id gir ikke treff',
            (await designer.hent(B + `/design/${id}/fil/999999999`)).status, 404);

        // ---- Forkledde og farlige filer ----
        const skjulPdf = await bestiller.post(B + '/design/ny', skjema({ csrf: csrfB, type: 'annet', tittel: 'Forkledd' },
            [{ navn: 'plakat.pdf', innhold: '<html><script>alert(1)</script></html>', type: 'application/pdf' }]));
        sjekkSant('HTML forkledd som PDF avvises', (skjulPdf.sted || '').includes('filfeil=innhold'));
        sjekk('...og lagres ikke', (await filerPaa(idFra(skjulPdf))).length, 0);
        sjekk('...men bestillingen ble likevel opprettet', (await bestilling(idFra(skjulPdf))).tittel, 'Forkledd');

        const skjulPng = await bestiller.post(B + '/design/ny', skjema({ csrf: csrfB, type: 'annet', tittel: 'Forkledd2' },
            [{ navn: 'bilde.png', innhold: '<html>', type: 'image/png' }]));
        sjekkSant('HTML forkledd som PNG avvises', (skjulPng.sted || '').includes('filfeil=innhold'));

        const svg = await bestiller.post(B + '/design/ny', skjema({ csrf: csrfB, type: 'annet', tittel: 'Svg' },
            [{ navn: 'logo.svg', innhold: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', type: 'image/svg+xml' }]));
        const svgFil = (await filerPaa(idFra(svg)))[0];
        const svgSvar = await bestiller.hent(B + `/design/${idFra(svg)}/fil/${svgFil.id}`);
        sjekkSant('SVG serveres aldri innebygd (kan bære skript)',
            (svgSvar.headers.get('content-disposition') || '').startsWith('attachment'));
        sjekkSant('...og har en sandkasse', (svgSvar.headers.get('content-security-policy') || '').includes('sandbox'));

        const sti = await bestiller.post(B + '/design/ny', skjema({ csrf: csrfB, type: 'annet', tittel: 'Sti' },
            [{ navn: '../../../evil.png', innhold: png, type: 'image/png' }]));
        const stiFil = (await filerPaa(idFra(sti)))[0];
        sjekkSant('en sti i filnavnet fjernes', stiFil && !/[\\/]/.test(stiFil.opprinnelig_navn));
        sjekkSant('det lagrede navnet er tilfeldig, ikke brukerens',
            stiFil && /^[a-f0-9]{32}\.png$/.test(stiFil.lagret_filnavn));
        sjekk('filen havnet ikke utenfor bestillingens mappe',
            fs.existsSync(path.join(LAGRINGSROT, String(org.tenantId), 'evil.png')) ||
            fs.existsSync(path.join(LAGRINGSROT, 'evil.png')), false);

        // Norske tegn i filnavn (tidligere ødelagt til «HÃ¸stfest»).
        const norskNavn = 'Høstfest påmelding æøå.png';
        const norsk = await bestiller.post(B + '/design/ny', skjema({ csrf: csrfB, type: 'annet', tittel: 'Norsk navn' },
            [{ navn: norskNavn, innhold: png, type: 'image/png' }]));
        sjekk('norske tegn i filnavn bevares på designfiler',
            (await filerPaa(idFra(norsk))).map((f) => f.opprinnelig_navn), [norskNavn]);
        sjekkSant('...og vises riktig på siden',
            (await bestiller.hent(B + `/design/${idFra(norsk)}`)).tekst.includes(norskNavn));

        const exe = await bestiller.post(B + '/design/ny', skjema({ csrf: csrfB, type: 'annet', tittel: 'Exe' },
            [{ navn: 'virus.exe', innhold: 'MZ', type: 'application/x-msdownload' },
                { navn: 'skript.js', innhold: 'alert(1)', type: 'text/javascript' }]));
        sjekkSant('kjørbare filer avvises', (exe.sted || '').includes('filfeil=type'));
        sjekk('...og lagres ikke', (await filerPaa(idFra(exe))).length, 0);

        // ---- Filer som er for store (serveren startes med DESIGN_MAKS_MB=1) ----
        const stor = await bestiller.post(B + '/design/ny', skjema({ csrf: csrfB, type: 'annet', tittel: 'Stor fil' },
            [{ navn: 'stor.png', innhold: Buffer.concat([png, Buffer.alloc(1.6 * 1024 * 1024)]), type: 'image/png' }]));
        sjekkSant('en for stor fil gir en forklarende melding', (stor.sted || '').includes('filfeil=stor'));
        sjekk('...bestillingen ble likevel lagret', (await bestilling(idFra(stor))).tittel, 'Stor fil');
        sjekk('...uten fil', (await filerPaa(idFra(stor))).length, 0);

        // En gyldig fil FØR en som er for stor: multer avbryter og sletter begge, og
        // ingen av dem skal bli stående — heller ikke som en rad uten fil.
        const blandet = await bestiller.post(B + '/design/ny', skjema({ csrf: csrfB, type: 'annet', tittel: 'Blandet' }, [
            { navn: 'ok.png', innhold: png, type: 'image/png' },
            { navn: 'stor.png', innhold: Buffer.concat([png, Buffer.alloc(1.6 * 1024 * 1024)]), type: 'image/png' },
        ]));
        sjekk('gyldig fil + for stor fil gir en melding, ikke serverfeil',
            [blandet.status, (blandet.sted || '').includes('filfeil=stor')], [302, true]);
        sjekk('...bestillingen ble lagret, men uten noen av filene',
            [(await bestilling(idFra(blandet))).tittel, (await filerPaa(idFra(blandet))).length], ['Blandet', 0]);

        const mange = await bestiller.post(B + '/design/ny', skjema({ csrf: csrfB, type: 'annet', tittel: 'Mange' },
            Array.from({ length: 12 }, (_, i) => ({ navn: `f${i}.png`, innhold: png, type: 'image/png' }))));
        sjekkSant('for mange filer på en gang gir en melding', (mange.sted || '').includes('filfeil=antall'));

        const tmpMappe = path.join(LAGRINGSROT, String(org.tenantId), 'design', '_tmp');
        sjekk('ingen midlertidige filer ligger igjen etter avviste opplastinger',
            fs.existsSync(tmpMappe) ? fs.readdirSync(tmpMappe).length : 0, 0);

        // ---- Møtesiden ----
        const moteB = (await bestiller.hent(B + `/mote/${org.moteId}`)).tekst;
        sjekkSant('bestilleren ser design-kortet på møtet', moteB.includes(`/design/ny?mote=${org.moteId}`));
        sjekkSant('...med sin egen bestilling', moteB.includes(`/design/${id}`));
        sjekk('...men ikke en annens', moteB.includes(`/design/${andresId}`), false);
        // andresBestilling hører ikke til møtet, så den viser vi uansett ikke der;
        // koble en til møtet og sjekk at den holdes skjult for feil bestiller.
        await pool.query('UPDATE design_bestillinger SET meeting_id = ? WHERE id = ?', [org.moteId, andresId]);
        sjekk('en annens bestilling på samme møte vises ikke for bestilleren',
            (await bestiller.hent(B + `/mote/${org.moteId}`)).tekst.includes(`/design/${andresId}`), false);
        sjekkSant('designeren ser begge på møtet',
            (await designer.hent(B + `/mote/${org.moteId}`)).tekst.includes(`/design/${andresId}`));
        sjekk('medlem uten tilgang ser ikke kortet', (await medlem.hent(B + `/mote/${org.moteId}`)).tekst.includes('/design/ny'), false);
        sjekk('tittelen med skript er escapet også på møtesiden',
            (await designer.hent(B + `/mote/${org.moteId}`)).tekst.includes('<script>alert(1)</script>'), false);

        // ---- Be om endring, avbryte, åpne igjen ----
        const utenTekst = await bestiller.post(B + `/design/${id}/status`, { csrf: csrfB, handling: 'endring', tekst: ' ' });
        sjekkSant('en endringsforespørsel uten tekst avvises', (utenTekst.sted || '').includes('feil=tekst'));
        sjekk('...og status er fortsatt «levert»', (await bestilling(id)).status, 'levert');
        sjekk('designeren kan ikke be om endring på egen leveranse',
            (await designer.post(B + `/design/${id}/status`, { csrf: csrfD, handling: 'endring', tekst: 'x' })).status, 403);
        await bestiller.post(B + `/design/${id}/status`, { csrf: csrfB, handling: 'endring', tekst: 'Større logo' });
        sjekk('med tekst åpnes bestillingen igjen', (await bestilling(id)).status, 'pagar');
        const trad = (await pool.query('SELECT hendelse, tekst FROM design_kommentarer WHERE bestilling_id = ? ORDER BY id', [id]))[0];
        sjekkSant('endringsønsket ligger i tråden', trad.some((k) => k.hendelse === 'endring' && k.tekst === 'Større logo'));

        await bestiller.post(B + `/design/${id}/status`, { csrf: csrfB, handling: 'avbryt' });
        sjekk('bestilleren kan avbryte', (await bestilling(id)).status, 'avbrutt');
        const lever403 = await designer.post(B + `/design/${id}/lever`, skjema({ csrf: csrfD, tekst: 'x' }));
        sjekkSant('en avbrutt bestilling kan ikke leveres (tilbake med forklaring)',
            lever403.status === 302 && (lever403.sted || '').includes('feil=status'));
        sjekk('...og ingen levering ble registrert', (await bestilling(id)).status, 'avbrutt');
        const rediger403 = await bestiller.post(B + `/design/${id}/rediger`, { csrf: csrfB, tittel: 'Ny', type: 'plakat' });
        sjekkSant('...eller redigeres', rediger403.status === 302 && (rediger403.sted || '').includes('feil=status'));
        sjekk('...og tittelen er uendret', (await bestilling(id)).tittel, ondTittel);
        await bestiller.post(B + `/design/${id}/status`, { csrf: csrfB, handling: 'apne' });
        sjekk('den kan åpnes igjen', (await bestilling(id)).status, 'ny');

        // Redigering, og at frist og møte kan endres.
        await bestiller.post(B + `/design/${id}/rediger`, {
            csrf: csrfB, tittel: 'Nytt navn', type: 'video', beskrivelse: 'x', meetingId: '', frist: '2099-05-05',
        });
        const redigert = await bestilling(id);
        sjekk('bestilleren kan redigere en åpen bestilling',
            [redigert.tittel, redigert.type, redigert.meeting_id, redigert.frist], ['Nytt navn', 'video', null, '2099-05-05']);

        // ---- Foreldet side: du har lov, men bestillingen har skiftet status ----
        {
            const nyId = idFra(await bestiller.post(B + '/design/ny', skjema({ csrf: csrfB, type: 'annet', tittel: 'Foreldet side' },
                [{ navn: 'ref.png', innhold: png, type: 'image/png' }])));
            const refId = (await filerPaa(nyId))[0].id;
            await designer.post(B + `/design/${nyId}/lever`, skjema({ csrf: csrfD, tekst: 'ferdig' }, [{ navn: 'a.png', innhold: png, type: 'image/png' }]));
            const erFeilStatus = (r) => r.status === 302 && (r.sted || '').includes('feil=status');

            const avbrytEtterLevert = await bestiller.post(B + `/design/${nyId}/status`, { csrf: csrfB, handling: 'avbryt' });
            sjekkSant('avbryte en bestilling som allerede er levert gir forklaring, ikke 403', erFeilStatus(avbrytEtterLevert));
            sjekk('...og den er fortsatt levert', (await bestilling(nyId)).status, 'levert');
            sjekkSant('redigere etter levering gir forklaring',
                erFeilStatus(await bestiller.post(B + `/design/${nyId}/rediger`, { csrf: csrfB, tittel: 'X', type: 'annet' })));
            sjekkSant('legge ved filer etter levering gir forklaring',
                erFeilStatus(await bestiller.post(B + `/design/${nyId}/filer`, skjema({ csrf: csrfB }, [{ navn: 'sen.png', innhold: png, type: 'image/png' }]))));
            sjekk('...og filen ble ikke lagret', (await filerPaa(nyId)).filter((f) => f.opprinnelig_navn === 'sen.png').length, 0);
            sjekkSant('fjerne eget referansemateriale etter levering gir forklaring',
                erFeilStatus(await bestiller.post(B + `/design/${nyId}/fil/${refId}/slett`, { csrf: csrfB })));
            sjekk('...og filen står igjen', (await filerPaa(nyId)).some((f) => f.id === refId), true);

            // Dobbeltklikk på «Be om endring»: den andre forespørselen kommer etter at den første lyktes.
            await bestiller.post(B + `/design/${nyId}/status`, { csrf: csrfB, handling: 'endring', tekst: 'Endre' });
            const dobbelt = await bestiller.post(B + `/design/${nyId}/status`, { csrf: csrfB, handling: 'endring', tekst: 'Endre' });
            sjekkSant('et dobbeltklikk på «Be om endring» gir forklaring, ikke 403', erFeilStatus(dobbelt));
            sjekk('...og det ble bare registrert én endringsforespørsel',
                (await pool.query("SELECT COUNT(*) n FROM design_kommentarer WHERE bestilling_id = ? AND hendelse = 'endring'", [nyId]))[0][0].n, 1);

            // Rollen avgjør fortsatt: den som ALDRI har lov får 403, uansett status.
            sjekk('feil rolle er fortsatt 403 (bestiller kan aldri levere)',
                (await bestiller.post(B + `/design/${nyId}/lever`, skjema({ csrf: csrfB, tekst: 'x' }))).status, 403);
            sjekk('feil rolle er fortsatt 403 (designer kan aldri be om endring)',
                (await designer.post(B + `/design/${nyId}/status`, { csrf: csrfD, handling: 'endring', tekst: 'x' })).status, 403);
        }

        // ---- Språket i <html lang>: følger brukeren, ikke en hardkodet verdi ----
        // 46 eldre maler hadde lang="no" uansett, så en skjermleser leste tysk og
        // engelsk innhold med norsk uttale.
        {
            const langPaa = async (okt, sti) => ((await okt.hent(B + sti)).tekst.match(/<html lang="([^"]+)"/) || [])[1];
            const spraakToken = csrfFra((await bestiller.hent(B + '/min-konto')).tekst);
            sjekk('standard er norsk', [await langPaa(bestiller, '/design'), await langPaa(bestiller, '/')], ['nb', 'nb']);
            await bestiller.post(B + '/min-konto/sprak', { csrf: spraakToken, sprak: 'de', tilbake: B + '/' });
            sjekk('bytter brukeren til tysk, følger både nye og gamle sider',
                [await langPaa(bestiller, '/design'), await langPaa(bestiller, '/'), await langPaa(bestiller, '/min-konto'),
                    await langPaa(bestiller, `/mote/${org.moteId}`)], ['de', 'de', 'de', 'de']);
            sjekk('en uinnlogget side får norsk', await langPaa(lagOkt(basis), '/logg-inn'), 'nb');
            sjekk('en annen bruker påvirkes ikke', await langPaa(bestiller2, '/design'), 'nb');
            await bestiller.post(B + '/min-konto/sprak', { csrf: spraakToken, sprak: 'nb', tilbake: B + '/' });
            sjekk('...og tilbake til norsk', await langPaa(bestiller, '/design'), 'nb');
        }

        // ---- Skjemaet: typen må velges bevisst ----
        // «Plakat» som forhåndsvalg ga «Plakat» også til den som bare skrev en tittel
        // og trykket send, selv om det var en video.
        {
            const radioer = (html) => html.match(/<input type="radio" name="type"[^>]*>/g) || [];
            const nyHtml = (await bestiller.hent(B + '/design/ny')).tekst;
            sjekk('skjemaet har én radio per type', radioer(nyHtml).length, designRepo.TYPER.length);
            sjekk('...ingen er forhåndsvalgt', radioer(nyHtml).filter((r) => /\bchecked\b/.test(r)).length, 0);
            sjekk('...og alle er påkrevd', radioer(nyHtml).filter((r) => /\brequired\b/.test(r)).length, designRepo.TYPER.length);
            sjekkSant('huskelisten står under beskrivelsen', nyHtml.includes('Husk: hva det gjelder'));

            // Å redigere en eksisterende bestilling skal beholde typen den har.
            const valgt = radioer((await bestiller.hent(B + `/design/${id}`)).tekst).filter((r) => /\bchecked\b/.test(r));
            sjekk('redigering beholder bestillingens lagrede type', valgt.length === 1 && /value="video"/.test(valgt[0]), true);

            // Nettleseren stopper en innsending uten type, men serveren skal tåle å bli omgått.
            const utenType = await bestiller.post(B + '/design/ny', skjema({ csrf: csrfB, tittel: 'Uten type' }));
            sjekk('serveren tåler en innsending uten type (blir «annet»)',
                [utenType.status, (await bestilling(idFra(utenType))).type], [302, 'annet']);
        }

        // ---- Ugyldige id-er ----
        for (const sti of ['/design/abc', '/design/999999', '/design/1e9', '/design/-1', '/design/0', '/design/abc/fil/x', `/design/${id}/fil/abc`]) {
            const r = await bestiller.hent(B + sti);
            sjekk(`${sti} gir 404`, r.status, 404);
            sjekk(`${sti} lekker ingen stacktrace`, /at [A-Za-z]+ \(|node_modules|\/Users\//.test(r.tekst), false);
        }

        // ---- Tilgangen følger avkryssingene, med én gang ----
        const adminToken = csrfFra((await adminOkt.hent(B + `/admin-personer?rediger=${org.medlemId}`)).tekst);
        const lagre = (okt, token, id2, epost, ekstra) => okt.post(B + '/admin-personer/lagre',
            { csrf: token, id: String(id2), navn: 'Medlem', epost, rolle: 'member', ...ekstra });
        sjekk('medlem har ikke tilgang først', (await medlem.hent(B + '/design')).status, 403);
        await lagre(adminOkt, adminToken, org.medlemId, org.medlemEpost, { designSkjema: '1', kanBestilleDesign: '1' });
        sjekk('etter avkryssing slipper medlem inn — uten å logge inn på nytt', (await medlem.hent(B + '/design')).status, 200);
        await lagre(adminOkt, adminToken, org.medlemId, org.medlemEpost, {});
        sjekk('et skjema UTEN designfeltene rører ikke avkryssingene', (await medlem.hent(B + '/design')).status, 200);
        await lagre(adminOkt, adminToken, org.medlemId, org.medlemEpost, { designSkjema: '1' });
        sjekk('fjernes avkryssingen, mister medlem tilgangen med én gang', (await medlem.hent(B + '/design')).status, 403);

        // Ansatt kan ikke gi seg selv — eller andre over seg — noe via en admin.
        const ansattToken = csrfFra((await ansattOkt.hent(B + '/admin-personer')).tekst);
        const mot = await lagre(ansattOkt, ansattToken, org.adminId, org.epost, { designSkjema: '1', erDesigner: '1' });
        sjekkSant('ansatt kan ikke endre en admin sine avkryssinger', (mot.sted || '').includes('feil=rolle'));
        sjekk('...og admin fikk ingen designer-tilgang',
            (await usersRepo.hentDesignTilgang(org.tenantId, org.adminId)).erDesigner, false);
        sjekk('medlem kan ikke bruke personsiden i det hele tatt',
            (await lagre(medlem, medlemToken, org.medlemId, org.medlemEpost, { designSkjema: '1', erDesigner: '1' })).status, 403);
        sjekk('...og fikk ingen tilgang av forsøket', (await medlem.hent(B + '/design')).status, 403);

        // Fjernes designerens avkryssing, mister de innsyn i andres bestillinger.
        await usersRepo.settDesignTilgang(org.tenantId, org.designerId, { kanBestille: false, erDesigner: false });
        sjekk('en som ikke lenger er designer får 403', (await designer.hent(B + '/design')).status, 403);
        await usersRepo.settDesignTilgang(org.tenantId, org.designerId, { kanBestille: false, erDesigner: true });

        // ---- Forsiden: snarvei og status ----
        {
            const brikker = (html) => Object.fromEntries(
                [...html.matchAll(/design-brikke (ny|pagar|forsinket|levert)"[^>]*>\s*<span[^>]*>[^<]*<\/span>\s*<strong>(\d+)<\/strong>/g)]
                    .map((m) => [m[1], Number(m[2])]));
            const etikett = (html, klasse) =>
                ((html.match(new RegExp('design-brikke ' + klasse + '"[^>]*>\\s*<span[^>]*>([^<]*)</span>')) || [])[1] || '').trim();

            // En helt ny bestiller med kjent tilstand, så tallene kan sjekkes nøyaktig og
            // ikke drukner i det de andre testene har lagt igjen.
            const fb = await usersRepo.opprettInvitasjon(org.tenantId,
                { navn: 'Forside', epost: `forside@${org.slug}.local`, rolle: 'member' });
            await usersRepo.settPassordOgAktiver(fb.id, bcrypt.hashSync(PASSORD, 10));
            await usersRepo.settDesignTilgang(org.tenantId, fb.id, { kanBestille: true, erDesigner: false });
            const forside = await logginn(`forside@${org.slug}.local`);
            const lag = async (felt, status) => {
                const oid = await designRepo.opprett(org.tenantId, { bestiltAv: fb.id, type: 'annet', tittel: 'F', ...felt });
                if (status) await designRepo.settStatus(org.tenantId, oid, ['ny'], status);
                return oid;
            };

            const tomHtml = (await forside.hent(B + '/')).tekst;
            sjekkSant('kortet står på forsiden, med snarvei til skjemaet, selv uten bestillinger',
                tomHtml.includes('design-forside') && tomHtml.includes(`href="${B}/design/ny"`));
            sjekk('...og sier at ingenting er åpent',
                [Object.keys(brikker(tomHtml)).length, tomHtml.includes('Ingen åpne bestillinger nå.')], [0, true]);

            await lag({}, null);                         // venter
            await lag({ frist: '2020-01-01' }, null);    // venter, og forsinket
            await lag({ frist: '2099-01-01' }, 'pagar');
            await lag({}, 'levert');
            const gammel = await lag({}, 'levert');
            await pool.query('UPDATE design_bestillinger SET endret = DATE_SUB(NOW(), INTERVAL 20 DAY) WHERE id = ?', [gammel]);
            await lag({ frist: '2020-01-01' }, 'avbrutt');

            const html = (await forside.hent(B + '/')).tekst;
            sjekk('tallene på kortet stemmer (andres bestillinger teller ikke)',
                brikker(html), { ny: 2, pagar: 1, forsinket: 1, levert: 1 });
            sjekk('bestilleren ser «Venter», ikke designerens «Nye»', [etikett(html, 'ny'), html.includes('>Nye<')], ['Venter', false]);
            sjekkSant('brikkene lenker til bestillingslisten', html.includes(`class="design-brikke ny" href="${B}/design"`));

            // Designeren: hele organisasjonens tall, og ingen bestillingsknapp.
            const dHtml = (await designer.hent(B + '/')).tekst;
            const [[{ n: alleNye }]] = await pool.query(
                "SELECT COUNT(*) AS n FROM design_bestillinger WHERE tenant_id = ? AND status = 'ny'", [org.tenantId]);
            sjekk('designeren ser tallet for HELE organisasjonen', brikker(dHtml).ny, alleNye);
            sjekk('...som «Nye», og uten bestillingsknapp (en ren designer kan ikke bestille)',
                [etikett(dHtml, 'ny'), dHtml.includes(`href="${B}/design/ny"`)], ['Nye', false]);

            // Uten avkryssing ser man ikke kortet, uansett tilgangsnivå.
            for (const [navn, okt] of [['medlem uten avkryssing', medlem], ['admin uten avkryssing', adminOkt]]) {
                sjekk(`${navn} ser ikke kortet`, (await okt.hent(B + '/')).tekst.includes('design-forside'), false);
            }
        }

        // ---- Mellom organisasjoner ----
        const overGrensen = await bestiller.hent(`/t/${annen.slug}/design`);
        sjekkSant('en økt fra én organisasjon gir ikke design i en annen',
            overGrensen.status === 302 && (overGrensen.sted || '').includes(annen.slug) && (overGrensen.sted || '').endsWith('/logg-inn'));
        const annenDesigner = await logginn(annen.designerEpost).catch(() => null);
        // (den andre organisasjonens innlogging skjer på ITS sti)
        const annenOkt = lagOkt(basis);
        await annenOkt.post(`/t/${annen.slug}/logg-inn`, { epost: annen.designerEpost, passord: PASSORD });
        sjekk('en designer i en annen organisasjon får ikke se denne bestillingen',
            (await annenOkt.hent(`/t/${annen.slug}/design/${id}`)).status, 404);
        sjekk('...og heller ikke filene', (await annenOkt.hent(`/t/${annen.slug}/design/${id}/fil/${levertFil.id}`)).status, 404);
        void annenDesigner;

        // ---- Sletting ----
        const filerFoerSlett = await filerPaa(id);
        const slett = await designer.post(B + `/design/${id}/slett`, { csrf: csrfD });
        sjekk('designeren kan slette bestillingen', [slett.status, await bestilling(id)], [302, undefined]);
        sjekk('...og filene er borte fra disk', fs.existsSync(mappe(id)), false);
        sjekkSant('...filene fantes før', filerFoerSlett.length > 0);
        sjekk('en organisasjon kan ikke slette en annens bestilling via sin egen sti',
            (await annenOkt.post(`/t/${annen.slug}/design/${andresId}/slett`, { csrf: csrfFra((await annenOkt.hent(`/t/${annen.slug}/design`)).tekst) })).status, 404);
        sjekkSant('...bestillingen står igjen', await bestilling(andresId));
    }

    // ---------------------------------------------------------------
    overskrift('Matplanlegging: kjøkkentjeneste');
    // ---------------------------------------------------------------
    // Boksen er skjult for de fleste i malen — men et skjult skjema er ikke
    // et stengt endepunkt (samme lærdom som designbestillingene). Hvert
    // forsøk under sjekkes derfor BÅDE på responsen OG på at ingenting
    // faktisk ble lagret.
    {
        const logginn = async (epost) => { const o = lagOkt(basis); await o.post(B + '/logg-inn', { epost, passord: PASSORD }); return o; };
        const adminOkt = await logginn(org.epost);
        const kokkOkt = await logginn(org.kokkEpost);
        const medlemOkt = await logginn(org.medlemEpost); // helt vanlig konto, IKKE tildelt kjøkkenrollen
        const annenOkt = await logginn(annen.epost);

        // Eget møte, ikke org.moteId — unngår å arve tildelinger andre
        // seksjoner allerede har satt opp der.
        const matMoteId = await meetingsRepo.opprett(org.tenantId, { dato: '2099-02-01', tid: '11:00', tittel: 'Mattest', notat: '' });
        await meetingsRepo.settTildelinger(org.tenantId, matMoteId, [{ roleId: org.kjokkenRolleId, userId: org.kokkId }]);
        const matSti = `${B}/mote/${matMoteId}`;

        const uinnlogget = lagOkt(basis);
        const rUinnlogget = await uinnlogget.post(`${matSti}/mat/oppgave`, { tekst: 'x' });
        sjekk('uinnlogget POST til en mat-rute sender til innlogging',
            rUinnlogget.status === 302 && (rUinnlogget.sted || '').endsWith('/logg-inn'), true);

        const medlemSide = await medlemOkt.hent(matSti);
        sjekk('medlem uten kjøkkenrolle ser ikke mat-boksen på siden', medlemSide.tekst.includes('🍽'), false);
        const csrfMedlem = csrfFra(medlemSide.tekst); // token fra en annen form på siden — csrf er sesjonsbundet, ikke skjemaspesifikt
        sjekkSant('fant likevel et gyldig csrf-token på siden (toppmenyens språkvalg)', csrfMedlem);

        const medlemForsokMeny = await medlemOkt.post(`${matSti}/mat/detaljer`, { csrf: csrfMedlem, meny: 'HACKET', antall: '999' });
        sjekk('medlem uten tilgang: mat/detaljer gir ingen effekt (redirect)', medlemForsokMeny.status, 302);
        const medlemForsokOppgave = await medlemOkt.post(`${matSti}/mat/oppgave`, { csrf: csrfMedlem, tekst: 'HACKET OPPGAVE' });
        sjekk('medlem uten tilgang: mat/oppgave gir ingen effekt (redirect)', medlemForsokOppgave.status, 302);

        const kokkSide = await kokkOkt.hent(matSti);
        sjekk('...menyen ble ALDRI satt av medlemmets forsøk', kokkSide.tekst.includes('HACKET'), false);
        sjekk('...oppgaven ble ALDRI lagt til av medlemmets forsøk', kokkSide.tekst.includes('HACKET OPPGAVE'), false);
        sjekkSant('kokken (som faktisk har tilgang) ser mat-boksen', kokkSide.tekst.includes('🍽'));
        const csrfKokk = csrfFra(kokkSide.tekst);

        const kokkLagrer = await kokkOkt.post(`${matSti}/mat/detaljer`, { csrf: csrfKokk, meny: 'Kaffe og kake', antall: '40' });
        sjekk('kokken selv kan lagre meny og antall', kokkLagrer.status, 302);
        sjekkSant('...og menyen ble faktisk lagret', (await kokkOkt.hent(matSti)).tekst.includes('Kaffe og kake'));

        const utenToken = await kokkOkt.post(`${matSti}/mat/oppgave`, { tekst: 'uten token' });
        sjekk('POST uten csrf-token avvises', utenToken.status, 302);
        const feilToken = await kokkOkt.post(`${matSti}/mat/oppgave`, { csrf: '0'.repeat(32), tekst: 'feil token' });
        sjekk('POST med feil csrf-token avvises', feilToken.status, 302);
        const etterCsrfForsok = await kokkOkt.hent(matSti);
        sjekk('...ingen av de to ble lagt til', /uten token|feil token/.test(etterCsrfForsok.tekst), false);

        sjekkSant('admin ser mat-boksen UTEN å være tildelt kjøkkenrollen selv', (await adminOkt.hent(matSti)).tekst.includes('🍽'));

        // Samme forsvar som resten av appen: session.user.tenantId sjekkes mot
        // req.tenant.id FØR mat-koden i det hele tatt kjører.
        const kryssForsok = await annenOkt.post(`${matSti}/mat/detaljer`, { csrf: csrfKokk, meny: 'FRA EN ANNEN ORGANISASJON', antall: '1' });
        sjekk('en bruker fra en annen organisasjon avvises på As møte-sti', kryssForsok.status, 302);
        sjekk('...og har ingen effekt', (await kokkOkt.hent(matSti)).tekst.includes('FRA EN ANNEN ORGANISASJON'), false);

        // Selve opprettelses-RUTEN (src/routes/admin.js), ikke bare repoet
        // direkte — dette er den ekte hooken en bruker faktisk går gjennom.
        await matRepo.leggTilMal(org.tenantId, 'HTTP-test: handle inn');
        const adminSide = await adminOkt.hent(B + '/admin');
        const csrfAdmin = csrfFra(adminSide.tekst);
        const nyttMoteSvar = await adminOkt.post(B + '/admin/nytt-mote', { csrf: csrfAdmin, dato: '2099-03-01', tid: '11:00', tittel: 'Nytt via ruten', notat: '' });
        const nyId = Number(((nyttMoteSvar.sted || '').match(/\/mote\/(\d+)\/rediger/) || [])[1]);
        sjekkSant('nytt møte opprettet via HTTP-ruten', Number.isInteger(nyId) && nyId > 0);
        sjekk('...fikk mat-malen kopiert inn automatisk (via den ekte ruten, ikke bare repoet)',
            (await adminOkt.hent(`${B}/mote/${nyId}`)).tekst.includes('HTTP-test: handle inn'), true);
    }

    // ---------------------------------------------------------------
    overskrift('Egendomene: kan ikke registrere installasjonens eget vertsnavn');
    // ---------------------------------------------------------------
    // Denne testen treffer den EKTE HTTP-ruten, ikke bare repofunksjonen —
    // se test-tilgang.js for selve valideringslogikken. Klienten her snakker
    // med `basis` (http://127.0.0.1:<port>), så for akkurat DENNE
    // forespørselen ER 127.0.0.1 appens eget vertsnavn — nøyaktig situasjonen
    // som faktisk oppsto (se CHANGELOG 1.43.1/tilsvarende).
    {
        const urlSide = await okt.hent(B + '/admin-url');
        const csrfUrl = csrfFra(urlSide.tekst);

        const forsokEget = await okt.post(B + '/admin-url/lagre', { csrf: csrfUrl, customDomain: '127.0.0.1' });
        sjekk('forsøk på installasjonens eget vertsnavn gir 200 med feilmelding (ikke en redirect som om det lyktes)',
            forsokEget.status, 200);
        sjekkSant('...og en feilmelding vises', /melding feil/.test(forsokEget.tekst));
        sjekk('...og INGENTING ble lagret',
            (await tenantsRepo.hentTenantVedId(org.tenantId)).customDomain, null);

        const forsokGarbage = await okt.post(B + '/admin-url/lagre', { csrf: csrfUrl, customDomain: 'to ord' });
        sjekk('et ugyldig domene avvises også via den ekte ruten', forsokGarbage.status, 200);
        sjekk('...fortsatt ingenting lagret', (await tenantsRepo.hentTenantVedId(org.tenantId)).customDomain, null);

        const gyldig = await okt.post(B + '/admin-url/lagre', { csrf: csrfUrl, customDomain: 'test-egendomene-ok.no' });
        sjekk('et EKTE domene lagres fortsatt normalt (fiksen stopper ikke den vanlige bruken)',
            gyldig.status, 302);
        sjekk('...og står lagret', (await tenantsRepo.hentTenantVedId(org.tenantId)).customDomain, 'test-egendomene-ok.no');

        // ---------- Samme vern for et VANLIG domenenavn, ikke bare 127.0.0.1 ----------
        // 127.0.0.1 er også en IP-adresse og ville blitt stoppet av DEN sjekken
        // alene — dette beviser at selve req.hostname-vernet virker, uavhengig
        // av IP-/localhost-sjekkene. Se beMedVertsnavn() over for hvorfor dette
        // må gjøres med en rå http.request i stedet for fetch(). Både
        // innlogging OG csrf-token må hentes i DENNE sesjonen — csrf er
        // sesjonsbundet, en token fra `okt` sin egen sesjon ville bare gitt
        // «CSRF avvist» (også en 302, men av feil grunn).
        const port = Number(new URL(basis).port);
        const eksterntNavn = 'plattform-selv.eksempel-installasjon.no';
        const innloggingMedVertsnavn = await beMedVertsnavn(port, B + '/logg-inn', eksterntNavn,
            { metode: 'POST', felter: { epost: org.epost, passord: PASSORD } });
        sjekkSant('innlogging med et vilkårlig Host-navn fungerer uendret (cookien bryr seg ikke om Host)',
            innloggingMedVertsnavn.status === 302 && innloggingMedVertsnavn.kake);
        const urlSideEkstern = await beMedVertsnavn(port, B + '/admin-url', eksterntNavn, { kake: innloggingMedVertsnavn.kake });
        const csrfEkstern = csrfFra(urlSideEkstern.tekst);
        sjekkSant('fant csrf-token i DENNE (spoofede) sesjonen', csrfEkstern);
        // cookie-session koder HELE sesjonen inn i selve cookien og skriver
        // en NY signert cookie hver gang sesjonen endres (her: første gang
        // csrf-tokenet genereres) — den forrige (fra innloggingen) er da
        // foreldet. Bruker man den likevel, leser sjekkCsrf et `session.csrf`
        // som ikke stemmer med tokenet nettopp hentet fra siden, og POST-en
        // avvises som forfalsket CSRF — IKKE fordi domenesjekken fanget den.
        // (Fanget under utviklingen av nettopp denne testen: den falt likt
        // enten domenesjekken virket eller ikke, helt til kakene ble kjedet
        // riktig — se sabotasjen «ruten sender aldri med noen egneVerter».)
        const kakeEkstern = urlSideEkstern.kake || innloggingMedVertsnavn.kake;
        const forsokEksternNavn = await beMedVertsnavn(port, B + '/admin-url/lagre', eksterntNavn,
            { metode: 'POST', felter: { csrf: csrfEkstern, customDomain: eksterntNavn }, kake: kakeEkstern });
        sjekk('et vanlig (ikke-IP) domenenavn som er LIK forespørselens EGEN Host avvises også',
            forsokEksternNavn.status, 200);
        sjekkSant('...med feilmelding', /melding feil/.test(forsokEksternNavn.tekst));
        sjekk('...og ble ikke lagret (fortsatt forrige gyldige verdi)',
            (await tenantsRepo.hentTenantVedId(org.tenantId)).customDomain, 'test-egendomene-ok.no');
    }

    // ---------------------------------------------------------------
    overskrift('aaPanel: feilen fra kontrollpanelet vises ikke for organisasjonens admin');
    // ---------------------------------------------------------------
    // Serveren her har AAPANEL_URL mot en port ingen lytter på. Før 1.51 sto hele
    // feilen i meldingen til admin — med adressen til kontrollpanelet for HELE
    // serveren, inngangsstien inkludert. Organisasjonen har et domene fra over.
    {
        const csrfUrl = csrfFra((await okt.hent(B + '/admin-url')).tekst);
        const nettsted = await okt.post(B + '/admin-url/opprett-nettsted', { csrf: csrfUrl });
        const ssl = await okt.post(B + '/admin-url/hent-ssl', { csrf: csrfUrl });
        for (const [navn, r] of [['opprett nettsted', nettsted], ['hent SSL', ssl]]) {
            sjekk(`${navn}: admin ser verken panelets adresse eller inngangssti`,
                [r.status, r.tekst.includes(AAPANEL_STI), r.tekst.includes('127.0.0.1:1')], [200, false, false]);
            sjekkSant(`${navn}: ...men får en feilmelding`, /class="melding feil"/.test(r.tekst));
        }
        await new Promise((r) => setTimeout(r, 400)); // FEILLOGG_FLUSH_MS=100
        const [rader] = await pool.query('SELECT melding FROM feillogg WHERE siste_tenant_id = ? AND melding LIKE ?', [org.tenantId, 'aaPanel:%']);
        sjekk('...detaljene står i feilloggen for master-admin (begge)',
            [rader.length, rader.every((r) => r.melding.includes(AAPANEL_STI))], [2, true]);
    }

    // ---------------------------------------------------------------
    overskrift('Nettleserfeil: avgrenset rapportering til feilloggen');
    // ---------------------------------------------------------------
    {
        const sti = B + '/nettleserfeil';
        const stand = await okt.hent(`${B}/mote/${org.moteId}/stand`);
        const token = (stand.tekst.match(/data-side="moteStand" data-csrf="([a-f0-9]+)"/) || [])[1];
        const rapport = { csrf: token, side: 'moteStand', hendelse: 'feil', type: 'TypeError', fil: '', linje: 99407, kolonne: 17 };
        const send = (felter = {}) => okt.postJson(sti, { ...rapport, ...felter });
        sjekk('rapportering krever innlogging, CSRF og gyldig kodeplassering',
            [(await lagOkt(basis).postJson(sti, rapport)).status, (await send({ csrf: 'feil' })).status,
                (await send({ side: 'fremmedSide' })).status, (await send({ fil: '/t/privat/ukjent.js' })).status], [403, 403, 404, 400]);
        const statuser = [];
        for (let i = 0; i < 9; i++) {
            const felter = { linje: i === 0 ? 99408 : 99407, melding: 'privat nettlesertekst', stack: 'privat stack' };
            statuser.push((await send(felter)).status);
        }
        sjekk('gyldige rapporter tas imot og avgrenses per bruker', statuser, [...Array(8).fill(204), 429]);
        await new Promise((r) => setTimeout(r, 400));
        const [rader] = await pool.query(
            "SELECT melding, antall, stack, sti, varsel_fra_antall FROM feillogg WHERE kilde = 'nettleser' AND siste_tenant_id = ? ORDER BY melding",
            [org.tenantId]);
        sjekk('samme sted grupperes, ulike linjer skilles, bare kodeplassering lagres og feilen kan varsles', rader,
            [99407, 99408].map((linje, i) => ({
                melding: `TypeError · JavaScript · moteStand (HTML):${linje}:17`, antall: i === 0 ? 7 : 1, stack: null, sti: null, varsel_fra_antall: 0,
            })));
    }

    // ---------------------------------------------------------------
    overskrift('Sesjon-revalidering: en ALLEREDE INNLOGGET økt mister/får tilgang med én gang');
    // ---------------------------------------------------------------
    // Dette treffer den EKTE HTTP-ruten (adminUsers.js sine deaktiver/
    // lagre/slett), ikke bare middlewaren i isolasjon — se test-tilgang.js
    // for selve revaliderBruker()-logikken. Tre UAVHENGIGE kontoer, én per
    // scenario: revalidering som avviser (deaktivert/slettet) logger sesjonen
    // helt ut (session.user = null, se loggUt() i kreverInnlogget/kreverRolle)
    // — gjenbruker man den kaken etterpå, tester man bare «er jeg logget ut»
    // på nytt, ikke reaktivering. Nedgradering er derimot INGEN avvisning
    // (kontoen er fortsatt aktiv) — det er der selvhelbredingen faktisk vises.
    {
        const hash = bcrypt.hashSync(PASSORD, 10);
        const personerSide = await okt.hent(B + '/admin-personer');
        const csrfPersoner = csrfFra(personerSide.tekst);

        // ---------- A: deaktivert underveis — økten skal miste tilgang UMIDDELBART ----------
        const brukerA = await usersRepo.opprettInvitasjon(org.tenantId, { navn: 'Revalider A', epost: `revalider-a@${org.slug}.local`, rolle: 'member' });
        await usersRepo.settPassordOgAktiver(brukerA.id, hash);
        const oktA = lagOkt(basis);
        await oktA.post(B + '/logg-inn', { epost: `revalider-a@${org.slug}.local`, passord: PASSORD });
        sjekk('A: har tilgang til en vanlig side før noe skjer', (await oktA.hent(B + '/mine-datoer')).status, 200);

        const deaktiverSvar = await okt.post(B + '/admin-personer/deaktiver', { csrf: csrfPersoner, id: brukerA.id });
        sjekk('admin kan deaktivere via den ekte ruten', deaktiverSvar.status, 302);
        sjekk('A: DEN SAMME (fortsatt cookiede) økten mister tilgang UTEN at 30 dager har gått',
            (await oktA.hent(B + '/mine-datoer')).status, 302);
        const nyInnloggingA = await lagOkt(basis).post(B + '/logg-inn', { epost: `revalider-a@${org.slug}.local`, passord: PASSORD });
        sjekk('...og en helt NY innlogging med riktig passord avvises også (kontoen er deaktivert)',
            nyInnloggingA.status !== 302 || /logg-inn/.test(nyInnloggingA.sted || ''), true);

        // ---------- B: nedgradert underveis, FORTSATT AKTIV — selve hendelsen fra funnet ----------
        const brukerB = await usersRepo.opprettInvitasjon(org.tenantId, { navn: 'Revalider B', epost: `revalider-b@${org.slug}.local`, rolle: 'admin' });
        await usersRepo.settPassordOgAktiver(brukerB.id, hash);
        const oktB = lagOkt(basis);
        await oktB.post(B + '/logg-inn', { epost: `revalider-b@${org.slug}.local`, passord: PASSORD });
        sjekk('B: admin-kontoen kommer inn på en admin-only side før noe skjer',
            (await oktB.hent(B + '/admin-roller')).status, 200);

        const nedgraderSvar = await okt.post(B + '/admin-personer/lagre', {
            csrf: csrfPersoner, id: brukerB.id, navn: 'Revalider B', epost: `revalider-b@${org.slug}.local`, rolle: 'member',
        });
        sjekk('admin kan nedgradere via den ekte ruten', nedgraderSvar.status, 302);
        sjekk('B: DEN SAMME økten (aldri logget ut, aldri logget inn på nytt) mister admin-tilgang MED ÉN GANG',
            (await oktB.hent(B + '/admin-roller')).status === 200, false);
        sjekk('...men er fortsatt innlogget som et vanlig medlem (ikke kastet ut helt)',
            (await oktB.hent(B + '/mine-datoer')).status, 200);

        // ---------- C: slettet underveis, aldri deaktivert først ----------
        const brukerC = await usersRepo.opprettInvitasjon(org.tenantId, { navn: 'Revalider C', epost: `revalider-c@${org.slug}.local`, rolle: 'member' });
        await usersRepo.settPassordOgAktiver(brukerC.id, hash);
        const oktC = lagOkt(basis);
        await oktC.post(B + '/logg-inn', { epost: `revalider-c@${org.slug}.local`, passord: PASSORD });
        sjekk('C: har tilgang før noe skjer', (await oktC.hent(B + '/mine-datoer')).status, 200);

        const slettSvar = await okt.post(B + '/admin-personer/slett', { csrf: csrfPersoner, id: brukerC.id });
        sjekk('admin kan slette via den ekte ruten', slettSvar.status, 302);
        sjekk('C: DEN SAMME økten (kontoen finnes ikke lenger) mister tilgang MED ÉN GANG',
            (await oktC.hent(B + '/mine-datoer')).status, 302);
    }

    // ---------------------------------------------------------------
    overskrift('Kalenderlenker på forsiden: hver knapp peker til en feed som faktisk svarer');
    // ---------------------------------------------------------------
    // Ikke bare «ser lenken riktig ut»: adressen pakkes ut av hver knapp og
    // hentes, UTEN innlogging (feeden er nøkkelbeskyttet, ikke sesjonsbeskyttet
    // — det er slik Google/Outlook/Apple henter den).
    {
        // Fra 1.84 står kalenderkortet (tre knapper) øverst til kalenderen har hentet vaktene; den fulle lista står alltid nederst.
        const alleKnapper = (html) => [...html.matchAll(/<div class="kalender-knapper">([\s\S]*?)<\/div>/g)]
            .map((b) => [...b[1].matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&')));
        const knapperFra = (html) => alleKnapper(html).pop() || [];
        const feedStiFra = (adresse) => { const u = new URL(adresse.replace(/^webcal:\/\//, 'http://')); return u.pathname + u.search; };

        const forsideHtml = (await okt.hent(B + '/')).tekst;
        const hrefs = knapperFra(forsideHtml);
        sjekk('forsiden har fire kalenderknapper (ikke lenger én webcal-knapp)', hrefs.length, 4);
        const kortKnapper = alleKnapper(forsideHtml).length > 1 ? alleKnapper(forsideHtml)[0] : [];
        sjekk('kalenderkortet øverst (1.84): tre av de samme adressene som den fulle lista', [kortKnapper.length, kortKnapper.every((h) => hrefs.includes(h))], [3, true]);
        const google = hrefs.find((h) => h.startsWith('https://calendar.google.com/'));
        const apple = hrefs.find((h) => h.startsWith('webcal://'));
        const o365 = hrefs.find((h) => h.startsWith('https://outlook.office.com/'));
        const ocom = hrefs.find((h) => h.startsWith('https://outlook.live.com/'));
        sjekkSant('én knapp for hver av Google, Apple, Outlook jobb og Outlook.com', google && apple && o365 && ocom);

        const utenInnlogging = lagOkt(basis);
        for (const [navn, feedAdresse] of [
            ['Google (cid)', google && new URL(google).searchParams.get('cid')],
            ['Apple (webcal)', apple],
            ['Outlook jobb (url)', o365 && new URL(o365).searchParams.get('url')],
            ['Outlook.com (url)', ocom && new URL(ocom).searchParams.get('url')],
        ]) {
            const svar = feedAdresse ? await utenInnlogging.hent(feedStiFra(feedAdresse)) : { status: 0, tekst: '', headers: new Headers() };
            sjekk(`${navn}: adressen i knappen gir en ekte kalenderfil`,
                [svar.status, (svar.headers.get('content-type') || '').split(';')[0], svar.tekst.slice(0, 15)],
                [200, 'text/calendar', 'BEGIN:VCALENDAR']);
        }

        // ---- Egendomene, UTEN X-Forwarded-Proto: skal likevel bli https, riktig vert, ingen /t/<slug> ----
        const port = Number(new URL(basis).port);
        const egetDomene = 'kalenderknapp-test.no';
        await tenantsRepo.settCustomDomain(org.tenantId, egetDomene, new Set());
        const inn = await beMedVertsnavn(port, '/logg-inn', egetDomene, { metode: 'POST', felter: { epost: org.epost, passord: PASSORD } });
        const forsideEgen = await beMedVertsnavn(port, '/', egetDomene, { kake: inn.kake });
        const kopierbar = ((forsideEgen.tekst.match(/id="lenke-personlig"[^>]*|value="(https?:[^"]*feed\.ics[^"]*)"/g) || [])
            .map((x) => (x.match(/value="([^"]*)"/) || [])[1]).find(Boolean) || '').replace(/&amp;/g, '&');
        sjekkSant('egendomene uten X-Forwarded-Proto: den kopierbare lenken er https på egendomenet, uten /t/<slug>',
            kopierbar.startsWith(`https://${egetDomene}/feed.ics?`));
        const o365Egen = knapperFra(forsideEgen.tekst).find((h) => h.startsWith('https://outlook.office.com/'));
        sjekk('...og Outlook får den samme https-adressen', o365Egen && new URL(o365Egen).searchParams.get('url'), kopierbar);
        const feedEgen = await beMedVertsnavn(port, feedStiFra(kopierbar), egetDomene);
        sjekk('...og feeden svarer på egendomenet', [feedEgen.status, feedEgen.tekst.slice(0, 15)], [200, 'BEGIN:VCALENDAR']);
        // SSO-adressen på egendomenet, samme mangel på X-Forwarded-Proto: må være
        // https, ellers avviser Google/Microsoft innloggingen (redirect_uri mismatch).
        const sso = await beMedVertsnavn(port, '/admin-sso', egetDomene, { kake: inn.kake });
        sjekk('egendomene uten X-Forwarded-Proto: SSO-adressen admin skal registrere er https',
            ((sso.tekst.match(/value="([^"]*oauth\/callback)"/) || [])[1] || ''), `https://${egetDomene}/oauth/callback`);
        sjekk('SSO-siden forklarer hva Microsoft-innloggingen krever', sso.tekst.includes('xms_edov'), true);
        await tenantsRepo.settCustomDomain(org.tenantId, '', new Set());
    }

    // ---------------------------------------------------------------
    overskrift('Master-admin: en fjernet konto mister tilgang med én gang');
    // ---------------------------------------------------------------
    {
        const utlopt = await lagOkt(basis).hent('/master/tofaktor');
        sjekk('en master-side uten innlogging sender til /master (innloggingen), ikke en 404',
            [utlopt.status, utlopt.sted, (await lagOkt(basis).hent('/master')).status], [302, '/master', 200]);

        // Hver sjekk får sin EGEN økt med en fjernet konto: den første
        // middlewaren som avviser, fjerner master-admin fra økten — gjenbrukt
        // ville de neste sjekkene bare testet «er jeg logget ut».
        let nr = 0;
        const fjernetMaster = async () => {
            const epost = `${PREFIKS}master-${Date.now()}-${nr++}@system.local`;
            const [ny] = await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)',
                [epost, bcrypt.hashSync(PASSORD, 4), 'Testmaster']);
            const o = lagOkt(basis);
            await o.post('/master/logg-inn', { epost, passord: PASSORD });
            const dash = (await o.hent('/master')).tekst;
            const inne = /tenants\/opprett/.test(dash) && (await o.hent(B + '/admin-roller')).status === 200 && (await o.hent(B + '/')).status === 200;
            await pool.query('DELETE FROM master_admins WHERE id = ?', [ny.insertId]);
            return { o, inne, csrf: csrfFra(dash) };
        };
        const a = await fjernetMaster();
        sjekk('master-admin kommer inn i panelet og i en organisasjon (før kontoen fjernes)', a.inne, true);
        sjekk('fjernet konto, samme økt: panelet vises ikke', /tenants\/opprett/.test((await a.o.hent('/master')).tekst), false);
        const b = await fjernetMaster();
        const opprett = await b.o.post('/master/tenants/opprett', { csrf: b.csrf, slug: PREFIKS + 'kapret', navn: 'Kapret', kalenderDomene: 'kapret.test', adminEpost: 'kaprer@kapret.test', adminNavn: 'Kaprer' });
        sjekk('...kan ikke opprette organisasjoner', [opprett.sted, Number((await pool.query('SELECT COUNT(*) AS n FROM tenants WHERE slug = ?', [PREFIKS + 'kapret']))[0][0].n)], ['/master', 0]);
        const c = await fjernetMaster();
        sjekk('...kommer ikke inn på en admin-side i en organisasjon', (await c.o.hent(B + '/admin-roller')).status, 302);
        const d = await fjernetMaster();
        sjekk('...og ikke på forsiden i en organisasjon', (await d.o.hent(B + '/')).status, 302);
    }

    // ---------------------------------------------------------------
    overskrift('E-post: alt går gjennom smtp2go, og ingen kan bruke kontoen til noe annet');
    // ---------------------------------------------------------------
    {
        sjekk('organisasjonens egen e-postside er borte', [(await okt.hent(B + '/admin-smtp')).status, (await okt.post(B + '/admin-smtp/lagre', { csrf: 'x' })).status], [404, 404]);
        epostFeilFor = await epostFeilSum();
        const pCsrf = csrfFra((await okt.hent(B + '/admin-personer')).tekst);
        const inviter = (epost) => okt.post(B + '/admin-personer/inviter', { csrf: pCsrf, navn: 'E-postprøve', epost, rolle: 'member' });
        const for0 = epostStub.meldinger.length;
        const sendt = await inviter(`epostprove@${org.slug}.local`);
        const m = epostStub.meldinger[epostStub.meldinger.length - 1] || { to: [] };
        const etterSendt = (await okt.hent(sendt.sted)).tekst;
        sjekk('en invitasjon går ut på e-post: fra organisasjonen og vår adresse, til den ene, med lenken',
            [/epostSendt=1/.test(sendt.sted || ''), epostStub.meldinger.length - for0, /<salg@zz-sec\.test>$/.test(m.sender || ''), m.to, /\/invite\/[a-f0-9]{64}/.test(m.text_body || '')],
            [true, 1, true, [`epostprove@${org.slug}.local`], true]);
        sjekk('...og lenken vises ikke for admin', /\/invite\/[a-f0-9]{64}/.test(etterSendt), false);

        const forListe = epostStub.meldinger.length;
        const liste = await inviter(`liste@${org.slug}.local, ond@angriper.example`);
        sjekk('en liste med adresser sendes ikke: admin får lenken', [epostStub.meldinger.length - forListe, /epostSendt/.test(liste.sted || ''), /\/invite\/[a-f0-9]{64}/.test((await okt.hent(liste.sted)).tekst)], [0, false, true]);

        // Avvist av smtp2go: admin får lenken, og feilen havner i feilloggen (sjekkes under).
        const avvist1 = await inviter(`avvis1@${org.slug}.local`);
        const avvist2 = await inviter(`avvis2@${org.slug}.local`);
        sjekk('smtp2go avviser (200 med failed: 1): regnes ikke som sendt, og admin får lenken',
            [/epostSendt/.test(avvist1.sted || ''), /\/invite\/[a-f0-9]{64}/.test((await okt.hent(avvist2.sted)).tekst)], [false, true]);

        // Påminnelsene flyttet til Oppsett.
        const dager = async () => (await tenantsRepo.hentTenantVedId(org.tenantId)).settings.paaminnelseDager;
        const oppsett = await okt.hent(B + '/admin-oppsett');
        const oCsrf = csrfFra(oppsett.tekst);
        sjekk('Oppsett har valget for påminnelser', oppsett.tekst.includes('name="paaminnelseDager"'), true);
        const fra = await dager();
        const lagre = (o, csrf, v) => o.post(B + '/admin-oppsett/paaminnelse', { csrf, paaminnelseDager: v });
        await lagre(okt, oCsrf, '7');
        sjekk('admin kan endre påminnelsene', await dager(), 7);
        await lagre(okt, oCsrf, '99');
        await lagre(okt, oCsrf, 'tull');
        await lagre(okt, 'feil', '1');
        sjekk('ukjente verdier og feil CSRF gjør ingenting', await dager(), 7);
        const ansatt = lagOkt(basis);
        await ansatt.post(B + '/logg-inn', { epost: org.ansattEpost, passord: PASSORD });
        const ansattOppsett = await ansatt.hent(B + '/admin-oppsett');
        await lagre(ansatt, csrfFra(ansattOppsett.tekst), '1');
        sjekk('en ansatt ser ikke valget og kan ikke endre det', [ansattOppsett.tekst.includes('name="paaminnelseDager"'), await dager()], [false, 7]);
        await lagre(okt, oCsrf, String(fra));

        // Master-panelet: status og test.
        const mEpost = `${PREFIKS}master-epost-${Date.now()}@system.local`;
        await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)', [mEpost, bcrypt.hashSync(PASSORD, 4), 'Epostmaster']);
        const master = lagOkt(basis);
        await master.post('/master/logg-inn', { epost: mEpost, passord: PASSORD });
        const dash = (await master.hent('/master')).tekst;
        sjekk('master-panelet viser avsenderen, men aldri nøkkelen', [dash.includes('salg@zz-sec.test'), dash.includes(NOKKEL_EPOST)], [true, false]);
        const forTest = epostStub.meldinger.length;
        await master.post('/master/epost-test', { csrf: 'feil' });
        const adminForsok = await okt.post('/master/epost-test', { csrf: pCsrf });
        sjekk('testen krever CSRF og master-admin', [epostStub.meldinger.length - forTest, adminForsok.sted], [0, '/master']);
        const test = await master.post('/master/epost-test', { csrf: csrfFra(dash) });
        const testM = epostStub.meldinger[epostStub.meldinger.length - 1] || { to: [] };
        sjekk('testen går til master-adminen selv, og panelet sier fra', [test.sted, testM.to, (await master.hent(test.sted)).tekst.includes(mEpost)], ['/master?epostTest=ok', [mEpost], true]);
        const lurt = (await master.hent('/master?epostTest=' + encodeURIComponent('<script>alert(1)</script>'))).tekst;
        sjekk('tekst fra adressen vises aldri', [lurt.includes('<script>alert(1)'), lurt.includes('&lt;script&gt;alert(1)')], [false, false]);
    }

    // ---------------------------------------------------------------
    overskrift('Feillogg: det kundene støter på, synlig for master-admin (og bare for master-admin)');
    // ---------------------------------------------------------------
    {
        const feilloggRepo = require('../src/repos/feillogg');
        const vent = (ms) => new Promise((r) => setTimeout(r, ms));
        await vent(400); // serveren skriver hvert 100. ms i testene (FEILLOGG_FLUSH_MS)
        const [epostRader] = await pool.query("SELECT * FROM feillogg WHERE sti = ? AND kilde = 'logget' ORDER BY melding", [B + '/admin-personer/inviter']);
        sjekk('e-postene smtp2go avviste, står i loggen: side, metode, organisasjon, og gruppert (2 til sammen, uten nøkkelen)',
            [epostRader.length, epostRader.map((r) => r.metode), epostRader.map((r) => r.siste_tenant_id), (await epostFeilSum()) - epostFeilFor,
                epostRader.every((r) => /^E-post ble ikke sendt \(smtp2go 200\)/.test(r.melding) && !r.melding.includes(NOKKEL_EPOST))],
            [1, ['POST'], [org.tenantId], 2, true]);

        const ugyldig = await okt.hent(B + '/admin/matrise/bemanning', { method: 'POST', body: '{', headers: { 'Content-Type': 'application/json' } });
        await vent(300);
        const [jsonRader] = await pool.query('SELECT id FROM feillogg WHERE sti = ?', [B + '/admin/matrise/bemanning']);
        sjekk('ugyldig JSON fra klienten gir 400 (ikke «uventet feil»), og er ingen feil i appen', [ugyldig.status, jsonRader.length], [400, 0]);

        const adminFeil = await okt.hent('/master/feil');
        sjekk('en organisasjons admin kommer ikke inn i feilloggen', [adminFeil.status, adminFeil.sted], [302, '/master']);

        await feilloggRepo.lagre({ fingeravtrykk: 'zz-sec-xss'.padEnd(40, '0'), kilde: 'logget', melding: `${PREFIKS}feil <script>alert(1)</script>`,
            stack: null, metode: null, sti: null, tenantId: null, antall: 1 });
        const epost = `${PREFIKS}master-feil-${Date.now()}@system.local`;
        await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)', [epost, bcrypt.hashSync(PASSORD, 4), 'Feilmaster']);
        const master = lagOkt(basis);
        await master.post('/master/logg-inn', { epost, passord: PASSORD });
        const dash = (await master.hent('/master')).tekst;
        const side = (await master.hent('/master/feil')).tekst;
        sjekk('master-admin ser feilene, og panelet sier fra om at de finnes',
            [side.includes('E-post ble ikke sendt'), /href="\/master\/feil"/.test(dash), /class="melding feil"/.test(dash)], [true, true, true]);
        sjekk('en feilmelding med HTML vises som tekst', [side.includes('<script>alert(1)</script>'), side.includes('&lt;script&gt;alert(1)')], [false, true]);

        const [[epostRad]] = await pool.query('SELECT id FROM feillogg WHERE sti = ? LIMIT 1', [B + '/admin-personer/inviter']);
        const lostTid = async () => (await pool.query('SELECT lost_tid FROM feillogg WHERE id = ?', [epostRad.id]))[0][0].lost_tid;
        await master.post(`/master/feil/${epostRad.id}/lost`, { csrf: 'feil' });
        sjekk('«Marker som løst» uten CSRF gjør ingenting', await lostTid(), null);
        await okt.post(`/master/feil/${epostRad.id}/lost`, { csrf: csrfFra((await okt.hent(B + '/admin')).tekst) });
        sjekk('...og en organisasjons admin kan ikke', await lostTid(), null);
        await master.post(`/master/feil/${epostRad.id}/lost`, { csrf: csrfFra(side) });
        sjekk('master-admin kan markere som løst', (await lostTid()) !== null, true);
        await master.post('/master/feil/slett-loste', { csrf: csrfFra(side) });
        sjekk('...og slette de løste', (await pool.query('SELECT id FROM feillogg WHERE id = ?', [epostRad.id]))[0].length, 0);
    }

    // ---------------------------------------------------------------
    overskrift('Varsler på leserens språk, og uten HTML fra verdiene');
    // ---------------------------------------------------------------
    {
        const varslerRepo = require('../src/repos/varsler');
        const logginn = async (epost) => { const o = lagOkt(basis); await o.post(B + '/logg-inn', { epost, passord: PASSORD }); return o; };
        await varslerRepo.opprett(org.tenantId, {
            userId: org.medlemId, fraUserId: org.adminId, type: 'avbud', nokkel: 'varseltekst.avbudNotat',
            verdier: { navn: '<img src=x onerror=alert(1)>', rolle: 'Lyd', notat: 'syk', mote: { tittel: 'Varselmøte', dato: '2031-03-02' } },
            lenke: `${B}/mote/${org.moteId}`,
        });
        await usersRepo.settSprak(org.tenantId, org.medlemId, 'en');
        const medlem = await logginn(org.medlemEpost);
        const [forside, liste] = [(await medlem.hent(B + '/')).tekst, (await medlem.hent(B + '/varsler')).tekst];
        // Varselsiden har bjella øverst også — den tas bort, så det er selve lista som sjekkes.
        const utenBjelle = liste.replace(/<details class="varsel-meny"[^>]*>[\s\S]*?<\/details>/, '');
        sjekk('et medlem med engelsk ser varselet på engelsk — i bjella og i lista på varselsiden',
            [/cannot do Lyd for Varselmøte \(Sunday, 2 March 2031\)/.test(forside), /cannot do Lyd for Varselmøte/.test(utenBjelle), /kan ikke ta Lyd/.test(liste)],
            [true, true, false]);
        sjekk('HTML i et navn i varselet vises som tekst', [liste.includes('<img src=x'), liste.includes('&lt;img src=x onerror=alert(1)&gt;')], [false, true]);
        await usersRepo.settSprak(org.tenantId, org.medlemId, null);
        const norsk = await logginn(org.medlemEpost);
        sjekk('...og samme varsel på norsk når språket byttes tilbake', /kan ikke ta Lyd på Varselmøte/.test((await norsk.hent(B + '/varsler')).tekst), true);
    }

    // ---------------------------------------------------------------
    overskrift('Søk: bare innlogget, bare egen organisasjon, ingen HTML fra treffene');
    // ---------------------------------------------------------------
    {
        const sangerRepo = require('../src/repos/sanger');
        const logginn = async (epost) => { const o = lagOkt(basis); await o.post(B + '/logg-inn', { epost, passord: PASSORD }); return o; };
        const sokSide = async (o, q, b = B) => (await o.hent(`${b}/sok?q=${encodeURIComponent(q)}`)).tekst;
        const utenInnlogging = await lagOkt(basis).hent(B + '/sok?q=test');
        sjekk('søket krever innlogging', [utenInnlogging.status, /logg-inn$/.test(utenInnlogging.sted || '')], [302, true]);

        await meetingsRepo.opprett(org.tenantId, { dato: '2031-02-02', tid: '11:00', tittel: '<img src=x onerror=alert(1)> Sokeord', notat: '' });
        await meetingsRepo.opprett(annen.tenantId, { dato: '2031-02-02', tid: '11:00', tittel: 'Hemmeligord i den andre menigheten', notat: '' });
        await sangerRepo.opprett(org.tenantId, { tittel: 'Sokesang', artist: 'Ukjent' }, null);

        const treff = await sokSide(okt, 'sokeord');
        sjekk('et møte med HTML i tittelen vises som tekst, med treffet merket',
            [treff.includes('<img src=x'), treff.includes('&lt;img src=x onerror=alert(1)&gt; <mark>Sokeord</mark>')], [false, true]);
        const refleks = await sokSide(okt, '"><script>alert(1)</script>');
        sjekk('det som er skrevet i søkefeltet skrives ikke rått tilbake', refleks.includes('<script>alert(1)</script>'), false);
        sjekk('en annen organisasjons møter finnes ikke', /Hemmeligord/.test(await sokSide(okt, 'hemmeligord')), false);
        sjekk('...heller ikke fra den andre organisasjonens eget søk, med denne organisasjonens innlogging',
            (await okt.hent(`/t/${annen.slug}/sok?q=hemmeligord`)).status, 302);

        const medlem = await logginn(org.medlemEpost);
        const medlemSang = await sokSide(medlem, 'sokesang');
        const adminSang = await sokSide(okt, 'sokesang');
        sjekk('en sang lenker til sangbiblioteket bare for dem som får åpne det',
            [/admin-sanger\?vis=/.test(medlemSang), /Sokesang/.test(medlemSang), /admin-sanger\?vis=/.test(adminSang)], [false, true, true]);
        sjekk('personer finnes på navn, men ikke på e-postadressen',
            [/<h2>Personer<\/h2>/.test(await sokSide(medlem, 'medlem')), /<h2>Personer<\/h2>/.test(await sokSide(medlem, org.medlemEpost))], [true, false]);
    }

    // ---------------------------------------------------------------
    overskrift('Faste møter: opprette, endre og stoppe en serie over HTTP');
    // ---------------------------------------------------------------
    {
        const logginn = async (epost) => { const o = lagOkt(basis); await o.post(B + '/logg-inn', { epost, passord: PASSORD }); return o; };
        const antallSerier = async (tenantId) => Number((await pool.query('SELECT COUNT(*) AS n FROM moteserier WHERE tenant_id = ?', [tenantId]))[0][0].n);
        const sisteSerie = async () => (await pool.query('SELECT * FROM moteserier WHERE tenant_id = ? ORDER BY id DESC LIMIT 1', [org.tenantId]))[0][0];
        const moterISerie = async (id) => (await pool.query('SELECT id, dato, tittel, tid FROM meetings WHERE serie_id = ? ORDER BY dato', [id]))[0];
        const omDager = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
        const start = omDager(7);
        const csrfAdmin = csrfFra((await okt.hent(B + '/admin')).tekst);

        const lag = await okt.post(B + '/admin/nytt-mote', {
            csrf: csrfAdmin, dato: start, tid: '11:00', tittel: '<script>alert(1)</script>', notat: '', gjentas: 'uke1',
        });
        const serie = await sisteSerie();
        const moter = await moterISerie(serie && serie.id);
        const hentSerie = async () => (await pool.query('SELECT * FROM moteserier WHERE id = ?', [serie.id]))[0][0] || {};
        const laget = Number((/serieLaget=(\d+)/.exec(lag.sted || '') || [])[1]);
        sjekkSant('admin lager en ukentlig serie — et halvår med møter, og beskjed om hvor mange',
            lag.status === 302 && moter.length >= 25 && moter.length <= 27 && laget === moter.length);
        sjekk('...første møte er startdatoen, hver 7. dag etter', [moter[0].dato, moter[1].dato], [start, omDager(14)]);

        const liste = (await okt.hent(B + '/admin')).tekst;
        const serieSide = (await okt.hent(`${B}/admin/serie/${serie.id}`)).tekst;
        sjekk('tittelen escapes i møtelista, serielista og på seriesiden',
            [liste.includes('<script>alert(1)</script>'), serieSide.includes('<script>alert(1)</script>'), serieSide.includes('&lt;script&gt;')],
            [false, false, true]);
        sjekkSant('møtet viser at det er del av serien, med lenke for admin',
            (await okt.hent(`${B}/mote/${moter[3].id}/rediger`)).tekst.includes(`href="${B}/admin/serie/${serie.id}"`));

        const forSerier = await antallSerier(org.tenantId);
        await okt.post(B + '/admin/nytt-mote', { csrf: 'feil', dato: start, tid: '11:00', gjentas: 'uke1' });
        const moteleder = await logginn(org.moteLederEpost);
        await moteleder.post(B + '/admin/nytt-mote', { csrf: csrfFra((await moteleder.hent(B + '/admin')).tekst), dato: start, tid: '11:00', gjentas: 'uke1' });
        // Den 10. er aldri den siste av sin ukedag i måneden.
        const tiende = new Date(); tiende.setUTCMonth(tiende.getUTCMonth() + 1, 10);
        const feilSiste = await okt.post(B + '/admin/nytt-mote', { csrf: csrfAdmin, dato: tiende.toISOString().slice(0, 10), tid: '11:00', gjentas: 'maanedSiste' });
        const feilTid = await okt.post(B + '/admin/nytt-mote', { csrf: csrfAdmin, dato: start, tid: '25:99', gjentas: 'uke1' });
        const feilSlutt = await okt.post(B + '/admin/nytt-mote', { csrf: csrfAdmin, dato: start, tid: '11:00', gjentas: 'uke1', sluttDato: omDager(1) });
        sjekk('ingen serie uten CSRF, fra en møteleder, eller med ugyldig tid/slutt/mønster', await antallSerier(org.tenantId), forSerier);
        sjekkSant('...og admin får vite hvorfor',
            /seriefeil=tid/.test(feilTid.sted || '') && /seriefeil=slutt/.test(feilSlutt.sted || '') && /seriefeil=monster/.test(feilSiste.sted || ''));
        sjekk('et medlem kommer ikke inn på seriesiden', (await (await logginn(org.medlemEpost)).hent(`${B}/admin/serie/${serie.id}`)).status, 403);
        sjekk('møteleder heller ikke (kan redigere møter, ikke serier)', (await moteleder.hent(`${B}/admin/serie/${serie.id}`)).status, 403);

        // Endre hele serien
        const csrfSerie = csrfFra(serieSide);
        await okt.post(`${B}/admin/serie/${serie.id}`, { csrf: 'feil', tittel: 'Uten CSRF', tid: '09:00', notat: '', sluttDato: '' });
        sjekk('endring uten CSRF gjør ingenting', (await hentSerie()).tid, '11:00:00');
        const endret = await okt.post(`${B}/admin/serie/${serie.id}`, { csrf: csrfSerie, tittel: 'Søndagsmøte', tid: '11:30', notat: '', sluttDato: '' });
        const etter = await moterISerie(serie.id);
        sjekkSant('admin endrer hele serien: kommende møter får ny tittel og tid',
            /lagret=1/.test(endret.sted || '') && etter.every((r) => r.tittel === 'Søndagsmøte' && r.tid === '11:30:00'));
        const feilEndring = await okt.post(`${B}/admin/serie/${serie.id}`, { csrf: csrfSerie, tittel: 'X', tid: '11:30', notat: '', sluttDato: '2000-01-01' });
        sjekk('en slutt før første møte avvises', [/feil=slutt/.test(feilEndring.sted || ''), (await hentSerie()).tittel], [true, 'Søndagsmøte']);

        // En annen organisasjon
        const annenOkt = lagOkt(basis);
        await annenOkt.post(`/t/${annen.slug}/logg-inn`, { epost: annen.epost, passord: PASSORD });
        const annenCsrf = csrfFra((await annenOkt.hent(`/t/${annen.slug}/admin`)).tekst);
        const kapGet = await annenOkt.hent(`/t/${annen.slug}/admin/serie/${serie.id}`);
        await annenOkt.post(`/t/${annen.slug}/admin/serie/${serie.id}`, { csrf: annenCsrf, tittel: 'Kapret', tid: '03:00', notat: '', sluttDato: '' });
        await annenOkt.post(`/t/${annen.slug}/admin/serie/${serie.id}/stopp`, { csrf: annenCsrf });
        sjekk('admin i en annen organisasjon kan verken se, endre eller stoppe serien',
            [kapGet.status === 302 && !kapGet.tekst.includes('Søndagsmøte'), (await hentSerie()).tittel, (await moterISerie(serie.id)).length], [true, 'Søndagsmøte', etter.length]);

        // Stopp
        await okt.post(`${B}/admin/serie/${serie.id}/stopp`, { csrf: 'feil' });
        sjekk('stopp uten CSRF gjør ingenting', (await hentSerie()).id, serie.id);
        await meetingsRepo.settTildelinger(org.tenantId, etter[2].id, [{ roleId: org.hovedRolleId, userId: org.medlemId }]);
        const stopp = await okt.post(`${B}/admin/serie/${serie.id}/stopp`, { csrf: csrfSerie });
        const [igjen] = await pool.query('SELECT id, serie_id FROM meetings WHERE id IN (?)', [etter.map((r) => r.id)]);
        sjekk('stopp: serien er borte, bare det bemannede møtet står igjen — som et vanlig møte',
            [/serieStoppet=1/.test(stopp.sted || ''), Number((/serieBeholdt=(\d+)/.exec(stopp.sted || '') || [])[1]), igjen.map((r) => [r.id, r.serie_id])],
            [true, 1, [[etter[2].id, null]]]);
    }

    // ---------------------------------------------------------------
    overskrift('Personlige kalenderlenker: egen nøkkel, kan byttes, ingen andres vakter');
    // ---------------------------------------------------------------
    // Før 1.44 sto organisasjonens felles nøkkel i hver lenke, sammen med
    // person=<id>. Den som hadde én lenke kunne bytte id (eller fjerne type=
    // person) og få andres vakter, møtenotater og kjøreplan. Se feed.js.
    {
        const logginn = async (epost) => { const o = lagOkt(basis); await o.post(B + '/logg-inn', { epost, passord: PASSORD }); return o; };
        const lenkeFra = (html) => {
            const m = html.match(/id="lenke-personlig"|value="(https?:[^"]*feed\.ics[^"]*)"/g) || [];
            const verdi = m.map((x) => (x.match(/value="([^"]*)"/) || [])[1]).find(Boolean) || '';
            if (!verdi) return '';
            const u = new URL(verdi.replace(/&amp;/g, '&'));
            return u.pathname + u.search;
        };
        const feed = (sti) => lagOkt(basis).hent(sti); // uten innlogging, slik kalendertjenestene henter den
        // Møtene kjennes igjen på UID (meeting-<id>@…).

        const medlemMote = await meetingsRepo.opprett(org.tenantId, { dato: '2099-02-01', tid: '11:00', tittel: 'Medlemsvakt KAL', notat: '' });
        const andresMote = await meetingsRepo.opprett(org.tenantId, { dato: '2099-02-08', tid: '11:00', tittel: 'Andresvakt KAL', notat: '' });
        await meetingsRepo.settTildelinger(org.tenantId, medlemMote, [{ roleId: org.hovedRolleId, userId: org.medlemId }, { roleId: org.kjokkenRolleId, userId: org.kokkId }]);
        await meetingsRepo.settTildelinger(org.tenantId, andresMote, [{ roleId: org.hovedRolleId, userId: org.adminId }]);
        const orgNokkel = (await tenantsRepo.hentTenantVedId(org.tenantId)).settings.feedNokkel;

        const medlemOkt = await logginn(org.medlemEpost);
        const forsideMedlem = (await medlemOkt.hent(B + '/')).tekst;
        const lenkeMedlem = lenkeFra(forsideMedlem);
        const lenkeAdmin = lenkeFra((await okt.hent(B + '/')).tekst);
        sjekkSant('forsiden gir en personlig lenke (?k=), uten person= og uten organisasjonens nøkkel',
            /\/feed\.ics\?k=[A-Za-z0-9_-]{32}$/.test(lenkeMedlem));
        sjekk('organisasjonens felles nøkkel står ingen steder på forsiden', forsideMedlem.includes(orgNokkel), false);
        sjekkSant('admin og medlem får ulike lenker', lenkeAdmin && lenkeAdmin !== lenkeMedlem);

        const egen = await feed(lenkeMedlem);
        sjekk('lenken gir en kalender uten innlogging', [egen.status, egen.tekst.slice(0, 15)], [200, 'BEGIN:VCALENDAR']);
        sjekk('...med egne vakter, ikke andres', [egen.tekst.includes(`UID:meeting-${medlemMote}@`), egen.tekst.includes(`UID:meeting-${andresMote}@`)], [true, false]);
        sjekkSant('oppføringen heter møtets tittel og DIN rolle — ikke kokkens rolle på samme møte',
            egen.tekst.includes('SUMMARY:Medlemsvakt KAL – Lyd\r\n'));
        const lurt = await feed(`${lenkeMedlem}&type=alle&person=${org.adminId}&nokkel=${orgNokkel}`);
        sjekk('type=alle, person=<en annen> og nokkel= lagt til for hånd endrer ingenting',
            [lurt.status, lurt.tekst.includes(`UID:meeting-${medlemMote}@`), lurt.tekst.includes(`UID:meeting-${andresMote}@`)], [200, true, false]);
        sjekk('lenken virker ikke under en annen organisasjon',
            (await feed(lenkeMedlem.replace(B, `/t/${annen.slug}`))).status, 403);

        // Gamle lenker (fra før 1.44) virker fortsatt, men bare for én person.
        const gammel = await feed(`${B}/feed.ics?nokkel=${orgNokkel}&type=person&person=${org.medlemId}`);
        sjekk('en gammel lenke (felles nøkkel + person=) virker fortsatt — ingen abonnement brytes uten varsel',
            [gammel.status, gammel.tekst.includes(`UID:meeting-${medlemMote}@`), gammel.tekst.includes(`UID:meeting-${andresMote}@`)], [200, true, false]);
        sjekk('...men hele organisasjonen (uten type, eller type=alle) er stengt',
            [(await feed(`${B}/feed.ics?nokkel=${orgNokkel}`)).status, (await feed(`${B}/feed.ics?nokkel=${orgNokkel}&type=alle`)).status], [403, 403]);
        sjekk('...og en person som ikke finnes i organisasjonen gir 403, ikke en tom kalender',
            (await feed(`${B}/feed.ics?nokkel=${orgNokkel}&type=person&person=${annen.medlemId}`)).status, 403);

        // «Lag ny lenke»
        const csrfMedlem = csrfFra(forsideMedlem);
        sjekkSant('forsiden har «Lag ny lenke»', forsideMedlem.includes(`action="${B}/kalender-lenke/ny"`));
        const utenCsrf = await medlemOkt.post(B + '/kalender-lenke/ny', { csrf: 'feil' });
        sjekk('uten gyldig CSRF skjer ingenting', [utenCsrf.status, (await feed(lenkeMedlem)).status], [302, 200]);
        const utenInnlogging = await lagOkt(basis).post(B + '/kalender-lenke/ny', {});
        sjekk('uten innlogging sendes man til innlogging',
            utenInnlogging.status === 302 && /logg-inn/.test(utenInnlogging.sted || ''), true);
        const byttet = await medlemOkt.post(B + '/kalender-lenke/ny', { csrf: csrfMedlem });
        sjekkSant('«Lag ny lenke» sender tilbake til kortet med beskjed', byttet.status === 302 && /nylenke=1#din-lenke$/.test(byttet.sted || ''));
        const forsideEtter = (await medlemOkt.hent(B + '/?nylenke=1')).tekst;
        const nyLenke = lenkeFra(forsideEtter);
        sjekkSant('...og viser en NY lenke, med kortet åpent', nyLenke && nyLenke !== lenkeMedlem && /id="din-lenke"\s+open/.test(forsideEtter));
        sjekk('den gamle lenken virker ikke lenger', (await feed(lenkeMedlem)).status, 403);
        sjekk('den nye gjør det', (await feed(nyLenke)).status, 200);
        sjekk('admins lenke er urørt', (await feed(lenkeAdmin)).status, 200);

        // Slå av de gamle lenkene (admin, Innstillinger → Oppsett)
        const ansattOkt = await logginn(org.ansattEpost);
        const oppsettAnsatt = await ansattOkt.hent(B + '/admin-oppsett');
        sjekk('en ansatt ser ikke knappen', oppsettAnsatt.tekst.includes('bytt-feed-nokkel'), false);
        await ansattOkt.post(B + '/admin-oppsett/bytt-feed-nokkel', { csrf: csrfFra(oppsettAnsatt.tekst) });
        await medlemOkt.post(B + '/admin-oppsett/bytt-feed-nokkel', { csrf: csrfMedlem });
        sjekk('...og verken ansatt eller medlem kan slå av lenkene via ruten',
            (await tenantsRepo.hentTenantVedId(org.tenantId)).settings.feedNokkel, orgNokkel);
        const oppsettAdmin = await okt.hent(B + '/admin-oppsett');
        await okt.post(B + '/admin-oppsett/bytt-feed-nokkel', { csrf: 'feil' });
        sjekk('admin uten gyldig CSRF slår ingenting av', (await tenantsRepo.hentTenantVedId(org.tenantId)).settings.feedNokkel, orgNokkel);
        const avslag = await okt.post(B + '/admin-oppsett/bytt-feed-nokkel', { csrf: csrfFra(oppsettAdmin.tekst) });
        sjekkSant('admin kan slå av de gamle lenkene', avslag.status === 302 && /feed=byttet/.test(avslag.sted || ''));
        sjekk('...og den gamle lenken virker ikke lenger',
            (await feed(`${B}/feed.ics?nokkel=${orgNokkel}&type=person&person=${org.medlemId}`)).status, 403);
        sjekk('...mens de personlige virker som før', [(await feed(nyLenke)).status, (await feed(lenkeAdmin)).status], [200, 200]);
        sjekkSant('...og admin får beskjed', /class="melding"/.test((await okt.hent(B + '/admin-oppsett?feed=byttet')).tekst));

        // Deaktivert konto: kalenderen slutter å oppdatere seg.
        const hash = bcrypt.hashSync(PASSORD, 10);
        const slutter = await usersRepo.opprettInvitasjon(org.tenantId, { navn: 'Slutter', epost: `slutter@${org.slug}.local`, rolle: 'member' });
        await usersRepo.settPassordOgAktiver(slutter.id, hash);
        const slutterSti = `${B}/feed.ics?k=${await usersRepo.hentEllerLagKalenderNokkel(org.tenantId, slutter.id)}`;
        const nyOrgNokkel = (await tenantsRepo.hentTenantVedId(org.tenantId)).settings.feedNokkel;
        const slutterGammel = `${B}/feed.ics?nokkel=${nyOrgNokkel}&type=person&person=${slutter.id}`;
        sjekk('en aktiv persons lenke virker (personlig og gammel)', [(await feed(slutterSti)).status, (await feed(slutterGammel)).status], [200, 200]);
        await usersRepo.settStatus(org.tenantId, slutter.id, 'disabled');
        sjekk('...og begge slutter å virke når kontoen deaktiveres', [(await feed(slutterSti)).status, (await feed(slutterGammel)).status], [403, 403]);
    }

    // ---------------------------------------------------------------
    overskrift('Kalenderimport: admin kan ikke peke importen mot interne adresser');
    // ---------------------------------------------------------------
    // Den ekte veien gjennom grensesnittet: lagre en lenke, trykk «Synkroniser
    // nå». Adressen er testserveren SELV — før 1.44 ble den hentet.
    {
        const kalSide = await okt.hent(B + '/admin-kalender');
        const csrfKal = csrfFra(kalSide.tekst);
        const intern = `${basis}${B}/feed.ics?nokkel=hva-som-helst`;
        await okt.post(B + '/admin-kalender/lagre', { csrf: csrfKal, url: intern, aktivert: 'on' });
        const synk = await okt.post(B + '/admin-kalender/synkroniser', { csrf: csrfKal });
        sjekkSant('synk mot appens egen interne adresse gir «feilet»', /synk=feil/.test(synk.sted || ''));
        const etter = await okt.hent(B + '/admin-kalender');
        sjekkSant('...og admin ser hvorfor (internt nettverk)', /internt nettverk/.test(etter.tekst));
        const [[{ antall }]] = await pool.query('SELECT COUNT(*) AS antall FROM kalender_forslag WHERE tenant_id = ?', [org.tenantId]);
        sjekk('...og ingenting ble importert', antall, 0);

        for (const lure of ['http://localhost:1/x.ics', 'http://169.254.169.254/latest/meta-data/', 'webcal://[::ffff:127.0.0.1]/x.ics']) {
            await okt.post(B + '/admin-kalender/lagre', { csrf: csrfKal, url: lure, aktivert: 'on' });
            const svar = await okt.post(B + '/admin-kalender/synkroniser', { csrf: csrfKal });
            sjekkSant(`${lure} avvises`, /synk=feil/.test(svar.sted || '') && /internt nettverk/.test((await okt.hent(B + '/admin-kalender')).tekst));
        }
        await okt.post(B + '/admin-kalender/lagre', { csrf: csrfKal, url: '', aktivert: '' });
    }

    // ---------------------------------------------------------------
    overskrift('Møtelista i biter: høyst 30 kommende, «Vis flere», rare tall i adressen');
    // ---------------------------------------------------------------
    {
        const lagt = [];
        for (let i = 0; i < 32; i++) {
            lagt.push(await meetingsRepo.opprett(org.tenantId, { dato: `2098-01-${String(i % 28 + 1).padStart(2, '0')}`, tid: '10:00', tittel: `${PREFIKS}liste ${i}`, notat: '' }));
        }
        try {
            const [[{ k, tid }]] = await pool.query('SELECT SUM(dato >= CURDATE()) AS k, SUM(dato < CURDATE()) AS tid FROM meetings WHERE tenant_id = ?', [org.tenantId]);
            const K = Number(k) || 0, T = Number(tid) || 0;
            const rader = (html) => (html.match(/name="ids"/g) || []).length;
            const forste = await okt.hent(B + '/admin');
            sjekk('første side: høyst 30 kommende (og 20 tidligere), med «Vis flere» og riktig antall',
                [forste.status, rader(forste.tekst), forste.tekst.includes(`Vis flere (30 av ${K})`)],
                [200, 30 + Math.min(20, T), true]);
            const lenke = (forste.tekst.match(/href="([^"]*\/admin\?kommende=60)"/) || [])[1];
            sjekkSant('«Vis flere» peker på neste bit', lenke);
            const neste = await okt.hent(lenke || B + '/admin?kommende=60');
            sjekk('...og viser den', rader(neste.tekst), Math.min(60, K) + Math.min(20, T));
            for (const q of ['kommende=abc', 'kommende=-5&tidligere=x', 'tidligere=1e999', 'kommende[]=1']) {
                const r = await okt.hent(B + '/admin?' + q);
                sjekk(`?${q} gir en vanlig side (ett steg), ikke en feil`, [r.status, rader(r.tekst)], [200, 30 + Math.min(20, T)]);
            }
        } finally {
            for (const id of lagt) await pool.query('DELETE FROM meetings WHERE id = ?', [id]);
        }
    }

    // ---------------------------------------------------------------
    overskrift('Mørk modus: eget valg per person, bare kjente verdier, CSRF');
    // ---------------------------------------------------------------
    // v1.55. Valget skrives inn i <html data-tema="…"> — derfor bare en hviteliste.
    {
        const csrfT = csrfFra((await medlem.hent(B + '/')).tekst);
        const htmlTema = async (o) => ((await o.hent(B + '/')).tekst.match(/<html[^>]*?(?: data-tema="([^"]*)")?>/) || [])[1] || null;
        const lagre = (o, tema, csrf = csrfT) => o.post(B + '/min-konto/tema', { csrf, tema, tilbake: B + '/mine-datoer' });
        const utenCsrf = await lagre(medlem, 'mork', 'feil');
        sjekk('uten CSRF lagres ingenting', [utenCsrf.status, await htmlTema(medlem)], [302, null]);
        const lagret = await lagre(medlem, 'mork');
        sjekk('valgt mørk: tilbake dit man var, og <html data-tema="mork"> på sidene', [lagret.sted, await htmlTema(medlem)], [B + '/mine-datoer', 'mork']);
        sjekk('...lagret på personen (følger med til andre enheter)', (await pool.query('SELECT tema FROM users WHERE id = ?', [org.medlemId]))[0][0].tema, 'mork');
        sjekk('en annen persons valg påvirkes ikke', await htmlTema(okt), null);
        await lagre(medlem, '"><script>alert(1)</script>');
        const etterTull = (await medlem.hent(B + '/')).tekst;
        sjekk('en ukjent verdi blir «automatisk», og skrives aldri ut', [await htmlTema(medlem), etterTull.includes('<script>alert(1)'), (await pool.query('SELECT tema FROM users WHERE id = ?', [org.medlemId]))[0][0].tema], [null, false, null]);
        await lagre(medlem, 'lys');
        sjekk('valgt lys', await htmlTema(medlem), 'lys');
        await lagre(medlem, 'auto');
        sjekk('automatisk fjerner valget igjen', await htmlTema(medlem), null);
        sjekk('«tilbake» kan ikke sende ut av appen', (await lagre(medlem, 'lys', csrfT).then(() => medlem.post(B + '/min-konto/tema', { csrf: csrfT, tema: 'lys', tilbake: '//ondt.example.com' }))).sted.includes('ondt.example.com'), false);
        await lagre(medlem, 'auto');
    }

    // ---------------------------------------------------------------
    overskrift('Aktivitetslogg: ekte handlinger havner i loggen, bare admin ser den');
    // ---------------------------------------------------------------
    // v1.54. Handlingene gjøres gjennom de ekte rutene, ikke rett i repoet.
    {
        const tittel = `${PREFIKS}<script>logg</script>`;
        const csrfA = csrfFra((await okt.hent(B + '/admin')).tekst);
        const nytt = await okt.post(B + '/admin/nytt-mote', { csrf: csrfA, dato: '2097-03-01', tid: '11:00', tittel, notat: '' });
        const moteId = Number(((nytt.sted || '').match(/\/mote\/(\d+)\//) || [])[1]);
        const csrfR = csrfFra((await okt.hent(B + `/mote/${moteId}/rediger`)).tekst);
        await okt.post(B + `/mote/${moteId}/oppdater-detaljer`, { csrf: csrfR, dato: '2097-03-08', tid: '11:00', tittel, notat: '' });
        await okt.post(B + `/mote/${moteId}/oppdater-bemanning`, { csrf: csrfR, [`rolle_${org.hovedRolleId}_personer`]: String(org.medlemId) });
        const matriseMote = await meetingsRepo.opprett(org.tenantId, { dato: '2097-04-01', tid: '11:00', tittel: `${PREFIKS}matrisemøte`, notat: '' });
        const mCsrf2 = ((await okt.hent(B + '/admin/matrise')).tekst.match(/CSRF = "([a-f0-9]+)"/) || [])[1];
        await okt.postJson(B + '/admin/matrise/bemanning', { csrf: mCsrf2, moteId: matriseMote, roleId: org.hovedRolleId, userIder: [org.medlemId] });
        await ssLeder.postJson(B + '/sondagsskole/bemanning', { csrf: ssCsrf, moteId: org.moteId, roleId: org.ssRolleId, userIder: [org.adminId] });
        await okt.post(B + '/admin/slett-mote', { csrf: csrfA, id: String(moteId) });
        const csrfP = csrfFra((await okt.hent(B + '/admin-personer')).tekst);
        await okt.post(B + '/admin-personer/inviter', { csrf: csrfP, navn: `${PREFIKS}Loggperson`, epost: `${PREFIKS}logg@example.com`, rolle: 'member' });
        await okt.hent(B + '/admin-eksport/personer.csv');
        sjekk('en eksporttype som bare er arvet fra Object (constructor) gir 404, ikke 500', (await okt.hent(B + '/admin-eksport/constructor.csv')).status, 404);

        const logg = await okt.hent(B + '/admin-aktivitet');
        const har = (tekst) => logg.tekst.includes(tekst);
        sjekk('admin ser loggen, og hver handling står der — med hvem som gjorde det',
            [logg.status, har(`Opprettet møtet ${PREFIKS}&lt;script&gt;`), har(`Flyttet møtet ${PREFIKS}&lt;script&gt;`),
                har(`Endret bemanningen på ${PREFIKS}&lt;script&gt;`), har('La til: Medlem'),
                har(`Endret bemanningen på ${PREFIKS}matrisemøte`), har('SS-leder ·'), // søndagsskolelederen gjør ingenting annet som logges
                har(`Slettet møtet ${PREFIKS}&lt;script&gt;`), har(`Inviterte ${PREFIKS}Loggperson`), har('Lastet ned Personer (CSV)'), har('Admin ·')],
            [200, true, true, true, true, true, true, true, true, true, true]);
        sjekk('en møtetittel med HTML vises som tekst i loggen', [har('<script>logg</script>'), har('&lt;script&gt;logg')], [false, true]);
        const personerFilter = (await okt.hent(B + '/admin-aktivitet?kategori=personer')).tekst;
        sjekk('filteret «personer» viser bare personer', [personerFilter.includes('Inviterte'), personerFilter.includes('Slettet møtet')], [true, false]);
        const tullFilter = await okt.hent(B + '/admin-aktivitet?kategori=%3Cb%3Etull&antall=abc');
        sjekk('et ukjent filter og et rart antall gir hele loggen, uten at noe skrives tilbake', [tullFilter.status, tullFilter.tekst.includes('<b>tull'), tullFilter.tekst.includes('Slettet møtet')], [200, false, true]);
        sjekk('ansatt og medlem kommer ikke inn (403)', [(await ansattOkt.hent(B + '/admin-aktivitet')).status, (await medlem.hent(B + '/admin-aktivitet')).status], [403, 403]);
        const annenAdmin2 = lagOkt(basis);
        await annenAdmin2.post(`/t/${annen.slug}/logg-inn`, { epost: annen.epost, passord: PASSORD });
        const annensLogg = await annenAdmin2.hent(`/t/${annen.slug}/admin-aktivitet`);
        sjekk('en annen organisasjons admin: ikke inn i vår logg, og ingenting av vårt i sin egen',
            [(await annenAdmin2.hent(B + '/admin-aktivitet')).status, annensLogg.status, annensLogg.tekst.includes('Loggperson')], [302, 200, false]);
        await pool.query('DELETE FROM meetings WHERE id = ?', [matriseMote]);
    }

    // ---------------------------------------------------------------
    overskrift('Master-admin redigerer en organisasjon; gamle adresser sendes videre');
    // ---------------------------------------------------------------
    // Kjøres nest sist: den bytter adressen til `annen`.
    {
        const epost = `${PREFIKS}master-org-${Date.now()}@system.local`;
        await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)', [epost, bcrypt.hashSync(PASSORD, 4), 'Orgmaster']);
        const master = lagOkt(basis);
        await master.post('/master/logg-inn', { epost, passord: PASSORD });
        const annenAdmin = lagOkt(basis);
        await annenAdmin.post(`/t/${annen.slug}/logg-inn`, { epost: annen.epost, passord: PASSORD });
        const side = `/master/tenants/${annen.tenantId}`;
        const hentOrg = async (id) => tenantsRepo.hentTenantVedId(id);
        const skjema = async (id, felt) => {
            const o = await hentOrg(id);
            return Object.assign({ navn: o.navn, slug: o.slug, siteNavn: o.settings.siteNavn, siteUndertekst: o.settings.siteUndertekst,
                kalenderDomene: o.settings.kalenderDomene, moteVarighetMin: String(o.settings.moteVarighetMin) }, felt);
        };

        const dash = await master.hent('/master');
        sjekkSant('dashbordet lenker til redigering, og viser status oversatt (ikke «active»)',
            dash.tekst.includes(`href="${side}"`) && !/<span class="tag">active<\/span>/.test(dash.tekst));
        const ikkeMaster = [await okt.hent(side), await okt.post(side, { csrf: 'x', navn: 'Kapret' })];
        sjekk('en organisasjons admin kommer ikke inn (sendes til master-innloggingen)', ikkeMaster.map((r) => [r.status, r.sted]), [[302, '/master'], [302, '/master']]);
        const redSide = await master.hent(side);
        const csrfM = csrfFra(redSide.tekst);
        sjekk('master-admin får siden', [redSide.status, redSide.tekst.includes(`value="${annen.slug}"`)], [200, true]);
        sjekk('en organisasjon som ikke finnes: 404', [(await master.hent('/master/tenants/999999999')).status, (await master.hent('/master/tenants/abc')).status], [404, 404]);

        const utenCsrf = await master.post(side, await skjema(annen.tenantId, { csrf: 'feil', navn: 'Uten CSRF' }));
        sjekk('uten CSRF: tilbake, og ingenting lagret', [utenCsrf.status, (await hentOrg(annen.tenantId)).navn === 'Uten CSRF'], [302, false]);
        const ugyldig = await master.post(side, await skjema(annen.tenantId, { csrf: csrfM, navn: 'Ugyldig', slug: 'To Ord', moteVarighetMin: '5' }));
        sjekk('ugyldig adresse og møtelengde: to feilmeldinger, og ingenting lagret (heller ikke navnet)',
            [ugyldig.status, (ugyldig.tekst.match(/class="melding feil"/g) || []).length, (await hentOrg(annen.tenantId)).navn === 'Ugyldig'], [200, 2, false]);

        const gammel = annen.slug;
        const ny = annen.slug + '-ny';
        const lagret = await master.post(side, await skjema(annen.tenantId, { csrf: csrfM, navn: `${PREFIKS}<script>alert(1)</script>`, slug: ny,
            siteNavn: 'Ny <b>kirke</b>', moteVarighetMin: '90' }));
        const etter = await hentOrg(annen.tenantId);
        sjekk('lagret: ny adresse, navn og møtelengde; tilbake til siden med beskjed',
            [lagret.status, lagret.sted, etter.slug, etter.settings.siteNavn, etter.settings.moteVarighetMin], [302, `${side}?lagret=byttet`, ny, 'Ny <b>kirke</b>', 90]);
        const vist = await master.hent(`${side}?lagret=byttet`);
        sjekkSant('...beskjeden sier at gamle lenker sendes videre, og den gamle adressen står i lista',
            /class="melding"/.test(vist.tekst) && vist.tekst.includes(`/t/${gammel}/`));
        const dash2 = (await master.hent('/master')).tekst;
        sjekk('HTML i navnet vises som tekst', [dash2.includes('<script>alert(1)</script>'), dash2.includes('&lt;script&gt;alert(1)')], [false, true]);
        sjekk('beskjeden på siden er en fast kode, ikke tekst fra adressen',
            (await master.hent(`${side}?lagret=${encodeURIComponent('<b>Ring 99 99 99 99</b>')}`)).tekst.includes('Ring 99'), false);

        const viaGammel = await annenAdmin.hent(`/t/${gammel}/admin?x=1`);
        const feedGammel = await annenAdmin.hent(`/t/${gammel}/feed.ics?k=abc123`);
        const postGammel = await lagOkt(basis).post(`/t/${gammel}/logg-inn`, { epost: annen.epost, passord: 'feil' });
        sjekk('den gamle adressen sendes videre med 307 — sti, spørreparametre og metode beholdes',
            [[viaGammel.status, viaGammel.sted], [feedGammel.status, feedGammel.sted], [postGammel.status, postGammel.sted]],
            [[307, `/t/${ny}/admin?x=1`], [307, `/t/${ny}/feed.ics?k=abc123`], [307, `/t/${ny}/logg-inn`]]);
        sjekk('...og en innlogget bruker er fortsatt innlogget på den nye', (await annenAdmin.hent(`/t/${ny}/admin`)).status, 200);
        sjekk('en adresse som aldri har fantes, gir fortsatt 404', (await okt.hent(`/t/${gammel}-aldri/`)).status, 404);

        const kapre = await master.post(`/master/tenants/${org.tenantId}`, await skjema(org.tenantId, { csrf: csrfM, slug: gammel }));
        sjekk('en annen organisasjon kan ikke ta den gamle adressen', [kapre.status, /class="melding feil"/.test(kapre.tekst), (await hentOrg(org.tenantId)).slug], [200, true, org.slug]);
        const nyOrg = await master.post('/master/tenants/opprett', { csrf: csrfM, slug: gammel, navn: 'Snylter', kalenderDomene: 'x.no', adminNavn: 'X', adminEpost: `${PREFIKS}x@example.com` });
        const [[{ n: snyltere }]] = await pool.query('SELECT COUNT(*) AS n FROM tenants WHERE navn = ?', ['Snylter']);
        sjekk('...heller ikke en ny organisasjon', [nyOrg.status, /class="melding feil"/.test(nyOrg.tekst), snyltere], [200, true, 0]);

        sjekk('uten SSO: ingen advarsel om omdirigeringsadressen', (await master.hent(side)).tekst.includes('/oauth/callback'), false);
        await tenantsRepo.lagreSsoConfig(annen.tenantId, { googleAktivert: true, googleClientId: 'x', googleClientSecret: 'y', microsoftAktivert: false, microsoftClientId: '', microsoftClientSecret: '', microsoftTenant: '' });
        sjekk('med SSO: siden viser omdirigeringsadressen som må registreres på nytt', (await master.hent(side)).tekst.includes(`/t/${ny}/oauth/callback`), true);

        const mrk = await annenAdmin.hent(`/t/${ny}/admin-merkevare`);
        const csrfMrk = csrfFra(mrk.tekst);
        const tomt = await annenAdmin.post(`/t/${ny}/admin-merkevare/lagre`, { csrf: csrfMrk, siteNavn: '  ', logoUrl: '/kapret.png' });
        sjekk('Merkevare: tomt visningsnavn avvises, og ingenting lagres (heller ikke logoen)',
            [tomt.sted, (await hentOrg(annen.tenantId)).settings.logoUrl], [`/t/${ny}/admin-merkevare?feil=navn`, null]);
        await annenAdmin.post(`/t/${ny}/admin-merkevare/lagre`, { csrf: csrfMrk, siteNavn: 'Egen kirke', siteUndertekst: 'Vår plan' });
        const forside = (await annenAdmin.hent(`/t/${ny}/`)).tekst;
        sjekkSant('Merkevare: organisasjonens admin endrer visningsnavnet selv, og forsiden viser det', forside.includes('Egen kirke') && forside.includes('Vår plan'));
        await pool.query('DELETE FROM master_admins WHERE epost = ?', [epost]);
    }

    // ---------------------------------------------------------------
    overskrift('Avslutte en organisasjon: utlevering og sletting over HTTP');
    // ---------------------------------------------------------------
    {
        const { LAGRINGSROT } = require('../src/vedlegg');
        const epost = `${PREFIKS}master-slett-${Date.now()}@system.local`;
        await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)', [epost, bcrypt.hashSync(PASSORD, 4), 'Slettemaster']);
        const master = lagOkt(basis);
        await master.post('/master/logg-inn', { epost, passord: PASSORD });
        const slug = `${PREFIKS}avslutt-${Math.random().toString(36).slice(2, 8)}`;
        const id = await tenantsRepo.opprett({ slug, navn: 'Avsluttes', kalenderDomene: 'avslutt.no', opprettetAv: null });
        const mappe = path.join(LAGRINGSROT, String(id));
        fs.mkdirSync(path.join(mappe, 'sang', '1'), { recursive: true });
        fs.writeFileSync(path.join(mappe, 'sang', '1', 'x.pdf'), 'noter');
        const orgMappe = path.join(LAGRINGSROT, String(org.tenantId));
        fs.mkdirSync(orgMappe, { recursive: true });
        fs.writeFileSync(path.join(orgMappe, `${PREFIKS}skal-bli.txt`), 'x');
        const side = `/master/tenants/${id}`;
        const csrfM = csrfFra((await master.hent(side)).tekst);
        const finnes = async () => !!(await tenantsRepo.hentTenantVedId(id));

        const zip = await master.hent(`${side}/utlevering.zip`);
        sjekk('master-admin laster ned alle data: en zip som vedlegg, ikke i hurtigbufferen',
            [zip.status, zip.headers.get('content-type'), /attachment; filename="zz-sec-avslutt-.*-alle-data-\d{4}-\d{2}-\d{2}\.zip"/.test(zip.headers.get('content-disposition') || ''),
                zip.headers.get('cache-control'), zip.tekst.startsWith('PK')], [200, 'application/zip', true, 'no-store', true]);
        sjekk('en organisasjons admin får ikke lastet ned (sendes til master-innloggingen)',
            [(await okt.hent(`${side}/utlevering.zip`)).status, (await okt.hent(`/master/tenants/${org.tenantId}/utlevering.zip`)).sted], [302, '/master']);

        const aktiv = await master.post(`${side}/slett`, { csrf: csrfM, bekreft: slug });
        sjekk('en AKTIV organisasjon slettes ikke, selv med riktig adresse', [aktiv.status, /class="melding feil"/.test(aktiv.tekst), await finnes()], [200, true, true]);
        const susp = await master.post(`${side}/suspender`, { csrf: csrfM, tilbake: 'side' });
        const lur = await master.post(`/master/tenants/${org.tenantId}/aktiver`, { csrf: csrfM, tilbake: '//ondt.example.com' });
        sjekk('suspender fra siden sender tilbake til siden — en annen «tilbake» sender til /master, aldri ut',
            [susp.sted, lur.sted], [side, '/master']);
        const feilAdresse = await master.post(`${side}/slett`, { csrf: csrfM, bekreft: slug + 'x' });
        const utenCsrf = await master.post(`${side}/slett`, { csrf: 'feil', bekreft: slug });
        const tenantAdmin = await okt.post(`${side}/slett`, { csrf: csrfM, bekreft: slug });
        sjekk('feil adresse, uten CSRF, eller som organisasjonens admin: ingenting slettes',
            [/class="melding feil"/.test(feilAdresse.tekst), utenCsrf.sted, tenantAdmin.sted, await finnes(), fs.existsSync(mappe)],
            [true, side, '/master', true, true]);
        const slettet = await master.post(`${side}/slett`, { csrf: csrfM, bekreft: ` ${slug.toUpperCase()} ` });
        sjekk('suspendert og riktig adresse (store bokstaver og mellomrom tåles): slettet, med filene',
            [slettet.sted, await finnes(), fs.existsSync(mappe)], ['/master?slettet=1', false, false]);
        sjekk('...og ingenting hos de andre: organisasjonen, filene', [!!(await tenantsRepo.hentTenantVedId(org.tenantId)), fs.existsSync(path.join(orgMappe, `${PREFIKS}skal-bli.txt`))], [true, true]);
        sjekk('beskjeden i panelet er en fast kode',
            [/class="melding"/.test((await master.hent('/master?slettet=1')).tekst), (await master.hent('/master?slettet=%3Cb%3EX')).tekst.includes('<b>X')], [true, false]);
        sjekk('siden og nedlastingen for en slettet organisasjon: 404', [(await master.hent(side)).status, (await master.hent(`${side}/utlevering.zip`)).status], [404, 404]);
        fs.rmSync(path.join(orgMappe, `${PREFIKS}skal-bli.txt`), { force: true });
        // Sjekket over; ryddes uansett, så en ødelagt sletting ikke etterlater filer.
        fs.rmSync(mappe, { recursive: true, force: true });
        await pool.query('DELETE FROM master_admins WHERE epost = ?', [epost]);
    }

    // ---------------------------------------------------------------
    overskrift('EasyWorship-eksport: møteredigerere og tildelte skjermteknikere');
    // ---------------------------------------------------------------
    {
        const zlib = require('zlib');
        const sangerRepo = require('../src/repos/sanger');
        const logginn = async (epost) => { const o = lagOkt(basis); await o.post(B + '/logg-inn', { epost, passord: PASSORD }); return o; };
        const sangId = await sangerRepo.opprett(org.tenantId, {
            tittel: 'Eksportsang Æøå', artist: 'Ukjent', chordproTekst: '{comment: Vers 1}\n[G]Første linje\nAndre linje',
        }, null);
        const moteId = await meetingsRepo.opprett(org.tenantId, { dato: '2031-03-03', tid: '11:00', tittel: 'EW-møte', notat: '' });
        const tomtMote = await meetingsRepo.opprett(org.tenantId, { dato: '2031-03-04', tid: '11:00', tittel: 'Uten sanger', notat: '' });
        await meetingsRepo.leggTilPunkter(org.tenantId, moteId, [
            { tittel: 'Velkommen', type: 'annet' }, { tittel: 'Eksportsang Æøå', type: 'sang', sangId }, { tittel: 'Fritekstsang', type: 'sang' },
        ]);
        const sti = `${B}/mote/${moteId}/easyworship.ewsx`;

        const fil = await okt.hent(sti, { binaer: true });
        sjekk('admin laster ned en .ewsx (en zip) som vedlegg, med datoen som navn',
            [fil.status, fil.headers.get('content-type'), fil.headers.get('content-disposition'), fil.tekst.startsWith('PK')],
            [200, 'application/octet-stream', 'attachment; filename="2031-03-03.ewsx"', true]);
        // main.db er første oppføring (deflate); navnet og ekstrafeltet står i det lokale hodet.
        const start = 30 + fil.data.readUInt16LE(26) + fil.data.readUInt16LE(28);
        const mainDb = zlib.inflateRawSync(fil.data.slice(start, start + fil.data.readUInt32LE(18)));
        const SQL = await require('sql.js')();
        const db = new SQL.Database(mainDb);
        const sanger = db.exec('SELECT title FROM presentation WHERE group_level = 0 ORDER BY order_index')[0].values.map((r) => r[0]);
        const tekst = db.exec("SELECT group_concat(t.rtf, '') FROM resource_text t")[0].values[0][0];
        db.close();
        sjekk('fila har møtets sanger i rekkefølge, med teksten fra biblioteket (uten akkorder)',
            [sanger, tekst.includes('F\\u248?rste linje'), tekst.includes('[G]')], [['Eksportsang Æøå', 'Fritekstsang'], true, false]);

        const program = (await okt.hent(`${B}/mote/${moteId}/program`)).tekst;
        const tomtProgram = (await okt.hent(`${B}/mote/${tomtMote}/program`)).tekst;
        sjekk('knappen står på programsiden når møtet har sanger, ellers ikke',
            [program.includes(`/mote/${moteId}/easyworship.ewsx`), tomtProgram.includes('easyworship.ewsx')], [true, false]);
        sjekk('møteleder og ansatt får den også',
            [(await (await logginn(org.moteLederEpost)).hent(sti)).status, (await (await logginn(org.ansattEpost)).hent(sti)).status], [200, 200]);
        const medlem = await logginn(org.medlemEpost);
        const nektet = await medlem.hent(sti);
        sjekk('et medlem uten tildelt eksportrolle får 403 som side og ser ingen knapp',
            [nektet.status, nektet.tekst.startsWith('PK'), (await medlem.hent(`${B}/mote/${moteId}`)).tekst.includes(sti)], [403, false, false]);
        const rolleCsrf = csrfFra((await okt.hent(B + '/admin-roller')).tekst);
        await okt.post(B + '/admin-roller/lagre', { csrf: rolleCsrf, navn: 'Skjerm', kanEksportereEasyWorship: 'on' });
        const skjerm = (await staffingRepo.hentAlle(org.tenantId)).find((r) => r.navn === 'Skjerm');
        sjekk('rollevalget lagres og vises avkrysset',
            [!!skjerm.kan_eksportere_easyworship, (await okt.hent(`${B}/admin-roller?rediger=${skjerm.id}`)).tekst.includes('name="kanEksportereEasyWorship" checked')],
            [true, true]);
        await meetingsRepo.settTildelinger(org.tenantId, moteId, [{ roleId: skjerm.id, userId: org.medlemId }]);
        const teknikerFil = await medlem.hent(sti, { binaer: true });
        sjekk('skjermteknikeren ser nedlastingsknappen og får en .ewsx uten hurtigbuffer',
            [teknikerFil.status, teknikerFil.headers.get('cache-control'), teknikerFil.tekst.startsWith('PK'),
                (await medlem.hent(`${B}/mote/${moteId}`)).tekst.includes(sti)], [200, 'no-store', true, true]);
        sjekk('vakt på ett møte gir bare tilgang til eksporten for det møtet',
            [(await medlem.hent(`${B}/mote/${tomtMote}/easyworship.ewsx`)).status,
                (await medlem.hent(`${B}/mote/${moteId}/rediger`)).status,
                (await medlem.hent(`${B}/mote/${moteId}/program`)).status], [403, 403, 403]);
        await meetingsRepo.settPlanPublisert(org.tenantId, moteId, false);
        sjekk('et utkast kan eksporteres av admin, mens skjermteknikeren verken ser knappen eller får fila',
            [(await okt.hent(sti)).status, (await medlem.hent(sti)).status,
                (await medlem.hent(`${B}/mote/${moteId}`)).tekst.includes(sti)], [200, 404, false]);
        await meetingsRepo.settPlanPublisert(org.tenantId, moteId, true);
        await meetingsRepo.settSvar(org.tenantId, moteId, org.medlemId, skjerm.id, 'avslatt');
        sjekk('en skjermvakt med avbud gir ikke lenger eksporttilgang', (await medlem.hent(sti)).status, 403);
        await meetingsRepo.settSvar(org.tenantId, moteId, org.medlemId, skjerm.id, 'bekreftet');
        await okt.post(B + '/admin-roller/lagre', { csrf: rolleCsrf, id: skjerm.id, navn: 'Skjerm' });
        sjekk('eksporttilgangen forsvinner med en gang valget slås av', (await medlem.hent(sti)).status, 403);
        const ute = await lagOkt(basis).hent(sti);
        sjekk('uten innlogging: til innloggingen', [ute.status, (ute.sted || '').endsWith('/logg-inn')], [302, true]);
        sjekk('en annen organisasjons møte via egen adresse: 404',
            (await okt.hent(`${B}/mote/${annen.moteId}/easyworship.ewsx`)).status, 404);
        // Adressen kan ha blitt byttet lenger opp (master-admin-testen) — bruk den gjeldende.
        const annenSlug = (await tenantsRepo.hentTenantVedId(annen.tenantId)).slug;
        const kryss = await okt.hent(`/t/${annenSlug}/mote/${annen.moteId}/easyworship.ewsx`);
        sjekk('...og via deres adresse: til deres innlogging', [kryss.status, kryss.sted], [302, `/t/${annenSlug}/logg-inn`]);
    }

    // ---------------------------------------------------------------
    overskrift('Salgssiden og demoskjemaet: bare på hovedadressen, robotvern, ingen innsprøyting');
    // ---------------------------------------------------------------
    {
        const port = Number(new URL(basis).port);
        const besokende = lagOkt(basis);
        const engelsk = await besokende.hent('/');
        sjekk('en besøkende uten språkønske får salgssiden på engelsk, med Vary: Accept-Language',
            [engelsk.status, /<html lang="en">/.test(engelsk.tekst), /Pay for what you use/.test(engelsk.tekst),
                (engelsk.headers.get('vary') || '').split(/,\s*/).includes('Accept-Language')],
            [200, true, true, true]);
        sjekk('ingen pris per bruker igjen på siden', /100 users|\$20|per user/i.test(engelsk.tekst), false);
        const norskOnske = await besokende.hent('/', { headers: { 'Accept-Language': 'nb-NO,nb;q=0.9,en;q=0.8' } });
        const englishTross = await besokende.hent('/?lang=en', { headers: { 'Accept-Language': 'nb' } });
        const norsk = await besokende.hent('/no');
        sjekk('norsk nettleser sendes til /no, ?lang=en vinner, og /no er norsk',
            [norskOnske.status, norskOnske.sted, englishTross.status, /<html lang="nb">/.test(norsk.tekst)], [302, '/no', 200, true]);
        sjekk('det som står i adressen, skrives ikke ut', (await besokende.hent('/?lang=%3Cscript%3Ealert(1)%3C/script%3E')).tekst.includes('<script>alert(1)'), false);
        const robots = await besokende.hent('/robots.txt');
        sjekk('robots.txt slipper inn salgssiden, men ikke organisasjonene, panelet og skjemaet',
            ['Disallow: /t/', 'Disallow: /master', 'Disallow: /api/'].map((l) => robots.tekst.includes(l)), [true, true, true]);
        sjekk('innlogget i en organisasjon: / sender til organisasjonen, som før', (await okt.hent('/')).sted, `${B}/`);

        // På en menighets eget domene finnes ingen salgsside, robots stenger alt, og skjemaet svarer ikke.
        const egetDomene = `salg-${org.slug}.no`;
        await tenantsRepo.settCustomDomain(org.tenantId, egetDomene, new Set());
        const egenNo = await beMedVertsnavn(port, '/no', egetDomene);
        const egenRobots = await beMedVertsnavn(port, '/robots.txt', egetDomene);
        const egenSkjema = await beMedVertsnavn(port, '/api/contact', egetDomene, { metode: 'POST', felter: { name: 'A' } });
        sjekk('på en menighets egendomene: ingen salgsside, robots stenger alt, ikke noe skjema',
            [egenNo.status, egenNo.tekst.includes('Showflow — '), egenRobots.tekst.trim(), egenSkjema.status],
            [404, false, 'User-agent: *\nDisallow: /', 404]);
        await tenantsRepo.settCustomDomain(org.tenantId, '', new Set());

        // Personvernerklæringen, vilkårene og databehandleravtalen (v1.90, src/juss.js). Serveren har testens egne
        // dokumenter (JUSS_MAPPE), så sjekkene ikke avhenger av hva som er publisert i juss/.
        {
            const T = jussMappe.TITLER;
            jussMappe.alle();
            const pv = await besokende.hent('/personvern');
            sjekk('publisert: siden vises for alle, på norsk og engelsk, uten merke til søkemotorene og uten å kunne lagres av andre',
                [pv.status, /<html lang="nb">/.test(pv.tekst), pv.tekst.includes(T.nb.personvern), pv.headers.get('x-robots-tag'), pv.headers.get('cache-control'),
                    (await besokende.hent('/dpa')).tekst.includes(T.en.databehandleravtale)],
                [200, true, true, null, 'private, no-cache', true]);
            const lenkerPaa = async (sti) => [...(await besokende.hent(sti)).tekst.matchAll(/<a href="(\/(?:personvern|vilkar|databehandleravtale|privacy|terms|dpa))"/g)].map((m) => m[1]);
            sjekk('salgssiden lenker til de tre dokumentene på sidens språk, og skjemaet til personvernerklæringen',
                [[...new Set(await lenkerPaa('/no'))].sort(), [...new Set(await lenkerPaa('/?lang=en'))].sort(), (await lenkerPaa('/no')).filter((l) => l === '/personvern').length],
                [['/databehandleravtale', '/personvern', '/vilkar'], ['/dpa', '/privacy', '/terms'], 2]);
            sjekk('/demo og innloggingen lenker dit også', [(await lenkerPaa('/demo?lang=nb')).length, await lenkerPaa('/logg-inn')], [3, ['/personvern']]);
            sjekk('innlogget i en organisasjon: lenken til personvernerklæringen står nederst', (await okt.hent(B + '/')).tekst.includes('href="/personvern"'), true);

            // Et utkast finnes ikke: ingen side for besøkende, og ingen lenker dit.
            jussMappe.sett('vilkar', 'nb', { status: 'utkast' });
            const utkast = await besokende.hent('/vilkar');
            sjekk('et utkast finnes ikke for besøkende, og salgssiden lenker ikke dit lenger',
                [utkast.status, utkast.tekst.includes(T.nb.vilkar), [...new Set(await lenkerPaa('/no'))].sort(), (await besokende.hent('/terms')).status],
                [404, false, ['/databehandleravtale', '/personvern'], 200]);
            sjekk('...heller ikke for en innlogget admin i en organisasjon', (await okt.hent('/vilkar')).status, 404);
            const DOK_STIER = ['/personvern', '/vilkar', '/databehandleravtale', '/privacy', '/terms', '/dpa'];
            const dokLenker = async (sti) => [...(await besokende.hent(sti)).tekst.matchAll(/href="(\/[a-z]+)"/g)].map((m) => m[1]).filter((h) => DOK_STIER.includes(h)).sort();
            sjekk('...og de andre sidene lenker ikke dit: verken «Se også» eller språkbryteren på den engelske',
                [await dokLenker('/personvern'), await dokLenker('/terms')], [['/databehandleravtale', '/privacy'], ['/dpa', '/privacy']]);
            jussMappe.sett('personvern', 'nb', { status: 'utkast' });
            jussMappe.sett('personvern', 'en', { status: 'utkast' });
            sjekk('personvernerklæringen som utkast: ingen lenke i appens bunntekst, på innloggingen eller ved skjemaet på salgssiden',
                [(await okt.hent(B + '/')).tekst.includes('href="/personvern"'), await lenkerPaa('/logg-inn'), await lenkerPaa('/no')], [false, [], ['/databehandleravtale']]);
            jussMappe.sett('personvern', 'nb');
            jussMappe.sett('personvern', 'en');
            const jussEpost = `${PREFIKS}master-juss-${Date.now()}@system.local`;
            await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)', [jussEpost, bcrypt.hashSync(PASSORD, 4), 'Jussmaster']);
            const jussMaster = lagOkt(basis);
            await jussMaster.post('/master/logg-inn', { epost: jussEpost, passord: PASSORD });
            const forhand = await jussMaster.hent('/vilkar');
            sjekk('master-admin ser utkastet, merket som utkast og stengt for søkemotorene',
                [forhand.status, forhand.tekst.includes(T.nb.vilkar), forhand.tekst.includes('class="juss-utkast"'), forhand.headers.get('x-robots-tag'), /<meta name="robots" content="noindex">/.test(forhand.tekst)],
                [200, true, true, 'noindex', true]);
            sjekk('...og en publisert side har ikke utkastmerket, heller ikke for master-admin',
                [(await jussMaster.hent('/personvern')).tekst.includes('class="juss-utkast"'), pv.tekst.includes('class="juss-utkast"')], [false, false]);
            await pool.query('DELETE FROM master_admins WHERE epost = ?', [jussEpost]);
            sjekk('en master-admin som er fjernet, ser ikke utkastet lenger', (await jussMaster.hent('/vilkar')).status, 404);

            // Merket «publisert» er ikke nok: står det noe igjen i klammer, er dokumentet fortsatt et utkast.
            jussMappe.sett('vilkar', 'nb', { tekst: 'Prisen er [AVKLARES: pris].' });
            sjekk('merket publisert, men med noe igjen i klammer: finnes ikke', (await besokende.hent('/vilkar')).status, 404);
            jussMappe.sett('vilkar', 'nb', { dato: '2026-02-30' });
            sjekk('...og heller ikke med en dato som ikke finnes', (await besokende.hent('/vilkar')).status, 404);

            // Teksten i dokumentet escapes: bare den lille Markdown-leseren lager HTML.
            jussMappe.sett('vilkar', 'nb', { tekst: '<script>alert(1)</script>\n\n## <img src=x onerror=alert(1)>\n\n[trykk](javascript:alert(1))\n\n| <b>a</b> |\n|---|\n| b |' });
            const skadelig = await besokende.hent('/vilkar');
            sjekk('HTML og skript i dokumentet skrives ut som tekst', [
                skadelig.status, skadelig.tekst.includes('<script>alert(1)'), /<img src=x/.test(skadelig.tekst), skadelig.tekst.includes('href="javascript:'), skadelig.tekst.includes('<b>a</b>'),
                skadelig.tekst.includes('&lt;script&gt;alert(1)&lt;/script&gt;'),
            ], [200, false, false, false, false, true]);
            jussMappe.alle();

            // Sidene er Showflows: på en menighets eget domene finnes de ikke.
            const jussDomene = `juss-${org.slug}.no`;
            await tenantsRepo.settCustomDomain(org.tenantId, jussDomene, new Set());
            sjekk('på en menighets egendomene: ingen av sidene', await Promise.all(['/personvern', '/vilkar', '/databehandleravtale', '/privacy', '/terms', '/dpa']
                .map(async (sti) => (await beMedVertsnavn(port, sti, jussDomene)).status)), [404, 404, 404, 404, 404, 404]);
            await tenantsRepo.settCustomDomain(org.tenantId, '', new Set());
            sjekk('...men på vår egen adresse, og en ukjent underside finnes ikke', [(await besokende.hent('/privacy')).status, (await besokende.hent('/personvern/annet')).status], [200, 404]);
        }

        // Innloggingen på showflow.church (v1.64): e-post OG passord, og organisasjonene vises først
        // etter riktig passord. Før viste siden hvilke organisasjoner en e-post var med i, til alle.
        const bareEpost = await besokende.post('/logg-inn', { epost: org.epost });
        const finnGammel = await besokende.post('/', { epost: org.epost });
        sjekk('/logg-inn uten passord røper ingen organisasjon, og POST / sender til /logg-inn',
            [bareEpost.status, bareEpost.tekst.includes(`/t/${org.slug}`), /class="melding feil"/.test(bareEpost.tekst), finnGammel.status, finnGammel.sted],
            [200, false, true, 303, '/logg-inn']);

        // ---- skjemaet ----
        const gyldig = { name: 'Kari Test', church: 'Testmenigheten', email: 'kari@zz-sec.test', size: 'Under 25',
            message: 'Vi vil se live-visningen.', elapsed: '9000', token: 'abc.def123.xyz' };
        const send = (felter) => lagOkt(basis).post('/api/contact', felter);
        const for0 = epostStub.meldinger.length;
        const kontaktRader = async () => (await pool.query("SELECT navn, kirke, epost, sprak, storrelse, type FROM henvendelser WHERE epost = 'kari@zz-sec.test' ORDER BY id"))[0];
        const krukke = await send({ ...gyldig, website: 'http://spam.example' });
        const utenToken = await send({ ...gyldig, token: '' });
        const forFort = await send({ ...gyldig, elapsed: '1500' });
        const feilEpost = await send({ ...gyldig, email: 'ikke-en-adresse' });
        const lenker = await send({ ...gyldig, message: 'http://a.x http://b.x http://c.x http://d.x' });
        sjekk('honningkrukke og lenkespam: «ok» til roboten, men ingenting lagret; uten token, for fort og ugyldig e-post: 400',
            [krukke.status, lenker.status, JSON.parse(lenker.tekst).ok, utenToken.status, forFort.status, feilEpost.status, (await kontaktRader()).length],
            [200, 200, true, 400, 400, 400, 0]);
        const ok = await send({ ...gyldig, lang: 'nb' });
        // Fra 1.73 går én e-post: lenken som starter prøveperioden, bare til adressen i skjemaet (test-prove har resten).
        const sendtNaa = epostStub.meldinger.slice(for0);
        sjekk('en ekte forespørsel går til innboksen med feltene og språket, og bare lenken til prøveperioden går på e-post, til den som spurte',
            [ok.status, (await kontaktRader())[0], sendtNaa.length, sendtNaa.map((m) => m.to)],
            [200, { navn: 'Kari Test', kirke: 'Testmenigheten', epost: 'kari@zz-sec.test', sprak: 'nb', storrelse: 'Under 25', type: 'kontakt' }, 1, [['kari@zz-sec.test']]]);
        const injeksjon = await send({ ...gyldig, name: 'Ola\r\nBcc: ond@angriper.example', church: 'Kirke\r\nBcc: ond@angriper.example' });
        sjekk('linjeskift i navn og menighet blir borte', [injeksjon.status, /[\r\n]/.test((await kontaktRader())[1].navn), /[\r\n]/.test((await kontaktRader())[1].kirke)], [200, false, false]);
        await send(gyldig);
        const fjerde = await send(gyldig);
        sjekk('fjerde forespørsel i timen fra samme sted: 429, og ikke lagret', [fjerde.status, (await kontaktRader()).length], [429, 3]);
        await pool.query("DELETE FROM henvendelser WHERE epost = 'kari@zz-sec.test'");
        await pool.query("DELETE FROM proveregistreringer WHERE epost = 'kari@zz-sec.test'");
    }

    // ---------------------------------------------------------------
    overskrift('Demoen: egen sandkasse, sperrer, personbytte, grense per ekte IP, utløp');
    // ---------------------------------------------------------------
    {
        const port = Number(new URL(basis).port);
        const besok = lagOkt(basis);
        const sideDemo = await besok.hent('/demo?lang=nb');
        const csrfDemo = csrfFra(sideDemo.tekst);
        sjekk('/demo: fire valg med CSRF, og salgssiden lenker dit',
            [sideDemo.status, (sideDemo.tekst.match(/name="persona"/g) || []).length, !!csrfDemo, (await besok.hent('/?lang=en')).tekst.includes('href="/demo?lang=en"')],
            [200, 4, true, true]);
        const antall = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM tenants WHERE demo_utloper > NOW()'))[0][0].n);
        const for0 = await antall();
        // Slik nginx sender det: det klienten selv skrev står til venstre, den ekte adressen til høyre.
        const fra = (forfalsket, ekte) => ({ headers: { 'X-Forwarded-For': `${forfalsket}, ${ekte}` } });
        const utenCsrf = await besok.post('/demo', { persona: 'admin', lang: 'nb' }, fra('9.9.9.0', '10.9.9.9'));
        const tullPersona = await besok.post('/demo', { csrf: csrfDemo, persona: 'kari', lang: 'nb' }, fra('9.9.9.0', '10.9.9.9'));
        sjekk('uten CSRF eller med en ukjent rolle: 400, og ingen demo laget', [utenCsrf.status, tullPersona.status, await antall()], [400, 400, for0]);

        const lag = async (forfalsket, ekte = '10.9.9.9') => {
            const r = await besok.post('/demo', { csrf: csrfDemo, persona: 'frivillig', lang: 'nb' }, fra(forfalsket, ekte));
            const m = /^\/t\/(demo-[0-9a-f]+)\/$/.exec(r.sted || '');
            if (m) demoSlugger.push(m[1]);
            return { status: r.status, slug: m && m[1] };
        };
        const forste = await lag('9.9.9.1');
        const D = `/t/${forste.slug}`;
        const inne = await besok.hent(D + '/');
        sjekk('en demo lages og du er inne som den du valgte (frivillig), med demolinja øverst',
            [forste.status, !!forste.slug, inne.status, inne.tekst.includes('class="demo-linje"'), /<option value="frivillig" selected>/.test(inne.tekst)],
            [302, true, 200, true, true]);

        // Den engelske demoen med en tysk nettleser (v1.84): før ga den en feilside (språkene gikk inn som objekter, ikke koder).
        const engelsk = lagOkt(basis);
        const csrfEngelsk = csrfFra((await engelsk.hent('/demo?lang=en')).tekst);
        const rEngelsk = await engelsk.post('/demo', { csrf: csrfEngelsk, persona: 'admin', lang: 'en' },
            { headers: { 'X-Forwarded-For': '9.9.9.2, 10.9.8.8', 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8' } });
        const engelskSlug = (/^\/t\/(demo-[0-9a-f]+)\/$/.exec(rEngelsk.sted || '') || [])[1];
        if (engelskSlug) demoSlugger.push(engelskSlug);
        const engelskInne = engelskSlug ? await engelsk.hent(`/t/${engelskSlug}/`) : { tekst: '' };
        sjekk('den engelske demoen virker, og appen står på nettleserens språk (tysk)', [rEngelsk.status, !!engelskSlug, /<html lang="de"/.test(engelskInne.tekst)], [302, true, true]);

        const csrfInne = csrfFra(inne.tekst);
        const byttUten = await besok.post(D + '/demo/bytt', { persona: 'admin' });
        const bytt = await besok.post(D + '/demo/bytt', { csrf: csrfInne, persona: 'admin' });
        sjekk('bytte til admin: krever CSRF, og gir admin-sidene', [byttUten.status, bytt.status, (await besok.hent(D + '/admin-roller')).status], [403, 302, 200]);
        const sperret = [];
        for (const s of ['/admin-sso', '/admin-url', '/admin-kalender']) {
            const r = await besok.hent(D + s);
            sperret.push([s, r.status, /slått av i demoen/.test(r.tekst)]);
        }
        sjekk('e-post, SSO, egendomene og kalenderimport er stengt i demoen, også for admin', sperret,
            ['/admin-sso', '/admin-url', '/admin-kalender'].map((s) => [s, 403, true]));
        const skjemaFil = new FormData();
        skjemaFil.append('csrf', csrfInne);
        skjemaFil.append('logo', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'logo.png');
        const opplasting = await besok.post(D + '/admin-merkevare', skjemaFil);
        // Med gyldig CSRF: ellers svarer push-ruta selv 403, og testen kunne ikke skille det fra sperren.
        const push = await besok.postJson(D + '/push/abonner', { csrf: csrfInne, abonnement: { endpoint: 'https://push.example/x' } });
        sjekk('demoen kan ikke rapportere nettleserfeil', (await besok.postJson(D + '/nettleserfeil', {
            csrf: csrfInne, side: 'chatInnboks', hendelse: 'feil', type: 'TypeError', fil: '', linje: 1, kolonne: 1,
        })).status, 403);
        const innstillinger = (await besok.hent(D + '/innstillinger')).tekst;
        sjekk('ingen filopplasting og ingen push, og de sperrede sidene står ikke i menyen',
            [opplasting.status, /slått av i demoen/.test(opplasting.tekst), push.status, /slått av i demoen/.test(push.tekst), /admin-(smtp|sso|url|kalender)/.test(innstillinger)],
            [403, true, 403, true, false]);
        sjekk('demoøkten kommer ikke inn i en ekte organisasjon', (await besok.hent(B + '/admin')).status, 302);
        const csrfOrg = csrfFra((await okt.hent(B + '/admin-roller')).tekst);
        sjekk('personbytte finnes ikke i en ekte organisasjon', (await okt.post(B + '/demo/bytt', { csrf: csrfOrg, persona: 'admin' })).status, 404);

        // Grensen per IP gjelder den EKTE adressen (trust proxy = loopback): å skrive noe
        // annet til venstre i X-Forwarded-For hjelper ikke.
        const andre = await lag('9.9.9.2');
        const tredje = await lag('9.9.9.3');
        const fjerde = await lag('9.9.9.4');
        const annenEkte = await lag('9.9.9.5', '10.9.9.8');
        sjekk('tre demoer i timen per ekte IP — en forfalsket adresse foran hjelper ikke, en annen ekte adresse slipper til',
            [andre.status, tredje.status, fjerde.status, annenEkte.status], [302, 302, 429, 302]);

        await pool.query('UPDATE tenants SET demo_utloper = NOW() - INTERVAL 1 MINUTE WHERE slug = ?', [forste.slug]);
        const utlopt = await besok.hent(D + '/');
        const ukjent = await lagOkt(basis).hent('/t/demo-000000000000/');
        sjekk('en utløpt eller slettet demo sender til /demo med en forklaring',
            [utlopt.sted, ukjent.sted, /utløpt/.test((await besok.hent('/demo?utlopt=1&lang=nb')).tekst)], ['/demo?utlopt=1', '/demo?utlopt=1', true]);
        const finn = await lagOkt(basis).post('/logg-inn', { epost: 'mari@demo.invalid' });
        sjekk('«finn organisasjonen din» viser ingen demo', [finn.status, finn.sted], [200, null]);
        const egetDomene = `demo-${org.slug}.no`;
        await tenantsRepo.settCustomDomain(org.tenantId, egetDomene, new Set());
        sjekk('ingen /demo på en menighets egendomene', (await beMedVertsnavn(port, '/demo', egetDomene)).status, 404);
        await tenantsRepo.settCustomDomain(org.tenantId, '', new Set());
    }

    // ---------------------------------------------------------------
    overskrift('Ressursbruk i master-panelet: bare master, CSRF, ingen innsprøyting, samtidig bruk telles');
    // ---------------------------------------------------------------
    {
        const WebSocket = require('ws');
        const { lagLiveToken } = require('../src/liveAuth');
        const epost = `${PREFIKS}ressurs@system.test`;
        await pool.query('DELETE FROM master_admins WHERE epost = ?', [epost]);
        await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)', [epost, bcrypt.hashSync(PASSORD, 4), 'Ressurs']);
        try {
            const master = lagOkt(basis);
            await master.post('/master/logg-inn', { epost, passord: PASSORD });
            const ondNavn = '=HYPERLINK("http://ondt.example")<img src=x onerror=alert(1)>';
            await tenantsRepo.opprett({ slug: `${PREFIKS}formel-${Math.random().toString(36).slice(2, 8)}`, navn: ondNavn, kalenderDomene: 'x.test', opprettetAv: null });
            const side = await master.hent('/master/ressursbruk');
            sjekk('master-admin ser siden med organisasjonene, men ingen demoer',
                [side.status, side.tekst.includes(`id="ressurs-${org.tenantId}"`), /demo-[0-9a-f]{12}/.test(side.tekst)], [200, true, false]);
            sjekk('et organisasjonsnavn med HTML skrives ut som tekst',
                [side.tekst.includes('<img src=x onerror'), side.tekst.includes('&lt;img src=x onerror=alert(1)&gt;')], [false, true]);
            const tenantAdmin = await okt.hent('/master/ressursbruk');
            const ute = await lagOkt(basis).hent('/master/ressursbruk');
            const tenantCsv = await okt.hent('/master/ressursbruk.csv');
            sjekk('en organisasjons admin og en uinnlogget får verken siden eller CSV-en',
                [tenantAdmin.sted, ute.sted, tenantCsv.sted], ['/master', '/master', '/master']);

            const csv = await master.hent('/master/ressursbruk.csv?maaned=2026-10', { binaer: true });
            sjekk('CSV: vedlegg med måneden i navnet, BOM, og et navn som begynner med = blir tekst, ikke formel', [
                csv.status, (csv.headers.get('content-type') || '').split(';')[0], csv.headers.get('content-disposition'),
                csv.data.slice(0, 3).toString('hex'), csv.tekst.includes(`"'=HYPERLINK(""http://ondt.example"")`), /\n=HYPERLINK/.test(csv.tekst),
            ], [200, 'text/csv', 'attachment; filename="ressursbruk-2026-10.csv"', 'efbbbf', true, false]);

            await pool.query('DELETE FROM ressursbruk_lagring WHERE tenant_id = ?', [org.tenantId]);
            const lagringRad = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM ressursbruk_lagring WHERE tenant_id = ?', [org.tenantId]))[0][0].n);
            const malUten = await master.post('/master/ressursbruk/mal', { maaned: '2026-10' });
            sjekk('«Mål nå» uten CSRF gjør ingenting', [malUten.sted, await lagringRad()], ['/master/ressursbruk', 0]);
            const mal = await master.post('/master/ressursbruk/mal', { csrf: csrfFra(side.tekst), maaned: '2026-10' });
            sjekk('...med CSRF måles lagringen, og du kommer tilbake til samme måned',
                [mal.sted, await lagringRad()], ['/master/ressursbruk?maaned=2026-10&malt=1', 1]);
            sjekk('en ugyldig måned gir inneværende måned, og det som står i adressen skrives ikke ut', [
                (await master.hent('/master/ressursbruk?maaned=2026-13')).status,
                (await master.hent('/master/ressursbruk?maaned=%3Cscript%3Ealert(1)%3C/script%3E')).tekst.includes('<script>alert(1)'),
            ], [200, false]);

            // Samtidig bruk: en ekte live-tilkobling (src/ws.js) skal telle med en gang.
            const naa = async () => {
                const html = (await master.hent('/master/ressursbruk')).tekst;
                const rad = (html.match(new RegExp(`<tr id="ressurs-${org.tenantId}">([\\s\\S]*?)</tr>`)) || [])[1] || '';
                return [...rad.matchAll(/<td class="tall">\s*([^<\s]+)/g)].map((m) => m[1])[3];
            };
            const ws = new WebSocket(`${basis.replace(/^http/, 'ws')}/ws/live?id=${org.moteId}&token=${encodeURIComponent(lagLiveToken(org.adminId, org.moteId))}`);
            await new Promise((ok, feil) => { ws.once('message', ok); ws.once('error', feil); setTimeout(() => feil(new Error('fikk ingen live-status')), 5000); });
            const under = await naa();
            // Cloudflare kutter stille tilkoblinger: serveren må holde dem i live selv.
            const ping = await new Promise((ok) => { ws.once('ping', () => ok(true)); setTimeout(() => ok(false), 3000); });
            sjekk('serveren sender hjerteslag på en åpen live-tilkobling', ping, true);
            ws.close();
            await new Promise((r) => setTimeout(r, 300));
            sjekk('en ekte live-tilkobling telles som samtidig bruk nå, og forsvinner når den lukkes', [under, await naa()], ['1', '0']);
        } finally {
            await pool.query('DELETE FROM master_admins WHERE epost = ?', [epost]);
        }
    }

    // ---------------------------------------------------------------
    overskrift('Mellomlagring: ingenting bak innlogging kan havne i Cloudflare');
    // ---------------------------------------------------------------
    {
        // Cloudflare lagrer etter endelsen i adressen, så disse er de farlige. Sjekket både med innlogging og uten.
        const privatSvar = (r) => /(^|[\s,])(private|no-store)([\s,]|$)/.test(r.headers.get('cache-control') || '');
        const moteId = org.moteId;
        const stier = ['/admin', '/min-konto', '/admin-eksport/personer.csv', '/admin-eksport/moter.csv', '/admin-besok/rapport.csv', '/admin-sanger/rapport.csv',
            `/mote/${moteId}/program.pdf`, `/mote/${moteId}/easyworship.ewsx`];
        const utenPrivat = [];
        for (const sti of stier) {
            const r = await okt.hent(B + sti);
            if (!privatSvar(r)) utenPrivat.push(`${sti} (${r.status}): ${r.headers.get('cache-control')}`);
        }
        sjekk('innlogget: alt er privat, også der svaret er en fil', utenPrivat, []);
        const eksport = await okt.hent(B + '/admin-eksport/personer.csv');
        sjekk('...og det er ekte filer som prøves, ikke en omdirigering', [eksport.status, /text\/csv/.test(eksport.headers.get('content-type') || '')], [200, true]);
        const utenInnlogging = lagOkt(basis);
        const utenPrivatAnon = [];
        for (const sti of [...stier, '/logg-inn']) {
            const r = await utenInnlogging.hent(B + sti);
            if (!privatSvar(r)) utenPrivatAnon.push(`${sti} (${r.status})`);
        }
        sjekk('ikke innlogget: omdirigeringer og innlogging er heller ikke til å lagre', utenPrivatAnon, []);
        const css = await utenInnlogging.hent('/style.css');
        sjekk('offentlige filer kan fortsatt lagres', privatSvar(css), false);
    }

    // ---------------------------------------------------------------
    overskrift('Passordgjetting');
    // ---------------------------------------------------------------
    // Kjøres SIST: den låser kontoen den bruker.
    const offer = lagOkt(basis);
    for (let i = 0; i < 5; i++) {
        await offer.post(B + '/logg-inn', { epost: org.offerEpost, passord: 'feil' + i });
    }
    const etterFem = await offer.post(B + '/logg-inn', { epost: org.offerEpost, passord: PASSORD });
    sjekkSant('riktig passord avvises mens sperren er aktiv', etterFem.status !== 302);
    sjekkSant('brukeren får vite at det er en sperre',
        /for mange|prøv igjen om/i.test(etterFem.tekst));
    const [[rad]] = await pool.query('SELECT k.laast_ute_til FROM users u JOIN kontoer k ON k.id = u.konto_id WHERE u.epost = ?', [org.offerEpost]);
    sjekkSant('utestengelsen er lagret i databasen (overlever omstart)', rad && rad.laast_ute_til);

    // ---------------------------------------------------------------
    overskrift('Et avvist WebSocket-oppsett får et HTTP-svar, ikke bare en lukket tilkobling (v1.102.1)');
    // ---------------------------------------------------------------
    {
        // nginx regner en tilkobling som lukkes uten svar som en feil på prosessen. Én nettleser med et utgått live-token
        // fikk nginx til å ta ut begge prosessene: showflow.church svarte 502 i fem sekunder (29. nov 2026, også 22. nov).
        const { lagLiveToken, lagChatToken, lagIntercomToken } = require('../src/liveAuth');
        const gammelt = (lag) => {
            const ekte = Date.now;
            Date.now = () => ekte() - 7 * 3600 * 1000;
            try { return lag(); } finally { Date.now = ekte; }
        };
        const live = (moteId, token) => `/ws/live?id=${moteId}&token=${encodeURIComponent(token)}`;
        const INGEN = 2000000000;
        const tilfeller = [
            ['/ws/live uten møte-id', '/ws/live?token=x', '400'],
            ['/ws/live med en møte-id som ikke er et tall', live('12abc', lagLiveToken(org.adminId, org.moteId)), '400'],
            ['/ws/live med et ugyldig token', live(org.moteId, 'tull'), '401'],
            ['/ws/live med et utgått token', live(org.moteId, gammelt(() => lagLiveToken(org.adminId, org.moteId))), '401'],
            ['/ws/live med et token for et annet møte', live(org.moteId, lagLiveToken(org.adminId, annen.moteId)), '401'],
            ['/ws/live for et møte som ikke finnes', live(INGEN, lagLiveToken(org.adminId, INGEN)), '404'],
            ['/ws/live for en person som ikke finnes', live(org.moteId, lagLiveToken(INGEN, org.moteId)), '403'],
            ['/ws/live for et møte i en annen organisasjon', live(annen.moteId, lagLiveToken(org.adminId, annen.moteId)), '403'],
            ['/ws/chat med et ugyldig token', '/ws/chat?token=tull', '401'],
            ['/ws/chat med et utgått token', `/ws/chat?token=${encodeURIComponent(gammelt(() => lagChatToken(org.adminId, org.tenantId)))}`, '401'],
            ['/ws/intercom med et ugyldig token', '/ws/intercom?token=tull', '401'],
            ['/ws/intercom for en person som ikke finnes', `/ws/intercom?token=${encodeURIComponent(lagIntercomToken(INGEN, org.tenantId, 'bruker'))}`, '403'],
            ['en adresse under /ws som ikke finnes', '/ws/finnes-ikke', '404'],
        ];
        const fikk = [];
        for (const [navn, sti] of tilfeller) {
            const r = await wsOppkobling(basis, sti);
            fikk.push([navn, r.status, r.lukk, r.lukket]);
        }
        sjekk('hvert avslag er et HTTP-svar med riktig kode og «Connection: close», og serveren lukker med én gang etterpå',
            fikk, tilfeller.map(([navn, , kode]) => [navn, kode, true, true]));
        const ok = [];
        for (const sti of [live(org.moteId, lagLiveToken(org.adminId, org.moteId)), `/ws/chat?token=${encodeURIComponent(lagChatToken(org.adminId, org.tenantId))}`]) {
            const r = await wsOppkobling(basis, sti);
            ok.push([r.status, r.lukket]);
        }
        sjekk('...mens en gyldig oppkobling til live og chatten fortsatt får 101 og står åpen', ok, [['101', false], ['101', false]]);

        // Tokenadressene sidene henter en ny adresse fra før hvert nytt forsøk (public/sanntid.js).
        const fraRute = [];
        for (const sti of [`/live/${org.moteId}/token`, `/live/${org.moteId}/scene/token`, '/chat/token']) {
            const r = await okt.hent(B + sti);
            const d = r.status === 200 ? JSON.parse(r.tekst) : {};
            const forbindelse = d.wsUrl ? await wsOppkobling(basis, d.wsUrl) : {};
            fraRute.push([sti, r.status, String(d.wsUrl || '').split('?')[0], forbindelse.status]);
        }
        sjekk('tokenadressene gir en ny adresse som virker (101), for live, sceneklokka og chatten', fraRute, [
            [`/live/${org.moteId}/token`, 200, '/ws/live', '101'], [`/live/${org.moteId}/scene/token`, 200, '/ws/live', '101'], ['/chat/token', 200, '/ws/chat', '101']]);
        const uten = lagOkt(basis);
        sjekk('...uten innlogging til innloggingen, og et møte i en annen organisasjon gir 404', [
            (await uten.hent(B + `/live/${org.moteId}/token`)).sted, (await uten.hent(B + '/chat/token')).sted,
            (await okt.hent(B + `/live/${annen.moteId}/token`)).status,
        ], [`${B}/logg-inn`, `${B}/logg-inn`, 404]);

        // Databasen som ikke svarer, kan ikke framprovoseres i serverprosessen: samme kode i en liten server her, med repoet byttet ut.
        const wsModul = require('../src/ws');
        const intercomRepo = require('../src/repos/intercom');
        const lokal = http.createServer();
        wsModul.settOpp(lokal);
        await new Promise((ok) => lokal.listen(0, '127.0.0.1', ok));
        const lokalBasis = `http://127.0.0.1:${lokal.address().port}`;
        // En klient som aldri lukker sin side (allowHalfOpen): http.Server lar socketen stå halvåpen etter svaret,
        // så serveren må lukke den selv. En vanlig klient svarer på serverens FIN, og ser derfor ikke forskjellen.
        const halv = net.connect({ port: lokal.address().port, host: '127.0.0.1', allowHalfOpen: true });
        halv.on('error', () => {});
        let halvSvar = '';
        halv.setEncoding('latin1');
        halv.on('data', (d) => { halvSvar += d; });
        halv.write('GET /ws/live?token=x HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
            + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
        for (let i = 0; i < 40 && !halvSvar.includes('\r\n\r\n'); i++) await new Promise((r) => setTimeout(r, 25));
        await new Promise((r) => setTimeout(r, 300));
        const igjen = await new Promise((ok) => lokal.getConnections((f, n) => ok(n)));
        halv.destroy();
        sjekk('en klient som aldri lukker sin side, får svaret og holder ikke socketen åpen hos serveren',
            [halvSvar.split('\r\n')[0], igjen], ['HTTP/1.1 400 Bad Request', 0]);
        // Et uventet unntak etter at 101 er sendt (her: i `ws`-tilbakekallet): bare lukk, aldri et HTTP-svar inn i
        // WebSocket-strømmen. Feilen logges (console.error er feilloggen i serveren).
        // Og før oppgraderingen (her: intercomens behandler kaster): 500.
        const samtidig = require('../src/samtidig');
        const intercomModul = require('../src/intercom');
        const [ekteKoble, ekteHaandter, ekteFeil] = [samtidig.koble, intercomModul.haandter, console.error];
        const logget = [];
        samtidig.koble = () => { throw new Error('uventet (test)'); };
        intercomModul.haandter = async () => { throw new Error('uventet før (test)'); };
        console.error = (...a) => logget.push(a.join(' '));
        let etter101;
        let for101;
        try {
            etter101 = await wsOppkobling(lokalBasis, live(org.moteId, lagLiveToken(org.adminId, org.moteId)));
            for101 = await wsOppkobling(lokalBasis, '/ws/intercom?token=x');
        } finally {
            samtidig.koble = ekteKoble;
            intercomModul.haandter = ekteHaandter;
            console.error = ekteFeil;
        }
        sjekk('et unntak etter 101: tilkoblingen lukkes uten et HTTP-svar etter oppgraderingen, og feilen logges', [
            etter101.status, etter101.lukket, (etter101.data.match(/HTTP\/1\.1 /g) || []).length,
            logget.some((l) => l.includes('WebSocket: oppkoblingen feilet: uventet (test)')),
        ], ['101', true, 1, true]);
        sjekk('...og et unntak før oppgraderingen gir 500, og logges',
            [for101.status, for101.lukk, for101.lukket, logget.some((l) => l.includes('uventet før (test)'))], ['500', true, true, true]);

        const [ekteMote, ekteKanaler] = [meetingsRepo.hentForWs, intercomRepo.hentKanaler];
        meetingsRepo.hentForWs = async () => { throw new Error('databasen er nede (test)'); };
        intercomRepo.hentKanaler = async () => { throw new Error('databasen er nede (test)'); };
        try {
            const l = await wsOppkobling(lokalBasis, live(org.moteId, lagLiveToken(org.adminId, org.moteId)));
            const ic = await wsOppkobling(lokalBasis, `/ws/intercom?token=${encodeURIComponent(lagIntercomToken(org.adminId, org.tenantId, 'bruker'))}`);
            sjekk('databasen svarer ikke: 503 på live og intercomen', [[l.status, l.lukk, l.lukket], [ic.status, ic.lukk, ic.lukket]], [['503', true, true], ['503', true, true]]);
        } finally {
            meetingsRepo.hentForWs = ekteMote;
            intercomRepo.hentKanaler = ekteKanaler;
            lokal.close();
        }
    }

    // ---------------------------------------------------------------
    overskrift('Sanntidstilkoblingen i nettleseren (public/sanntid.js, v1.102.1): nytt token før hvert nytt forsøk');
    // ---------------------------------------------------------------
    await provSanntidSkriptet();

    // ---------------------------------------------------------------
    overskrift('En tilkobling som brytes midt i en WebSocket-oppkobling, velter ikke serveren');
    // ---------------------------------------------------------------
    {
        // Node tar bort feilbehandleren ved en oppgradering, og med et gyldig token venter serveren på databasen før
        // `ws` setter sin. En brutt tilkobling i det hullet var et ufanget unntak: hele prosessen falt, for alle kundene (v1.70.1).
        const net = require('net');
        const { lagLiveToken } = require('../src/liveAuth');
        const adresse = new URL(basis);
        const sti = `/ws/live?id=${org.moteId}&token=${encodeURIComponent(lagLiveToken(org.adminId, org.moteId))}`;
        for (let i = 0; i < 400; i++) {
            const s = net.connect(Number(adresse.port), adresse.hostname);
            s.on('error', () => {});
            s.write(`GET ${sti} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
            await new Promise((ok) => setTimeout(ok, i % 4));
            s.resetAndDestroy();
        }
        await new Promise((ok) => setTimeout(ok, 800));
        const svar = await fetch(`${basis}/healthz`).then((r) => r.status, () => 'serveren krasjet');
        sjekk('400 brutte oppkoblinger med gyldig token: serveren svarer fortsatt', svar, 200);
    }
}

// ---------- Oppsett ----------

async function lagOrganisasjon(navn) {
    const slug = PREFIKS + navn + '-' + Math.random().toString(36).slice(2, 8);
    const tenantId = await tenantsRepo.opprett({
        slug, navn: 'Sikkerhetstest ' + navn, kalenderDomene: 'test.local', opprettetAv: null,
    });
    const hash = bcrypt.hashSync(PASSORD, 10);

    const admin = await usersRepo.opprettInvitasjon(tenantId, {
        navn: 'Admin', epost: `admin@${slug}.local`, rolle: 'admin',
    });
    await usersRepo.settPassordOgAktiver(admin.id, hash);

    const medlem = await usersRepo.opprettInvitasjon(tenantId, {
        navn: 'Medlem', epost: `medlem@${slug}.local`, rolle: 'member',
    });
    await usersRepo.settPassordOgAktiver(medlem.id, hash);

    // Egen konto til gjettingstesten, så de andre ikke låses ute.
    const offer = await usersRepo.opprettInvitasjon(tenantId, {
        navn: 'Offer', epost: `offer@${slug}.local`, rolle: 'member',
    });
    await usersRepo.settPassordOgAktiver(offer.id, hash);

    const moteId = await meetingsRepo.opprett(tenantId, {
        dato: '2099-01-01', tid: '11:00', tittel: 'Testmøte', notat: '',
    });

    // Én hovedmøterolle og én søndagsskolerolle — grunnlaget for å teste at
    // søndagsskolesiden ikke slipper til den første.
    await staffingRepo.opprett(tenantId, 'Lyd');
    await staffingRepo.opprett(tenantId, 'Hobby', 'sondagsskole');
    const roller = await staffingRepo.hentAlle(tenantId);
    const hovedRolle = roller.find((r) => !r.gruppe);
    const ssRolle = roller.find((r) => r.gruppe === 'sondagsskole');

    // Egen konto med søndagsskoleleder-rollen.
    const ssLeder = await usersRepo.opprettInvitasjon(tenantId, {
        navn: 'SS-leder', epost: `ssleder@${slug}.local`, rolle: 'sondagsskoleleder',
    });
    await usersRepo.settPassordOgAktiver(ssLeder.id, hash);

    // Ansatt og møteleder: de to rollene som ser NOEN, men ikke alle,
    // innstillingssider. Uten dem kan ingen test oppdage at en side lekker
    // til feil nivå.
    const ansatt = await usersRepo.opprettInvitasjon(tenantId, {
        navn: 'Ansatt', epost: `ansatt@${slug}.local`, rolle: 'ansatt',
    });
    await usersRepo.settPassordOgAktiver(ansatt.id, hash);
    const moteleder = await usersRepo.opprettInvitasjon(tenantId, {
        navn: 'Møteleder', epost: `moteleder@${slug}.local`, rolle: 'moteleder',
    });
    await usersRepo.settPassordOgAktiver(moteleder.id, hash);

    // Design: to bestillere og en designer — alle helt vanlige «member»-kontoer.
    // Tilgangen kommer fra avkryssingene, ikke fra tilgangsnivået.
    const lagDesignBruker = async (nokkel, navn, tilgang) => {
        const b = await usersRepo.opprettInvitasjon(tenantId, { navn, epost: `${nokkel}@${slug}.local`, rolle: 'member' });
        await usersRepo.settPassordOgAktiver(b.id, hash);
        await usersRepo.settDesignTilgang(tenantId, b.id, tilgang);
        return b.id;
    };
    const bestillerId = await lagDesignBruker('bestiller', 'Bestiller', { kanBestille: true, erDesigner: false });
    const bestiller2Id = await lagDesignBruker('bestiller2', 'Bestiller To', { kanBestille: true, erDesigner: false });
    const designerId = await lagDesignBruker('designer', 'Designer', { kanBestille: false, erDesigner: true });

    // Matplanlegging: en «Kjøkken»-rolle (er_matrolle) og en helt vanlig
    // «member»-konto som IKKE er tildelt den — se overskriften «Matplanlegging».
    await staffingRepo.opprett(tenantId, 'Kjøkken', null, true);
    const kjokkenRolle = (await staffingRepo.hentAlle(tenantId)).find((r) => r.er_matrolle);
    const kokk = await usersRepo.opprettInvitasjon(tenantId, {
        navn: 'Kokk', epost: `kokk@${slug}.local`, rolle: 'member',
    });
    await usersRepo.settPassordOgAktiver(kokk.id, hash);

    return {
        bestillerId, bestiller2Id, designerId,
        bestillerEpost: `bestiller@${slug}.local`,
        bestiller2Epost: `bestiller2@${slug}.local`,
        designerEpost: `designer@${slug}.local`,
        kokkId: kokk.id, kjokkenRolleId: kjokkenRolle.id,
        kokkEpost: `kokk@${slug}.local`,
        tenantId, slug, moteId,
        adminId: admin.id, medlemId: medlem.id, ssLederId: ssLeder.id,
        hovedRolleId: hovedRolle.id, ssRolleId: ssRolle.id,
        epost: `admin@${slug}.local`,
        medlemEpost: `medlem@${slug}.local`,
        ssLederEpost: `ssleder@${slug}.local`,
        ansattEpost: `ansatt@${slug}.local`,
        moteLederEpost: `moteleder@${slug}.local`,
        offerEpost: `offer@${slug}.local`,
    };
}

(async () => {
    let kode = 0;
    let server = null;
    let epostStub = null;
    try {
        const gamle = await ryddBort();
        if (gamle > 0) console.log(`(ryddet bort ${gamle} testorganisasjon(er) fra en tidligere kjøring)`);

        const org = await lagOrganisasjon('a');
        const annen = await lagOrganisasjon('b');
        epostStub = await lagEpostStub();
        jussMappe = require('./testhjelp').lagJussMappe();

        const port = await ledigPort();
        const basis = `http://127.0.0.1:${port}`;
        console.log(`(starter egen server på port ${port})`);
        server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
            // DESIGN_MAKS_MB=1: så «for stor fil» kan testes uten å sende titalls MB.
            env: Object.assign({}, process.env, { PORT: String(port), DESIGN_MAKS_MB: '1', WS_HJERTESLAG_MS: '200', FEILLOGG_FLUSH_MS: '100',
                SMTP2GO_API_KEY: NOKKEL_EPOST, EPOST_FRA: 'salg@zz-sec.test', SMTP2GO_API_URL: `http://127.0.0.1:${epostStub.port}/v3/email/send`,
                KONTAKT_TIL: 'mottak@zz-sec.test', JUSS_MAPPE: jussMappe.mappe,
                AAPANEL_URL: 'http://127.0.0.1:1/' + AAPANEL_STI, AAPANEL_API_KEY: PREFIKS + 'nokkel' }),
            // TEST_SERVERLOGG=fil.log tar vare på serverens utdata. Uten det kastes de,
            // og en 500 i en test gir ingen ledetråd om hva som gikk galt.
            stdio: process.env.TEST_SERVERLOGG
                ? ['ignore', fs.openSync(process.env.TEST_SERVERLOGG, 'w'), fs.openSync(process.env.TEST_SERVERLOGG, 'a')]
                : 'ignore',
        });

        if (!(await ventPaaServer(basis))) {
            throw new Error('serveren startet ikke innen tidsfristen');
        }
        await kjor(basis, org, annen, epostStub);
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
        if (epostStub) epostStub.server.close();
        if (jussMappe) jussMappe.fjern();
        if (demoSlugger.length) await pool.query("DELETE FROM tenants WHERE slug IN (?) AND slug LIKE 'demo-%'", [demoSlugger]);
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
