/**
 * Flere prosesser (v1.95): to servere mot samme database og en egen Redis, som PM2 cluster i Nodedash.
 *
 * Sjekker det som før bare virket i én prosess: hvem som kjører tidsjobbene (og at en annen tar over), takstgrensene,
 * samtidig bruk, live-statusen, notestativets «bla for alle», chatten, og intercomen (hvem som er inne, lyd på en kanal og
 * direkte, kall, reserven uten internett, nye kanaler, grensen per person, og hva som skjer når en prosess stopper eller
 * dør). Uten `redis-server` på maskinen hoppes testen over, som test-nettleser uten Chrome.
 *
 * Kjøres med: npm run test-prosesser
 */
require('dotenv').config();
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const bcrypt = require('bcryptjs');
const WebSocket = require('ws');
const { pool } = require('../src/db');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const intercomRepo = require('../src/repos/intercom');
const meetingsRepo = require('../src/repos/meetings');
const samtalerRepo = require('../src/repos/samtaler');
const { iDag } = require('../src/helpers');
const { lagIntercomToken, lagLiveToken, lagChatToken } = require('../src/liveAuth');
const K = require('../public/intercom/kodek.js');
const { lagTeller, lagOkt, csrfFra, startServer, ledigPort } = require('./testhjelp');

const PREFIKS = 'zz-prs-';
const PASSORD = 'Testpassord123!';
const teller = lagTeller();
const sjekk = teller.sjekk.bind(teller);
const { overskrift, oppsummer } = teller;
const vent = (ms) => new Promise((r) => setTimeout(r, ms));

async function ventPaa(pred, ms = 3000) {
    const slutt = Date.now() + ms;
    while (Date.now() < slutt) {
        if (await pred()) return true;
        await vent(25);
    }
    return !!(await pred());
}

async function ryddBort() {
    const [rader] = await pool.query('SELECT id FROM tenants WHERE slug LIKE ?', [PREFIKS + '%']);
    for (const r of rader) {
        await pool.query('DELETE FROM feillogg WHERE siste_tenant_id = ?', [r.id]);
        await pool.query('DELETE FROM tenants WHERE id = ?', [r.id]);
    }
    const [kontoer] = await pool.query('SELECT id FROM kontoer WHERE epost LIKE ?', [`%@${PREFIKS}%`]);
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
    return rader.length;
}

async function lagOrganisasjon(navn, personer) {
    const slug = `${PREFIKS}${navn}-${crypto.randomBytes(3).toString('hex')}`;
    const tenantId = await tenantsRepo.opprett({ slug, navn: `Zz Prs ${navn}`, kalenderDomene: 'test.local', opprettetAv: null });
    const o = { tenantId, slug, B: `/t/${slug}` };
    const hash = bcrypt.hashSync(PASSORD, 4);
    for (const [nokkel, rolle] of personer) {
        const u = await usersRepo.opprettInvitasjon(tenantId, { navn: nokkel[0].toUpperCase() + nokkel.slice(1), epost: `${nokkel}@${slug}.local`, rolle });
        await usersRepo.settPassordOgAktiver(u.id, hash);
        o[nokkel] = u.id;
    }
    return o;
}

async function loggInn(basis, org, nokkel) {
    const okt = lagOkt(basis);
    const r = await okt.post(org.B + '/logg-inn', { epost: `${nokkel}@${org.slug}.local`, passord: PASSORD });
    if (r.status !== 302) throw new Error(`innlogging som ${nokkel} feilet (${r.status})`);
    return okt;
}

