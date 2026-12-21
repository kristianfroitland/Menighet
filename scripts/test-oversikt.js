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
const { MODULER, MOTEMODULER } = require('../src/moduler');
const { byggOversikt } = require('../src/oversikt');
const { oversett } = require('../src/i18n');
const { lagTeller, lagOkt, startServer } = require('./testhjelp');

const PREFIKS = 'zz-ovs-';
const PASSORD = crypto.randomBytes(12).toString('hex');
const teller = lagTeller();
const sjekk = teller.sjekk.bind(teller);
const { overskrift, oppsummer } = teller;

/** Teksten slik den står på siden: norsk, og escapet som EJS gjør. */
const esc = (tekst) => tekst.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&#34;').replace(/'/g, '&#39;');
/** Teksten på norsk, escapet slik malen gjør (verdiene settes inn FØR escapingen, som i appen). */
const T = (nokkel, verdier) => esc(oversett('nb', nokkel, verdier));

const IDAG = iDag();
const dag = (n) => new Date(Date.parse(`${IDAG}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const kortDato = lagKortDato({ sprak: 'nb' });
/** Et møte i en linje, som src/oversikt.js#moteTekst. */
/** Et møte i en linje, uescapet (`T` escaper når det settes inn i en annen tekst, `esc` når det står alene). */
const moteRaa = (dato, tid, tittel) => oversett('nb', tittel ? 'oversikt.mote' : 'oversikt.moteUtenTittel', { dato: kortDato(dato), tid, tittel });
const moteTekst = (dato, tid, tittel) => esc(moteRaa(dato, tid, tittel));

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
    return [...html.matchAll(/<section[^>]*\sid="oversikt-([a-z-]+)"|data-stille="([a-z-]+)"/g)].map((m) => m[1] || m[2]);
}

/** Innholdet i <main>: kortene og linja nederst (uten menyen og skjemaene rundt). */
const hoved = (html) => (html.match(/<main[\s\S]*<\/main>/) || [''])[0];

/** Hver lenke i <main> inn i organisasjonen, hentet med økten: de som ikke gir 200. */
async function dodeLenker(okt, html, B) {
    const doede = [];
    for (const url of new Set([...hoved(html).matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&')))) {
        if (!url.startsWith(B + '/')) { doede.push(`utenfor: ${url}`); continue; }
        const r = await okt.hent(url);
        if (r.status !== 200) doede.push(`${r.status} ${url.slice(B.length)}`);
    }
    return doede;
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
        await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'Ivar Invitert', epost: `ivar@${A.slug}.local`, rolle: 'member' });
        const utlopt = await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'Ulla Utløpt', epost: `ulla@${A.slug}.local`, rolle: 'member' });
        await pool.query('UPDATE users SET invite_expires_at = NOW() - INTERVAL 1 DAY WHERE id = ?', [utlopt.id]);
        const skjult = await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'Skjult Support', epost: `skjult@${A.slug}.local`, rolle: 'admin' });
        await pool.query('UPDATE users SET skjult = TRUE WHERE id = ?', [skjult.id]);
        await usersRepo.opprettGjest(A.tenantId, 'Gunnar Gjest');
        const personer = kort(await side('admin'), 'personer');
        sjekk('tre invitasjoner (ikke den skjulte, ikke gjesten), én av dem har gått ut, og lenken til Personer',
            [personer.includes(T('oversikt.personer.invitert', { n: 3 })), personer.includes(T('oversikt.personer.utlopt', { n: 1 })),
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
        const M2 = await mote(5, 'Avbud <i>møtet</i> & co', [['Lyd', 'medlem'], ['Vert', 'ansatt']]);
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
        // M8: noen sto i Lyd da rollen ble fjernet fra møtet. Svaret står i tildelinger og venter, men vakten gjelder ikke
        // lenger. Vert har sagt ja, og møtet har en kjøreplan, så det står ikke noe annet sted.
        const M8 = await mote(11, 'Fjernet vakt', [['Lyd', 'medlem'], ['Vert', 'leder']]);
        await svar(M8, 'Vert', 'bekreftet');
        await staffingRepo.fjernFraMote(A.tenantId, M8, rolle.Lyd);
        await meetingsRepo.leggTilPunkt(A.tenantId, M8, { tittel: 'Velkommen', type: 'annet', varighetMin: 5 });
        const bem = kort(await side('admin'), 'bemanning');
        sjekk('seks roller mangler folk (møtets egen rolle med, den fjernede, avlyste og etter perioden ikke), én etter avbud',
            [bem.includes(T('oversikt.bemanning.hull', { n: 6 })), bem.includes(T('oversikt.bemanning.avbud', { n: 1 }))], [true, true]);
        sjekk('de tre første møtene med rollene, i rekkefølge, med lenke til redigeringen, og «og 1 møte til»',
            [bem.includes(`href="${A.B}/mote/${M1}/rediger">${T('oversikt.moteMedRoller', { mote: moteRaa(dag(2), '11:00', 'Ovs Søndag'), roller: 'Vert, Kamera' })}</a>`),
                bem.includes(`href="${A.B}/mote/${M2}/rediger">${T('oversikt.moteMedRoller', { mote: moteRaa(dag(5), '11:00', 'Avbud <i>møtet</i> & co'), roller: 'Lyd' })}</a>`),
                bem.includes(`href="${A.B}/mote/${M3}/rediger">${T('oversikt.moteMedRoller', { mote: moteRaa(dag(9), '11:00', ''), roller: 'Vert' })}</a>`),
                bem.includes(`/mote/${M5}/rediger`), bem.includes(T('oversikt.flereMoter', { n: 1 })),
                bem.indexOf(`/mote/${M1}/`) < bem.indexOf(`/mote/${M2}/`) && bem.indexOf(`/mote/${M2}/`) < bem.indexOf(`/mote/${M3}/`)],
            [true, true, true, false, true, true]);
        sjekk('en tittel med HTML vises som tekst', [bem.includes('<i>møtet</i>'), bem.includes('Avbud &lt;i&gt;møtet&lt;/i&gt; &amp; co')], [false, true]);
        sjekk('...ingen lenker til møtene utenfor (fullt, etter perioden, avlyst), og lenken til matrisen',
            [bem.includes(`/mote/${M4}/`), bem.includes(`/mote/${M6}/`), bem.includes(`/mote/${M7}/`), bem.includes(`href="${A.B}/admin/matrise"`)], [false, false, false, true]);
        sjekk('én vakt venter på svar (ikke den etter perioden, på det avlyste møtet eller i en rolle som er fjernet fra møtet)', bem.includes(T('oversikt.bemanning.venter', { n: 1 })), true);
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

        // ---------------------------------------------------------------
        overskrift('Kalenderen');
        // ---------------------------------------------------------------
        sjekk('ingen forslag og ingen feil: stille; en møteleder har ikke kalenderimporten',
            [stille(await side('admin')).includes('kalender'), synlige(await side('leder')).includes('kalender')], [true, false]);
        const forslag = (avvist) => pool.query('INSERT INTO kalender_forslag (tenant_id, ekstern_nokkel, tittel, dato, tid, avvist) VALUES (?, ?, ?, ?, ?, ?)',
            [A.tenantId, crypto.randomBytes(32).toString('hex'), 'Fra kalenderen', dag(4), '18:00', avvist]);
        await forslag(false);
        await forslag(true);
        const HEMMELIG_FEIL = 'getaddrinfo ENOTFOUND kalender.ovs.invalid';
        await pool.query(`INSERT INTO tenant_kalender_feed (tenant_id, aktivert, siste_feil) VALUES (?, FALSE, ?)
                          ON DUPLICATE KEY UPDATE aktivert = FALSE, siste_feil = VALUES(siste_feil)`, [A.tenantId, HEMMELIG_FEIL]);
        let kal = kort(await side('admin'), 'kalender');
        sjekk('ett forslag venter (ikke det avviste), med lenke til importen; en feil mens importen er av teller ikke',
            [kal.includes(T('oversikt.kalender.forslag', { n: 1 })), kal.includes(`href="${A.B}/admin-kalender"`), kal.includes(T('oversikt.kalender.feil'))],
            [true, true, false]);
        await pool.query('UPDATE tenant_kalender_feed SET aktivert = TRUE WHERE tenant_id = ?', [A.tenantId]);
        const medFeil = await side('admin');
        sjekk('...importen på og feilen satt: feillinja, men aldri feilteksten selv',
            [kort(medFeil, 'kalender').includes(T('oversikt.kalender.feil')), medFeil.includes('ENOTFOUND')], [true, false]);
        sjekk('...en ansatt ser kortet', !!kort(await side('ansatt'), 'kalender'), true);

        // ---------------------------------------------------------------
        overskrift('Design');
        // ---------------------------------------------------------------
        const designRepo = require('../src/repos/design');
        sjekk('ingen med designtilgang: kortet finnes ikke for admin', synlige(await side('admin')).includes('design'), false);
        await usersRepo.settDesignTilgang(A.tenantId, A.ansatt, { kanBestille: false, erDesigner: true });
        await usersRepo.settDesignTilgang(A.tenantId, A.leder, { kanBestille: true, erDesigner: false });
        await designRepo.opprett(A.tenantId, { bestiltAv: A.leder, meetingId: null, type: 'plakat', tittel: 'Ledersplakat', beskrivelse: '', frist: '' });
        await designRepo.opprett(A.tenantId, { bestiltAv: A.medlem, meetingId: null, type: 'plakat', tittel: 'Forsinket', beskrivelse: '', frist: dag(-1) });
        const pagar = await designRepo.opprett(A.tenantId, { bestiltAv: A.medlem, meetingId: null, type: 'plakat', tittel: 'Pågår', beskrivelse: '', frist: '' });
        await designRepo.settStatus(A.tenantId, pagar, ['ny'], 'pagar');
        const tallFor = (html, etikett, n) => new RegExp(`${etikett}\\s*<strong class="oversikt-tall">${n}</strong>`).test(html);
        const designer = kort(await side('ansatt'), 'design');
        sjekk('designeren ser alle: 2 nye, 1 pågår, 1 forsinket, med lenke til bestillingene',
            [tallFor(designer, T('design.forside.nye'), 2), tallFor(designer, T('design.status.pagar'), 1), tallFor(designer, T('design.forsinket'), 1),
                designer.includes(`href="${A.B}/design"`)], [true, true, true, true]);
        const bestiller = kort(await side('leder'), 'design');
        sjekk('bestilleren (en møteleder) ser bare sin egen: 1 venter, ingenting pågår eller er forsinket',
            [tallFor(bestiller, T('design.forside.venter'), 1), bestiller.includes(T('design.status.pagar')), bestiller.includes(T('design.forsinket'))], [true, false, false]);
        sjekk('...og en admin uten avkrysning ser fortsatt ikke kortet', synlige(await side('admin')).includes('design'), false);

        // ---------------------------------------------------------------
        overskrift('Besøk');
        // ---------------------------------------------------------------
        const besokRepo = require('../src/repos/besokstall');
        const forbi = async (n, tittel) => meetingsRepo.opprett(A.tenantId, { dato: dag(n), tid: '11:00', tittel, notat: '' });
        const P1 = await forbi(-3, 'Forrige uke');
        const P2 = await forbi(-10, 'To uker siden');
        const P3 = await forbi(-29, 'For lenge siden');
        const P4 = await forbi(-5, 'Avlyst før');
        await pool.query('UPDATE meetings SET kalender_avlyst = TRUE WHERE id = ?', [P4]);
        sjekk('uten kategorier: stille', stille(await side('admin')).includes('besok'), true);
        const voksne = await besokRepo.opprettKategori(A.tenantId, 'Voksne');
        sjekk('med en kategori, men ingen tall registrert noen gang: stille (menigheten teller ikke)', stille(await side('admin')).includes('besok'), true);
        await besokRepo.settForMote(A.tenantId, P2, { [voksne]: '42' }, A.admin);
        const bes = kort(await side('admin'), 'besok');
        sjekk('ett møte de siste fire ukene mangler tall (ikke det med tall, det avlyste eller det for lenge siden), med lenke til møtet',
            [bes.includes(T('oversikt.besok.mangler', { n: 1 })), bes.includes(`href="${A.B}/mote/${P1}">${moteTekst(dag(-3), '11:00', 'Forrige uke')}</a>`),
                bes.includes(`/mote/${P2}"`), bes.includes(`/mote/${P3}"`), bes.includes(`/mote/${P4}"`), bes.includes(`href="${A.B}/admin-besok"`)],
            [true, true, false, false, false, true]);
        sjekk('...en møteleder ser kortet', !!kort(await side('leder'), 'besok'), true);
        await besokRepo.settArkivert(A.tenantId, voksne, true);
        sjekk('alle kategoriene arkivert: stille', stille(await side('admin')).includes('besok'), true);
        await besokRepo.settArkivert(A.tenantId, voksne, false);

        // ---------------------------------------------------------------
        overskrift('Rollene inne i siden, og hver lenke virker');
        // ---------------------------------------------------------------
        const alleKort = ['bemanning', 'kjoreplan', 'kalender', 'design', 'besok', 'personer', 'integrasjoner'];
        sjekk('kortene i fast rekkefølge: admin alle unntatt Design, ansatt (designer) uten Integrasjoner, møteleder (bestiller) bare sine fire',
            [synlige(await side('admin')), synlige(await side('ansatt')), synlige(await side('leder')), synlige(await side('master'))],
            [alleKort.filter((k) => k !== 'design'), alleKort.filter((k) => k !== 'integrasjoner'), ['bemanning', 'kjoreplan', 'design', 'besok'],
                alleKort.filter((k) => k !== 'design')]);
        for (const n of ['admin', 'ansatt', 'leder', 'master']) {
            sjekk(`hver lenke på siden gir 200 for ${n}`, await dodeLenker(okt[n], await side(n), A.B), []);
        }

        // ---------------------------------------------------------------
        overskrift('Modulene');
        // ---------------------------------------------------------------
        // Kortet og modulen(e) som tar det bort. Kalenderimporten hører til møtene: borte først når ingen møtemodul er på.
        const MODULKORT = { bemanning: ['bemanning'], kjoreplan: ['kjoreplan'], besok: ['besok'], integrasjoner: ['integrasjoner'], kalender: MOTEMODULER };
        const utenModul = {};
        const doedeUten = {};
        for (const [key, av] of Object.entries(MODULKORT)) {
            await tenantsRepo.settModulerAv(A.tenantId, 'master', av);
            const r = await okt.admin.hent(A.B + '/oversikt');
            utenModul[key] = [r.status, synlige(r.tekst).includes(key)];
            doedeUten[key] = await dodeLenker(okt.admin, r.tekst, A.B);
        }
        await tenantsRepo.settModulerAv(A.tenantId, 'master', ['design']);
        const utenDesign = await okt.ansatt.hent(A.B + '/oversikt');
        utenModul.design = [utenDesign.status, synlige(utenDesign.tekst).includes('design')];
        doedeUten.design = await dodeLenker(okt.ansatt, utenDesign.tekst, A.B);
        sjekk('hver modul av: kortet er borte, og siden svarer', utenModul, Object.fromEntries(Object.keys(utenModul).map((k) => [k, [200, false]])));
        sjekk('...og ingen lenke på siden gir noe annet enn 200', doedeUten, Object.fromEntries(Object.keys(doedeUten).map((k) => [k, []])));
        await tenantsRepo.settModulerAv(A.tenantId, 'master', MODULER.filter((m) => m !== 'design'));
        const bareDesign = [await okt.admin.hent(A.B + '/oversikt'), await okt.ansatt.hent(A.B + '/oversikt')];
        sjekk('bare Design: siden er hel, med Personer for admin og Design og Personer for designeren',
            [bareDesign.map((r) => r.status), synlige(bareDesign[0].tekst), synlige(bareDesign[1].tekst)], [[200, 200], ['personer'], ['design', 'personer']]);
        sjekk('...og lenkene virker', [await dodeLenker(okt.admin, bareDesign[0].tekst, A.B), await dodeLenker(okt.ansatt, bareDesign[1].tekst, A.B)], [[], []]);
        await tenantsRepo.settModulerAv(A.tenantId, 'master', ['lys']);

        // ---------------------------------------------------------------
        overskrift('En annen organisasjon gir aldri tall her');
        // ---------------------------------------------------------------
        const bilde = async () => Promise.all(['admin', 'ansatt', 'leder'].map(async (n) => hoved(await side(n))));
        const for_ = await bilde();
        const Bo = await lagOrganisasjon('b', [['admin', 'Admin B', 'admin']]);
        await usersRepo.settDesignTilgang(Bo.tenantId, Bo.admin, { kanBestille: true, erDesigner: true });
        await staffingRepo.opprett(Bo.tenantId, 'Lyd');
        const bRolle = (await staffingRepo.hentAlle(Bo.tenantId))[0].id;
        const bMote = await meetingsRepo.opprett(Bo.tenantId, { dato: dag(2), tid: '11:00', tittel: 'B-møtet', notat: '' });
        await meetingsRepo.settTildelinger(Bo.tenantId, bMote, [{ roleId: bRolle, userId: Bo.admin }]);
        await pool.query('UPDATE meetings SET plan_publisert = FALSE WHERE id = ?', [bMote]);
        await meetingsRepo.opprett(Bo.tenantId, { dato: dag(4), tid: '11:00', tittel: 'B-hull', notat: '' });
        const bForbi = await meetingsRepo.opprett(Bo.tenantId, { dato: dag(-2), tid: '11:00', tittel: 'B-forbi', notat: '' });
        const bForbi2 = await meetingsRepo.opprett(Bo.tenantId, { dato: dag(-9), tid: '11:00', tittel: 'B-forbi2', notat: '' });
        const bKat = await besokRepo.opprettKategori(Bo.tenantId, 'Voksne');
        await besokRepo.settForMote(Bo.tenantId, bForbi2, { [bKat]: '7' }, Bo.admin);
        await pool.query('INSERT INTO kalender_forslag (tenant_id, ekstern_nokkel, tittel, dato, tid) VALUES (?, ?, ?, ?, ?)',
            [Bo.tenantId, crypto.randomBytes(32).toString('hex'), 'B', dag(3), '11:00']);
        await usersRepo.opprettInvitasjon(Bo.tenantId, { navn: 'B invitert', epost: `inv@${Bo.slug}.local`, rolle: 'member' });
        const bHook = (await intRepo.lagWebhook(Bo.tenantId, { navn: 'B', url: 'https://hooks.ovs.invalid/b', vert: 'hooks.ovs.invalid', hendelser: ['mote.opprettet'] })).id;
        await pool.query("UPDATE webhooks SET aktiv = FALSE, stoppet_grunn = 'feil' WHERE id = ?", [bHook]);
        await designRepo.opprett(Bo.tenantId, { bestiltAv: Bo.admin, meetingId: null, type: 'plakat', tittel: 'B-plakat', beskrivelse: '', frist: dag(-1) });
        const bSide = hoved(await (await loggInn(basis, Bo, 'admin')).hent(Bo.B + '/oversikt').then((r) => r.tekst));
        sjekk('organisasjon B har sine egne tall (testdataene treffer)',
            [bSide.includes(T('oversikt.bemanning.hull', { n: 1 })), bSide.includes(T('oversikt.kjoreplan.utkast', { n: 1 })), bSide.includes(`/mote/${bForbi}"`),
                bSide.includes(T('oversikt.kalender.forslag', { n: 1 })), bSide.includes(T('oversikt.personer.invitert', { n: 1 })),
                bSide.includes(T('oversikt.integrasjoner.stoppet', { n: 1 })), bSide.includes('id="oversikt-design"')], [true, true, true, true, true, true, true]);
        sjekk('...og sidene i organisasjon A er nøyaktig som før', await bilde(), for_);

        // ---------------------------------------------------------------
        overskrift('Datogrensene: i dag er med, i går ikke');
        // ---------------------------------------------------------------
        // En egen organisasjon, så tallene over står. Møtet i dag er kl. 00:05, altså allerede over: det er med likevel, som i
        // matrisen (hele dagen teller). Møtet i går har det samme, og skal ikke være med i noe av de fremtidige kortene.
        const G = await lagOrganisasjon('grense', [['admin', 'Admin G', 'admin'], ['medlem', 'Medlem G', 'member']]);
        await staffingRepo.opprett(G.tenantId, 'Lyd');
        await staffingRepo.opprett(G.tenantId, 'Vert');
        const gRolle = Object.fromEntries((await staffingRepo.hentAlle(G.tenantId)).map((r) => [r.navn, r.id]));
        const grenseMote = async (n, tittel) => {
            const id = await meetingsRepo.opprett(G.tenantId, { dato: dag(n), tid: '00:05', tittel, notat: '' });
            await meetingsRepo.settTildelinger(G.tenantId, id, [{ roleId: gRolle.Vert, userId: G.medlem }]);
            await pool.query('UPDATE meetings SET plan_publisert = FALSE WHERE id = ?', [id]);
            return id;
        };
        const GI = await grenseMote(0, 'I dag');
        const GG = await grenseMote(-1, 'I går');
        const gOkt = await loggInn(basis, G, 'admin');
        const gSide = hoved((await gOkt.hent(G.B + '/oversikt')).tekst);
        sjekk('møtet i dag (allerede over) er med i hull, svar, utkast og «uten kjøreplan»; møtet i går ikke',
            [gSide.includes(T('oversikt.bemanning.hull', { n: 1 })), gSide.includes(`href="${G.B}/mote/${GI}/rediger"`),
                gSide.includes(T('oversikt.bemanning.venter', { n: 1 })), gSide.includes(T('oversikt.kjoreplan.utkast', { n: 1 })),
                gSide.includes(T('oversikt.kjoreplan.utenPlan', { n: 1 })), gSide.includes(`href="${G.B}/mote/${GI}/kjoreplan"`),
                gSide.includes(`/mote/${GG}/`)],
            [true, true, true, true, true, true, false]);

        // En som er deaktivert, kommer ikke og kan ikke svare: rollen mangler folk, og vakten venter ikke på noe svar.
        const deaktivert = await usersRepo.opprettInvitasjon(G.tenantId, { navn: 'Dag Deaktivert', epost: `dag@${G.slug}.local`, rolle: 'member' });
        const GD = await meetingsRepo.opprett(G.tenantId, { dato: dag(3), tid: '11:00', tittel: 'Med en som har sluttet', notat: '' });
        await meetingsRepo.settTildelinger(G.tenantId, GD, [{ roleId: gRolle.Lyd, userId: deaktivert.id }, { roleId: gRolle.Vert, userId: G.admin }]);
        await pool.query("UPDATE tildelinger SET svar = 'bekreftet' WHERE meeting_id = ? AND role_id = ?", [GD, gRolle.Vert]);
        await meetingsRepo.leggTilPunkt(G.tenantId, GD, { tittel: 'Velkommen', type: 'annet', varighetMin: 5 });
        await usersRepo.settStatus(G.tenantId, deaktivert.id, 'disabled');
        const gSide2 = hoved((await gOkt.hent(G.B + '/oversikt')).tekst);
        sjekk('en rolle der bare en deaktivert person står, mangler folk (uten «etter avbud»), og vakten hans venter ikke på svar',
            [gSide2.includes(T('oversikt.bemanning.hull', { n: 2 })), gSide2.includes(`href="${G.B}/mote/${GD}/rediger">`),
                gSide2.includes(T('oversikt.bemanning.avbud', { n: 1 })), gSide2.includes(T('oversikt.bemanning.venter', { n: 1 }))],
            [true, true, false, true]);

        // ---------------------------------------------------------------
        overskrift('Demoen');
        // ---------------------------------------------------------------
        const D = await lagOrganisasjon('demo', [['admin', 'Admin D', 'admin']]);
        await pool.query('UPDATE tenants SET demo_utloper = NOW() + INTERVAL 2 HOUR WHERE id = ?', [D.tenantId]);
        await pool.query('INSERT INTO kalender_forslag (tenant_id, ekstern_nokkel, tittel, dato, tid) VALUES (?, ?, ?, ?, ?)',
            [D.tenantId, crypto.randomBytes(32).toString('hex'), 'D', dag(3), '11:00']);
        const dHook = (await intRepo.lagWebhook(D.tenantId, { navn: 'D', url: 'https://hooks.ovs.invalid/d', vert: 'hooks.ovs.invalid', hendelser: ['mote.opprettet'] })).id;
        await pool.query("UPDATE webhooks SET aktiv = FALSE, stoppet_grunn = 'feil' WHERE id = ?", [dHook]);
        const dOkt = await loggInn(basis, D, 'admin');
        const dSide = await dOkt.hent(D.B + '/oversikt');
        sjekk('i en demo: siden svarer, uten Kalenderimport og Integrasjoner (de er stengt der), og lenkene virker',
            [dSide.status, synlige(dSide.tekst).includes('kalender'), synlige(dSide.tekst).includes('integrasjoner'), synlige(dSide.tekst).includes('personer'),
                await dodeLenker(dOkt, dSide.tekst, D.B)], [200, false, false, true, []]);

        // ---------------------------------------------------------------
        overskrift('Et kort som feiler, tar ikke ned siden');
        // ---------------------------------------------------------------
        const proveKort = (key, vis, hent) => ({ key, navn: () => key, lenke: () => ({ url: '/' + key, tekst: key }), vis: () => vis, hent });
        const logget = [];
        const ekte = console.error;
        console.error = (...a) => logget.push(a.map(String).join(' '));
        let bygget = { aktive: [], stille: [] };
        try {
            bygget = await byggOversikt({ t: (n) => n }, [
                proveKort('kaster', true, async () => { throw new Error('bom'); }),
                proveKort('virker', true, async () => [{ tekst: 'en linje' }]),
                proveKort('stille', true, async () => []),
                proveKort('skjult', false, async () => [{ tekst: 'skal ikke vises' }]),
            ]);
        } catch (feil) {
            bygget = { aktive: [{ key: 'byggOversikt kastet selv', linjer: [String(feil.message)] }], stille: [] };
        } finally {
            console.error = ekte;
        }
        sjekk('kortet som kaster, sier at tallene ikke kunne hentes; de andre er som de skal; feilen går til feilloggen',
            [bygget.aktive.map((c) => [c.key, c.linjer]), bygget.stille.map((c) => c.key), logget.some((l) => l.includes('kaster') && l.includes('bom'))],
            [[['kaster', [{ tekst: 'oversikt.kunneIkkeHente' }]], ['virker', [{ tekst: 'en linje' }]]], ['stille'], true]);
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
