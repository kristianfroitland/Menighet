/**
 * Felles for testpakkene som starter sin egen server (v1.62): telling av sjekker,
 * en bitteliten HTTP-klient med informasjonskapsler, og oppstart/stopp av serveren.
 * Brukt av test-redigering. (test-sikkerhet og test-crawl har fortsatt egne kopier.)
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');
const zlib = require('zlib');
const os = require('os');

/** sjekk/sjekkSant/overskrift og oppsummeringen til slutt, som i de andre pakkene. */
function lagTeller() {
    let bestatt = 0;
    const feilet = [];
    return {
        sjekk(beskrivelse, faktisk, forventet) {
            const a = JSON.stringify(faktisk);
            const b = JSON.stringify(forventet);
            if (a === b) bestatt++;
            else feilet.push(`${beskrivelse}\n      forventet: ${b}\n      fikk:      ${a}`);
        },
        sjekkSant(beskrivelse, verdi) {
            this.sjekk(beskrivelse, Boolean(verdi), true);
        },
        overskrift(tekst) {
            console.log('\n' + tekst);
        },
        feil(tekst) {
            feilet.push(tekst);
        },
        /** Skriver resultatet og gir avslutningskoden. */
        oppsummer() {
            if (feilet.length === 0) {
                console.log(`\nAlle ${bestatt} sjekker gikk gjennom.`);
                return 0;
            }
            console.log(`\n${bestatt} gikk gjennom, ${feilet.length} FEILET:\n`);
            for (const f of feilet) console.log('  ✗ ' + f + '\n');
            return 1;
        },
    };
}

/** En nettleserøkt: husker informasjonskapsler, følger aldri omdirigeringer selv. */
/**
 * Et skjema slik nettleseren sender det: en liste blir det samme feltet én gang per verdi (avkrysningsbokser).
 * `new URLSearchParams({ a: ['x', 'y'] })` gjør den om til «a=x,y», som ingen nettleser sender (v1.72).
 */
function tilSkjemaKropp(data) {
    // Ferdige felter (URLSearchParams, eller en liste med par) sendes som de er.
    if (data instanceof URLSearchParams || Array.isArray(data)) return new URLSearchParams(data).toString();
    const felter = new URLSearchParams();
    for (const [navn, verdi] of Object.entries(data || {})) {
        if (Array.isArray(verdi)) verdi.forEach((v) => felter.append(navn, v));
        else felter.append(navn, verdi);
    }
    return felter.toString();
}

function lagOkt(basis) {
    const kaker = new Map();
    return {
        basis,
        async hent(sti, valg = {}) {
            const headere = Object.assign({}, valg.headers);
            if (kaker.size > 0) headere.cookie = [...kaker].map(([k, v]) => `${k}=${v}`).join('; ');
            const svar = await fetch(basis + sti, { method: valg.method || 'GET', headers: headere, body: valg.body, redirect: 'manual' });
            for (const satt of svar.headers.getSetCookie ? svar.headers.getSetCookie() : []) {
                const [par] = satt.split(';');
                const skille = par.indexOf('=');
                kaker.set(par.slice(0, skille), par.slice(skille + 1));
            }
            const data = valg.binaer ? Buffer.from(await svar.arrayBuffer()) : null;
            const tekst = data ? data.toString('latin1') : await svar.text();
            return { status: svar.status, headers: svar.headers, tekst, data, sted: svar.headers.get('location') };
        },
        async post(sti, data, valg = {}) {
            const skjema = data instanceof FormData;
            const kropp = skjema ? data : tilSkjemaKropp(data);
            const headere = skjema ? {} : { 'Content-Type': 'application/x-www-form-urlencoded' };
            return this.hent(sti, { method: 'POST', body: kropp, headers: Object.assign(headere, valg.headers) });
        },
    };
}

/** Følger omdirigeringene på samme server. Gir siste svar, med adressen det kom fra i `endelig`. */
async function folg(okt, sti) {
    let endelig = sti;
    let r = await okt.hent(endelig);
    for (let hopp = 0; hopp < 5 && r.status >= 300 && r.status < 400 && r.sted; hopp++) {
        const neste = new URL(r.sted, okt.basis + endelig);
        if (neste.origin !== okt.basis) break;
        endelig = neste.pathname + neste.search;
        r = await okt.hent(endelig);
    }
    return Object.assign(r, { endelig });
}

/** csrf-tokenet fra et skjema på siden. */
function csrfFra(html) {
    const m = html.match(/name="csrf" value="([a-f0-9]+)"/);
    return m ? m[1] : null;
}

async function ledigPort() {
    return new Promise((ok) => {
        const s = net.createServer();
        s.listen(0, () => {
            const p = s.address().port;
            s.close(() => ok(p));
        });
    });
}

