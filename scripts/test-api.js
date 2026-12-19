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
    // `kropp` sendes som JSON, `ra` som den er (med `type`): skrive-API-et (v1.98).
    const api = async (org, sti, { nokkel, metode = 'GET', iAdressen = false, kropp, ra, type = 'application/json' } = {}) => {
        const adresse = `${basis}${org.B}/api/v1/${sti}${iAdressen && nokkel ? (sti.includes('?') ? '&' : '?') + 'nokkel=' + nokkel : ''}`;
        const headers = nokkel && !iAdressen ? { Authorization: `Bearer ${nokkel}` } : {};
        const body = kropp !== undefined ? JSON.stringify(kropp) : ra;
        if (body !== undefined) headers['Content-Type'] = type;
        const svar = await fetch(adresse, { method: metode, headers, body, redirect: 'manual' });
        const tekst = await svar.text();
        let json = null;
        try { json = JSON.parse(tekst); } catch (e) { /* ikke JSON */ }
        return { status: svar.status, json, tekst, cache: svar.headers.get('cache-control') };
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

        overskrift('Bolker (v1.106): det som kjøres');
        {
            const bm = await meetingsRepo.opprett(A.tenantId, { dato: leggTilDager(idag, 2), tid: '11:00', tittel: 'Med bolk', notat: '' });
            const lovsang = await meetingsRepo.leggTilPunkt(A.tenantId, bm, { tittel: 'Lovsang', type: 'bolk', varighetMin: 15 });
            const s1 = await meetingsRepo.leggTilPunkt(A.tenantId, bm, { tittel: 'Store Gud', type: 'sang', varighetMin: 5, bolkId: lovsang });
            await meetingsRepo.leggTilPunkt(A.tenantId, bm, { tittel: 'Hosianna', type: 'sang', varighetMin: 5, bolkId: lovsang });
            await meetingsRepo.leggTilPunkt(A.tenantId, bm, { tittel: 'Tale', type: 'tale', varighetMin: 20 });
            await meetingsRepo.settOvelse(A.tenantId, bm, { dato: leggTilDager(idag, 2), tid: '09:00' });
            await meetingsRepo.leggTilPunkt(A.tenantId, bm, { tittel: 'Lydsjekk', type: 'annet', varighetMin: 20, erOvelse: true });
            await meetingsRepo.settLiveDel(A.tenantId, bm, true);
            const aktivBm = async () => (await pool.query('SELECT aktivt_punkt_id AS a FROM meetings WHERE id = ?', [bm]))[0][0].a;
            r = await api(A, `live/neste?mote=${bm}`, { nokkel, metode: 'POST' });
            sjekk('i øvelsen: «neste» etter det siste er det første som kjøres i møtet, ikke bolken', [r.json && r.json.punkt, r.json && r.json.neste], ['Lydsjekk', 'Store Gud']);
            r = await api(A, `live/neste?mote=${bm}`, { nokkel, metode: 'POST' });
            sjekk('...og går over til det', [r.json && r.json.del, r.json && r.json.punkt, r.json && r.json.antall, await aktivBm()], ['mote', 'Store Gud', 3, s1]);
            // Bolken går og får innhold mens den går (Review Focus 2).
            await meetingsRepo.settAktivtPunkt(A.tenantId, bm, lovsang);
            r = await api(A, `live?mote=${bm}`, { nokkel });
            sjekk('en bolk med innhold som går: statusen viser bolken, og «neste» er det første punktet inni', [r.json && r.json.punkt, r.json && r.json.neste], ['Lovsang', 'Store Gud']);
            r = await api(A, `live/neste?mote=${bm}`, { nokkel, metode: 'POST' });
            sjekk('...og «neste» går dit', [r.json && r.json.punkt, await aktivBm()], ['Store Gud', s1]);
            await api(A, `live/stopp?mote=${bm}`, { nokkel, metode: 'POST' });
        }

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
        // Gjester (v1.109): med status «gjest» og uten e-post, og lenkens nøkkel står aldri i et svar.
        const apiGjest = (await usersRepo.opprettGjest(A.tenantId, 'Api Gjest')).id;
        const gjData = ((await api(A, 'personer', { nokkel: altNokkel })).json.personer || []).find((p) => p.id === apiGjest);
        sjekk('personer: en gjest har status «gjest», ingen e-post og ingen telefon', [gjData && gjData.navn, gjData && gjData.status, gjData && gjData.epost, gjData && gjData.telefon],
            ['Api Gjest', 'gjest', null, '']);
        const gjesteNokkel = require('../src/gjestelenke').lagNokkel();
        await pool.query('UPDATE meetings SET gjest_nokkel = ? WHERE id = ?', [gjesteNokkel, mote]);
        const moteSvar = [await api(A, 'moter?fra=2020-01-01&til=2020-12-31', { nokkel: orgNokkel }), await api(A, 'moter', { nokkel: orgNokkel }), await api(A, `moter/${mote}`, { nokkel: orgNokkel })];
        await pool.query('UPDATE meetings SET gjest_nokkel = NULL WHERE id = ?', [mote]);
        sjekk('...og ingen svar om møter har lenkens nøkkel eller et felt for den', moteSvar.map((x) => [x.status, x.tekst.includes(gjesteNokkel), /gjest_?nokkel/i.test(x.tekst)]),
            moteSvar.map(() => [200, false, false]));
        for (const sprak of ['nb', 'en']) {
            const dok = require('fs').readFileSync(require('path').join(__dirname, '..', 'juss', sprak, 'api.md'), 'utf8');
            sjekk(`dokumentasjonen (${sprak}): \`gjest\` blant verdiene for status, og at bemanningen kan settes på gjester`,
                [/`gjest`/.test(dok), sprak === 'nb' ? /og gjester kan settes på/.test(dok) : /and guests can be scheduled/.test(dok)], [true, true]);
        }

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

        // ---------------------------------------------------------------
        overskrift('Skrive-API-et (v1.98): nøklene, omfangene og møtene');
        // ---------------------------------------------------------------
        const SG = require('../src/routes/apiSkriv').GRENSER;
        const lagNokkel = async (navn, omfang) => {
            const svar = await admin.post(INTG + '/nokkel', { csrf, navn, omfang });
            return (svar.tekst.match(/id="ny-nokkel" value="(sfk_[A-Za-z0-9_-]{43})"/) || [])[1];
        };
        const lys = await lagNokkel('Lys', ['moter', 'moter-skriv', 'sanger-skriv']);
        const bareLes = await lagNokkel('Bare lese', ['moter', 'sanger']);
        const bareSkriv = await lagNokkel('Bare skrive', ['moter-skriv', 'sanger-skriv']);
        side = await admin.hent(INTG);
        sjekk('skriveomfangene kan velges, lagres og står på siden på brukerens språk', [
            !!lys && !!bareLes && !!bareSkriv, (await pool.query("SELECT omfang FROM api_nokler WHERE tenant_id = ? AND navn = 'Lys'", [A.tenantId]))[0][0].omfang,
            side.tekst.includes('value="moter-skriv"') && side.tekst.includes('value="sanger-skriv"'),
            side.tekst.includes(nb['intg.omfangMoterSkriv']) && side.tekst.includes(nb['intg.omfangSangerSkriv']),
        ], [true, 'moter,moter-skriv,sanger-skriv', true, true]);

        const nyttFraLys = { dato: leggTilDager(idag, 7), tid: '11:00', tittel: 'Fra Lys', informasjon: 'Husk @Medlem' };
        const antallMoter = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM meetings WHERE tenant_id = ?', [A.tenantId]))[0][0].n);
        const moterFor = await antallMoter();
        sjekk('uten skriveomfanget: 403, og et skriveomfang gir ikke lesing', [
            (await api(A, 'moter', { nokkel: bareLes, metode: 'POST', kropp: nyttFraLys })).json.feil,
            (await api(A, 'sanger', { nokkel: bareLes, metode: 'POST', kropp: { tittel: 'X' } })).json.feil,
            (await api(A, 'moter', { nokkel: bareSkriv })).json.feil, (await api(A, 'sanger', { nokkel: bareSkriv })).json.feil,
        ], ['omfang', 'omfang', 'omfang', 'omfang']);
        sjekk('uten nøkkel, med nøkkelen i adressen, med økten eller i en annen organisasjon: 401, og ingen nye møter', [
            (await api(A, 'moter', { metode: 'POST', kropp: nyttFraLys })).status, (await api(A, 'moter', { nokkel: lys, iAdressen: true, metode: 'POST', kropp: nyttFraLys })).status,
            (await admin.post(A.B + '/api/v1/moter', { csrf, ...nyttFraLys })).status, (await api(Bo, 'moter', { nokkel: lys, metode: 'POST', kropp: nyttFraLys })).status,
            await antallMoter(),
        ], [401, 401, 401, 401, moterFor]);

        const Ix = require('../src/repos/integrasjoner');
        const matRepo = require('../src/repos/mat');
        const skrivHook = await Ix.lagWebhook(A.tenantId, { navn: 'Lys', url: 'https://hooks.zz-api.invalid/lys', vert: 'hooks.zz-api.invalid', hendelser: ['mote.opprettet', 'mote.endret'] });
        const hooks = async () => (await pool.query('SELECT innhold FROM webhook_leveringer WHERE webhook_id = ? ORDER BY id', [skrivHook.id]))[0].map((x) => JSON.parse(x.innhold));
        const sistLogget = async (handling) => (await pool.query(
            'SELECT bruker_navn, verdier FROM aktivitetslogg WHERE tenant_id = ? AND handling = ? ORDER BY id DESC LIMIT 1', [A.tenantId, handling]))[0][0] || {};
        const omtaler = async () => Number((await pool.query("SELECT COUNT(*) AS n FROM varsler WHERE tenant_id = ? AND user_id = ? AND type = 'omtale' AND verdier LIKE '%Lys (API)%'", [A.tenantId, A.medlem]))[0][0].n);
        await matRepo.leggTilMal(A.tenantId, 'Kaffe til 40');
        r = await api(A, 'moter', { nokkel: lys, metode: 'POST', kropp: nyttFraLys });
        const lysMote = (r.json && r.json.mote) || {};
        const lysId = lysMote.id || 0;
        sjekk('nytt møte: 201 med møtet i samme form som lese-API-et',
            [r.status, lysMote.dato, lysMote.tid, lysMote.tittel, lysMote.informasjon, lysMote.kjoreplan, Array.isArray(lysMote.bemanning), lysMote.planPublisert],
            [201, nyttFraLys.dato, '11:00', 'Fra Lys', 'Husk @Medlem', [], true, true]);
        sjekk('...som i appen: aktivitetsloggen med nøkkelens navn, webhook med kilden «api», matlagets oppgaver og varsel om @omtalen', [
            (await sistLogget('mote.opprettet')).bruker_navn, (await hooks()).map((h) => [h.type, h.data.mote.id, h.data.kilde]),
            (await matRepo.hentOppgaver(A.tenantId, lysId)).map((o) => o.tekst), await omtaler(),
        ], ['Lys (API)', [['mote.opprettet', lysId, 'api']], ['Kaffe til 40'], 1]);

        const avvisteMoter = [];
        for (const [kropp, felt] of [[{ tid: '11:00' }, 'dato'], [{ dato: '2026-02-30', tid: '11:00' }, 'dato'], [{ dato: idag, tid: '25:00' }, 'tid'],
            [{ dato: idag, tid: '11:00', tittel: 'x'.repeat(256) }, 'tittel'], [{ dato: idag, tid: '11:00', tittel: 42 }, 'tittel'],
            [{ dato: idag, tid: '11:00', informasjon: 'x'.repeat(SG.MAKS_INFORMASJON + 1) }, 'informasjon']]) {
            const svar = await api(A, 'moter', { nokkel: lys, metode: 'POST', kropp });
            if (svar.status !== 400 || !svar.json || svar.json.feil !== 'felt' || svar.json.felt !== felt) avvisteMoter.push(`${JSON.stringify(kropp).slice(0, 50)}: ${svar.status} ${JSON.stringify(svar.json)}`);
        }
        sjekk('et felt med feil: 400 `felt` med feltets navn', avvisteMoter, []);
        sjekk('ugyldig JSON, en liste eller et vanlig skjema: 400 `json`, og ingen nye møter', [
            (await api(A, 'moter', { nokkel: lys, metode: 'POST', ra: '{"dato":' })).json, (await api(A, 'moter', { nokkel: lys, metode: 'POST', kropp: [nyttFraLys] })).json.feil,
            (await api(A, 'moter', { nokkel: lys, metode: 'POST', ra: `dato=${idag}&tid=11:00`, type: 'application/x-www-form-urlencoded' })).json.feil,
            await antallMoter(),
        ], [{ ok: false, feil: 'json' }, 'json', 'json', moterFor + 1]);

        await pool.query('DELETE FROM webhook_leveringer WHERE webhook_id = ?', [skrivHook.id]);
        r = await api(A, `moter/${lysId}`, { nokkel: lys, metode: 'PATCH', kropp: { tittel: 'Fra Lys (endret)' } });
        sjekk('endre ett felt: resten står, med webhook og logg', [r.status, r.json.mote && [r.json.mote.tittel, r.json.mote.dato, r.json.mote.tid, r.json.mote.informasjon],
            (await hooks()).map((h) => [h.type, h.data.kilde]), (await sistLogget('mote.endret')).bruker_navn],
        [200, ['Fra Lys (endret)', nyttFraLys.dato, '11:00', 'Husk @Medlem'], [['mote.endret', 'api']], 'Lys (API)']);
        r = await api(A, `moter/${lysId}`, { nokkel: lys, metode: 'PATCH', kropp: { tittel: 'Fra Lys (endret)', informasjon: 'Husk @Medlem' } });
        sjekk('...det samme en gang til endrer ingenting: ingen ny webhook', [r.status, (await hooks()).length], [200, 1]);
        const nyDato = leggTilDager(idag, 8);
        r = await api(A, `moter/${lysId}`, { nokkel: lys, metode: 'PATCH', kropp: { dato: nyDato, informasjon: null } });
        sjekk('flytte møtet og tømme informasjonen med null', [r.json.mote && r.json.mote.dato, r.json.mote && r.json.mote.informasjon, (await sistLogget('mote.flyttet')).bruker_navn],
            [nyDato, '', 'Lys (API)']);
        sjekk('en annen organisasjons møte, et som ikke finnes, og en dato som er null: avvist, og møtet er urørt', [
            (await api(A, `moter/${moteB}`, { nokkel: lys, metode: 'PATCH', kropp: { tittel: 'Kapret' } })).json.feil,
            (await api(A, 'moter/999999999', { nokkel: lys, metode: 'PATCH', kropp: { tittel: 'X' } })).status,
            (await api(A, `moter/${lysId}`, { nokkel: lys, metode: 'PATCH', kropp: { dato: null } })).json.felt,
            (await pool.query('SELECT tittel FROM meetings WHERE id = ?', [moteB]))[0][0].tittel,
        ], ['finnes-ikke', 404, 'dato', 'Annen menighet']);

        // ---------------------------------------------------------------
        overskrift('Skrive-API-et: bemanningen');
        // ---------------------------------------------------------------
        await pool.query('INSERT INTO staffing_roles (tenant_id, navn, rekkefolge) VALUES (?, ?, 2)', [A.tenantId, 'Vert']);
        const vert = (await pool.query("SELECT id FROM staffing_roles WHERE tenant_id = ? AND navn = 'Vert'", [A.tenantId]))[0][0].id;
        const rolleB = (await pool.query('INSERT INTO staffing_roles (tenant_id, navn, rekkefolge) VALUES (?, ?, 1)', [Bo.tenantId, 'B-rolle']))[0].insertId;
        await pool.query("UPDATE users SET status = 'active' WHERE id IN (?)", [[A.medlem, A.ansatt, A.moteleder]]);
        await pool.query("DELETE FROM varsler WHERE tenant_id = ? AND type LIKE 'bemanning%'", [A.tenantId]);
        await meetingsRepo.settTildelinger(A.tenantId, lysId, [{ roleId: vert, userId: A.moteleder }]);
        const bemanningI = async (id = lysId) => (await pool.query('SELECT role_id AS r, user_id AS u, svar FROM tildelinger WHERE meeting_id = ? ORDER BY role_id, user_id', [id]))[0]
            .map((x) => ({ ...x }));
        const varsletOm = async (type) => (await pool.query('SELECT user_id FROM varsler WHERE tenant_id = ? AND type = ? ORDER BY user_id', [A.tenantId, type]))[0].map((x) => x.user_id);
        const settBemanning = (kropp, id = lysId) => api(A, `moter/${id}/bemanning`, { nokkel: lys, metode: 'PUT', kropp });
        r = await settBemanning({ roller: [{ rolle: lyd, personer: [A.medlem, A.ansatt] }] });
        sjekk('sette én rolle: bare den endres, de nye venter på svar, og svaret har bemanningen', [
            r.status, await bemanningI(), r.json.bemanning && r.json.bemanning.find((b) => b.rolle.id === lyd).personer.map((p) => p.id).sort((a, b) => a - b),
        ], [200, [{ r: lyd, u: A.ansatt, svar: 'venter' }, { r: lyd, u: A.medlem, svar: 'venter' }, { r: vert, u: A.moteleder, svar: 'venter' }], [A.ansatt, A.medlem].sort((a, b) => a - b)]);
        sjekk('...som i appen: varsel til de to og en linje i aktivitetsloggen', [await varsletOm('bemanning'), (await sistLogget('mote.bemanning')).bruker_navn],
            [[A.ansatt, A.medlem].sort((a, b) => a - b), 'Lys (API)']);
        await meetingsRepo.settSvar(A.tenantId, lysId, A.medlem, lyd, 'bekreftet', '');
        r = await settBemanning({ roller: [{ rolle: lyd, personer: [A.medlem] }] });
        sjekk('...den som har svart ja, beholder svaret, og den som tas av, får beskjed', [await bemanningI(), await varsletOm('bemanning-fjernet')],
            [[{ r: lyd, u: A.medlem, svar: 'bekreftet' }, { r: vert, u: A.moteleder, svar: 'venter' }], [A.ansatt]]);
        await pool.query('INSERT INTO utilgjengelighet (tenant_id, user_id, dato_fra, dato_til) VALUES (?, ?, ?, ?)', [A.tenantId, A.ansatt, nyDato, nyDato]);
        r = await settBemanning({ roller: [{ rolle: vert, personer: [A.moteleder, A.medlem, A.ansatt] }] });
        sjekk('fravær den dagen: settes ikke på og står i `oversett`; to roller på én person står i `dobbeltbooket`', [r.status, r.json.oversett, r.json.dobbeltbooket, await bemanningI()],
            [200, [{ rolle: vert, person: A.ansatt }], [A.medlem], [{ r: lyd, u: A.medlem, svar: 'bekreftet' }, { r: vert, u: A.moteleder, svar: 'venter' }, { r: vert, u: A.medlem, svar: 'venter' }]]);
        r = await settBemanning({ roller: [{ rolle: vert, personer: [] }] });
        sjekk('en tom liste tømmer rollen', await bemanningI(), [{ r: lyd, u: A.medlem, svar: 'bekreftet' }]);
        await pool.query("UPDATE users SET status = 'disabled' WHERE id = ?", [A.moteleder]);
        sjekk('en rolle eller person fra en annen organisasjon, en deaktivert person, feil form og et annet møte: avvist, og ingenting endres', [
            (await settBemanning({ roller: [{ rolle: rolleB, personer: [A.medlem] }] })).json, (await settBemanning({ roller: [{ rolle: lyd, personer: [Bo.admin] }] })).json,
            (await settBemanning({ roller: [{ rolle: lyd, personer: [A.moteleder] }] })).json.feil, (await settBemanning({ roller: [] })).json.felt,
            (await settBemanning({ roller: [{ rolle: lyd, personer: 'alle' }] })).json.felt, (await settBemanning({ roller: [{ rolle: lyd, personer: [] }, { rolle: lyd, personer: [] }] })).json.felt,
            (await settBemanning({ roller: [{ rolle: lyd, personer: [A.medlem] }] }, moteB)).json.feil, await bemanningI(), await bemanningI(moteB),
        ], [{ ok: false, feil: 'rolle', rolle: rolleB }, { ok: false, feil: 'person', person: Bo.admin }, 'person', 'roller', 'personer', 'roller', 'finnes-ikke',
            [{ r: lyd, u: A.medlem, svar: 'bekreftet' }], []]);
        await pool.query("UPDATE users SET status = 'active' WHERE id = ?", [A.moteleder]);
        await pool.query("INSERT INTO tenant_moduler_av (tenant_id, modul, niva) VALUES (?, 'bemanning', 'master')", [A.tenantId]);
        sjekk('uten modulen Bemanning: 404', (await settBemanning({ roller: [{ rolle: lyd, personer: [] }] })).json.feil, 'modul');
        await pool.query('DELETE FROM tenant_moduler_av WHERE tenant_id = ?', [A.tenantId]);

        // ---------------------------------------------------------------
        overskrift('Skrive-API-et: sangbiblioteket');
        // ---------------------------------------------------------------
        const sangRad = async (id) => (await pool.query('SELECT tittel, artist, ccli_nummer AS ccli, standard_toneart AS toneart, chordpro_tekst AS tekst FROM sanger WHERE id = ?', [id]))[0][0] || {};
        const sangerMed = async (tittel) => (await pool.query('SELECT id FROM sanger WHERE tenant_id = ? AND tittel = ? ORDER BY id', [A.tenantId, tittel]))[0].map((x) => x.id);
        r = await api(A, 'sanger', { nokkel: lys, metode: 'POST', kropp: {
            tittel: 'Store Gud fra Lys', artist: 'Carl Boberg', ccli: '14181', toneart: 'Bb', tekst: '[Vers 1]\nStore Gud, når jeg [x2] ser\n\n[Refreng]\nDa bryter sjelen ut',
        } });
        const lysSangId = (r.json && r.json.sang && r.json.sang.id) || 0;
        sjekk('ny sang: 201, aldri teksten i svaret, og teksten lagret som ChordPro med delene som overskrifter', [
            r.status, r.json.sang && [r.json.sang.tittel, r.json.sang.artist, r.json.sang.ccli, r.json.sang.toneart], JSON.stringify(r.json).includes('Store Gud, når'),
            (await sangRad(lysSangId)).tekst,
        ], [201, ['Store Gud fra Lys', 'Carl Boberg', '14181', 'Bb'], false, '{comment: Vers 1}\nStore Gud, når jeg (x2) ser\n\n{comment: Refreng}\nDa bryter sjelen ut']);
        r = await api(A, 'sanger', { nokkel: altNokkel });
        sjekk('...lese-API-et viser sangen uten teksten, og aktivitetsloggen har én linje', [
            r.json.sanger.some((x) => x.id === lysSangId), JSON.stringify(r.json).includes('Store Gud, når'), JSON.parse((await sistLogget('sang.api')).verdier || '{}'),
            (await sistLogget('sang.api')).bruker_navn,
        ], [true, false, { ny: 1, endret: 0 }, 'Lys (API)']);
        r = await api(A, `sanger/${lysSangId}`, { nokkel: lys, metode: 'PATCH', kropp: { toneart: 'C' } });
        const etterTone = await sangRad(lysSangId);
        sjekk('endre ett felt: teksten og resten står', [r.json.endret, etterTone.toneart, etterTone.artist, (etterTone.tekst || '').startsWith('{comment: Vers 1}')], [true, 'C', 'Carl Boberg', true]);
        await pool.query("UPDATE sanger SET chordpro_tekst = '{comment: Vers 1}\n[C]Store Gud' WHERE id = ?", [lysSangId]);
        r = await api(A, `sanger/${lysSangId}`, { nokkel: lys, metode: 'PATCH', kropp: { tekst: 'Store Gud, når jeg i undring' } });
        sjekk('ny tekst overskriver, også akkordene (valgt av brukeren)', [r.json.endret, (await sangRad(lysSangId)).tekst], [true, 'Store Gud, når jeg i undring']);
        await api(A, `sanger/${lysSangId}`, { nokkel: lys, metode: 'PATCH', kropp: { chordpro: '[G]Store [C]Gud' } });
        sjekk('ChordPro lagres som det er', (await sangRad(lysSangId)).tekst, '[G]Store [C]Gud');
        r = await api(A, `sanger/${lysSangId}`, { nokkel: lys, metode: 'PATCH', kropp: { chordpro: '[G]Store [C]Gud' } });
        sjekk('...det samme en gang til: `endret` er false', [r.status, r.json.endret], [200, false]);
        const bSang = (await pool.query("INSERT INTO sanger (tenant_id, tittel) VALUES (?, 'B sin sang')", [Bo.tenantId]))[0].insertId;
        sjekk('tekst og ChordPro samtidig, uten tittel, tom tittel og en annen organisasjons sang: avvist, og den er urørt', [
            (await api(A, 'sanger', { nokkel: lys, metode: 'POST', kropp: { tittel: 'X', tekst: 'a', chordpro: 'b' } })).json.felt,
            (await api(A, 'sanger', { nokkel: lys, metode: 'POST', kropp: { artist: 'X' } })).json.felt,
            (await api(A, `sanger/${lysSangId}`, { nokkel: lys, metode: 'PATCH', kropp: { tittel: '' } })).json.felt,
            (await api(A, `sanger/${bSang}`, { nokkel: lys, metode: 'PATCH', kropp: { tittel: 'Kapret' } })).json.feil,
            (await pool.query('SELECT tittel FROM sanger WHERE id = ?', [bSang]))[0][0].tittel,
        ], ['tekst', 'tittel', 'tittel', 'finnes-ikke', 'B sin sang']);

        await pool.query("INSERT INTO sanger (tenant_id, tittel, ccli_nummer) VALUES (?, 'Amazing Grace (gammel tittel)', 'CCLI 22025'), (?, 'Lik tittel', NULL), (?, 'Lik tittel', NULL), (?, 'Bare én', NULL)",
            [A.tenantId, A.tenantId, A.tenantId, A.tenantId]);
        const [amazing] = await sangerMed('Amazing Grace (gammel tittel)');
        const [bareEn] = await sangerMed('Bare én');
        r = await api(A, 'sanger/synk', { nokkel: lys, metode: 'POST', kropp: { sanger: [
            { tittel: 'Amazing Grace', ccli: '22025', tekst: 'Amazing grace' },
            { tittel: '  bare  ÉN ', artist: 'Ny artist' },
            { tittel: 'Lik tittel' },
            { tittel: 'Helt ny', tekst: '[Vers]\nNy' }, { tittel: 'Helt ny' },
            { id: bSang, tittel: 'Annen menighet' },
            { artist: 'Uten tittel' },
            { id: lysSangId, tittel: 'Store Gud fra Lys', chordpro: '[G]Store [C]Gud' },
        ] } });
        sjekk('synkroniseringen: CCLI-nummeret, så tittelen, tvetydig ved flere treff, to nye med samme tittel, en annen organisasjons id og et felt med feil, hver for seg', [
            r.status, r.json.sanger && r.json.sanger.map((x) => [x.nr, x.handling, x.feil || null, x.felt || null]),
        ], [200, [[0, 'endret', null, null], [1, 'endret', null, null], [2, 'tvetydig', null, null], [3, 'ny', null, null], [4, 'ny', null, null],
            [5, 'feil', 'finnes-ikke', null], [6, 'feil', 'felt', 'tittel'], [7, 'uendret', null, null]]]);
        sjekk('...etterpå: CCLI-treffet har ny tittel og tekst, tittelen er funnet uten store bokstaver, to nye sanger, og den andre organisasjonens er urørt', [
            (await sangRad(amazing)).tittel, (await sangRad(amazing)).tekst, (await sangRad(bareEn)).artist, (await sangerMed('Helt ny')).length, (await sangerMed('Lik tittel')).length,
            (await pool.query('SELECT tittel FROM sanger WHERE id = ?', [bSang]))[0][0].tittel, JSON.parse((await sistLogget('sang.api')).verdier || '{}'),
        ], ['Amazing Grace', 'Amazing grace', 'Ny artist', 2, 2, 'B sin sang', { ny: 2, endret: 2 }]);
        sjekk(`høyst ${SG.MAKS_SANGER_PER_SYNK} sanger om gangen, og en liste`, [
            (await api(A, 'sanger/synk', { nokkel: lys, metode: 'POST', kropp: { sanger: Array.from({ length: SG.MAKS_SANGER_PER_SYNK + 1 }, (_, i) => ({ tittel: `S${i}` })) } })).json.felt,
            (await api(A, 'sanger/synk', { nokkel: lys, metode: 'POST', kropp: { sanger: {} } })).json.felt,
        ], ['sanger', 'sanger']);
        const langTekst = 'Store Gud, når jeg i undring\n'.repeat(180);
        r = await api(A, 'sanger/synk', { nokkel: lys, metode: 'POST', kropp: { sanger: Array.from({ length: 20 }, (_, i) => ({ tittel: `Lang ${i}`, tekst: langTekst })) } });
        sjekk('en kropp over appens vanlige 64 kB går (20 sanger med lang tekst), men over 1 MB er 413 `for-stor`', [
            r.status, r.json.sanger && r.json.sanger.every((x) => x.handling === 'ny'),
            (await api(A, 'sanger/synk', { nokkel: lys, metode: 'POST', ra: JSON.stringify({ sanger: [{ tittel: 'x', tekst: 'y'.repeat(1100000) }] }) })).json,
        ], [200, true, { ok: false, feil: 'for-stor' }]);
        // Fire samtidige med 30 sanger hver: uten låsen leser de biblioteket mens de andre fortsatt legger inn, og lager de samme
        // sangene flere ganger (med én sang hver ble forespørslene aldri samtidige nok til å vise det).
        const samtidigeSanger = Array.from({ length: 30 }, (_, i) => ({ tittel: `Samtidig ${i}` }));
        const samtidig = await Promise.all([1, 2, 3, 4].map(() => api(A, 'sanger/synk', { nokkel: lys, metode: 'POST', kropp: { sanger: samtidigeSanger } })));
        const [[{ samtidigeIBiblioteket }]] = await pool.query("SELECT COUNT(*) AS samtidigeIBiblioteket FROM sanger WHERE tenant_id = ? AND tittel LIKE 'Samtidig %'", [A.tenantId]);
        sjekk('fire samtidige synkroniseringer av de samme 30 nye sangene: hver sang én gang', [
            samtidig.map((x) => x.status), Number(samtidigeIBiblioteket),
            samtidig.map((x) => (x.json && x.json.sanger ? [...new Set(x.json.sanger.map((y) => y.handling))].join() : '')).sort(),
        ], [[200, 200, 200, 200], 30, ['ny', 'uendret', 'uendret', 'uendret']]);

        // ---------------------------------------------------------------
        overskrift('Skrive-API-et: kjøreplanen');
        // ---------------------------------------------------------------
        const planI = async (id = lysId) => (await pool.query(
            'SELECT id, tittel, type, sang_id, toneart, varighet_min, er_ovelse FROM kjoreplan_items WHERE meeting_id = ? ORDER BY er_ovelse DESC, rekkefolge', [id]))[0].map((x) => ({ ...x }));
        const nyttPunkt = (kropp, id = lysId) => api(A, `moter/${id}/kjoreplan`, { nokkel: lys, metode: 'POST', kropp });
        const omtalerFor = await omtaler();
        await nyttPunkt({ tittel: 'Velkommen', varighetMin: 5, notat: 'Takk @Medlem' });
        r = await nyttPunkt({ sang: lysSangId, varighetMin: 4, roller: [lyd], etter: 0 });
        const sangPunkt = (r.json && r.json.punkt) || {};
        sjekk('nye punkter: et vanlig, og en sang fra biblioteket først (etter: 0) med tittel og type fra sangen og rollen', [
            r.status, (await planI()).map((p) => [p.tittel, p.type, p.sang_id, p.toneart, p.varighet_min]),
            [sangPunkt.tittel, sangPunkt.type, sangPunkt.sang && sangPunkt.sang.toneart, sangPunkt.roller, sangPunkt.start],
        ], [201, [['Store Gud fra Lys', 'sang', lysSangId, null, 4], ['Velkommen', 'annet', null, null, 5]], ['Store Gud fra Lys', 'sang', 'C', [lyd], '11:00']]);
        const sisteOmtale = (await pool.query("SELECT nokkel, verdier FROM varsler WHERE tenant_id = ? AND user_id = ? AND type = 'omtale' ORDER BY id DESC LIMIT 1",
            [A.tenantId, A.medlem]))[0][0] || {};
        const omtaleVerdier = JSON.parse(sisteOmtale.verdier || '{}');
        sjekk('...i aktivitetsloggen, og @omtalen i notatet varsler om akkurat det punktet, fra nøkkelen', [
            (await sistLogget('plan.punktLagtTil')).bruker_navn, await omtaler(), sisteOmtale.nokkel, omtaleVerdier.punkt, omtaleVerdier.navn,
        ], ['Lys (API)', omtalerFor + 1, 'varseltekst.omtalePunkt', 'Velkommen', 'Lys (API)']);
        sjekk('feil: ukjent type, sang eller rolle fra en annen organisasjon, en øvelse som ikke finnes, et punkt å stå etter som ikke finnes, uten tittel, 0 minutter og et annet møte', [
            (await nyttPunkt({ tittel: 'X', type: 'tull' })).json.felt, (await nyttPunkt({ sang: bSang })).json.feil, (await nyttPunkt({ tittel: 'X', roller: [rolleB] })).json.feil,
            (await nyttPunkt({ tittel: 'X', ovelse: true })).json.felt, (await nyttPunkt({ tittel: 'X', etter: 999999999 })).json.feil, (await nyttPunkt({ varighetMin: 5 })).json.felt,
            (await nyttPunkt({ tittel: 'X', varighetMin: 0 })).json.felt, (await nyttPunkt({ tittel: 'X' }, moteB)).json.feil, (await planI()).length,
        ], ['type', 'sang', 'rolle', 'ovelse', 'punkt', 'tittel', 'varighetMin', 'finnes-ikke', 2]);

        const sangPunktId = sangPunkt.id || 0;
        const endrePunkt = (kropp, punktId = sangPunktId) => api(A, `moter/${lysId}/kjoreplan/${punktId}`, { nokkel: lys, metode: 'PATCH', kropp });
        r = await endrePunkt({ varighetMin: 6 });
        sjekk('endre varigheten: sangens toneart blir ikke punktets egen (arven står)', [r.status, (await planI())[0].toneart, (await planI())[0].varighet_min, r.json.punkt && r.json.punkt.sang.toneart],
            [200, null, 6, 'C']);
        r = await endrePunkt({ toneart: 'D', roller: [] });
        sjekk('egen toneart og ingen roller, i aktivitetsloggen', [(await planI())[0].toneart, r.json.punkt && r.json.punkt.roller, (await sistLogget('plan.punktEndret')).bruker_navn], ['D', [], 'Lys (API)']);
        await endrePunkt({ sang: null, toneart: null, tittel: 'Fritekst' });
        sjekk('koble fra sangen og tømme tonearten med null', [(await planI())[0].sang_id, (await planI())[0].toneart, (await planI())[0].tittel], [null, null, 'Fritekst']);
        const annetPunkt = (await meetingsRepo.finn(A.tenantId, mote)).kjoreplan[0].id;
        const annetTittel = (await pool.query('SELECT tittel FROM kjoreplan_items WHERE id = ?', [annetPunkt]))[0][0].tittel;
        sjekk('et punkt i et annet møte: 404, og det er urørt', [
            (await endrePunkt({ tittel: 'Kapret' }, annetPunkt)).json.feil,
            (await api(A, `moter/${lysId}/kjoreplan/${annetPunkt}`, { nokkel: lys, metode: 'DELETE' })).json.feil,
            (await pool.query('SELECT tittel FROM kjoreplan_items WHERE id = ?', [annetPunkt]))[0][0].tittel,
        ], ['finnes-ikke', 'finnes-ikke', annetTittel]);

        const [forstId, andreId] = (await planI()).map((p) => p.id);
        r = await api(A, `moter/${lysId}/kjoreplan/rekkefolge`, { nokkel: lys, metode: 'PUT', kropp: { punkter: [andreId, forstId] } });
        sjekk('ny rekkefølge, med klokkeslettene', [r.status, r.json.kjoreplan && r.json.kjoreplan.map((p) => [p.id, p.start])], [200, [[andreId, '11:00'], [forstId, '11:05']]]);
        await meetingsRepo.settOvelse(A.tenantId, lysId, { dato: nyDato, tid: '09:00' });
        r = await nyttPunkt({ tittel: 'Lydsjekk', ovelse: true });
        const ovelsePunkt = (r.json && r.json.punkt && r.json.punkt.id) || 0;
        sjekk('et punkt i øvelsen; en rekkefølge som blander øvelsen og møtet eller har et annet møtes punkt: 400 `punkt`', [
            (await planI()).filter((p) => p.er_ovelse).map((p) => p.tittel),
            (await api(A, `moter/${lysId}/kjoreplan/rekkefolge`, { nokkel: lys, metode: 'PUT', kropp: { punkter: [forstId, ovelsePunkt] } })).json.feil,
            (await api(A, `moter/${lysId}/kjoreplan/rekkefolge`, { nokkel: lys, metode: 'PUT', kropp: { punkter: [forstId, annetPunkt] } })).json,
        ], [['Lydsjekk'], 'punkt', { ok: false, feil: 'punkt', punkt: annetPunkt }]);
        r = await api(A, `moter/${lysId}/kjoreplan/${forstId}`, { nokkel: lys, metode: 'DELETE' });
        sjekk('slette et punkt, og en gang til: 404', [r.status, (await planI()).some((p) => p.id === forstId),
            (await api(A, `moter/${lysId}/kjoreplan/${forstId}`, { nokkel: lys, metode: 'DELETE' })).status, (await sistLogget('plan.punktSlettet')).bruker_navn], [200, false, 404, 'Lys (API)']);

        // ---------------------------------------------------------------
        overskrift('Bolker (v1.106): lese-API-et viser dem, skrive-API-et lager eller flytter ingenting inn eller ut');
        // ---------------------------------------------------------------
        {
            const bm = await meetingsRepo.opprett(A.tenantId, { dato: nyDato, tid: '11:00', tittel: 'Bolkmøtet', notat: '' });
            const velkommen = await meetingsRepo.leggTilPunkt(A.tenantId, bm, { tittel: 'Velkommen', type: 'annet', varighetMin: 5 });
            const bolk = await meetingsRepo.leggTilPunkt(A.tenantId, bm, { tittel: 'Lovsang', type: 'bolk', varighetMin: 15, lovsangFyller: true });
            const barn1 = await meetingsRepo.leggTilPunkt(A.tenantId, bm, { tittel: 'Barn 1', type: 'annet', varighetMin: 5, bolkId: bolk });
            const barn2 = await meetingsRepo.leggTilPunkt(A.tenantId, bm, { tittel: 'Barn 2', type: 'annet', varighetMin: 4, bolkId: bolk });
            const tale = await meetingsRepo.leggTilPunkt(A.tenantId, bm, { tittel: 'Tale', type: 'tale', varighetMin: 20 });
            const rader = async () => (await pool.query('SELECT id, tittel, type, forelder_id AS bolk, varighet_min AS min FROM kjoreplan_items WHERE meeting_id = ? ORDER BY rekkefolge', [bm]))[0].map((x) => ({ ...x }));
            const titler = async () => (await rader()).map((x) => x.tittel);
            r = await api(A, `moter/${bm}`, { nokkel: bareLes });
            const plan = (r.json && r.json.mote && r.json.mote.kjoreplan) || [];
            sjekk('lese-API-et: bolken med type, «Lovsang kan fylle» og punktene inni med bolkId, og klokkeslettene',
                plan.map((p) => [p.tittel, p.type, p.bolkId, p.lovsangFyller, p.start]),
                [['Velkommen', 'annet', null, false, '11:00'], ['Lovsang', 'bolk', null, true, '11:05'], ['Barn 1', 'annet', bolk, false, '11:05'],
                    ['Barn 2', 'annet', bolk, false, '11:10'], ['Tale', 'tale', null, false, '11:14']]);
            // Eksempelet i dokumentasjonen har hvert felt et punkt har i svaret, på begge språk.
            const nokler = Object.keys(plan[0] || {});
            const manglerI = (sprak) => {
                const tekst = require('fs').readFileSync(require('path').join(__dirname, '..', 'juss', sprak, 'api.md'), 'utf8');
                const eksempel = (tekst.match(/"kjoreplan": \[[\s\S]*?\n {4}\],/) || [''])[0];
                return nokler.filter((n) => !eksempel.includes(`"${n}"`)).concat(['bolkId', 'lovsangFyller', '`bolk`'].filter((n) => !tekst.includes(n)));
            };
            sjekk('API-dokumentasjonens eksempel og tekst har feltene for bolker, på begge språk', [nokler.includes('bolkId'), manglerI('nb'), manglerI('en')], [true, [], []]);

            const nytt = (kropp) => api(A, `moter/${bm}/kjoreplan`, { nokkel: lys, metode: 'POST', kropp });
            const endre = (id, kropp) => api(A, `moter/${bm}/kjoreplan/${id}`, { nokkel: lys, metode: 'PATCH', kropp });
            const rekke = (punkter) => api(A, `moter/${bm}/kjoreplan/rekkefolge`, { nokkel: lys, metode: 'PUT', kropp: { punkter } });
            const for_ = await rader();
            sjekk('skrive-API-et lager ingen bolk, gjør ingen bolk om til noe annet og ingenting om til en bolk', [
                (await nytt({ tittel: 'Ny bolk', type: 'bolk' })).json.felt, (await endre(bolk, { type: 'sang' })).json.felt,
                (await endre(velkommen, { type: 'bolk' })).json.felt, await rader(),
            ], ['type', 'type', 'type', for_]);
            r = await endre(barn1, { varighetMin: 6, tittel: 'Barn én' });
            sjekk('et punkt inni bolken endres og blir stående i bolken', [r.status, r.json.punkt && r.json.punkt.bolkId, (await rader()).find((x) => x.id === barn1)],
                [200, bolk, { id: barn1, tittel: 'Barn én', type: 'annet', bolk, min: 6 }]);
            r = await nytt({ tittel: 'Etter bolken', varighetMin: 2, etter: bolk });
            const etterBolken = (r.json && r.json.punkt && r.json.punkt.id) || 0;
            sjekk('et nytt punkt «etter» bolken: etter alt bolken har, og ikke inni den', [r.status, await titler(), (await rader()).find((x) => x.id === etterBolken)?.bolk],
                [201, ['Velkommen', 'Lovsang', 'Barn én', 'Barn 2', 'Etter bolken', 'Tale'], null]);
            sjekk('«etter» et punkt inni bolken: 400 `punkt`, og ingenting lagt til', [(await nytt({ tittel: 'Inni', etter: barn2 })).json, (await rader()).length],
                [{ ok: false, feil: 'punkt', punkt: barn2 }, 6]);
            r = await rekke([tale, bolk, velkommen]);
            sjekk('ny rekkefølge øverst: bolken flyttes med innholdet', [r.status, await titler(), r.json.kjoreplan && r.json.kjoreplan.map((p) => p.tittel)],
                [200, ['Tale', 'Lovsang', 'Barn én', 'Barn 2', 'Velkommen', 'Etter bolken'], ['Tale', 'Lovsang', 'Barn én', 'Barn 2', 'Velkommen', 'Etter bolken']]);
            r = await rekke([barn2, barn1]);
            sjekk('ny rekkefølge inni bolken', [r.status, await titler()], [200, ['Tale', 'Lovsang', 'Barn 2', 'Barn én', 'Velkommen', 'Etter bolken']]);
            const forBlandet = await titler();
            sjekk('en rekkefølge med punkter fra to nivåer: 400 `punkt` med det første som ikke hører til, og ingenting flyttet', [
                (await rekke([velkommen, barn1])).json, (await rekke([barn1, tale])).json, await titler(),
            ], [{ ok: false, feil: 'punkt', punkt: barn1 }, { ok: false, feil: 'punkt', punkt: tale }, forBlandet]);
            // Slettes bolken, slettes punktene inni, og filene deres på disken. En fil på et annet punkt står.
            const fs = require('fs');
            const vedlegg = require('../src/vedlegg');
            const vedleggRepo = require('../src/repos/kjoreplanVedlegg');
            const fil = async (punktId) => {
                const lagret = await vedlegg.lagre(A.tenantId, punktId, { originalname: 'noter.pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') });
                await vedleggRepo.opprett(A.tenantId, punktId, { type: 'node', etikett: '', opprinneligNavn: 'noter.pdf', lagretFilnavn: lagret, mimetype: 'application/pdf', storrelseBytes: 15, lastetOppAv: null });
                return vedlegg.stiTil(A.tenantId, punktId, lagret);
            };
            const barnFil = await fil(barn1);
            const taleFil = await fil(tale);
            r = await api(A, `moter/${bm}/kjoreplan/${bolk}`, { nokkel: lys, metode: 'DELETE' });
            sjekk('slette bolken: punktene inni og filene deres er borte, et annet punkts fil står', [r.status, await titler(), fs.existsSync(barnFil), fs.existsSync(taleFil)],
                [200, ['Tale', 'Velkommen', 'Etter bolken'], false, true]);
            await api(A, `moter/${bm}/kjoreplan/${tale}`, { nokkel: lys, metode: 'DELETE' });
        }

        await pool.query("INSERT INTO tenant_moduler_av (tenant_id, modul, niva) VALUES (?, 'kjoreplan', 'master'), (?, 'sanger', 'master')", [A.tenantId, A.tenantId]);
        sjekk('uten Kjøreplan og Sanger: 404 for punktene og sangene, og møtene virker', [
            (await nyttPunkt({ tittel: 'X' })).json.feil, (await api(A, 'sanger', { nokkel: lys, metode: 'POST', kropp: { tittel: 'X' } })).json.feil,
            (await api(A, `moter/${lysId}`, { nokkel: lys, metode: 'PATCH', kropp: { tittel: 'Uten kjøreplan' } })).status,
        ], ['modul', 'modul', 200]);
        await pool.query('DELETE FROM tenant_moduler_av WHERE tenant_id = ?', [A.tenantId]);
        await pool.query('UPDATE tenants SET demo_utloper = NOW() + INTERVAL 1 DAY WHERE id = ?', [A.tenantId]);
        sjekk('i en demo er skrive-API-et stengt', (await api(A, 'moter', { nokkel: lys, metode: 'POST', kropp: nyttFraLys })).status, 403);
        await pool.query('UPDATE tenants SET demo_utloper = NULL WHERE id = ?', [A.tenantId]);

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
