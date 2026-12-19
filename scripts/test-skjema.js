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
const malerRepo = require('../src/repos/kjoreplanMaler');
const designRepo = require('../src/repos/design');
const utilgjengelighetRepo = require('../src/repos/utilgjengelighet');
const punktNotaterRepo = require('../src/repos/punktNotater');
const nb = require('../locales/nb.json');
const WebSocket = require('ws');
const { lagLiveToken } = require('../src/liveAuth');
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

/** En live-tilkobling som samler statusmeldingene (som i test-utkast). */
function liveKlient(wsBasis, userId, moteId) {
    const k = { meldinger: [] };
    k.ws = new WebSocket(`${wsBasis}/ws/live?id=${moteId}&token=${encodeURIComponent(lagLiveToken(userId, moteId))}`);
    k.apen = new Promise((r) => { k.ws.on('open', () => r(true)); k.ws.on('error', () => r(false)); });
    k.ws.on('message', (d) => { try { k.meldinger.push(JSON.parse(d.toString())); } catch (e) { /* ikke JSON */ } });
    k.siste = () => k.meldinger.filter((m) => !m.type || m.type === 'status').slice(-1)[0];
    return k;
}

async function ventPaa(pred, ms = 3000) {
    const slutt = Date.now() + ms;
    while (Date.now() < slutt) {
        if (await pred()) return true;
        await new Promise((ok) => setTimeout(ok, 30));
    }
    return !!(await pred());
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
    // En gjest (v1.109): «Endre navn» og «Inviter» under Personer.
    o.gjest = (await usersRepo.opprettGjest(tenantId, 'Gerd Gjest')).id;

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
        roller: await q('SELECT id, navn, gruppe, er_matrolle, er_musikerrolle, kan_eksportere_easyworship, rekkefolge, meeting_id FROM staffing_roles WHERE tenant_id = ? ORDER BY id'),
        maler: await q('SELECT id, navn, notat FROM kjoreplan_maler WHERE tenant_id = ? ORDER BY id'),
        malPunkter: await q('SELECT i.id, i.mal_id, i.tittel FROM kjoreplan_mal_items i JOIN kjoreplan_maler m ON m.id = i.mal_id WHERE m.tenant_id = ? ORDER BY i.id'),
        sondagsskole: await q('SELECT s.meeting_id, s.tema_eldre, s.tema_yngre, s.mat, s.notat FROM mote_sondagsskole s JOIN meetings m ON m.id = s.meeting_id WHERE m.tenant_id = ? ORDER BY 1'),
        design: await q('SELECT id, bestilt_av, meeting_id, type, tittel, beskrivelse, frist, status FROM design_bestillinger WHERE tenant_id = ? ORDER BY id'),
        designKommentarer: await q('SELECT id, bestilling_id, user_id, hendelse, tekst FROM design_kommentarer WHERE tenant_id = ? ORDER BY id'),
        designFiler: await q('SELECT id, bestilling_id, rolle, opprinnelig_navn FROM design_filer WHERE tenant_id = ? ORDER BY id'),
        // Kjøreplanene (v1.106, siden for en bolk).
        punkter: await q(`SELECT i.id, i.meeting_id, i.tittel, i.type, i.forelder_id, i.lovsang_fyller, i.rekkefolge, i.toneart, i.tempo_bpm, i.taktart,
                                 i.varighet_min, i.notat, i.sang_id, i.arrangement_id, i.er_ovelse
                            FROM kjoreplan_items i JOIN meetings m ON m.id = i.meeting_id WHERE m.tenant_id = ? ORDER BY i.id`),
        punktRoller: await q('SELECT r.kjoreplan_item_id, r.role_id FROM kjoreplan_item_roller r JOIN staffing_roles s ON s.id = r.role_id WHERE s.tenant_id = ? ORDER BY 1, 2'),
    });
}

/** Alle rutelistene som har gått gjennom avvisningsløypa. «Lange tekster» til slutt sender hver av dem en gang til. */
const ALLE_RUTER = [];

/**
 * Hver rute: ikke innlogget → innloggingen; hver økt i `avvist` (med gyldig CSRF) → ingen endring; den som får,
 * uten CSRF og med feil CSRF → ingen endring. Gir lista over ruter som slapp gjennom.
 */
