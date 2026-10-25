#!/usr/bin/env node
/**
 * Regresjonstest for klienten mot Nodedash sitt API for egne domener
 * (src/nodedash.js), mot en falsk Nodedash på en lokal port. Ingen database.
 *
 * Ruten for eget domene (src/routes/adminUrl.js) oversetter feilene etter
 * statuskoden (422 = DNS peker ikke hit, 429 = for mange endringer, 403 = et
 * domene appen ikke har lagt til selv), så den må komme fram uendret.
 */
const http = require('http');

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

const NOKKEL = 'a'.repeat(64);
const domener = [];
const kall = [];
const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
        kall.push(`${req.method} ${req.url}`);
        const svar = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
        if (req.headers.authorization !== `Bearer ${NOKKEL}`) return svar(401, { error: 'Ugyldig nøkkel' });
        if (req.method === 'GET' && req.url === '/api/self/domains') return svar(200, { domains: domener });
        if (req.method === 'POST' && req.url === '/api/self/domains') {
            const { domain } = JSON.parse(body);
            if (domain === 'feil-dns.no') return svar(422, { error: 'feil-dns.no peker til 203.0.113.9, ikke hit' });
            if (domain === 'mange.no') return svar(429, { error: 'For mange endringer i dag' });
            domener.push({ domain, ssl: false });
            return svar(200, { domains: domener, job: { id: 'j1' } });
        }
        const m = /^\/api\/self\/domains\/(.+)$/.exec(req.url);
        if (req.method === 'DELETE' && m) {
            const d = decodeURIComponent(m[1]);
            const i = domener.findIndex((x) => x.domain === d);
            if (i < 0) return svar(403, { error: 'Appen kan bare fjerne domener den har lagt til selv' });
            domener.splice(i, 1);
            return svar(200, { domains: domener });
        }
        svar(404, { error: 'ukjent' });
    });
});

(async () => {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    process.env.NODEDASH_URL = `http://127.0.0.1:${server.address().port}/`;
    process.env.NODEDASH_DOMAINS_TOKEN = NOKKEL;
    const nodedash = require('../src/nodedash');

    console.log('Nodedash-klienten');
    sjekk('konfigurert fra miljøet (skråstrek på slutten tåles)', nodedash.erKonfigurert(), true);
    sjekk('tom liste først', (await nodedash.status()).domains, []);
    await nodedash.leggTil('kalender.kirke.no');
    sjekk('domenet er lagt til', (await nodedash.status()).domains, [{ domain: 'kalender.kirke.no', ssl: false }]);
    const status = async (fn) => fn().then(() => 'ok', (e) => e.status);
    sjekk('DNS som ikke peker hit gir 422', await status(() => nodedash.leggTil('feil-dns.no')), 422);
    sjekk('for mange endringer gir 429', await status(() => nodedash.leggTil('mange.no')), 429);
    sjekk('et domene appen ikke la til gir 403', await status(() => nodedash.fjern('moteplan.annen.no')), 403);
    await nodedash.fjern('kalender.kirke.no');
    sjekk('domenet er fjernet', (await nodedash.status()).domains, []);
    sjekk('kallene gikk til /api/self', kall.every((k) => / \/api\/self\/domains/.test(k)), true);

    process.env.NODEDASH_DOMAINS_TOKEN = 'b'.repeat(64);
    delete require.cache[require.resolve('../src/config')];
    delete require.cache[require.resolve('../src/nodedash')];
    sjekk('feil nøkkel gir 401', await status(() => require('../src/nodedash').status()), 401);

    server.close();
    if (!feil) {
        console.log(`\nAlle ${kjort} sjekker gikk gjennom.`);
    } else {
        console.error(`${feil} av ${kjort} sjekker FEILET.`);
        process.exit(1);
    }
})().catch((e) => {
    console.error('Uventet feil:', e);
    process.exit(1);
});
