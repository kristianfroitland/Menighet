/**
 * Intercomen (v1.81): lydformatet (public/intercom/kodek.js), tokenet, sidene og kanalene, og sentralbordet over
 * WebSocket (src/intercom.js) med ekte klienter.
 *
 * Egen server og egne organisasjoner (`zz-ic-`). Sjekker at lyd bare går til dem som lytter på kanalen, bare mens
 * avsenderen snakker, aldri til en annen organisasjon eller tilbake til avsenderen; at serveren setter hvem som
 * snakker; basestasjonen og portene; kall; at kanalene kan endres mens folk er koblet til; at den som mister
 * tilgangen (deaktivert, ny rolle, modulen av), kobles fra; og grensene.
 *
 *   npm run test-intercom
 */
require('dotenv').config();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const WebSocket = require('ws');
const { pool } = require('../src/db');
const { config } = require('../src/config');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const intercomRepo = require('../src/repos/intercom');
const meetingsRepo = require('../src/repos/meetings');
const { iDag } = require('../src/helpers');
const intercom = require('../src/intercom');
const { lagIntercomToken, verifiserIntercomToken, lagLiveToken } = require('../src/liveAuth');
const K = require('../public/intercom/kodek.js');
const { lagTeller, lagOkt, csrfFra, startServer } = require('./testhjelp');
const { tilgjengelighetsfunn, navigasjonsfunn, skriptfunn } = require('./test-crawl');

const PREFIKS = 'zz-ic-';
const PASSORD = 'Testpassord123!';
const teller = lagTeller();
const sjekk = teller.sjekk.bind(teller);
const { overskrift, oppsummer } = teller;
const vent = (ms) => new Promise((r) => setTimeout(r, ms));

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
    const tenantId = await tenantsRepo.opprett({ slug, navn: `Zz Ic ${navn}`, kalenderDomene: 'test.local', opprettetAv: null });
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

/** En tone på 320 prøver, kodet som én ramme. */
function tone(frekvens = 440, nivaa = 0.5) {
    const prover = new Float32Array(K.RAMME);
    for (let i = 0; i < K.RAMME; i++) prover[i] = nivaa * Math.sin((2 * Math.PI * frekvens * i) / K.RATE);
    return K.kod(K.lagKoder(), prover);
}
function lydPakke(ramme, { port = 0, seq = 1, type = 1 } = {}) {
    const b = Buffer.alloc(4 + ramme.length);
    b[0] = type;
    b[1] = port;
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

/** En klient med det den har mottatt. `apen` er et løfte som avgjøres når den er koblet til (eller ikke). */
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
    k.status = () => [...k.meldinger].reverse().find((m) => m.type === 'status');
    k.velkommen = () => k.meldinger.find((m) => m.type === 'velkommen');
    k.lukk = () => { try { k.ws.terminate(); } catch (e) { /* lukket */ } };
    return k;
}

async function ventPaa(pred, ms = 2000) {
    const slutt = Date.now() + ms;
    while (Date.now() < slutt) {
        if (await pred()) return true;
        await vent(20);
    }
    return !!(await pred());
}

