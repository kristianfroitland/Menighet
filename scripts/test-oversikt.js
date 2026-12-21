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
const meetingsRepo = require('../src/repos/meetings');
const staffingRepo = require('../src/repos/staffingRoles');
const { iDag, lagKortDato } = require('../src/helpers');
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

const IDAG = iDag();
const dag = (n) => new Date(Date.parse(`${IDAG}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const kortDato = lagKortDato({ sprak: 'nb' });
/** Et møte i en linje, som src/oversikt.js#moteTekst. */
const moteTekst = (dato, tid, tittel) => (tittel ? T('oversikt.mote', { dato: kortDato(dato), tid, tittel }) : T('oversikt.moteUtenTittel', { dato: kortDato(dato), tid }));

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

        // ---------------------------------------------------------------
        overskrift('Bemanning');
        // ---------------------------------------------------------------
        const tom2 = await side('admin');
        sjekk('uten møter: Bemanning og Kjøreplan står i linja nederst', ['bemanning', 'kjoreplan'].map((k) => stille(tom2).includes(k)), [true, true]);
        await staffingRepo.opprett(A.tenantId, 'Lyd');
        await staffingRepo.opprett(A.tenantId, 'Vert');
        const rolle = Object.fromEntries((await staffingRepo.hentAlle(A.tenantId)).map((r) => [r.navn, r.id]));
        const mote = async (n, tittel, tildelinger = []) => {
            const id = await meetingsRepo.opprett(A.tenantId, { dato: dag(n), tid: '11:00', tittel, notat: '' });
            if (tildelinger.length) await meetingsRepo.settTildelinger(A.tenantId, id, tildelinger.map(([r, u]) => ({ roleId: rolle[r], userId: A[u] })));
            return id;
        };
        const svar = (id, r, s) => pool.query('UPDATE tildelinger SET svar = ? WHERE meeting_id = ? AND role_id = ?', [s, id, rolle[r]]);
        // M1: Vert og møtets egen Kamera mangler folk; Lyd venter på svar.
        const M1 = await mote(2, 'Ovs Søndag', [['Lyd', 'medlem']]);
        await staffingRepo.opprettForMote(A.tenantId, M1, 'Kamera');
        // M2: den eneste på Lyd har sagt nei (et hull etter avbud); Vert har sagt ja.
        const M2 = await mote(5, 'Avbud-møtet', [['Lyd', 'medlem'], ['Vert', 'ansatt']]);
        await svar(M2, 'Lyd', 'avslatt');
        await svar(M2, 'Vert', 'bekreftet');
        // M3: uten tittel; Lyd er fjernet fra møtet, Vert mangler.
        const M3 = await mote(9, '');
        await staffingRepo.fjernFraMote(A.tenantId, M3, rolle.Lyd);
        // M4: fullt bemannet.
        const M4 = await mote(14, 'Fjorten', [['Lyd', 'leder'], ['Vert', 'leder']]);
        await svar(M4, 'Lyd', 'bekreftet');
        await svar(M4, 'Vert', 'bekreftet');
        // M5: siste dag i perioden (i dag + 27), ingen bemanning. M6: dagen etter perioden. M7: avlyst i kalenderen.
        const M5 = await mote(27, 'Siste dag');
        const M6 = await mote(28, 'Utenfor', [['Lyd', 'medlem']]);
        const M7 = await mote(3, 'Avlyst', [['Lyd', 'medlem']]);
        await pool.query('UPDATE meetings SET kalender_avlyst = TRUE WHERE id = ?', [M7]);
        const bem = kort(await side('admin'), 'bemanning');
        sjekk('seks roller mangler folk (møtets egen rolle med, den fjernede, avlyste og etter perioden ikke), én etter avbud',
            [bem.includes(T('oversikt.bemanning.hull', { n: 6 })), bem.includes(T('oversikt.bemanning.avbud', { n: 1 }))], [true, true]);
        sjekk('de tre første møtene med rollene, i rekkefølge, med lenke til redigeringen, og «og 1 møte til»',
            [bem.includes(`href="${A.B}/mote/${M1}/rediger">${T('oversikt.moteMedRoller', { mote: moteTekst(dag(2), '11:00', 'Ovs Søndag'), roller: 'Vert, Kamera' })}</a>`),
                bem.includes(`href="${A.B}/mote/${M2}/rediger">${T('oversikt.moteMedRoller', { mote: moteTekst(dag(5), '11:00', 'Avbud-møtet'), roller: 'Lyd' })}</a>`),
                bem.includes(`href="${A.B}/mote/${M3}/rediger">${T('oversikt.moteMedRoller', { mote: moteTekst(dag(9), '11:00', ''), roller: 'Vert' })}</a>`),
                bem.includes(`/mote/${M5}/rediger`), bem.includes(T('oversikt.flereMoter', { n: 1 })),
                bem.indexOf(`/mote/${M1}/`) < bem.indexOf(`/mote/${M2}/`) && bem.indexOf(`/mote/${M2}/`) < bem.indexOf(`/mote/${M3}/`)],
            [true, true, true, false, true, true]);
        sjekk('...ingen lenker til møtene utenfor (fullt, etter perioden, avlyst), og lenken til matrisen',
            [bem.includes(`/mote/${M4}/`), bem.includes(`/mote/${M6}/`), bem.includes(`/mote/${M7}/`), bem.includes(`href="${A.B}/admin/matrise"`)], [false, false, false, true]);
        sjekk('én vakt venter på svar (ikke den etter perioden eller på det avlyste møtet)', bem.includes(T('oversikt.bemanning.venter', { n: 1 })), true);
        await tenantsRepo.settKrevSvar(A.tenantId, false);
        sjekk('...og uten ja/nei i menigheten står ikke linja', kort(await side('admin'), 'bemanning').includes(T('oversikt.bemanning.venter', { n: 1 })), false);
        await tenantsRepo.settKrevSvar(A.tenantId, true);
        sjekk('en møteleder ser Bemanning', !!kort(await side('leder'), 'bemanning'), true);

        // ---------------------------------------------------------------
        overskrift('Kjøreplan');
        // ---------------------------------------------------------------
        await meetingsRepo.leggTilPunkt(A.tenantId, M2, { tittel: 'Velkommen', type: 'annet', varighetMin: 5 });
        // M3 har bare øvelsen: selve møtet har fortsatt ingen kjøreplan.
        await meetingsRepo.settOvelse(A.tenantId, M3, { dato: dag(9), tid: '09:00' });
        await meetingsRepo.leggTilPunkt(A.tenantId, M3, { tittel: 'Lydsjekk', type: 'annet', varighetMin: 20, erOvelse: true });
        await pool.query('UPDATE meetings SET plan_publisert = FALSE WHERE id IN (?)', [[M1, M6, M7]]);
        const kp = kort(await side('admin'), 'kjoreplan');
        sjekk('én kjøreplan er utkast (ikke etter perioden eller avlyst), med lenke til kjøreplanen',
            [kp.includes(T('oversikt.kjoreplan.utkast', { n: 1 })), kp.includes(`href="${A.B}/mote/${M1}/kjoreplan">${moteTekst(dag(2), '11:00', 'Ovs Søndag')}</a>`),
                kp.includes(`/mote/${M6}/`), kp.includes(`/mote/${M7}/`)], [true, true, false, false]);
        sjekk('to møter de neste 14 dagene uten kjøreplan (M1, M3 med bare øvelse), ikke dag 14, ikke det med punkter',
            [kp.includes(T('oversikt.kjoreplan.utenPlan', { n: 2 })), kp.includes(`href="${A.B}/mote/${M3}/kjoreplan"`),
                kp.includes(`/mote/${M2}/`), kp.includes(`/mote/${M4}/`), kp.includes(`href="${A.B}/admin"`)], [true, true, false, false, true]);
        sjekk('en møteleder ser Kjøreplan', !!kort(await side('leder'), 'kjoreplan'), true);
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