function tone(frekvens = 440) {
    const prover = new Float32Array(K.RAMME);
    for (let i = 0; i < K.RAMME; i++) prover[i] = 0.5 * Math.sin((2 * Math.PI * frekvens * i) / K.RATE);
    return K.kod(K.lagKoder(), prover);
}
function lydPakke(ramme, seq = 1) {
    const b = Buffer.alloc(4 + ramme.length);
    b[0] = 1;
    b.writeUInt16BE(seq, 2);
    Buffer.from(ramme).copy(b, 4);
    return b;
}
function lesLyd(b) {
    const antall = b[5];
    const kanaler = [];
    for (let i = 0; i < antall; i++) kanaler.push(b.readUInt32BE(6 + 4 * i));
    return { kilde: b.readUInt16BE(1), seq: b.readUInt16BE(3), kanaler, ramme: b.subarray(6 + 4 * antall) };
}

/** En WebSocket-klient med det den har mottatt. */
function lagKlient(adresse) {
    const k = { meldinger: [], lyd: [], lukket: null, ws: new WebSocket(adresse) };
    k.apen = new Promise((r) => {
        k.ws.on('open', () => r(true));
        k.ws.on('error', () => r(false));
        k.ws.on('close', (kode) => { k.lukket = kode; r(false); });
    });
    k.ws.on('message', (data, binaer) => {
        if (binaer) k.lyd.push(lesLyd(data));
        else k.meldinger.push(JSON.parse(data.toString()));
    });
    k.send = (m) => k.ws.send(JSON.stringify(m));
    k.status = () => [...k.meldinger].reverse().find((m) => m.type === 'status' || m.aktivtPunktId !== undefined);
    k.velkommen = () => k.meldinger.find((m) => m.type === 'velkommen');
    k.lukk = () => { try { k.ws.terminate(); } catch { /* lukket */ } };
    return k;
}

/**
 * En egen Redis på en ledig port (eller den oppgitte), uten lagring på disk.
 *
 * `ledigPort` slipper porten før Redis tar den, og i en full testkjøring kan en annen tilkobling få den samme porten
 * i mellomtiden (push av 1.98.0: «redis-server startet ikke» én gang, og ingen Redis-prosess igjen etterpå, altså
 * stoppet den ved oppstart). Derfor tre forsøk med en ny port, og det Redis selv skrev, står i feilen hvis alle feiler.
 */
