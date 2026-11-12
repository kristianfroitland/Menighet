/**
 * Personsiden, oppsettet og møtesiden over HTTP (v1.72).
 *
 * `src/routes/adminUsers.js`, `adminOppsett.js` og skjemaene i `moteVisning.js` hadde ingen tester som
 * sendte skjemaene (test-crawl åpner bare sidene). Denne pakken gjør det samme som test-redigering gjør
 * for møteredigeringen: hvert skjema sendes, og den sjekker
 *  - virkningen i databasen,
 *  - at den som ikke skal få, ikke innlogget og manglende eller feil CSRF ikke endrer noe
 *    (én løkke over rutene mot et øyeblikksbilde av organisasjonen),
 *  - at id-er fra et annet møte eller en annen organisasjon ikke treffer noe,
 *  - rollegrensene (en ansatt kan ikke gjøre noen til admin eller røre en admin).
 *
 * Kjøres med: npm run test-skjema
 *
 * Egen server med e-posten slått av (ingen nøkkel), og egne organisasjoner `zz-skj-`, som kaskaderer fra `tenants`.
 * Legger du til et skjema på en av de tre sidene, legg det i `personRuter`, `oppsettRuter` eller `moteRuter`.
 */
require('dotenv').config();
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const meetingsRepo = require('../src/repos/meetings');
const staffingRepo = require('../src/repos/staffingRoles');
const besokRepo = require('../src/repos/besokstall');
const matRepo = require('../src/repos/mat');
const sangerRepo = require('../src/repos/sanger');
const bytteRepo = require('../src/repos/bytteforesporsler');
const vedleggRepo = require('../src/repos/kjoreplanVedlegg');
const intercomRepo = require('../src/repos/intercom');
const vedlegg = require('../src/vedlegg');
const { lagTeller, lagOkt, csrfFra, startServer } = require('./testhjelp');

const PREFIKS = 'zz-skj-';
const PASSORD = 'Testpassord123!';
const { sjekk, sjekkSant, overskrift, feil, oppsummer } = (() => {
    const t = lagTeller();
    return { sjekk: t.sjekk.bind(t), sjekkSant: t.sjekkSant.bind(t), overskrift: t.overskrift, feil: t.feil, oppsummer: t.oppsummer };
})();

async function ryddBort() {
    const [rader] = await pool.query('SELECT id FROM tenants WHERE slug LIKE ?', [PREFIKS + '%']);
    for (const r of rader) {
        await pool.query('DELETE FROM feillogg WHERE siste_tenant_id = ?', [r.id]);
        await pool.query('DELETE FROM tenants WHERE id = ?', [r.id]);
        // Bare mappene til testens egne organisasjoner (id-en kommer fra spørringen over).
        if (Number.isInteger(r.id) && r.id > 0) fs.rmSync(path.join(vedlegg.LAGRINGSROT, String(r.id)), { recursive: true, force: true });
    }
    await pool.query('DELETE FROM feillogg WHERE sti LIKE ?', [`/t/${PREFIKS}%`]);
    const [kontoer] = await pool.query('SELECT id FROM kontoer WHERE epost LIKE ?', [`%${PREFIKS}%`]);
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
    return rader.length;
}

async function lagOrganisasjon(navn) {
    const slug = PREFIKS + navn + '-' + Math.random().toString(36).slice(2, 8);
    const tenantId = await tenantsRepo.opprett({ slug, navn: 'Skjematest ' + navn, kalenderDomene: 'test.local', opprettetAv: null });
    const hash = bcrypt.hashSync(PASSORD, 4);
    const o = { tenantId, slug, B: `/t/${slug}` };
    const bruker = async (nokkel, visNavn, rolle, aktiv = true) => {
        const u = await usersRepo.opprettInvitasjon(tenantId, { navn: visNavn, epost: `${nokkel}@${slug}.local`, rolle });
        if (aktiv) await usersRepo.settPassordOgAktiver(u.id, hash);
        return u.id;
    };
    o.admin = await bruker('admin', 'Admin', 'admin');
    o.admin2 = await bruker('admin2', 'Annen Admin', 'admin');
    o.ansatt = await bruker('ansatt', 'Ansatt', 'ansatt');
    o.moteleder = await bruker('moteleder', 'Møteleder', 'moteleder');
    o.medlem = await bruker('medlem', 'Medlem', 'member');
    o.fri = await bruker('fri', 'Frida Fri', 'member');
    o.kokk = await bruker('kokk', 'Kari Kokk', 'member');
    o.invitert = await bruker('invitert', 'Ivar Invitert', 'member', false);
    o.borte = await bruker('borte', 'Bodil Borte', 'member');
    await usersRepo.settStatus(tenantId, o.borte, 'disabled');

    await staffingRepo.opprett(tenantId, 'Lyd');
    await staffingRepo.opprett(tenantId, 'Kjøkken', null, true);
    const roller = await staffingRepo.hentAlle(tenantId);
    o.lyd = roller.find((r) => r.navn === 'Lyd').id;
    o.kjokken = roller.find((r) => r.navn === 'Kjøkken').id;
    // Frida har Lyd som vanlig rolle: hun er den som kan ta over en vakt.
    await usersRepo.settVanligeRoller(tenantId, o.fri, [o.lyd]);

    o.s1 = await sangerRepo.opprett(tenantId, { tittel: 'Amazing Grace', artist: 'John Newton', standardToneart: 'G' }, null);
    o.m1 = await meetingsRepo.opprett(tenantId, { dato: '2099-05-03', tid: '11:00', tittel: 'Gudstjeneste', notat: '' });
    o.m2 = await meetingsRepo.opprett(tenantId, { dato: '2099-05-10', tid: '11:00', tittel: 'Neste søndag', notat: '' });
    await meetingsRepo.leggTilPunkt(tenantId, o.m1, { tittel: 'Velkommen', type: 'annet' });
    await meetingsRepo.leggTilPunkt(tenantId, o.m1, { tittel: 'Amazing Grace', type: 'sang', sangId: o.s1 });
    await meetingsRepo.leggTilPunkt(tenantId, o.m2, { tittel: 'Annet møte', type: 'annet' });
    const m1 = await meetingsRepo.finn(tenantId, o.m1);
    o.velkommen = m1.kjoreplan[0].id;
    o.sangPunkt = m1.kjoreplan[1].id;
    o.m2Punkt = (await meetingsRepo.finn(tenantId, o.m2)).kjoreplan[0].id;
    await meetingsRepo.settTildelinger(tenantId, o.m1, [{ roleId: o.lyd, userId: o.medlem }, { roleId: o.kjokken, userId: o.kokk }]);

    o.voksne = await besokRepo.opprettKategori(tenantId, 'Voksne');
    o.barn = await besokRepo.opprettKategori(tenantId, 'Barn');
    o.gammel = await besokRepo.opprettKategori(tenantId, 'Gammel');
    await besokRepo.settArkivert(tenantId, o.gammel, true);
    await matRepo.leggTilMal(tenantId, 'Dekk bord');
    await matRepo.leggTilMal(tenantId, 'Vask opp');
    const [maler] = await pool.query('SELECT id FROM mat_oppgave_maler WHERE tenant_id = ? ORDER BY rekkefolge', [tenantId]);
    o.mal1 = maler[0].id;
    o.mal2 = maler[1].id;
    await matRepo.kopierMalTilMote(tenantId, o.m1);
    const [oppgaver] = await pool.query('SELECT id FROM mat_oppgaver WHERE meeting_id = ? ORDER BY rekkefolge', [o.m1]);
    o.oppgave1 = oppgaver[0].id;
    o.oppgave2 = oppgaver[1].id;

    // Noter på velkomstpunktet, til merknadene.
    const PDF = Buffer.from('%PDF-1.4\n% test\n');
    const lagret = await vedlegg.lagre(tenantId, o.velkommen, { originalname: 'noter.pdf', buffer: PDF });
    await vedleggRepo.opprett(tenantId, o.velkommen, { type: 'node', etikett: '', opprinneligNavn: 'noter.pdf', lagretFilnavn: lagret, mimetype: 'application/pdf', storrelseBytes: PDF.length, lastetOppAv: null });
    const [[fil]] = await pool.query('SELECT id FROM kjoreplan_vedlegg WHERE lagret_filnavn = ?', [lagret]);
    o.fil = fil.id;
    return o;
}

