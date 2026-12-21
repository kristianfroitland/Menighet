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
const nb = require('../locales/nb.json');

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

    overskrift('Gjestelenken uten database (v1.109)');
    const gjestelenke = require('../src/gjestelenke');
    const nokkel1 = gjestelenke.lagNokkel();
    sjekk('lagNokkel: 64 heks, ny hver gang; avtrykk: 32 heks, likt for samme nøkkel',
        [/^[a-f0-9]{64}$/.test(nokkel1), nokkel1 !== gjestelenke.lagNokkel(), /^[a-f0-9]{32}$/.test(gjestelenke.avtrykk(nokkel1)),
            gjestelenke.avtrykk(nokkel1) === gjestelenke.avtrykk(nokkel1), gjestelenke.avtrykk(nokkel1) !== gjestelenke.avtrykk(gjestelenke.lagNokkel())],
        [true, true, true, true, true]);
    sjekk('gyldigTil: to dager etter møtet (over nyttår), erGyldig til og med den dagen',
        [gjestelenke.gyldigTil('2026-12-31'), gjestelenke.erGyldig('2026-12-31', '2026-12-31'), gjestelenke.erGyldig('2026-12-31', '2027-01-02'),
            gjestelenke.erGyldig('2026-12-31', '2027-01-03'), gjestelenke.erGyldig('2026-12-31', '2026-11-01')],
        ['2027-01-02', true, true, false, true]);
    const proveMote = {
        id: 1, dato: '2026-12-20', tid: '11:00', tittel: 'Prøvemøte', notat: 'Kom i god tid', planPublisert: true, serieId: 9,
        tildelinger: [{ id: 1, roleId: 2, userId: 5, svar: 'avslatt', svarNotat: 'syk, ring kari@zz-gjs.test' }],
        kjoreplan: [
            { id: 10, tittel: 'Velkommen', type: 'annet', varighetMin: 5, notat: 'Mikrofon 2', toneart: 'D', bolkId: null, rolleIder: [3] },
            { id: 11, tittel: 'Lovsang', type: 'bolk', varighetMin: 15, notat: '', toneart: '', bolkId: null, lovsangFyller: true },
            { id: 12, tittel: 'Amazing Grace', type: 'sang', varighetMin: 4, notat: '', toneart: 'G', bolkId: 11, chordproTekst: '[G]Amazing grace, how sweet', artist: 'John Newton', ccliNummer: '22025', sangId: 7 },
            { id: 13, tittel: 'Tale', type: 'tale', varighetMin: 25, notat: '', toneart: '', bolkId: null },
        ],
        ovelse: { dato: '2026-12-20', tid: '09:00', punkter: [{ id: 20, tittel: 'Lydsjekk', type: 'annet', varighetMin: 30, notat: 'Alle kanaler', toneart: '', bolkId: null }] },
    };
    const side1 = gjestelenke.tilSide(proveMote, { t: (k) => `[${k}]` });
    const PUNKT = ['bolkId', 'id', 'notat', 'start', 'tittel', 'toneart', 'typeKey', 'typeNavn', 'varighetMin'];
    sjekk('tilSide: nøyaktig feltene i GjesteData og Punkt (en hviteliste)',
        [Object.keys(side1).sort(), [...new Set(side1.punkter.map((x) => Object.keys(x).sort().join()))], Object.keys(side1.ovelse).sort(),
            Object.keys(side1.ovelse.punkter[0]).sort()],
        [['dato', 'info', 'ovelse', 'planSkjult', 'punkter', 'tid', 'tittel'], [PUNKT.join()], ['dato', 'punkter', 'tid'], PUNKT]);
    sjekk('...klokkeslett som programmet (bolken får sitt første punkt), toneart bare på sanger, typenavn fra t(), bolken og punktene inni',
        side1.punkter.map((x) => [x.tittel, x.start, x.typeKey, x.typeNavn, x.toneart, x.bolkId]),
        [['Velkommen', '11:00', 'annet', '[type.annet]', null, null], ['Lovsang', '11:05', 'bolk', '[type.bolk]', null, null],
            ['Amazing Grace', '11:05', 'sang', '[type.sang]', 'G', 11], ['Tale', '11:09', 'tale', '[type.tale]', null, null]]);
    sjekk('...møtet, informasjonen og øvelsen', [side1.tittel, side1.dato, side1.tid, side1.info, side1.planSkjult, side1.ovelse.tid, side1.ovelse.punkter[0].start],
        ['Prøvemøte', '2026-12-20', '11:00', 'Kom i god tid', false, '09:00', '09:00']);
    const json1 = JSON.stringify(side1);
    sjekk('...ingen bemanning, e-post, sangtekst, artist, CCLI eller roller', [/@|tildelinger|Amazing grace, how|Newton|22025|rolleIder|serieId|sangId/.test(json1)], [false]);
    const skjultSide = gjestelenke.tilSide({ ...proveMote, kjoreplan: [], ovelse: { ...proveMote.ovelse, punkter: [] }, planSkjult: true }, { t: (k) => k });
    sjekk('...en skjult kjøreplan (utkast): ingen punkter og ingen øvelse, men møtet og informasjonen',
        [skjultSide.planSkjult, skjultSide.punkter, skjultSide.ovelse, skjultSide.tittel, skjultSide.info], [true, [], null, 'Prøvemøte', 'Kom i god tid']);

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

        overskrift('Gjestene under Personer (v1.109)');
        const P = `${A.B}/admin-personer`;
        const rad = async (id) => ((await pool.query(
            'SELECT id, navn, epost, status, konto_id, invite_token, lenke_kun_epost FROM users WHERE id = ?', [id]))[0][0]) || null;
        const ny = async (navn) => (await usersRepo.opprettGjest(A.tenantId, navn)).id;
        const plasser = async (userId) => (await pool.query('SELECT meeting_id, role_id FROM tildelinger WHERE user_id = ? ORDER BY 1, 2', [userId]))[0]
            .map((x) => [x.meeting_id, x.role_id]);
        const logg = async (handling) => (await pool.query('SELECT verdier FROM aktivitetslogg WHERE tenant_id = ? AND handling = ? ORDER BY id', [A.tenantId, handling]))[0]
            .map((x) => JSON.parse(x.verdier).navn);
        // Delen for gjester står etter lista over personer, i et eget kort.
        const deler = (html) => {
            const [forGjester, gjestedel] = html.split('id="gjester"');
            return { liste: (forGjester.split(nb['persadm.allePersoner'])[1] || ''), gjester: gjestedel || '' };
        };
        let pers = deler((await admin.hent(P)).tekst);
        sjekk('personsiden: gjesten står i delen «Gjester (ikke lagt til som bruker)», ikke i lista over personer (en vanlig person gjør)',
            [pers.gjester.includes(nb['gjest.delTittel']), pers.gjester.includes(GJEST), pers.liste.includes(GJEST), pers.liste.includes('Anders Annen'), pers.gjester.includes('Anders Annen')],
            [true, true, false, true, false]);
        sjekk('...med «Endre navn», «Inviter» og «Slett» (med en advarsel om møtene)',
            [pers.gjester.includes(`${P}/gjest-navn`), pers.gjester.includes(`${P}/gjest-inviter`), pers.gjester.includes(`${P}/slett`),
                pers.gjester.includes(`data-bekreft="${nb['gjest.slettBekreft']}"`)],
            [true, true, true, true]);
        const redigerSide = (await admin.hent(`${P}?rediger=${g1.id}`)).tekst;
        sjekk('...og ?rediger= med en gjest viser ikke skjemaet for en vanlig person', redigerSide.includes(nb['persadm.redigerPerson']), false);

        // Endre navn.
        const navneGjest = await ny('Navnegjest');
        r = await admin.post(`${P}/gjest-navn`, { csrf: csrfFor.admin, id: String(navneGjest), navn: '  Navnegjest Omdøpt  ' });
        sjekk('endre navn: lagres (uten mellomrom rundt), tilbake til gjestene på personsiden', [r.status, (r.sted || '').endsWith('/admin-personer#gjester'), (await rad(navneGjest)).navn],
            [302, true, 'Navnegjest Omdøpt']);
        await admin.post(`${P}/gjest-navn`, { csrf: csrfFor.admin, id: String(navneGjest), navn: '   ' });
        await admin.post(`${P}/gjest-navn`, { csrf: csrfFor.admin, id: String(A.annen), navn: 'Kapret navn' });
        await admin.post(`${P}/gjest-navn`, { csrf: csrfFor.admin, id: String(iB.id), navn: 'Kapret navn' });
        sjekk('...ikke til et tomt navn, ikke på en vanlig person, og ikke på en gjest i en annen organisasjon',
            [(await rad(navneGjest)).navn, (await rad(A.annen)).navn, (await rad(iB.id)).navn], ['Navnegjest Omdøpt', 'Anders Annen', GJEST]);
        await okter.ansatt.post(`${P}/gjest-navn`, { csrf: csrfFor.ansatt, id: String(navneGjest), navn: 'Navnegjest fra ansatt' });
        r = await okter.leder.post(`${P}/gjest-navn`, { csrf: csrfFor.leder, id: String(navneGjest), navn: 'Navnegjest fra leder' });
        sjekk('...en ansatt kan (som med andre personer), en møteleder ikke (403)', [(await rad(navneGjest)).navn, r.status], ['Navnegjest fra ansatt', 403]);

        // Inviter med en ny adresse: samme rad, invitert, plassene står.
        const invGjest = await ny('Invitasjonsgjest');
        const M3 = await meetingsRepo.opprett(A.tenantId, { dato: '2099-11-15', tid: '11:00', tittel: 'Møte med invitert gjest', notat: '' });
        const slettGjest = await ny('Slettgjest');
        await meetingsRepo.settTildelinger(A.tenantId, M3, [{ roleId: tale, userId: invGjest }, { roleId: tale, userId: slettGjest }]);
        const invEpost = `invitert@${A.slug}.local`;
        r = await admin.post(`${P}/gjest-inviter`, { csrf: csrfFor.admin, id: String(invGjest), epost: invEpost });
        let etter = await rad(invGjest);
        sjekk('inviter: samme rad blir invitert med e-posten, en konto og en lenke (vist for admin: e-post går ikke ut her)',
            [(r.sted || '').includes(`invitertId=${invGjest}`), etter.status, etter.epost, !!etter.konto_id, /^[a-f0-9]{64}$/.test(etter.invite_token || ''), Number(etter.lenke_kun_epost)],
            [true, 'invited', invEpost, true, true, 0]);
        sjekk('...plassene på møtene står, og invitasjonslenken vises', [await plasser(invGjest), !!(r.sted && etter.invite_token && (await admin.hent(r.sted)).tekst.includes(`/invite/${etter.invite_token}`))],
            [[[M3, tale]], true]);
        sjekk('...og aktivitetsloggen har «gjest invitert»', (await logg('gjest.invitert')).includes('Invitasjonsgjest'), true);
        pers = deler((await admin.hent(P)).tekst);
        sjekk('...nå står den i lista over personer, ikke blant gjestene', [pers.liste.includes('Invitasjonsgjest'), pers.gjester.includes('Invitasjonsgjest')], [true, false]);

        const finnesGjest = await ny('Finnesgjest');
        r = await admin.post(`${P}/gjest-inviter`, { csrf: csrfFor.admin, id: String(finnesGjest), epost: `medlem@${A.slug}.local` });
        etter = await rad(finnesGjest);
        sjekk('...en adresse som alt finnes i menigheten: ?feil=finnes, og gjesten står urørt',
            [/feil=finnes/.test(r.sted || ''), etter.status, etter.epost, etter.invite_token], [true, 'gjest', null, null]);
        for (const epost of ['', 'a'.repeat(300) + '@zz.local']) await admin.post(`${P}/gjest-inviter`, { csrf: csrfFor.admin, id: String(finnesGjest), epost });
        await admin.post(`${P}/gjest-inviter`, { csrf: csrfFor.admin, id: String(A.annen), epost: `annen2@${A.slug}.local` });
        sjekk('...uten adresse eller for lang: ingenting; og en vanlig person «inviteres» ikke på nytt her',
            [(await rad(finnesGjest)).status, (await rad(A.annen)).epost, (await rad(A.annen)).status], ['gjest', `annen@${A.slug}.local`, 'active']);

        const toGjest = await ny('Samtidiggjest');
        const toEpost = [`samtidig1@${A.slug}.local`, `samtidig2@${A.slug}.local`];
        const to = await Promise.all(toEpost.map((epost) => admin.post(`${P}/gjest-inviter`, { csrf: csrfFor.admin, id: String(toGjest), epost })));
        const [[{ rader: medAdressene }]] = await pool.query('SELECT COUNT(*) AS rader FROM users WHERE tenant_id = ? AND epost IN (?)', [A.tenantId, toEpost]);
        etter = await rad(toGjest);
        sjekk('...to samtidige invitasjoner av samme gjest: ingen feilside, én invitasjon med én lenke (logget én gang), og ingen ny rad',
            [to.map((x) => x.status), etter.status, toEpost.includes(etter.epost), /^[a-f0-9]{64}$/.test(etter.invite_token || ''), medAdressene,
                (await logg('gjest.invitert')).filter((n) => n === 'Samtidiggjest').length],
            [[302, 302], 'invited', true, true, 1, 1]);

        // En bekreftet konto (her personen i den andre menigheten) legges til med én gang, som en vanlig invitasjon.
        await pool.query('UPDATE kontoer SET bekreftet = TRUE WHERE id = (SELECT konto_id FROM users WHERE id = ?)', [Bo.admin]);
        const kontoGjest = await ny('Kontogjest');
        r = await admin.post(`${P}/gjest-inviter`, { csrf: csrfFor.admin, id: String(kontoGjest), epost: `admin@${Bo.slug}.local` });
        etter = await rad(kontoGjest);
        const boKonto = (await rad(Bo.admin)).konto_id;
        sjekk('...en bekreftet konto: aktiv med én gang med kontoen den har, uten lenke (som når en ny person legges til)',
            [(r.sted || '').includes(`lagtTilId=${kontoGjest}`), etter.status, etter.konto_id === boKonto, etter.invite_token, (await logg('gjest.invitert')).includes('Kontogjest')],
            [true, 'active', true, null, true]);

        // De andre knappene for en person rører aldri en gjest (de ville brutt regelen om e-post, eller gitt gjesten en lenke).
        const urortGjest = await ny('Urørtgjest');
        const statuser = [];
        for (const [sti, felter] of [['/lagre', { navn: 'Urørt endret', epost: `urort@${A.slug}.local`, rolle: 'admin' }], ['/deaktiver', {}], ['/reaktiver', {}],
            ['/inviter-pa-nytt', {}], ['/nytt-passord', {}], ['/las-opp', {}], ['/tofaktor-av', {}], ['/fjern-sso', {}]]) {
            statuser.push([sti, (await admin.post(`${P}${sti}`, { csrf: csrfFor.admin, id: String(urortGjest), ...felter })).status]);
        }
        etter = await rad(urortGjest);
        sjekk('lagre, deaktiver, aktiver, ny invitasjon, nytt passord, lås opp, tofaktor av og fjern SSO på en gjest: ingen feilside, gjesten står urørt',
            [statuser.filter(([, s]) => s !== 302), etter.navn, etter.status, etter.epost, etter.invite_token], [[], 'Urørtgjest', 'gjest', null, null]);
        const gjesteToken = crypto.randomBytes(32).toString('hex');
        await pool.query('UPDATE users SET invite_token = ?, invite_expires_at = NOW() + INTERVAL 1 DAY WHERE id = ?', [gjesteToken, urortGjest]);
        sjekk('en lenke på en gjest (lagt inn rett i databasen) virker ikke', (await lagOkt(basis).hent(`${A.B}/invite/${gjesteToken}`)).status, 404);
        await pool.query('UPDATE users SET invite_token = NULL, invite_expires_at = NULL WHERE id = ?', [urortGjest]);

        // Slette: raden og plassene borte, og loggen sier «gjest slettet».
        r = await admin.post(`${P}/slett`, { csrf: csrfFor.admin, id: String(slettGjest) });
        sjekk('slett: gjesten og plassene er borte, og loggen har «gjest slettet» (ikke «person slettet»)',
            [r.status, await rad(slettGjest), await plasser(slettGjest), (await logg('gjest.slettet')).includes('Slettgjest'), (await logg('person.slettet')).includes('Slettgjest')],
            [302, null, [], true, false]);

        overskrift('Lenken til gjestene (v1.109)');
        const { iDag } = require('../src/helpers');
        const { leggTilDager } = require('../src/moteserie');
        const sangerRepo = require('../src/repos/sanger');
        const punktNotaterRepo = require('../src/repos/punktNotater');
        const sang = await sangerRepo.opprett(A.tenantId, { tittel: 'Gjestesangen', artist: 'Låtskriver Lund', standardToneart: 'A', chordproTekst: '[A]Hemmelig sangtekst her' }, null);
        const M4 = await meetingsRepo.opprett(A.tenantId, { dato: iDag(), tid: '11:00', tittel: 'Møtet gjestene ser', notat: 'Informasjon til gjestene' });
        await meetingsRepo.leggTilPunkt(A.tenantId, M4, { tittel: 'Velkommen inn', type: 'annet', varighetMin: 5, notat: 'Husk mikrofon to' });
        await meetingsRepo.leggTilPunkt(A.tenantId, M4, { tittel: 'Gjestesangen', type: 'sang', sangId: sang, varighetMin: 4 });
        const m4 = await meetingsRepo.finn(A.tenantId, M4);
        await meetingsRepo.settTildelinger(A.tenantId, M4, [{ roleId: tale, userId: g1.id }, { roleId: tale, userId: A.medlem }]);
        await punktNotaterRepo.settNotat(A.tenantId, A.admin, m4.kjoreplan[0].id, 'Delt privat notat fra admin', { meetingId: M4, deling: { alle: true } });
        await punktNotaterRepo.settNotat(A.tenantId, A.medlem, m4.kjoreplan[0].id, 'Medlemmets eget notat', { meetingId: M4 });
        const nokkelNa = async () => (await pool.query('SELECT gjest_nokkel FROM meetings WHERE id = ?', [M4]))[0][0].gjest_nokkel;
        const lenke = (okt, hvem, handling, ekstra = {}) => okt.post(`${A.B}/mote/${M4}/gjestelenke`, { csrf: csrfFor[hvem], handling, ...ekstra });

        r = await lenke(admin, 'admin', 'lag');
        const forste = await nokkelNa();
        sjekk('«Lag lenke»: en nøkkel på 64 heks, tilbake til boksen på møtesiden', [r.status, (r.sted || '').endsWith(`/mote/${M4}#gjestelenke`), /^[a-f0-9]{64}$/.test(forste || '')],
            [302, true, true]);
        await lenke(admin, 'admin', 'lag');
        sjekk('...«Lag lenke» igjen endrer ingenting (det finnes en)', await nokkelNa(), forste);
        let moteside = (await admin.hent(`${A.B}/mote/${M4}`)).tekst;
        const { gyldigTil } = require('../src/gjestelenke');
        const { datoISetning } = require('../src/helpers');
        const tOss = require('../src/i18n').lagOversetter('nb');
        sjekk('møtesiden (admin): boksen «Del med gjester» med lenken og når den slutter å virke',
            [moteside.includes('id="gjestelenke"'), moteside.includes(`${A.B}/gjest/${forste}`), moteside.includes(datoISetning(gyldigTil(iDag()), tOss))], [true, true, true]);
        const medlemSide = (await okter.medlem.hent(`${A.B}/mote/${M4}`)).tekst;
        sjekk('...et medlem ser verken boksen eller nøkkelen', [medlemSide.includes('id="gjestelenke"'), medlemSide.includes(forste)], [false, false]);

        // Gjestesiden, uten innlogging.
        const gjesteOkt = () => lagOkt(basis);
        const gjesteside = async (nokkel, org = A, headers = {}) => gjesteOkt().hent(`${org.B}/gjest/${nokkel}`, { headers });
        let g = await gjesteside(forste);
        sjekk('gjestesiden uten innlogging: 200, punktene, informasjonen, punktets notat og sangens toneart',
            [g.status, g.tekst.includes('Velkommen inn'), g.tekst.includes('Gjestesangen'), g.tekst.includes('Informasjon til gjestene'), g.tekst.includes('Husk mikrofon to'),
                />A</.test(g.tekst)],
            [200, true, true, true, true, true]);
        sjekk('...ingen navn fra bemanningen (heller ikke gjestens), ingen personlige eller delte notater, ingen sangtekst, artist, e-post eller CSRF',
            [g.tekst.includes(GJEST), g.tekst.includes('Mona Medlem'), g.tekst.includes('Delt privat notat'), g.tekst.includes('Medlemmets eget'),
                g.tekst.includes('Hemmelig sangtekst'), g.tekst.includes('Låtskriver Lund'), g.tekst.includes('@'), /csrf/i.test(g.tekst)],
            [false, false, false, false, false, false, false, false]);
        sjekk('...hodene: noindex, private no-store, ingen informasjonskapsel',
            [g.headers.get('x-robots-tag'), g.headers.get('cache-control'), g.headers.get('set-cookie')], ['noindex', 'private, no-store', null]);
        sjekk('...ingen lenker inn i appen', (g.tekst.match(/href="[^"]*"/g) || []).filter((h) => h.includes(`${A.B}/`) && !h.includes('/style.css') && !h.includes('/manifest')), []);
        const engelsk = await gjesteside(forste, A, { 'Accept-Language': 'en-GB,en;q=0.9' });
        const ukjent = await gjesteside(forste, A, { 'Accept-Language': 'fi' });
        sjekk('...på nettleserens språk (engelsk), ellers norsk', [/<html lang="en"/.test(engelsk.tekst), /<html lang="nb"/.test(ukjent.tekst)], [true, true]);
        const innlogget = (await admin.hent(`${A.B}/gjest/${forste}`)).tekst;
        sjekk('...en innlogget person som åpner den, får ikke uten-nett.js (personens id i lageret)', innlogget.includes('uten-nett.js'), false);

        // Bytte, slå av, roller og tilgang.
        r = await lenke(okter.ansatt, 'ansatt', 'bytt');
        const andre = await nokkelNa();
        g = await gjesteside(forste);
        sjekk('«Lag ny lenke» (ansatt): ny nøkkel, og den gamle gir 410 uten møtets navn',
            [andre !== forste && /^[a-f0-9]{64}$/.test(andre || ''), g.status, g.tekst.includes(nb['gjest.virkerIkke']), g.tekst.includes('Møtet gjestene ser')], [true, 410, true, false]);
        r = await lenke(okter.leder, 'leder', 'av');
        sjekk('«Slå av» (møteleder): ingen nøkkel, og lenken gir 410', [await nokkelNa(), (await gjesteside(andre)).status], [null, 410]);
        await lenke(okter.leder, 'leder', 'lag');
        const tredje = await nokkelNa();
        await lenke(okter.medlem, 'medlem', 'bytt');
        await admin.post(`${A.B}/mote/${M4}/gjestelenke`, { handling: 'bytt' });
        await admin.post(`${A.B}/mote/${M4}/gjestelenke`, { csrf: 'feil', handling: 'av' });
        await adminB.post(`${Bo.B}/mote/${M4}/gjestelenke`, { csrf: csrfB, handling: 'av' });
        sjekk('...et medlem, uten eller med feil CSRF og en annen organisasjon endrer ingenting', [await nokkelNa(), /^[a-f0-9]{64}$/.test(tredje || '')], [tredje, true]);
        const loggLenke = (await pool.query("SELECT handling FROM aktivitetslogg WHERE tenant_id = ? AND handling LIKE 'mote.gjestelenke%' ORDER BY id", [A.tenantId]))[0].map((x) => x.handling);
        sjekk('aktivitetsloggen: laget, byttet, slått av, laget', loggLenke,
            ['mote.gjestelenkeLaget', 'mote.gjestelenkeByttet', 'mote.gjestelenkeAv', 'mote.gjestelenkeLaget']);

        // Gyldigheten følger møtets dato.
        await pool.query('UPDATE meetings SET dato = ? WHERE id = ?', [leggTilDager(iDag(), -2), M4]);
        const toDager = (await gjesteside(tredje)).status;
        await pool.query('UPDATE meetings SET dato = ? WHERE id = ?', [leggTilDager(iDag(), -3), M4]);
        const treDager = (await gjesteside(tredje)).status;
        await pool.query('UPDATE meetings SET dato = ? WHERE id = ?', [iDag(), M4]);
        sjekk('gyldig til og med to dager etter møtet: to dager etter 200, tre dager etter 410', [toDager, treDager], [200, 410]);

        // Utkast: møtet og informasjonen, ikke punktene.
        await pool.query('UPDATE meetings SET plan_publisert = 0 WHERE id = ?', [M4]);
        g = await gjesteside(tredje);
        await pool.query('UPDATE meetings SET plan_publisert = 1 WHERE id = ?', [M4]);
        sjekk('kjøreplanen som utkast: «ikke publisert», møtet og informasjonen, ingen punkter',
            [g.status, g.tekst.includes(nb['utkast.ikkePublisert']), g.tekst.includes('Møtet gjestene ser'), g.tekst.includes('Informasjon til gjestene'), g.tekst.includes('Velkommen inn')],
            [200, true, true, true, false]);

        sjekk('den samme nøkkelen under en annen organisasjons adresse: 410', (await gjesteside(tredje, Bo)).status, 410);
        sjekk('en nøkkel som ikke er 64 heks: 410', [(await gjesteside('abc')).status, (await gjesteside(tredje.toUpperCase())).status], [410, 410]);

        // Takstgrensen: feil nøkler fra én adresse (X-Forwarded-For fra maskinen selv godtas, som bak nginx).
        const ipHode = { 'X-Forwarded-For': '203.0.113.77' };
        const svar61 = [];
        for (let i = 0; i < 61; i++) svar61.push((await gjesteside(crypto.randomBytes(32).toString('hex'), A, ipHode)).status);
        sjekk('61 feil nøkler i minuttet fra samme adresse: 410 de første 60, 429 på den siste, og en riktig nøkkel virker fortsatt',
            [svar61.slice(0, 60).every((x) => x === 410), svar61[60], (await gjesteside(tredje, A, ipHode)).status], [true, 429, 200]);

        // Modulen Kjøreplan av: lenken og knappen finnes ikke.
        await tenantsRepo.settModulerAv(A.tenantId, 'master', ['kjoreplan']);
        const utenModul = [(await gjesteside(tredje)).status, (await lenke(admin, 'admin', 'av')).status];
        await tenantsRepo.settModulerAv(A.tenantId, 'master', []);
        sjekk('uten Kjøreplan: 404 på siden og knappen, og lenken står', [...utenModul, await nokkelNa()], [404, 404, tredje]);

        overskrift('Live for gjesten (v1.109)');
        const WebSocket = require('ws');
        const wsBasis = basis.replace(/^http/, 'ws');
        await meetingsRepo.settSceneBeskjed(A.tenantId, M4, { tekst: 'Hemmelig beskjed til scenen', id: 'k1' });
        const tokenSvar = async (nokkel, org = A) => {
            const r2 = await lagOkt(basis).hent(`${org.B}/gjest/${nokkel}/token`);
            let d = null;
            try { d = JSON.parse(r2.tekst); } catch (e) { /* ikke JSON */ }
            return { status: r2.status, d };
        };
        const tok = await tokenSvar(tredje);
        sjekk('tokenruta gir en adresse til live for møtet', [tok.status, tok.d && tok.d.ok, !!(tok.d && new RegExp(`^/ws/live\\?id=${M4}&token=`).test(tok.d.wsUrl))], [200, true, true]);
        /** En tilkobling som samler meldingene og husker hvordan den ble lukket. */
        const koble = (adresse) => new Promise((ferdig) => {
            const k = { meldinger: [], lukket: null, avvist: null };
            const ws = new WebSocket(wsBasis + adresse);
            k.ws = ws;
            ws.on('message', (m) => { try { k.meldinger.push(JSON.parse(m.toString())); } catch (e) { /* ikke JSON */ } });
            ws.on('unexpected-response', (req2, svar) => { k.avvist = svar.statusCode; ferdig(k); });
            ws.on('open', () => ferdig(k));
            ws.on('close', (kode) => { k.lukket = kode; });
            ws.on('error', () => ferdig(k));
            setTimeout(() => ferdig(k), 4000);
        });
        const vent = (ms) => new Promise((r3) => setTimeout(r3, ms));
        const ventPa = async (fn, ms = 4000) => { const slutt = Date.now() + ms; while (Date.now() < slutt) { if (fn()) return true; await vent(50); } return false; };
        const gk = await koble(tok.d ? tok.d.wsUrl : '/ws/live');
        await ventPa(() => gk.meldinger.length > 0);
        const st = gk.meldinger[0] || {};
        sjekk('en gjest kobler til og får statusen med punktene', [gk.avvist, (st.kjoreplan || []).map((k) => k.tittel)], [null, ['Velkommen inn', 'Gjestesangen']]);
        const stJson = JSON.stringify(st);
        sjekk('...uten notater fra personer, roller, navn, scenebeskjed eller notestativ',
            [/Delt privat notat|Medlemmets eget|Mona Medlem|Hemmelig beskjed/.test(stJson), stJson.includes(GJEST), st.sceneBeskjed, st.standSide, st.mineRolleIder,
                (st.kjoreplan || []).every((k) => k.mittNotat === null && k.delteNotater.length === 0 && k.rolleIder.length === 0 && k.rolleNavn.length === 0)],
            [false, false, null, null, [], true]);
        const apiNokkel = await usersRepo.lagApiNokkel(A.tenantId, A.admin);
        const neste = await fetch(`${basis}${A.B}/api/v1/live/neste?mote=${M4}`, { method: 'POST', headers: { Authorization: `Bearer ${apiNokkel}` } });
        const forstePunkt = m4.kjoreplan[0].id;
        const fikkNeste = await ventPa(() => gk.meldinger.some((m) => m.aktivtPunktId === forstePunkt));
        const medAktivt = gk.meldinger.find((m) => m.aktivtPunktId === forstePunkt) || {};
        sjekk('«Neste» i styringen: gjesten får det aktive punktet med én gang, også det aktive punktet uten notater',
            [neste.status, fikkNeste, medAktivt.aktivt && medAktivt.aktivt.tittel, medAktivt.aktivt && medAktivt.aktivt.mittNotat, medAktivt.aktivt && medAktivt.aktivt.minDeling,
                medAktivt.neste && medAktivt.neste.tittel],
            [200, true, 'Velkommen inn', null, null, 'Gjestesangen']);

        const annetMote = await meetingsRepo.opprett(A.tenantId, { dato: iDag(), tid: '12:00', tittel: 'Et annet møte', notat: '' });
        const feilMote = await koble((tok.d ? tok.d.wsUrl : '').replace(`id=${M4}`, `id=${annetMote}`));
        const { lagLiveToken, lagGjesteToken } = require('../src/liveAuth');
        const vanlig = await koble(`/ws/live?id=${M4}&token=${encodeURIComponent(lagLiveToken(0, M4))}`);
        const somPerson = require('../src/liveAuth').verifiserLiveToken(new URL(wsBasis + (tok.d ? tok.d.wsUrl : '/x')).searchParams.get('token') || '', M4);
        const somGjest = require('../src/liveAuth').verifiserGjesteToken(lagLiveToken(A.admin, M4), M4);
        sjekk('et gjestetoken mot et annet møte avvises (401), et live-token uten person (403), og tokenene godtas aldri som hverandre',
            [feilMote.avvist, vanlig.avvist, somPerson, somGjest], [401, 403, null, null]);
        const gammelt = await koble(`/ws/live?id=${M4}&token=${encodeURIComponent(lagGjesteToken(M4, andre, 'nb'))}`);
        sjekk('et gjestetoken for en lenke som er byttet ut, avvises (403)', gammelt.avvist, 403);

        // Rullingen i notestativet («bla for alle») går på en egen kanal (kringkastStandSide) med lederens navn og id: aldri til gjesten.
        const somAdmin = await koble(`/ws/live?id=${M4}&token=${encodeURIComponent(lagLiveToken(A.admin, M4))}`);
        await ventPa(() => somAdmin.meldinger.length > 0);
        const standSti = `${A.B}/mote/${M4}/punkt/${forstePunkt}/stand-side`;
        const leder = await admin.post(standSti, { csrf: csrfFor.admin, aksjon: 'ta-lederskap' });
        const rull = await admin.post(standSti, { csrf: csrfFor.admin, aksjon: 'sett-rulling', rullefraksjon: '0.5' });
        const adminFikk = await ventPa(() => somAdmin.meldinger.some((m) => m.type === 'standSide' && m.standSide && m.standSide.lederUserId === A.admin));
        await vent(300);
        sjekk('rullingen i notestativet: en person i møtet får lederen, gjesten får ingenting (ikke navnet eller id-en)',
            [leder.status, rull.status, adminFikk, gk.meldinger.some((m) => m.type === 'standSide'),
                gk.meldinger.some((m) => m.standSide && (m.standSide.lederNavn || m.standSide.lederUserId))],
            [200, 200, true, false, false]);
        somAdmin.ws.close();

        // Slå av: den åpne tilkoblingen lukkes med 4001 ved minuttsjekken (300 ms her), og tokenruta gir 410.
        await lenke(admin, 'admin', 'av');
        const lukket = await ventPa(() => gk.lukket !== null, 5000);
        const etterAv = await tokenSvar(tredje);
        sjekk('«Slå av»: den åpne gjestetilkoblingen lukkes med 4001, og tokenruta gir 410', [lukket, gk.lukket, etterAv.status, etterAv.d], [true, 4001, 410, { ok: false }]);
        await lenke(admin, 'admin', 'lag');

        // En demo: knappen og siden er stengt (en åpen side med tekst hvem som helst har skrevet, kan misbrukes).
        const C = await lagOrganisasjon('c', [['admin', 'Admin C', 'admin']]);
        const adminC = await loggInn(basis, C, 'admin');
        const csrfC = csrfFra((await adminC.hent(C.B + '/min-konto')).tekst);
        const MC = await meetingsRepo.opprett(C.tenantId, { dato: iDag(), tid: '11:00', tittel: 'Demomøte', notat: '' });
        const demoNokkel = crypto.randomBytes(32).toString('hex');
        await pool.query('UPDATE meetings SET gjest_nokkel = ? WHERE id = ?', [demoNokkel, MC]);
        await pool.query('UPDATE tenants SET demo_utloper = NOW() + INTERVAL 1 DAY WHERE id = ?', [C.tenantId]);
        const demoKnapp = await adminC.post(`${C.B}/mote/${MC}/gjestelenke`, { csrf: csrfC, handling: 'av' });
        const demoSide = await gjesteside(demoNokkel, C);
        const demoMoteside = (await adminC.hent(`${C.B}/mote/${MC}`)).tekst;
        await pool.query('UPDATE tenants SET demo_utloper = NULL WHERE id = ?', [C.tenantId]);
        sjekk('i en demo: 403 på knappen og siden, ingen boks på møtesiden, og lenken står',
            [demoKnapp.status, demoSide.status, demoMoteside.includes('id="gjestelenke"'),
                (await pool.query('SELECT gjest_nokkel FROM meetings WHERE id = ?', [MC]))[0][0].gjest_nokkel], [403, 403, false, demoNokkel]);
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