async function ventPaaServer(basis, forsok = 60) {
    for (let i = 0; i < forsok; i++) {
        try {
            const r = await fetch(basis + '/healthz', { redirect: 'manual' });
            if (r.status) return true;
        } catch { /* ikke oppe ennå */ }
        await new Promise((r) => setTimeout(r, 250));
    }
    return false;
}

/**
 * Starter server.js på en ledig port med `env` i tillegg til prosessens eget miljø.
 * TEST_SERVERLOGG=fil.log tar vare på serverens utdata (ellers kastes de).
 * `forhand`: filer serveren laster med `node --require` før server.js, for noe bare én test trenger inne i serveren
 * (test-sangkilder legger til sin egen sangkilde med scripts/sangkilde-prove.js).
 */
async function startServer(env = {}, { forhand = [] } = {}) {
    const port = await ledigPort();
    const basis = `http://127.0.0.1:${port}`;
    const logg = process.env.TEST_SERVERLOGG;
    const server = spawn(process.execPath, [...forhand.flatMap((fil) => ['--require', fil]), path.join(__dirname, '..', 'server.js')], {
        // LYS_UTGAVER_URL tom (v1.100): en test skal aldri hente utgavene av Lys fra lys.wlg.no, med mindre den peker til sin egen.
        // SANGKATALOG_HENTING=av (v1.105): en test skal aldri hente fra lovsang.no (sidene virker, katalogen fylles ikke).
        env: Object.assign({}, process.env, { PORT: String(port), FEILLOGG_FLUSH_MS: '100', LYS_UTGAVER_URL: '', SANGKATALOG_HENTING: 'av' }, env),
        stdio: logg ? ['ignore', fs.openSync(logg, 'w'), fs.openSync(logg, 'a')] : 'ignore',
    });
    if (!(await ventPaaServer(basis))) {
        server.kill();
        throw new Error('serveren startet ikke innen tidsfristen');
    }
    return {
        basis,
        port,
        // Selve prosessen, for en test som må drepe den hardt (test-prosesser).
        prosess: server,
        async stopp() {
            if (server.exitCode !== null) return;
            const ferdig = new Promise((r) => {
                server.once('exit', r);
                setTimeout(r, 3000);
            });
            server.kill();
            await ferdig;
        },
    };
}

/**
 * En egen mappe med personvernerklæringen, vilkårene og databehandleravtalen til testene (v1.90, src/juss.js),
 * så de ikke avhenger av hva som er publisert i juss/. Serveren får mappa i JUSS_MAPPE. `sett` skriver ett
 * dokument på nytt, og koden leser fila igjen når den endres (hver skriving gir en annen lengde).
 */
function lagJussMappe() {
    const mappe = fs.mkdtempSync(path.join(os.tmpdir(), 'zz-juss-'));
    const TITLER = {
        nb: { personvern: 'Personvernerklæring (test)', vilkar: 'Vilkår (test)', databehandleravtale: 'Databehandleravtale (test)' },
        en: { personvern: 'Privacy policy (test)', vilkar: 'Terms (test)', databehandleravtale: 'Data processing agreement (test)' },
    };
    let teller = 0;
    const sett = (nokkel, sprak, { status = 'publisert', dato = '2026-01-01', versjon = '1.0', tekst = null } = {}) => {
        fs.mkdirSync(path.join(mappe, sprak), { recursive: true });
        const kropp = tekst !== null ? tekst
            : `Innledning for ${nokkel} (${sprak}).\n\n## Første del\n\n- et punkt\n- et punkt til\n\n## Andre del\n\n| Hva | Hvor |\n|---|---|\n| Servere | Norge |\n\n## Tredje del\n\nSlutt.\n`;
        teller += 1;
        fs.writeFileSync(path.join(mappe, sprak, `${nokkel}.md`),
            `---\ntittel: ${TITLER[sprak][nokkel]}\nversjon: ${versjon}\ngjelder-fra: ${dato}\nstatus: ${status}\n---\n\n${kropp}\n${'.'.repeat(teller)}\n`);
    };
    const alle = (valg) => {
        for (const sprak of ['nb', 'en']) for (const nokkel of ['personvern', 'vilkar', 'databehandleravtale']) sett(nokkel, sprak, valg);
    };
    alle();
    return {
        mappe,
        TITLER,
        sett,
        alle,
        fjern() {
            // Bare testens egen mappe: laget over, i systemets mappe for midlertidige filer.
            if (mappe.startsWith(os.tmpdir()) && path.basename(mappe).startsWith('zz-juss-')) fs.rmSync(mappe, { recursive: true, force: true });
        },
    };
}

