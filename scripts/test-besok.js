/**
 * Besøksstatistikken for de offentlige sidene (v1.102, src/besok.js, /master/besok), over HTTP.
 *
 * Sjekker at
 *  - salgssiden, siden om Lys og demoen telles med fast sti, språk og enhet, og nedlastingen av Lys, en startet demo og
 *    en henvendelse fra skjemaet som hendelser;
 *  - en besøkende er én per dag, og at en nettleser som ber om ikke å bli sporet (DNT, GPC), telles uten å bli en;
 *  - henvisningen bare blir vertsnavnet, og aldri vår egen adresse, stien eller spørringen;
 *  - roboter, skript, forhåndshenting, HEAD og MSP-adminens egne besøk ikke telles;
 *  - ingen IP-adresse eller nettleser lagres;
 *  - bare master-admin ser /master/besok, og at tallene på siden er de i databasen;
 *  - ryddingen tar kodene og nøklene fra før i dag og radene eldre enn to år, og ikke noe annet.
 *
 * Kjøres med: npm run test-besok. Egen server, en falsk utgaveliste for Lys, adresser @zz-bes.test. Radene i
 * `nettsted_besok` har ingenting som peker på testen, så testen tar vare på id-ene til radene den lager (over den
 * høyeste fra før) og sletter bare dem. Kodene for besøkende regnes ut på nytt av testen og slettes på kode.
 */
require('dotenv').config();
const http = require('http');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const repo = require('../src/repos/besok');
const usersRepo = require('../src/repos/users');
const { iDag } = require('../src/helpers');
const { lagTeller, lagOkt, csrfFra, startServer } = require('./testhjelp');
const { tilgjengelighetsfunn, skriptfunn } = require('./test-crawl');
const nb = require('../locales/nb.json');