async function avvisningsloype(basis, o, ruter, okter, csrf, rot) {
    ALLE_RUTER.push({ rot, ruter });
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

/** En åpen bestilling fra «bestiller», med én referansefil (bare raden: ingen av testene åpner fila). */
async function lagBestilling(o) {
    const id = await designRepo.opprett(o.tenantId, { bestiltAv: o.bestiller, type: 'annet', tittel: 'Plakat', beskrivelse: 'Til høstfesten' });
    const fil = await designRepo.leggTilFil(o.tenantId, {
        bestillingId: id, rolle: 'referanse', opprinneligNavn: 'skisse.png', lagretFilnavn: `test-${id}.png`, mimetype: 'image/png', storrelseBytes: 10, lastetOppAv: o.bestiller,
    });
    return { id, fil };
}

/** Det sidene for roller, maler, søndagsskole og design trenger (v1.88). Laget for seg, så resten av pakken ikke påvirkes. */
async function lagMer(o, merke) {
    const hash = bcrypt.hashSync(PASSORD, 4);
    const bruker = async (nokkel, visNavn, rolle) => {
        const u = await usersRepo.opprettInvitasjon(o.tenantId, { navn: visNavn, epost: `${nokkel}@${o.slug}.local`, rolle });
        await usersRepo.settPassordOgAktiver(u.id, hash);
        return u.id;
    };
    o.ssleder = await bruker('ssleder', 'Siri Søndagsskole', 'sondagsskoleleder');
    o.bestiller = await bruker('bestiller', 'Berit Bestiller', 'member');
    o.bestiller2 = await bruker('bestiller2', 'Bård Bestiller', 'member');
    o.designer = await bruker('designer', 'Dina Designer', 'member');
    for (const id of [o.bestiller, o.bestiller2]) await usersRepo.settDesignTilgang(o.tenantId, id, { kanBestille: true, erDesigner: false });
    await usersRepo.settDesignTilgang(o.tenantId, o.designer, { kanBestille: false, erDesigner: true });

    await staffingRepo.opprett(o.tenantId, 'Vert');
    await staffingRepo.opprett(o.tenantId, 'Lærer', 'sondagsskole');
    await staffingRepo.opprett(o.tenantId, 'Hjelper', 'sondagsskole');
    const roller = await staffingRepo.hentAlle(o.tenantId);
    for (const [nokkel, navn] of [['vert', 'Vert'], ['laerer', 'Lærer'], ['hjelper', 'Hjelper']]) o[nokkel] = roller.find((r) => r.navn === navn).id;
    // En type som bare finnes på ett møte: rollesiden skal aldri røre den.
    o.moteRolle = await staffingRepo.opprettForMote(o.tenantId, o.m2, 'Tolk');
    o.mal = await malerRepo.opprettMedPunkter(o.tenantId, { navn: 'Vanlig søndag', notat: 'Fast oppsett' },
        [{ tittel: `Velkommen ${merke}`, type: 'annet' }, { tittel: 'Tale', type: 'annet' }]);
    o.d1 = await lagBestilling(o);
}

/**
 * Roller, maler, søndagsskolen og design (v1.88): sidene hadde ingen tester som sendte skjemaene.
 * Til slutt sendes hvert skjema i hele pakken med lange tekster, store tall og id-er som ikke er tall.
 */
async function kjorFlere(basis, A, Bo, okter, csrf) {
    await lagMer(A, 'A');
    await lagMer(Bo, 'B');
    for (const n of ['ssleder', 'bestiller', 'bestiller2', 'designer']) {
        okter[n] = await loggInn(basis, A, n);
        csrf[n] = csrfFra((await okter[n].hent(`${A.B}/mote/${A.m1}`)).tekst);
        if (!csrf[n]) throw new Error(`fant ikke csrf-tokenet for ${n}`);
    }
    const boFor = await tilstand(Bo);
    const logg = async (handling) => (await pool.query('SELECT verdier FROM aktivitetslogg WHERE tenant_id = ? AND handling = ? ORDER BY id', [A.tenantId, handling]))[0]
        .map((r) => (JSON.parse(r.verdier || '{}') || {}).navn);
    const json = (r) => { try { return JSON.parse(r.tekst); } catch (_) { return {}; } };
    const statuser = async (okt, rot, kall) => {
        const ut = [];
        for (const [sti, felter] of kall) ut.push((await okt.post(rot + sti, felter)).status);
        return ut;
    };

    // ---------------------------------------------------------------
    overskrift('Roller: hvem som får, og CSRF');
    // ---------------------------------------------------------------
    const R = `${A.B}/admin-roller`;
    const rolleRuter = [
        { sti: '/lagre', felter: { navn: 'Ny rolle' } },
        { sti: '/lagre', felter: { id: String(A.vert), navn: 'Omdøpt', gruppe: 'sondagsskole', erMatrolle: 'on' } },
        { sti: '/slett', felter: { id: String(A.vert) } },
        { sti: '/flytt', felter: { id: String(A.vert), retning: 'opp' } },
    ].map((r) => ({ ...r, avvist: ['moteleder', 'ssleder', 'medlem'], far: 'admin' }));
    sjekk('møteleder, søndagsskoleleder og medlem får ikke endre rollene, og ikke den som mangler innlogging eller CSRF',
        await avvisningsloype(basis, A, rolleRuter, okter, csrf, R), []);
    sjekk('...de får 403 på siden, en ansatt får den',
        [(await okter.moteleder.hent(R)).status, (await okter.ssleder.hent(R)).status, (await okter.medlem.hent(R)).status, (await okter.ansatt.hent(R)).status], [403, 403, 403, 200]);

    // ---------------------------------------------------------------
    overskrift('Roller: hva skjemaene gjør');
    // ---------------------------------------------------------------
    const rolle = async (id) => (await pool.query(
        'SELECT navn, gruppe, er_matrolle AS mat, er_musikerrolle AS musiker, kan_eksportere_easyworship AS ew, meeting_id AS mote FROM staffing_roles WHERE id = ?', [id]))[0][0] || null;
    const rekkefolge = async (o = A) => (await staffingRepo.hentAlle(o.tenantId)).map((x) => x.navn);
    const medNavn = async (navn) => (await pool.query('SELECT id FROM staffing_roles WHERE tenant_id = ? AND navn = ?', [A.tenantId, navn]))[0].map((x) => x.id);
    const vanlig = { gruppe: null, mat: 0, musiker: 0, ew: 0, mote: null };

    const forNy = await rekkefolge();
    await okter.ansatt.post(`${R}/lagre`, { csrf: csrf.ansatt, navn: '  Kamera  ' });
    const kamera = (await medNavn('Kamera'))[0];
    sjekk('ny rolle (også en ansatt): navnet trimmet, sist i lista, en vanlig rolle uten avkrysninger',
        [await rekkefolge(), await rolle(kamera)], [[...forNy, 'Kamera'], { navn: 'Kamera', ...vanlig }]);
    await okter.admin.post(`${R}/lagre`, { csrf: csrf.admin, navn: 'Barnevakt', gruppe: 'sondagsskole', erMatrolle: 'on', erMusiker: 'on', kanEksportereEasyWorship: 'on' });
    sjekk('...med søndagsskolen og alle avkrysningene',
        await rolle((await medNavn('Barnevakt'))[0]), { navn: 'Barnevakt', gruppe: 'sondagsskole', mat: 1, musiker: 1, ew: 1, mote: null });
    await okter.admin.post(`${R}/lagre`, { csrf: csrf.admin, navn: 'Rar gruppe', gruppe: 'styret' });
    sjekk('...en gruppe som ikke finnes, gir en vanlig rolle', await rolle((await medNavn('Rar gruppe'))[0]), { navn: 'Rar gruppe', ...vanlig });
    for (const navn of ['', '   ']) await okter.admin.post(`${R}/lagre`, { csrf: csrf.admin, navn });
    sjekk('...uten navn: ingenting', (await rekkefolge()).length, forNy.length + 3);
    const langt = await okter.admin.post(`${R}/lagre`, { csrf: csrf.admin, navn: 'L'.repeat(300) });
    sjekk('...et navn på 300 tegn gir ingen feilside: det kortes til det kolonnen tar',
        [langt.status, (await pool.query('SELECT CHAR_LENGTH(navn) AS n FROM staffing_roles WHERE tenant_id = ? AND navn LIKE ?', [A.tenantId, 'LLLL%']))[0].map((x) => x.n)], [302, [255]]);

    await okter.admin.post(`${R}/lagre`, { csrf: csrf.admin, id: String(A.vert), navn: 'Vertskap', gruppe: 'sondagsskole', erMatrolle: 'on' });
    sjekk('endre: nytt navn, flyttet til søndagsskolen, og kjøkkenrolle', await rolle(A.vert), { navn: 'Vertskap', gruppe: 'sondagsskole', mat: 1, musiker: 0, ew: 0, mote: null });
    await okter.admin.post(`${R}/lagre`, { csrf: csrf.admin, id: String(A.vert), navn: 'Vert' });
    sjekk('...uten avkrysningene er de av igjen (skjemaet har dem alltid med)', await rolle(A.vert), { navn: 'Vert', ...vanlig });
    await okter.admin.post(`${R}/lagre`, { csrf: csrf.admin, id: String(A.vert), navn: '  ' });
    sjekk('...uten navn: urørt', (await rolle(A.vert)).navn, 'Vert');
    await okter.admin.post(`${R}/lagre`, { csrf: csrf.admin, id: String(Bo.vert), navn: 'Kapret', gruppe: 'sondagsskole' });
    sjekk('...en annen organisasjons rolle: urørt, og ingen ny rolle hos oss', [await rolle(Bo.vert), (await medNavn('Kapret')).length], [{ navn: 'Vert', ...vanlig }, 0]);
    await okter.admin.post(`${R}/lagre`, { csrf: csrf.admin, id: String(A.moteRolle), navn: 'Kapret type', gruppe: 'sondagsskole', erMatrolle: 'on' });
    sjekk('...en type som hører til ett møte, endres ikke herfra (siden viser bare organisasjonens roller)',
        await rolle(A.moteRolle), { navn: 'Tolk', gruppe: null, mat: 0, musiker: 0, ew: 0, mote: A.m2 });

    const byttet = (liste, navn, d) => { const l = liste.slice(); const i = l.indexOf(navn); [l[i], l[i + d]] = [l[i + d], l[i]]; return l; };
    let orden = await rekkefolge();
    await okter.ansatt.post(`${R}/flytt`, { csrf: csrf.ansatt, id: String(kamera), retning: 'opp' });
    sjekk('flytt opp: bytter plass med den over', await rekkefolge(), byttet(orden, 'Kamera', -1));
    orden = await rekkefolge();
    await okter.ansatt.post(`${R}/flytt`, { csrf: csrf.ansatt, id: String(kamera), retning: 'ned' });
    sjekk('flytt ned: bytter plass med den under', await rekkefolge(), byttet(orden, 'Kamera', 1));
    orden = await rekkefolge();
    const ordenB = await rekkefolge(Bo);
    const alleRoller = await staffingRepo.hentAlle(A.tenantId);
    await okter.admin.post(`${R}/flytt`, { csrf: csrf.admin, id: String(alleRoller[0].id), retning: 'opp' });
    await okter.admin.post(`${R}/flytt`, { csrf: csrf.admin, id: String(alleRoller[alleRoller.length - 1].id), retning: 'ned' });
    await okter.admin.post(`${R}/flytt`, { csrf: csrf.admin, id: String(kamera), retning: 'bort' });
    await okter.admin.post(`${R}/flytt`, { csrf: csrf.admin, id: String(kamera) });
    await okter.admin.post(`${R}/flytt`, { csrf: csrf.admin, id: String(A.moteRolle), retning: 'opp' });
    await okter.admin.post(`${R}/flytt`, { csrf: csrf.admin, id: String(Bo.laerer), retning: 'opp' });
    sjekk('...den første opp, den siste ned, en retning som ikke finnes, en type på ett møte og en annen organisasjons rolle: ingenting',
        [await rekkefolge(), await rekkefolge(Bo)], [orden, ordenB]);

    await meetingsRepo.settTildelinger(A.tenantId, A.m2, [{ roleId: kamera, userId: A.fri }]);
    await usersRepo.settVanligeRoller(A.tenantId, A.fri, [A.lyd, kamera]);
    await okter.ansatt.post(`${R}/slett`, { csrf: csrf.ansatt, id: String(kamera) });
    sjekk('slett: rollen er borte, og vaktene og «vanlige roller» som pekte på den',
        [await rolle(kamera), (await pool.query('SELECT COUNT(*) AS n FROM tildelinger WHERE role_id = ?', [kamera]))[0][0].n,
            (await pool.query('SELECT role_id FROM user_vanlige_roller WHERE user_id = ?', [A.fri]))[0].map((x) => x.role_id)], [null, 0, [A.lyd]]);
    await okter.admin.post(`${R}/slett`, { csrf: csrf.admin, id: String(Bo.vert) });
    await okter.admin.post(`${R}/slett`, { csrf: csrf.admin, id: String(A.moteRolle) });
    sjekk('...en annen organisasjons rolle og en type på ett møte: urørt', [!!(await rolle(Bo.vert)), !!(await rolle(A.moteRolle))], [true, true]);
    sjekk('...en id som ikke er et tall: et vanlig svar, aldri en feilside, og ingen ny rolle',
        [await statuser(okter.admin, R, [['/lagre', { csrf: csrf.admin, id: 'abc', navn: 'Tull' }], ['/slett', { csrf: csrf.admin, id: 'abc' }], ['/flytt', { csrf: csrf.admin, id: 'abc', retning: 'opp' }]]),
            (await medNavn('Tull')).length], [[302, 302, 302], 0]);
    sjekk('aktivitetsloggen har det som ble laget, endret og slettet',
        [(await logg('rolle.opprettet')).includes('Kamera'), (await logg('rolle.endret')).includes('Vertskap'), (await logg('rolle.slettet')).includes('Kamera')], [true, true, true]);
    sjekk('...og ingenting for det som ble avvist',
        [(await logg('rolle.endret')).includes('Kapret'), (await logg('rolle.endret')).includes('Kapret type'), (await logg('rolle.slettet')).includes('Tolk'), (await logg('rolle.slettet')).includes('Vert')],
        [false, false, false, false]);

    await okter.admin.post(`${R}/lagre`, { csrf: csrf.admin, navn: '<script>alert(1)</script>' });
    const rolleSide = (await okter.admin.hent(R)).tekst;
    sjekk('siden: rollens navn skrives trygt, og typen på ett møte står ikke i lista',
        [rolleSide.includes('<script>alert(1)</script>'), rolleSide.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), rolleSide.includes('Tolk')], [false, true, false]);
    sjekk('...«rediger» med en type på ett møte eller en annen organisasjons rolle gir det tomme skjemaet',
        [(await okter.admin.hent(`${R}?rediger=${A.vert}`)).tekst.includes(`name="id" value="${A.vert}"`),
            (await okter.admin.hent(`${R}?rediger=${A.moteRolle}`)).tekst.includes('name="id" value=""'),
            (await okter.admin.hent(`${R}?rediger=${Bo.vert}`)).tekst.includes('name="id" value=""'),
            (await okter.admin.hent(`${R}?rediger=abc`)).status], [true, true, true, 200]);

    // ---------------------------------------------------------------
    overskrift('Maler: hvem som får, og CSRF');
    // ---------------------------------------------------------------
    const ML = `${A.B}/admin-maler`;
    const malRuter = [
        { sti: '/lagre', felter: { id: String(A.mal), navn: 'Omdøpt mal', notat: 'Ny beskrivelse' } },
        { sti: '/slett', felter: { id: String(A.mal) } },
    ].map((r) => ({ ...r, avvist: ['moteleder', 'ssleder', 'medlem'], far: 'admin' }));
    sjekk('møteleder, søndagsskoleleder og medlem får ikke endre malene, og ikke den som mangler innlogging eller CSRF',
        await avvisningsloype(basis, A, malRuter, okter, csrf, ML), []);
    sjekk('...de får 403 på siden, en ansatt får den',
        [(await okter.moteleder.hent(ML)).status, (await okter.ssleder.hent(ML)).status, (await okter.medlem.hent(ML)).status, (await okter.ansatt.hent(ML)).status], [403, 403, 403, 200]);

    // ---------------------------------------------------------------
    overskrift('Maler: hva skjemaene gjør');
    // ---------------------------------------------------------------
    const mal = async (id) => (await pool.query('SELECT navn, notat FROM kjoreplan_maler WHERE id = ?', [id]))[0][0] || null;
    const malPunkter = async (id) => (await pool.query('SELECT COUNT(*) AS n FROM kjoreplan_mal_items WHERE mal_id = ?', [id]))[0][0].n;
    await okter.ansatt.post(`${ML}/lagre`, { csrf: csrf.ansatt, id: String(A.mal), navn: '  Høytid  ', notat: '  Jul og påske ' });
    sjekk('lagre (også en ansatt): navn og beskrivelse, trimmet, og punktene står', [await mal(A.mal), await malPunkter(A.mal)], [{ navn: 'Høytid', notat: 'Jul og påske' }, 2]);
    await okter.admin.post(`${ML}/lagre`, { csrf: csrf.admin, id: String(A.mal), navn: 'Høytid', notat: '' });
    sjekk('...en tom beskrivelse lagres som ingen', await mal(A.mal), { navn: 'Høytid', notat: null });
    await okter.admin.post(`${ML}/lagre`, { csrf: csrf.admin, id: String(A.mal), navn: '   ', notat: 'Skal ikke lagres' });
    sjekk('...uten navn: urørt', await mal(A.mal), { navn: 'Høytid', notat: null });
    const langMal = await okter.admin.post(`${ML}/lagre`, { csrf: csrf.admin, id: String(A.mal), navn: 'M'.repeat(300), notat: 'n'.repeat(700) });
    sjekk('...for langt navn og for lang beskrivelse gir ingen feilside: de kortes til det kolonnene tar',
        [langMal.status, (await mal(A.mal)).navn.length, ((await mal(A.mal)).notat || '').length], [302, 255, 500]);
    await okter.admin.post(`${ML}/lagre`, { csrf: csrf.admin, id: String(A.mal), navn: '<img src=x onerror=alert(1)>', notat: '"><script>alert(2)</script>' });
    const malSide = (await okter.admin.hent(`${ML}?vis=${A.mal}`)).tekst;
    sjekk('siden: navn og beskrivelse skrives trygt, og den åpne malen viser punktene sine',
        [malSide.includes('<img src=x'), malSide.includes('<script>alert(2)</script>'), malSide.includes('&lt;img src=x onerror=alert(1)&gt;'), malSide.includes('1. Velkommen A'), malSide.includes('2. Tale')],
        [false, false, true, true, true]);
    const fremmedMal = await okter.admin.hent(`${ML}?vis=${Bo.mal}`);
    sjekk('...«vis» med en annen organisasjons mal viser ingenting derfra, og en id som ikke er et tall gir siden som vanlig',
        [fremmedMal.status, fremmedMal.tekst.includes('Velkommen B'), (await okter.admin.hent(`${ML}?vis=abc`)).status], [200, false, 200]);
    await okter.admin.post(`${ML}/lagre`, { csrf: csrf.admin, id: String(Bo.mal), navn: 'Kapret', notat: 'Kapret' });
    await okter.admin.post(`${ML}/slett`, { csrf: csrf.admin, id: String(Bo.mal) });
    sjekk('...en annen organisasjons mal kan verken endres eller slettes', [await mal(Bo.mal), await malPunkter(Bo.mal)], [{ navn: 'Vanlig søndag', notat: 'Fast oppsett' }, 2]);
    sjekk('...en id som ikke er et tall: et vanlig svar, aldri en feilside',
        await statuser(okter.admin, ML, [['/lagre', { csrf: csrf.admin, id: 'abc', navn: 'Tull' }], ['/slett', { csrf: csrf.admin, id: 'abc' }]]), [302, 302]);
    await okter.ansatt.post(`${ML}/slett`, { csrf: csrf.ansatt, id: String(A.mal) });
    sjekk('slett: malen og punktene i den er borte, og det står i aktivitetsloggen',
        [await mal(A.mal), await malPunkter(A.mal), (await logg('mal.slettet')).includes('<img src=x onerror=alert(1)>'), (await logg('mal.slettet')).includes('Vanlig søndag')], [null, 0, true, false]);

    // ---------------------------------------------------------------
    overskrift('Søndagsskolen: hvem som får, og CSRF');
    // ---------------------------------------------------------------
    const SS = `${A.B}/sondagsskole`;
    const ssRuter = [
        { sti: '/bemanning', felter: { moteId: String(A.m1), roleId: String(A.laerer), userIder: [String(A.fri)] } },
        { sti: '/tekst', felter: { moteId: String(A.m1), tema_eldre: 'Noah', mat: 'Boller' } },
    ].map((r) => ({ ...r, avvist: ['medlem', 'kokk'], far: 'ssleder' }));
    sjekk('et medlem får ikke endre planen, og ikke den som mangler innlogging eller CSRF', await avvisningsloype(basis, A, ssRuter, okter, csrf, SS), []);
    sjekk('...medlemmet får 403 på siden, søndagsskolelederen og møtelederen får den',
        [(await okter.medlem.hent(SS)).status, (await okter.ssleder.hent(SS)).status, (await okter.moteleder.hent(SS)).status], [403, 200, 200]);

    // ---------------------------------------------------------------
    overskrift('Søndagsskolen: hva skjemaene gjør');
    // ---------------------------------------------------------------
    const tild = async (moteId, o = A) => (await pool.query(
        'SELECT t.role_id AS r, t.user_id AS u, t.svar FROM tildelinger t JOIN meetings m ON m.id = t.meeting_id WHERE m.tenant_id = ? AND t.meeting_id = ? ORDER BY 1, 2', [o.tenantId, moteId]))[0];
    const iRolle = async (roleId) => (await tild(A.m1)).filter((t) => t.r === roleId).map((t) => t.u).sort((a, b) => a - b);
    const sortert = (ider) => ider.slice().sort((a, b) => a - b);
    const bemann = (okt, hvem, felter) => okt.post(`${SS}/bemanning`, { csrf: csrf[hvem], moteId: String(A.m1), ...felter });
    const hovedmotet = await tild(A.m1);
    const krevSvar = Number((await pool.query('SELECT krev_svar AS v FROM tenant_settings WHERE tenant_id = ?', [A.tenantId]))[0][0].v);

    let r = await bemann(okter.ssleder, 'ssleder', { roleId: String(A.laerer), userIder: [String(A.fri), String(A.bestiller)] });
    sjekk('søndagsskolelederen bemanner en celle: de to står i rollen, med menighetens startsvar, og resten av møtets bemanning er urørt',
        [r.status, json(r).ok, await iRolle(A.laerer), (await tild(A.m1)).filter((t) => t.r === A.laerer).every((t) => t.svar === (krevSvar ? 'venter' : 'bekreftet')),
            (await tild(A.m1)).filter((t) => t.r !== A.laerer)], [200, true, sortert([A.fri, A.bestiller]), true, hovedmotet]);
    sjekk('...svaret har navnene til cella', (json(r).tildelinger || []).filter((t) => t.roleId === A.laerer).map((t) => t.navn).sort(), ['Berit Bestiller', 'Frida Fri']);
    sjekk('...og de som ble satt opp, får et varsel fra den som gjorde det',
        (await pool.query('SELECT COUNT(*) AS n FROM varsler WHERE tenant_id = ? AND user_id = ? AND fra_user_id = ?', [A.tenantId, A.bestiller, A.ssleder]))[0][0].n > 0, true);

    r = await bemann(okter.ssleder, 'ssleder', { roleId: String(A.lyd), userIder: [String(A.fri)] });
    sjekk('...men ikke en rolle i hovedmøtet: 403, og Lyd står som før', [r.status, json(r).feil, await iRolle(A.lyd)], [403, 'ikke_sondagsskolerolle', hovedmotet.filter((t) => t.r === A.lyd).map((t) => t.u)]);
    r = await bemann(okter.admin, 'admin', { roleId: String(A.lyd), userIder: [String(A.fri)] });
    sjekk('...heller ikke for admin: hovedmøtet bemannes fra møtet, ikke herfra', [r.status, await iRolle(A.lyd)], [403, hovedmotet.filter((t) => t.r === A.lyd).map((t) => t.u)]);
    r = await bemann(okter.ssleder, 'ssleder', { roleId: String(Bo.laerer), userIder: [String(A.fri)] });
    sjekk('...en annen organisasjons rolle: 403', r.status, 403);
    r = await okter.ssleder.post(`${SS}/bemanning`, { csrf: csrf.ssleder, moteId: String(Bo.m1), roleId: String(Bo.laerer), userIder: [String(Bo.fri)] });
    sjekk('...en annen organisasjons møte: 404, og ingenting der', [r.status, json(r).feil, (await tild(Bo.m1, Bo)).filter((t) => t.r === Bo.laerer).length], [404, 'ukjent_mote', 0]);
    r = await bemann(okter.ssleder, 'ssleder', { roleId: String(A.laerer), userIder: [String(A.fri), String(Bo.fri), 'abc'] });
    sjekk('...en person fra en annen organisasjon blir ikke med', [r.status, await iRolle(A.laerer)], [200, [A.fri]]);
    await utilgjengelighetRepo.leggTil(A.tenantId, A.bestiller, { datoFra: '2099-05-01', datoTil: '2099-05-05', notat: '' });
    r = await bemann(okter.ssleder, 'ssleder', { roleId: String(A.laerer), userIder: [String(A.fri), String(A.bestiller)] });
    sjekk('...en som har meldt fravær den dagen, settes ikke opp, og svaret sier at én ble hoppet over', [json(r).antallOversett, await iRolle(A.laerer)], [1, [A.fri]]);
    r = await bemann(okter.ssleder, 'ssleder', { roleId: String(A.hjelper), userIder: [String(A.fri)] });
    sjekk('...samme person i to roller er lov, og svaret merker det', [await iRolle(A.hjelper), json(r).dobbeltbookede], [[A.fri], [A.fri]]);
    await staffingRepo.fjernFraMote(A.tenantId, A.m1, A.hjelper);
    r = await bemann(okter.ssleder, 'ssleder', { roleId: String(A.hjelper), userIder: [String(A.ssleder)] });
    sjekk('...en rolle som er tatt bort fra dette møtet, kan ikke bemannes', [r.status, await iRolle(A.hjelper)], [403, [A.fri]]);
    await staffingRepo.leggTilbakePaMote(A.tenantId, A.m1, A.hjelper);
    r = await bemann(okter.ssleder, 'ssleder', { roleId: String(A.laerer) });
    sjekk('...ingen valgt tømmer cella, og bare den', [r.status, await iRolle(A.laerer), await iRolle(A.hjelper), (await tild(A.m1)).filter((t) => t.r !== A.laerer && t.r !== A.hjelper)], [200, [], [A.fri], hovedmotet]);
    sjekk('...et møte eller en rolle som ikke er et tall: et vanlig svar, aldri en feilside',
        await statuser(okter.ssleder, SS, [['/bemanning', { csrf: csrf.ssleder, moteId: 'abc', roleId: String(A.laerer) }], ['/bemanning', { csrf: csrf.ssleder, moteId: String(A.m1), roleId: 'abc' }],
            ['/bemanning', { csrf: csrf.ssleder }], ['/tekst', { csrf: csrf.ssleder, moteId: 'abc', mat: 'x' }], ['/tekst', { csrf: csrf.ssleder }]]), [404, 403, 404, 404, 404]);

    const ssTekst = async (moteId) => (await pool.query('SELECT tema_eldre, tema_yngre, mat, notat FROM mote_sondagsskole WHERE meeting_id = ?', [moteId]))[0][0] || null;
    r = await okter.ssleder.post(`${SS}/tekst`, { csrf: csrf.ssleder, moteId: String(A.m1), tema_eldre: '  Noahs ark ', tema_yngre: '', mat: 'Boller', notat: 'Husk maling', meeting_id: String(A.m2), tull: 'x' });
    sjekk('tema og mat: lagret trimmet, et tomt felt er tomt, og felt skjemaet ikke har, gjør ingenting',
        [r.status, json(r).ok, await ssTekst(A.m1), await ssTekst(A.m2)], [200, true, { tema_eldre: 'Noahs ark', tema_yngre: null, mat: 'Boller', notat: 'Husk maling' }, null]);
    r = await okter.ssleder.post(`${SS}/tekst`, { csrf: csrf.ssleder, moteId: String(A.m1), tema_eldre: 'T'.repeat(400), notat: 'N'.repeat(3000) });
    sjekk('...lange tekster kortes (255 og 2000 tegn), og feltene som ikke ble sendt, tømmes',
        [r.status, (await ssTekst(A.m1)).tema_eldre.length, (await ssTekst(A.m1)).notat.length, (await ssTekst(A.m1)).mat], [200, 255, 2000, null]);
    await okter.ssleder.post(`${SS}/tekst`, { csrf: csrf.ssleder, moteId: String(A.m1), tema_eldre: '<script>alert(3)</script>', mat: 'Vafler & saft' });
    const ssSide = (await okter.ssleder.hent(SS)).tekst;
    sjekk('siden: tekstene skrives trygt, søndagsskolens roller er kolonner, og hovedmøtets roller er ikke med',
        [ssSide.includes('<script>alert(3)</script>'), ssSide.includes('&lt;script&gt;alert(3)&lt;/script&gt;'), ssSide.includes('Vafler &amp; saft'), ssSide.includes('Lærer'), ssSide.includes('Hjelper'), ssSide.includes('>Kjøkken<')],
        [false, true, true, true, true, false]);
    await okter.ssleder.post(`${SS}/tekst`, { csrf: csrf.ssleder, moteId: String(A.m1), tema_eldre: ' ', tema_yngre: '', mat: '', notat: '' });
    sjekk('...alt tomt: raden er borte', await ssTekst(A.m1), null);
    r = await okter.ssleder.post(`${SS}/tekst`, { csrf: csrf.ssleder, moteId: String(Bo.m1), mat: 'Kapret' });
    sjekk('...en annen organisasjons møte: 404, og ingenting der', [r.status, await ssTekst(Bo.m1)], [404, null]);

    // ---------------------------------------------------------------
    overskrift('Design: hvem som får, og CSRF, for hvert skjema');
    // ---------------------------------------------------------------
    // Virkningen av skjemaene prøves i test-sikkerhet og reglene i test-tilgang. Her: én løkke over alle skjemaene.
    const D = `${A.B}/design`;
    const designRuterFor = (b) => [
        { sti: '/ny', felter: { type: 'annet', tittel: 'Ny bestilling' }, avvist: ['admin', 'medlem', 'designer'], far: 'bestiller' },
        { sti: `/${b.id}/rediger`, felter: { type: 'annet', tittel: 'Ny tittel' }, avvist: ['admin', 'medlem', 'bestiller2', 'designer'], far: 'bestiller' },
        { sti: `/${b.id}/kommentar`, felter: { tekst: 'Hei' }, avvist: ['admin', 'medlem', 'bestiller2'], far: 'bestiller' },
        { sti: `/${b.id}/lever`, felter: { tekst: 'Ferdig' }, avvist: ['admin', 'medlem', 'bestiller', 'bestiller2'], far: 'designer' },
        { sti: `/${b.id}/status`, felter: { handling: 'start' }, avvist: ['admin', 'medlem', 'bestiller', 'bestiller2'], far: 'designer' },
        { sti: `/${b.id}/status`, felter: { handling: 'avbryt' }, avvist: ['admin', 'medlem', 'bestiller2'], far: 'bestiller' },
        { sti: `/${b.id}/fil/${b.fil}/slett`, felter: {}, avvist: ['admin', 'medlem', 'bestiller2'], far: 'bestiller' },
        { sti: `/${b.id}/slett`, felter: {}, avvist: ['admin', 'medlem', 'bestiller', 'bestiller2'], far: 'designer' },
    ];
    sjekk('admin uten avkrysning, et medlem, en annen bestiller og feil part får ikke endre en bestilling, og ikke den som mangler innlogging eller CSRF',
        await avvisningsloype(basis, A, designRuterFor(A.d1), okter, csrf, D), []);
    // Uten denne kunne løypa over vært grønn fordi skjemaene ikke virket i det hele tatt.
    const virketIkke = [];
    for (let i = 0; i < designRuterFor(A.d1).length; i++) {
        const rute = designRuterFor(await lagBestilling(A))[i];
        const for1 = await tilstand(A);
        const svar = await okter[rute.far].post(D + rute.sti, { ...rute.felter, csrf: csrf[rute.far] });
        if ((await tilstand(A)) === for1) virketIkke.push(`${rute.sti} (${rute.felter.handling || ''}): ${svar.status}`);
    }
    sjekk('...og hvert av skjemaene endrer noe når den som får, sender det med CSRF', virketIkke, []);
    r = await okter.bestiller.post(`${D}/${Bo.d1.id}/kommentar`, { csrf: csrf.bestiller, tekst: 'Kapret' });
    const designerB = await okter.designer.post(`${D}/${Bo.d1.id}/slett`, { csrf: csrf.designer });
    sjekk('...en annen organisasjons bestilling: 404 for både bestiller og designer', [r.status, designerB.status], [404, 404]);

    sjekkSant('ingenting i den andre organisasjonen er endret av noe av dette', (await tilstand(Bo)) === boFor);

    // ---------------------------------------------------------------
    overskrift('Delte notater på punktene (v1.88)');
    // ---------------------------------------------------------------
    {
        const nm = await meetingsRepo.opprett(A.tenantId, { dato: '2099-07-05', tid: '11:00', tittel: 'Notatmøte', notat: '' });
        await meetingsRepo.leggTilPunkt(A.tenantId, nm, { tittel: 'Åpning', type: 'annet' });
        await meetingsRepo.leggTilPunkt(A.tenantId, nm, { tittel: 'Tale', type: 'annet' });
        await meetingsRepo.leggTilPunkt(A.tenantId, nm, { tittel: 'Avslutning', type: 'annet' });
        const [p1, p2, p3] = (await meetingsRepo.finn(A.tenantId, nm)).kjoreplan.map((p) => p.id);
        const nm2 = await meetingsRepo.opprett(A.tenantId, { dato: '2099-07-12', tid: '11:00', tittel: 'Uka etter', notat: '' });
        await pool.query('UPDATE meetings SET plan_publisert = 1 WHERE id IN (?)', [[nm, nm2]]);
        // Medlem og Frida står i Vert på møtet, kokken i Lyd. Bestilleren står i Vert, men på et ANNET møte.
        const bemanning = [{ roleId: A.vert, userId: A.medlem }, { roleId: A.vert, userId: A.fri }, { roleId: A.lyd, userId: A.kokk }];
        await meetingsRepo.settTildelinger(A.tenantId, nm, bemanning);
        await meetingsRepo.settTildelinger(A.tenantId, nm2, [{ roleId: A.vert, userId: A.bestiller }]);
        const N = `${A.B}/mote/${nm}`;
        // Som skjemaet fra 1.96.1: delSkjema 2, og bryteren «Del notatet» (del=1) krysset av når noe skal deles.
        const lagre = (hvem, felter) => okter[hvem].post(`${N}/notat`, {
            csrf: csrf[hvem], delSkjema: '2', ...(felter.delRolle || felter.delAlle ? { del: '1' } : {}), ...felter });
        const rad = async (bruker, punkt) => {
            const [[n]] = await pool.query('SELECT id, notat, delt_alle AS alle FROM punkt_notater WHERE user_id = ? AND kjoreplan_item_id = ?', [bruker, punkt]);
            if (!n) return null;
            const [roller] = await pool.query('SELECT role_id FROM punkt_notat_roller WHERE notat_id = ? ORDER BY role_id', [n.id]);
            return { notat: n.notat, alle: n.alle, roller: roller.map((x) => x.role_id) };
        };
        // Det leseren ser under punktene: [navn, tekst] for hvert delt notat på møtesiden.
        const delte = async (hvem) => [...(await okter[hvem].hent(N)).tekst
            .matchAll(/<li class="delt-notat"><span class="delt-notat-navn">([^<]*)<\/span> <span class="delt-notat-tekst">([^<]*)<\/span><\/li>/g)].map((m) => [m[1], m[2]]);
        // Punktets del av møtesiden, slik den som skriver, ser den.
        const punktHtml = async (hvem, punkt) => {
            const side = (await okter[hvem].hent(N)).tekst;
            const a = side.indexOf(`id="punkt-${punkt}"`);
            const b = side.indexOf('id="punkt-', a + 10);
            return a < 0 ? '' : side.slice(a, b < 0 ? a + 6000 : b);
        };
        const krysset = (html) => [...html.matchAll(/name="delRolle" value="(\d+)" checked/g)].map((m) => Number(m[1]));
        const delesMed = (hvem) => nb['notat.delesMed'].replace('{hvem}', hvem);

        let r = await lagre('medlem', { punktId: String(p1), notat: 'Husk dørene' });
        sjekk('et notat uten avkrysning er privat: ingen andre ser det, siden sier det, og en kommer tilbake til punktet',
            [r.status, (r.sted || '').endsWith(`/mote/${nm}#punkt-${p1}`), await rad(A.medlem, p1), await delte('fri'), (await punktHtml('medlem', p1)).includes(nb['notat.bareDu'])],
            [302, true, { notat: 'Husk dørene', alle: 0, roller: [] }, [], true]);
        sjekk('...og den som ikke har skrevet noe, får forklaringen, uten noe krysset av',
            [(await punktHtml('fri', p1)).includes(nb['notat.delHint']), krysset(await punktHtml('fri', p1)), /name="delAlle" value="1" checked/.test(await punktHtml('fri', p1))], [true, [], false]);
        let vist = await punktHtml('medlem', p1);
        sjekk('lagret (v1.96.1): notatet står som tekst i punktet, og skjemaet ligger lukket bak «Endre notatet», med en sletteknapp',
            [vist.includes(`<p class="mitt-notat-tekst">Husk dørene</p>`), vist.includes('<details class="punkt-notat punkt-notat-endre">'),
                vist.includes(`<summary>${nb['notat.endre']}</summary>`), /name="slett" value="1"/.test(vist), /<details class="punkt-notat[^"]*" open/.test(vist)],
            [true, true, true, true, false]);
        const tomt = await punktHtml('fri', p1);
        sjekk('...uten notat: bare «Mitt notat», lukket, uten tekst, uten sletteknapp, og «Del notatet» uten kryss',
            [tomt.includes('<details class="punkt-notat">'), tomt.includes('mitt-notat-tekst'), /name="slett"/.test(tomt), /class="del-bryter" id="del-notat-\d+" name="del" value="1">/.test(tomt)],
            [true, false, false, true]);
        await okter.medlem.post(`${N}/notat`, { csrf: csrf.medlem, delSkjema: '2', punktId: String(p1), notat: 'Linje én\nLinje to', delRolle: [String(A.vert)] });
        sjekk('«Del notatet» uten kryss: privat, også når en rolle under står krysset av, og hele teksten står med linjeskift',
            [await rad(A.medlem, p1), (await punktHtml('medlem', p1)).includes('<p class="mitt-notat-tekst">Linje én\nLinje to</p>')],
            [{ notat: 'Linje én\nLinje to', alle: 0, roller: [] }, true]);
        await lagre('medlem', { punktId: String(p1), notat: 'Husk dørene' });

        await lagre('medlem', { punktId: String(p1), notat: 'Husk dørene', delRolle: [String(A.vert)] });
        sjekk('delt med en rolle: de som står i rollen på møtet, ser det under punktet med navnet',
            [await rad(A.medlem, p1), await delte('fri')], [{ notat: 'Husk dørene', alle: 0, roller: [A.vert] }, [['Medlem', 'Husk dørene']]]);
        sjekk('...og ingen andre: en annen rolle på møtet, admin uten rolle, og en som står i rollen på et ANNET møte',
            [await delte('kokk'), await delte('admin'), await delte('bestiller')], [[], [], []]);
        let html = await punktHtml('medlem', p1);
        sjekk('...den som skrev det, har det ikke blant de delte, men får merket «Delt», hvem det deles med, og rollen og «Del notatet» krysset av',
            [await delte('medlem'), html.includes(`<span class="tag delt-merke">${nb['notat.delt']}</span>`), html.includes(delesMed('Vert')), krysset(html),
                /class="del-bryter" id="del-notat-\d+" name="del" value="1" checked>/.test(html)], [[], true, true, [A.vert], true]);
        sjekk('...rollene det går an å dele med, er de som er bemannet på møtet, med ens egne først',
            [...html.matchAll(/name="delRolle" value="(\d+)"/g)].map((m) => Number(m[1])), [A.vert, A.lyd]);

        html = await punktHtml('medlem', p2);
        sjekk('valget huskes: et punkt uten notat har «Del notatet» og samme rolle krysset av, og bare for den som valgte',
            [krysset(html), /class="del-bryter" id="del-notat-\d+" name="del" value="1" checked>/.test(html), krysset(await punktHtml('fri', p2))], [[A.vert], true, []]);
        await okter.medlem.post(`${N}/notat`, { csrf: csrf.medlem, punktId: String(p2), notat: 'Fra live' });
        sjekk('lagret uten valget (live-visningen har det ikke): et nytt notat får det huskede valget', await rad(A.medlem, p2), { notat: 'Fra live', alle: 0, roller: [A.vert] });
        await okter.medlem.post(`${N}/notat`, { csrf: csrf.medlem, punktId: String(p1), notat: 'Endret fra live' });
        sjekk('...et notat som finnes, beholder delingen når bare teksten endres', await rad(A.medlem, p1), { notat: 'Endret fra live', alle: 0, roller: [A.vert] });
        await okter.fri.post(`${N}/notat`, { csrf: csrf.fri, punktId: String(p1), notat: 'Fridas eget' });
        sjekk('...og den som aldri har delt noe, får et privat notat, og rører ikke den andres',
            [await rad(A.fri, p1), await delte('medlem'), (await rad(A.medlem, p1)).notat], [{ notat: 'Fridas eget', alle: 0, roller: [] }, [], 'Endret fra live']);

        await lagre('medlem', { punktId: String(p2), notat: 'Til alle', delAlle: '1' });
        sjekk('delt med alle: også de uten rolle på møtet ser det',
            [await delte('kokk'), await delte('admin'), await delte('bestiller'), await delte('fri')],
            [[['Medlem', 'Til alle']], [['Medlem', 'Til alle']], [['Medlem', 'Til alle']], [['Medlem', 'Endret fra live'], ['Medlem', 'Til alle']]]);
        sjekk('...siden sier det til den som skrev det, og en annen organisasjon får ingenting',
            [(await punktHtml('medlem', p2)).includes(nb['notat.delesMedAlle']), await punktNotaterRepo.hentDelteForLeser(Bo.tenantId, Bo.fri, nm), (await (await loggInn(basis, Bo, 'fri')).hent(`${Bo.B}/mote/${nm}`)).status],
            [true, {}, 404]);

        // Det sist endrede notatet er nå delt med alle. Det huskede valget gjelder bare NYE notater.
        await okter.medlem.post(`${N}/notat`, { csrf: csrf.medlem, punktId: String(p1), notat: 'Endret igjen' });
        sjekk('...og et notat som finnes, tar ikke over valget fra notatet som ble endret sist', await rad(A.medlem, p1), { notat: 'Endret igjen', alle: 0, roller: [A.vert] });
        // To notater med hvert sitt valg: det huskede er valget på det som ble endret SIST. Tiden settes i databasen,
        // for de to er lagret i samme sekund.
        await pool.query('UPDATE punkt_notater SET oppdatert = NOW() - INTERVAL 1 HOUR WHERE user_id = ? AND kjoreplan_item_id = ?', [A.medlem, p2]);
        html = await punktHtml('medlem', p3);
        sjekk('...på et punkt uten notat er det valget fra notatet som ble endret sist, som er krysset av',
            [krysset(html), /name="delAlle" value="1" checked/.test(html)], [[A.vert], false]);
        await pool.query('UPDATE punkt_notater SET oppdatert = NOW() - INTERVAL 2 HOUR WHERE user_id = ? AND kjoreplan_item_id = ?', [A.medlem, p1]);
        html = await punktHtml('medlem', p3);
        sjekk('...og det følger med når et annet notat er det siste', [krysset(html), /name="delAlle" value="1" checked/.test(html)], [[], true]);
        const forside = (await okter.fri.hent(`${A.B}/`)).tekst;
        const innlogging = (await lagOkt(basis).hent('/logg-inn')).tekst;
        sjekk('bunnteksten inne hos en menighet er én liten linje uten merket, og merket står på Showflows egen innlogging',
            [forside.includes('class="bunntekst bunntekst-diskret"'), forside.includes('class="wlg-merke"'), forside.includes('class="bunntekst-levert"'), innlogging.includes('class="wlg-merke"'), innlogging.includes('bunntekst-diskret')],
            [true, false, true, true, false]);
        const motesiden = (await okter.fri.hent(N)).tekst;
        sjekk('kjøreplanen på møtesiden er merket som blokker, med et anker per punkt',
            [motesiden.includes('<ul class="mote-liste plan-punkter">'), motesiden.includes(`id="punkt-${p1}"`), motesiden.includes(`id="punkt-${p2}"`)], [true, true, true]);

        await staffingRepo.fjernFraMote(A.tenantId, nm, A.kjokken);
        await lagre('medlem', { punktId: String(p2), notat: 'Rare roller', delRolle: [String(Bo.vert), String(A.moteRolle), String(A.kjokken), 'abc', String(A.lyd)] });
        sjekk('bare rollene som gjelder dette møtet, kan velges: ikke en annen organisasjons, et annet møtes egen type, en som er tatt bort herfra eller tull',
            [await rad(A.medlem, p2), await delte('kokk')], [{ notat: 'Rare roller', alle: 0, roller: [A.lyd] }, [['Medlem', 'Rare roller']]]);

        await pool.query("UPDATE tildelinger SET svar = 'avslatt' WHERE meeting_id = ? AND user_id = ?", [nm, A.fri]);
        sjekk('den som har takket nei til vakten, ser ikke rollens notater', await delte('fri'), []);
        await pool.query("UPDATE tildelinger SET svar = 'bekreftet' WHERE meeting_id = ? AND user_id = ?", [nm, A.fri]);
        await usersRepo.settStatus(A.tenantId, A.medlem, 'disabled');
        sjekk('en deaktivert persons notater vises ikke', [await delte('fri'), await delte('kokk')], [[], []]);
        await usersRepo.settStatus(A.tenantId, A.medlem, 'active');
        sjekk('...og er tilbake når personen er aktiv igjen', await delte('fri'), [['Medlem', 'Endret igjen']]);

        await staffingRepo.opprett(A.tenantId, 'Kamera');
        const kameraId = (await staffingRepo.hentAlle(A.tenantId)).find((x) => x.navn === 'Kamera').id;
        await meetingsRepo.settTildelinger(A.tenantId, nm, [...bemanning, { roleId: kameraId, userId: A.kokk }]);
        await lagre('medlem', { punktId: String(p2), notat: 'Til kamera', delRolle: [String(kameraId)] });
        const forSletting = await delte('kokk');
        await staffingRepo.slett(A.tenantId, kameraId);
        sjekk('slettes rollen, er delingen borte, og notatet står igjen som privat',
            [forSletting, await delte('kokk'), await rad(A.medlem, p2)], [[['Medlem', 'Til kamera']], [], { notat: 'Til kamera', alle: 0, roller: [] }]);

        await lagre('medlem', { punktId: String(p1), notat: '<script>alert(4)</script>', delAlle: '1' });
        const lest = (await okter.kokk.hent(N)).tekst;
        sjekk('et delt notat skrives trygt', [lest.includes('<script>alert(4)</script>'), lest.includes('<span class="delt-notat-tekst">&lt;script&gt;alert(4)&lt;/script&gt;</span>')], [false, true]);

        // Live: statusen bygges per tilkobling, og et delt notat går ut med én gang.
        const wsBasis = basis.replace(/^http/, 'ws');
        const liveFri = liveKlient(wsBasis, A.fri, nm);
        const liveKokk = liveKlient(wsBasis, A.kokk, nm);
        try {
            await Promise.all([liveFri.apen, liveKokk.apen]);
            await ventPaa(() => liveFri.siste() && liveKokk.siste());
            await lagre('medlem', { punktId: String(p1), notat: 'Kamera 2 tar nærbilde', delRolle: [String(A.vert)] });
            const kom = await ventPaa(() => (liveFri.siste().kjoreplan[0].delteNotater || []).some((n) => n.notat === 'Kamera 2 tar nærbilde'));
            sjekk('live: den som står i rollen, får notatet med én gang, den andre får det ikke, og ingen får andres private notat',
                [kom, liveFri.siste().kjoreplan[0].delteNotater, liveKokk.siste().kjoreplan[0].delteNotater, liveKokk.siste().kjoreplan[0].mittNotat, liveFri.siste().kjoreplan[0].mittNotat],
                [true, [{ navn: 'Medlem', notat: 'Kamera 2 tar nærbilde' }], [], null, 'Fridas eget']);
            const antall = liveFri.meldinger.length;
            await okter.kokk.post(`${N}/notat`, { csrf: csrf.kokk, punktId: String(p1), notat: 'Bare mitt' });
            await new Promise((ok) => setTimeout(ok, 400));
            sjekk('...et privat notat sendes ikke ut til noen', liveFri.meldinger.length, antall);
        } finally {
            liveFri.ws.close();
            liveKokk.ws.close();
        }

        await lagre('medlem', { punktId: String(p3), notat: 'Skal slettes', delAlle: '1' });
        await lagre('medlem', { punktId: String(p3), notat: 'Skal slettes', delAlle: '1', slett: '1' });
        sjekk('«Slett notatet» (v1.96.1): notatet og delingen er borte, og punktet viser skjemaet igjen',
            [await rad(A.medlem, p3), (await punktHtml('medlem', p3)).includes('mitt-notat-tekst'), (await delte('kokk')).some((d) => d[1] === 'Skal slettes')], [null, false, false]);
        await okter.medlem.post(`${N}/notat`, { csrf: csrf.medlem, delSkjema: '1', punktId: String(p3), notat: 'Gammelt skjema', delRolle: [String(A.vert)] });
        sjekk('...og skjemaet fra før 1.96.1 (uten bryteren) deler fortsatt med rollene det sender', await rad(A.medlem, p3), { notat: 'Gammelt skjema', alle: 0, roller: [A.vert] });
        await lagre('medlem', { punktId: String(p3), notat: '' });
        await lagre('medlem', { punktId: String(p1), notat: '   ', delRolle: [String(A.vert)] });
        sjekk('tom tekst sletter notatet, og delingen med det',
            [await rad(A.medlem, p1), (await pool.query('SELECT COUNT(*) AS n FROM punkt_notat_roller pr LEFT JOIN punkt_notater pn ON pn.id = pr.notat_id WHERE pn.id IS NULL'))[0][0].n, await delte('fri')], [null, 0, []]);

        // Øvelsen: live-visningen har notatfeltet også der, og før 1.88 ble det aldri lagret.
        await meetingsRepo.settOvelse(A.tenantId, nm, { dato: '2099-07-04', tid: '18:00' });
        await meetingsRepo.leggTilPunkt(A.tenantId, nm, { tittel: 'Lydprøve', type: 'annet', erOvelse: true });
        const ovPunkt = (await meetingsRepo.finn(A.tenantId, nm)).ovelse.punkter[0].id;
        await okter.medlem.post(`${N}/notat`, { csrf: csrf.medlem, punktId: String(ovPunkt), notat: 'Sjekk mikrofon 3' });
        sjekk('et notat på et punkt i øvelsen lagres', (await rad(A.medlem, ovPunkt) || {}).notat, 'Sjekk mikrofon 3');

        // Utkast: kjøreplanen er skjult for dem som ikke redigerer møter, og notatene med den.
        await lagre('medlem', { punktId: String(p2), notat: 'Synlig for alle', delAlle: '1' });
        await pool.query('UPDATE meetings SET plan_publisert = 0 WHERE id = ?', [nm]);
        const utkastSide = (await okter.fri.hent(N)).tekst;
        r = await lagre('fri', { punktId: String(p2), notat: 'Under utkast' });
        sjekk('mens kjøreplanen er et utkast, ser et medlem verken punktene eller de delte notatene, og kan ikke lagre noe',
            [utkastSide.includes('delt-notat'), utkastSide.includes('Synlig for alle'), utkastSide.includes(nb['utkast.ikkePublisert']), r.status, await rad(A.fri, p2)], [false, false, true, 404, null]);
        await pool.query('UPDATE meetings SET plan_publisert = 1 WHERE id = ?', [nm]);
    }

    // ---------------------------------------------------------------
    overskrift('Lange tekster, store tall og id-er som ikke er tall: ingen skjema gir en feilside');
    // ---------------------------------------------------------------
    // Kjøres helt til slutt: den som får, sender hvert skjema med gyldig CSRF, så organisasjonen endres.
    // Det som sletter eller deaktiverer, går sist, så det ikke tar bort det de andre skjemaene trenger.
    const LANG = 'æ'.repeat(5000);
    const erTekst = /^(navn|tekst|notat|tittel|beskrivelse|begrunnelse|meny|telefon|tema_eldre|tema_yngre|mat|eldre|yngre|toneart|nyttPassord|data|retning|handling|type|rolle|gruppe)$/;
    const erTall = /^(antall|besok_\d+|paaminnelseDager|side|sideIndex|frist|varighetMin|tempoBpm)$/;
    const erId = /^(id|moteId|roleId|punktId|userIder|meetingId|sangId)$/;
    const sist = (rute) => (/slett|deaktiver/.test(rute.sti) ? 1 : 0);
    const alle = ALLE_RUTER.flatMap(({ rot, ruter }) => ruter.map((rute) => ({ ...rute, rot }))).sort((a, b) => sist(a) - sist(b));
    const feilsider = [];
    let sendt = 0;
    for (const rute of alle) {
        // Ett felt om gangen: sendes alt samtidig, stopper det første feltet som avvises, og de andre blir aldri prøvd.
        const varianter = [];
        for (const k of Object.keys(rute.felter)) {
            if (erTekst.test(k)) varianter.push([rute.sti, { [k]: LANG }]);
            if (erTall.test(k)) varianter.push([rute.sti, { [k]: '99999999999999999999' }]);
            if (erId.test(k)) varianter.push([rute.sti, { [k]: 'abc' }]);
        }
        if (rute.felter.epost) varianter.push([rute.sti, { epost: 'a'.repeat(300) + '@zz.local' }]);
        if (/\d/.test(rute.sti)) varianter.push([rute.sti.replace(/\d+/g, 'abc'), {}], [rute.sti.replace(/\d+/g, '99999999999999999999'), {}]);
        for (const [sti, ekstra] of varianter) {
            const svar = await okter[rute.far].post(rute.rot + sti, { ...rute.felter, ...ekstra, csrf: csrf[rute.far] });
            sendt++;
            if (svar.status >= 500) feilsider.push(`${rute.rot.replace(A.B, '')}${sti} med ${Object.keys(ekstra).join(', ') || 'adressen'}: ${svar.status}`);
        }
    }
    sjekk(`${sendt} innsendinger med for lange tekster, for store tall og id-er som ikke er tall: ingen feilside`, feilsider, []);
}