async function loggInn(basis, org, nokkel) {
    const okt = lagOkt(basis);
    const r = await okt.post(org.B + '/logg-inn', { epost: `${nokkel}@${org.slug}.local`, passord: PASSORD });
    if (r.status !== 302) throw new Error(`innlogging som ${nokkel} feilet (${r.status})`);
    return okt;
}

/** Alt i organisasjonen et skjema på de tre sidene kan endre, som én tekst. */
async function tilstand(o) {
    const q = async (sql, verdier = [o.tenantId]) => (await pool.query(sql, verdier))[0];
    return JSON.stringify({
        users: await q(`SELECT u.id, u.navn, u.epost, u.telefon, u.notat, u.rolle, u.status, u.ekstra_tilganger, u.kan_bestille_design,
                               u.er_designer, u.intercom_base, u.invite_token, u.lenke_kun_epost, k.passord_hash, k.laast_ute_til, k.totp_aktivert
                          FROM users u LEFT JOIN kontoer k ON k.id = u.konto_id WHERE u.tenant_id = ? ORDER BY u.id`),
        vanlige: await q('SELECT v.user_id, v.role_id FROM user_vanlige_roller v JOIN users u ON u.id = v.user_id WHERE u.tenant_id = ? ORDER BY 1, 2'),
        innstillinger: await q('SELECT * FROM tenant_settings WHERE tenant_id = ?'),
        moduler: await q('SELECT niva, modul FROM tenant_moduler_av WHERE tenant_id = ? ORDER BY 1, 2'),
        kategorier: await q('SELECT id, navn, rekkefolge, arkivert FROM besok_kategorier WHERE tenant_id = ? ORDER BY id'),
        besok: await q('SELECT b.meeting_id, b.kategori_id, b.antall FROM besokstall b JOIN meetings m ON m.id = b.meeting_id WHERE m.tenant_id = ? ORDER BY 1, 2'),
        matMaler: await q('SELECT id, tekst, rekkefolge FROM mat_oppgave_maler WHERE tenant_id = ? ORDER BY id'),
        matMote: await q('SELECT mm.meeting_id, mm.meny, mm.forventet_antall FROM mat_mote mm JOIN meetings m ON m.id = mm.meeting_id WHERE m.tenant_id = ? ORDER BY 1'),
        matOppgaver: await q('SELECT o.id, o.tekst, o.rekkefolge, o.fullfort FROM mat_oppgaver o JOIN meetings m ON m.id = o.meeting_id WHERE m.tenant_id = ? ORDER BY o.id'),
        toneart: await q('SELECT user_id, sang_id, toneart FROM bruker_sang_toneart WHERE tenant_id = ? ORDER BY 1, 2'),
        bytte: await q('SELECT id, role_id, fra_user_id, til_user_id, status FROM bytteforesporsler WHERE tenant_id = ? ORDER BY id'),
        tildelinger: await q('SELECT t.meeting_id, t.role_id, t.user_id, t.svar FROM tildelinger t JOIN meetings m ON m.id = t.meeting_id WHERE m.tenant_id = ? ORDER BY 1, 2, 3'),
        punktNotater: await q('SELECT user_id, kjoreplan_item_id, notat FROM punkt_notater WHERE tenant_id = ? ORDER BY 1, 2'),
        moteNotater: await q('SELECT user_id, meeting_id, notat FROM mote_notater WHERE tenant_id = ? ORDER BY 1, 2'),
        merknader: await q('SELECT vedlegg_id, user_id, data FROM vedlegg_merknader WHERE tenant_id = ? ORDER BY 1, 2'),
    });
}

/**
 * Hver rute: ikke innlogget → innloggingen; hver økt i `avvist` (med gyldig CSRF) → ingen endring; den som får,
 * uten CSRF og med feil CSRF → ingen endring. Gir lista over ruter som slapp gjennom.
 */
async function avvisningsloype(basis, o, ruter, okter, csrf, rot) {
    const slapp = [];
    const anonym = lagOkt(basis);
    for (const { sti, felter, avvist, far } of ruter) {
        const for0 = await tilstand(o);
        const url = rot + sti;
        const r = await anonym.post(url, felter);
        if (r.status !== 302 || !(r.sted || '').endsWith('/logg-inn') || (await tilstand(o)) !== for0) slapp.push(`${sti}: ikke innlogget`);
        for (const hvem of avvist) {
            await okter[hvem].post(url, { ...felter, csrf: csrf[hvem] });
            if ((await tilstand(o)) !== for0) slapp.push(`${sti}: ${hvem}`);
        }
        await okter[far].post(url, felter);
        if ((await tilstand(o)) !== for0) slapp.push(`${sti}: uten CSRF`);
        await okter[far].post(url, { ...felter, csrf: 'a'.repeat(64) });
        if ((await tilstand(o)) !== for0) slapp.push(`${sti}: feil CSRF`);
    }
    return slapp;
}

