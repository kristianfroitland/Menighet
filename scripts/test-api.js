/**
 * API-et for Stream Deck / Bitfocus Companion (v1.77, src/routes/api.js) og nøkkelen under Min konto.
 *
 * Egen server og egne organisasjoner (`zz-api-`). Sjekker at nøkkelen er eneste vei inn (ikke økten), at den bare gjelder
 * sin egen organisasjon og person, at rolle og status leses hver gang, knappene og statusen, bare én styrer, øvelsen,
 * modulen og demoen, og takstgrensen (til slutt, for den stenger IP-en i et minutt).
 *
 *   npm run test-api
 */
require('dotenv').config();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const meetingsRepo = require('../src/repos/meetings');
const styringRepo = require('../src/repos/styring');
const { iDag } = require('../src/helpers');
const nb = require('../locales/nb.json');
const juss = require('../src/juss');
const { lagTeller, lagOkt, csrfFra, startServer } = require('./testhjelp');

const PREFIKS = 'zz-api-';
const PASSORD = 'Testpassord123!';
const teller = lagTeller();
const sjekk = teller.sjekk.bind(teller);
const { overskrift, feil, oppsummer } = teller;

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

function leggTilDager(dato, n) {
    const d = new Date(`${dato}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}

async function lagOrganisasjon(navn, personer) {
    const slug = `${PREFIKS}${navn}-${crypto.randomBytes(3).toString('hex')}`;
    const tenantId = await tenantsRepo.opprett({ slug, navn: `Zz Api ${navn}`, kalenderDomene: 'test.local', opprettetAv: null });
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

async function main() {
    const ryddet = await ryddBort();
    if (ryddet) console.log(`(ryddet bort ${ryddet} gammel testorganisasjon(er))`);
    const A = await lagOrganisasjon('a', [['admin', 'admin'], ['ansatt', 'ansatt'], ['moteleder', 'moteleder'], ['medlem', 'member']]);
    const Bo = await lagOrganisasjon('b', [['admin', 'admin']]);
    const idag = iDag();
    const mote = await meetingsRepo.opprett(A.tenantId, { dato: idag, tid: '00:01', tittel: 'Julecountry', notat: '' });
    for (const [tittel, varighetMin] of [['Velkommen', 5], ['Sang', 10], ['Tale', null]]) await meetingsRepo.leggTilPunkt(A.tenantId, mote, { tittel, type: 'annet', varighetMin });
    await meetingsRepo.settOvelse(A.tenantId, mote, { dato: idag, tid: '00:00' });
    await meetingsRepo.leggTilPunkt(A.tenantId, mote, { tittel: 'Lydsjekk', type: 'annet', varighetMin: 20, erOvelse: true });
    const imorgen = await meetingsRepo.opprett(A.tenantId, { dato: leggTilDager(idag, 1), tid: '11:00', tittel: 'I morgen', notat: '' });
    await meetingsRepo.leggTilPunkt(A.tenantId, imorgen, { tittel: 'Neste dag', type: 'annet', varighetMin: 5 });
    const moteB = await meetingsRepo.opprett(Bo.tenantId, { dato: idag, tid: '11:00', tittel: 'Annen menighet', notat: '' });
    const [p1, p2, p3] = (await meetingsRepo.finn(A.tenantId, mote)).kjoreplan.map((p) => p.id);
    const tilstand = async () => (await pool.query('SELECT aktivt_punkt_id AS punkt, live_ovelse AS ovelse FROM meetings WHERE id = ?', [mote]))[0][0];

    const server = await startServer({ SMTP2GO_API_KEY: '' });
    const { basis } = server;
    console.log(`(starter egen server på ${basis})`);
    const api = async (org, sti, { nokkel, metode = 'GET', iAdressen = false } = {}) => {
        const adresse = `${basis}${org.B}/api/v1/${sti}${iAdressen && nokkel ? (sti.includes('?') ? '&' : '?') + 'nokkel=' + nokkel : ''}`;
        const svar = await fetch(adresse, { method: metode, headers: nokkel && !iAdressen ? { Authorization: `Bearer ${nokkel}` } : {}, redirect: 'manual' });
        const tekst = await svar.text();
        let json = null;
        try { json = JSON.parse(tekst); } catch (e) { /* ikke JSON */ }
        return { status: svar.status, json, cache: svar.headers.get('cache-control') };
    };
    try {
        overskrift('Nøkkelen under Min konto');
        const admin = await loggInn(basis, A, 'admin');
        let side = await admin.hent(A.B + '/min-konto');
        const csrf = csrfFra(side.tekst);
        sjekk('admin ser Stream Deck og Companion, med adressen til API-et og en lenke til Stream Deck-delen av dokumentasjonen',
            [side.tekst.includes('id="companion"'), side.tekst.includes(`${A.B}/api/v1</code>`), /href="\/api-dokumentasjon#del-\d+" target="_blank"/.test(side.tekst)], [true, true, true]);
        const medlem = await loggInn(basis, A, 'medlem');
        sjekk('et medlem ser det ikke', (await medlem.hent(A.B + '/min-konto')).tekst.includes('id="companion"'), false);
        const medlemCsrf = csrfFra((await medlem.hent(A.B + '/min-konto')).tekst);
        const medlemSvar = await medlem.post(A.B + '/min-konto/api-nokkel', { csrf: medlemCsrf });
        await admin.post(A.B + '/min-konto/api-nokkel', { csrf: 'feil' });
        const hashFor = async (id) => (await pool.query('SELECT api_nokkel_hash AS h FROM users WHERE id = ?', [id]))[0][0].h;
        sjekk('et medlem får ikke lage en nøkkel, og uten CSRF lages ingen', [medlemSvar.status, await hashFor(A.medlem), await hashFor(A.admin)], [403, null, null]);
        side = await admin.post(A.B + '/min-konto/api-nokkel', { csrf });
        const nokkel = (side.tekst.match(/id="api-nokkel" value="([a-f0-9]{64})"/) || [])[1];
        sjekk('nøkkelen vises én gang, og bare hashen lagres',
            [!!nokkel, await hashFor(A.admin) === crypto.createHash('sha256').update(nokkel || '').digest('hex'), side.headers.get('cache-control')],
            [true, true, 'no-store']);
        side = await admin.hent(A.B + '/min-konto');
        sjekk('...etterpå står bare når den ble laget', [side.tekst.includes(nokkel), side.tekst.includes(nb['companion.laget'].split('{')[0])], [false, true]);

        overskrift('Nøkkelen er eneste vei inn');
        let r = await api(A, 'live');
        sjekk('uten nøkkel: 401, og ingen hurtigbuffer', [r.status, r.json && r.json.feil, r.cache], [401, 'nokkel', 'no-store']);
        sjekk('en feil nøkkel og noe som ikke er en nøkkel: 401', [(await api(A, 'live', { nokkel: 'a'.repeat(64) })).status, (await api(A, 'live', { nokkel: 'abc' })).status], [401, 401]);
        const okt = await admin.hent(A.B + '/api/v1/live');
        sjekk('innlogget i nettleseren, men uten nøkkel: 401 (økten leses aldri)', okt.status, 401);
        sjekk('nøkkelen i headeren og i adressen virker', [(await api(A, 'live', { nokkel })).status, (await api(A, 'live', { nokkel, iAdressen: true })).status], [200, 200]);
        sjekk('nøkkelen gjelder bare sin egen organisasjon', (await api(Bo, 'live', { nokkel })).status, 401);
        r = await api(A, `live?mote=${moteB}`, { nokkel });
        sjekk('...og en annen organisasjons møte finnes ikke', [r.status, r.json && r.json.feil], [404, 'ingen-mote']);

        overskrift('Status og knapper');
        r = await api(A, 'live', { nokkel });
        sjekk('dagens møte velges, og ingenting går ennå', [r.json.mote.id, r.json.mote.tittel, r.json.del, r.json.punkt, r.json.antall, r.json.neste, r.json.igjen, r.json.kan_styre],
            [mote, 'Julecountry', 'mote', '', 3, 'Velkommen', '', true]);
        sjekk('«Ferdig ca.» er planen (00:01 + 15 min), og klokka er norsk tid', [r.json.ferdig_ca, /^\d\d:\d\d:\d\d$/.test(r.json.klokke)], ['00:16', true]);
        // Felttabellen i API-dokumentasjonen (v1.96) er nøyaktig feltene i svaret, på begge språk: et nytt felt må dokumenteres.
        const felterIDok = (sprak) => {
            const live = juss.les('api', sprak).html.split(/(?=<h2 )/).filter((b) => /^<h2 id="del-\d+">Stream Deck/.test(b)).join('');
            const tabell = (live.match(/<th scope="col">(?:Felt|Field)<\/th>[\s\S]*?<\/table>/) || [''])[0];
            return [...tabell.matchAll(/<tr><td><code>([a-z_]+)<\/code><\/td>/g)].map((x) => x[1]).sort();
        };
        const feltene = Object.keys(r.json).sort();
        sjekk('API-dokumentasjonens felttabell for Stream Deck er nøyaktig feltene i svaret, på begge språk',
            [felterIDok('nb'), felterIDok('en'), feltene.length >= 17, Object.keys(r.json.mote).sort()], [feltene, feltene, true, ['dato', 'id', 'tid', 'tittel']]);
        sjekk('ingenting går: «brukt» er tom', [r.json.brukt, r.json.brukt_sek, r.json.startet], ['', null, null]);
        r = await api(A, 'live/neste', { nokkel, metode: 'POST' });
        sjekk('«neste» starter det første punktet, og svaret er den nye statusen',
            [r.status, r.json.punkt, r.json.nr, r.json.neste, r.json.igjen_sek > 290 && r.json.igjen_sek <= 300, /^[45]:\d\d$/.test(r.json.igjen), (await tilstand()).punkt],
            [200, 'Velkommen', 1, 'Sang', true, true, p1]);
        sjekk('...og «brukt» er hvor lenge punktet har gått', [r.json.brukt_sek >= 0 && r.json.brukt_sek <= 5, /^0:0\d$/.test(r.json.brukt), typeof r.json.startet], [true, true, 'string']);
        await pool.query('UPDATE meetings SET aktivt_punkt_startet_at = aktivt_punkt_startet_at - INTERVAL 125 SECOND WHERE id = ?', [mote]);
        r = await api(A, 'live', { nokkel });
        sjekk('...også etter to minutter, og «igjen» går ned like mye', [r.json.brukt_sek >= 125 && r.json.brukt_sek <= 130, /^2:0\d$/.test(r.json.brukt), Math.abs(r.json.igjen_sek + r.json.brukt_sek - 300) <= 1], [true, true, true]);
        await pool.query('UPDATE meetings SET aktivt_punkt_startet_at = aktivt_punkt_startet_at + INTERVAL 125 SECOND WHERE id = ?', [mote]);
        r = await api(A, 'live/tid?endring=1', { nokkel, metode: 'POST' });
        sjekk('«+1» gir punktet som går ett minutt mer', [r.status, (await meetingsRepo.finn(A.tenantId, mote)).kjoreplan[0].varighetMin, r.json.igjen_sek > 350], [200, 6, true]);
        sjekk('...andre tall avvises', [(await api(A, 'live/tid?endring=3', { nokkel, metode: 'POST' })).status, (await meetingsRepo.finn(A.tenantId, mote)).kjoreplan[0].varighetMin], [400, 6]);
        await api(A, 'live/forrige', { nokkel, metode: 'POST' });
        sjekk('«forrige» på det første punktet blir stående', (await tilstand()).punkt, p1);
        await api(A, 'live/neste', { nokkel, metode: 'POST' });
        r = await api(A, 'live/neste', { nokkel, metode: 'POST' });
        sjekk('et punkt uten varighet: ingen tid igjen, men neste er tomt på det siste', [r.json.punkt, r.json.igjen, r.json.igjen_sek, r.json.neste], ['Tale', '', null, '']);
        r = await api(A, 'live/stopp', { nokkel, metode: 'POST' });
        sjekk('«stopp»', [r.json.punkt, (await tilstand()).punkt], ['', null]);
        sjekk('en ukjent knapp og en ukjent adresse', [(await api(A, 'live/hopp', { nokkel, metode: 'POST' })).status, (await api(A, 'noe-annet', { nokkel })).json.feil], [400, 'finnes-ikke']);
        sjekk('GET på en knapp gjør ingenting', [(await api(A, 'live/neste', { nokkel })).status, (await tilstand()).punkt], [404, null]);

        overskrift('OBS-kilden');
        const obs = async (sti, n = nokkel) => {
            const svar = await fetch(`${basis}${A.B}/api/v1/obs${sti}${n ? (sti.includes('?') ? '&' : '?') + 'nokkel=' + n : ''}`, { redirect: 'manual' });
            return { status: svar.status, tekst: await svar.text(), type: svar.headers.get('content-type') || '', cache: svar.headers.get('cache-control'), csp: svar.headers.get('content-security-policy') || '' };
        };
        r = await obs('', null);
        sjekk('uten nøkkel: 401', r.status, 401);
        r = await obs('');
        const nonce = (r.csp.match(/'nonce-([^']+)'/) || [])[1];
        sjekk('med nøkkelen: en side med skript bare med engangskoden, uten hurtigbuffer, som henter statusen',
            [r.status, /text\/html/.test(r.type), r.cache, !!nonce && r.tekst.includes(`<script nonce="${nonce}">`), r.tekst.includes(`"${A.B}/api/v1/live"`)], [200, true, 'no-store', true, true]);
        sjekk('...standard er punktet og tiden, nederst',
            [/id="obs-punkt"(?! hidden)/.test(r.tekst), /id="obs-tid"(?! hidden)/.test(r.tekst), /id="obs-neste" hidden/.test(r.tekst), /id="obs-klokke" hidden/.test(r.tekst), r.tekst.includes('class="obs nede borte"')],
            [true, true, true, true, true]);
        r = await obs('?vis=neste,<script>,klokke&plass=oppe');
        sjekk('?vis= er en hviteliste, og ?plass=oppe flytter feltet opp',
            [/id="obs-punkt" hidden/.test(r.tekst), /id="obs-neste"(?! hidden)/.test(r.tekst), /id="obs-klokke"(?! hidden)/.test(r.tekst), r.tekst.includes('<script>,'), r.tekst.includes('class="obs oppe borte"')],
            [true, true, true, false, true]);
        sjekk('?mote= følger med bare som et tall', [(await obs(`?mote=${imorgen}`)).tekst.includes(`/api/v1/live?mote=${imorgen}"`), (await obs('?mote=1%22%3E')).tekst.includes('live?mote=')], [true, false]);
        await pool.query("UPDATE users SET sprak = 'en' WHERE id = ?", [A.admin]);
        sjekk('på språket til den som eier nøkkelen', (await obs('')).tekst.includes('<title>Showflow in OBS</title>'), true);
        await pool.query("UPDATE users SET sprak = NULL WHERE id = ?", [A.admin]);

        overskrift('Øvelsen');
        await meetingsRepo.settLiveDel(A.tenantId, mote, true);
        r = await api(A, 'live/neste', { nokkel, metode: 'POST' });
        sjekk('når øvelsen kjøres, går knappene i den, og møtet kommer som «neste» etter det siste punktet',
            [r.json.del, r.json.punkt, r.json.antall, r.json.neste], ['ovelse', 'Lydsjekk', 1, 'Velkommen']);
        r = await api(A, 'live/neste', { nokkel, metode: 'POST' });
        sjekk('...og «neste» på det siste går rett over til møtet', [r.json.del, r.json.punkt, await tilstand()], ['mote', 'Velkommen', { punkt: p1, ovelse: 0 }]);
        await api(A, 'live/stopp', { nokkel, metode: 'POST' });

        overskrift('Valg av møte');
        r = await api(A, `live?mote=${imorgen}`, { nokkel });
        sjekk('?mote= velger et annet møte i organisasjonen', [r.status, r.json.mote.tittel], [200, 'I morgen']);
        const rare = [];
        for (const q of [`mote=${imorgen}&mote=${mote}`, 'mote=abc', 'mote=0', `mote=${imorgen}.5`, 'mote=']) rare.push(await api(A, `live?${q}`, { nokkel }));
        sjekk('...bare som et tall: en liste, tekst, null og desimaltall gir «ingen-mote», ikke 500 (v1.96)',
            rare.map((x) => `${x.status} ${x.json && x.json.feil}`), rare.map(() => '404 ingen-mote'));
        const rarKnapp = await api(A, `live/neste?mote=${imorgen}&mote=${mote}`, { nokkel, metode: 'POST' });
        sjekk('...også på knappene, og ingenting endres', [rarKnapp.status, rarKnapp.json && rarKnapp.json.feil, (await tilstand()).punkt], [404, 'ingen-mote', null]);
        await meetingsRepo.settAktivtPunkt(A.tenantId, imorgen, (await meetingsRepo.finn(A.tenantId, imorgen)).kjoreplan[0].id);
        sjekk('et møte i morgen der noe går, velges ikke uten ?mote=', (await api(A, 'live', { nokkel })).json.mote.id, mote);
        await meetingsRepo.settAktivtPunkt(A.tenantId, imorgen, null);

        overskrift('Bare én styrer');
        await pool.query('UPDATE mote_styring SET sist_sett = NOW() - INTERVAL 10 MINUTE WHERE meeting_id = ?', [mote]);
        await styringRepo.puls(A.tenantId, mote, A.moteleder);
        r = await api(A, 'live/neste', { nokkel, metode: 'POST' });
        sjekk('styrer en annen, avvises knappen med navnet, og ingenting endres', [r.status, r.json.feil, r.json.styrer, (await tilstand()).punkt], [409, 'annen-styrer', 'Moteleder', null]);
        r = await api(A, 'live', { nokkel });
        sjekk('...og statusen sier hvem som styrer', [r.json.styrer, r.json.kan_styre], ['Moteleder', false]);
        await pool.query('UPDATE mote_styring SET sist_sett = NOW() - INTERVAL 10 MINUTE WHERE meeting_id = ?', [mote]);
        sjekk('når den andre er borte, virker knappen igjen', (await api(A, 'live/neste', { nokkel, metode: 'POST' })).json.punkt, 'Velkommen');
        await api(A, 'live/stopp', { nokkel, metode: 'POST' });

        overskrift('Rolle og status leses hver gang');
        await pool.query("UPDATE users SET rolle = 'member' WHERE id = ?", [A.admin]);
        r = await api(A, 'live', { nokkel });
        sjekk('nedgradert til medlem: 403 med én gang', [r.status, r.json.feil], [403, 'tilgang']);
        await pool.query("UPDATE users SET rolle = 'admin', status = 'disabled' WHERE id = ?", [A.admin]);
        sjekk('deaktivert: 401', (await api(A, 'live', { nokkel })).status, 401);
        await pool.query("UPDATE users SET status = 'active' WHERE id = ?", [A.admin]);
        sjekk('aktiv igjen: virker', (await api(A, 'live', { nokkel })).status, 200);
        const sistBrukt = (await pool.query('SELECT api_nokkel_brukt AS b FROM users WHERE id = ?', [A.admin]))[0][0].b;
        sjekk('«sist brukt» er satt', !!sistBrukt, true);

        overskrift('Modul og demo');
        await pool.query("INSERT INTO tenant_moduler_av (tenant_id, modul, niva) VALUES (?, 'kjoreplan', 'master')", [A.tenantId]);
        r = await api(A, 'live', { nokkel });
        const utenNokkel = await api(A, 'live/neste', { metode: 'POST' });
        sjekk('uten modulen Kjøreplan: 404 som JSON med koden «modul», også uten nøkkel (v1.96)',
            [r.status, r.json && r.json.feil, utenNokkel.status, utenNokkel.json && utenNokkel.json.feil, r.cache], [404, 'modul', 404, 'modul', 'no-store']);
        sjekk('...og Min konto viser det ikke', (await admin.hent(A.B + '/min-konto')).tekst.includes('id="companion"'), false);
        await pool.query('DELETE FROM tenant_moduler_av WHERE tenant_id = ?', [A.tenantId]);
        const bAdmin = await loggInn(basis, Bo, 'admin');
        const bCsrf = csrfFra((await bAdmin.hent(Bo.B + '/min-konto')).tekst);
        const bSide = await bAdmin.post(Bo.B + '/min-konto/api-nokkel', { csrf: bCsrf });
        const bNokkel = (bSide.tekst.match(/id="api-nokkel" value="([a-f0-9]{64})"/) || [])[1];
        await pool.query('UPDATE tenants SET demo_utloper = NOW() + INTERVAL 1 DAY WHERE id = ?', [Bo.tenantId]);
        sjekk('i en demo er API-et og nøkkelen stengt', [(await api(Bo, 'live', { nokkel: bNokkel })).status, (await bAdmin.post(Bo.B + '/min-konto/api-nokkel', { csrf: bCsrf })).status], [403, 403]);
        await pool.query('UPDATE tenants SET demo_utloper = NULL WHERE id = ?', [Bo.tenantId]);

        overskrift('En feil i API-et blir JSON (v1.96)');
        {
            // I denne prosessen, med den ekte ruteren og et datalag som kaster: serveren over kan ikke fås til å feile.
            const express = require('express');
            const ruter = require('../src/routes/api');
            const app = express();
            app.use((req, res, next) => { req.tenant = { id: A.tenantId, basePath: A.B, moduler: new Set(['kjoreplan', 'moter']) }; next(); });
            app.use('/api/v1', ruter);
            app.use((err, req, res, next) => { res.status(500).type('html').send('<html>feilside</html>'); }); // eslint-disable-line no-unused-vars
            const lytter = await new Promise((ok) => { const l = app.listen(0, '127.0.0.1', () => ok(l)); });
            const egen = `http://127.0.0.1:${lytter.address().port}/api/v1`;
            const ekteFinn = usersRepo.finnVedApiNokkel;
            const ekteFeil = console.error;
            const logget = [];
            try {
                console.error = (...a) => logget.push(a.map(String).join(' '));
                usersRepo.finnVedApiNokkel = async () => { throw new Error('databasen svarer ikke'); };
                const svar = await fetch(`${egen}/live`, { headers: { Authorization: `Bearer ${'b'.repeat(64)}` } });
                const json = await svar.json().catch(() => null);
                sjekk('kaster nøkkelsjekken: 500 som JSON med koden «intern», uten feilteksten, og feilen logges',
                    [svar.status, json && json.feil, JSON.stringify(json).includes('databasen'), logget.some((l) => l.includes('databasen svarer ikke'))], [500, 'intern', false, true]);
                usersRepo.finnVedApiNokkel = ekteFinn;
                const ekteFinnMote = meetingsRepo.finn;
                meetingsRepo.finn = async () => { throw new Error('møtet kunne ikke leses'); };
                const knapp = await fetch(`${egen}/live/neste?mote=1`, { method: 'POST', headers: { Authorization: `Bearer ${nokkel}` } });
                meetingsRepo.finn = ekteFinnMote;
                sjekk('...og det samme i en knapp', [knapp.status, ((await knapp.json().catch(() => null)) || {}).feil], [500, 'intern']);
            } finally {
                usersRepo.finnVedApiNokkel = ekteFinn;
                console.error = ekteFeil;
                await new Promise((ok) => lytter.close(ok));
            }
        }

        overskrift('Ny nøkkel og sletting');
        side = await admin.post(A.B + '/min-konto/api-nokkel', { csrf });
        const ny = (side.tekst.match(/id="api-nokkel" value="([a-f0-9]{64})"/) || [])[1];
        sjekk('en ny nøkkel virker, og den gamle slutter å virke', [!!ny && ny !== nokkel, (await api(A, 'live', { nokkel: ny })).status, (await api(A, 'live', { nokkel })).status], [true, 200, 401]);
        await admin.post(A.B + '/min-konto/api-nokkel/slett', { csrf: 'feil' });
        sjekk('sletting uten CSRF gjør ingenting', (await api(A, 'live', { nokkel: ny })).status, 200);
        await admin.post(A.B + '/min-konto/api-nokkel/slett', { csrf });
        sjekk('slettet: 401, og ingen hash igjen', [(await api(A, 'live', { nokkel: ny })).status, await hashFor(A.admin)], [401, null]);

        // ---------------------------------------------------------------
        overskrift('Integrasjoner (v1.91): siden og organisasjonens nøkler');
        // ---------------------------------------------------------------
        const INTG = A.B + '/admin-integrasjoner';
        const antallNokler = async (o) => Number((await pool.query('SELECT COUNT(*) AS n FROM api_nokler WHERE tenant_id = ?', [o.tenantId]))[0][0].n);
        side = await admin.hent(INTG);
        sjekk('admin ser siden, med API-adressen og lenken til dokumentasjonen',
            [side.status, side.tekst.includes(`${A.B}/api/v1</code>`), side.tekst.includes('href="/api-dokumentasjon"')], [200, true, true]);
        const ansatt = await loggInn(basis, A, 'ansatt');
        const ansattCsrf = csrfFra((await ansatt.hent(A.B + '/min-konto')).tekst);
        sjekk('ansatt og medlem får ikke siden, og en som ikke er innlogget sendes til innloggingen',
            [(await ansatt.hent(INTG)).status, (await medlem.hent(INTG)).status, (await lagOkt(basis).hent(INTG)).status], [403, 403, 302]);
        await ansatt.post(INTG + '/nokkel', { csrf: ansattCsrf, navn: 'Ansatt', omfang: 'moter' });
        await admin.post(INTG + '/nokkel', { navn: 'Uten CSRF', omfang: 'moter' });
        sjekk('ansatt eller uten CSRF: ingen nøkkel', await antallNokler(A), 0);
        sjekk('uten navn eller uten omfang: tilbake med en forklaring, og ingen nøkkel', [
            (await admin.post(INTG + '/nokkel', { csrf, navn: ' ', omfang: 'moter' })).sted, (await admin.post(INTG + '/nokkel', { csrf, navn: 'X', omfang: 'tull' })).sted, await antallNokler(A),
        ], [`${INTG}?feil=navn`, `${INTG}?feil=omfang`, 0]);
        side = await admin.post(INTG + '/nokkel', { csrf, navn: 'Planleggeren', omfang: ['moter', 'tull'] });
        const orgNokkel = (side.tekst.match(/id="ny-nokkel" value="(sfk_[A-Za-z0-9_-]{43})"/) || [])[1];
        const [[nokkelRad]] = await pool.query('SELECT nokkel_hash, prefiks, omfang, laget_av FROM api_nokler WHERE tenant_id = ?', [A.tenantId]);
        sjekk('nøkkelen vises én gang, bare hashen lagres, og bare kjente omfang', [
            !!orgNokkel, nokkelRad.nokkel_hash === crypto.createHash('sha256').update(orgNokkel || '').digest('hex'), nokkelRad.prefiks === (orgNokkel || '').slice(0, 12),
            nokkelRad.omfang, nokkelRad.laget_av === A.admin, side.headers.get('cache-control'),
        ], [true, true, true, 'moter', true, 'private, no-cache']);
        side = await admin.hent(INTG);
        sjekk('...etterpå står bare navnet og begynnelsen', [side.tekst.includes(orgNokkel), side.tekst.includes('Planleggeren'), side.tekst.includes(orgNokkel.slice(0, 12))], [false, true, true]);
        sjekk('...og det står i aktivitetsloggen', (await pool.query("SELECT COUNT(*) AS n FROM aktivitetslogg WHERE tenant_id = ? AND handling = 'integrasjon.nokkelLaget'", [A.tenantId]))[0][0].n, 1);

        // ---------------------------------------------------------------
        overskrift('Lese-API-et: nøkkelen, omfanget og organisasjonen');
        // ---------------------------------------------------------------
        r = await api(A, 'organisasjon', { nokkel: orgNokkel });
        sjekk('nøkkelen virker: organisasjonen og omfanget, uten hurtigbuffer',
            [r.status, r.json.organisasjon.slug, r.json.nokkel, r.cache], [200, A.slug, { navn: 'Planleggeren', omfang: ['moter'] }, 'no-store']);
        side = await admin.post(A.B + '/min-konto/api-nokkel', { csrf });
        const personlig = (side.tekst.match(/id="api-nokkel" value="([a-f0-9]{64})"/) || [])[1];
        sjekk('uten nøkkel, feil nøkkel, nøkkelen i adressen, en personlig nøkkel, eller økten: 401', [
            (await api(A, 'organisasjon')).status, (await api(A, 'organisasjon', { nokkel: 'sfk_' + 'a'.repeat(43) })).status,
            (await api(A, 'organisasjon', { nokkel: orgNokkel, iAdressen: true })).status, (await api(A, 'organisasjon', { nokkel: personlig })).status,
            (await admin.hent(A.B + '/api/v1/organisasjon')).status,
        ], [401, 401, 401, 401, 401]);
        sjekk('...og organisasjonens nøkkel virker ikke i Stream Deck-API-et', (await api(A, 'live', { nokkel: orgNokkel })).status, 401);
        sjekk('nøkkelen gjelder bare sin egen organisasjon', (await api(Bo, 'organisasjon', { nokkel: orgNokkel })).status, 401);
        sjekk('«sist brukt» er satt', !!(await pool.query('SELECT sist_brukt FROM api_nokler WHERE tenant_id = ?', [A.tenantId]))[0][0].sist_brukt, true);

        await pool.query('INSERT INTO staffing_roles (tenant_id, navn, rekkefolge) VALUES (?, ?, 1)', [A.tenantId, 'Lyd']);
        const lyd = (await pool.query("SELECT id FROM staffing_roles WHERE tenant_id = ? AND navn = 'Lyd'", [A.tenantId]))[0][0].id;
        await meetingsRepo.settTildelinger(A.tenantId, mote, [{ roleId: lyd, userId: A.medlem }]);
        r = await api(A, 'moter', { nokkel: orgNokkel });
        const iDagMote = r.json && r.json.moter.find((m) => m.id === mote);
        sjekk('møtene fra i dag og 90 dager fram, med feltene, og ikke en annen organisasjons',
            [r.status, r.json.fra, !!iDagMote, r.json.moter.some((m) => m.id === imorgen), r.json.moter.some((m) => m.id === moteB)], [200, idag, true, true, false]);
        sjekk('...møtet har tid, tittel, øvelse og om planen er publisert (uten BASE_URL ingen lenke)',
            iDagMote && [iDagMote.tid, iDagMote.tittel, iDagMote.ovelse, iDagMote.planPublisert, iDagMote.url],
            ['00:01', 'Julecountry', { dato: idag, tid: '00:00' }, true, null]);
        sjekk('perioden: bare gyldige datoer, til etter fra, og høyst 366 dager', [
            (await api(A, 'moter?fra=2026-02-30', { nokkel: orgNokkel })).json.feil, (await api(A, `moter?fra=${idag}&til=2020-01-01`, { nokkel: orgNokkel })).json.feil,
            (await api(A, 'moter?fra=2026-01-01&til=2027-06-01', { nokkel: orgNokkel })).status, (await api(A, `moter?fra=${idag}&til=${idag}`, { nokkel: orgNokkel })).json.moter.length,
        ], ['periode', 'periode', 400, 1]);
        r = await api(A, `moter/${mote}`, { nokkel: orgNokkel });
        const m = r.json && r.json.mote;
        // Varighetene er endret av Stream Deck-delen over (+1 minutt), så fasit regnes ut fra det som står i databasen nå.
        const [plan] = await pool.query('SELECT tittel, varighet_min FROM kjoreplan_items WHERE meeting_id = ? AND er_ovelse = FALSE ORDER BY rekkefolge', [mote]);
        let klokka = 1;
        const fasitPlan = plan.map((p) => {
            const rad = [p.tittel, `00:${String(klokka).padStart(2, '0')}`, p.varighet_min || null];
            klokka += p.varighet_min || 0;
            return rad;
        });
        sjekk('ett møte: kjøreplanen med klokkeslett, øvelsen og bemanningen med svar', m && [
            m.kjoreplan.map((p) => [p.tittel, p.start, p.varighetMin]), m.ovelse.punkter.map((p) => p.tittel),
            m.bemanning.find((b) => b.rolle.id === lyd).personer,
        ], [fasitPlan, ['Lydsjekk'], [{ id: A.medlem, navn: 'Medlem', svar: 'venter' }]]);
        sjekk('...ingen e-post, passord eller notater i svaret', /epost|passord|hash|svarNotat|chordpro/i.test(JSON.stringify(r.json)), false);
        sjekk('en annen organisasjons møte, og et som ikke finnes: 404',
            [(await api(A, `moter/${moteB}`, { nokkel: orgNokkel })).json.feil, (await api(A, 'moter/999999999', { nokkel: orgNokkel })).status], ['finnes-ikke', 404]);
        r = await api(A, 'roller', { nokkel: orgNokkel });
        sjekk('rollene', [r.status, r.json.roller.some((x) => x.id === lyd && x.navn === 'Lyd')], [200, true]);
        sjekk('uten omfanget: 403 for personer og sanger',
            [(await api(A, 'personer', { nokkel: orgNokkel })).json.feil, (await api(A, 'sanger', { nokkel: orgNokkel })).json.feil], ['omfang', 'omfang']);

        side = await admin.post(INTG + '/nokkel', { csrf, navn: 'Alt', omfang: ['personer', 'sanger'] });
        const altNokkel = (side.tekst.match(/id="ny-nokkel" value="(sfk_[A-Za-z0-9_-]{43})"/) || [])[1];
        await pool.query("UPDATE users SET telefon = '12345678', notat = 'Hemmelig merknad' WHERE id = ?", [A.medlem]);
        r = await api(A, 'personer', { nokkel: altNokkel });
        const medlemData = r.json && r.json.personer.find((p) => p.id === A.medlem);
        sjekk('personer: navn, e-post, telefon og tilgang, men ikke merknaden eller noe om passordet', [
            r.status, medlemData && medlemData.epost, medlemData && medlemData.telefon, medlemData && medlemData.tilgang,
            /Hemmelig merknad|passord|hash|totp/i.test(JSON.stringify(r.json)),
        ], [200, `medlem@${A.slug}.local`, '12345678', ['member'], false]);
        await pool.query("INSERT INTO sanger (tenant_id, tittel, artist, standard_toneart, chordpro_tekst) VALUES (?, 'Store Gud', 'Folketone', 'A', '[A]Opphavsrettslig tekst')", [A.tenantId]);
        r = await api(A, 'sanger', { nokkel: altNokkel });
        sjekk('sanger: tittel og toneart, men aldri teksten', [r.status, r.json.sanger.map((s) => [s.tittel, s.toneart]), JSON.stringify(r.json).includes('Opphavsrettslig')],
            [200, [['Store Gud', 'A']], false]);
        sjekk('...og møtene får den ikke lese', (await api(A, 'moter', { nokkel: altNokkel })).json.feil, 'omfang');

        await pool.query("INSERT INTO tenant_moduler_av (tenant_id, modul, niva) VALUES (?, 'sanger', 'master')", [A.tenantId]);
        sjekk('uten modulen Sanger: 404 for sangene', [(await api(A, 'sanger', { nokkel: altNokkel })).status, (await api(A, 'sanger', { nokkel: altNokkel })).json.feil], [404, 'modul']);
        await pool.query("INSERT INTO tenant_moduler_av (tenant_id, modul, niva) VALUES (?, 'kjoreplan', 'master'), (?, 'bemanning', 'master')", [A.tenantId, A.tenantId]);
        r = await api(A, `moter/${mote}`, { nokkel: orgNokkel });
        sjekk('uten Kjøreplan og Bemanning: møtet uten dem', [r.json.mote.kjoreplan, r.json.mote.ovelse && r.json.mote.ovelse.punkter, r.json.mote.bemanning], [null, null, null]);
        await pool.query('DELETE FROM tenant_moduler_av WHERE tenant_id = ?', [A.tenantId]);
        await pool.query("INSERT INTO tenant_moduler_av (tenant_id, modul, niva) VALUES (?, 'integrasjoner', 'master')", [A.tenantId]);
        sjekk('uten modulen Integrasjoner: verken API-et, siden eller menyen',
            [(await api(A, 'organisasjon', { nokkel: orgNokkel })).json.feil, (await admin.hent(INTG)).status, (await admin.hent(A.B + '/innstillinger')).tekst.includes('/admin-integrasjoner')],
            ['modul', 404, false]);
        await pool.query('DELETE FROM tenant_moduler_av WHERE tenant_id = ?', [A.tenantId]);
        sjekk('...og med modulen står den i Innstillinger', (await admin.hent(A.B + '/innstillinger')).tekst.includes('/admin-integrasjoner'), true);

        // ---------------------------------------------------------------
        overskrift('Webhooks: adressen, hemmelighetene og hendelsene');
        // ---------------------------------------------------------------
        const ALLE = ['mote.opprettet', 'mote.endret', 'mote.slettet', 'bemanning.endret', 'bemanning.svar', 'plan.publisert'];
        const lagHook = (url, hendelser = ALLE, okt = admin, c = csrf) => okt.post(INTG + '/webhook', { csrf: c, navn: 'Planlegger', url, hendelser });
        const antallHooks = async (o) => Number((await pool.query('SELECT COUNT(*) AS n FROM webhooks WHERE tenant_id = ?', [o.tenantId]))[0][0].n);
        const avvist = [];
        for (const [url, kode] of [['http://hooks.zz-api.invalid/x', 'https'], ['https://127.0.0.1/x', 'intern'], ['https://[::1]/x', 'intern'],
            ['https://192.168.1.5/x', 'intern'], ['https://169.254.169.254/latest', 'intern'], ['https://localhost/x', 'intern'], ['https://skriver.local/x', 'intern'],
            ['https://bruker:pass@hooks.zz-api.invalid/x', 'adresse'], ['ikke en adresse', 'adresse'], ['ftp://hooks.zz-api.invalid/x', 'https']]) {
            const svar = await lagHook(url);
            if (svar.sted !== `${INTG}?feil=${kode}`) avvist.push(`${url}: ${svar.sted}`);
        }
        sjekk('http, interne adresser, localhost, .local og brukernavn i adressen avvises', avvist, []);
        sjekk('...uten hendelser, uten CSRF eller som ansatt: ingen webhook', [
            (await lagHook('https://hooks.zz-api.invalid/x', [])).sted, (await lagHook('https://hooks.zz-api.invalid/x', ALLE, admin, 'feil')).status,
            (await lagHook('https://hooks.zz-api.invalid/x', ALLE, ansatt, ansattCsrf)).status, await antallHooks(A),
        ], [`${INTG}?feil=hendelser`, 302, 403, 0]);
        side = await lagHook('https://hooks.zz-api.invalid/innboks?token=hemmeligtoken', ALLE);
        const hemmelighet = (side.tekst.match(/id="ny-hemmelighet" value="(whsec_[A-Za-z0-9_-]{43})"/) || [])[1];
        const [[hook]] = await pool.query('SELECT id, url_kryptert, vert, hemmelighet_kryptert, hendelser FROM webhooks WHERE tenant_id = ?', [A.tenantId]);
        sjekk('webhooken: signeringsnøkkelen vises én gang, og adressen og nøkkelen er kryptert i databasen', [
            !!hemmelighet, hook.vert, hook.hendelser, hook.url_kryptert.includes('hemmeligtoken'), hook.hemmelighet_kryptert.includes(hemmelighet || 'x'),
            require('../src/krypto').dekrypter(hook.url_kryptert),
        ], [true, 'hooks.zz-api.invalid', ALLE.join(','), false, false, 'https://hooks.zz-api.invalid/innboks?token=hemmeligtoken']);
        const HOOK = `${INTG}/webhook/${hook.id}`;
        side = await admin.hent(HOOK);
        sjekk('...siden viser verten, men aldri adressen med nøkkelen eller signeringsnøkkelen',
            [side.status, side.tekst.includes('hooks.zz-api.invalid'), side.tekst.includes('hemmeligtoken'), side.tekst.includes(hemmelighet), (await admin.hent(INTG)).tekst.includes('hemmeligtoken')],
            [200, true, false, false, false]);

        const ko = async (id = hook.id) => (await pool.query('SELECT type, innhold, status FROM webhook_leveringer WHERE webhook_id = ? ORDER BY id', [id]))[0];
        const nyttMote = await meetingsRepo.opprett(A.tenantId, { dato: idag, tid: '18:00', tittel: 'Konsert', notat: '' });
        let rader = await ko();
        const forste = rader[0] ? JSON.parse(rader[0].innhold) : {};
        sjekk('et nytt møte havner i køen, med møtet, kilden og organisasjonen', [
            rader.length, rader[0] && rader[0].type, forste.type, forste.organisasjon, forste.data && forste.data.mote.id, forste.data && forste.data.mote.tittel,
            forste.data && forste.data.kilde, /^[0-9a-f-]{36}$/.test(forste.id || ''),
        ], [1, 'mote.opprettet', 'mote.opprettet', A.slug, nyttMote, 'Konsert', 'app', true]);
        await meetingsRepo.settTildelinger(A.tenantId, nyttMote, [{ roleId: lyd, userId: A.medlem }]);
        await meetingsRepo.settTildelinger(A.tenantId, nyttMote, [{ roleId: lyd, userId: A.medlem }]);
        rader = await ko();
        const bem = JSON.parse(rader[rader.length - 1].innhold);
        sjekk('bemanningen: hvem som ble satt på, med navn, og ingenting når ingenting er endret',
            [rader.length, bem.type, bem.data.lagtTil, bem.data.fjernet], [2, 'bemanning.endret', [{ rolle: { id: lyd, navn: 'Lyd' }, person: { id: A.medlem, navn: 'Medlem' } }], []]);
        await meetingsRepo.settSvar(A.tenantId, nyttMote, A.medlem, lyd, 'avslatt', 'Syk den dagen');
        rader = await ko();
        const svarH = JSON.parse(rader[rader.length - 1].innhold);
        sjekk('et svar: rolle, person og svar, men ikke merknaden',
            [svarH.type, svarH.data.svar, svarH.data.person.navn, rader[rader.length - 1].innhold.includes('Syk den dagen')], ['bemanning.svar', 'avslatt', 'Medlem', false]);
        sjekk('ingen e-post eller telefon i noe av det som sendes', rader.some((x) => /epost|telefon|12345678|@/.test(x.innhold)), false);

        await admin.post(`${HOOK}/endre`, { csrf, navn: 'Bare svar', hendelser: ['bemanning.svar'] });
        await meetingsRepo.opprett(A.tenantId, { dato: idag, tid: '19:00', tittel: 'Ikke valgt', notat: '' });
        sjekk('endret til bare svar: et nytt møte havner ikke i køen, og adressen er den samme',
            [(await ko()).length, (await pool.query('SELECT navn, url_kryptert FROM webhooks WHERE id = ?', [hook.id]))[0][0].navn,
                require('../src/krypto').dekrypter((await pool.query('SELECT url_kryptert FROM webhooks WHERE id = ?', [hook.id]))[0][0].url_kryptert)],
            [3, 'Bare svar', 'https://hooks.zz-api.invalid/innboks?token=hemmeligtoken']);
        sjekk('ny adresse må også være gyldig', (await admin.post(`${HOOK}/endre`, { csrf, navn: 'Bare svar', hendelser: ['bemanning.svar'], url: 'https://10.0.0.1/' })).sted, `${HOOK}?feil=intern`);
        await admin.post(`${HOOK}/av`, { csrf });
        await meetingsRepo.settSvar(A.tenantId, nyttMote, A.medlem, lyd, 'bekreftet', '');
        sjekk('slått av: ingenting i køen', (await ko()).length, 3);
        await admin.post(`${HOOK}/pa`, { csrf });

        // En annen organisasjons webhook får ingenting av dette, og siden finnes ikke for andre.
        const bHook = await require('../src/repos/integrasjoner').lagWebhook(Bo.tenantId, { navn: 'B', url: 'https://hooks.zz-api.invalid/b', vert: 'hooks.zz-api.invalid', hendelser: ALLE });
        await meetingsRepo.opprett(A.tenantId, { dato: idag, tid: '20:00', tittel: 'Bare A', notat: '' });
        sjekk('en annen organisasjons webhook får ingenting', (await ko(bHook.id)).length, 0);
        const bCsrf2 = csrfFra((await bAdmin.hent(Bo.B + '/min-konto')).tekst);
        sjekk('...og admin i en annen organisasjon når ikke webhooken', [(await bAdmin.hent(`${Bo.B}/admin-integrasjoner/webhook/${hook.id}`)).status,
            (await bAdmin.post(`${Bo.B}/admin-integrasjoner/webhook/${hook.id}/slett`, { csrf: bCsrf2 })).status, await antallHooks(A)], [404, 302, 1]);

        side = await admin.post(`${HOOK}/test`, { csrf });
        sjekk('«Send en test» til en adresse som ikke finnes: siden sier hvorfor', [side.sted, (await ko()).some((x) => x.type === 'ping' && x.status === 'feilet')],
            [`${HOOK}?test=feilet&kode=dns`, true]);
        side = await admin.hent(`${HOOK}?test=feilet&kode=dns`);
        sjekk('...med teksten', side.tekst.includes(nb['intg.grunnDns']), true);
        side = await admin.post(`${HOOK}/hemmelighet`, { csrf });
        const nyHemmelighet = (side.tekst.match(/id="ny-hemmelighet" value="(whsec_[A-Za-z0-9_-]{43})"/) || [])[1];
        sjekk('ny signeringsnøkkel: vist én gang, og den gamle gjelder ikke lenger', [!!nyHemmelighet && nyHemmelighet !== hemmelighet,
            require('../src/krypto').dekrypter((await pool.query('SELECT hemmelighet_kryptert AS h FROM webhooks WHERE id = ?', [hook.id]))[0][0].h) === nyHemmelighet], [true, true]);
        await admin.post(`${HOOK}/slett`, { csrf: 'feil' });
        sjekk('sletting uten CSRF gjør ingenting', await antallHooks(A), 1);
        await admin.post(`${HOOK}/slett`, { csrf });
        sjekk('slettet: webhooken og køen er borte', [await antallHooks(A), (await ko()).length], [0, 0]);

        // Demo: siden og API-et er stengt (de når ut av sandkassen).
        await pool.query('UPDATE tenants SET demo_utloper = NOW() + INTERVAL 1 DAY WHERE id = ?', [Bo.tenantId]);
        sjekk('i en demo er Integrasjoner stengt', (await bAdmin.hent(`${Bo.B}/admin-integrasjoner`)).status, 403);
        await pool.query('UPDATE tenants SET demo_utloper = NULL WHERE id = ?', [Bo.tenantId]);

        await admin.post(`${INTG}/nokkel/${nokkelRad ? (await pool.query('SELECT id FROM api_nokler WHERE tenant_id = ? AND navn = ?', [A.tenantId, 'Planleggeren']))[0][0].id : 0}/slett`, { csrf });
        sjekk('en slettet nøkkel virker ikke lenger', (await api(A, 'organisasjon', { nokkel: orgNokkel })).status, 401);
        sjekk('API-dokumentasjonen er en side for alle, på norsk og engelsk',
            [(await fetch(basis + '/api-dokumentasjon')).status, (await fetch(basis + '/api-docs')).status], [200, 200]);

        overskrift('Takstgrensen (til slutt: den stenger IP-en i et minutt)');
        let sist = 0;
        for (let i = 0; i < 70; i++) sist = (await api(A, 'live', { nokkel: 'b'.repeat(64) })).status;
        sjekk('mange feil nøkler fra samme sted: 429', sist, 429);
    } finally {
        await server.stopp();
    }
}

main()
    .catch((e) => feil(`uventet feil: ${e.stack || e.message}`))
    .finally(async () => {
        try {
            const n = await ryddBort();
            console.log(`\n(ryddet bort ${n} testorganisasjon(er))`);
        } catch (e) {
            feil(`ryddingen feilet: ${e.message}`);
        }
        await pool.end();
        process.exit(oppsummer());
    });