/**
 * Notater uten nett (v1.107): møtene enheten lagrer (`/uten-nett/data`), skallet (`/uten-nett`) og notatene som kommer
 * tilbake (`/mote/:id/notat/synk`). Egne møter, datert fra i dag: organisasjonens andre møter er i 2099, utenfor vinduet.
 */
async function kjorUtenNett(basis, A, Bo, okter, csrf) {
    const { iDag } = require('../src/helpers');
    const { leggTilDager } = require('../src/moteserie');
    const dag = (n) => leggTilDager(iDag(), n);
    const M0 = A.B;
    const data = async (hvem, sok = '') => {
        const r = await okter[hvem].hent(`${M0}/uten-nett/data${sok}`);
        let json = null;
        try { json = JSON.parse(r.tekst); } catch (e) { /* ikke JSON */ }
        return { status: r.status, json, tekst: r.tekst, headers: r.headers };
    };
    const ider = (svar) => (svar.json && Array.isArray(svar.json.moter) ? svar.json.moter.map((m) => m.id) : null);

    // Om tre dager med medlemmet i Lyd; om 30 dager uten noen; for en uke siden; og ett om fem dager der medlemmet har sagt nei.
    const u1 = await meetingsRepo.opprett(A.tenantId, { dato: dag(3), tid: '11:00', tittel: 'Uten nett-møte', notat: 'Kom tidlig' });
    await meetingsRepo.leggTilPunkt(A.tenantId, u1, { tittel: 'Lydsjekk-punkt', type: 'annet', varighetMin: 5 });
    await meetingsRepo.leggTilPunkt(A.tenantId, u1, { tittel: 'Preken-punkt', type: 'tale', varighetMin: 20 });
    const [up1, up2] = (await meetingsRepo.finn(A.tenantId, u1)).kjoreplan.map((p) => p.id);
    await meetingsRepo.settTildelinger(A.tenantId, u1, [{ roleId: A.lyd, userId: A.medlem }]);
    const u2 = await meetingsRepo.opprett(A.tenantId, { dato: dag(30), tid: '11:00', tittel: 'Langt fram', notat: '' });
    await meetingsRepo.leggTilPunkt(A.tenantId, u2, { tittel: 'Langt fram-punkt', type: 'annet' });
    const uGammel = await meetingsRepo.opprett(A.tenantId, { dato: dag(-7), tid: '11:00', tittel: 'Forrige uke', notat: '' });
    const uNei = await meetingsRepo.opprett(A.tenantId, { dato: dag(5), tid: '11:00', tittel: 'Takket nei', notat: '' });
    await meetingsRepo.settTildelinger(A.tenantId, uNei, [{ roleId: A.lyd, userId: A.medlem }]);
    await pool.query("UPDATE tildelinger SET svar = 'avslatt' WHERE meeting_id = ? AND user_id = ?", [uNei, A.medlem]);
    await pool.query('UPDATE meetings SET plan_publisert = 1 WHERE id IN (?)', [[u1, u2, uGammel, uNei]]);
    const boMote = await meetingsRepo.opprett(Bo.tenantId, { dato: dag(2), tid: '11:00', tittel: 'Annen organisasjon', notat: '' });
    await meetingsRepo.leggTilPunkt(Bo.tenantId, boMote, { tittel: 'Fremmed punkt', type: 'annet' });
    Bo.tilstandFor = await tilstand(Bo);

    // Notatene: medlemmets eget på punktet og for møtet, adminens private, og et adminen deler med alle.
    await punktNotaterRepo.settNotat(A.tenantId, A.medlem, up1, 'Mikrofon 3 på', { meetingId: u1, deling: { alle: false, rolleIder: [A.lyd] } });
    await require('../src/repos/moteNotater').settNotat(A.tenantId, A.medlem, u1, 'Batterier i kofferten');
    await punktNotaterRepo.settNotat(A.tenantId, A.admin, up1, 'Privat for admin', { meetingId: u1, deling: { alle: false, rolleIder: [] } });
    await punktNotaterRepo.settNotat(A.tenantId, A.admin, up2, 'Lys ned under preken', { meetingId: u1, deling: { alle: true, rolleIder: [] } });

    // ---------------------------------------------------------------
    overskrift('Notater uten nett (v1.107): møtene til enheten');
    // ---------------------------------------------------------------
    let svar = await data('medlem');
    const mU1 = svar.json && svar.json.moter ? svar.json.moter.find((m) => m.id === u1) : null;
    sjekk('medlemmet får møtet det står på, med punktene og CSRF-tokenet sitt',
        [svar.status, !!mU1, mU1 && mU1.punkter.map((p) => p.tittel), svar.json && svar.json.csrf === csrf.medlem, svar.json && svar.json.brukerId],
        [200, true, ['Lydsjekk-punkt', 'Preken-punkt'], true, A.medlem]);
    sjekk('...med tidspunktet det ble hentet', !!(svar.json && !Number.isNaN(Date.parse(svar.json.hentet))), true);
    sjekk('...og ikke lagret noe sted underveis', (svar.headers.get('cache-control') || '').includes('no-store'), true);
    sjekk('ingen e-post eller telefon i svaret', [/@/.test(svar.tekst), /telefon/i.test(svar.tekst)], [false, false]);
    sjekk('egne notater og det andre har delt med meg, ikke adminens private',
        [mU1 && mU1.mineNotater[up1], mU1 && mU1.mittMoteNotat, mU1 && mU1.delteNotater[up2], svar.tekst.includes('Privat for admin')],
        ['Mikrofon 3 på', 'Batterier i kofferten', [{ navn: 'Admin', notat: 'Lys ned under preken' }], false]);
    sjekk('...med hvem egne notater deles med, og delingen et nytt notat får (som på møtesiden)',
        [mU1 && mU1.deling, mU1 && mU1.husketDeling], [{ [up1]: { alle: false, roller: ['Lyd'] } }, { alle: false, roller: ['Lyd'] }]);
    sjekk('bare møtene i vinduet: ikke det om 30 dager, ikke forrige uke, ikke det jeg har takket nei til, ikke 2099',
        [ider(svar).includes(u2), ider(svar).includes(uGammel), ider(svar).includes(uNei), ider(svar).includes(A.m1)], [false, false, false, false]);
    svar = await data('medlem', `?apnet=${boMote},abc,${u2},${uGammel}`);
    sjekk('?apnet: et møte jeg har åpnet selv er med, en annen organisasjons aldri, og «abc» gir 200',
        [svar.status, ider(svar).includes(u2), ider(svar).includes(boMote), svar.tekst.includes('Fremmed punkt')], [200, true, false, false]);
    sjekk('...et møte fra forrige uke er ikke med selv om det er åpnet', ider(svar).includes(uGammel), false);
    sjekk('...høyst ti åpnede møter leses', ider(await data('medlem', `?apnet=${Array(10).fill(boMote).join(',')},${u2}`)).includes(u2), false);

    await pool.query('UPDATE meetings SET plan_publisert = 0 WHERE id = ?', [u1]);
    svar = await data('medlem');
    const skjult = svar.json.moter.find((m) => m.id === u1);
    const adminSvar = await data('admin', `?apnet=${u1}`);
    sjekk('kjøreplanen som utkast: medlemmet får møtet uten punkter og notater, admin får punktene',
        [skjult.planSkjult, svar.tekst.includes('Lydsjekk-punkt'), svar.tekst.includes('Mikrofon 3'), adminSvar.json.moter.find((m) => m.id === u1).punkter.length],
        [true, false, false, 2]);
    await pool.query('UPDATE meetings SET plan_publisert = 1 WHERE id = ?', [u1]);

    const anonym = lagOkt(basis);
    const r = await anonym.hent(`${M0}/uten-nett/data`);
    sjekk('ikke innlogget: til innloggingen', [r.status, (r.sted || '').endsWith('/logg-inn')], [302, true]);
    const skall = await okter.medlem.hent(`${M0}/uten-nett`);
    sjekk('skallet: 200, uten CSRF-token, uten navnet til den som er innlogget, og uten møtedata',
        [skall.status, /csrf/i.test(skall.tekst), skall.tekst.includes('Medlem'), skall.tekst.includes('Uten nett-møte'), skall.tekst.includes(`medlem@${A.slug}`)],
        [200, false, false, false, false]);
    sjekk('...med landemerker, ledetekster og en vei tilbake', require('./test-crawl').tilgjengelighetsfunn(skall.tekst), []);
    sjekk('...og et skript som tegner møtet', /<script src="\/uten-nett\.js\?v=[^"]*"[^>]*data-modus="skall"/.test(skall.tekst), true);
    sjekk('ingenting i den andre organisasjonen er endret', (await tilstand(Bo)) === Bo.tilstandFor, true);

    // ---------------------------------------------------------------
    overskrift('Notater uten nett (v1.107): notatene tilbake');
    // ---------------------------------------------------------------
    const synk = async (hvem, moteId, felter, medCsrf = true) => {
        const r = await okter[hvem].post(`${M0}/mote/${moteId}/notat/synk`, { ...(medCsrf ? { csrf: csrf[hvem] } : {}), skrevet: '0', ...felter });
        let json = null;
        try { json = JSON.parse(r.tekst); } catch (e) { /* ikke JSON */ }
        return { status: r.status, json };
    };
    const notat = async (bruker, punkt) => {
        const [[n]] = await pool.query('SELECT notat, delt_alle FROM punkt_notater WHERE user_id = ? AND kjoreplan_item_id = ?', [bruker, punkt]);
        return n || null;
    };
    const moteNotat = async (bruker, mote) => {
        const [[n]] = await pool.query('SELECT notat FROM mote_notater WHERE user_id = ? AND meeting_id = ?', [bruker, mote]);
        return n ? n.notat : null;
    };
    const skrevetFor = nb['utenNett.skrevetUtenNett'].split('{tid}')[0];

    let s = await synk('medlem', u1, { punktId: String(up1), fra: 'Mikrofon 3 på', tekst: 'Mikrofon 3 og 4 på' });
    sjekk('teksten enheten startet fra er den serveren har: den nye lagres',
        [s.status, s.json, (await notat(A.medlem, up1)).notat], [200, { ok: true, tekst: 'Mikrofon 3 og 4 på', slattSammen: false }, 'Mikrofon 3 og 4 på']);
    await pool.query('UPDATE punkt_notater SET notat = ? WHERE user_id = ? AND kjoreplan_item_id = ?', ['Fra telefonen', A.medlem, up1]);
    s = await synk('medlem', u1, { punktId: String(up1), fra: 'Mikrofon 3 og 4 på', tekst: 'Fra ipaden', skrevet: String(Date.UTC(2026, 11, 15, 17, 40)) });
    let lagret = (await notat(A.medlem, up1)).notat;
    sjekk('endret et annet sted i mellomtiden: begge tekstene, serverens først og linja «Skrevet uten nett» med norsk tid foran den nye',
        [s.status, s.json && s.json.ok, s.json && s.json.slattSammen, s.json && s.json.tekst === lagret, lagret.startsWith('Fra telefonen\n\n' + skrevetFor),
            lagret.endsWith(':\nFra ipaden'), /18[:.]40/.test(lagret)],
        [200, true, true, true, true, true, true]);
    await pool.query('UPDATE punkt_notater SET notat = ? WHERE user_id = ? AND kjoreplan_item_id = ?', ['Gammel', A.medlem, up1]);
    s = await synk('medlem', u1, { punktId: String(up1), fra: 'Gammel', tekst: '' });
    sjekk('slettet uten nett, og ikke endret på serveren: raden er borte', [s.json, await notat(A.medlem, up1)], [{ ok: true, tekst: '', slattSammen: false }, null]);
    await punktNotaterRepo.settNotat(A.tenantId, A.medlem, up1, 'Nyere', { meetingId: u1 });
    s = await synk('medlem', u1, { punktId: String(up1), fra: 'Gammel', tekst: '' });
    sjekk('slettet uten nett, men endret på serveren: serverens tekst står', [s.json && s.json.slattSammen, (await notat(A.medlem, up1)).notat], [true, 'Nyere']);
    s = await synk('medlem', u1, { punktId: String(up1), fra: '  Nyere\n', tekst: 'Nyere 2' });
    sjekk('mellomrom rundt teller ikke som en endring', [s.json && s.json.slattSammen, (await notat(A.medlem, up1)).notat], [false, 'Nyere 2']);

    for (const [beskrivelse, punktId] of [['et punkt fra et annet møte', String(A.m2Punkt)], ['et punkt i den andre organisasjonen', String((await meetingsRepo.finn(Bo.tenantId, boMote)).kjoreplan[0].id)], ['en id som ikke er et tall', 'abc']]) {
        const for0 = await tilstand(A);
        s = await synk('medlem', u1, { punktId, fra: '', tekst: 'Skal ikke lagres' });
        sjekk(`${beskrivelse}: 400 «punkt», og ingenting lagret`, [s.status, s.json, (await tilstand(A)) === for0], [400, { ok: false, feil: 'punkt' }, true]);
    }

    s = await synk('medlem', u1, { punktId: '', fra: 'Batterier i kofferten', tekst: 'Batterier og kabler' });
    sjekk('uten punkt: notatet for hele møtet', [s.json, await moteNotat(A.medlem, u1)], [{ ok: true, tekst: 'Batterier og kabler', slattSammen: false }, 'Batterier og kabler']);
    await pool.query('UPDATE mote_notater SET notat = ? WHERE user_id = ? AND meeting_id = ?', ['Fra telefonen', A.medlem, u1]);
    s = await synk('medlem', u1, { punktId: '', fra: 'Batterier og kabler', tekst: 'Fra ipaden' });
    lagret = await moteNotat(A.medlem, u1);
    sjekk('...også med sammenslåing', [s.json && s.json.slattSammen, lagret.startsWith('Fra telefonen\n\n' + skrevetFor), lagret.endsWith('\nFra ipaden')], [true, true, true]);

    s = await synk('admin', u1, { punktId: String(up2), fra: 'Lys ned under preken', tekst: 'Lys helt ned' });
    sjekk('et notat som er delt med alle, beholder delingen', [s.json && s.json.ok, await notat(A.admin, up2)], [true, { notat: 'Lys helt ned', delt_alle: 1 }]);

    await pool.query('UPDATE punkt_notater SET notat = ? WHERE user_id = ? AND kjoreplan_item_id = ?', ['x'.repeat(3000), A.medlem, up1]);
    s = await synk('medlem', u1, { punktId: String(up1), fra: 'noe annet', tekst: 'y'.repeat(2500) });
    sjekk('sammenslått over 5000 tegn: «for-lang», og serverens tekst står urørt',
        [s.status, s.json, (await notat(A.medlem, up1)).notat === 'x'.repeat(3000)], [200, { ok: false, feil: 'for-lang' }, true]);
    s = await synk('medlem', u1, { punktId: String(up1), fra: 'x'.repeat(3000), tekst: 'z'.repeat(6000) });
    sjekk('...men en tekst over 5000 tegn som ikke slås sammen, kortes som i skjemaet', [s.json && s.json.ok, (await notat(A.medlem, up1)).notat.length], [true, 5000]);

    const for0 = await tilstand(A);
    s = await synk('medlem', u1, { punktId: String(up1), fra: '', tekst: 'Uten token' }, false);
    sjekk('uten CSRF: 403 «csrf», og ingenting lagret', [s.status, s.json, (await tilstand(A)) === for0], [403, { ok: false, feil: 'csrf' }, true]);
    s = await synk('medlem', boMote, { punktId: '', fra: '', tekst: 'Annen organisasjon' });
    sjekk('et møte i den andre organisasjonen: 404, og ingenting lagret der', [s.status, (await tilstand(Bo)) === Bo.tilstandFor], [404, true]);
    await pool.query('UPDATE meetings SET plan_publisert = 0 WHERE id = ?', [u1]);
    const medlemUtkast = await synk('medlem', u1, { punktId: String(up2), fra: '', tekst: 'Under utkast' });
    const adminUtkast = await synk('admin', u1, { punktId: String(up1), fra: '', tekst: 'Admin under utkast' });
    sjekk('kjøreplanen som utkast: 404 «utkast» som JSON for medlemmet (ingenting lagret), 200 for admin',
        [medlemUtkast.status, medlemUtkast.json, await notat(A.medlem, up2), adminUtkast.status, adminUtkast.json && adminUtkast.json.ok],
        [404, { ok: false, feil: 'utkast' }, null, 200, true]);
    await pool.query('UPDATE meetings SET plan_publisert = 1 WHERE id = ?', [u1]);
    sjekk('ingenting i den andre organisasjonen er endret', (await tilstand(Bo)) === Bo.tilstandFor, true);
    return { u1, up1, up2, u2 };
}

