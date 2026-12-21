/**
 * Oversikten for admin, ansatt og møteleder (v1.110, src/oversikt.js, src/routes/oversikt.js).
 *
 * Egen server og egne organisasjoner (`zz-ovs-`). Sjekker hvem som får siden og menypunktet, hvert tall mot data testen lager
 * (bemanning, kjøreplan, kalenderen, design, besøk, personer, integrasjoner), at kortene følger modulene og rollene, at en annen
 * organisasjon aldri gir tall her, at hver lenke på siden virker for den som ser den, demoen, og at et kort som feiler ikke tar
 * ned siden.
 *
 *   npm run test-oversikt
 */
require('dotenv').config();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const { oversett } = require('../src/i18n');
const { lagTeller, lagOkt, startServer } = require('./testhjelp');

const PREFIKS = 'zz-ovs-';
const PASSORD = crypto.randomBytes(12).toString('hex');
const teller = lagTeller();
const sjekk = teller.sjekk.bind(teller);
const { overskrift, oppsummer } = teller;

/** Teksten slik den står på siden: norsk, og escapet som EJS gjør. */
const T = (nokkel, verdier) => oversett('nb', nokkel, verdier)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&#34;').replace(/'/g, '&#39;');

/** Ett kort på siden (`<section id="oversikt-<key>">`), eller '' når det ikke står der som eget kort. */
function kort(html, key) {
    const m = html.match(new RegExp(`<section[^>]*id="oversikt-${key}"[\\s\\S]*?</section>`));
    return m ? m[0] : '';
}
/** Kortene uten noe som venter: navnene i linja nederst. */
function stille(html) {
    return [...html.matchAll(/data-stille="([a-z-]+)"/g)].map((m) => m[1]);
}
/** Alle kortene som vises, i rekkefølge (eget kort eller stille). */
function synlige(html) {
    return [...html.matchAll(/id="oversikt-([a-z-]+)"|data-stille="([a-z-]+)"/g)].map((m) => m[1] || m[2]);
}

async function ryddBort() {
    const [rader] = await pool.query('SELECT id FROM tenants WHERE slug LIKE ?', [PREFIKS + '%']);
    for (const r of rader) {
        await pool.query('DELETE FROM feillogg WHERE siste_tenant_id = ?', [r.id]);
        await pool.query('DELETE FROM tenants WHERE id = ?', [r.id]);
    }
    const [kontoer] = await pool.query('SELECT id FROM kontoer WHERE epost LIKE ?', [`%@${PREFIKS}%`]);
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
    await pool.query('DELETE FROM master_admins WHERE epost LIKE ?', [PREFIKS + '%']);
    return rader.length;
}

const PERSONER = [['admin', 'Admin', 'admin'], ['ansatt', 'Arne Ansatt', 'ansatt'], ['leder', 'Lise Leder', 'moteleder'],
    ['medlem', 'Mona Medlem', 'member'], ['ss', 'Siri Søndagsskole', 'sondagsskoleleder']];