const DOMENE = 'zz-bes.test';
const PASSORD = 'Testpassord123!';
const teller = lagTeller();
const sjekk = teller.sjekk.bind(teller);
const overskrift = teller.overskrift;
const MERKE = crypto.randomBytes(4).toString('hex');
const PC = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 zz-bes-${MERKE}`;
const IPHONE = `Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1 zz-bes-${MERKE}`;
const IPAD = `Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1 zz-bes-${MERKE}`;
const ANDRE = (n) => `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 zz-bes-${MERKE}-${n}`;
const brukteUa = new Set();
const demoer = [];
const vent = (ms) => new Promise((r) => setTimeout(r, ms));

let startId = 0;
const mine = new Set();
/** Radene laget siden starten (eller siden `fra`), og de huskes til ryddingen. */
async function nyeRader(fra = startId) {
    const [rader] = await pool.query('SELECT * FROM nettsted_besok WHERE id > ? ORDER BY id', [fra]);
    rader.forEach((r) => mine.add(r.id));
    return rader;
}
const sisteId = async () => (await pool.query('SELECT COALESCE(MAX(id), 0) AS id FROM nettsted_besok'))[0][0].id;
/** Venter til `antall` nye rader er skrevet etter `fra` (lagringen går etter at siden er sendt). */
async function ventPaRader(fra, antall, ms = 3000) {
    const slutt = Date.now() + ms;
    let rader = await nyeRader(fra);
    while (rader.length < antall && Date.now() < slutt) {
        await vent(25);
        rader = await nyeRader(fra);
    }
    return rader;
}
/** Ett besøk med en nettleser, og raden det ga (eller null). `ingen` venter litt og gir alle nye rader. */
async function besok(basis, sti, { ua = PC, headers = {}, method = 'GET', ingen = false } = {}) {
    brukteUa.add(ua);
    const fra = await sisteId();
    const svar = await fetch(basis + sti, { method, headers: { 'User-Agent': ua, 'Accept-Language': 'en', ...headers }, redirect: 'manual' });
    await svar.arrayBuffer();
    if (ingen) {
        await vent(300);
        return { svar, rader: await nyeRader(fra) };
    }
    const rader = await ventPaRader(fra, 1);
    return { svar, rad: rader[0] || null, rader };
}

async function ryddBort() {
    if (mine.size) await pool.query('DELETE FROM nettsted_besok WHERE id IN (?)', [[...mine]]);
    // Kodene for testens besøkende i dag: regnet ut av dagens nøkkel, IP-en og nettleseren, og slettet på kode.
    const [[salt]] = await pool.query('SELECT salt FROM nettsted_besok_salt WHERE dag = ?', [iDag()]);
    if (salt && brukteUa.size) {
        const koder = [...brukteUa].flatMap((ua) => ['127.0.0.1', '::ffff:127.0.0.1', '::1']
            .map((ip) => crypto.createHash('sha256').update(`${salt.salt}|${ip}|${ua}`).digest('hex')));
        await pool.query('DELETE FROM nettsted_besok_dag WHERE dag = ? AND kode IN (?)', [iDag(), koder]);
    }
    for (const slug of demoer.splice(0)) await pool.query("DELETE FROM tenants WHERE slug = ? AND slug LIKE 'demo-%'", [slug]);
    await pool.query('DELETE FROM henvendelser WHERE epost LIKE ?', [`%@${DOMENE}`]);
    await pool.query('DELETE FROM proveregistreringer WHERE epost LIKE ?', [`%@${DOMENE}`]);
    await pool.query('DELETE FROM master_admins WHERE epost LIKE ?', [`%@${DOMENE}`]);
    const [kontoer] = await pool.query('SELECT id FROM kontoer WHERE epost LIKE ?', [`%@${DOMENE}`]);
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
}

async function kjor(basis, falskOrigin, masterEpost) {
    const iDagNa = iDag();
    const for_ = await repo.statistikk(iDagNa, iDagNa);
    startId = await sisteId();

    // ---------------------------------------------------------------
    overskrift('Sidene og besøkende');
    // ---------------------------------------------------------------
    const forste = await besok(basis, '/?lang=en');
    sjekk('salgssiden: én rad med fast sti, språk, enhet og «ny besøkende», uten kilde', forste.rad && [
        forste.svar.status, forste.rad.hendelse, forste.rad.sti, forste.rad.sprak, forste.rad.enhet, !!forste.rad.ny, forste.rad.kilde,
    ], [200, 'side', '/', 'en', 'pc', true, null]);
    const andre = await besok(basis, '/no', { headers: { 'Accept-Language': 'nb' } });
    sjekk('samme nettleser igjen samme dag: telles som visning, ikke som ny besøkende', andre.rad && [andre.rad.sti, andre.rad.sprak, !!andre.rad.ny], ['/no', 'nb', false]);
    const lys = await besok(basis, '/lys');
    const lysNo = await besok(basis, '/no/lys', { headers: { 'Accept-Language': 'nb' } });
    const demoSide = await besok(basis, '/demo?utlopt=1');
    sjekk('/lys, /no/lys og /demo har hver sin faste sti (uten spørringen)', [lys.rad && lys.rad.sti, lysNo.rad && lysNo.rad.sti, lysNo.rad && lysNo.rad.sprak, demoSide.rad && demoSide.rad.sti],
        ['/lys', '/no/lys', 'nb', '/demo']);

    const mobil = await besok(basis, '/', { ua: IPHONE, headers: { Referer: 'https://www.example.org/hemmelig/sti?q=hemmelig' } });
    sjekk('telefon fra et annet nettsted: enhet «mobil», kilden bare vertsnavnet uten www, og en ny besøkende', mobil.rad && [mobil.rad.enhet, mobil.rad.kilde, !!mobil.rad.ny],
        ['mobil', 'example.org', true]);
    const brett = await besok(basis, '/', { ua: IPAD, headers: { Referer: `${basis}/lys` } });
    sjekk('nettbrett fra vår egen side: enhet «nettbrett» og ingen kilde', brett.rad && [brett.rad.enhet, brett.rad.kilde], ['nettbrett', null]);
    const app = await besok(basis, '/', { ua: ANDRE('app'), headers: { Referer: 'android-app://com.example/' } });
    sjekk('en henvisning som ikke er en nettside, gir ingen kilde', app.rad && app.rad.kilde, null);

    const dnt = await besok(basis, '/', { ua: ANDRE('dnt'), headers: { DNT: '1' } });
    const gpc = await besok(basis, '/', { ua: ANDRE('gpc'), headers: { 'Sec-GPC': '1' } });
    sjekk('DNT og GPC: visningen telles, men aldri som besøkende', [dnt.rad && dnt.rad.hendelse, dnt.rad && !!dnt.rad.ny, gpc.rad && gpc.rad.hendelse, gpc.rad && !!gpc.rad.ny],
        ['side', false, 'side', false]);
    const [[{ salt }]] = await pool.query('SELECT salt FROM nettsted_besok_salt WHERE dag = ?', [iDagNa]);
    const koderFor = (ua) => ['127.0.0.1', '::ffff:127.0.0.1', '::1'].map((ip) => crypto.createHash('sha256').update(`${salt}|${ip}|${ua}`).digest('hex'));
    const antallKoder = async (ua) => Number((await pool.query('SELECT COUNT(*) AS n FROM nettsted_besok_dag WHERE dag = ? AND kode IN (?)', [iDagNa, koderFor(ua)]))[0][0].n);
    sjekk('...og ingen kode lagres for dem, mens en vanlig besøkende har én (testen regner ut den samme koden)',
        [await antallKoder(ANDRE('dnt')), await antallKoder(ANDRE('gpc')), await antallKoder(IPHONE)], [0, 0, 1]);

    // ---------------------------------------------------------------
    overskrift('Det som ikke telles');
    // ---------------------------------------------------------------
    const ikke = [
        ['en robot', { ua: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' }],
        ['et skript (Node sin fetch sier bare «node»)', { ua: 'node' }],
        ['et verktøy uten «Mozilla/»', { ua: 'curl/8.7.1' }],
        ['en hodeløs nettleser', { ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0 Safari/537.36' }],
        ['forhåndshenting (Sec-Purpose)', { headers: { 'Sec-Purpose': 'prefetch;prerender' } }],
        ['forhåndshenting (Purpose)', { headers: { Purpose: 'prefetch' } }],
        ['HEAD', { method: 'HEAD' }],
    ];
    for (const [navn, valg] of ikke) {
        const r = await besok(basis, '/', { ...valg, ingen: true });
        sjekk(`telles ikke: ${navn}`, [r.svar.status, r.rader.length], [200, 0]);
    }
    const master = lagOkt(basis);
    await master.post('/master/logg-inn', { epost: masterEpost, passord: PASSORD }, { headers: { 'User-Agent': PC } });
    const fraMaster = await sisteId();
    await master.hent('/', { headers: { 'User-Agent': PC } });
    await master.hent('/lys', { headers: { 'User-Agent': PC } });
    await vent(300);
    sjekk('telles ikke: MSP-adminens egne besøk', (await nyeRader(fraMaster)).length, 0);

    // ---------------------------------------------------------------
    overskrift('Hendelsene');
    // ---------------------------------------------------------------
    const mac = await besok(basis, '/lys/last-ned/mac');
    const win = await besok(basis, '/lys/last-ned/windows?lang=nb');
    const linux = await besok(basis, '/lys/last-ned/linux', { ingen: true });
    sjekk('nedlasting av Lys: én hendelse per plattform, og ingen for en ukjent plattform', [
        mac.svar.status, mac.rad && mac.rad.hendelse, mac.rad && mac.rad.sti, win.rad && win.rad.hendelse, linux.svar.status, linux.rader.length,
        mac.svar.headers.get('location'),
    ], [302, 'lys-mac', '', 'lys-windows', 404, 0, `${falskOrigin}/Lys-0.8.0-17-arm64.zip`]);

    const skjema = { name: 'Kari Kontakt', church: 'Testkirken', email: `kari@${DOMENE}`, size: 'Under 25', message: 'Vi vil se en demo.', elapsed: '9000', token: 'abc.def123.xyz', lang: 'nb' };
    let fra = await sisteId();
    const kontakt = await fetch(`${basis}/api/contact`, {
        method: 'POST', headers: { 'User-Agent': PC, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(skjema).toString(),
    });
    const kontaktSvar = await kontakt.json().catch(() => ({}));
    let rader = await ventPaRader(fra, 1);
    sjekk('henvendelse fra skjemaet: én hendelse, uten sti og kilde', [kontaktSvar.ok, rader.length, rader[0] && rader[0].hendelse, rader[0] && rader[0].kilde],
        [true, 1, 'kontakt', null]);
    fra = await sisteId();
    await fetch(`${basis}/api/contact`, {
        method: 'POST', headers: { 'User-Agent': PC, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...skjema, email: `robot@${DOMENE}`, website: 'http://spam.example' }).toString(),
    });
    await vent(300);
    sjekk('et skjema som kastes (honningkrukka), er ingen henvendelse', (await nyeRader(fra)).length, 0);

    const demoOkt = lagOkt(basis);
    const demoSkjema = await demoOkt.hent('/demo', { headers: { 'User-Agent': PC } });
    await vent(300);
    fra = await sisteId();
    const demoSvar = await demoOkt.post('/demo', { csrf: csrfFra(demoSkjema.tekst), persona: 'frivillig', lang: 'nb' }, { headers: { 'User-Agent': PC } });
    const slug = (String(demoSvar.sted || '').match(/^\/t\/(demo-[a-f0-9]+)\//) || [])[1];
    if (slug) demoer.push(slug);
    rader = await ventPaRader(fra, 1);
    sjekk('en demo som startes: én hendelse', [demoSvar.status, !!slug, rader.map((r) => r.hendelse)], [302, true, ['demo']]);
    fra = await sisteId();
    await demoOkt.post('/demo', { persona: 'frivillig', lang: 'nb' }, { headers: { 'User-Agent': PC } });
    await vent(300);
    sjekk('en demo som ikke startes (uten CSRF), er ingen hendelse', (await nyeRader(fra)).length, 0);

    const alle = await nyeRader();
    sjekk('ingen IP-adresse eller nettleser lagres i radene', alle.filter((r) => JSON.stringify(r).includes('127.0.0.1') || JSON.stringify(r).includes('zz-bes-')
        || JSON.stringify(r).includes('hemmelig') || JSON.stringify(r).includes('Mozilla')).length, 0);
    sjekk('tabellen har bare de kjente kolonnene', Object.keys(alle[0] || {}).sort(), ['dag', 'enhet', 'hendelse', 'id', 'kilde', 'ny', 'sprak', 'sti']);

    // ---------------------------------------------------------------
    overskrift('Tallene og siden i MSP-panelet');
    // ---------------------------------------------------------------
    const etter = await repo.statistikk(iDagNa, iDagNa);
    const sum = (s, felt) => s.perDag.reduce((n, d) => n + d[felt], 0);
    const sider = alle.filter((r) => r.hendelse === 'side');
    sjekk('statistikken for i dag økte med nøyaktig testens visninger, besøkende og hendelser', [
        sum(etter, 'visninger') - sum(for_, 'visninger'), sum(etter, 'unike') - sum(for_, 'unike'),
        ...['lys-mac', 'lys-windows', 'demo', 'kontakt'].map((h) => (etter.hendelser[h] || 0) - (for_.hendelser[h] || 0)),
    ], [sider.length, sider.filter((r) => r.ny).length, 1, 1, 1, 1]);
    sjekk('hendelsene er bare hendelser, ikke sidevisningene', Object.keys(etter.hendelser).filter((h) => !['lys-mac', 'lys-windows', 'demo', 'kontakt', 'prove'].includes(h)), []);
    sjekk('...med kilden og enhetene', [
        (etter.kilder.find((k) => k.navn === 'example.org') || {}).visninger >= 1, etter.enheter.some((e) => e.navn === 'nettbrett'), typeof etter.perDag[0].visninger,
    ], [true, true, 'number']);

    const anonym = await lagOkt(basis).hent('/master/besok');
    sjekk('/master/besok uten innlogging: til innloggingen', [anonym.status, String(anonym.sted || '').startsWith('/master')], [302, true]);
    const dash = await master.hent('/master');
    sjekk('master-panelet lenker til siden', dash.tekst.includes('href="/master/besok"'), true);
    const side = await master.hent('/master/besok?dager=7');
    const tall = (n) => new Intl.NumberFormat('nb').format(n);
    const totalt7 = await repo.statistikk(new Date(Date.parse(`${iDagNa}T00:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10), iDagNa);
    sjekk('siden viser tallene fra databasen, sidene, kilden og hendelsene', [
        side.status, side.tekst.includes(nb['nettsted.tittel']),
        side.tekst.includes(`<dt>${nb['nettsted.visninger']}</dt><dd>${tall(sum(totalt7, 'visninger'))}</dd>`),
        side.tekst.includes(`<dt>${nb['nettsted.besokende']}</dt><dd>${tall(sum(totalt7, 'unike'))}</dd>`),
        side.tekst.includes(`<dt>${nb['nettsted.lysMac']}</dt><dd>${tall(totalt7.hendelser['lys-mac'] || 0)}</dd>`),
        side.tekst.includes(nb['nettsted.sideLysNo']), side.tekst.includes('example.org'), side.tekst.includes(nb['nettsted.enhetNettbrett']),
        (side.tekst.match(/class="nettsted-stolpe"/g) || []).length,
    ], [200, true, true, true, true, true, true, true, 7]);
    sjekk('...uten funn i tilgjengeligheten, og bare skript med sidens engangskode',
        [tilgjengelighetsfunn(side.tekst), skriptfunn(side.tekst, side.headers.get('content-security-policy'))], [[], []]);
    const perioder = await Promise.all(['30', '90', '365', 'abc', '-1'].map((d) => master.hent(`/master/besok?dager=${d}`)));
    sjekk('periodene: 30 dager per dag, 90 per uke, et år per måned, og noe annet blir 30 dager', perioder.map((p) => [
        p.status, (p.tekst.match(/class="nettsted-stolpe"/g) || []).length > 0, (p.tekst.match(/href="\/master\/besok\?dager=(\d+)"[^>]*aria-current="page"/) || [])[1],
    ]), [[200, true, '30'], [200, true, '90'], [200, true, '365'], [200, true, '30'], [200, true, '30']]);
    sjekk('...med riktig antall søyler (30 dager, 13–14 uker, 12–13 måneder)', [
        (perioder[0].tekst.match(/class="nettsted-stolpe"/g) || []).length,
        [13, 14].includes((perioder[1].tekst.match(/class="nettsted-stolpe"/g) || []).length),
        [12, 13].includes((perioder[2].tekst.match(/class="nettsted-stolpe"/g) || []).length),
    ], [30, true, true]);

    // ---------------------------------------------------------------
    overskrift('Ryddingen');
    // ---------------------------------------------------------------
    // Gamle rader og nøkler i år 2001: én av hver i `bare`, og en kanari av hver utenfor som må stå.
    const gammel = await repo.lagre({ dag: '2001-01-01', hendelse: 'side', sti: '/', kilde: null, enhet: 'pc', sprak: 'en', ny: true });
    const kanari = await repo.lagre({ dag: '2001-01-02', hendelse: 'side', sti: '/', kilde: null, enhet: 'pc', sprak: 'en', ny: true });
    mine.add(gammel).add(kanari);
    await repo.saltFor('2001-01-01');
    await repo.saltFor('2001-01-02');
    await repo.merkBesokende('2001-01-01', 'a'.repeat(64));
    await repo.merkBesokende('2001-01-02', 'b'.repeat(64));
    const dagens = alle[0].id;
    sjekk('rydd med en tom `bare` rører ingenting', await repo.rydd(iDagNa, { bare: { dager: [], ider: [] } }), 0);
    const ryddet = await repo.rydd(iDagNa, { bare: { dager: ['2001-01-01', iDagNa], ider: [gammel, dagens] } });
    const finnes = async (sql, verdi) => Number((await pool.query(sql, [verdi]))[0][0].n);
    sjekk('ryddingen tar den gamle raden, koden og nøkkelen, men ikke dagens eller kanarien', [
        ryddet,
        await finnes('SELECT COUNT(*) AS n FROM nettsted_besok WHERE id = ?', gammel),
        await finnes('SELECT COUNT(*) AS n FROM nettsted_besok WHERE id = ?', kanari),
        await finnes('SELECT COUNT(*) AS n FROM nettsted_besok WHERE id = ?', dagens),
        await finnes("SELECT COUNT(*) AS n FROM nettsted_besok_salt WHERE dag = ?", '2001-01-01'),
        await finnes("SELECT COUNT(*) AS n FROM nettsted_besok_salt WHERE dag = ?", '2001-01-02'),
        await finnes("SELECT COUNT(*) AS n FROM nettsted_besok_salt WHERE dag = ?", iDagNa),
        await finnes("SELECT COUNT(*) AS n FROM nettsted_besok_dag WHERE dag = ?", '2001-01-01'),
        await finnes("SELECT COUNT(*) AS n FROM nettsted_besok_dag WHERE dag = ?", '2001-01-02'),
    ], [3, 0, 1, 1, 0, 1, 1, 0, 1]);
    // Kanariene ryddes her, på dag og id: de er testens egne.
    await pool.query("DELETE FROM nettsted_besok_salt WHERE dag = '2001-01-02'");
    await pool.query("DELETE FROM nettsted_besok_dag WHERE dag = '2001-01-02' AND kode = ?", ['b'.repeat(64)]);
}