/**
 * Siden for en bolk (v1.106): den som har Lovsang, fyller en lovsangsbolk med sanger og punkter. Bare innholdet i bolken,
 * aldri bolken selv eller noe utenfor, og Lovsang leses fra databasen ved hver forespørsel.
 */
async function kjorBolk(basis, A, Bo, okter, csrf) {
    const u = await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'Lars Lovsang', epost: `lovsang@${A.slug}.local`, rolle: 'member' });
    await usersRepo.settPassordOgAktiver(u.id, bcrypt.hashSync(PASSORD, 4));
    await usersRepo.settEkstraTilganger(A.tenantId, u.id, ['lovsang']);
    A.lovsang = u.id;
    okter.lovsang = await loggInn(basis, A, 'lovsang');
    csrf.lovsang = csrfFra((await okter.lovsang.hent(`${A.B}/mote/${A.m1}`)).tekst);
    if (!csrf.lovsang) throw new Error('fant ikke csrf-tokenet for lovsang');

    const mb = await meetingsRepo.opprett(A.tenantId, { dato: '2099-05-17', tid: '11:00', tittel: 'Bolkmøte', notat: '' });
    const lp = (moteId, felter, tenantId = A.tenantId) => meetingsRepo.leggTilPunkt(tenantId, moteId, felter);
    await lp(mb, { tittel: 'Velkommen', type: 'annet', varighetMin: 3 });
    const lov = await lp(mb, { tittel: 'Lovsang', type: 'bolk', varighetMin: 15, lovsangFyller: true, notat: 'Lederen velger' });
    const c1 = await lp(mb, { tittel: 'Store Gud', type: 'sang', bolkId: lov, varighetMin: 5 });
    const c2 = await lp(mb, { tittel: 'Bønn', type: 'annet', bolkId: lov, varighetMin: 2 });
    const natt = await lp(mb, { tittel: 'Nattverd', type: 'bolk', varighetMin: 10 });
    const n1 = await lp(mb, { tittel: 'Brødet', type: 'annet', bolkId: natt });
    const tale = await lp(mb, { tittel: 'Tale', type: 'tale', varighetMin: 20 });
    // En lovsangsbolk på et annet møte, og i en annen organisasjon.
    const mAnnet = await meetingsRepo.opprett(A.tenantId, { dato: '2099-05-24', tid: '11:00', tittel: 'Annet bolkmøte', notat: '' });
    const annen = await lp(mAnnet, { tittel: 'Lovsang', type: 'bolk', lovsangFyller: true });
    const bMote = await meetingsRepo.opprett(Bo.tenantId, { dato: '2099-05-17', tid: '11:00', tittel: 'Bolkmøte', notat: '' });
    const bBolk = await lp(bMote, { tittel: 'Lovsang', type: 'bolk', lovsangFyller: true }, Bo.tenantId);
    if (![lov, c1, c2, natt, n1, tale, annen, bBolk].every(Boolean)) throw new Error('klarte ikke lage bolkene');

    // ---------------------------------------------------------------
    overskrift('Siden for en bolk (v1.106): hvem som får, og CSRF');
    // ---------------------------------------------------------------
    const R = `${A.B}/mote/${mb}/bolk/${lov}`;
    const N = `${A.B}/mote/${mb}/bolk/${natt}`;
    const bolkRuter = [
        { sti: '/legg-til', felter: { tittel: 'Hosianna', type: 'sang', sangId: String(A.s1), varighetMin: '4', punktNotat: '' }, avvist: ['medlem', 'kokk'], far: 'lovsang' },
        { sti: '/oppdater', felter: { punktId: String(c1), tittel: 'Store Gud', type: 'sang', toneart: 'A', varighetMin: '6', punktNotat: 'Rolig' }, avvist: ['medlem'], far: 'lovsang' },
        { sti: '/flytt', felter: { punktId: String(c2), retning: 'opp' }, avvist: ['medlem'], far: 'lovsang' },
        { sti: '/sorter', felter: { rekkefolge: `${c2},${c1}` }, avvist: ['medlem'], far: 'lovsang' },
        { sti: '/slett', felter: { punktId: String(c2) }, avvist: ['medlem'], far: 'lovsang' },
    ];
    sjekk('en lovsangsbolk: et medlem, ikke innlogget og uten eller med feil CSRF endrer ingenting',
        await avvisningsloype(basis, A, bolkRuter, okter, csrf, R), []);
    const vanligRuter = [
        { sti: '/legg-til', felter: { tittel: 'Vinen', type: 'annet' }, avvist: ['lovsang', 'medlem'], far: 'moteleder' },
        { sti: '/oppdater', felter: { punktId: String(n1), tittel: 'Kapret', type: 'annet' }, avvist: ['lovsang', 'medlem'], far: 'moteleder' },
        { sti: '/flytt', felter: { punktId: String(n1), retning: 'ned' }, avvist: ['lovsang', 'medlem'], far: 'moteleder' },
        { sti: '/slett', felter: { punktId: String(n1) }, avvist: ['lovsang', 'medlem'], far: 'moteleder' },
    ];
    sjekk('en vanlig bolk: heller ikke Lovsang', await avvisningsloype(basis, A, vanligRuter, okter, csrf, N), []);
    const status = async (okt, url) => (await okt.hent(url)).status;
    sjekk('siden: 404 for et medlem, Lovsang på en vanlig bolk, et annet møtes bolk, et punkt og en annen organisasjon; 200 for møtelederen',
        [await status(okter.medlem, R), await status(okter.lovsang, N), await status(okter.lovsang, `${A.B}/mote/${mb}/bolk/${annen}`),
            await status(okter.lovsang, `${A.B}/mote/${mb}/bolk/${c1}`), await status(okter.lovsang, `${A.B}/mote/${bMote}/bolk/${bBolk}`),
            await status(okter.moteleder, N), await status(okter.moteleder, R)],
        [404, 404, 404, 404, 404, 200, 200]);

    // ---------------------------------------------------------------
    overskrift('Siden for en bolk: hva skjemaene gjør');
    // ---------------------------------------------------------------
    const L = okter.lovsang;
    const cs = csrf.lovsang;
    const punkt = async (id) => (await pool.query('SELECT tittel, type, forelder_id AS forelder, toneart, varighet_min AS varighet, notat, sang_id AS sang FROM kjoreplan_items WHERE id = ?', [id]))[0][0] || null;
    const plan = async () => (await meetingsRepo.finn(A.tenantId, mb)).kjoreplan.map((p) => p.tittel);
    const loggTall = async () => Number((await pool.query("SELECT COUNT(*) AS n FROM aktivitetslogg WHERE tenant_id = ? AND handling = 'plan.bolkFylt'", [A.tenantId]))[0][0].n);
    let side = (await L.hent(R)).tekst;
    sjekk('Lovsang åpner siden: bolken med notatet, punktene, sangsøket og skjemaet, ikke den andre bolken',
        [side.includes('Lederen velger'), side.includes('Store Gud'), side.includes('Bønn'), side.includes('data-sangvelger'), side.includes(`action="${R}/legg-til"`), side.includes('Brødet')],
        [true, true, true, true, true, false]);
    sjekk('...uten bolktypen, flytting ut av bolken, roller, vedlegg eller «Lovsang kan fylle»',
        [side.includes('value="bolk"'), /<select[^>]*name="bolkId"/.test(side), side.includes('name="punktRoller"'), side.includes('/vedlegg"'), side.includes('name="lovsangFyller"')],
        [false, false, false, false, false]);
    const logg0 = await loggTall();
    // Koblet til en sang i biblioteket har punktet sangens tittel.
    let r = await L.post(R + '/legg-til', { csrf: cs, tittel: 'Amazing Grace', type: 'sang', sangId: String(A.s1), varighetMin: '4', punktNotat: '' });
    const ny = (await meetingsRepo.finn(A.tenantId, mb)).kjoreplan.find((p) => p.sangId === A.s1);
    sjekk('legg til en sang: sist i bolken, koblet til sangen, og tilbake til siden',
        [(r.sted || '').includes(`/mote/${mb}/bolk/${lov}`), await plan(), ny && ny.bolkId, ny && ny.sangId],
        [true, ['Velkommen', 'Lovsang', 'Store Gud', 'Bønn', 'Amazing Grace', 'Nattverd', 'Brødet', 'Tale'], lov, A.s1]);
    const rollerPa = async (id) => (await pool.query('SELECT role_id FROM kjoreplan_item_roller WHERE kjoreplan_item_id = ?', [id]))[0].map((x) => x.role_id);
    await L.post(R + '/oppdater', { csrf: cs, punktId: String(c1), tittel: 'Store Gud', type: 'sang', toneart: 'A', varighetMin: '6', punktNotat: 'Rolig', bolkId: '', punktRoller: String(A.lyd) });
    const p1 = await punkt(c1);
    sjekk('endre toneart, varighet og notat: lagret; bolken og rollene fra skjemaet leses ikke', [p1.toneart, p1.varighet, p1.notat, p1.forelder, await rollerPa(c1)], ['A', 6, 'Rolig', lov, []]);
    await L.post(R + '/flytt', { csrf: cs, punktId: String(ny ? ny.id : 0), retning: 'opp' });
    sjekk('flytt opp: innenfor bolken', (await plan()).slice(2, 5), ['Store Gud', 'Amazing Grace', 'Bønn']);
    r = await L.post(R + '/sorter', { csrf: cs, rekkefolge: `${c2},${ny ? ny.id : 0},${c1}` });
    let svar = null;
    try { svar = JSON.parse(r.tekst); } catch { /* ikke JSON */ }
    sjekk('dra-og-slipp: ny rekkefølge i bolken, med klokkeslettene i svaret', [(await plan()).slice(2, 5), svar && svar.ok, svar && Array.isArray(svar.ider) && svar.ider.length, svar && svar.tider && svar.tider.starter[svar.ider.indexOf(tale)]],
        [['Bønn', 'Amazing Grace', 'Store Gud'], true, 8, '11:15']);
    // En gammel fane som ikke kjenner alle punktene i bolken, eller sender samme punkt to ganger: 400, og ingenting flyttes.
    const forGammel = await plan();
    const gammelFane = await L.post(R + '/sorter', { csrf: cs, rekkefolge: `${c1},${c2}` });
    const dobbel = await L.post(R + '/sorter', { csrf: cs, rekkefolge: `${c1},${c1},${c2}` });
    sjekk('dra-og-slipp fra en gammel fane uten alle punktene, eller med samme punkt to ganger: 400, og rekkefølgen står',
        [gammelFane.status, dobbel.status, await plan()], [400, 400, forGammel]);
    await L.post(R + '/slett', { csrf: cs, punktId: String(c2) });
    sjekk('slett: punktet er borte, resten står', [await punkt(c2), (await plan()).slice(2, 4)], [null, ['Amazing Grace', 'Store Gud']]);
    sjekk('aktivitetsloggen: én linje per endring', (await loggTall()) - logg0, 5);

    const for0 = await tilstand(A);
    const forsok = [
        [R + '/oppdater', { punktId: String(n1), tittel: 'Kapret', type: 'annet' }],
        [R + '/oppdater', { punktId: String(tale), tittel: 'Kapret', type: 'annet' }],
        [R + '/oppdater', { punktId: String(lov), tittel: 'Kapret', type: 'bolk', varighetMin: '30' }],
        [R + '/oppdater', { punktId: String(c1), tittel: 'Store Gud', type: 'bolk' }],
        [R + '/legg-til', { tittel: 'Ny bolk', type: 'bolk' }],
        [R + '/slett', { punktId: String(lov) }],
        [R + '/slett', { punktId: String(tale) }],
        [R + '/flytt', { punktId: String(lov), retning: 'ned' }],
        [R + '/flytt', { punktId: String(tale), retning: 'opp' }],
        [R + '/sorter', { rekkefolge: `${c1},${tale}` }],
        [R + '/sorter', { rekkefolge: `${lov},${c1},${ny ? ny.id : 0}` }],
        [`${A.B}/mote/${mb}/bolk/${natt}/legg-til`, { tittel: 'Kapret', type: 'annet' }],
        [`${A.B}/mote/${mb}/bolk/${annen}/legg-til`, { tittel: 'Kapret', type: 'annet' }],
        [`${A.B}/mote/${mAnnet}/bolk/${lov}/legg-til`, { tittel: 'Kapret', type: 'annet' }],
        [`${A.B}/mote/${mb}/bolk/${c1}/legg-til`, { tittel: 'Kapret', type: 'annet' }],
        [`${A.B}/mote/${bMote}/bolk/${bBolk}/legg-til`, { tittel: 'Kapret', type: 'annet' }],
    ];
    const slapp = [];
    for (const [url, felter] of forsok) {
        await L.post(url, { ...felter, csrf: cs });
        if ((await tilstand(A)) !== for0) slapp.push(`${url.replace(A.B, '')} ${JSON.stringify(felter)}`);
    }
    sjekk('Lovsang: et punkt i en annen bolk eller utenfor, bolken selv, typen «bolk», en vanlig bolk, et annet møte, et punkt som bolk og en annen organisasjon: ingenting endres', slapp, []);
    sjekk('...og ingenting i den andre organisasjonen', (await pool.query('SELECT COUNT(*) AS n FROM kjoreplan_items WHERE meeting_id = ?', [bMote]))[0][0].n, 1);

    const lenke = `/mote/${mb}/bolk/${lov}"`;
    const visning = async (okt) => (await okt.hent(`${A.B}/mote/${mb}`)).tekst;
    sjekk('«Velg sanger» på møtesiden for Lovsang og planleggeren, ikke på en vanlig bolk eller for et medlem; og på kjøreplanens side',
        [(await visning(L)).includes(lenke), (await visning(L)).includes(`/bolk/${natt}"`), (await visning(okter.medlem)).includes('/bolk/'),
            (await visning(okter.admin)).includes(lenke), (await okter.admin.hent(`${A.B}/mote/${mb}/kjoreplan`)).tekst.includes(lenke)],
        [true, false, false, true, true]);

    // @omtaler varsler som i kjøreplanen, men ikke mens planen er et utkast.
    const varsler = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM varsler WHERE user_id = ?', [A.medlem]))[0][0].n);
    let v0 = await varsler();
    await L.post(R + '/legg-til', { csrf: cs, tittel: 'Takk', type: 'annet', punktNotat: 'Spør @Medlem' });
    const varsletPublisert = (await varsler()) - v0;
    await pool.query('UPDATE meetings SET plan_publisert = 0 WHERE id = ?', [mb]);
    v0 = await varsler();
    r = await L.post(R + '/legg-til', { csrf: cs, tittel: 'Utkast', type: 'annet', punktNotat: 'Spør @Medlem' });
    sjekk('@omtale: varsler når planen er publisert, ikke når den er et utkast (og Lovsang fyller bolken i utkastet)',
        [varsletPublisert, (await varsler()) - v0, (await plan()).includes('Utkast'), await status(L, R)], [1, 0, true, 200]);
    await pool.query('UPDATE meetings SET plan_publisert = 1 WHERE id = ?', [mb]);

    // Forsiden (v1.106): lovsangsbolkene de neste fire ukene, bare for den med Lovsang.
    {
        const { iDag } = require('../src/helpers');
        const om = (d) => new Date(Date.parse(`${iDag()}T12:00:00Z`) + d * 86400000).toISOString().slice(0, 10);
        const fylt = await meetingsRepo.opprett(A.tenantId, { dato: om(3), tid: '11:00', tittel: 'Forsidemøtet', notat: '' });
        const fyltBolk = await lp(fylt, { tittel: 'Lovsang', type: 'bolk', varighetMin: 15, lovsangFyller: true });
        await lp(fylt, { tittel: 'Sang A', type: 'annet', bolkId: fyltBolk, varighetMin: 5 });
        await lp(fylt, { tittel: 'Sang B', type: 'annet', bolkId: fyltBolk, varighetMin: 7 });
        await lp(fylt, { tittel: 'Vanlig bolk', type: 'bolk', varighetMin: 10 });
        const tomt = await meetingsRepo.opprett(A.tenantId, { dato: om(10), tid: '18:00', tittel: 'Kveldsmøtet', notat: '' });
        const tomBolk = await lp(tomt, { tittel: 'Lovsang kveld', type: 'bolk', varighetMin: 20, lovsangFyller: true });
        await pool.query('UPDATE meetings SET plan_publisert = 0 WHERE id = ?', [tomt]);
        const langt = await meetingsRepo.opprett(A.tenantId, { dato: om(40), tid: '11:00', tittel: 'Langt fram', notat: '' });
        await lp(langt, { tittel: 'Lovsang langt', type: 'bolk', lovsangFyller: true });
        const avlyst = await meetingsRepo.opprett(A.tenantId, { dato: om(5), tid: '11:00', tittel: 'Avlyst møte', notat: '' });
        await lp(avlyst, { tittel: 'Lovsang avlyst', type: 'bolk', lovsangFyller: true });
        await pool.query('UPDATE meetings SET kalender_avlyst = 1 WHERE id = ?', [avlyst]);
        const bNaer = await meetingsRepo.opprett(Bo.tenantId, { dato: om(3), tid: '11:00', tittel: 'B-møtet', notat: '' });
        await lp(bNaer, { tittel: 'Lovsang B', type: 'bolk', lovsangFyller: true }, Bo.tenantId);
        const forside = (await L.hent(`${A.B}/`)).tekst;
        const kort = (forside.match(/<section class="kort lovsang-forside"[\s\S]*?<\/section>/) || [''])[0];
        sjekk('forsiden for Lovsang: lovsangsbolkene de neste fire ukene med lenke, «12 av 15 min» og «Ikke fylt», også i et utkast', [
            kort.includes(`/mote/${fylt}/bolk/${fyltBolk}`), kort.includes(`/mote/${tomt}/bolk/${tomBolk}`),
            kort.includes(nb['red.bolkBudsjett'].replace('{brukt}', '12').replace('{n}', '15')), kort.includes(nb['bolk.ikkeFylt']),
            kort.indexOf('Forsidemøtet') !== -1 && kort.indexOf('Forsidemøtet') < kort.indexOf('Kveldsmøtet'),
            ['Vanlig bolk', 'Langt fram', 'Avlyst møte', 'B-møtet', 'Bolkmøte'].filter((x) => kort.includes(x)),
        ], [true, true, true, true, true, []]);
        sjekk('et medlem og admin uten Lovsang ser ikke lista',
            [(await okter.medlem.hent(`${A.B}/`)).tekst.includes('lovsang-forside'), (await okter.admin.hent(`${A.B}/`)).tekst.includes('lovsang-forside')], [false, false]);
    }

    // Review Focus 4: tilgangen tas bort mens siden er åpen.
    await L.hent(R);
    await usersRepo.settEkstraTilganger(A.tenantId, A.lovsang, []);
    const for1 = await tilstand(A);
    await L.post(R + '/legg-til', { csrf: cs, tittel: 'Etterpå', type: 'annet' });
    sjekk('Lovsang tatt bort mens siden er åpen: neste skjema avvises og endrer ingenting, og siden gir 404', [(await tilstand(A)) === for1, await status(L, R)], [true, 404]);
    await usersRepo.settEkstraTilganger(A.tenantId, A.lovsang, ['lovsang']);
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
        // Gjestene (v1.109).
        { sti: '/gjest-navn', felter: { id: A.gjest, navn: 'Gerd Omdøpt' } },
        { sti: '/gjest-inviter', felter: { id: A.gjest, epost: `gerd@${A.slug}.local` } },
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
    await okter.admin.post(`${O}/moduler`, { csrf: csrf.admin, modul: ['kjoreplan', 'bemanning', 'sanger', 'besok', 'mat', 'sondagsskole', 'chat', 'intercom', 'integrasjoner'] });
    sjekk('funksjoner: det som ikke er krysset av, er av på organisasjonsnivå', (await pool.query("SELECT modul FROM tenant_moduler_av WHERE tenant_id = ? AND niva = 'org'", [A.tenantId]))[0].map((x) => x.modul), ['design']);
    await okter.admin.post(`${O}/moduler`, { csrf: csrf.admin, modul: ['kjoreplan', 'bemanning', 'sanger', 'besok', 'mat', 'sondagsskole', 'chat', 'design', 'intercom', 'integrasjoner'] });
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
        { sti: '/notat', felter: { punktId: String(A.velkommen), notat: 'Husk mikrofon', delSkjema: '2', del: '1', delRolle: String(A.lyd), delAlle: '1' }, avvist: [], far: 'medlem' },
        { sti: '/mote-notat', felter: { notat: 'Kom tidlig' }, avvist: [], far: 'medlem' },
        // Notater uten nett (v1.107): JSON, med teksten enheten startet fra.
        { sti: '/notat/synk', felter: { punktId: String(A.velkommen), fra: '', tekst: 'Uten nett', skrevet: '0' }, avvist: [], far: 'medlem' },
        { sti: '/svar', felter: { roleId: String(A.lyd), svar: 'bekreftet' }, avvist: ['fri', 'kokk'], far: 'medlem' },
    ];
    sjekk('den som ikke skal få, ikke innlogget og uten eller med feil CSRF: ingen endring',
        await avvisningsloype(basis, A, moteRuter, okter, csrf, M), []);
    const jsonUten = [];
    for (const sti of [`/punkt/${A.sangPunkt}/min-toneart`, `/punkt/${A.velkommen}/stand-side`, `/punkt/${A.velkommen}/vedlegg/${A.fil}/merknad`, '/notat/synk']) {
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
        const medNotat = (await okter.medlem.hent(FM)).tekst;
        sjekk('...og når det står noe der, står teksten i punktet og skjemaet bak «Endre notatet» (v1.96.1)',
            [medNotat.includes('<p class="mitt-notat-tekst">Husk kabel</p>'), medNotat.includes('<details class="punkt-notat punkt-notat-endre">')], [true, true]);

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

    await kjorBolk(basis, A, Bo, okter, csrf);
    // Før kjorFlere: den slutter med skjemaene som sletter og deaktiverer personer.
    await kjorUtenNett(basis, A, Bo, okter, csrf);
    await kjorFlere(basis, A, Bo, okter, csrf);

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