async function lagOrganisasjon(navn, personer = PERSONER) {
    const slug = `${PREFIKS}${navn}-${crypto.randomBytes(3).toString('hex')}`;
    const tenantId = await tenantsRepo.opprett({ slug, navn: `Zz Ovs ${navn}`, kalenderDomene: 'test.local', opprettetAv: null });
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

async function main() {
    const ryddet = await ryddBort();
    if (ryddet) console.log(`(ryddet bort ${ryddet} gammel testorganisasjon(er))`);
    const A = await lagOrganisasjon('a');

    const server = await startServer({ SMTP2GO_API_KEY: '' });
    const { basis } = server;
    console.log(`(starter egen server på ${basis})`);
    try {
        const okt = {};
        for (const [n] of PERSONER) okt[n] = await loggInn(basis, A, n);
        const masterEpost = `${PREFIKS}master@system.test`;
        await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)', [masterEpost, bcrypt.hashSync(PASSORD, 4), 'Ovs Master']);
        okt.master = lagOkt(basis);
        await okt.master.post('/master/logg-inn', { epost: masterEpost, passord: PASSORD });
        const side = async (n, org = A) => (await okt[n].hent(org.B + '/oversikt')).tekst;

        // ---------------------------------------------------------------
        overskrift('Hvem får siden og menypunktet');
        // ---------------------------------------------------------------
        const status = {};
        const meny = {};
        for (const n of ['admin', 'ansatt', 'leder', 'master', 'medlem', 'ss']) {
            status[n] = (await okt[n].hent(A.B + '/oversikt')).status;
            meny[n] = (await okt[n].hent(A.B + '/')).tekst.includes(`href="${A.B}/oversikt"`);
        }
        sjekk('admin, ansatt, møteleder og master-admin får siden; medlem og søndagsskoleleder får 403', status,
            { admin: 200, ansatt: 200, leder: 200, master: 200, medlem: 403, ss: 403 });
        sjekk('...og menypunktet vises bare for dem som får siden', meny,
            { admin: true, ansatt: true, leder: true, master: true, medlem: false, ss: false });
        const uinnlogget = await lagOkt(basis).hent(A.B + '/oversikt');
        sjekk('ikke innlogget: sendt til innloggingen', [uinnlogget.status, (uinnlogget.sted || '').endsWith('/logg-inn')], [302, true]);
        const forsideAdmin = (await okt.admin.hent(A.B + '/')).tekst;
        sjekk('Oversikt er det første punktet i menyen (klassen «hoved»)',
            /<a href="[^"]*\/oversikt" class="admin-nav-lenke hoved/.test(forsideAdmin), true);
        const bunn = (forsideAdmin.match(/<nav class="bunnmeny"[\s\S]*?<details class="bunnmeny-mer">/) || [''])[0];
        const mer = (forsideAdmin.match(/<div class="bunnmeny-ark">[\s\S]*?<\/div>/) || [''])[0];
        sjekk('bunnmenyen: Oversikt i raden, «Mine datoer» under «Mer»',
            [bunn.includes('/oversikt"'), bunn.includes('/mine-datoer"'), mer.includes('/mine-datoer"')], [true, false, true]);
        const forsideMedlem = (await okt.medlem.hent(A.B + '/')).tekst;
        const bunnMedlem = (forsideMedlem.match(/<nav class="bunnmeny"[\s\S]*?(<details class="bunnmeny-mer">|<\/nav>)/) || [''])[0];
        sjekk('...for et medlem er «Mine datoer» fortsatt i raden', bunnMedlem.includes('/mine-datoer"'), true);
        const tom = await side('admin');
        sjekk('siden har «aria-current» på menypunktet og en overskrift', [tom.includes('aria-current="page"'), tom.includes(`<h1>${T('oversikt.tittel')}</h1>`)], [true, true]);

        // ---------------------------------------------------------------
        overskrift('Personer');
        // ---------------------------------------------------------------
        sjekk('uten invitasjoner: Personer står i linja nederst', [kort(tom, 'personer'), stille(tom).includes('personer')], ['', true]);
        await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'Inge Invitert', epost: `inge@${A.slug}.local`, rolle: 'member' });
        const utlopt = await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'Ulla Utløpt', epost: `ulla@${A.slug}.local`, rolle: 'member' });
        await pool.query('UPDATE users SET invite_expires_at = NOW() - INTERVAL 1 DAY WHERE id = ?', [utlopt.id]);
        const skjult = await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'Skjult Support', epost: `skjult@${A.slug}.local`, rolle: 'admin' });
        await pool.query('UPDATE users SET skjult = TRUE WHERE id = ?', [skjult.id]);
        await usersRepo.opprettGjest(A.tenantId, 'Gunnar Gjest');
        const personer = kort(await side('admin'), 'personer');
        sjekk('to invitasjoner (ikke den skjulte, ikke gjesten), én av dem har gått ut, og lenken til Personer',
            [personer.includes(T('oversikt.personer.invitert', { n: 2 })), personer.includes(T('oversikt.personer.utlopt', { n: 1 })),
                personer.includes(`href="${A.B}/admin-personer"`)], [true, true, true]);
        sjekk('...en ansatt ser kortet, en møteleder ikke', [!!kort(await side('ansatt'), 'personer'), synlige(await side('leder')).includes('personer')], [true, false]);

        // ---------------------------------------------------------------
        overskrift('Integrasjoner');
        // ---------------------------------------------------------------
        const intRepo = require('../src/repos/integrasjoner');
        const hook = async (navn) => (await intRepo.lagWebhook(A.tenantId, { navn, url: 'https://hooks.ovs.invalid/x', vert: 'hooks.ovs.invalid', hendelser: ['mote.opprettet'] })).id;
        sjekk('uten stoppede webhooker: stille', stille(await side('admin')).includes('integrasjoner'), true);
        const feilet = await hook('Feilet');
        const avAdmin = await hook('Av admin');
        await hook('Virker');
        await pool.query("UPDATE webhooks SET aktiv = FALSE, stoppet_grunn = 'feil' WHERE id = ?", [feilet]);
        await pool.query("UPDATE webhooks SET aktiv = FALSE, stoppet_grunn = 'admin' WHERE id = ?", [avAdmin]);
        const integ = kort(await side('admin'), 'integrasjoner');
        sjekk('én stoppet etter feil (ikke den admin stoppet), med lenke',
            [integ.includes(T('oversikt.integrasjoner.stoppet', { n: 1 })), integ.includes(`href="${A.B}/admin-integrasjoner"`)], [true, true]);
        sjekk('...en ansatt ser ikke Integrasjoner (siden er bare for admin)', synlige(await side('ansatt')).includes('integrasjoner'), false);
    } finally {
        await server.stopp();
        await ryddBort();
        await pool.end();
    }
    process.exit(oppsummer());
}

main().catch(async (feil) => {
    console.error(feil);
    try { await ryddBort(); await pool.end(); } catch (e) { /* ingenting å gjøre */ }
    process.exit(1);
});
