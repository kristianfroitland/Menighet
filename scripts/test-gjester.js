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