async function kjor(basis, A, Bo) {
    const okter = {};
    const csrf = {};
    for (const n of ['admin', 'ansatt', 'moteleder', 'medlem', 'fri', 'kokk']) {
        okter[n] = await loggInn(basis, A, n);
        csrf[n] = csrfFra((await okter[n].hent(`${A.B}/mote/${A.m1}`)).tekst);
        if (!csrf[n]) throw new Error(`fant ikke csrf-tokenet for ${n}`);
    }
    const P = `${A.B}/admin-personer`;
    const O = `${A.B}/admin-oppsett`;
    const M = `${A.B}/mote/${A.m1}`;
    const brukerRad = async (id) => (await pool.query(
        'SELECT u.navn, u.telefon, u.rolle, u.status, u.invite_token, k.laast_ute_til, k.totp_aktivert, k.passord_hash FROM users u LEFT JOIN kontoer k ON k.id = u.konto_id WHERE u.id = ?', [id]))[0][0] || null;
    const innstilling = async (kolonne) => (await pool.query(`SELECT ${kolonne} AS v FROM tenant_settings WHERE tenant_id = ?`, [A.tenantId]))[0][0].v;

    // ---------------------------------------------------------------
    overskrift('Personsiden: hvem som får, og CSRF');
    // ---------------------------------------------------------------
    const personRuter = [
        { sti: '/inviter', felter: { navn: 'Ny Person', epost: `ny@${A.slug}.local`, rolle: 'member' } },
        { sti: '/inviter-pa-nytt', felter: { id: A.invitert } },
        { sti: '/lagre', felter: { id: A.fri, navn: 'Endret navn', epost: `fri@${A.slug}.local`, rolle: 'member' } },
        { sti: '/nytt-passord', felter: { id: A.fri } },
        { sti: '/las-opp', felter: { id: A.fri } },
        { sti: '/tofaktor-av', felter: { id: A.fri } },
        { sti: '/deaktiver', felter: { id: A.fri } },
        { sti: '/reaktiver', felter: { id: A.borte } },
        { sti: '/slett', felter: { id: A.fri } },
    ].map((r) => ({ ...r, avvist: ['moteleder', 'medlem'], far: 'admin' }));
    // Låst og med tofaktor, så «lås opp» og «tofaktor av» har noe å endre.
    const [[friKonto]] = await pool.query('SELECT konto_id FROM users WHERE id = ?', [A.fri]);
    await pool.query("UPDATE kontoer SET laast_ute_til = NOW() + INTERVAL 1 HOUR, totp_aktivert = 1, totp_hemmelighet = 'JBSWY3DPEHPK3PXP' WHERE id = ?", [friKonto.konto_id]);
    sjekk('møteleder og medlem får ikke endre noe, og heller ikke den som mangler innlogging eller CSRF',
        await avvisningsloype(basis, A, personRuter, okter, csrf, P), []);
    sjekk('...møteleder og medlem får 403 på siden', [(await okter.moteleder.hent(P)).status, (await okter.medlem.hent(P)).status], [403, 403]);

    // ---------------------------------------------------------------
    overskrift('Personsiden: hva skjemaene gjør');
    // ---------------------------------------------------------------
    let r = await okter.admin.post(`${P}/inviter`, { csrf: csrf.admin, navn: 'Nina Ny', epost: `nina@${A.slug}.local`, rolle: 'member', telefon: '12345678' });
    const [[nina]] = await pool.query('SELECT id, rolle, status, telefon, invite_token FROM users WHERE tenant_id = ? AND epost = ?', [A.tenantId, `nina@${A.slug}.local`]);
    sjekk('inviter: en invitert rad med rollen, telefonen og en lenke', [nina.rolle, nina.status, nina.telefon, /^[a-f0-9]{64}$/.test(nina.invite_token), /invitertId=/.test(r.sted || '')], ['member', 'invited', '12345678', true, true]);
    r = await okter.admin.post(`${P}/inviter`, { csrf: csrf.admin, navn: 'Nina igjen', epost: `nina@${A.slug}.local`, rolle: 'member' });
    sjekk('...samme e-post to ganger: avvist', [/feil=finnes/.test(r.sted || ''), (await pool.query('SELECT COUNT(*) AS n FROM users WHERE tenant_id = ? AND epost = ?', [A.tenantId, `nina@${A.slug}.local`]))[0][0].n], [true, 1]);
    r = await okter.ansatt.post(`${P}/inviter`, { csrf: csrf.ansatt, navn: 'Ola Admin', epost: `ola@${A.slug}.local`, rolle: 'admin' });
    sjekk('...en ansatt kan ikke invitere en admin', [/feil=rolle/.test(r.sted || ''), (await pool.query('SELECT COUNT(*) AS n FROM users WHERE epost = ?', [`ola@${A.slug}.local`]))[0][0].n], [true, 0]);
    await okter.admin.post(`${P}/inviter`, { csrf: csrf.admin, navn: '', epost: `tom@${A.slug}.local`, rolle: 'member' });
    sjekk('...uten navn: ingenting', (await pool.query('SELECT COUNT(*) AS n FROM users WHERE epost = ?', [`tom@${A.slug}.local`]))[0][0].n, 0);
    await okter.admin.post(`${P}/inviter`, { csrf: csrf.admin, navn: 'Roller Rolf', epost: `rolf@${A.slug}.local`, rolle: 'member', rollerSkjema: '1', vanligeRoller: [String(A.lyd)] });
    const [[rolf]] = await pool.query('SELECT id FROM users WHERE epost = ?', [`rolf@${A.slug}.local`]);
    sjekk('...med de vanlige rollene fra skjemaet', (await pool.query('SELECT role_id FROM user_vanlige_roller WHERE user_id = ?', [rolf.id]))[0].map((x) => x.role_id), [A.lyd]);

    const tokenFor = (await brukerRad(A.invitert)).invite_token;
    await okter.admin.post(`${P}/inviter-pa-nytt`, { csrf: csrf.admin, id: A.invitert });
    sjekk('inviter på nytt: ny lenke', [(await brukerRad(A.invitert)).invite_token !== tokenFor, /^[a-f0-9]{64}$/.test((await brukerRad(A.invitert)).invite_token)], [true, true]);

    await okter.admin.post(`${P}/lagre`, { csrf: csrf.admin, id: A.fri, navn: 'Frida Endret', epost: `fri@${A.slug}.local`, rolle: 'moteleder', telefon: '99999999' });
    sjekk('lagre: navn, telefon og tilgang', [(await brukerRad(A.fri)).navn, (await brukerRad(A.fri)).telefon, (await brukerRad(A.fri)).rolle], ['Frida Endret', '99999999', 'moteleder']);
    await okter.admin.post(`${P}/lagre`, { csrf: csrf.admin, id: A.fri, navn: 'Frida Fri', epost: `fri@${A.slug}.local`, rolle: 'member' });
    sjekk('...uten markøren for rollene røres ikke de vanlige rollene (skjemaet viste dem ikke)', (await pool.query('SELECT role_id FROM user_vanlige_roller WHERE user_id = ?', [A.fri]))[0].map((x) => x.role_id), [A.lyd]);
    await okter.admin.post(`${P}/lagre`, { csrf: csrf.admin, id: A.fri, navn: 'Frida Fri', epost: `fri@${A.slug}.local`, rolle: 'member', rollerSkjema: '1' });
    sjekk('...med markøren og ingen avkrysset: ingen vanlige roller', (await pool.query('SELECT COUNT(*) AS n FROM user_vanlige_roller WHERE user_id = ?', [A.fri]))[0][0].n, 0);
    await usersRepo.settVanligeRoller(A.tenantId, A.fri, [A.lyd]);
    r = await okter.ansatt.post(`${P}/lagre`, { csrf: csrf.ansatt, id: A.fri, navn: 'Frida Fri', epost: `fri@${A.slug}.local`, rolle: 'admin' });
    sjekk('...en ansatt kan ikke gjøre noen til admin', [/feil=rolle/.test(r.sted || ''), (await brukerRad(A.fri)).rolle], [true, 'member']);
    r = await okter.ansatt.post(`${P}/lagre`, { csrf: csrf.ansatt, id: A.admin2, navn: 'Kapret', epost: `admin2@${A.slug}.local`, rolle: 'member' });
    sjekk('...og ikke endre en admin', [/feil=rolle/.test(r.sted || ''), (await brukerRad(A.admin2)).navn, (await brukerRad(A.admin2)).rolle], [true, 'Annen Admin', 'admin']);
    const hashFor = (await brukerRad(A.fri)).passord_hash;
    r = await okter.admin.post(`${P}/lagre`, { csrf: csrf.admin, id: A.fri, navn: 'Frida Fri', epost: `fri@${A.slug}.local`, rolle: 'member', nyttPassord: 'kort' });
    sjekk('...for kort passord: avvist, passordet står', [/feil=passordlengde/.test(r.sted || ''), (await brukerRad(A.fri)).passord_hash === hashFor], [true, true]);
    await okter.admin.post(`${P}/lagre`, { csrf: csrf.admin, id: Bo.fri, navn: 'Kapret', epost: `fri@${Bo.slug}.local`, rolle: 'admin' });
    sjekk('...en person i en annen organisasjon: urørt', [(await brukerRad(Bo.fri)).navn, (await brukerRad(Bo.fri)).rolle], ['Frida Fri', 'member']);

    await okter.admin.post(`${P}/nytt-passord`, { csrf: csrf.admin, id: A.fri });
    sjekk('nytt passord: en lenke, og det gamle passordet virker til lenken brukes', [/^[a-f0-9]{64}$/.test((await brukerRad(A.fri)).invite_token || ''), (await brukerRad(A.fri)).passord_hash === hashFor, (await brukerRad(A.fri)).status], [true, true, 'active']);
    await okter.admin.post(`${P}/las-opp`, { csrf: csrf.admin, id: A.fri });
    sjekk('lås opp: sperren er borte', (await brukerRad(A.fri)).laast_ute_til, null);
    await okter.admin.post(`${P}/tofaktor-av`, { csrf: csrf.admin, id: A.fri });
    sjekk('tofaktor av', Number((await brukerRad(A.fri)).totp_aktivert), 0);
    for (const sti of ['/deaktiver', '/slett']) await okter.ansatt.post(`${P}${sti}`, { csrf: csrf.ansatt, id: A.admin2 });
    sjekk('en ansatt kan verken deaktivere eller slette en admin', (await brukerRad(A.admin2)).status, 'active');
    await okter.admin.post(`${P}/deaktiver`, { csrf: csrf.admin, id: A.fri });
    sjekk('deaktiver', (await brukerRad(A.fri)).status, 'disabled');
    await okter.admin.post(`${P}/reaktiver`, { csrf: csrf.admin, id: A.fri });
    sjekk('reaktiver', (await brukerRad(A.fri)).status, 'active');
    for (const sti of ['/deaktiver', '/slett', '/nytt-passord']) await okter.admin.post(`${P}${sti}`, { csrf: csrf.admin, id: Bo.fri });
    sjekk('deaktiver, slett og nytt passord for en person i en annen organisasjon: urørt', [(await brukerRad(Bo.fri)).status, (await brukerRad(Bo.fri)).invite_token], ['active', null]);
    await okter.admin.post(`${P}/slett`, { csrf: csrf.admin, id: rolf.id });
    sjekk('slett: raden og de vanlige rollene er borte', [await brukerRad(rolf.id), (await pool.query('SELECT COUNT(*) AS n FROM user_vanlige_roller WHERE user_id = ?', [rolf.id]))[0][0].n], [null, 0]);

    // ---------------------------------------------------------------
    overskrift('Oppsettet: hvem som får, og CSRF');
    // ---------------------------------------------------------------
    const oppsettRuter = [
        { sti: '/visning', felter: { vis: ['vis_merknader'], krevSvar: '' }, adminAlene: true },
        { sti: '/moduler', felter: { modul: ['kjoreplan', 'bemanning'] }, adminAlene: true },
        { sti: '/paaminnelse', felter: { paaminnelseDager: '5' }, adminAlene: true },
        { sti: '/plan-utkast', felter: { utkast: '1' }, adminAlene: true },
        { sti: '/bytt-feed-nokkel', felter: {}, adminAlene: true },
        { sti: '/sondagsskole-etiketter', felter: { eldre: 'Store', yngre: 'Små', mat: 'Mat', notat: 'Notat' } },
        { sti: '/besok-kategori', felter: { navn: 'Ungdom' } },
        { sti: `/besok-kategori/${A.barn}/slett`, felter: {} },
        { sti: `/besok-kategori/${A.gammel}/hent-fram`, felter: {} },
        { sti: `/besok-kategori/${A.barn}/flytt`, felter: { retning: 'opp' } },
        { sti: '/mat-oppgave', felter: { tekst: 'Kaffe' } },
        { sti: `/mat-oppgave/${A.mal2}/slett`, felter: {} },
        { sti: `/mat-oppgave/${A.mal2}/flytt`, felter: { retning: 'opp' } },
    ].map((r) => ({ ...r, avvist: r.adminAlene ? ['ansatt', 'moteleder', 'medlem'] : ['moteleder', 'medlem'], far: 'admin' }));
    sjekk('møteleder og medlem får ikke endre noe, en ansatt heller ikke det som er admins, og ikke uten innlogging eller CSRF',
        await avvisningsloype(basis, A, oppsettRuter, okter, csrf, O), []);

    // ---------------------------------------------------------------
    overskrift('Oppsettet: hva skjemaene gjør');
    // ---------------------------------------------------------------
    await okter.admin.post(`${O}/visning`, { csrf: csrf.admin, vis: ['vis_merknader', 'vis_live_nedtelling', 'ikke_en_kolonne'], krevSvar: '1' });
    sjekk('visning: bare de avkryssede er på, og et oppdiktet felt treffer ingenting',
        [await innstilling('vis_merknader'), await innstilling('vis_autoscroll'), await innstilling('vis_live_nedtelling'), await innstilling('vis_live_notater'), await innstilling('krev_svar')].map(Number), [1, 0, 1, 0, 1]);
    await okter.admin.post(`${O}/moduler`, { csrf: csrf.admin, modul: ['kjoreplan', 'bemanning', 'sanger', 'besok', 'mat', 'sondagsskole', 'chat', 'intercom'] });
    sjekk('funksjoner: det som ikke er krysset av, er av på organisasjonsnivå', (await pool.query("SELECT modul FROM tenant_moduler_av WHERE tenant_id = ? AND niva = 'org'", [A.tenantId]))[0].map((x) => x.modul), ['design']);
    await okter.admin.post(`${O}/moduler`, { csrf: csrf.admin, modul: ['kjoreplan', 'bemanning', 'sanger', 'besok', 'mat', 'sondagsskole', 'chat', 'design', 'intercom'] });
    await okter.admin.post(`${O}/paaminnelse`, { csrf: csrf.admin, paaminnelseDager: '7' });
    sjekk('påminnelse: dagene lagres', Number(await innstilling('paaminnelse_dager')), 7);
    await okter.admin.post(`${O}/paaminnelse`, { csrf: csrf.admin, paaminnelseDager: '6' });
    await okter.admin.post(`${O}/paaminnelse`, { csrf: csrf.admin, paaminnelseDager: 'mange' });
    sjekk('...et valg som ikke finnes, gjør ingenting', Number(await innstilling('paaminnelse_dager')), 7);
    const feedFor = await innstilling('feed_nokkel');
    await okter.admin.post(`${O}/bytt-feed-nokkel`, { csrf: csrf.admin });
    sjekk('gamle kalenderlenker: ny nøkkel', (await innstilling('feed_nokkel')) !== feedFor, true);
    await okter.ansatt.post(`${O}/sondagsskole-etiketter`, { csrf: csrf.ansatt, eldre: '  Store barn ', yngre: '', mat: 'Snacks', notat: 'x'.repeat(200) });
    sjekk('søndagsskolens kolonner (også en ansatt): trimmet, tomt blir standard, langt kortes',
        [await innstilling('ss_etikett_eldre'), await innstilling('ss_etikett_yngre'), await innstilling('ss_etikett_mat'), (await innstilling('ss_etikett_notat')).length], ['Store barn', 'Tema yngre', 'Snacks', 80]);
    const kategorier = async () => (await pool.query('SELECT id, navn, arkivert FROM besok_kategorier WHERE tenant_id = ? ORDER BY rekkefolge, id', [A.tenantId]))[0];
    await okter.ansatt.post(`${O}/besok-kategori`, { csrf: csrf.ansatt, navn: 'Ungdom' });
    sjekk('besøkskategori: ny', (await kategorier()).map((k) => k.navn).includes('Ungdom'), true);
    const ungdom = (await kategorier()).find((k) => k.navn === 'Ungdom').id;
    await okter.ansatt.post(`${O}/besok-kategori`, { csrf: csrf.ansatt, id: String(ungdom), navn: 'Unge' });
    sjekk('...endre navn', (await kategorier()).find((k) => k.id === ungdom).navn, 'Unge');
    await okter.ansatt.post(`${O}/besok-kategori/${ungdom}/flytt`, { csrf: csrf.ansatt, retning: 'opp' });
    sjekk('...flytt opp', (await kategorier()).map((k) => k.navn).indexOf('Unge') < (await kategorier()).map((k) => k.navn).indexOf('Gammel'), true);
    await okter.ansatt.post(`${O}/besok-kategori/${A.gammel}/hent-fram`, { csrf: csrf.ansatt });
    sjekk('...hent fram en arkivert', Number((await kategorier()).find((k) => k.id === A.gammel).arkivert), 0);
    await besokRepo.settForMote(A.tenantId, A.m1, { [A.voksne]: '10' }, A.admin);
    await okter.ansatt.post(`${O}/besok-kategori/${A.voksne}/slett`, { csrf: csrf.ansatt });
    await okter.ansatt.post(`${O}/besok-kategori/${ungdom}/slett`, { csrf: csrf.ansatt });
    sjekk('...slett: en i bruk arkiveres (tallene står), en ubrukt er borte',
        [Number((await kategorier()).find((k) => k.id === A.voksne).arkivert), (await kategorier()).some((k) => k.id === ungdom)], [1, false]);
    const bKat = Bo.barn;
    for (const [sti, felter] of [['/besok-kategori', { id: String(bKat), navn: 'Kapret' }], [`/besok-kategori/${bKat}/slett`, {}]]) await okter.admin.post(`${O}${sti}`, { csrf: csrf.admin, ...felter });
    sjekk('...en annen organisasjons kategori: urørt', (await pool.query('SELECT navn, arkivert FROM besok_kategorier WHERE id = ?', [bKat]))[0][0], { navn: 'Barn', arkivert: 0 });
    const maler = async () => (await pool.query('SELECT id, tekst FROM mat_oppgave_maler WHERE tenant_id = ? ORDER BY rekkefolge, id', [A.tenantId]))[0];
    await okter.ansatt.post(`${O}/mat-oppgave`, { csrf: csrf.ansatt, tekst: 'Kaffe' });
    sjekk('kjøkkenets mal: ny linje nederst', (await maler()).map((m) => m.tekst), ['Dekk bord', 'Vask opp', 'Kaffe']);
    await okter.ansatt.post(`${O}/mat-oppgave`, { csrf: csrf.ansatt, id: String(A.mal1), tekst: 'Dekk alle bord' });
    await okter.ansatt.post(`${O}/mat-oppgave`, { csrf: csrf.ansatt, id: String(A.mal2), tekst: '   ' });
    sjekk('...endre, og tom tekst endrer ingenting', (await maler()).map((m) => m.tekst), ['Dekk alle bord', 'Vask opp', 'Kaffe']);
    await okter.ansatt.post(`${O}/mat-oppgave/${A.mal2}/flytt`, { csrf: csrf.ansatt, retning: 'opp' });
    sjekk('...flytt opp', (await maler()).map((m) => m.tekst), ['Vask opp', 'Dekk alle bord', 'Kaffe']);
    await okter.ansatt.post(`${O}/mat-oppgave/${A.mal2}/slett`, { csrf: csrf.ansatt });
    sjekk('...slett, og møtets egen kopi står (den er løsrevet fra malen)', [(await maler()).map((m) => m.tekst), (await pool.query('SELECT COUNT(*) AS n FROM mat_oppgaver WHERE meeting_id = ?', [A.m1]))[0][0].n], [['Dekk alle bord', 'Kaffe'], 2]);
    const bMal = { id: Bo.mal1 };
    for (const [sti, felter] of [['/mat-oppgave', { id: String(bMal.id), tekst: 'Kapret' }], [`/mat-oppgave/${bMal.id}/slett`, {}]]) await okter.admin.post(`${O}${sti}`, { csrf: csrf.admin, ...felter });
    sjekk('...en annen organisasjons mal: urørt', (await pool.query('SELECT tekst FROM mat_oppgave_maler WHERE id = ?', [bMal.id]))[0].map((x) => x.tekst), ['Dekk bord']);

    // ---------------------------------------------------------------
    overskrift('Møtesiden: hvem som får, og CSRF');
    // ---------------------------------------------------------------
    const bytteId = await bytteRepo.opprett(A.tenantId, A.m1, A.lyd, A.medlem, 'Syk');
    const moteRuter = [
        { sti: '/besokstall', felter: { [`besok_${A.barn}`]: '42' }, avvist: ['medlem', 'kokk'], far: 'admin' },
        { sti: '/mat/detaljer', felter: { meny: 'Suppe', antall: '40' }, avvist: ['medlem', 'moteleder'], far: 'kokk' },
        { sti: '/mat/oppgave', felter: { tekst: 'Kaffe' }, avvist: ['medlem', 'moteleder'], far: 'kokk' },
        { sti: `/mat/oppgave/${A.oppgave1}/fullfor`, felter: { fullfort: 'on' }, avvist: ['medlem', 'moteleder'], far: 'kokk' },
        { sti: `/mat/oppgave/${A.oppgave2}/slett`, felter: {}, avvist: ['medlem', 'moteleder'], far: 'kokk' },
        { sti: `/mat/oppgave/${A.oppgave2}/flytt`, felter: { retning: 'opp' }, avvist: ['medlem', 'moteleder'], far: 'kokk' },
        { sti: `/punkt/${A.sangPunkt}/min-toneart`, felter: { toneart: 'A' }, avvist: [], far: 'medlem' },
        { sti: '/bytte', felter: { roleId: String(A.kjokken), begrunnelse: 'Bortreist' }, avvist: ['fri'], far: 'kokk' },
        { sti: `/bytte/${bytteId}/trekk`, felter: {}, avvist: ['fri', 'kokk'], far: 'medlem' },
        { sti: `/bytte/${bytteId}/ta-over`, felter: {}, avvist: ['kokk', 'moteleder'], far: 'fri' },
        { sti: `/punkt/${A.velkommen}/vedlegg/${A.fil}/merknad`, felter: { data: '{"streker":[]}' }, avvist: [], far: 'medlem' },
        { sti: '/notat', felter: { punktId: String(A.velkommen), notat: 'Husk mikrofon' }, avvist: [], far: 'medlem' },
        { sti: '/mote-notat', felter: { notat: 'Kom tidlig' }, avvist: [], far: 'medlem' },
        { sti: '/svar', felter: { roleId: String(A.lyd), svar: 'bekreftet' }, avvist: ['fri', 'kokk'], far: 'medlem' },
    ];
    sjekk('den som ikke skal få, ikke innlogget og uten eller med feil CSRF: ingen endring',
        await avvisningsloype(basis, A, moteRuter, okter, csrf, M), []);
    const jsonUten = [];
    for (const sti of [`/punkt/${A.sangPunkt}/min-toneart`, `/punkt/${A.velkommen}/stand-side`, `/punkt/${A.velkommen}/vedlegg/${A.fil}/merknad`]) {
        if ((await okter.medlem.post(M + sti, { toneart: 'A', aksjon: 'ta-lederskap', data: '{}' })).status !== 403) jsonUten.push(sti);
    }
    sjekk('...og de som svarer med JSON, gir 403 uten CSRF', jsonUten, []);

    // ---------------------------------------------------------------
    overskrift('Møtesiden: hva skjemaene gjør');
    // ---------------------------------------------------------------
    const besok = async () => Object.fromEntries((await pool.query('SELECT kategori_id, antall FROM besokstall WHERE meeting_id = ?', [A.m1]))[0].map((x) => [x.kategori_id, x.antall]));
    await okter.moteleder.post(`${M}/besokstall`, { csrf: csrf.moteleder, [`besok_${A.barn}`]: '42', [`besok_${bKat}`]: '99' });
    sjekk('besøkstall: møtelederen registrerer, og en annen organisasjons kategori treffer ingenting', [(await besok())[A.barn], (await besok())[bKat]], [42, undefined]);
    await okter.moteleder.post(`${M}/besokstall`, { csrf: csrf.moteleder, [`besok_${A.barn}`]: '' });
    sjekk('...et tomt felt fjerner tallet (ikke 0)', (await besok())[A.barn], undefined);

    const matMote = async () => (await pool.query('SELECT meny, forventet_antall FROM mat_mote WHERE meeting_id = ?', [A.m1]))[0][0] || null;
    await okter.kokk.post(`${M}/mat/detaljer`, { csrf: csrf.kokk, meny: 'Suppe og brød', antall: '45' });
    sjekk('mat: den med kjøkkenrolle på møtet lagrer meny og antall', await matMote(), { meny: 'Suppe og brød', forventet_antall: 45 });
    await okter.kokk.post(`${A.B}/mote/${A.m2}/mat/detaljer`, { csrf: csrf.kokk, meny: 'Kapret', antall: '1' });
    sjekk('...men ikke på et møte der den ikke står på kjøkkenet', (await pool.query('SELECT COUNT(*) AS n FROM mat_mote WHERE meeting_id = ?', [A.m2]))[0][0].n, 0);
    const oppgaver = async (mote = A.m1) => (await pool.query('SELECT id, tekst, fullfort FROM mat_oppgaver WHERE meeting_id = ? ORDER BY rekkefolge, id', [mote]))[0];
    await okter.kokk.post(`${M}/mat/oppgave`, { csrf: csrf.kokk, tekst: 'Kaffe' });
    sjekk('...ny oppgave', (await oppgaver()).map((x) => x.tekst), ['Dekk bord', 'Vask opp', 'Kaffe']);
    await okter.kokk.post(`${M}/mat/oppgave/${A.oppgave1}/fullfor`, { csrf: csrf.kokk, fullfort: 'on' });
    sjekk('...fullført', Number((await oppgaver()).find((x) => x.id === A.oppgave1).fullfort), 1);
    await okter.kokk.post(`${M}/mat/oppgave/${A.oppgave2}/flytt`, { csrf: csrf.kokk, retning: 'opp' });
    sjekk('...flytt opp', (await oppgaver()).map((x) => x.tekst), ['Vask opp', 'Dekk bord', 'Kaffe']);
    await okter.kokk.post(`${M}/mat/oppgave/${A.oppgave2}/slett`, { csrf: csrf.kokk });
    sjekk('...slett', (await oppgaver()).map((x) => x.tekst), ['Dekk bord', 'Kaffe']);
    await matRepo.leggTilOppgave(A.tenantId, A.m2, 'På et annet møte');
    const annenOppgave = (await oppgaver(A.m2))[0].id;
    for (const sti of [`/mat/oppgave/${annenOppgave}/slett`, `/mat/oppgave/${annenOppgave}/fullfor`]) await okter.admin.post(M + sti, { csrf: csrf.admin, fullfort: 'on' });
    sjekk('...en oppgave på et annet møte kan ikke endres herfra', (await oppgaver(A.m2)).map((x) => [x.tekst, Number(x.fullfort)]), [['På et annet møte', 0]]);

    const toneart = async (bruker) => ((await pool.query('SELECT toneart FROM bruker_sang_toneart WHERE user_id = ? AND sang_id = ?', [bruker, A.s1]))[0][0] || {}).toneart || null;
    r = await okter.medlem.post(`${M}/punkt/${A.sangPunkt}/min-toneart`, { csrf: csrf.medlem, toneart: 'A' });
    sjekk('min toneart: lagret på personen selv', [r.status, await toneart(A.medlem), await toneart(A.fri)], [200, 'A', null]);
    r = await okter.medlem.post(`${M}/punkt/${A.velkommen}/min-toneart`, { csrf: csrf.medlem, toneart: 'A' });
    sjekk('...et punkt uten sang: 400; et punkt i et annet møte: 404', [r.status, (await okter.medlem.post(`${M}/punkt/${A.m2Punkt}/min-toneart`, { csrf: csrf.medlem, toneart: 'A' })).status], [400, 404]);
    await okter.medlem.post(`${M}/punkt/${A.sangPunkt}/min-toneart`, { csrf: csrf.medlem, toneart: '' });
    sjekk('...tomt: tilbake til bandets', await toneart(A.medlem), null);

    const notat = async (bruker) => ((await pool.query('SELECT notat FROM punkt_notater WHERE user_id = ? AND kjoreplan_item_id = ?', [bruker, A.velkommen]))[0][0] || {}).notat || null;
    await okter.medlem.post(`${M}/notat`, { csrf: csrf.medlem, punktId: String(A.velkommen), notat: 'Husk mikrofon' });
    sjekk('mitt notat på et punkt: bare mitt', [await notat(A.medlem), await notat(A.fri)], ['Husk mikrofon', null]);
    await okter.medlem.post(`${M}/notat`, { csrf: csrf.medlem, punktId: String(A.m2Punkt), notat: 'Feil møte' });
    sjekk('...et punkt i et annet møte: ingenting', (await pool.query('SELECT COUNT(*) AS n FROM punkt_notater WHERE kjoreplan_item_id = ?', [A.m2Punkt]))[0][0].n, 0);
    await okter.fri.post(`${M}/mote-notat`, { csrf: csrf.fri, notat: 'Kom tidlig' });
    sjekk('mitt notat til møtet', (await pool.query('SELECT user_id, notat FROM mote_notater WHERE meeting_id = ?', [A.m1]))[0], [{ user_id: A.fri, notat: 'Kom tidlig' }]);

    r = await okter.medlem.post(`${M}/punkt/${A.velkommen}/vedlegg/${A.fil}/merknad`, { csrf: csrf.medlem, data: '{"streker":[1,2]}' });
    sjekk('merknader på noter: lagret for personen', [r.status, (await pool.query('SELECT user_id, data FROM vedlegg_merknader WHERE vedlegg_id = ?', [A.fil]))[0]], [200, [{ user_id: A.medlem, data: '{"streker":[1,2]}' }]]);
    sjekk('...ugyldig JSON: 400; noter på et annet punkt: 404',
        [(await okter.medlem.post(`${M}/punkt/${A.velkommen}/vedlegg/${A.fil}/merknad`, { csrf: csrf.medlem, data: '{ikke json' })).status,
            (await okter.medlem.post(`${M}/punkt/${A.sangPunkt}/vedlegg/${A.fil}/merknad`, { csrf: csrf.medlem, data: '{}' })).status], [400, 404]);

    const svar = async (bruker, rolle) => ((await pool.query('SELECT svar FROM tildelinger WHERE meeting_id = ? AND user_id = ? AND role_id = ?', [A.m1, bruker, rolle]))[0][0] || {}).svar || null;
    await okter.medlem.post(`${M}/svar`, { csrf: csrf.medlem, roleId: String(A.lyd), svar: 'bekreftet' });
    sjekk('svar: på personens egen vakt', await svar(A.medlem, A.lyd), 'bekreftet');
    const kokkSvar = await svar(A.kokk, A.kjokken);
    await okter.medlem.post(`${M}/svar`, { csrf: csrf.medlem, roleId: String(A.kjokken), svar: 'avslatt' });
    await okter.medlem.post(`${M}/svar`, { csrf: csrf.medlem, roleId: String(A.lyd), svar: 'kanskje' });
    sjekk('...en vakt personen ikke har (kokkens), eller et svar som ikke finnes: ingenting', [await svar(A.kokk, A.kjokken), await svar(A.medlem, A.lyd)], [kokkSvar, 'bekreftet']);
    await pool.query('UPDATE tenant_settings SET krev_svar = 0 WHERE tenant_id = ?', [A.tenantId]);
    await okter.medlem.post(`${M}/svar`, { csrf: csrf.medlem, roleId: String(A.lyd), svar: 'avslatt' });
    sjekk('...menigheter uten ja/nei: ruten er stengt', await svar(A.medlem, A.lyd), 'bekreftet');
    await pool.query('UPDATE tenant_settings SET krev_svar = 1 WHERE tenant_id = ?', [A.tenantId]);

    const bytte = async (id) => (await pool.query('SELECT status, til_user_id FROM bytteforesporsler WHERE id = ?', [id]))[0][0];
    r = await okter.kokk.post(`${M}/bytte/${bytteId}/ta-over`, { csrf: csrf.kokk });
    sjekk('ta over: en som ikke har rollen som vanlig rolle, får ikke', [/bytte=ikke_egnet/.test(r.sted || ''), (await bytte(bytteId)).status], [true, 'apen']);
    await okter.fri.post(`${M}/bytte/${bytteId}/trekk`, { csrf: csrf.fri });
    sjekk('trekk: bare den som la den ut', (await bytte(bytteId)).status, 'apen');
    await okter.fri.post(`${M}/bytte/${bytteId}/ta-over`, { csrf: csrf.fri });
    sjekk('...en som har rollen som vanlig rolle, tar vakten', [(await bytte(bytteId)).status, (await bytte(bytteId)).til_user_id, await svar(A.fri, A.lyd) !== null, await svar(A.medlem, A.lyd)], ['tatt', A.fri, true, null]);
    await okter.kokk.post(`${M}/bytte`, { csrf: csrf.kokk, roleId: String(A.kjokken), begrunnelse: 'Bortreist' });
    const [[kokkBytte]] = await pool.query("SELECT id, status FROM bytteforesporsler WHERE fra_user_id = ? AND status = 'apen'", [A.kokk]);
    sjekk('legg ut en vakt: åpen', kokkBytte.status, 'apen');
    await okter.kokk.post(`${M}/bytte`, { csrf: csrf.kokk, roleId: String(A.lyd), begrunnelse: 'Har den ikke' });
    sjekk('...en vakt personen ikke har, kan ikke legges ut', (await pool.query('SELECT COUNT(*) AS n FROM bytteforesporsler WHERE fra_user_id = ? AND role_id = ?', [A.kokk, A.lyd]))[0][0].n, 0);
    await okter.kokk.post(`${M}/bytte/${kokkBytte.id}/trekk`, { csrf: csrf.kokk });
    sjekk('...og trekkes av den som la den ut', (await bytte(kokkBytte.id)).status, 'trukket');

    sjekkSant('ingenting i den andre organisasjonen er endret', (await tilstand(Bo)) === Bo.tilstandFor);

    // ---------------------------------------------------------------
    overskrift('Forsiden og møtesiden for den frivillige (v1.84)');
    // ---------------------------------------------------------------
    {
        const { iDag } = require('../src/helpers');
        const nb = require('../locales/nb.json');
        const { tilgjengelighetsfunn } = require('./test-crawl');
        // Et eget møte: de andre testene over har endret bemanningen på møtene i organisasjonen.
        const fm = await meetingsRepo.opprett(A.tenantId, { dato: '2099-06-07', tid: '11:00', tittel: 'Frivilligmøte', notat: '' });
        await meetingsRepo.leggTilPunkt(A.tenantId, fm, { tittel: 'Velkommen', type: 'annet' });
        await meetingsRepo.leggTilPunkt(A.tenantId, fm, { tittel: 'Amazing Grace', type: 'sang', sangId: A.s1 });
        const fmVelkommen = (await meetingsRepo.finn(A.tenantId, fm)).kjoreplan[0].id;
        await meetingsRepo.settTildelinger(A.tenantId, fm, [{ roleId: A.lyd, userId: A.medlem }, { roleId: A.kjokken, userId: A.kokk }]);
        const FM = `${A.B}/mote/${fm}`;
        const svarNa = async () => (await pool.query('SELECT svar FROM tildelinger WHERE meeting_id = ? AND user_id = ? AND role_id = ?', [fm, A.medlem, A.lyd]))[0][0].svar;
        const idagKort = (html) => (html.match(/<section class="kort idag-kort"[\s\S]*?<\/section>/) || [''])[0];
        await pool.query("UPDATE tildelinger SET svar = 'venter' WHERE meeting_id = ? AND user_id = ?", [fm, A.medlem]);
        let side = (await okter.medlem.hent(`${A.B}/`)).tekst;
        sjekk('forsiden: rollen og «Ikke svart» på raden, med «Ja» og «Kan ikke» (som spør først) rett der',
            [side.includes(`Lyd · ${nb['svar.tagVenter']}`), side.includes('name="tilbake" value="forside"'), side.includes(`data-bekreft="${nb['forside.bekreftAvbud'].replace('{rolle}', 'Lyd')}"`)],
            [true, true, true]);
        sjekk('...bare dine egne roller, ikke de andres på samme møte', /<span class="tag[^"]*">Kjøkken/.test(side), false);
        sjekk('«Datoer» heter nå «Fravær» i menyen', side.includes(`>${nb['nav.kortDatoer']}<`), true);
        await pool.query('UPDATE tenant_settings SET krev_svar = 0 WHERE tenant_id = ?', [A.tenantId]);
        side = (await okter.medlem.hent(`${A.B}/`)).tekst;
        sjekk('en menighet uten ja/nei: rollen står, uten svar og uten knappene', [side.includes('<span class="tag ">Lyd</span>'), side.includes('name="tilbake" value="forside"')], [true, false]);
        await pool.query('UPDATE tenant_settings SET krev_svar = 1 WHERE tenant_id = ?', [A.tenantId]);
        let r = await okter.medlem.post(`${FM}/svar`, { csrf: csrf.medlem, roleId: A.lyd, svar: 'bekreftet', tilbake: 'forside' });
        sjekk('«Ja» fra forsiden: lagret, og tilbake til forsiden med en takk', [await svarNa(), r.sted, (await okter.medlem.hent(`${A.B}/?svart=ja`)).tekst.includes(nb['forside.svarJaLagret'])],
            ['bekreftet', `${A.B}/?svart=ja`, true]);
        side = (await okter.medlem.hent(`${A.B}/`)).tekst;
        sjekk('...raden viser «Bekreftet», uten knappene', [side.includes(`Lyd · ${nb['svar.tagBekreftet']}`), side.includes('name="tilbake" value="forside"')], [true, false]);
        r = await okter.medlem.post(`${FM}/svar`, { csrf: csrf.medlem, roleId: A.lyd, svar: 'avslatt', tilbake: 'forside' });
        sjekk('«Kan ikke» fra forsiden: avbud lagret, tilbake til forsiden', [await svarNa(), r.sted], ['avslatt', `${A.B}/?svart=nei`]);
        const fraMotesiden = await okter.medlem.post(`${FM}/svar`, { csrf: csrf.medlem, roleId: A.lyd, svar: 'bekreftet' });
        sjekk('...uten «tilbake» går svaret til møtesiden som før', fraMotesiden.sted, `${FM}?svart=1`);
        const fravaer = async (okt) => (await okt.hent(`${A.B}/mine-datoer`)).tekst;
        const vaktliste = (html) => (html.match(/<section class="kort" id="kommende-vakter">[\s\S]*?<\/section>/) || [''])[0];
        const egenListe = vaktliste(await fravaer(okter.medlem));
        sjekk('Fravær viser kommende vakter med lenke og egne roller over skjemaet',
            [egenListe.includes(nb['datoer.kommendeVakter']), egenListe.includes(`href="${FM}"`),
                egenListe.includes('<span class="tag">Lyd</span>'), egenListe.includes('<span class="tag">Kjøkken</span>')],
            [true, true, true, false]);
        sjekk('Fravær viser ikke et møte der personen ikke er satt opp', vaktliste(await fravaer(okter.fri)).includes(`href="${FM}"`), false);
        for (const [tilstand, sett, tilbake] of [
            ['avbud', "UPDATE tildelinger SET svar = 'avslatt' WHERE meeting_id = ? AND user_id = ?", "UPDATE tildelinger SET svar = 'bekreftet' WHERE meeting_id = ? AND user_id = ?"],
            ['avlyst', 'UPDATE meetings SET kalender_avlyst = TRUE WHERE id = ?', 'UPDATE meetings SET kalender_avlyst = FALSE WHERE id = ?'],
            ['passert', "UPDATE meetings SET dato = '2000-01-01' WHERE id = ?", "UPDATE meetings SET dato = '2099-06-07' WHERE id = ?"],
        ]) {
            const parametre = tilstand === 'avbud' ? [fm, A.medlem] : [fm];
            await pool.query(sett, parametre);
            sjekk(`Fravær viser ikke en vakt som er ${tilstand}`, vaktliste(await fravaer(okter.medlem)).includes(`href="${FM}"`), false);
            await pool.query(tilbake, parametre);
        }

        // I dag: et møte i dag med medlemmet på Lyd og en sang.
        const idag = await meetingsRepo.opprett(A.tenantId, { dato: iDag(), tid: '23:59', tittel: 'Kveldsmøte', notat: '' });
        await meetingsRepo.leggTilPunkt(A.tenantId, idag, { tittel: 'Amazing Grace', type: 'sang', sangId: A.s1 });
        await meetingsRepo.settTildelinger(A.tenantId, idag, [{ roleId: A.lyd, userId: A.medlem }]);
        side = (await okter.medlem.hent(`${A.B}/`)).tekst;
        const kort = idagKort(side);
        sjekk('«I dag»: møtet, rollen og «Følg møtet live» — ikke kontrollrommet eller notestativet for en som ikke er musiker',
            [kort.includes('Kveldsmøte'), kort.includes(nb['forside.duEr'].replace('{roller}', 'Lyd')), kort.includes(`/live/${idag}`), kort.includes(`/kontrollrom/${idag}`), kort.includes(`/mote/${idag}/stand`)],
            [true, true, true, false, false]);
        sjekk('...og siden består tilgjengelighetssjekken fra test-crawl', tilgjengelighetsfunn(side), []);
        sjekk('...ingen «I dag» for et medlem som ikke er satt opp på møtet', idagKort((await okter.fri.hent(`${A.B}/`)).tekst), '');
        const kanal = await intercomRepo.opprettKanal(A.tenantId, 'Scene');
        sjekk('...intercom-knappen bare når organisasjonen har en kanal personen kan bruke',
            [kort.includes(`${A.B}/intercom"`), idagKort((await okter.medlem.hent(`${A.B}/`)).tekst).includes(`${A.B}/intercom"`)], [false, true]);
        await intercomRepo.slettKanal(A.tenantId, kanal);
        sjekk('...den som styrer, får kortet for dagens møter med kontrollrommet, også uten å stå i bemanningen',
            idagKort((await okter.admin.hent(`${A.B}/`)).tekst).includes(`/kontrollrom/${idag}`), true);

        // Hovedknappen etter rolle: Lyd er ikke en musikerrolle ennå.
        let mote = (await okter.medlem.hent(FM)).tekst;
        sjekk('møtesiden for en som ikke er musiker: «Følg møtet live» er hovedknappen, notestativet en vanlig knapp under',
            [mote.includes(`href="${A.B}/live/${fm}" class="knapp utvidet lampe"`), /\/stand" target="_blank" rel="noopener"\s+class="knapp utvidet" style/.test(mote)], [true, true]);
        const musiker = async () => (await pool.query('SELECT er_musikerrolle AS m FROM staffing_roles WHERE id = ?', [A.lyd]))[0][0].m;
        const rolleCsrf = async () => csrfFra((await okter.admin.hent(`${A.B}/admin-roller?rediger=${A.lyd}`)).tekst);
        await okter.admin.post(`${A.B}/admin-roller/lagre`, { csrf: await rolleCsrf(), id: String(A.lyd), navn: 'Lyd', erMusiker: 'on' });
        sjekk('admin krysser av «Musikerrolle» på rollen', await musiker(), 1);
        mote = (await okter.medlem.hent(FM)).tekst;
        sjekk('...da er notestativet hovedknappen (først), og live en vanlig knapp',
            [/\/stand" target="_blank" rel="noopener"\s+class="knapp lampe utvidet"/.test(mote), mote.includes(`href="${A.B}/live/${fm}" class="knapp utvidet "`),
                // Møtemenyen over har begge lenkene også, så rekkefølgen måles på knappene selv.
                mote.search(/\/stand" target="_blank" rel="noopener"\s+class="knapp lampe utvidet"/) < mote.indexOf(`href="${A.B}/live/${fm}" class="knapp utvidet "`)], [true, true, true]);
        sjekk('...men ikke for admin, som ser møtet uten å stå i bemanningen', (await okter.admin.hent(FM)).tekst.includes(`href="${A.B}/live/${fm}" class="knapp utvidet lampe"`), true);
        const utenSang = await meetingsRepo.opprett(A.tenantId, { dato: '2099-06-14', tid: '11:00', tittel: 'Uten sang', notat: '' });
        await meetingsRepo.leggTilPunkt(A.tenantId, utenSang, { tittel: 'Bønn', type: 'annet' });
        await meetingsRepo.settTildelinger(A.tenantId, utenSang, [{ roleId: A.lyd, userId: A.medlem }]);
        const utenSide = (await okter.medlem.hent(`${A.B}/mote/${utenSang}`)).tekst;
        sjekk('...og ikke på et møte uten sanger: der er det ingenting å åpne notestativet for',
            [utenSide.includes(`href="${A.B}/live/${utenSang}" class="knapp utvidet lampe"`), /\/stand" target="_blank" rel="noopener"\s+class="knapp/.test(utenSide)], [true, false]);
        sjekk('...og «I dag»-kortet har notestativet', idagKort((await okter.medlem.hent(`${A.B}/`)).tekst).includes(`/mote/${idag}/stand`), true);
        await pool.query('UPDATE meetings SET plan_publisert = 0 WHERE id = ?', [idag]);
        sjekk('...men ikke når kjøreplanen er et utkast: knappen ville røpet at planen har sanger',
            [idagKort((await okter.medlem.hent(`${A.B}/`)).tekst).includes(`/mote/${idag}/stand`), idagKort((await okter.medlem.hent(`${A.B}/`)).tekst).includes(`/live/${idag}`)], [false, true]);
        await pool.query('UPDATE meetings SET plan_publisert = 1 WHERE id = ?', [idag]);
        await pool.query("INSERT INTO tenant_moduler_av (tenant_id, niva, modul) VALUES (?, 'org', 'sanger')", [A.tenantId]);
        await okter.admin.post(`${A.B}/admin-roller/lagre`, { csrf: await rolleCsrf(), id: String(A.lyd), navn: 'Lyd' });
        sjekk('uten Sanger viser skjemaet ikke valget, og en lagring tar det ikke bort', await musiker(), 1);
        await pool.query("DELETE FROM tenant_moduler_av WHERE tenant_id = ? AND modul = 'sanger'", [A.tenantId]);

        // Svarstatus som ord, og notatet bak en knapp.
        await pool.query("UPDATE tildelinger SET svar = 'venter' WHERE meeting_id = ? AND user_id = ?", [fm, A.medlem]);
        mote = (await okter.admin.hent(FM)).tekst;
        sjekk('bemanningen på møtesiden: «Ikke svart» står som ord ved navnet', mote.includes(`<span class="svar-merke svar-ord"> · ${nb['svar.tagVenter']}</span>`), true);
        sjekk('notatet per punkt står bak «Mitt notat», lukket når det er tomt', [mote.includes('<details class="punkt-notat">'), mote.includes(`<summary>${nb['mote.mittNotat']}</summary>`)], [true, true]);
        await okter.medlem.post(`${FM}/notat`, { csrf: csrf.medlem, punktId: fmVelkommen, notat: 'Husk kabel' });
        sjekk('...og åpent når det står noe der', (await okter.medlem.hent(FM)).tekst.includes('<details class="punkt-notat" open>'), true);

        // Kalenderkortet: øverst til kalenderen har hentet vaktene.
        side = (await okter.fri.hent(`${A.B}/`)).tekst;
        sjekk('kalenderkortet står øverst for den som ikke har abonnert ennå', [side.includes('data-skjulbar="kalenderkort"'), side.includes('data-skjul-husk="kalenderkort"')], [true, true]);
        const nokkel = await usersRepo.hentEllerLagKalenderNokkel(A.tenantId, A.fri);
        const feed = await lagOkt(basis).hent(`${A.B}/feed.ics?k=${encodeURIComponent(nokkel)}`);
        await new Promise((ok) => setTimeout(ok, 200));
        side = (await okter.fri.hent(`${A.B}/`)).tekst;
        sjekk('...når kalenderen har hentet vaktene, er kortet borte, og lenken står nederst som før',
            [feed.status, side.includes('data-skjulbar="kalenderkort"'), side.includes('id="din-lenke"')], [200, false, true]);
    }

    // Express 5 (v1.73) lar req.body være undefined når ingen parser tok imot forespørselen; rutene leser req.body.x.
    const annenType = await Promise.all([`${A.B}/logg-inn`, `${A.B}/admin-oppsett/paaminnelse`, `/logg-inn`].map((sti) =>
        okter.admin.post(sti, { epost: 'x' }, { headers: { 'Content-Type': 'text/plain' } }).then((r) => r.status)));
    sjekk('en POST med en annen innholdstype (ingen parser tar den): et vanlig svar, aldri 500', annenType.every((s) => s < 500), true);
}

(async () => {
    let kode = 0;
    let server = null;
    try {
        const gamle = await ryddBort();
        if (gamle > 0) console.log(`(ryddet bort ${gamle} testorganisasjon(er) fra en tidligere kjøring)`);
        const A = await lagOrganisasjon('a');
        const Bo = await lagOrganisasjon('b');
        Bo.tilstandFor = await tilstand(Bo);
        // Uten nøkkel går ingen e-post ut: invitasjonene i testen skal aldri nå noen.
        server = await startServer({ SMTP2GO_API_KEY: '', EPOST_FRA: '' });
        console.log(`(starter egen server på ${server.basis})`);
        await kjor(server.basis, A, Bo);
    } catch (e) {
        feil('Uventet feil under kjøring: ' + e.stack);
    } finally {
        if (server) await server.stopp();
        const ryddet = await ryddBort();
        console.log(`\n(ryddet bort ${ryddet} testorganisasjon(er))`);
    }
    kode = oppsummer();
    await pool.end();
    process.exit(kode);
})();