/**
 * Tekstlinjene i en PDF fra pdfkit, i tegnerekkefølge: pakker ut sidene og leser strengene med
 * fontens ToUnicode-tabell (v1.66.1), som er det kopiering og søk i PDF-en også bruker. Tegnet
 * fonten mangler, leses som \0. En font uten tabell (pdfkits Helvetica) leses som latin1.
 * Strømmene avgrenses nøyaktig slik pdfkit skriver dem: en komprimert strøm kan slutte på byten
 * \r, og `\r?\nendstream` spiste den, så omtrent hver 256. PDF leste tomt.
 */
function pdfLinjer(pdf) {
    const kilde = pdf.toString('latin1');
    const strom = (id) => {
        const m = new RegExp(`(?:^|\\s)${id} 0 obj[\\s\\S]*?stream\\n([\\s\\S]*?)\\nendstream`).exec(kilde);
        return zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
    };
    const tabeller = new Map();
    for (const [, navn, id] of kilde.matchAll(/\/(F\d+) (\d+) 0 R/g)) {
        const font = new RegExp(`(?:^|\\s)${id} 0 obj([\\s\\S]*?)endobj`).exec(kilde);
        const tabell = font && /\/ToUnicode (\d+) 0 R/.exec(font[1]);
        if (!tabell) continue;
        const koder = [];
        for (const [, start, liste] of strom(tabell[1]).matchAll(/<([0-9a-f]+)> <[0-9a-f]+> \[([^\]]*)\]/gi)) {
            [...liste.matchAll(/<([0-9a-f ]*)>/gi)].forEach((v, i) => {
                koder[parseInt(start, 16) + i] = String.fromCharCode(...v[1].split(' ').map((h) => parseInt(h, 16)));
            });
        }
        tabeller.set(navn, koder);
    }
    const linjer = [];
    for (const m of kilde.matchAll(/stream\n([\s\S]*?)\nendstream/g)) {
        let innhold;
        // Et JPEG-bilde er ikke pakket med zlib, og har ingen tekst.
        try { innhold = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1'); } catch { continue; }
        let koder = null;
        for (const biten of innhold.matchAll(/\/(F\d+) [\d.]+ Tf|\[([^\]]*)\]\s*TJ/g)) {
            if (biten[1]) { koder = tabeller.get(biten[1]) || null; continue; }
            linjer.push([...biten[2].matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => (koder
                ? h[1].match(/.{4}/g).map((kode) => koder[parseInt(kode, 16)]).join('')
                : Buffer.from(h[1], 'hex').toString('latin1'))).join(''));
        }
    }
    return linjer;
}

/**
 * En PNG bygd for hånd, med riktige kontrollsummer, så nettlesere også viser den. Standard er 4×2 piksler
 * med gjennomsiktighet (fargetype 6), den typen pdfkit må pakke ut selv. `filter` og `idat` lager ødelagte
 * filer med riktig filhode, `flettet` en flettet en.
 */
function lagPng({ bredde = 4, hoyde = 2, farge = 6, filter = 0, idat = null, flettet = 0 } = {}) {
    const kanaler = { 0: 1, 2: 3, 4: 2, 6: 4 }[farge];
    const crc = (buf) => {
        let c = 0xffffffff;
        for (const b of buf) {
            c ^= b;
            for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
        }
        return (c ^ 0xffffffff) >>> 0;
    };
    const blokk = (navn, data) => {
        const lengde = Buffer.alloc(4);
        lengde.writeUInt32BE(data.length);
        const innhold = Buffer.concat([Buffer.from(navn, 'latin1'), data]);
        const sum = Buffer.alloc(4);
        sum.writeUInt32BE(crc(innhold));
        return Buffer.concat([lengde, innhold, sum]);
    };
    const hode = Buffer.alloc(13);
    hode.writeUInt32BE(bredde, 0);
    hode.writeUInt32BE(hoyde, 4);
    hode[8] = 8;
    hode[9] = farge;
    hode[12] = flettet;
    const linje = Buffer.alloc(1 + bredde * kanaler, 0x60);
    linje[0] = filter;
    const piksler = Buffer.concat(Array.from({ length: hoyde }, () => linje));
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        blokk('IHDR', hode), blokk('IDAT', idat || zlib.deflateSync(piksler)), blokk('IEND', Buffer.alloc(0)),
    ]);
}

// Minste gyldige JPEG (1×1), nok til at pdfkit kan bygge den inn.
const JPEG = Buffer.from('FFD8FFDB00430003020202020203020202030303030406040404040408060605060908' +
    '0A0A090809090A0C0F0C0A0B0E0B09090D110D0E0F101011100A0C12131210130F101010' +
    'FFC9000B080001000101011100FFCC000600101005FFDA0008010100003F00D2CF20FFD9', 'hex');

module.exports = { lagTeller, lagOkt, folg, csrfFra, ledigPort, ventPaaServer, startServer, lagJussMappe, pdfLinjer, lagPng, JPEG };
