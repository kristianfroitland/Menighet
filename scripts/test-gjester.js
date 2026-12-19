/**
 * Gjester (v1.109, migrering 096, docs/superpowers/specs/2026-12-19-gjester-design.md).
 *
 * En gjest er en rad i `users` med status 'gjest' og uten e-post: den kan settes på bemanningen, huskes under Personer og
 * inviteres senere, men logger aldri inn og får aldri varsler. Et møte kan deles med gjester gjennom en hemmelig lenke
 * (`/t/<menighet>/gjest/<nøkkel>`) som viser kjøreplanen og live uten innlogging, til og med to dager etter møtet.
 *
 * Egen server og egne organisasjoner (`zz-gjs-`). Alt testen sletter, er dens egne organisasjoner (CASCADE) og kontoene den
 * selv har laget.
 *
 *   npm run test-gjester
 */
require('dotenv').config();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const meetingsRepo = require('../src/repos/meetings');
const staffingRepo = require('../src/repos/staffingRoles');
const varslerRepo = require('../src/repos/varsler');
const { lagTeller, lagOkt, csrfFra, startServer } = require('./testhjelp');

const PREFIKS = 'zz-gjs-';
const PASSORD = 'Testpassord123!';
const GJEST = 'Gjest Gjestesen';
const teller = lagTeller();
const sjekk = teller.sjekk.bind(teller);
const { overskrift, oppsummer } = teller;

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
    const tenantId = await tenantsRepo.opprett({ slug, navn: `Zz Gjs ${navn}`, kalenderDomene: 'test.local', opprettetAv: null });
    const o = { tenantId, slug, B: `/t/${slug}` };
    const hash = bcrypt.hashSync(PASSORD, 4);
    for (const [nokkel, visNavn, rolle] of personer) {
        const u = await usersRepo.opprettInvitasjon(tenantId, { navn: visNavn, epost: `${nokkel}@${slug}.local`, rolle });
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

/** Feilmeldingen fra en spørring som skal feile, eller null når den gikk gjennom. */
async function feilFra(sql, verdier) {
    try {
        await pool.query(sql, verdier);
        return null;
    } catch (e) {
        return e.message;
    }
}

async function main() {
    const ryddet = await ryddBort();
    if (ryddet) console.log(`(ryddet bort ${ryddet} gammel testorganisasjon(er))`);
    const A = await lagOrganisasjon('a', [['admin', 'Admin', 'admin'], ['ansatt', 'Arne Ansatt', 'ansatt'], ['leder', 'Lise Leder', 'moteleder'],
        ['ssleder', 'Siri Søndagsskole', 'sondagsskoleleder'], ['medlem', 'Mona Medlem', 'member'], ['annen', 'Anders Annen', 'member']]);
    const Bo = await lagOrganisasjon('b', [['admin', 'Admin B', 'admin']]);

    overskrift('Gjesten i databasen (v1.109)');
    const [kolonner] = await pool.query('SHOW FULL COLUMNS FROM users');
    const kol = (navn) => kolonner.find((k) => k.Field === navn) || {};
    sjekk('migrering 096: epost kan være NULL og har samme sortering som navn (den er ikke byttet), og status har «gjest»',
        [kol('epost').Null, kol('epost').Collation === kol('navn').Collation, /'gjest'/.test(kol('status').Type), kol('status').Default],
        ['YES', true, true, 'invited']);
    const [mkol] = await pool.query("SHOW FULL COLUMNS FROM meetings WHERE Field = 'gjest_nokkel'");
    const [mindeks] = await pool.query("SHOW INDEX FROM meetings WHERE Key_name = 'uniq_meetings_gjest_nokkel'");
    sjekk('...og meetings.gjest_nokkel (ascii_bin, unik)', [mkol[0] && mkol[0].Collation, mkol[0] && mkol[0].Null, mindeks.length === 1 && mindeks[0].Non_unique],
        ['ascii_bin', 'YES', 0]);
    const medEpost = await feilFra("INSERT INTO users (tenant_id, navn, epost, rolle, status) VALUES (?, 'Feil gjest', 'feil@zz-gjs-x.local', 'member', 'gjest')", [A.tenantId]);
    const utenEpost = await feilFra("INSERT INTO users (tenant_id, navn, epost, rolle, status) VALUES (?, 'Feil person', NULL, 'member', 'active')", [A.tenantId]);
    sjekk('en gjest med e-post og en vanlig person uten, stoppes av chk_users_gjest_epost',
        [/chk_users_gjest_epost/.test(medEpost || ''), /chk_users_gjest_epost/.test(utenEpost || '')], [true, true]);

    const g1 = await usersRepo.opprettGjest(A.tenantId, GJEST);
    const g2 = await usersRepo.opprettGjest(A.tenantId, `  ${GJEST.toUpperCase()}  `);
    sjekk('opprettGjest: ny gjest, og samme navn med en annen skrivemåte og mellomrom gir den samme',
        [g1 && g1.ny, Number.isInteger(g1 && g1.id), g2 && g2.id === g1.id, g2 && g2.ny], [true, true, true, false]);
    sjekk('...tomt navn gir null', [await usersRepo.opprettGjest(A.tenantId, ''), await usersRepo.opprettGjest(A.tenantId, '   '), await usersRepo.opprettGjest(A.tenantId, null)],
        [null, null, null]);
    const lang = await usersRepo.opprettGjest(A.tenantId, 'L'.repeat(300));
    sjekk('...et navn på 300 tegn kortes til 255', (await usersRepo.finn(A.tenantId, lang.id)).navn.length, 255);
    const samtidige = await Promise.all([1, 2, 3].map(() => usersRepo.opprettGjest(A.tenantId, 'Kari Samtidig')));
    const [[{ antallKari }]] = await pool.query("SELECT COUNT(*) AS antallKari FROM users WHERE tenant_id = ? AND navn = 'Kari Samtidig'", [A.tenantId]);
    sjekk('...tre samtidige med samme navn gir én gjest', [new Set(samtidige.map((s) => s.id)).size, antallKari, samtidige.filter((s) => s.ny).length], [1, 1, 1]);
    const iB = await usersRepo.opprettGjest(Bo.tenantId, GJEST);
    sjekk('...en annen organisasjon får sin egen', [iB.ny, iB.id !== g1.id], [true, true]);
    const gjest = await usersRepo.finn(A.tenantId, g1.id);
    sjekk('finn gir status «gjest», ingen e-post, ingen konto og rollen member',
        [gjest.status, gjest.epost, gjest.konto_id, gjest.rolle, gjest.navn], ['gjest', null, null, 'member', GJEST]);
    sjekk('en gjest i en annen organisasjon finnes ikke her', await usersRepo.finn(A.tenantId, iB.id), null);

    await staffingRepo.opprett(A.tenantId, 'Tale');
    const tale = (await staffingRepo.hentAlle(A.tenantId)).find((r) => r.navn === 'Tale').id;
    const M = await meetingsRepo.opprett(A.tenantId, { dato: '2099-11-01', tid: '11:00', tittel: 'Gjestemøtet', notat: '' });
    await meetingsRepo.settTildelinger(A.tenantId, M, [{ roleId: tale, userId: g1.id }, { roleId: tale, userId: A.medlem }]);
    const svar = async (userId) => ((await pool.query('SELECT svar FROM tildelinger WHERE meeting_id = ? AND user_id = ?', [M, userId]))[0][0] || {}).svar;
    sjekk('på et møte i en menighet med ja/nei: gjesten er bekreftet med én gang, en vanlig person venter', [await svar(g1.id), await svar(A.medlem)],
        ['bekreftet', 'venter']);
    await pool.query("UPDATE tildelinger SET svar = 'venter' WHERE meeting_id = ? AND user_id = ?", [M, g1.id]);
    await meetingsRepo.settTildelinger(A.tenantId, M, [{ roleId: tale, userId: g1.id }, { roleId: tale, userId: A.medlem }]);
    sjekk('...en plass som fantes, beholder svaret (som i dag)', await svar(g1.id), 'venter');

    const antallVarsler = async (userId) => (await pool.query('SELECT COUNT(*) AS n FROM varsler WHERE user_id = ?', [userId]))[0][0].n;
    await varslerRepo.opprett(A.tenantId, { userId: g1.id, type: 'bemanning', tekst: 'Til gjesten', lenke: `${A.B}/mote/${M}` });
    await varslerRepo.opprett(A.tenantId, { userId: A.medlem, type: 'bemanning', tekst: 'Til medlemmet', lenke: `${A.B}/mote/${M}` });
    await varslerRepo.opprett(A.tenantId, { userId: A.medlem, fraUserId: A.medlem, type: 'bemanning', tekst: 'Til seg selv' });
    await varslerRepo.opprett(Bo.tenantId, { userId: A.medlem, type: 'bemanning', tekst: 'Fra feil organisasjon' });
    sjekk('varsler: ingen til gjesten, ett til en vanlig person (ikke til seg selv, ikke fra en annen organisasjon)',
        [await antallVarsler(g1.id), await antallVarsler(A.medlem)], [0, 1]);

    const server = await startServer({ SMTP2GO_API_KEY: '', LIVE_SJEKK_MS: '300' });
    const { basis } = server;
    console.log(`(starter egen server på ${basis})`);
    try {
        const admin = await loggInn(basis, A, 'admin');

        overskrift('Gjesten og chatten (v1.109)');
        let side = (await admin.hent(`${A.B}/chat`)).tekst;
        sjekk('ny samtale: gjesten står ikke blant personene (en vanlig person gjør)', [side.includes(GJEST), side.includes('Anders Annen')], [false, true]);
        const csrf = csrfFra(side);
        const deltakerRader = async (userId) => (await pool.query('SELECT COUNT(*) AS n FROM samtale_deltakere WHERE user_id = ?', [userId]))[0][0].n;
        let r = await admin.post(`${A.B}/chat/direkte`, { csrf, motpartId: g1.id });
        sjekk('en direktesamtale med gjesten lages ikke', [r.sted, await deltakerRader(g1.id)], [`${A.B}/chat`, 0]);
        r = await admin.post(`${A.B}/chat/gruppe`, { csrf, navn: 'Med gjest', deltakere: [String(g1.id), String(A.medlem)] });
        const [[gruppe]] = await pool.query("SELECT id FROM samtaler WHERE tenant_id = ? AND navn = 'Med gjest'", [A.tenantId]);
        const [medIGruppe] = gruppe ? await pool.query('SELECT user_id FROM samtale_deltakere WHERE samtale_id = ? ORDER BY user_id', [gruppe.id]) : [[]];
        sjekk('en gruppe med gjesten blant deltakerne: gruppen lages uten gjesten', [!!gruppe, medIGruppe.map((d) => d.user_id)],
            [true, [A.admin, A.medlem].sort((a, b) => a - b)]);
        side = (await admin.hent(`${A.B}/chat/${gruppe.id}`)).tekst;
        sjekk('...samtalens «legg til» har ikke gjesten (en vanlig person som ikke er med, står der)', [side.includes(GJEST), side.includes('Anders Annen')], [false, true]);
        await admin.post(`${A.B}/chat/${gruppe.id}/deltakere`, { csrf, deltakere: [String(g1.id), String(A.annen)] });
        sjekk('...og en POST med gjestens id legger den ikke til (en vanlig person legges til)', [await deltakerRader(g1.id), await deltakerRader(A.annen)], [0, 1]);

        overskrift('Legg til som gjest (v1.109)');
        const okter = { admin };
        const csrfFor = {};
        for (const n of ['ansatt', 'leder', 'ssleder', 'medlem']) okter[n] = await loggInn(basis, A, n);
        for (const n of Object.keys(okter)) csrfFor[n] = csrfFra((await okter[n].hent(A.B + '/min-konto')).tekst);
        const adminB = await loggInn(basis, Bo, 'admin');
        const csrfB = csrfFra((await adminB.hent(Bo.B + '/min-konto')).tekst);
        const postJson = (okt, sti, data) => okt.hent(sti, { method: 'POST', body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } });
        const json = (r) => { try { return JSON.parse(r.tekst); } catch (e) { return null; } };
        const gjesterMedNavn = async (navn, tenantId = A.tenantId) =>
            (await pool.query("SELECT id FROM users WHERE tenant_id = ? AND status = 'gjest' AND navn = ?", [tenantId, navn]))[0].map((x) => x.id);
        const svarFra = {};
        for (const n of ['admin', 'ansatt', 'leder', 'ssleder']) {
            const navn = `Gjest fra ${n}`;
            const r = await postJson(okter[n], `${A.B}/gjester`, { csrf: csrfFor[n], navn });
            const d = json(r) || {};
            svarFra[n] = [r.status, d.ok, d.navn, d.ny, (await gjesterMedNavn(navn)).length === 1 && (await gjesterMedNavn(navn))[0] === d.id];
        }
        sjekk('admin, ansatt, møteleder og søndagsskoleleder legger til en gjest (200 med id, navn og ny)', svarFra, {
            admin: [200, true, 'Gjest fra admin', true, true], ansatt: [200, true, 'Gjest fra ansatt', true, true],
            leder: [200, true, 'Gjest fra leder', true, true], ssleder: [200, true, 'Gjest fra ssleder', true, true] });
        let rr = await postJson(okter.medlem, `${A.B}/gjester`, { csrf: csrfFor.medlem, navn: 'Gjest fra medlem' });
        const utenOkt = await postJson(lagOkt(basis), `${A.B}/gjester`, { navn: 'Gjest uten økt' });
        sjekk('et medlem får 403, og uten innlogging sendes man til innloggingen; ingen gjest',
            [rr.status, utenOkt.status, (utenOkt.sted || '').endsWith('/logg-inn'), (await gjesterMedNavn('Gjest fra medlem')).length, (await gjesterMedNavn('Gjest uten økt')).length],
            [403, 302, true, 0, 0]);
        const uten = await postJson(admin, `${A.B}/gjester`, { navn: 'Gjest uten csrf' });
        const feilCsrf = await postJson(admin, `${A.B}/gjester`, { csrf: 'feil', navn: 'Gjest uten csrf' });
        const skjema = await admin.post(`${A.B}/gjester`, { navn: 'Gjest uten csrf' });
        sjekk('uten og med feil CSRF (også som skjema): 403 csrf og ingen gjest',
            [uten.status, json(uten), feilCsrf.status, skjema.status, (await gjesterMedNavn('Gjest uten csrf')).length],
            [403, { ok: false, feil: 'csrf' }, 403, 403, 0]);
        rr = await admin.post(`${A.B}/gjester`, { csrf: csrfFor.admin, navn: 'Gjest fra skjema' });
        sjekk('...med riktig CSRF som skjema går det også', [rr.status, (await gjesterMedNavn('Gjest fra skjema')).length], [200, 1]);
        sjekk('tomt navn, bare mellomrom og et navn som ikke er tekst: 400 navn',
            [json(await postJson(admin, `${A.B}/gjester`, { csrf: csrfFor.admin, navn: '' })),
                (await postJson(admin, `${A.B}/gjester`, { csrf: csrfFor.admin, navn: '   ' })).status,
                (await postJson(admin, `${A.B}/gjester`, { csrf: csrfFor.admin, navn: ['a', 'b'] })).status,
                (await postJson(admin, `${A.B}/gjester`, { csrf: csrfFor.admin })).status],
            [{ ok: false, feil: 'navn' }, 400, 400, 400]);
        const igjen = json(await postJson(okter.leder, `${A.B}/gjester`, { csrf: csrfFor.leder, navn: ' gjest FRA admin ' })) || {};
        sjekk('samme navn en gang til (annen skrivemåte) gir den samme gjesten, med ny: false', [igjen.id, igjen.ny, igjen.navn],
            [(await gjesterMedNavn('Gjest fra admin'))[0], false, 'Gjest fra admin']);
        const tre = await Promise.all([1, 2, 3].map(() => postJson(admin, `${A.B}/gjester`, { csrf: csrfFor.admin, navn: 'Dobbeltklikk Dahl' })));
        sjekk('tre samtidige (dobbeltklikk) gir én gjest', [tre.map((x) => x.status), new Set(tre.map((x) => (json(x) || {}).id)).size, (await gjesterMedNavn('Dobbeltklikk Dahl')).length],
            [[200, 200, 200], 1, 1]);
        const loggLagtTil = async () => (await pool.query("SELECT verdier FROM aktivitetslogg WHERE tenant_id = ? AND handling = 'gjest.lagtTil'", [A.tenantId]))[0]
            .map((x) => JSON.parse(x.verdier).navn);
        sjekk('aktivitetsloggen har «gjest lagt til» én gang per ny gjest (ikke når den fantes)',
            (await loggLagtTil()).filter((n) => n === 'Dobbeltklikk Dahl' || n === 'Gjest fra admin').length, 2);
        rr = await postJson(adminB, `${A.B}/gjester`, { csrf: csrfB, navn: 'Gjest fra B' });
        sjekk('en økt fra en annen organisasjon lager ingenting (her eller der)',
            [rr.status, (await gjesterMedNavn('Gjest fra B')).length, (await gjesterMedNavn('Gjest fra B', Bo.tenantId)).length], [302, 0, 0]);
        await tenantsRepo.settModulerAv(A.tenantId, 'master', ['bemanning', 'sondagsskole']);
        rr = await postJson(admin, `${A.B}/gjester`, { csrf: csrfFor.admin, navn: 'Gjest uten moduler' });
        await tenantsRepo.settModulerAv(A.tenantId, 'master', []);
        sjekk('med Bemanning og Søndagsskole av: 404 og ingen gjest', [rr.status, (await gjesterMedNavn('Gjest uten moduler')).length], [404, 0]);

        // Gjesten på møtet, gjennom de tre velgerne og skrive-API-et.
        const fraLeder = (await gjesterMedNavn('Gjest fra leder'))[0];
        const fraSs = (await gjesterMedNavn('Gjest fra ssleder'))[0];
        const fraAnsatt = (await gjesterMedNavn('Gjest fra ansatt'))[0];
        await staffingRepo.opprett(A.tenantId, 'Barnekor', 'sondagsskole');
        const barnekor = (await staffingRepo.hentAlle(A.tenantId)).find((r) => r.navn === 'Barnekor').id;
        const M2 = await meetingsRepo.opprett(A.tenantId, { dato: '2099-11-08', tid: '11:00', tittel: 'Møte med gjester', notat: '' });
        await admin.post(`${A.B}/mote/${M2}/oppdater-bemanning`, { csrf: csrfFor.admin, [`rolle_${tale}_personer`]: [String(g1.id)] });
        const paMotet = async (moteId) => (await pool.query('SELECT role_id, user_id, svar FROM tildelinger WHERE meeting_id = ? ORDER BY role_id, user_id', [moteId]))[0]
            .map((x) => [x.role_id, x.user_id, x.svar]);
        sjekk('møtets bemanningsskjema setter gjesten på (bekreftet)', await paMotet(M2), [[tale, g1.id, 'bekreftet']]);
        rr = await postJson(admin, `${A.B}/admin/matrise/bemanning`, { csrf: csrfFor.admin, moteId: M2, roleId: tale, userIder: [g1.id, fraLeder] });
        sjekk('matrisen setter gjester på', [rr.status, (await paMotet(M2)).filter((x) => x[0] === tale).map((x) => x[1])],
            [200, [g1.id, fraLeder].sort((a, b) => a - b)]);
        rr = await postJson(okter.ssleder, `${A.B}/sondagsskole/bemanning`, { csrf: csrfFor.ssleder, moteId: M2, roleId: barnekor, userIder: [fraSs] });
        sjekk('søndagsskolen setter en gjest på', [rr.status, (await paMotet(M2)).filter((x) => x[0] === barnekor).map((x) => x[1])], [200, [fraSs]]);
        const program = (await admin.hent(`${A.B}/mote/${M2}/program`)).tekst;
        sjekk('gjestene står i programmet', [program.includes(GJEST), program.includes('Gjest fra leder'), program.includes('Gjest fra ssleder')], [true, true, true]);
        const Ix = require('../src/repos/integrasjoner');
        const skriv = await Ix.lagNokkel(A.tenantId, { navn: 'Gjestetest', omfang: ['moter', 'moter-skriv'] });
        rr = await fetch(`${basis}${A.B}/api/v1/moter/${M2}/bemanning`, {
            method: 'PUT', headers: { Authorization: `Bearer ${skriv.nokkel}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ roller: [{ rolle: tale, personer: [fraAnsatt] }] }),
        });
        sjekk('skrive-API-et setter en gjest på bemanningen', [rr.status, (await paMotet(M2)).filter((x) => x[0] === tale).map((x) => x[1])], [200, [fraAnsatt]]);
    } finally {
        await server.stopp();
        await ryddBort();
        await pool.end();
    }
    process.exitCode = oppsummer();
}

main().catch((feil) => {
    console.error(feil);
    process.exit(1);
});
