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
        sjekk('admin ser Stream Deck og Companion, med adressen til API-et',
            [side.tekst.includes('id="companion"'), side.tekst.includes(`${A.B}/api/v1</code>`)], [true, true]);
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
        r = await api(A, 'live/neste', { nokkel, metode: 'POST' });
        sjekk('«neste» starter det første punktet, og svaret er den nye statusen',
            [r.status, r.json.punkt, r.json.nr, r.json.neste, r.json.igjen_sek > 290 && r.json.igjen_sek <= 300, /^[45]:\d\d$/.test(r.json.igjen), (await tilstand()).punkt],
            [200, 'Velkommen', 1, 'Sang', true, true, p1]);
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
        sjekk('uten modulen Kjøreplan: 404', (await api(A, 'live', { nokkel })).status, 404);
        sjekk('...og Min konto viser det ikke', (await admin.hent(A.B + '/min-konto')).tekst.includes('id="companion"'), false);
        await pool.query('DELETE FROM tenant_moduler_av WHERE tenant_id = ?', [A.tenantId]);
        const bAdmin = await loggInn(basis, Bo, 'admin');
        const bCsrf = csrfFra((await bAdmin.hent(Bo.B + '/min-konto')).tekst);
        const bSide = await bAdmin.post(Bo.B + '/min-konto/api-nokkel', { csrf: bCsrf });
        const bNokkel = (bSide.tekst.match(/id="api-nokkel" value="([a-f0-9]{64})"/) || [])[1];
        await pool.query('UPDATE tenants SET demo_utloper = NOW() + INTERVAL 1 DAY WHERE id = ?', [Bo.tenantId]);
        sjekk('i en demo er API-et og nøkkelen stengt', [(await api(Bo, 'live', { nokkel: bNokkel })).status, (await bAdmin.post(Bo.B + '/min-konto/api-nokkel', { csrf: bCsrf })).status], [403, 403]);
        await pool.query('UPDATE tenants SET demo_utloper = NULL WHERE id = ?', [Bo.tenantId]);

        overskrift('Ny nøkkel og sletting');
        side = await admin.post(A.B + '/min-konto/api-nokkel', { csrf });
        const ny = (side.tekst.match(/id="api-nokkel" value="([a-f0-9]{64})"/) || [])[1];
        sjekk('en ny nøkkel virker, og den gamle slutter å virke', [!!ny && ny !== nokkel, (await api(A, 'live', { nokkel: ny })).status, (await api(A, 'live', { nokkel })).status], [true, 200, 401]);
        await admin.post(A.B + '/min-konto/api-nokkel/slett', { csrf: 'feil' });
        sjekk('sletting uten CSRF gjør ingenting', (await api(A, 'live', { nokkel: ny })).status, 200);
        await admin.post(A.B + '/min-konto/api-nokkel/slett', { csrf });
        sjekk('slettet: 401, og ingen hash igjen', [(await api(A, 'live', { nokkel: ny })).status, await hashFor(A.admin)], [401, null]);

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
