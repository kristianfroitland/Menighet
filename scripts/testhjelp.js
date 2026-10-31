/**
 * Felles for testpakkene som starter sin egen server (v1.62): telling av sjekker,
 * en bitteliten HTTP-klient med informasjonskapsler, og oppstart/stopp av serveren.
 * Brukt av test-redigering. (test-sikkerhet og test-crawl har fortsatt egne kopier.)
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');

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
            const kropp = skjema ? data : new URLSearchParams(data).toString();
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
 */
async function startServer(env = {}) {
    const port = await ledigPort();
    const basis = `http://127.0.0.1:${port}`;
    const logg = process.env.TEST_SERVERLOGG;
    const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
        env: Object.assign({}, process.env, { PORT: String(port), FEILLOGG_FLUSH_MS: '100' }, env),
        stdio: logg ? ['ignore', fs.openSync(logg, 'w'), fs.openSync(logg, 'a')] : 'ignore',
    });
    if (!(await ventPaaServer(basis))) {
        server.kill();
        throw new Error('serveren startet ikke innen tidsfristen');
    }
    return {
        basis,
        port,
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

module.exports = { lagTeller, lagOkt, folg, csrfFra, ledigPort, ventPaaServer, startServer };