async function main() {
    const ryddet = await ryddBort();
    if (ryddet) console.log(`(ryddet bort ${ryddet} gammel testorganisasjon(er))`);

    // ---------- Uten server ----------
    overskrift('Lydformatet');
    {
        const sr = 16000;
        const prover = Array.from({ length: sr }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr));
        const koder = K.lagKoder();
        let signal = 0;
        let stoy = 0;
        let alene = null;
        for (let i = 0; i + K.RAMME <= prover.length; i += K.RAMME) {
            const r = prover.slice(i, i + K.RAMME);
            const b = K.kod(koder, r);
            const d = K.dekod(b);
            if (i >= 10 * K.RAMME) for (let j = 0; j < K.RAMME; j++) { signal += r[j] ** 2; stoy += (d[j] - r[j]) ** 2; }
            if (i === 20 * K.RAMME) alene = { b, r };
        }
        const snr = 10 * Math.log10(signal / stoy);
        sjekk('en tone kommer ut nesten lik (signal/støy over 25 dB), rammen er 164 byte', [snr > 25, K.BYTES, intercom.RAMME_BYTES], [true, 164, 164]);
        // Hodet gjør rammen selvstendig: den samme rammen pakket ut alene (uten de før) gir tonen.
        const d = K.dekod(new Uint8Array(alene.b));
        let s2 = 0;
        let n2 = 0;
        for (let j = 0; j < K.RAMME; j++) { s2 += alene.r[j] ** 2; n2 += (d[j] - alene.r[j]) ** 2; }
        sjekk('én ramme kan pakkes ut alene (en kastet ramme ødelegger ikke de neste)', 10 * Math.log10(s2 / n2) > 25, true);
        const ond = new Uint8Array(K.BYTES).fill(0xff);
        const ut = K.dekod(ond);
        sjekk('et ødelagt hode kaster ikke, og verdiene holder seg mellom -1 og 1', [ut.length, ut.every((v) => v >= -1 && v <= 1 && Number.isFinite(v))], [320, true]);
        const nivaa = (fra, frekvens) => {
            const ned = K.lagNedsampler(fra);
            const inn = Float32Array.from({ length: fra }, (_, i) => 0.5 * Math.sin((2 * Math.PI * frekvens * i) / fra));
            const nye = [];
            for (let i = 0; i < inn.length; i += 128) nye.push(...ned.prosesser(inn.subarray(i, i + 128)));
            return { antall: nye.length, rms: K.rms(nye.slice(4000, 12000)) };
        };
        const a = nivaa(48000, 1000);
        const b = nivaa(44100, 1000);
        const c = nivaa(48000, 12000);
        sjekk('fra 48 og 44,1 kHz til 16 kHz: riktig antall prøver, og talen beholder styrken',
            [Math.abs(a.antall - 16000) <= 1, Math.abs(b.antall - 16000) <= 1, a.rms > 0.32 && a.rms < 0.39, b.rms > 0.32 && b.rms < 0.39], [true, true, true, true]);
        sjekk('...mens det over 8 kHz tas bort (ellers blir det forvrengt)', c.rms < 0.05, true);
    }

    // ---------- Reglene i reserven (v1.89), uten server og uten nettleser ----------
    overskrift('Uten internett (v1.89): reglene i reserven (public/intercom/lokal.js)');
    {
        // lokal.js er skrevet for nettleseren. Her lastes den med et lite liksom-vindu og en liksom-forbindelse, så reglene
        // for hvem som får hva kan prøves direkte: det er de som står i stedet for serveren når den er borte.
        const vm = require('vm');
        const lagDc = () => { const dc = { readyState: 'open', bufferedAmount: 0, sendt: [], send(d) { dc.sendt.push(d); }, close() {} }; return dc; };
        const signaler = [];
        class LiksomPc {
            constructor() { this.signalingState = 'stable'; this.iceGatheringState = 'complete'; this.connectionState = 'new'; this.localDescription = null; }
            createDataChannel() { return lagDc(); }
            async createOffer() { return { type: 'offer', sdp: 'v=0 tilbud' }; }
            async createAnswer() { return { type: 'answer', sdp: 'v=0 svar' }; }
            async setLocalDescription(d) { this.localDescription = d; this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable'; }
            async setRemoteDescription() { this.signalingState = 'stable'; }
            addEventListener() {}
            close() {}
        }
        const vindu = { RTCPeerConnection: LiksomPc };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'intercom', 'lokal.js'), 'utf8'),
            { window: vindu, RTCPeerConnection: LiksomPc, setInterval: () => 0, clearInterval() {}, setTimeout, clearTimeout, Date, JSON, Map, Set, Uint8Array, DataView, Number, String, Array, Promise });
        const Lokal = vindu.IntercomLokal;
        const mottatt = [];
        const kall = [];
        const L = new Lokal({ signal: (til, data) => signaler.push([til, data.sdp.type]), vedLyd: (l) => mottatt.push(l), vedKall: (m) => kall.push(m), vedEndring() {} });
        // Jeg er «bbb» (person 1, kilde 10) og har kanal 1, 3 og 4. Per (ccc) har 1 og 3 felles med meg, Eva (eee) bare 1.
        // Basestasjonen (ddd) har to porter: port 0 lytter og snakker på kanal 3, port 1 snakker bare, på kanal 4.
        const status = (ute = []) => ({
            lokalt: { meg: 'bbb', ute, andre: [{ id: 'ccc', userId: 2, navn: 'Per', base: false, tilgang: [1, 3] }, { id: 'ddd', userId: 3, navn: 'Anlegget', base: true, tilgang: [1, 3, 4] },
                { id: 'eee', userId: 5, navn: 'Eva', base: false, tilgang: [1] }] },
            personer: [
                { kilde: 10, lokalId: 'bbb', userId: 1, lytter: [1], snakker: [1] },
                { kilde: 20, lokalId: 'ccc', userId: 2, lytter: [1, 3], snakker: [1] },
                { kilde: 30, lokalId: 'ddd', base: true, port: 0, lytter: [3], snakker: [3] },
                { kilde: 31, lokalId: 'ddd', base: true, port: 1, lytter: [], snakker: [4] },
                { kilde: 40, lokalId: 'eee', userId: 5, lytter: [1], snakker: [1] },
            ],
        });
        // Uten serveren tar den ikke kontakt med noen selv, så lenkene under er de eneste.
        L.utenServer = true;
        L.oppdater(status());
        const lenke = (id, utenServer = false) => {
            const l = { id, apen: true, utenServer, dc: lagDc(), pc: new LiksomPc(), sistHort: Date.now(), startet: Date.now(), sistKall: 0 };
            L.lenker.set(id, l);
            return l;
        };
        const per = lenke('ccc');
        const anlegget = lenke('ddd', true);
        const eva = lenke('eee', true);
        const ramme = tone();
        const lest = (dc) => dc.sendt.map((b) => { const p = lesLyd(Buffer.from(b)); return [p.kilde, p.seq, p.kanaler]; });
        const tom = () => { per.dc.sendt.length = 0; anlegget.dc.sendt.length = 0; eva.dc.sendt.length = 0; };

        L.sett({ type: 'snakk', kanaler: [1, 4] });
        L.sett({ type: 'lytt', kanaler: [1] });
        L.sendLyd(0, 7, ramme, true);
        sjekk('jeg sender bare på kanalene mottakeren har: Per og Eva får kanal 1 (ikke 4), basestasjonen ingenting (den lytter bare på 3)',
            [lest(per.dc), lest(anlegget.dc), lest(eva.dc)], [[[10, 7, [1]]], [], [[10, 7, [1]]]]);
        tom();
        L.sett({ type: 'snakk', kanaler: [3, 4] });
        L.sendLyd(0, 8, ramme, true);
        sjekk('...på kanal 3 og 4: Per får 3, basestasjonen 3 (porten som lytter der), aldri 4, og Eva ingenting',
            [lest(per.dc), lest(anlegget.dc), lest(eva.dc)], [[[10, 8, [3]]], [[10, 8, [3]]], []]);
        tom();
        L.sendLyd(0, 9, ramme, false);
        sjekk('...mens jeg har serveren, går rammen bare direkte til den som har sagt at den ikke har den', [lest(per.dc).length, lest(anlegget.dc).length], [0, 1]);
        tom();
        L.sett({ type: 'direkte', til: 2 });
        L.sendLyd(0, 10, ramme, true);
        sjekk('...direkte til én person: bare den personen, uten kanaler i rammen, aldri en annen person eller en basestasjon',
            [lest(per.dc), lest(anlegget.dc), lest(eva.dc)], [[[10, 10, []]], [], []]);
        L.sett({ type: 'direkte', til: null });
        tom();

        // Det som kommer inn: avsender og kanaler er det serveren sa om lenken, ikke det rammen påstår.
        const pakke = (kilde, seq, kanaler) => {
            const ut = new Uint8Array(6 + 4 * kanaler.length + ramme.length);
            const v = new DataView(ut.buffer);
            ut[0] = 1; v.setUint16(1, kilde); v.setUint16(3, seq); ut[5] = kanaler.length;
            kanaler.forEach((k, i) => v.setUint32(6 + 4 * i, k));
            ut.set(ramme, 6 + 4 * kanaler.length);
            return ut.buffer;
        };
        const inn = (l, kilde, seq, kanaler) => { mottatt.length = 0; L.mottaLyd(l, pakke(kilde, seq, kanaler)); return mottatt.map((m) => [m.kilde, m.seq, m.kanaler]); };
        sjekk('en ramme fra Per som påstår å være en annen, og å snakke på en kanal han ikke har: levert som Per, bare på kanalen vi har felles',
            inn(per, 99, 1, [1, 4]), [[20, 1, [1]]]);
        sjekk('...bare kanaler han ikke har: kastet', inn(per, 20, 2, [4]), []);
        sjekk('...uten kanaler er det en direkte samtale til meg', inn(per, 20, 3, []), [[20, 3, []]]);
        sjekk('fra basestasjonen: kanalen er portens egen, uansett hva rammen sier, og en kilde som ikke er en av portene, kastes',
            [inn(anlegget, 31, 4, [1]), inn(anlegget, 30, 5, []), inn(anlegget, 99, 6, [3])], [[[31, 4, [4]]], [[30, 5, [3]]], []]);
        mottatt.length = 0;
        L.mottaLyd(per, new Uint8Array(20).buffer);
        L.mottaLyd(per, pakke(20, 7, [1]).slice(0, -1));
        sjekk('...og noe som ikke er en hel ramme, kastes', mottatt.length, 0);

        // Kall uten serveren: bare på en kanal avsenderen har og jeg lytter på, med navnet fra serverens liste.
        const styr = (l, m) => L.mottaStyring(l, JSON.stringify(m));
        // Jeg lytter på 1 og 4. Per har ikke kanal 4, og kanal 3 lytter jeg ikke på.
        L.sett({ type: 'lytt', kanaler: [1, 4] });
        styr(per, { t: 'kall', kanal: 4, navn: 'Sjefen' });
        styr(per, { t: 'kall', kanal: 3 });
        sjekk('et kall på en kanal avsenderen ikke har, eller som jeg ikke lytter på: ingenting', kall.length, 0);
        styr(per, { t: 'kall', kanal: 1, navn: 'Sjefen' });
        styr(per, { t: 'kall', kanal: 1 });
        sjekk('...på en kanal vi deler og jeg lytter på: ett kall, med navnet serveren ga (og ikke flere på rad)',
            kall.map((k) => [k.kanal, k.navn, k.kilde]), [[1, 'Per', 20]]);
        styr(per, { t: 'p', u: true });
        sjekk('lenkens hilsen sier om den andre har serveren', per.utenServer, true);

        // Oppkoblingen: bare fra en serveren har nevnt, og bare fra den med lavest id.
        const forOppkobling = L.lenker.size;
        await L.mottaSignal('000', { sdp: { type: 'offer', sdp: 'x' } });
        await L.mottaSignal('ccc', { sdp: { type: 'offer', sdp: 'x' } });
        sjekk('et tilbud fra en serveren ikke har nevnt, eller fra den som ikke skal ta kontakt: ingen ny forbindelse og intet svar',
            [L.lenker.size, signaler, L.lenker.get('ccc') === per], [forOppkobling, [], true]);
        L.oppdater({ lokalt: { meg: 'bbb', ute: [], andre: [...status().lokalt.andre, { id: 'aaa', userId: 4, navn: 'Anne', base: false, tilgang: [1] }] }, personer: status().personer });
        await L.mottaSignal('aaa', { sdp: { type: 'offer', sdp: 'x' } });
        sjekk('...fra en serveren har nevnt, med lavere id enn min: forbindelsen settes opp, og svaret går tilbake gjennom serveren', [L.lenker.has('aaa'), signaler], [true, [['aaa', 'answer']]]);

        // Den som er kastet ut, lukkes. Den som bare er borte fra serverens liste (har mistet nettet), beholdes.
        L.oppdater({ lokalt: { meg: 'bbb', ute: [], andre: [status().lokalt.andre[0]] }, personer: status().personer.slice(0, 2) });
        sjekk('en som er borte fra serverens liste uten å være kastet ut, beholdes (det er den som har mistet nettet)', [L.lenker.has('ddd'), L.kjent.has('ddd')], [true, true]);
        L.oppdater(status(['ccc']));
        sjekk('...en som er kastet ut, lukkes med én gang', [L.lenker.has('ccc'), L.lenker.has('ddd')], [false, true]);
        L.stopp();
        sjekk('stopp: alle forbindelsene legges ned', [L.lenker.size, L.kjent.size], [0, 0]);
    }

    // ---------- Tilkoblingen kommer seg av seg selv (v1.97.0) ----------
    overskrift('Tilkoblingen kommer seg av seg selv (v1.97.0, public/intercom/klient.js): ingen side som må lastes på nytt');
    {
        // Brukeren: «en må av og til refreshe siden om en skal bruke intercomen». Klienten lastes med et liksom-nett og en
        // liksom-klokke, så det som skjer etter at telefonen har sovet, kan prøves uten å vente: tidtakerne kjøres for hånd.
        const vm = require('vm');
        const tidtakere = new Map();
        let nesteId = 1;
        const settTid = (fn, ms) => { const id = nesteId++; tidtakere.set(id, { fn, ms }); return id; };
        const fjernTid = (id) => tidtakere.delete(id);
        // Kjør den (første) ventende tidtakeren med denne pausen, som om tiden hadde gått.
        const kjorTid = (ms) => {
            const funnet = [...tidtakere].find(([, t]) => t.ms === ms);
            if (!funnet) return false;
            tidtakere.delete(funnet[0]);
            funnet[1].fn();
            return true;
        };
        const venter = (ms) => [...tidtakere.values()].some((t) => t.ms === ms);
        const vent = () => new Promise((ok) => setImmediate(ok));
        const fristSignaler = [];
        const LiksomAbortSignal = {
            timeout(ms) {
                const sig = { ms, aborted: false, lyttere: [], addEventListener(type, fn) { sig.lyttere.push(fn); }, removeEventListener() {} };
                fristSignaler.push(sig);
                return sig;
            },
        };
        let hentinger = 0;
        let henting = 'ok';
        const liksomFetch = (url, init) => {
            hentinger++;
            if (henting === 'heng') {
                // Som en henting etter at telefonen har sovet: ingen svar, før fristen eventuelt slår til.
                return new Promise((ok, nei) => {
                    if (init && init.signal) init.signal.addEventListener('abort', () => nei(new Error('AbortError')));
                });
            }
            return Promise.resolve({ status: 200, redirected: false, json: async () => ({ wsUrl: '/ws/intercom?t=x' }) });
        };
        const tilkoblinger = [];
        class LiksomWs {
            constructor(url) { this.url = url; this.readyState = 0; this.lukket = null; tilkoblinger.push(this); }
            send() {}
            close(kode) { this.readyState = 3; this.lukket = kode || 1000; }
        }
        const nettLyttere = {};
        const vindu = { addEventListener(type, fn) { (nettLyttere[type] = nettLyttere[type] || []).push(fn); }, crypto: require('crypto').webcrypto };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'intercom', 'klient.js'), 'utf8'), {
            window: vindu, fetch: liksomFetch, WebSocket: LiksomWs, AbortSignal: LiksomAbortSignal, location: { protocol: 'https:', host: 'x.test' },
            document: { currentScript: { src: 'https://x.test/intercom/klient.js', dataset: {} } }, URL,
            setTimeout: settTid, clearTimeout: fjernTid, setInterval: settTid, clearInterval: fjernTid,
            Date, JSON, Map, Set, Uint8Array, DataView, Number, String, Array, Math, Promise, Error, console,
        });
        const tilstander = [];
        const ny = () => new vindu.IntercomForbindelse({
            tokenUrl: '/intercom/token', vedApen() {}, vedMelding() {}, vedLyd() {}, vedTilstand: (t) => tilstander.push(t), vedLokal() {},
        });
        const apne = (ws) => { ws.readyState = 1; ws.onopen(); ws.onmessage({ data: '{"type":"status","personer":[]}' }); };
        const siste = () => tilkoblinger[tilkoblinger.length - 1];

        // 1. Tokenet: hentingen har en frist, og etter den prøves det igjen (før hang den for alltid).
        henting = 'heng';
        let f = ny();
        f.start();
        await vent();
        const frist = fristSignaler[fristSignaler.length - 1];
        sjekk('tokenet hentes med en frist på 8 sekunder', [hentinger, frist ? frist.ms : null], [1, 8000]);
        // Fristen slår til (uten frist skjer ingenting, og sjekken under feiler i stedet for å krasje).
        if (frist) {
            frist.aborted = true;
            frist.lyttere.forEach((fn) => fn());
        }
        await vent();
        henting = 'ok';
        const prover = kjorTid(1000);
        await vent();
        sjekk('...en henting som henger, gir opp ved fristen og prøves igjen etter et sekund, og da kobles det til',
            [prover, hentinger, tilkoblinger.length, f.henter], [true, 2, 1, false]);
        f.stopp();

        // 2. En tilkobling som aldri blir åpen, lukkes etter ti sekunder, og det prøves igjen.
        tilkoblinger.length = 0;
        tidtakere.clear();
        f = ny();
        f.start();
        await vent();
        const forste = siste();
        sjekk('en tilkobling som står og «kobler», har en frist på 10 sekunder', [forste.readyState, venter(10000)], [0, true]);
        kjorTid(10000);
        kjorTid(1000);
        await vent();
        sjekk('...etter fristen lukkes den, og en ny prøves', [forste.lukket !== null, tilkoblinger.length, siste() !== forste], [true, 2, true]);
        apne(siste());
        sjekk('...en tilkobling som ble åpen i tide, har ingen frist igjen', venter(10000), false);

        // 3. «For mange tilkoblinger» (4009): prøves igjen etter 15 sekunder i stedet for å gi opp.
        const a = siste();
        tilstander.length = 0;
        a.onclose({ code: 4009 });
        sjekk('4009: «fullt» vises, men intercomen stopper ikke, og prøver igjen om 15 sekunder', [tilstander.includes('fullt'), f.stoppet, venter(15000)], [true, false, true]);
        const for4009 = hentinger;
        kjorTid(15000);
        await vent();
        sjekk('...og etter pausen kobles det til igjen', hentinger, for4009 + 1);

        // 4. Et nei fra serveren (4001: ikke tilgang lenger) stopper fortsatt for godt.
        apne(siste());
        siste().onclose({ code: 4001 });
        sjekk('4001: stopper, og prøver ikke igjen', [f.stoppet, venter(1000) || venter(15000)], [true, false]);

        // 5. Siden blir synlig igjen etter at telefonen har sovet: en tilkobling serveren har vært stille på, er død.
        tilkoblinger.length = 0;
        tidtakere.clear();
        f = ny();
        f.start();
        await vent();
        const d = siste();
        apne(d);
        f.sistMottatt = Date.now() - 20000;
        f.kobleNa();
        sjekk('synlig igjen, men serveren har vært stille i 20 s: den gamle lukkes, og det kobles opp på nytt om et sekund',
            [d.lukket !== null, venter(1000)], [true, true]);
        kjorTid(1000);
        await vent();
        apne(siste());
        const levende = siste();
        f.sistMottatt = Date.now();
        f.kobleNa();
        sjekk('...en tilkobling som lever, røres ikke', [levende.lukket, tilkoblinger.length], [null, 2]);

        // 6. Nettet er tilbake: koble opp med én gang, ikke når pausen er over.
        levende.readyState = 3;
        levende.onclose({ code: 1006 });
        for (let i = 0; i < 4; i++) f.forsok++;
        const forNett = hentinger;
        (nettLyttere.online || []).forEach((fn) => fn());
        await vent();
        sjekk('«online» fra nettleseren: kobler opp med én gang', [(nettLyttere.online || []).length > 0, hentinger], [true, forNett + 1]);
        f.stopp();
    }

    overskrift('Tokenet');
    {
        const tok = lagIntercomToken(7, 3, 'base');
        sjekk('et gyldig token gir person, organisasjon og modus', verifiserIntercomToken(tok), { userId: 7, tenantId: 3, base: true });
        sjekk('alt annet enn «base» blir en vanlig bruker', verifiserIntercomToken(lagIntercomToken(7, 3, 'admin')).base, false);
        const deler = Buffer.from(tok, 'base64url').toString().split('.');
        const endret = Buffer.from([deler[0], '4', ...deler.slice(2)].join('.')).toString('base64url');
        sjekk('et token med en annen organisasjon (samme signatur) avvises', verifiserIntercomToken(endret), null);
        const gammel = `7.3.bruker.${Date.now() - 1000}`;
        const sig = crypto.createHmac('sha256', config.sessionSecret).update('intercom:' + gammel).digest('hex');
        sjekk('et utløpt token avvises', verifiserIntercomToken(Buffer.from(`${gammel}.${sig}`).toString('base64url')), null);
        sjekk('et token til live-visningen gjelder ikke her', verifiserIntercomToken(lagLiveToken(7, 3)), null);
    }

    const A = await lagOrganisasjon('a', [['admin', 'admin'], ['ansatt', 'ansatt'], ['moteleder', 'moteleder'], ['medlem', 'member'], ['annen', 'member'], ['tredje', 'member']]);
    const Bo = await lagOrganisasjon('b', [['admin', 'admin']]);
    const C = await lagOrganisasjon('c', [['admin', 'admin'], ['medlem', 'member']]);
    const kB = await intercomRepo.opprettKanal(Bo.tenantId, 'Annen menighet');

    // ---------- Minuttsjekken (v1.89), i denne prosessen med liksom-tilkoblinger ----------
    overskrift('Minuttsjekken: den som kobler til mens databasen spørres');
    {
        // Sjekken spør databasen og går så gjennom dem som er koblet til. Den som kom til mens den ventet på svaret, fantes
        // ikke i svaret, og ble kastet ut som «stengt» eller «ingen tilgang» (koder klienten ikke prøver igjen etter).
        // Testene traff det av og til, fordi serveren deres sjekker tre ganger i sekundet. Her styres rekkefølgen.
        const intercom = require('../src/intercom');
        const liksom = (tenantId, userId, admin = false) => ({
            tenantId, userId, admin, base: false, navn: 'x', readyState: 1, lokalId: null, kode: null, porter: [], ptt: false, direkteTil: null,
            tilgang: new Set(), lytter: new Set(), snakker: new Set(),
            send() {}, terminate() {}, close(kode) { this.kode = kode; this.readyState = 3; },
        });
        const nyttRom = () => ({ klienter: new Set(), kanaler: new Map(), medlemmer: new Map(), nesteKilde: 0, statusTimer: null, ute: new Map() });
        const ekte = { org: intercomRepo.hentOrganisasjoner, personer: intercomRepo.hentPersoner };
        const romA = nyttRom();
        const gammel = liksom(A.tenantId, A.medlem);
        romA.klienter.add(gammel);
        intercom.rom.set(A.tenantId, romA);
        const forstIRommet = liksom(Bo.tenantId, Bo.admin, true);
        const nyIRommet = liksom(A.tenantId, A.ansatt);
        try {
            // Mens sjekken venter på organisasjonene, åpner en annen menighet intercomen (et nytt rom). Mens den venter på
            // personene i rom A, kobler en til der.
            intercomRepo.hentOrganisasjoner = async (ider) => {
                const svar = await ekte.org(ider);
                const romB = nyttRom();
                romB.klienter.add(forstIRommet);
                intercom.rom.set(Bo.tenantId, romB);
                return svar;
            };
            intercomRepo.hentPersoner = async (tenantId, ider) => {
                const svar = await ekte.personer(tenantId, ider);
                if (tenantId === A.tenantId) romA.klienter.add(nyIRommet);
                return svar;
            };
            await intercom.sjekkAlle();
            sjekk('den som kobler til mens sjekken spør databasen, kastes ikke ut: verken den første i en annen menighet (før: «stengt») eller en ny i et rom (før: «ingen tilgang»)',
                [gammel.kode, forstIRommet.kode, nyIRommet.kode], [null, null, null]);
            intercomRepo.hentOrganisasjoner = ekte.org;
            intercomRepo.hentPersoner = ekte.personer;
            // I neste runde står de i bildet og sjekkes som alle andre.
            const fremmed = liksom(A.tenantId, Bo.admin);
            romA.klienter.add(fremmed);
            const romX = nyttRom();
            const iUkjentRom = liksom(2147483000, A.medlem);
            romX.klienter.add(iUkjentRom);
            intercom.rom.set(2147483000, romX);
            await intercom.sjekkAlle();
            sjekk('...og i neste runde sjekkes alle: en som ikke hører til organisasjonen, kastes (4001), og en organisasjon som ikke finnes, stenges (4003)',
                [gammel.kode, nyIRommet.kode, forstIRommet.kode, fremmed.kode, iUkjentRom.kode], [null, null, null, 4001, 4003]);
        } finally {
            intercomRepo.hentOrganisasjoner = ekte.org;
            intercomRepo.hentPersoner = ekte.personer;
            for (const r of intercom.rom.values()) if (r.statusTimer) clearTimeout(r.statusTimer);
            intercom.rom.clear();
        }
    }

    const server = await startServer({ INTERCOM_SJEKK_MS: '300', INTERCOM_MAKS_PER_ORG: '8', INTERCOM_LOKAL_MAKS: '4' });
    const { basis } = server;
    const wsBasis = basis.replace('http', 'ws');
    console.log(`(starter egen server på ${basis})`);
    const klienter = [];
    const koble = async (okt, org, base = false) => {
        const r = await okt.hent(`${org.B}/intercom/${base ? 'base/' : ''}token`);
        const k = lagKlient(wsBasis + JSON.parse(r.tekst).wsUrl);
        klienter.push(k);
        await k.apen;
        await ventPaa(() => k.status());
        // Kastet ut som «ingen tilgang» eller «stengt» før den første statusen: aldri ventet her. En død klient lar
        // sjekkene om hvem som IKKE får noe, gå gjennom uten å prøve noe (de som skal avvises, bruker lagKlient).
        if (k.lukket === 4001 || k.lukket === 4003) sjekk('en ny tilkobling kastes ikke ut med en gang', k.lukket, null);
        return k;
    };
    try {
        const admin = await loggInn(basis, A, 'admin');
        const ansatt = await loggInn(basis, A, 'ansatt');
        const moteleder = await loggInn(basis, A, 'moteleder');
        const medlem = await loggInn(basis, A, 'medlem');
        const annen = await loggInn(basis, A, 'annen');
        const tredje = await loggInn(basis, A, 'tredje');
        const adminB = await loggInn(basis, Bo, 'admin');

        overskrift('Sidene');
        let r = await lagOkt(basis).hent(A.B + '/intercom');
        sjekk('uten innlogging: til innloggingen', [r.status, (r.sted || '').endsWith('/logg-inn')], [302, true]);
        r = await medlem.hent(A.B + '/intercom');
        sjekk('et medlem får siden, og mikrofonen er åpnet bare her', [r.status, r.headers.get('permissions-policy').includes('microphone=(self)'), r.tekst.includes(`${A.B}/intercom/base"`)], [200, true, false]);
        sjekk('...resten av appen har fortsatt mikrofonen stengt', (await medlem.hent(A.B + '/')).headers.get('permissions-policy').includes('microphone=()'), true);
        sjekk('uten kanaler: siden sier fra (og lenker til oppsettet for admin)', [r.tekst.includes('id="ic-koble"'), (await admin.hent(A.B + '/intercom')).tekst.includes(`${A.B}/intercom/kanaler"`)], [false, true]);
        r = await medlem.hent(A.B + '/intercom/token');
        sjekk('tokenet for en person', [r.status, /^\/ws\/intercom\?token=/.test(JSON.parse(r.tekst).wsUrl), verifiserIntercomToken(decodeURIComponent(JSON.parse(r.tekst).wsUrl.split('token=')[1])).base], [200, true, false]);
        sjekk('et medlem får ikke basestasjonen eller tokenet til den', [(await medlem.hent(A.B + '/intercom/base')).status, (await medlem.hent(A.B + '/intercom/base/token')).status], [403, 403]);
        // Basestasjonen (v1.81): admin, og gruppen «Basestasjoner» (avkrysning på personen). Ikke ansatt eller møteleder av seg selv.
        sjekk('basestasjonen: ikke for møteleder eller ansatt som ikke er med i gruppen', [(await moteleder.hent(A.B + '/intercom/base')).status, (await moteleder.hent(A.B + '/intercom/base/token')).status,
            (await ansatt.hent(A.B + '/intercom/base')).status, (await moteleder.hent(A.B + '/innstillinger')).tekst.includes(`${A.B}/intercom/base"`)], [403, 403, 403, false]);
        sjekk('...admin får den alltid, og har den under Innstillinger', [(await admin.hent(A.B + '/intercom/base')).status, (await admin.hent(A.B + '/innstillinger')).tekst.includes(`${A.B}/intercom/base"`)], [200, true]);
        const basePerson = async () => (await pool.query('SELECT intercom_base AS b FROM users WHERE id = ?', [A.moteleder]))[0][0].b;
        const personSkjema = (csrf, ekstra) => Object.assign({ csrf, id: String(A.moteleder), navn: 'Moteleder', epost: `moteleder@${A.slug}.local`, rolle: 'moteleder', intercomSkjema: '1' }, ekstra);
        const ansattCsrf = csrfFra((await ansatt.hent(`${A.B}/admin-personer?rediger=${A.moteleder}`)).tekst);
        let personSide = await ansatt.hent(`${A.B}/admin-personer?rediger=${A.moteleder}`);
        await ansatt.post(A.B + '/admin-personer/lagre', personSkjema(ansattCsrf, { intercomBase: '1' }));
        sjekk('en ansatt ser ikke avkrysningen og kan ikke sette den', [personSide.tekst.includes('name="intercomBase"'), await basePerson()], [false, 0]);
        personSide = await admin.hent(`${A.B}/admin-personer?rediger=${A.moteleder}`);
        const adminPersonCsrf = csrfFra(personSide.tekst);
        await admin.post(A.B + '/admin-personer/lagre', personSkjema('feil', { intercomBase: '1' }));
        const utenCsrf = await basePerson();
        await admin.post(A.B + '/admin-personer/lagre', personSkjema(adminPersonCsrf, { intercomBase: '1' }));
        sjekk('admin krysser av «Basestasjoner» på personen (ikke uten CSRF)', [personSide.tekst.includes('name="intercomBase"'), utenCsrf, await basePerson()], [true, 0, 1]);
        const { intercomSkjema: _utelatt, ...gammelSide } = personSkjema(adminPersonCsrf);
        await admin.post(A.B + '/admin-personer/lagre', gammelSide);
        sjekk('...et skjema uten avkrysningen (en gammel side) fjerner den ikke', await basePerson(), 1);
        r = await moteleder.hent(A.B + '/intercom/base/token');
        const iMenyen = (await moteleder.hent(A.B + '/innstillinger')).tekst;
        sjekk('med i gruppen: basestasjonen åpner (med et basetoken), og står under Innstillinger', [(await moteleder.hent(A.B + '/intercom/base')).status,
            verifiserIntercomToken(decodeURIComponent(JSON.parse(r.tekst).wsUrl.split('token=')[1])).base, iMenyen.includes(`${A.B}/intercom/base"`)], [200, true, true]);
        await usersRepo.settIntercomBase(A.tenantId, A.medlem, true);
        const medlemInnst = await medlem.hent(A.B + '/innstillinger');
        const medlemForside = (await medlem.hent(A.B + '/')).tekst;
        sjekk('...også et vanlig medlem, som da har Innstillinger (i menyen og på siden) med bare den',
            [medlemInnst.status, medlemInnst.tekst.includes(`${A.B}/intercom/base"`), medlemInnst.tekst.includes('/admin-oppsett"'), (await medlem.hent(A.B + '/intercom/base')).status,
                medlemForside.includes('class="nav-nedtrekk"'), medlemForside.includes(`${A.B}/intercom/base"`)],
            [200, true, false, 200, true, true]);
        await usersRepo.settIntercomBase(A.tenantId, A.medlem, false);
        sjekk('...og uten gruppen igjen: stengt med én gang', [(await medlem.hent(A.B + '/intercom/base')).status, (await medlem.hent(A.B + '/innstillinger')).status], [403, 403]);
        sjekk('kanalene: bare admin og ansatt', [(await medlem.hent(A.B + '/intercom/kanaler')).status, (await moteleder.hent(A.B + '/intercom/kanaler')).status, (await ansatt.hent(A.B + '/intercom/kanaler')).status], [403, 403, 200]);
        sjekk('manifestet virker uten innlogging', JSON.parse((await lagOkt(basis).hent(A.B + '/intercom/manifest.webmanifest')).tekst).start_url, A.B + '/intercom');

        overskrift('Kanalene');
        let side = await admin.hent(A.B + '/intercom/kanaler');
        const csrf = csrfFra(side.tekst);
        const kanaler = async () => (await intercomRepo.hentKanaler(A.tenantId)).map((k) => k.navn);
        await admin.post(A.B + '/intercom/kanaler', { csrf: 'feil', navn: 'Uten CSRF' });
        await medlem.post(A.B + '/intercom/kanaler', { csrf: csrfFra((await medlem.hent(A.B + '/min-konto')).tekst), navn: 'Medlem' });
        sjekk('uten CSRF, og som medlem: ingen kanal', await kanaler(), []);
        for (const navn of ['Produksjon', '  Lyd   og  lys ', 'Kamera', '<script>alert(1)</script>']) await admin.post(A.B + '/intercom/kanaler', { csrf, navn });
        r = await admin.post(A.B + '/intercom/kanaler', { csrf, navn: '   ' });
        sjekk('fire kanaler i rekkefølge, mellomrom ryddet, og et tomt navn avvist', [await kanaler(), (r.sted || '').endsWith('?feil=tomt')],
            [['Produksjon', 'Lyd og lys', 'Kamera', '<script>alert(1)</script>'], true]);
        await admin.post(A.B + '/intercom/kanaler', { csrf, navn: 'x'.repeat(60) });
        sjekk('et langt navn kortes til 40 tegn', (await kanaler())[4], 'x'.repeat(40));
        side = await admin.hent(A.B + '/intercom/kanaler');
        const iMal = (await admin.hent(A.B + '/intercom')).tekst;
        sjekk('et navn med HTML vises som tekst på begge sidene', [side.tekst.includes('<script>alert(1)</script>'), iMal.includes('<script>alert(1)</script>'), side.tekst.includes('&lt;script&gt;')], [false, false, true]);
        const ider = (await intercomRepo.hentKanaler(A.tenantId)).map((k) => k.id);
        await admin.post(`${A.B}/intercom/kanaler/${ider[3]}/slett`, { csrf });
        await admin.post(`${A.B}/intercom/kanaler/${ider[4]}/endre`, { csrf, navn: 'Scene' });
        await admin.post(`${A.B}/intercom/kanaler/${ider[2]}/flytt`, { csrf, retning: 'opp' });
        sjekk('slette, gi nytt navn og flytte', await kanaler(), ['Produksjon', 'Kamera', 'Lyd og lys', 'Scene']);
        await admin.post(`${A.B}/intercom/kanaler/${kB}/endre`, { csrf, navn: 'Kapret' });
        await admin.post(`${A.B}/intercom/kanaler/${kB}/slett`, { csrf });
        sjekk('en annen organisasjons kanal kan verken endres eller slettes', (await intercomRepo.hentKanaler(Bo.tenantId)).map((k) => k.navn), ['Annen menighet']);
        for (let i = 0; i < 14; i++) await intercomRepo.opprettKanal(C.tenantId, `C${i}`);
        const cAdmin = await loggInn(basis, C, 'admin');
        const cCsrf = csrfFra((await cAdmin.hent(C.B + '/intercom/kanaler')).tekst);
        await cAdmin.post(C.B + '/intercom/kanaler', { csrf: cCsrf, navn: 'Nr 15' });
        await cAdmin.post(C.B + '/intercom/kanaler', { csrf: cCsrf, navn: 'Nr 16' });
        r = await cAdmin.post(C.B + '/intercom/kanaler', { csrf: cCsrf, navn: 'Nr 17' });
        sjekk('høyst 16 kanaler', [(await intercomRepo.hentKanaler(C.tenantId)).length, (r.sted || '').endsWith('?feil=fullt')], [16, true]);
        const [k1, k2, k3, k4] = (await intercomRepo.hentKanaler(A.tenantId)).map((k) => k.id);
        // Live-visningen (v1.81): intercomen nederst, så den som følger møtet, kan snakke uten å gå fra siden.
        const mote = await meetingsRepo.opprett(A.tenantId, { dato: iDag(), tid: '11:00', tittel: 'Julecountry', notat: '' });
        r = await medlem.hent(`${A.B}/live/${mote}`);
        sjekk('live-visningen har intercomen (panel, snakkeknapp, skriptet) og åpner mikrofonen',
            [r.status, r.tekst.includes('id="live-intercom"'), r.tekst.includes('id="ic-ptt"'), r.tekst.includes('/intercom/side.js'),
                r.headers.get('permissions-policy').includes('microphone=(self)'), r.tekst.includes(`"${A.B}/intercom/token"`)], [200, true, true, true, true, true]);
        const D = await lagOrganisasjon('d', [['admin', 'admin']]);
        const adminD = await loggInn(basis, D, 'admin');
        const moteD = await meetingsRepo.opprett(D.tenantId, { dato: iDag(), tid: '11:00', tittel: 'Uten kanaler', notat: '' });
        r = await adminD.hent(`${D.B}/live/${moteD}`);
        sjekk('...uten kanaler: ingen intercom i live, og mikrofonen er stengt', [r.status, r.tekst.includes('id="live-intercom"'), r.headers.get('permissions-policy').includes('microphone=()')], [200, false, true]);
        const moteB = await meetingsRepo.opprett(Bo.tenantId, { dato: iDag(), tid: '11:00', tittel: 'Annen', notat: '' });
        r = await adminB.hent(`${Bo.B}/live/${moteB}`);
        sjekk('...i en annen organisasjon står bare dens egne kanaler', [r.tekst.includes('id="live-intercom"'), r.tekst.includes('Annen menighet'), r.tekst.includes('Produksjon')], [true, true, false]);
        // test-crawl når sidene, men organisasjonen der har ingen kanaler (skjemaene for hver kanal tegnes ikke).
        const sider = [];
        r = await admin.hent(`${A.B}/kontrollrom/${mote}`);
        sjekk('kontrollrommet har intercomen nederst, uten mellomrom som snakkeknapp (det er «Neste» der)',
            [r.status, r.tekst.includes('id="live-intercom"'), r.tekst.includes('mellomrom: false'), r.headers.get('permissions-policy').includes('microphone=(self)')], [200, true, true, true]);
        for (const [okt, sti] of [[admin, '/intercom'], [admin, '/intercom/kanaler'], [moteleder, '/intercom/base'], [medlem, `/live/${mote}`], [admin, `/kontrollrom/${mote}`]]) {
            const res = await okt.hent(A.B + sti);
            sider.push([sti, [...tilgjengelighetsfunn(res.tekst), ...navigasjonsfunn(res.tekst, basis, A.B + sti), ...skriptfunn(res.tekst, res.headers.get('content-security-policy'))]]);
        }
        sjekk('sidene med kanaler: tilgjengelighet, vei tilbake og skriptene (som i test-crawl)', sider.filter(([, funn]) => funn.length), []);

        // ---------------------------------------------------------------
        overskrift('Basestasjonens oppsett lagret på organisasjonen (v1.86)');
        // ---------------------------------------------------------------
        {
            const R = intercomRepo.rensPorter;
            const egne = new Set([k1, k3]);
            sjekk('rensPorter: ingen liste eller ingen porter gir null', [R(null, egne), R('x', egne), R([], egne), R({ 0: {} }, egne)], [null, null, null, null]);
            const stygg = R([{ kanal: String(k1), inn: 'a\u0000b\n' + 'x'.repeat(300), innNavn: 7, innKanal: 99, ut: { a: 1 }, utNavn: '  Kort <b>  ', utKanal: 2.6,
                send: 'nei', motta: false, demp: 0, terskel: 5, forsterkning: 9999, volum: -5, ond: '<script>', __proto__: { x: 1 } },
            { kanal: kB, terskel: 'abc', innKanal: 0 }, null, 'tekst', 5], egne);
            sjekk('...tall holdes innenfor grensene, tekst ryddes og kortes, brytere må være sann/usann, og bare kjente felt blir med',
                [stygg[0].kanal, stygg[0].inn.length, stygg[0].inn.startsWith('abx'), stygg[0].innNavn, stygg[0].innKanal, stygg[0].ut, stygg[0].utNavn, stygg[0].utKanal,
                    stygg[0].send, stygg[0].motta, stygg[0].demp, stygg[0].terskel, stygg[0].forsterkning, stygg[0].volum, Object.keys(stygg[0]).sort().join(',')],
                [k1, 128, true, '', 8, '', 'Kort <b>', 3, true, false, true, -10, 400, 0, 'demp,forsterkning,inn,innKanal,innNavn,kanal,motta,send,terskel,ut,utKanal,utNavn,volum']);
            sjekk('...en kanal som ikke er organisasjonens, blir «ikke i bruk», og det som ikke er en port, får standardverdiene',
                [stygg[1].kanal, stygg[1].terskel, stygg[1].innKanal, stygg.length, stygg[2], stygg[4].kanal],
                [0, -45, 1, 5, { kanal: 0, inn: '', innNavn: '', innKanal: 1, ut: '', utNavn: '', utKanal: 1, send: true, motta: true, demp: true, terskel: -45, forsterkning: 100, volum: 100 }, 0]);
            sjekk('...og høyst åtte porter', R(Array.from({ length: 20 }, () => ({ kanal: k1 })), egne).length, 8);

            const json = (okt, sti, data) => okt.hent(sti, { method: 'POST', body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } });
            const csrfISiden = (tekst) => (tekst.match(/csrf: "([a-f0-9]+)"/) || [])[1];
            const OPP = A.B + '/intercom/base/oppsett';
            const rader = async (org = A) => (await pool.query('SELECT id, navn, oppsett FROM intercom_basestasjoner WHERE tenant_id = ? ORDER BY id', [org.tenantId]))[0];
            const port = (ekstra) => Object.assign({ kanal: k1, inn: 'id-1', innNavn: 'Scarlett 18i20', innKanal: 3, ut: 'id-2', utNavn: 'Scarlett 18i20', utKanal: 4, send: true, motta: false, demp: true, terskel: -50, forsterkning: 120, volum: 90 }, ekstra);
            const mlSide = await moteleder.hent(A.B + '/intercom/base');
            const mlCsrf = csrfISiden(mlSide.tekst);
            const medlemCsrf = csrfFra((await medlem.hent(A.B + '/min-konto')).tekst);
            const ansattCsrf2 = csrfFra((await ansatt.hent(A.B + '/min-konto')).tekst);
            sjekk('siden har det som trengs for å lagre (adresse og CSRF), og ingen oppsett ennå', [!!mlCsrf, mlSide.tekst.includes(`oppsettUrl: "${OPP}"`), mlSide.tekst.includes('baser: []')], [true, true, true]);

            const svar = [
                (await json(lagOkt(basis), OPP, { csrf: mlCsrf, navn: 'Ikke innlogget', porter: [port()] })).status,
                (await json(medlem, OPP, { csrf: medlemCsrf, navn: 'Medlem', porter: [port()] })).status,
                (await json(ansatt, OPP, { csrf: ansattCsrf2, navn: 'Ansatt', porter: [port()] })).status,
                (await json(moteleder, OPP, { navn: 'Uten CSRF', porter: [port()] })).status,
                (await json(moteleder, OPP, { csrf: 'feil', navn: 'Feil CSRF', porter: [port()] })).status,
                (await moteleder.post(OPP, { navn: 'Skjema uten CSRF' })).status,
            ];
            sjekk('lagre: ikke uten innlogging, ikke uten basetilgang (medlem, ansatt), og ikke uten CSRF', [svar, (await rader()).length], [[302, 403, 403, 403, 403, 403], 0]);

            r = await json(moteleder, OPP, { csrf: mlCsrf, navn: '  Hovedsal   scene ', porter: [port(), port({ kanal: kB, innKanal: 99, ond: 'x' })] });
            let lagret = JSON.parse(r.tekst);
            let rad = (await rader())[0];
            sjekk('den som får kjøre en basestasjon, lagrer: navnet ryddes, og svaret har lista',
                [r.status, lagret.ok, lagret.id, lagret.baser.map((b) => b.navn), rad.navn], [200, true, rad.id, ['Hovedsal scene'], 'Hovedsal scene']);
            sjekk('...portene lagres renset: en annen organisasjons kanal blir 0, og tallene holdes innenfor grensene',
                [JSON.parse(rad.oppsett).map((p) => [p.kanal, p.innKanal, p.innNavn, p.terskel, p.motta, 'ond' in p]), lagret.baser[0].porter.length],
                [[[k1, 3, 'Scarlett 18i20', -50, false, false], [0, 8, 'Scarlett 18i20', -50, false, false]], 2]);
            const adminSide = await admin.hent(A.B + '/intercom/base');
            sjekk('...og de andre med basetilgang ser det på sin side', adminSide.tekst.includes('"navn":"Hovedsal scene"'), true);

            r = await json(admin, OPP, { csrf: csrfISiden(adminSide.tekst), navn: 'Hovedsal scene', porter: [port({ terskel: -30 })] });
            sjekk('samme navn en gang til erstatter oppsettet (én rad, ny verdi)', [r.status, (await rader()).length, JSON.parse((await rader())[0].oppsett).map((p) => p.terskel), (await rader())[0].id], [200, 1, [-30], rad.id]);

            const feil = [];
            for (const data of [{ navn: '   ', porter: [port()] }, { porter: [port()] }, { navn: 'Tomt', porter: [] }, { navn: 'Tekst', porter: 'x' }, { navn: 'Mangler' }]) {
                r = await json(moteleder, OPP, Object.assign({ csrf: mlCsrf }, data));
                feil.push([r.status, JSON.parse(r.tekst).feil]);
            }
            sjekk('uten navn eller uten porter: avvist med en kode, ingenting lagret', [feil, (await rader()).length], [[[400, 'navn'], [400, 'navn'], [400, 'porter'], [400, 'porter'], [400, 'porter']], 1]);

            const ondt = '</script><script>alert(1)</script>';
            await json(moteleder, OPP, { csrf: mlCsrf, navn: ondt, porter: [port({ innNavn: ondt })] });
            r = await moteleder.hent(A.B + '/intercom/base');
            sjekk('et navn (og et lydkortnavn) med HTML kan ikke bryte ut av skriptet på siden',
                [(await rader()).length, r.tekst.includes('<script>alert(1)'), r.tekst.includes('\\u003c/script\\u003e\\u003cscript\\u003ealert(1)'), skriptfunn(r.tekst, r.headers.get('content-security-policy'))], [2, false, true, []]);

            // En annen organisasjon: egne oppsett, og kan ikke slette våre.
            const bCsrf = csrfISiden((await adminB.hent(Bo.B + '/intercom/base')).tekst);
            await json(adminB, Bo.B + '/intercom/base/oppsett', { csrf: bCsrf, navn: 'Hovedsal scene', porter: [port({ kanal: kB })] });
            const radB = (await rader(Bo))[0];
            r = await json(adminB, `${Bo.B}/intercom/base/oppsett/${rad.id}/slett`, { csrf: bCsrf });
            sjekk('en annen organisasjon har sine egne (også med samme navn), ser ikke våre og kan ikke slette dem',
                [JSON.parse(radB.oppsett)[0].kanal, JSON.parse(r.tekst).baser.map((b) => b.id), (await rader()).length, (await adminB.hent(Bo.B + '/intercom/base')).tekst.includes('Scarlett 18i20')],
                [kB, [radB.id], 2, true]);
            sjekk('...og våre sider viser ikke deres', (await admin.hent(A.B + '/intercom/base')).tekst.includes(`"id":${radB.id},`), false);

            const slett = (okt, id, data) => json(okt, `${OPP}/${id}/slett`, data);
            const slettSvar = [
                (await slett(medlem, rad.id, { csrf: medlemCsrf })).status,
                (await slett(moteleder, rad.id, {})).status,
                (await slett(moteleder, rad.id, { csrf: 'feil' })).status,
                (await slett(moteleder, radB.id, { csrf: mlCsrf })).status,
            ];
            sjekk('slette: ikke uten basetilgang, ikke uten CSRF, og ikke en annen organisasjons', [slettSvar, (await rader()).length, (await rader(Bo)).length], [[403, 403, 403, 200], 2, 1]);
            const ondId = (await rader())[1].id;
            r = await slett(moteleder, ondId, { csrf: mlCsrf });
            sjekk('...med CSRF slettes det, og svaret har lista som er igjen', [r.status, JSON.parse(r.tekst).baser.map((b) => b.navn), (await rader()).length], [200, ['Hovedsal scene'], 1]);
            sjekk('...en id som ikke er et tall, er en adresse som ikke finnes (v1.88), og gjør ingenting', [(await slett(moteleder, 'abc', { csrf: mlCsrf })).status, (await rader()).length], [404, 1]);

            for (let i = 2; i <= intercomRepo.MAKS_BASER; i++) await json(moteleder, OPP, { csrf: mlCsrf, navn: `Sal ${i}`, porter: [port()] });
            r = await json(moteleder, OPP, { csrf: mlCsrf, navn: 'En for mye', porter: [port()] });
            const fullt = [r.status, JSON.parse(r.tekst).feil, (await rader()).length];
            r = await json(moteleder, OPP, { csrf: mlCsrf, navn: 'Sal 3', porter: [port({ volum: 40 })] });
            sjekk('høyst åtte oppsett, men et navn som finnes, kan fortsatt lagres på nytt', [fullt, r.status, (await rader()).length, JSON.parse((await rader()).find((x) => x.navn === 'Sal 3').oppsett)[0].volum],
                [[400, 'fullt', 8], 200, 8, 40]);

            // En kanal som slettes etterpå, og en rad som ikke kan leses.
            const midl = await intercomRepo.opprettKanal(A.tenantId, 'Midlertidig');
            await intercomRepo.lagreBase(A.tenantId, 'Sal 2', [port({ kanal: midl })]);
            const for_ = (await intercomRepo.hentBaser(A.tenantId)).find((b) => b.navn === 'Sal 2').porter[0].kanal;
            await intercomRepo.slettKanal(A.tenantId, midl);
            await pool.query("UPDATE intercom_basestasjoner SET oppsett = 'ikke json' WHERE tenant_id = ? AND navn = 'Sal 4'", [A.tenantId]);
            const etter = await intercomRepo.hentBaser(A.tenantId);
            sjekk('en kanal som slettes etterpå, blir «ikke i bruk» når oppsettet leses, og en ødelagt rad hoppes over (siden virker)',
                [for_, etter.find((b) => b.navn === 'Sal 2').porter[0].kanal, etter.some((b) => b.navn === 'Sal 4'), etter.length, (await moteleder.hent(A.B + '/intercom/base')).status],
                [midl, 0, false, 7, 200]);

            const E = await lagOrganisasjon('e', [['admin', 'admin']]);
            await intercomRepo.lagreBase(E.tenantId, 'Forsvinner', [{ kanal: 0 }]);
            const hadde = (await rader(E)).length;
            await pool.query('DELETE FROM tenants WHERE id = ?', [E.tenantId]);
            sjekk('oppsettene følger organisasjonen når den slettes', [hadde, (await rader(E)).length], [1, 0]);
        }

        overskrift('Tilkoblingen');
        const falsk = lagKlient(`${wsBasis}/ws/intercom?token=${lagIntercomToken(A.medlem, A.tenantId, 'bruker').slice(0, -4)}AAAA`);
        const ingen = lagKlient(`${wsBasis}/ws/intercom`);
        sjekk('uten token, eller med et forfalsket: ingen tilkobling', [await falsk.apen, await ingen.apen], [false, false]);
        const tokB = lagKlient(`${wsBasis}/ws/intercom?token=${encodeURIComponent(lagIntercomToken(A.medlem, Bo.tenantId, 'bruker'))}`);
        sjekk('et token med personen i en annen organisasjon: ingen tilkobling', await tokB.apen, false);
        const baseMedlem = lagKlient(`${wsBasis}/ws/intercom?token=${encodeURIComponent(lagIntercomToken(A.medlem, A.tenantId, 'base'))}`);
        sjekk('et medlem med et basetoken (laget utenom appen): ingen tilkobling', await baseMedlem.apen, false);

        const m = await koble(medlem, A);
        const an = await koble(ansatt, A);
        const tr = await koble(tredje, A);
        const b = await koble(adminB, Bo);
        sjekk('velkommen med kanalene, og en kilde til hver', [m.velkommen().kanaler.map((k) => k.id), m.velkommen().kilde > 0, m.velkommen().kilde !== an.velkommen().kilde], [[k1, k2, k3, k4], true, true]);
        sjekk('statusen viser dem i organisasjonen, ikke andre', m.status().personer.map((p) => p.navn).sort(), ['Ansatt', 'Medlem', 'Tredje']);

        overskrift('Lyden');
        const ramme = tone();
        m.send({ type: 'lytt', kanaler: [k1, kB] });
        tr.send({ type: 'lytt', kanaler: [k2] });
        b.send({ type: 'lytt', kanaler: [kB] });
        an.send({ type: 'lytt', kanaler: [k1] });
        an.send({ type: 'snakk', kanaler: [k1] });
        await ventPaa(() => (m.status().personer.find((p) => p.navn === 'Ansatt') || {}).snakker.length === 1);
        sjekk('en kanal fra en annen organisasjon blir ikke med', m.status().personer.find((p) => p.navn === 'Medlem').lytter, [k1]);
        an.ws.send(lydPakke(ramme, { seq: 1 }));
        await vent(200);
        sjekk('uten «snakker» går ingen lyd', m.lyd.length, 0);
        an.send({ type: 'ptt', paa: true });
        await ventPaa(() => (m.status().personer.find((p) => p.navn === 'Ansatt') || {}).ptt);
        sjekk('...og når den snakker, vises det for de andre', m.status().personer.find((p) => p.navn === 'Ansatt').ptt, true);
        for (let i = 2; i <= 6; i++) an.ws.send(lydPakke(ramme, { seq: i }));
        await ventPaa(() => m.lyd.length >= 5);
        const f = m.lyd[0];
        sjekk('den som lytter, får lyden: fra rett kilde, på rett kanal, uendret', [m.lyd.length, f.kilde, f.kanaler, f.seq, Buffer.compare(f.ramme, Buffer.from(ramme))],
            [5, an.velkommen().kilde, [k1], 2, 0]);
        sjekk('ingen lyd til avsenderen selv, til en som lytter på en annen kanal, eller til en annen organisasjon', [an.lyd.length, tr.lyd.length, b.lyd.length], [0, 0, 0]);
        an.send({ type: 'snakk', kanaler: [k1, k2] });
        m.send({ type: 'lytt', kanaler: [k1, k2] });
        await vent(150);
        m.lyd.length = 0;
        an.ws.send(lydPakke(ramme, { seq: 7 }));
        await ventPaa(() => m.lyd.length && tr.lyd.length);
        await vent(100);
        sjekk('på to kanaler til en som lytter på begge: én gang, med begge kanalene', [m.lyd.length, m.lyd[0] && m.lyd[0].kanaler, tr.lyd.length, tr.lyd[0] && tr.lyd[0].kanaler], [1, [k1, k2], 1, [k2]]);
        m.lyd.length = 0;
        an.ws.send(lydPakke(ramme.slice(0, 100), { seq: 8 }));
        an.ws.send(lydPakke(ramme, { seq: 9, type: 2 }));
        const ondHode = new Uint8Array(ramme);
        ondHode[2] = 89;
        an.ws.send(lydPakke(ondHode, { seq: 10 }));
        an.ws.send(lydPakke(ramme, { seq: 11, port: 1 }));
        await vent(200);
        sjekk('feil lengde, type, hode eller port: kastet', m.lyd.length, 0);
        an.send({ type: 'ptt', paa: false });
        await ventPaa(() => !(m.status().personer.find((p) => p.navn === 'Ansatt') || {}).ptt);
        an.ws.send(lydPakke(ramme, { seq: 12 }));
        await vent(200);
        sjekk('etter at den slipper knappen, går ingen lyd', m.lyd.length, 0);
        an.send({ type: 'ptt', paa: true });
        for (let i = 0; i < 200; i++) an.ws.send(lydPakke(ramme, { seq: 100 + i }));
        await vent(500);
        sjekk('en som sender for fort, bremses (høyst omtrent 60 rammer i sekundet)', m.lyd.length > 40 && m.lyd.length <= 75, true);
        an.send({ type: 'ptt', paa: false });

        overskrift('Kall');
        m.send({ type: 'lytt', kanaler: [k1] });
        await vent(150);
        an.send({ type: 'kall', kanal: k2 });
        an.send({ type: 'kall', kanal: k2 });
        await vent(300);
        const kall = (k) => k.meldinger.filter((x) => x.type === 'kall');
        sjekk('et kall går bare til dem som lytter på kanalen (ikke til en som lytter på en annen), med navnet, og ett om gangen',
            [kall(tr).length, kall(tr)[0] && kall(tr)[0].navn, kall(m).length, kall(an).length, kall(b).length], [1, 'Ansatt', 0, 0, 0]);
        an.send({ type: 'kall', kanal: kB });
        await vent(2100);
        an.send({ type: 'kall', kanal: kB });
        await vent(200);
        sjekk('et kall på en annen organisasjons kanal går ingen steder', kall(b).length, 0);

        overskrift('Basestasjonen');
        const base = await koble(moteleder, A, true);
        sjekk('basestasjonen har ingen kilde før portene er satt opp', [base.velkommen().kilde, base.velkommen().base], [null, true]);
        base.send({ type: 'porter', porter: [{ kanal: k1 }, { kanal: k1 }, { kanal: k3, send: false }, { kanal: kB }] });
        m.send({ type: 'snakk', kanaler: [k1] });
        // Lytter også på porten som ikke skal sende (k3), så en lekkasje derfra ville synes.
        m.send({ type: 'lytt', kanaler: [k1, k3] });
        await ventPaa(() => m.status().personer.filter((p) => p.base).length === 2);
        const porter = m.status().personer.filter((p) => p.base);
        sjekk('portene vises; samme kanal to ganger og en annen organisasjons kanal blir ikke med',
            [porter.map((p) => [p.port, p.lytter, p.snakker]), porter[0].kilde !== porter[1].kilde], [[[0, [k1], [k1]], [2, [k3], []]], true]);
        m.lyd.length = 0;
        base.send({ type: 'ptt', port: 0, paa: true });
        base.send({ type: 'ptt', port: 2, paa: true });
        await vent(150);
        base.ws.send(lydPakke(ramme, { port: 0, seq: 1 }));
        base.ws.send(lydPakke(ramme, { port: 2, seq: 1 }));
        base.ws.send(lydPakke(ramme, { port: 1, seq: 1 }));
        await vent(250);
        sjekk('lyden fra port 1 går til dem på kanalen, med portens kilde; en port som ikke sender, og en tom port, går ingen steder',
            [m.lyd.length, m.lyd[0] && m.lyd[0].kilde, m.lyd[0] && m.lyd[0].kanaler], [1, porter[0].kilde, [k1]]);
        m.send({ type: 'ptt', paa: true });
        await vent(150);
        m.ws.send(lydPakke(ramme, { seq: 50 }));
        await ventPaa(() => base.lyd.length);
        sjekk('lyd fra appen på kanalen når basestasjonen, merket med kanalen', [base.lyd.length, base.lyd[0].kanaler, base.lyd[0].kilde], [1, [k1], m.velkommen().kilde]);
        m.send({ type: 'ptt', paa: false });
        m.send({ type: 'lytt', kanaler: [k1] });
        // (At en person ikke kan sette opp porter, sjekkes ikke her: porter på en vanlig tilkobling brukes aldri, så en
        // test av det kunne ikke feile. Vernet i src/intercom.js står likevel.)

        overskrift('Kanalene endres mens folk er koblet til');
        const csrf2 = csrfFra((await admin.hent(A.B + '/intercom/kanaler')).tekst);
        await admin.post(`${A.B}/intercom/kanaler/${k2}/slett`, { csrf: csrf2 });
        await admin.post(`${A.B}/intercom/kanaler/${k1}/endre`, { csrf: csrf2, navn: 'Prod' });
        await ventPaa(() => [m, an, tr].every((k) => k.status().kanaler.length === 3 && k.status().kanaler[0].navn === 'Prod'));
        sjekk('alle får den nye lista med én gang, og den slettede kanalen er borte fra det de lytter og snakker på',
            [m.status().kanaler.map((k) => k.navn), m.status().personer.find((p) => p.navn === 'Ansatt').snakker, tr.status().personer.find((p) => p.navn === 'Tredje').lytter],
            [['Prod', 'Lyd og lys', 'Scene'], [k1], []]);

        overskrift('Tilgang per kanal (v1.83)');
        const csrf3 = csrfFra((await admin.hent(A.B + '/intercom/kanaler')).tekst);
        const tilgang = (kanal, felter, okt = admin) => okt.post(`${A.B}/intercom/kanaler/${kanal}/tilgang`, Object.assign({ csrf: csrf3 }, felter));
        const kanalerI = (k) => k.status().kanaler.map((x) => x.id);
        await tilgang(k4, { csrf: 'feil', tilgang: 'medlemmer', medlem: [String(A.tredje)] });
        await tilgang(k4, { csrf: csrfFra((await medlem.hent(A.B + '/min-konto')).tekst), tilgang: 'medlemmer' }, medlem);
        sjekk('ikke uten CSRF, og ikke et medlem', (await intercomRepo.hentKanaler(A.tenantId)).find((k) => k.id === k4).tilgang, 'alle');
        tr.send({ type: 'lytt', kanaler: [k4] });
        await tilgang(k4, { tilgang: 'medlemmer', medlem: [String(A.tredje), String(Bo.admin)] });
        await ventPaa(() => !kanalerI(m).includes(k4) && !kanalerI(an).includes(k4) && (tr.status().kanaler.find((k) => k.id === k4) || {}).medlem === true);
        const scene = tr.status().kanaler.find((k) => k.id === k4);
        sjekk('«bare de som er lagt til»: den som er lagt til, har kanalen (med varsel på), de andre mister den med én gang; en fra en annen organisasjon blir ikke med',
            [kanalerI(m), kanalerI(an), scene && [scene.medlem, scene.varsle], (await pool.query('SELECT user_id FROM intercom_medlemmer WHERE kanal_id = ?', [k4]))[0].map((x) => x.user_id)],
            [[k1, k3], [k1, k3], [true, true], [A.tredje]]);
        sjekk('...basestasjonen kobler fortsatt alle kanalene', kanalerI(base), [k1, k3, k4]);
        m.send({ type: 'lytt', kanaler: [k1, k4] });
        await vent(200);
        sjekk('et medlem som ikke er lagt til, kan ikke lytte på den', m.status().personer.find((p) => p.navn === 'Medlem').lytter, [k1]);
        sjekk('...og ser ikke at andre lytter der', m.status().personer.find((p) => p.navn === 'Tredje').lytter, []);
        sjekk('...mens den som er lagt til, ser seg selv der', tr.status().personer.find((p) => p.navn === 'Tredje').lytter, [k4]);
        const sideMedlem = (await medlem.hent(A.B + '/intercom')).tekst;
        const sideAdmin = (await admin.hent(A.B + '/intercom')).tekst;
        sjekk('siden: kanalen står ikke for medlemmet, men for admin (som alltid har tilgang)', [sideMedlem.includes('"Scene"'), sideAdmin.includes('"Scene"')], [false, true]);
        const trKallFor = tr.meldinger.length;
        await vent(2100);
        m.send({ type: 'kall', kanal: k4 });
        await vent(200);
        sjekk('et kall på en kanal man ikke har tilgang til, går ingen steder', tr.meldinger.slice(trKallFor).filter((x) => x.type === 'kall').length, 0);
        // Lyd på den lukkede kanalen fra admin (som alltid har tilgang): når den som er lagt til, men ikke medlemmet.
        const ad = await koble(admin, A);
        ad.send({ type: 'snakk', kanaler: [k4] });
        await vent(150);
        ad.send({ type: 'ptt', paa: true });
        await vent(150);
        tr.lyd.length = 0;
        m.lyd.length = 0;
        ad.ws.send(lydPakke(ramme, { seq: 700 }));
        await ventPaa(() => tr.lyd.length > 0);
        await vent(100);
        sjekk('lyd på den lukkede kanalen når den som er lagt til, ikke de andre', [tr.lyd.length, m.lyd.length], [1, 0]);
        await tilgang(k4, { tilgang: 'medlemmer' });
        await ventPaa(() => !kanalerI(tr).includes(k4));
        tr.lyd.length = 0;
        ad.ws.send(lydPakke(ramme, { seq: 701 }));
        await vent(300);
        sjekk('tatt ut av kanalen: borte med én gang, også fra det man lytter på (og lyden når dem ikke lenger)',
            [kanalerI(tr), tr.status().personer.find((p) => p.navn === 'Tredje').lytter, tr.lyd.length], [[k1, k3], [], 0]);
        ad.send({ type: 'ptt', paa: false });
        ad.lukk();
        await ventPaa(() => !m.status().personer.some((p) => p.navn === 'Admin'));
        await tilgang(kB, { tilgang: 'medlemmer', medlem: [String(A.medlem)] });
        sjekk('en annen organisasjons kanal kan ikke endres', [(await intercomRepo.hentKanaler(Bo.tenantId))[0].tilgang, (await intercomRepo.hentMedlemmer(Bo.tenantId)).size], ['alle', 0]);

        overskrift('Tilgang med roller (v1.92)');
        {
            const { iDag } = require('../src/helpers');
            const idag = iDag();
            const rolle = async (org, navn) => {
                await pool.query('INSERT INTO staffing_roles (tenant_id, navn, rekkefolge) VALUES (?, ?, 9)', [org.tenantId, navn]);
                return (await pool.query('SELECT id FROM staffing_roles WHERE tenant_id = ? AND navn = ?', [org.tenantId, navn]))[0][0].id;
            };
            const sceneRolle = await rolle(A, 'Scenerolle');
            const lysRolle = await rolle(A, 'Lysrolle');
            const bRolle = await rolle(Bo, 'B-rolle');
            await pool.query('INSERT INTO user_vanlige_roller (user_id, role_id) VALUES (?, ?)', [A.medlem, sceneRolle]);
            sjekk('regelen: lagt til, eller med en rolle kanalen har', [
                intercomRepo.harTilgang({ id: 9, tilgang: 'medlemmer' }, new Map(), 5, { roller: new Map([[9, new Set([5])]]) }),
                intercomRepo.harTilgang({ id: 9, tilgang: 'medlemmer' }, new Map(), 6, { roller: new Map([[9, new Set([5])]]) }),
                intercomRepo.harTilgang({ id: 9, tilgang: 'medlemmer' }, new Map(), 5, { roller: new Map([[8, new Set([5])]]) }),
                intercomRepo.harTilgang({ id: 9, tilgang: 'medlemmer' }, new Map(), 5),
            ], [true, false, false, false]);
            side = await admin.hent(A.B + '/intercom/kanaler');
            sjekk('kanalsiden viser organisasjonens roller, med markøren, og ikke en annen organisasjons',
                [side.tekst.includes(`name="rolle" value="${sceneRolle}"`), side.tekst.includes('name="rolleSkjema" value="1"'), side.tekst.includes(`value="${bRolle}"`)], [true, true, false]);
            await tilgang(k4, { csrf: 'feil', tilgang: 'medlemmer', rolleSkjema: '1', rolle: [String(sceneRolle)] });
            sjekk('uten CSRF: ingen rolle', (await intercomRepo.hentKanalRoller(A.tenantId)).get(k4), undefined);
            await tilgang(k4, { tilgang: 'medlemmer', rolleSkjema: '1', rolle: [String(sceneRolle), String(bRolle), 'tull'] });
            await ventPaa(() => kanalerI(m).includes(k4));
            sjekk('rollen som vanlig rolle: medlemmet får kanalen med én gang, de andre ikke, og en annen organisasjons rolle blir ikke med',
                [kanalerI(m), kanalerI(an), kanalerI(tr), (await intercomRepo.hentKanalRoller(A.tenantId)).get(k4)], [[k1, k3, k4], [k1, k3], [k1, k3], [sceneRolle]]);
            sjekk('...men er ikke «lagt til» (de som får kanalen med en rolle, får ikke varsel)', (m.status().kanaler.find((k) => k.id === k4) || {}).medlem, false);
            m.send({ type: 'lytt', kanaler: [k1, k4] });
            await ventPaa(() => m.status().personer.find((p) => p.navn === 'Medlem').lytter.includes(k4));
            sjekk('...og kan lytte på den', m.status().personer.find((p) => p.navn === 'Medlem').lytter, [k1, k4]);
            sjekk('...og ser den på siden', (await medlem.hent(A.B + '/intercom')).tekst.includes('"Scene"'), true);
            await tilgang(k4, { tilgang: 'medlemmer' });
            sjekk('et skjema uten rollene (markøren mangler) rører dem ikke', (await intercomRepo.hentKanalRoller(A.tenantId)).get(k4), [sceneRolle]);

            // Satt opp i rollen på et møte i dag: minuttsjekken (300 ms her) gir tilgangen, uten at noen kobler til på nytt.
            const [mr] = await pool.query("INSERT INTO meetings (tenant_id, dato, tid, tittel) VALUES (?, ?, '11:00', 'Rollemøte')", [A.tenantId, idag]);
            await pool.query("INSERT INTO tildelinger (meeting_id, role_id, user_id, svar) VALUES (?, ?, ?, 'venter')", [mr.insertId, sceneRolle, A.tredje]);
            await ventPaa(() => kanalerI(tr).includes(k4), 4000);
            sjekk('satt opp i rollen på et møte i dag: får kanalen innen minuttsjekken, uten å koble til på nytt', kanalerI(tr), [k1, k3, k4]);
            await pool.query("UPDATE tildelinger SET svar = 'avslatt' WHERE meeting_id = ? AND user_id = ?", [mr.insertId, A.tredje]);
            await ventPaa(() => !kanalerI(tr).includes(k4), 4000);
            sjekk('...takker nei: mister den igjen', kanalerI(tr), [k1, k3]);
            await pool.query("UPDATE tildelinger SET svar = 'bekreftet' WHERE meeting_id = ? AND user_id = ?", [mr.insertId, A.tredje]);
            await pool.query('UPDATE meetings SET dato = DATE_ADD(dato, INTERVAL 1 DAY) WHERE id = ?', [mr.insertId]);
            await vent(1000);
            sjekk('...et møte i morgen teller ikke', kanalerI(tr), [k1, k3]);
            await pool.query("UPDATE meetings SET ovelse_dato = ?, ovelse_tid = '09:00' WHERE id = ?", [idag, mr.insertId]);
            await ventPaa(() => kanalerI(tr).includes(k4), 4000);
            sjekk('...men en øvelse i dag gjør', kanalerI(tr), [k1, k3, k4]);
            await pool.query("UPDATE tildelinger SET role_id = ? WHERE meeting_id = ? AND user_id = ?", [lysRolle, mr.insertId, A.tredje]);
            await ventPaa(() => !kanalerI(tr).includes(k4), 4000);
            sjekk('...en annen rolle enn kanalens gir den ikke', kanalerI(tr), [k1, k3]);
            await pool.query('DELETE FROM meetings WHERE id = ?', [mr.insertId]);

            await tilgang(k4, { tilgang: 'medlemmer', rolleSkjema: '1' });
            await ventPaa(() => !kanalerI(m).includes(k4));
            sjekk('rollen tatt av kanalen: borte med én gang, også fra det medlemmet lyttet på',
                [kanalerI(m), m.status().personer.find((p) => p.navn === 'Medlem').lytter, (await intercomRepo.hentKanalRoller(A.tenantId)).get(k4)], [[k1, k3], [k1], undefined]);
            const antall = JSON.parse((await medlem.hent(A.B + '/intercom/antall')).tekst);
            sjekk('hvor mange kanaler personen har (til siden uten kanaler), og bare for innloggede',
                [antall, (await lagOkt(basis).hent(A.B + '/intercom/antall')).status], [{ ok: true, antall: 2 }, 302]);
            await pool.query('DELETE FROM user_vanlige_roller WHERE user_id = ?', [A.medlem]);
        }

        overskrift('Kanaler på et møte (v1.93)');
        {
            const { iDag } = require('../src/helpers');
            const idag = iDag();
            const [mm] = await pool.query("INSERT INTO meetings (tenant_id, dato, tid, tittel) VALUES (?, ?, '19:00', 'Konsertkveld')", [A.tenantId, idag]);
            const moteId = mm.insertId;
            await pool.query("INSERT INTO staffing_roles (tenant_id, navn, rekkefolge) VALUES (?, 'Regi', 5)", [A.tenantId]);
            const regi = (await pool.query("SELECT id FROM staffing_roles WHERE tenant_id = ? AND navn = 'Regi'", [A.tenantId]))[0][0].id;
            const [mr] = await pool.query("INSERT INTO staffing_roles (tenant_id, navn, rekkefolge, meeting_id) VALUES (?, 'Konsertkamera', 1, ?)", [A.tenantId, moteId]);
            const kamera = mr.insertId;
            const [annet] = await pool.query("INSERT INTO meetings (tenant_id, dato, tid, tittel) VALUES (?, ?, '10:00', 'Annet møte')", [A.tenantId, idag]);
            const [annenRolle] = await pool.query("INSERT INTO staffing_roles (tenant_id, navn, rekkefolge, meeting_id) VALUES (?, 'Annet møtes rolle', 1, ?)", [A.tenantId, annet.insertId]);
            await pool.query("INSERT INTO staffing_roles (tenant_id, navn, rekkefolge) VALUES (?, 'B-regi', 1)", [Bo.tenantId]);
            const bRegi = (await pool.query("SELECT id FROM staffing_roles WHERE tenant_id = ? AND navn = 'B-regi'", [Bo.tenantId]))[0][0].id;
            await pool.query("INSERT INTO tildelinger (meeting_id, role_id, user_id, svar) VALUES (?, ?, ?, 'venter'), (?, ?, ?, 'bekreftet')",
                [moteId, kamera, A.tredje, moteId, regi, A.ansatt]);
            const MK = `${A.B}/mote/${moteId}`;
            const csrfM = csrfFra((await admin.hent(`${MK}/rediger`)).tekst);
            const moteKanaler = () => intercomRepo.hentMoteKanaler(A.tenantId, moteId);
            // Admin har alltid tilgang, så det admin ser, er bare lista over dagens kanaler.
            const adm = await koble(admin, A);
            side = await admin.hent(`${MK}/rediger`);
            sjekk('redigeringssiden har intercomkanalene, med skjemaet for en ny', [side.tekst.includes('id="intercom"'), side.tekst.includes(`action="${MK}/intercom"`)], [true, true]);
            await admin.post(`${MK}/intercom`, { navn: 'Uten CSRF' });
            const medlemSvar = await medlem.post(`${MK}/intercom`, { csrf: csrfFra((await medlem.hent(A.B + '/min-konto')).tekst), navn: 'Medlem' });
            sjekk('uten CSRF, og som medlem: ingen kanal', [medlemSvar.status, (await moteKanaler()).length], [403, 0]);
            const csrfMl = csrfFra((await moteleder.hent(`${MK}/rediger`)).tekst);
            r = await moteleder.post(`${MK}/intercom`, { csrf: csrfMl, navn: '  Konsert  ' });
            const [kon] = await moteKanaler();
            await ventPaa(() => kanalerI(tr).includes(kon.id) && kanalerI(an).includes(kon.id));
            sjekk('møtelederen lager en kanal: alle som står på møtet får den med én gang (ingen roller valgt), de andre ikke',
                [r.sted, kon.navn, kanalerI(tr).includes(kon.id), kanalerI(an).includes(kon.id), kanalerI(m).includes(kon.id)], [`${MK}/rediger#intercom`, 'Konsert', true, true, false]);
            sjekk('...møtets kanal står først, og står ikke under Innstillinger',
                [kanalerI(tr)[0], (await admin.hent(A.B + '/intercom/kanaler')).tekst.includes('value="Konsert"')], [kon.id, false]);
            await admin.post(`${MK}/intercom/${kon.id}/lagre`, { csrf: csrfM, navn: 'Kamera/TV', rolle: [String(kamera), String(annenRolle.insertId), String(bRegi)] });
            await ventPaa(() => !kanalerI(an).includes(kon.id));
            sjekk('bare møtets rolle Konsertkamera: den som står i den, beholder kanalen, den andre på møtet mister den; en rolle fra et annet møte eller en annen organisasjon blir ikke med',
                [kanalerI(tr).includes(kon.id), kanalerI(an).includes(kon.id), (await moteKanaler())[0]], [true, false, { id: kon.id, navn: 'Kamera/TV', roller: [kamera] }]);
            await pool.query('INSERT IGNORE INTO user_vanlige_roller (user_id, role_id) VALUES (?, ?)', [A.medlem, regi]);
            await admin.post(`${MK}/intercom/${kon.id}/lagre`, { csrf: csrfM, navn: 'Kamera/TV', rolle: [String(kamera), String(regi)] });
            const sammeNavn = (await moteKanaler())[0].roller.slice().sort((x, y) => x - y);
            await ventPaa(() => kanalerI(an).includes(kon.id));
            await vent(300);
            sjekk('med rollen Regi: den som står i den på møtet, får kanalen, men ikke den som bare har Regi som vanlig rolle',
                [kanalerI(an).includes(kon.id), kanalerI(m).includes(kon.id)], [true, false]);
            await admin.post(`${MK}/intercom/${kon.id}/lagre`, { csrf: csrfM, navn: 'Kamera/TV', rolle: String(kamera) });
            sjekk('...rollene lagres også når navnet er det samme', [sammeNavn, (await moteKanaler())[0].roller], [[kamera, regi].sort((x, y) => x - y), [kamera]]);
            await pool.query("UPDATE tildelinger SET svar = 'avslatt' WHERE meeting_id = ? AND user_id = ?", [moteId, A.tredje]);
            await ventPaa(() => !kanalerI(tr).includes(kon.id), 4000);
            sjekk('...takker nei: mister den (minuttsjekken)', kanalerI(tr).includes(kon.id), false);
            await pool.query("UPDATE tildelinger SET svar = 'bekreftet' WHERE meeting_id = ? AND user_id = ?", [moteId, A.tredje]);
            await ventPaa(() => kanalerI(tr).includes(kon.id), 4000);
            await pool.query('UPDATE meetings SET dato = DATE_ADD(dato, INTERVAL 1 DAY) WHERE id = ?', [moteId]);
            await ventPaa(() => !kanalerI(tr).includes(kon.id) && !kanalerI(adm).includes(kon.id), 4000);
            sjekk('møtet er i morgen: kanalen er ikke i intercomen i dag (minuttsjekken tar den bort, også for admin)',
                [kanalerI(tr).includes(kon.id), kanalerI(adm).includes(kon.id), (await intercomRepo.hentKanaler(A.tenantId)).some((k) => k.id === kon.id)], [false, false, false]);
            await pool.query("UPDATE meetings SET ovelse_dato = ?, ovelse_tid = '17:00' WHERE id = ?", [idag, moteId]);
            await ventPaa(() => kanalerI(tr).includes(kon.id), 4000);
            sjekk('...men øvelsen er i dag: da er den med', kanalerI(tr).includes(kon.id), true);

            await tilgang(kon.id, { tilgang: 'alle' });
            await admin.post(`${A.B}/intercom/kanaler/${kon.id}/endre`, { csrf: csrf3, navn: 'Kapret' });
            await admin.post(`${A.B}/intercom/kanaler/${kon.id}/slett`, { csrf: csrf3 });
            await admin.post(`${A.B}/mote/${annet.insertId}/intercom/${kon.id}/slett`, { csrf: csrfM });
            await admin.post(`${A.B}/mote/${annet.insertId}/intercom/${kon.id}/lagre`, { csrf: csrfM, navn: 'Kapret' });
            const bCsrf = csrfFra((await adminB.hent(Bo.B + '/min-konto')).tekst);
            await adminB.post(`${Bo.B}/mote/${moteId}/intercom/${kon.id}/slett`, { csrf: bCsrf });
            sjekk('Innstillinger, et annet møtes sider og en annen organisasjon kan ikke endre eller slette møtets kanal',
                (await pool.query('SELECT navn, tilgang, meeting_id FROM intercom_kanaler WHERE id = ?', [kon.id]))[0][0], { navn: 'Kamera/TV', tilgang: 'medlemmer', meeting_id: moteId });
            const k1Navn = (await intercomRepo.hentKanaler(A.tenantId)).find((k) => k.id === k1).navn;
            sjekk('...og en annen organisasjon kan ikke lage en kanal på møtet', [await intercomRepo.opprettMoteKanal(Bo.tenantId, moteId, 'Fra B'), (await moteKanaler()).length], [null, 1]);
            sjekk('...og en fast kanal kan ikke endres fra et møte', [await intercomRepo.lagreMoteKanal(A.tenantId, moteId, k1, { navn: 'Kapret' }),
                (await intercomRepo.hentKanaler(A.tenantId)).find((k) => k.id === k1).navn], [false, k1Navn]);
            r = await admin.post(`${MK}/intercom`, { csrf: csrfM, navn: '   ' });
            sjekk('et tomt navn avvises med en forklaring', [r.sted, (await moteKanaler()).length], [`${MK}/rediger?motekanalFeil=tomt#intercom`, 1]);
            for (let i = 0; i < intercomRepo.MAKS_MOTEKANALER; i++) r = await admin.post(`${MK}/intercom`, { csrf: csrfM, navn: `K${i}` });
            sjekk(`høyst ${intercomRepo.MAKS_MOTEKANALER} kanaler på et møte`, [(await moteKanaler()).length, r.sted], [intercomRepo.MAKS_MOTEKANALER, `${MK}/rediger?motekanalFeil=fullt#intercom`]);
            r = await admin.post(`${MK}/intercom/${kon.id}/slett`, { csrf: csrfM });
            await ventPaa(() => !kanalerI(tr).includes(kon.id));
            sjekk('slettet fra møtet: borte fra intercomen med én gang', [r.sted, kanalerI(tr).includes(kon.id), (await moteKanaler()).length],
                [`${MK}/rediger#intercom`, false, intercomRepo.MAKS_MOTEKANALER - 1]);
            const igjen = (await moteKanaler()).map((k) => k.id);
            await ventPaa(() => igjen.every((id) => kanalerI(adm).includes(id)));
            await pool.query('DELETE FROM meetings WHERE id IN (?)', [[moteId, annet.insertId]]);
            await ventPaa(() => kanalerI(tr).length === 2 && !igjen.some((id) => kanalerI(adm).includes(id)), 4000);
            sjekk('møtet slettes: kanalene følger med, også ut av intercomen (minuttsjekken)',
                [Number((await pool.query('SELECT COUNT(*) AS n FROM intercom_kanaler WHERE meeting_id = ?', [moteId]))[0][0].n), kanalerI(tr), igjen.some((id) => kanalerI(adm).includes(id))],
                [0, [k1, k3], false]);
            adm.lukk();
        }

        overskrift('Varsel når det skjer noe på en kanal (v1.83)');
        const varslerFor = async (id, nokkel) => (await pool.query('SELECT lenke, verdier FROM varsler WHERE user_id = ? AND nokkel = ? ORDER BY id', [id, nokkel]))[0];
        // Annen er lagt til i Prod og Lyd og lys, men ikke inne. Medlemmet er lagt til i Prod og inne.
        await tilgang(k1, { tilgang: 'alle', medlem: [String(A.annen), String(A.medlem)] });
        await tilgang(k3, { tilgang: 'alle', medlem: [String(A.annen)] });
        an.send({ type: 'snakk', kanaler: [k1] });
        await vent(150);
        an.send({ type: 'ptt', paa: true });
        await ventPaa(async () => (await varslerFor(A.annen, 'varseltekst.intercomAktivitet')).length > 0);
        an.send({ type: 'ptt', paa: false });
        await vent(150);
        an.send({ type: 'ptt', paa: true });
        await vent(300);
        an.send({ type: 'ptt', paa: false });
        const aktivitet = await varslerFor(A.annen, 'varseltekst.intercomAktivitet');
        sjekk('noen begynner å snakke: varsel til den som er lagt til og ikke inne, én gang (ikke for hvert trykk), med lenke til kanalen',
            [aktivitet.length, aktivitet[0] && aktivitet[0].lenke, aktivitet[0] && JSON.parse(aktivitet[0].verdier)], [1, `${A.B}/intercom?kanal=${k1}`, { navn: 'Ansatt', kanal: 'Prod' }]);
        sjekk('...ikke til den som er inne, eller den som snakket', [(await varslerFor(A.medlem, 'varseltekst.intercomAktivitet')).length, (await varslerFor(A.ansatt, 'varseltekst.intercomAktivitet')).length], [0, 0]);
        await vent(2100);
        an.send({ type: 'kall', kanal: k1 });
        await ventPaa(async () => (await varslerFor(A.annen, 'varseltekst.intercomKall')).length > 0);
        sjekk('et kall varsles også', (await varslerFor(A.annen, 'varseltekst.intercomKall')).length, 1);
        const annenKlient = await koble(annen, A);
        annenKlient.send({ type: 'varsle', kanal: k3, paa: false });
        const varsleAv = await ventPaa(async () => (await pool.query('SELECT varsle FROM intercom_medlemmer WHERE kanal_id = ? AND user_id = ?', [k3, A.annen]))[0][0].varsle === 0);
        annenKlient.send({ type: 'varsle', kanal: k4, paa: false });
        annenKlient.lukk();
        await ventPaa(() => !m.status().personer.some((p) => p.navn === 'Annen'));
        await vent(2100);
        an.send({ type: 'kall', kanal: k3 });
        await vent(400);
        sjekk('«Varsle meg» av (personens eget valg, lagret): ingen varsel fra den kanalen', [varsleAv, (await varslerFor(A.annen, 'varseltekst.intercomKall')).length], [true, 1]);

        overskrift('Direkte til én person (v1.83)');
        m.send({ type: 'lytt', kanaler: [k1] });
        tr.send({ type: 'lytt', kanaler: [] });
        an.send({ type: 'lytt', kanaler: [k1] });
        m.send({ type: 'snakk', kanaler: [k1] });
        m.send({ type: 'direkte', til: A.tredje });
        await vent(300);
        m.send({ type: 'ptt', paa: true });
        await ventPaa(() => tr.status().personer.some((p) => p.navn === 'Medlem' && p.direkte));
        [tr, an, base].forEach((k) => { k.lyd.length = 0; });
        m.ws.send(lydPakke(ramme, { seq: 900 }));
        await ventPaa(() => tr.lyd.length > 0);
        await vent(150);
        sjekk('lyden går bare til den ene (uten kanaler), ikke til dem på kanalen eller basestasjonen',
            [tr.lyd.length, tr.lyd[0] && tr.lyd[0].kanaler, tr.lyd[0] && tr.lyd[0].kilde, an.lyd.length, base.lyd.length], [1, [], m.velkommen().kilde, 0, 0]);
        const sett = (k) => k.status().personer.find((p) => p.navn === 'Medlem');
        sjekk('den ene ser «snakker til deg»; de andre ser ikke at det skjer, heller ikke på kanalen',
            [sett(tr).direkte, sett(tr).ptt, sett(an).direkte, sett(an).ptt, sett(an).snakker], [true, false, undefined, false, []]);
        m.send({ type: 'ptt', paa: false });
        m.send({ type: 'direkte', til: null });
        await vent(150);
        m.send({ type: 'direkte', til: Bo.admin });
        m.send({ type: 'direkte', til: A.medlem });
        await vent(300);
        m.send({ type: 'ptt', paa: true });
        await vent(150);
        an.lyd.length = 0;
        m.ws.send(lydPakke(ramme, { seq: 901 }));
        await ventPaa(() => an.lyd.length > 0);
        sjekk('direkte til en i en annen organisasjon, eller til seg selv, avvises (lyden går til kanalen som før)', [an.lyd.length, an.lyd[0] && an.lyd[0].kanaler], [1, [k1]]);
        m.send({ type: 'ptt', paa: false });
        const trKall = tr.meldinger.length;
        await vent(2100);
        m.send({ type: 'kall', til: A.tredje });
        await ventPaa(() => tr.meldinger.slice(trKall).some((x) => x.type === 'kall'));
        const direkteKall = tr.meldinger.slice(trKall).find((x) => x.type === 'kall');
        sjekk('direkte kall til en som er inne: blinker hos dem, med hvem som kaller', direkteKall && [direkteKall.direkte, direkteKall.navn, direkteKall.userId], [true, 'Medlem', A.medlem]);
        await vent(2100);
        m.send({ type: 'kall', til: A.annen });
        await ventPaa(async () => (await varslerFor(A.annen, 'varseltekst.intercomDirekte')).length > 0);
        const direkteVarsel = await varslerFor(A.annen, 'varseltekst.intercomDirekte');
        sjekk('...til en som ikke er inne: et varsel «vil snakke med deg», med lenke til intercomen', [direkteVarsel.length, direkteVarsel[0] && direkteVarsel[0].lenke], [1, `${A.B}/intercom`]);

        // ---------- Uten internett (v1.89): serveren formidler bare oppkoblingen av de direkte forbindelsene ----------
        overskrift('Uten internett (v1.89): oppkoblingen av reserven');
        const lokalt = (k) => (k.status() || {}).lokalt || {};
        const lenkbare = (k) => (lokalt(k).andre || []).map((a) => a.id).sort();
        const lokalId = {};
        {
            const nok = (tegn) => tegn.repeat(32);
            const rtcTil = (k) => k.meldinger.filter((x) => x.type === 'rtc');
            sjekk('serveren sier at reserven er på, og ingen står i den før de har meldt seg', [m.velkommen().lokal, lokalt(m).meg, lokalt(m).andre], [true, null, []]);
            m.send({ type: 'puls' });
            sjekk('en puls får svar (slik merker klienten at serveren er borte, også når tilkoblingen ikke er lukket)',
                await ventPaa(() => m.meldinger.some((x) => x.type === 'puls')), true);
            m.send({ type: 'lokal', nokkel: 'ikke-en-nokkel' });
            m.send({ type: 'lokal', nokkel: nok('a').slice(1) });
            m.send({ type: 'lokal' });
            await vent(200);
            sjekk('en nøkkel som ikke er 32 heksadesimale tegn, gir ingen id', lokalt(m).meg, null);

            m.send({ type: 'lokal', nokkel: nok('a') });
            an.send({ type: 'lokal', nokkel: nok('b') });
            tr.send({ type: 'lokal', nokkel: nok('c') });
            base.send({ type: 'lokal', nokkel: nok('d') });
            b.send({ type: 'lokal', nokkel: nok('a') });
            await ventPaa(() => [m, an, tr, base, b].every((k) => lokalt(k).meg) && lenkbare(m).length === 3);
            Object.assign(lokalId, { m: lokalt(m).meg, an: lokalt(an).meg, tr: lokalt(tr).meg, base: lokalt(base).meg, b: lokalt(b).meg });
            sjekk('hver tilkobling får sin id, og samme nøkkel gir en annen id til en annen person i en annen organisasjon',
                [Object.values(lokalId).every((id) => /^[a-f0-9]{20}$/.test(id)), new Set(Object.values(lokalId)).size, b.lukket], [true, 5, null]);
            sjekk('lista over dem en kan lenke seg til: de andre i organisasjonen, aldri en annen organisasjon',
                [lenkbare(m), lenkbare(b), lokalt(m).andre.find((a) => a.id === lokalId.an).userId], [[lokalId.an, lokalId.tr, lokalId.base].sort(), [], A.ansatt]);
            // Kanal fire er lukket, og bare den tredje er lagt til (admin og basestasjonen har den alltid).
            await tilgang(k4, { tilgang: 'medlemmer', medlem: [String(A.tredje)] });
            await ventPaa(() => kanalerI(tr).includes(k4) && !kanalerI(m).includes(k4));
            await vent(150);
            const felles = (k, hvem) => (lokalt(k).andre.find((a) => a.id === hvem) || {}).tilgang;
            sjekk('...med kanalene de to har felles: en lukket kanal røpes ikke til den som ikke har den',
                [felles(m, lokalId.tr), felles(tr, lokalId.m), felles(tr, lokalId.base), felles(m, lokalId.base)], [[k1, k3], [k1, k3], [k1, k3, k4], [k1, k3]]);
            sjekk('...og personene i statusen har id-en, så lyden kan knyttes til riktig forbindelse',
                m.status().personer.find((p) => p.userId === A.ansatt).lokalId, lokalId.an);

            const tilbud = { sdp: { type: 'offer', sdp: 'v=0 prøve', ekstra: 'x' }, annet: 1 };
            m.send({ type: 'rtc', til: lokalId.an, fra: lokalId.tr, data: tilbud });
            await ventPaa(() => rtcTil(an).length === 1);
            sjekk('oppkoblingen formidles til den ene, med avsenderen satt av serveren og bare selve tilbudet',
                [rtcTil(an), rtcTil(tr).length, rtcTil(b).length], [[{ type: 'rtc', fra: lokalId.m, data: { sdp: { type: 'offer', sdp: 'v=0 prøve' } } }], 0, 0]);
            m.send({ type: 'rtc', til: lokalId.b, data: tilbud });
            m.send({ type: 'rtc', til: lokalId.an, data: { sdp: { type: 'rull', sdp: 'x' } } });
            m.send({ type: 'rtc', til: lokalId.an, data: { sdp: { type: 'offer', sdp: 'x'.repeat(6001) } } });
            m.send({ type: 'rtc', til: 42, data: tilbud });
            m.send({ type: 'rtc', til: lokalId.an });
            await vent(250);
            sjekk('...ikke til en annen organisasjon, ikke noe annet enn et tilbud eller et svar, og ikke et som er for langt',
                [rtcTil(b).length, rtcTil(an).length], [0, 1]);

            // Nettleseren legger ALLE adressene sine i tilbudet, også en offentlig. Bare de på lokalnettet skal videre:
            // ellers fikk de andre adressen til en som sitter hjemme, og «reserven» kunne gått over internett.
            const sdpLinjer = [
                'v=0', 'c=IN IP6 2001:db8::7',
                'a=candidate:1 1 udp 2122260223 192.168.1.20 50000 typ host generation 0',
                'a=candidate:2 1 udp 2122194687 10.0.0.7 50001 typ host',
                'a=candidate:3 1 tcp 2122129151 172.20.10.2 9 typ host tcptype active',
                'a=candidate:4 1 udp 2122063615 3f0c1a2b-1c2d-4e5f-8a9b-0c1d2e3f4a5b.local 50003 typ host',
                'a=candidate:5 1 udp 2121998079 fe80::1c2d:3e4f:5a6b:7c8d 50004 typ host',
                'a=candidate:6 1 udp 2121932543 fd12:3456:789a::1 50005 typ host',
                'a=candidate:7 1 udp 2121867007 203.0.113.9 50006 typ host',
                'a=candidate:8 1 udp 2121801471 2001:db8:1234:5600:1c2d:3e4f:5a6b:7c8d 50007 typ host',
                'a=candidate:9 1 udp 1686052607 192.168.1.20 50008 typ srflx raddr 192.168.1.20 rport 50008',
                'a=candidate:10 1 udp 2121735935 172.32.0.1 50009 typ host',
                'a=candidate:11 1 udp 2121670399 100.70.1.1 50010 typ host',
                'a=candidate:12 1 udp 2121604863 evil.example 50011 typ host',
                'a=ice-ufrag:abcd', 'a=end-of-candidates', '',
            ];
            m.send({ type: 'rtc', til: lokalId.an, data: { sdp: { type: 'answer', sdp: sdpLinjer.join('\r\n') } } });
            await ventPaa(() => rtcTil(an).length === 2);
            sjekk('bare adresser på lokalnettet følger med i tilbudet: private adresser og nettleserens skjulte navn, aldri en offentlig adresse, et vertsnavn eller noe annet enn enhetens egne',
                ((rtcTil(an)[1] || { data: { sdp: { sdp: '' } } }).data.sdp.sdp).split('\r\n'),
                ['v=0', 'c=IN IP4 0.0.0.0', ...sdpLinjer.slice(2, 8), 'a=ice-ufrag:abcd', 'a=end-of-candidates', '']);

            // En annen person med MIN nøkkel (den står ikke i noe de andre ser, men id-en skal uansett være bundet til personen).
            const frekk = await koble(annen, A);
            frekk.send({ type: 'lokal', nokkel: nok('a') });
            await ventPaa(() => lokalt(frekk).meg);
            await vent(200);
            sjekk('en annen person med samme nøkkel får en annen id, og den første blir ikke kastet ut',
                [lokalt(frekk).meg !== lokalId.m, m.lukket, lokalt(m).meg], [true, null, lokalId.m]);
            frekk.lukk();
            await ventPaa(() => !m.status().personer.some((p) => p.lokalId === lokalt(frekk).meg));

            // Den femte: reserven er full (fire i testen). Og en som ikke har meldt seg, kan ikke ta kontakt med noen.
            const x = await koble(annen, A);
            x.send({ type: 'rtc', til: lokalId.m, data: tilbud });
            x.send({ type: 'lokal', nokkel: nok('e') });
            await ventPaa(() => lokalt(x).meg);
            const idX = lokalt(x).meg;
            x.send({ type: 'rtc', til: lokalId.m, data: tilbud });
            await vent(250);
            sjekk('reserven er full (INTERCOM_LOKAL_MAKS er 4 i testen): den femte får en id, men ingen å lenke seg til, og kan ikke ta kontakt',
                [rtcTil(m).length, lokalt(x).andre, lenkbare(m).includes(idX)], [0, [], false]);

            // Samme side som kobler til på nytt (nettet falt ut): samme id, og den gamle tilkoblingen ryddes bort.
            const x2 = await koble(annen, A);
            x2.send({ type: 'lokal', nokkel: nok('e') });
            await ventPaa(() => x.lukket !== null && lokalt(x2).meg);
            await vent(150);
            sjekk('samme nøkkel etter en ny oppkobling gir samme id, og den gamle tilkoblingen er borte',
                [lokalt(x2).meg, x.lukket !== null, m.status().personer.filter((p) => p.lokalId === idX).length], [idX, true, 1]);
            x2.lukk();
            await ventPaa(() => !m.status().personer.some((p) => p.lokalId === idX));

            // En basestasjon lenkes bare til dem den har en kanal felles med. Her mister den ansatte alle kanalene sine.
            await tilgang(k1, { tilgang: 'medlemmer' });
            await tilgang(k3, { tilgang: 'medlemmer' });
            await ventPaa(() => kanalerI(an).length === 0);
            await vent(150);
            const tilBaseFor = rtcTil(base).length;
            const tilMFor = rtcTil(m).length;
            an.send({ type: 'rtc', til: lokalId.base, data: tilbud });
            an.send({ type: 'rtc', til: lokalId.m, data: tilbud });
            await ventPaa(() => rtcTil(m).length === tilMFor + 1);
            await vent(150);
            sjekk('en som ikke har noen kanal, lenkes ikke til basestasjonen og kan ikke ta kontakt med den, men fortsatt med personene',
                [kanalerI(an), lenkbare(an).includes(lokalId.base), lenkbare(base).includes(lokalId.an), rtcTil(base).length - tilBaseFor, lenkbare(an).includes(lokalId.m), rtcTil(m).length - tilMFor],
                [[], false, false, 0, true, 1]);
            await tilgang(k1, { tilgang: 'alle' });
            await tilgang(k3, { tilgang: 'alle' });
            await ventPaa(() => kanalerI(an).includes(k1) && kanalerI(an).includes(k3));
        }

        overskrift('Den som mister tilgangen, kobles fra');
        await pool.query("UPDATE users SET status = 'disabled' WHERE id = ?", [A.tredje]);
        await ventPaa(() => tr.lukket !== null, 3000);
        sjekk('deaktivert: koblet fra med kode 4001', tr.lukket, 4001);
        await ventPaa(() => (lokalt(m).ute || []).includes(lokalId.tr));
        sjekk('...og de andre får vite at den er kastet ut, så de lukker den direkte forbindelsen dit (v1.89)',
            [lokalt(m).ute.includes(lokalId.tr), lenkbare(m).includes(lokalId.tr), lokalt(b).ute], [true, false, []]);
        await usersRepo.settIntercomBase(A.tenantId, A.moteleder, false);
        await ventPaa(() => base.lukket !== null, 3000);
        sjekk('basestasjonen til en som er tatt ut av gruppen «Basestasjoner»: koblet fra (4001), de andre står', [base.lukket, m.lukket, an.lukket], [4001, null, null]);
        await ventPaa(() => (lokalt(m).ute || []).includes(lokalId.base));
        sjekk('...også den står som kastet ut', [lokalt(m).ute.includes(lokalId.base), lokalt(m).ute.includes(lokalId.an)], [true, false]);
        await pool.query("UPDATE users SET navn = 'Nytt Navn' WHERE id = ?", [A.ansatt]);
        await ventPaa(() => m.status().personer.some((p) => p.navn === 'Nytt Navn'), 3000);
        sjekk('et nytt navn slår gjennom uten ny tilkobling', m.status().personer.some((p) => p.navn === 'Nytt Navn'), true);

        overskrift('Grensene');
        const flere = [];
        for (let i = 0; i < 3; i++) flere.push(await koble(medlem, A));
        const femte = await koble(medlem, A);
        await ventPaa(() => femte.lukket !== null);
        sjekk('høyst fire tilkoblinger per person', [flere.every((k) => k.lukket === null), femte.lukket], [true, 4009]);
        // Koblet til nå: medlemmet og den ansatte, og medlemmets tre ekstra = fem. Tre til = åtte, den niende avvises.
        const ekstra = [await koble(annen, A), await koble(admin, A), await koble(admin, A), await koble(admin, A)];
        await ventPaa(() => ekstra[3].lukket !== null);
        sjekk('høyst åtte i organisasjonen (INTERCOM_MAKS_PER_ORG i testen)', ekstra.map((k) => k.lukket), [null, null, null, 4009]);

        overskrift('Modulen');
        await pool.query("INSERT INTO tenant_moduler_av (tenant_id, niva, modul) VALUES (?, 'master', 'intercom')", [A.tenantId]);
        await ventPaa(() => m.lukket !== null && an.lukket !== null, 3000);
        sjekk('slått av: alle i organisasjonen kobles fra (4003), andre organisasjoner står', [m.lukket, an.lukket, b.lukket], [4003, 4003, null]);
        sjekk('...og sidene, tokenet og kanalene gir 404', [(await medlem.hent(A.B + '/intercom')).status, (await medlem.hent(A.B + '/intercom/token')).status, (await admin.hent(A.B + '/intercom/kanaler')).status], [404, 404, 404]);
        const etterpa = lagKlient(`${wsBasis}/ws/intercom?token=${encodeURIComponent(lagIntercomToken(A.medlem, A.tenantId, 'bruker'))}`);
        sjekk('...og et token laget før det, kobler ikke til', await etterpa.apen, false);
        sjekk('kanalene er der fortsatt', (await intercomRepo.hentKanaler(A.tenantId)).length, 3);
        const liveAv = await medlem.hent(`${A.B}/live/${mote}`);
        sjekk('...og live-visningen er uten intercom, med mikrofonen stengt', [liveAv.status, liveAv.tekst.includes('id="live-intercom"'), liveAv.headers.get('permissions-policy').includes('microphone=()')], [200, false, true]);
    } finally {
        for (const k of klienter) k.lukk();
        await server.stopp();
        await ryddBort();
        await pool.end();
    }
    process.exitCode = oppsummer();
}

main().catch(async (feil) => {
    console.error(feil);
    process.exit(1);
});