async function startRedis(fastPort = null) {
    let grunn = '';
    for (let forsok = 1; forsok <= 3; forsok++) {
        const port = fastPort || await ledigPort();
        const mappe = fs.mkdtempSync(path.join(os.tmpdir(), 'zz-prs-redis-'));
        const prosess = spawn('redis-server', ['--port', String(port), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no', '--dir', mappe],
            { stdio: ['ignore', 'pipe', 'pipe'] });
        let utskrift = '';
        const samle = (data) => { utskrift = (utskrift + data).slice(-4000); };
        prosess.stdout.on('data', samle);
        prosess.stderr.on('data', samle);
        let avsluttet = null;
        prosess.on('exit', (kode, signal) => { avsluttet = kode === null ? signal : kode; });
        const Redis = require('ioredis');
        // Tidsfrister: lytter noe annet enn Redis på porten, svarer det aldri på PING, og uten dem ventet testen for alltid.
        const proeve = new Redis({ port, host: '127.0.0.1', protocol: 2, lazyConnect: true, retryStrategy: () => null, connectTimeout: 500, commandTimeout: 500 });
        proeve.on('error', () => { /* serveren har ikke startet ennå: prøver igjen under */ });
        let klar = false;
        for (let i = 0; i < 50 && !klar && avsluttet === null; i++) {
            try { await proeve.connect(); klar = (await proeve.ping()) === 'PONG'; } catch { await vent(100); }
        }
        try { proeve.disconnect(); } catch { /* lukket */ }
        if (klar) return redisPa(port, prosess, mappe);
        // Til grunnen under: Redis skriver feilen på oppstart rett før den avslutter.
        await vent(200);
        prosess.kill();
        fs.rmSync(mappe, { recursive: true, force: true });
        const sist = utskrift.trim().split('\n').slice(-3).map((l) => l.trim()).join(' | ');
        grunn = `port ${port}, ${avsluttet === null ? 'svarte ikke på 5 s' : `avsluttet (${avsluttet})`}: ${sist || 'ingen utskrift'}`;
        console.log(`(redis-server startet ikke, forsøk ${forsok}: ${grunn})`);
        if (fastPort) await vent(500);
    }
    throw new Error(`redis-server startet ikke (${grunn})`);
}

function redisPa(port, prosess, mappe) {
    return {
        url: `redis://127.0.0.1:${port}`,
        async stopp() {
            prosess.kill();
            await vent(200);
            fs.rmSync(mappe, { recursive: true, force: true });
        },
    };
}

async function main() {
    if (spawnSync('redis-server', ['--version']).status !== 0) {
        console.log('(redis-server finnes ikke på maskinen; test-prosesser hoppes over)');
        return;
    }
    const ryddet = await ryddBort();
    if (ryddet) console.log(`(ryddet bort ${ryddet} gammel testorganisasjon(er))`);

    const A = await lagOrganisasjon('a', [['admin', 'admin'], ['ansatt', 'ansatt'], ['medlem', 'member'], ['tredje', 'member']]);
    const idag = iDag();
    const moteId = await meetingsRepo.opprett(A.tenantId, { dato: idag, tid: '11:00', tittel: 'Felles møte', notat: '' });
    await meetingsRepo.leggTilPunkter(A.tenantId, moteId, [{ tittel: 'Velkommen', type: 'annet', varighetMin: 5 }, { tittel: 'Sang', type: 'sang', varighetMin: 5 }]);
    const punkter = (await meetingsRepo.finn(A.tenantId, moteId)).kjoreplan;
    const kanalK = await intercomRepo.opprettKanal(A.tenantId, 'Felles');

    const redis = await startRedis();
    const LAAS = `${PREFIKS}${crypto.randomBytes(4).toString('hex')}`;
    const miljo = {
        REDIS_URL: redis.url, REDIS_PREFIKS: LAAS, LEDER_LAAS: LAAS, LEDER_SJEKK_MS: '300',
        INTERCOM_SPEIL_MS: '1500', INTERCOM_DEL_MS: '300', SAMTIDIG_SKRIV_MS: '300',
        // Minuttsjekken i intercomen går som vanlig: ellers ville den tatt igjen en kanalendring som bussen ikke sendte.
    };
    const laasEier = async () => (await pool.query('SELECT IS_USED_LOCK(?) AS id', [LAAS]))[0][0].id;
    const servere = [];
    const start = async () => { const s = await startServer(miljo); servere.push(s); return s; };
    const klienter = [];
    const kobleTil = (adresse) => { const k = lagKlient(adresse); klienter.push(k); return k; };
    try {
        // ---------------------------------------------------------------
        overskrift('Tidsjobbene kjører i én prosess');
        // ---------------------------------------------------------------
        const P1 = await start();
        const fikk = await ventPaa(async () => (await laasEier()) !== null);
        const eier1 = await laasEier();
        const P2 = await start();
        await vent(1000);
        sjekk('den første prosessen tar låsen, og den andre tar den ikke fra den', [fikk, await laasEier()], [true, eier1]);

        // «Er jeg lederen?» (src/leder.js) i to små prosesser med samme lås: bare én svarer ja, og dør den, tar den andre over.
        // Redis svarer ikke for dem (en port ingen lytter på): valget skal avhenge av REDIS_URL, ikke av at Redis svarer.
        const smaaLaas = `${LAAS}-smaa`;
        const dodRedis = `redis://127.0.0.1:${await ledigPort()}`;
        const lagSmaa = (miljo = { REDIS_URL: dodRedis }) => {
            const kode = "const d=require('./src/delt'),l=require('./src/leder');(async()=>{await d.start();await l.start();" +
                "setInterval(()=>process.stdout.write(l.erLeder()?'L':'-'),100);})();";
            const { REDIS_URL: _bort, NODEDASH_INSTANCES: _bort2, ...uten } = process.env;
            const barn = spawn(process.execPath, ['-e', kode], {
                cwd: path.join(__dirname, '..'), env: { ...uten, REDIS_PREFIKS: smaaLaas, LEDER_LAAS: smaaLaas, LEDER_SJEKK_MS: '200', REDIS_NYTT_FORSOK_MS: '60000', ...miljo },
            });
            barn.ut = '';
            barn.feil = '';
            barn.stdout.on('data', (d) => { barn.ut += d.toString(); });
            barn.stderr.on('data', (d) => { barn.feil += d.toString(); });
            return barn;
        };
        const sist = (barn) => barn.ut.slice(-1);
        const smaa1 = lagSmaa();
        const smaa2 = lagSmaa();
        try {
            await ventPaa(() => sist(smaa1) && sist(smaa2) && (sist(smaa1) === 'L' || sist(smaa2) === 'L'), 5000);
            await vent(400);
            const svarene = [sist(smaa1), sist(smaa2)].sort();
            const lederen = sist(smaa1) === 'L' ? smaa1 : smaa2;
            const den_andre = lederen === smaa1 ? smaa2 : smaa1;
            lederen.kill('SIGKILL');
            const tokOver = await ventPaa(() => sist(den_andre) === 'L', 4000);
            sjekk('to prosesser med samme lås (og en Redis som ikke svarer): én er lederen, og dør den, tar den andre over', [svarene, tokOver], [['-', 'L'], true]);
        } finally {
            smaa1.kill('SIGKILL');
            smaa2.kill('SIGKILL');
        }
        // Flere prosesser i Nodedash (NODEDASH_INSTANCES) før REDIS_URL er satt: fortsatt bare én leder, og feilloggen sier fra.
        // Uten noen av dem er hver prosess sin egen leder, som før.
        const uten1 = lagSmaa({ NODEDASH_INSTANCES: '2' });
        const uten2 = lagSmaa({ NODEDASH_INSTANCES: '2' });
        const alene = lagSmaa({});
        try {
            await ventPaa(() => sist(uten1) && sist(uten2) && sist(alene), 5000);
            await vent(400);
            sjekk('to prosesser i Nodedash uten REDIS_URL: én leder, en melding i feilloggen; én prosess uten: leder som før',
                [[sist(uten1), sist(uten2)].sort(), /uten REDIS_URL/.test(uten1.feil) && /uten REDIS_URL/.test(uten2.feil), sist(alene), alene.feil],
                [['-', 'L'], true, 'L', '']);
        } finally {
            for (const b of [uten1, uten2, alene]) b.kill('SIGKILL');
        }

        // ---------------------------------------------------------------
        overskrift('Takstgrensen er felles');
        // ---------------------------------------------------------------
        const feilNokkel = async (s) => (await fetch(`${s.basis}${A.B}/api/v1/live`, { headers: { authorization: 'Bearer feil' } })).status;
        const svar = [];
        for (let i = 0; i < 30; i++) svar.push(await feilNokkel(P1), await feilNokkel(P2));
        const etter = await feilNokkel(P2);
        sjekk('60 feil nøkler fordelt på to prosesser: alle 401, og den 61. gir 429 (grensen er 60 i minuttet, felles)',
            [svar.every((s) => s === 401), etter], [true, 429]);

        // ---------------------------------------------------------------
        overskrift('Samtidig bruk telles over alle prosessene');
        // ---------------------------------------------------------------
        const liveUrl = (s, userId) => `${s.basis.replace('http', 'ws')}/ws/live?token=${encodeURIComponent(lagLiveToken(userId, moteId))}&id=${moteId}`;
        const l1 = kobleTil(liveUrl(P1, A.medlem));
        const l2 = kobleTil(liveUrl(P1, A.tredje));
        const l3 = kobleTil(liveUrl(P2, A.ansatt));
        await Promise.all([l1.apen, l2.apen, l3.apen]);
        const topp = async () => Number(((await pool.query('SELECT maks_samtidige AS n FROM ressursbruk_dag WHERE tenant_id = ? AND dato = ?', [A.tenantId, idag]))[0][0] || {}).n || 0);
        await ventPaa(async () => (await topp()) >= 3, 4000);
        sjekk('to tilkoblet i den ene prosessen og én i den andre: toppen er 3, ikke 2', await topp(), 3);

        // ---------------------------------------------------------------
        overskrift('Live: en endring i én prosess når dem som er koblet til den andre');
        // ---------------------------------------------------------------
        await ventPaa(() => l3.status());
        const admin1 = await loggInn(P1.basis, A, 'admin');
        const csrf1 = csrfFra((await admin1.hent(`${A.B}/mote/${moteId}/kjoreplan`)).tekst);
        await admin1.post(`${A.B}/mote/${moteId}/oppdater-punkt`, { csrf: csrf1, punktId: punkter[0].id, tittel: 'Velkommen alle', type: 'annet' });
        const fikkLive = await ventPaa(() => (l3.status().kjoreplan || []).some((p) => p.tittel === 'Velkommen alle'));
        sjekk('punktet endret via prosess 1: live-visningen i prosess 2 får den nye tittelen', fikkLive, true);

        // ---------------------------------------------------------------
        overskrift('Notestativet: «bla for alle» er det samme i begge prosessene');
        // ---------------------------------------------------------------
        const standUrl = `${A.B}/mote/${moteId}/punkt/${punkter[1].id}/stand-side`;
        let r = await admin1.post(standUrl, { csrf: csrf1, aksjon: 'ta-lederskap' });
        const lederIP2 = await ventPaa(() => { const s = l3.status(); return s && s.standSide && s.standSide.lederUserId === A.admin; });
        sjekk('admin tar ledelsen i prosess 1: live-visningen i prosess 2 ser det', [r.status, lederIP2], [200, true]);
        l3.meldinger.length = 0;
        await admin1.post(standUrl, { csrf: csrf1, aksjon: 'sett-rulling', rullefraksjon: '0.5' });
        const rulling = await ventPaa(() => l3.meldinger.some((m) => m.type === 'standSide' && m.standSide && m.standSide.rullefraksjon === 0.5));
        sjekk('rullingen i prosess 1 kommer fram i prosess 2', rulling, true);
        const medlem2 = await loggInn(P2.basis, A, 'medlem');
        const csrfM2 = csrfFra((await medlem2.hent(`${A.B}/mote/${moteId}`)).tekst);
        r = await medlem2.post(standUrl, { csrf: csrfM2, aksjon: 'sett-rulling', rullefraksjon: '0.9' });
        sjekk('prosess 2 vet at medlemmet ikke er lederen (409), og rullingen står', [r.status, JSON.parse(r.tekst).feil], [409, 'ikke_leder']);
        await admin1.post(standUrl, { csrf: csrf1, aksjon: 'slipp-lederskap' });
        const sluppet = await ventPaa(() => { const s = l3.status(); return s && s.standSide === null; });
        sjekk('ledelsen sluppet i prosess 1: borte også i prosess 2', sluppet, true);

        // ---------------------------------------------------------------
        overskrift('Chat: «skriver» fra én prosess når den andre');
        // ---------------------------------------------------------------
        const samtaleId = await samtalerRepo.opprettGruppe(A.tenantId, A.medlem, 'Prøve', [A.ansatt]);
        const chatUrl = (s, userId) => `${s.basis.replace('http', 'ws')}/ws/chat?token=${encodeURIComponent(lagChatToken(userId, A.tenantId))}`;
        const c1 = kobleTil(chatUrl(P1, A.medlem));
        const c2 = kobleTil(chatUrl(P2, A.ansatt));
        await Promise.all([c1.apen, c2.apen]);
        c1.send({ type: 'skriver', samtaleId, navn: 'Medlem' });
        const skriver = await ventPaa(() => c2.meldinger.some((m) => m.type === 'skriver' && m.userId === A.medlem));
        sjekk('medlemmet skriver i prosess 1: den ansatte i prosess 2 ser det', skriver, true);

        // ---------------------------------------------------------------
        overskrift('Intercom på tvers av prosessene');
        // ---------------------------------------------------------------
        const icUrl = (s, userId, base = false) => `${s.basis.replace('http', 'ws')}/ws/intercom?token=${encodeURIComponent(lagIntercomToken(userId, A.tenantId, base ? 'base' : 'bruker'))}`;
        const koble = async (s, userId) => { const k = kobleTil(icUrl(s, userId)); await k.apen; await ventPaa(() => k.velkommen()); return k; };
        const a = await koble(P1, A.medlem);
        const b = await koble(P2, A.ansatt);
        const c = await koble(P2, A.tredje);
        const personer = (k) => ((k.status() || {}).personer || []);
        const inne = (k, userId) => personer(k).some((p) => p.userId === userId);
        const alleSer = await ventPaa(() => inne(a, A.ansatt) && inne(a, A.tredje) && inne(b, A.medlem) && inne(c, A.medlem));
        const kilder = [a, b, c].map((k) => k.velkommen().kilde);
        sjekk('alle ser hverandre, og kildene er forskjellige (egen blokk per prosess)',
            [alleSer, new Set(kilder).size, Math.floor(kilder[0] / 1024) !== Math.floor(kilder[1] / 1024)], [true, 3, true]);

        a.send({ type: 'lytt', kanaler: [kanalK] });
        a.send({ type: 'snakk', kanaler: [kanalK] });
        b.send({ type: 'lytt', kanaler: [kanalK] });
        b.send({ type: 'snakk', kanaler: [kanalK] });
        await ventPaa(() => personer(a).some((p) => p.userId === A.ansatt && p.lytter.includes(kanalK)));
        const ramme = tone();
        a.send({ type: 'ptt', paa: true });
        await ventPaa(() => personer(b).some((p) => p.userId === A.medlem && p.ptt));
        a.ws.send(lydPakke(ramme, 7));
        await ventPaa(() => b.lyd.length > 0);
        await vent(150);
        const lydB = b.lyd[0];
        sjekk('lyd fra prosess 1 når den som lytter i prosess 2, med avsenderens kilde, og ikke den som ikke lytter eller avsenderen',
            [b.lyd.length, lydB && lydB.kilde, lydB && lydB.kanaler, lydB && Buffer.compare(lydB.ramme, Buffer.from(ramme)), c.lyd.length, a.lyd.length],
            [1, kilder[0], [kanalK], 0, 0, 0]);
        a.send({ type: 'ptt', paa: false });
        b.send({ type: 'ptt', paa: true });
        await ventPaa(() => personer(a).some((p) => p.userId === A.ansatt && p.ptt));
        b.ws.send(lydPakke(ramme, 8));
        sjekk('...og den andre veien', await ventPaa(() => a.lyd.some((l) => l.kilde === kilder[1] && l.seq === 8)), true);
        b.send({ type: 'ptt', paa: false });

        b.meldinger.length = 0;
        a.send({ type: 'kall', kanal: kanalK });
        sjekk('et kall på kanalen fra prosess 1 når den som lytter i prosess 2', await ventPaa(() => b.meldinger.some((m) => m.type === 'kall' && m.kanal === kanalK)), true);

        a.send({ type: 'direkte', til: A.tredje });
        await ventPaa(() => personer(a).length && a.meldinger.length && true);
        await vent(300);
        a.send({ type: 'ptt', paa: true });
        await vent(200);
        b.lyd.length = 0;
        c.lyd.length = 0;
        a.ws.send(lydPakke(ramme, 9));
        await ventPaa(() => c.lyd.length > 0);
        await vent(150);
        sjekk('direkte til en i prosess 2: bare den personen får lyden (uten kanaler i hodet)',
            [c.lyd.length, c.lyd[0] && c.lyd[0].kanaler, b.lyd.length], [1, [], 0]);
        a.send({ type: 'ptt', paa: false });
        a.send({ type: 'direkte', til: null });
        c.meldinger.length = 0;
        await vent(2100);
        a.send({ type: 'kall', til: A.tredje });
        sjekk('et direkte kall når personen i prosess 2', await ventPaa(() => c.meldinger.some((m) => m.type === 'kall' && m.direkte && m.userId === A.medlem)), true);

        // Reserven uten internett (v1.89): de to lenker seg til hverandre på tvers av prosessene.
        a.send({ type: 'lokal', nokkel: crypto.randomBytes(16).toString('hex') });
        b.send({ type: 'lokal', nokkel: crypto.randomBytes(16).toString('hex') });
        const lokaleA = () => ((a.status() || {}).lokalt || { andre: [] });
        await ventPaa(() => lokaleA().meg && lokaleA().andre.some((x) => x.userId === A.ansatt));
        const bId = (lokaleA().andre.find((x) => x.userId === A.ansatt) || {}).id;
        const sdp = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nc=IN IP4 10.0.0.5\r\na=candidate:1 1 udp 2122260223 192.168.1.20 50000 typ host\r\n';
        a.send({ type: 'rtc', til: bId, data: { sdp: { type: 'offer', sdp } } });
        const tilbud = await ventPaa(() => b.meldinger.some((m) => m.type === 'rtc' && m.fra === lokaleA().meg));
        sjekk('reserven: prosess 1 ser den i prosess 2 som en å lenke til, og tilbudet kommer fram', [!!bId, tilbud], [true, true]);

        // En ny kanal laget i prosess 1 når den i prosess 2 med en gang.
        const csrfKanal = csrfFra((await admin1.hent(`${A.B}/intercom/kanaler`)).tekst);
        await admin1.post(`${A.B}/intercom/kanaler`, { csrf: csrfKanal, navn: 'Ny i prosess 1' });
        const nyKanal = await ventPaa(() => ((b.status() || {}).kanaler || []).some((k) => k.navn === 'Ny i prosess 1'));
        sjekk('en ny kanal laget i prosess 1: med i statusen i prosess 2', nyKanal, true);

        // Grensen per person (4) gjelder alle prosessene.
        const ekstra = [await koble(P1, A.medlem), await koble(P2, A.medlem), await koble(P2, A.medlem)];
        await vent(500);
        const femte = kobleTil(icUrl(P2, A.medlem));
        await femte.apen;
        await ventPaa(() => femte.lukket !== null);
        sjekk('fire tilkoblet for samme person (to i hver prosess): den femte avvises med 4009', [ekstra.map((k) => k.lukket), femte.lukket], [[null, null, null], 4009]);
        for (const k of ekstra) k.lukk();
        await vent(500);

        // ---------------------------------------------------------------
        overskrift('En prosess som stopper eller dør');
        // ---------------------------------------------------------------
        await P2.stopp();
        const borteMedEnGang = await ventPaa(() => !inne(a, A.ansatt) && !inne(a, A.tredje), 1000);
        // Lukkingen kommer til klientene i denne prosessen etter at prosess 2 har avsluttet, og kan komme etter at prosess 1
        // har sett dem forsvinne: vent på den (1.106; før ble `lukket` lest én gang, og live-tilkoblingen var av og til null).
        await ventPaa(() => [b, c, l3].every((k) => k.lukket !== null), 2000);
        sjekk('prosess 2 stopper (ny versjon): de som var der, får 1012 og kobler til igjen, og prosess 1 ser dem forsvinne med en gang',
            [b.lukket, c.lukket, l3.lukket, borteMedEnGang], [1012, 1012, 1012, true]);
        const P3 = await start();
        const b2 = await koble(P3, A.ansatt);
        await ventPaa(() => inne(a, A.ansatt));
        P3.prosess.kill('SIGKILL');
        const borteEtterHvert = await ventPaa(() => !inne(a, A.ansatt), 5000);
        sjekk('en prosess som dør uten å si fra: borte fra statusen når speilet er for gammelt', [inne(a, A.ansatt) === false, borteEtterHvert], [true, true]);
        b2.lukk();

        // En prosess som starter mens Redis er nede, prøver igjen og blir med når Redis svarer.
        const port2 = await ledigPort();
        const miljo2 = { ...miljo, REDIS_URL: `redis://127.0.0.1:${port2}`, REDIS_PREFIKS: `${LAAS}-2`, REDIS_NYTT_FORSOK_MS: '300' };
        const P5 = await startServer(miljo2);
        servere.push(P5);
        let redis2 = await startRedis(port2);
        try {
            await vent(1500);
            const P6 = await startServer(miljo2);
            servere.push(P6);
            const e = await koble(P5, A.medlem);
            const f = await koble(P6, A.ansatt);
            const fantHverandre = await ventPaa(() => inne(e, A.ansatt) && inne(f, A.medlem), 4000);
            sjekk('en prosess som startet mens Redis var nede: blir med når Redis svarer', fantHverandre, true);
            e.lukk();
            f.lukk();

            // Redis stopper mens prosessene kjører (1.109.1): grensene faller tilbake til minnet med en gang. Før ventet hvert
            // kall på Redis i opptil 15 s, så Stream Deck, Lys, chatten og e-posten hang så lenge Redis var borte.
            await redis2.stopp();
            await vent(1000);
            const nede = [];
            for (let i = 0; i < 3; i++) {
                const t = Date.now();
                // Før rettelsen tok én forespørsel opptil 30 s (to grenser à 15 s): brytes etter 5 s, så sjekken under feiler pent.
                const status = await fetch(`${P5.basis}${A.B}/api/v1/live`, { headers: { authorization: 'Bearer feil' }, signal: AbortSignal.timeout(5000) })
                    .then((r) => r.status, () => 'brutt etter 5 s');
                nede.push({ status, ms: Date.now() - t });
                await vent(700);
            }
            sjekk('Redis stoppet: en forespørsel med takstgrense svarer som vanlig (401) uten å vente på Redis (under 1 s hver)',
                [nede.map((n) => n.status), nede.every((n) => n.ms < 1000) || nede.map((n) => `${n.ms} ms`)], [[401, 401, 401], true]);
            redis2 = await startRedis(port2);
            const g = await koble(P5, A.medlem);
            const h = await koble(P6, A.ansatt);
            sjekk('Redis tilbake: prosessene finner hverandre igjen av seg selv', await ventPaa(() => inne(g, A.ansatt) && inne(h, A.medlem), 8000), true);
            g.lukk();
            h.lukk();
            await P6.stopp();
            await P5.stopp();
        } finally {
            await redis2.stopp();
        }

        const P4 = await start();
        await P1.stopp();
        const nyEier = await ventPaa(async () => { const e = await laasEier(); return e !== null && e !== eier1; }, 4000);
        sjekk('lederen stopper: en annen prosess tar over tidsjobbene', nyEier, true);
        await P4.stopp();
    } finally {
        for (const k of klienter) k.lukk();
        for (const s of servere) await s.stopp();
        await redis.stopp();
        await ryddBort();
    }
}

main()
    .then(async () => {
        process.exitCode = oppsummer();
        await pool.end();
    })
    .catch(async (feil) => {
        console.error('Uventet feil:', feil);
        teller.feil(`Uventet feil under kjøring: ${feil.message}`);
        process.exitCode = oppsummer() || 1;
        await pool.end().catch(() => {});
    });