let kode = 1;
(async () => {
    let server;
    let falskSide;
    try {
        await ryddBort();
        // Lys' oppdateringsside, falsk, så nedlastingen har en fil å sende til.
        falskSide = http.createServer((req, res) => {
            const o = `http://127.0.0.1:${falskSide.address().port}`;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify([
                { version: '0.8.0', build: 17, platform: 'macos', channel: 'stable', architecture: 'arm64', minimumMacos: '14.0', url: `${o}/Lys-0.8.0-17-arm64.zip`, bytes: 7864320, sha256: 'b'.repeat(64) },
                { version: '0.8.0', build: 17, platform: 'windows', channel: 'preview', architecture: 'windows-x64', minimumWindows: '11', url: `${o}/Lys-0.8.0-17-windows-x64.exe`, bytes: 71099579, sha256: 'd'.repeat(64) },
            ]));
        });
        await new Promise((r) => falskSide.listen(0, '127.0.0.1', r));
        const falskOrigin = `http://127.0.0.1:${falskSide.address().port}`;
        server = await startServer({ SMTP2GO_API_KEY: '', LYS_UTGAVER_URL: `${falskOrigin}/api/utgaver` });
        const masterEpost = `master-${MERKE}@${DOMENE}`;
        await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)', [masterEpost, bcrypt.hashSync(PASSORD, 4), 'Besøksmaster']);
        await kjor(server.basis, falskOrigin, masterEpost);
    } catch (feil) {
        teller.feil('Uventet feil under kjøring: ' + feil.stack);
    } finally {
        if (server) await server.stopp();
        if (falskSide) falskSide.close();
        await ryddBort();
    }
    kode = teller.oppsummer();
    await pool.end();
    process.exit(kode);
})();
