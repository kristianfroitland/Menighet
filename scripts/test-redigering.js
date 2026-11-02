/**
 * Møteredigeringen og sangbiblioteket over HTTP (v1.62).
 *
 * `src/routes/mote.js` (19 ruter) og `src/routes/adminSanger.js` (16) hadde ingen
 * automatiske tester: test-crawl åpner sidene, men ingen sendte skjemaene. Denne pakken
 * sender HVERT skjema som admin/ansatt/møteleder/medlem og sjekker
 *  - virkningen i databasen (og på disken, for filer),
 *  - at medlem, ikke innlogget og manglende CSRF ikke endrer noe,
 *  - at id-er fra et annet møte eller en annen organisasjon ikke treffer noe,
 *  - at rare verdier gir et avslag, ikke en 500.
 *
 * Kjøres med: npm run test-redigering
 *
 * Starter sin egen server (UPLOADS_MAKS_MB=1, så «for stor fil» er billig), med egne
 * organisasjoner `zz-red-`. Alt kaskaderer fra `tenants`; filene ligger i
 * uploads/<organisasjon>/ og ryddes bare for testens egne organisasjoner.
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
const sangerRepo = require('../src/repos/sanger');
const arrRepo = require('../src/repos/arrangementer');
const malerRepo = require('../src/repos/kjoreplanMaler');
const vedleggRepo = require('../src/repos/kjoreplanVedlegg');
const utilgjengelighetRepo = require('../src/repos/utilgjengelighet');
const vedlegg = require('../src/vedlegg');
const { tilCsv } = require('../src/eksport');
const { punktTider } = require('../src/helpers');
const nbTekst = require('../locales/nb.json');
const enTekst = require('../locales/en.json');
const { lagTeller, lagOkt, csrfFra, startServer, pdfLinjer, lagPng, JPEG } = require('./testhjelp');
const planbilder = require('../src/planbilder');
const sokRepo = require('../src/repos/sok');
const { TYPER: EKSPORT } = require('../src/eksport');
const { lesTilganger, alleTilganger } = require('../src/tilganger');
const { ovelseOverlapp } = require('../src/helpers');
const zlib = require('zlib');

const PREFIKS = 'zz-red-';
const PASSORD = 'Testpassord123!';
const { sjekk, sjekkSant, overskrift, feil, oppsummer } = (() => {
    const t = lagTeller();
    return { sjekk: t.sjekk.bind(t), sjekkSant: t.sjekkSant.bind(t), overskrift: t.overskrift, feil: t.feil, oppsummer: t.oppsummer };
})();

const PDF = Buffer.from('%PDF-1.4\n% test\n');

async function ryddBort() {
    const [rader] = await pool.query('SELECT id FROM tenants WHERE slug LIKE ?', [PREFIKS + '%']);
    for (const r of rader) {
        await pool.query('DELETE FROM feillogg WHERE siste_tenant_id = ?', [r.id]);
        await pool.query('DELETE FROM tenants WHERE id = ?', [r.id]);
        // Bare mappene til testens egne organisasjoner (id-en kommer fra spørringen over).
        if (Number.isInteger(r.id) && r.id > 0) fs.rmSync(path.join(vedlegg.LAGRINGSROT, String(r.id)), { recursive: true, force: true });
    }
    await pool.query('DELETE FROM feillogg WHERE sti LIKE ?', [`/t/${PREFIKS}%`]);
    // Testpersonenes kontoer (v1.64), nå uten rader: bare ved id, og bare de uten rader.
    const [kontoer] = await pool.query('SELECT id FROM kontoer WHERE epost LIKE ?', [`%${PREFIKS}%`]);
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
    return rader.length;
}

/** En fil på et punkt eller en sang, lagt rett inn (som om den var lastet opp). */
async function leggFil(tenantId, { punktId = null, sangId = null, navn = 'noter.pdf' }) {
    const fil = { originalname: navn, buffer: PDF };
    const lagret = sangId ? await vedlegg.lagreForSang(tenantId, sangId, fil) : await vedlegg.lagre(tenantId, punktId, fil);
    const data = { type: 'node', etikett: '', opprinneligNavn: navn, lagretFilnavn: lagret, mimetype: 'application/pdf', storrelseBytes: PDF.length, lastetOppAv: null };
    const id = sangId ? await vedleggRepo.opprettForSang(tenantId, sangId, data) : await vedleggRepo.opprett(tenantId, punktId, data);
    const [[rad]] = await pool.query('SELECT id FROM kjoreplan_vedlegg WHERE lagret_filnavn = ?', [lagret]);
    return { id: (id && id.id) || id || rad.id, lagret, sti: sangId ? vedlegg.stiTilSang(tenantId, sangId, lagret) : vedlegg.stiTil(tenantId, punktId, lagret) };
}

async function punkterI(moteId) {
    const [r] = await pool.query(
        'SELECT id, tittel, type, sang_id, arrangement_id, toneart, tempo_bpm, taktart, varighet_min, rekkefolge FROM kjoreplan_items WHERE meeting_id = ? ORDER BY rekkefolge, id',
        [moteId]
    );
    return r;
}

async function lagOrganisasjon(navn) {
    const slug = PREFIKS + navn + '-' + Math.random().toString(36).slice(2, 8);
    const tenantId = await tenantsRepo.opprett({ slug, navn: 'Redigeringstest ' + navn, kalenderDomene: 'test.local', opprettetAv: null });
    const hash = bcrypt.hashSync(PASSORD, 4);
    const bruker = async (nokkel, visNavn, rolle) => {
        const u = await usersRepo.opprettInvitasjon(tenantId, { navn: visNavn, epost: `${nokkel}@${slug}.local`, rolle });
        await usersRepo.settPassordOgAktiver(u.id, hash);
        return u.id;
    };
    const o = { tenantId, slug, B: `/t/${slug}` };
    o.admin = await bruker('admin', 'Admin', 'admin');
    o.ansatt = await bruker('ansatt', 'Ansatt', 'ansatt');
    o.moteleder = await bruker('moteleder', 'Møteleder', 'moteleder');
    o.medlem = await bruker('medlem', 'Medlem', 'member');
    o.fri = await bruker('fri', 'Frida Fri', 'member');
    o.borte = await bruker('borte', 'Bjørn Borte', 'member');
    await staffingRepo.opprett(tenantId, 'Lyd');
    await staffingRepo.opprett(tenantId, 'Lys');
    const roller = await staffingRepo.hentAlle(tenantId);
    o.lyd = roller.find((r) => r.navn === 'Lyd').id;
    o.lys = roller.find((r) => r.navn === 'Lys').id;
    o.m1 = await meetingsRepo.opprett(tenantId, { dato: '2099-03-01', tid: '11:00', tittel: 'Gudstjeneste', notat: '' });
    o.m2 = await meetingsRepo.opprett(tenantId, { dato: '2099-03-08', tid: '18:00', tittel: 'Kveldsmøte', notat: '' });
    // Hele mars: møte 1 flyttes til 15. mars underveis, og «borte» skal fortsatt være borte da.
    await utilgjengelighetRepo.leggTil(tenantId, o.borte, { datoFra: '2099-03-01', datoTil: '2099-03-31', notat: '' });
    o.s1 = await sangerRepo.opprett(tenantId, { tittel: 'Amazing Grace', artist: 'John Newton', standardToneart: 'G', chordproTekst: '[G]Amazing grace' }, null);
    o.s2 = await sangerRepo.opprett(tenantId, { tittel: 'Blest Be the Tie', artist: 'John Fawcett', standardToneart: 'F' }, null);
    o.arr1 = await arrRepo.opprett(tenantId, o.s1, { navn: 'Kort' });
    o.arr2 = await arrRepo.opprett(tenantId, o.s2, { navn: 'Vanlig' });
    for (const [mote, punkter] of [
        [o.m1, [{ tittel: 'Åpning', type: 'annet' }, { tittel: 'Kunngjøringer', type: 'annonsering' }]],
        [o.m2, [{ tittel: 'Velkommen', type: 'annet' }, { tittel: 'Amazing Grace', type: 'sang', sangId: o.s1, toneart: '' }, { tittel: 'Preken', type: 'tale' }]],
    ]) {
        for (const p of punkter) await meetingsRepo.leggTilPunkt(tenantId, mote, p);
    }
    o.m1Punkter = (await punkterI(o.m1)).map((p) => p.id);
    o.m2Punkter = (await punkterI(o.m2)).map((p) => p.id);
    o.malId = await malerRepo.opprettMedPunkter(tenantId, { navn: 'Fast mal', notat: '' }, [{ tittel: 'Fra malen', type: 'annet' }]);
    return o;
}

async function loggInn(basis, org, nokkel) {
    const okt = lagOkt(basis);
    const r = await okt.post(org.B + '/logg-inn', { epost: `${nokkel}@${org.slug}.local`, passord: PASSORD });
    if (r.status !== 302) throw new Error(`innlogging som ${nokkel} feilet (${r.status})`);
    return okt;
}

async function kjor(basis, A, Bo) {
    const okter = {};
    for (const n of ['admin', 'ansatt', 'moteleder', 'medlem']) okter[n] = await loggInn(basis, A, n);
    const admin = okter.admin;
    const M = (id) => `${A.B}/mote/${id}`;
    const csrf = {};
    csrf.admin = csrfFra((await admin.hent(M(A.m1) + '/rediger')).tekst);
    csrf.ansatt = csrfFra((await okter.ansatt.hent(M(A.m1) + '/rediger')).tekst);
    csrf.moteleder = csrfFra((await okter.moteleder.hent(M(A.m1) + '/rediger')).tekst);
    csrf.medlem = csrfFra((await okter.medlem.hent(A.B + '/min-konto')).tekst);
    if (!csrf.admin || !csrf.medlem || !csrf.moteleder) throw new Error('fant ikke csrf-tokenet');

    // Fil på et punkt i møte 1 (til tilgangstestene) og i møte 2 (til slett-punkt-testen).
    const filM1 = await leggFil(A.tenantId, { punktId: A.m1Punkter[0] });
    const filM2 = await leggFil(A.tenantId, { punktId: A.m2Punkter[0], navn: 'velkommen.pdf' });
    const filB = await leggFil(Bo.tenantId, { punktId: Bo.m1Punkter[0] });

    /** Alt i organisasjon A som et skjema i møteredigeringen kan endre, som én tekst. */
    async function tilstandMoter() {
        const [m] = await pool.query('SELECT id, dato, tid, tittel, notat, aktivt_punkt_id, ovelse_dato, ovelse_tid, plan_toppbilde, plan_logo FROM meetings WHERE tenant_id = ? ORDER BY id', [A.tenantId]);
        const [p] = await pool.query(
            `SELECT k.id, k.meeting_id, k.tittel, k.type, k.sang_id, k.arrangement_id, k.toneart, k.rekkefolge, k.er_ovelse
               FROM kjoreplan_items k JOIN meetings m ON m.id = k.meeting_id WHERE m.tenant_id = ? ORDER BY k.id`, [A.tenantId]);
        const [t] = await pool.query('SELECT t.meeting_id, t.role_id, t.user_id FROM tildelinger t JOIN meetings m ON m.id = t.meeting_id WHERE m.tenant_id = ? ORDER BY t.id', [A.tenantId]);
        const [v] = await pool.query('SELECT id, kjoreplan_item_id, sang_id, rekkefolge FROM kjoreplan_vedlegg WHERE tenant_id = ? ORDER BY id', [A.tenantId]);
        const [r] = await pool.query('SELECT k.kjoreplan_item_id, k.role_id FROM kjoreplan_item_roller k JOIN staffing_roles s ON s.id = k.role_id WHERE s.tenant_id = ? ORDER BY 1, 2', [A.tenantId]);
        const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM kjoreplan_maler WHERE tenant_id = ?', [A.tenantId]);
        return JSON.stringify({ m, p, t, v, r, maler: Number(n), filM1: fs.existsSync(filM1.sti) });
    }

    // ---------------------------------------------------------------
    overskrift('Møteredigering: hvem som får, og CSRF');
    // ---------------------------------------------------------------
    const [p1, p2] = A.m1Punkter;
    const moteRuter = [
        ['/oppdater-detaljer', { dato: '2099-04-01', tid: '12:00', tittel: 'Endret', notat: 'x' }],
        ['/oppdater-bemanning', { [`rolle_${A.lyd}_personer`]: A.fri }],
        ['/foresla-bemanning', {}],
        ['/legg-til-punkt', { tittel: 'Nytt', type: 'annet' }],
        ['/importer-mal', { malId: A.malId }],
        ['/kopier-fra-mote', { kildeMoteId: A.m2 }],
        ['/lagre-som-mal', { malNavn: 'Ny mal' }],
        ['/sorter-punkter', { rekkefolge: `${p2},${p1}` }],
        ['/oppdater-punkt', { punktId: p1, tittel: 'Endret punkt', type: 'annet' }],
        [`/punkt/${p1}/vedlegg`, { vedleggType: 'node' }],
        [`/punkt/${p1}/vedlegg/${filM1.id}/slett`, {}],
        [`/punkt/${p1}/vedlegg/sorter`, { rekkefolge: String(filM1.id) }],
        ['/slett-punkt', { punktId: p1 }],
        ['/flytt-punkt', { punktId: p2, retning: 'opp' }],
        ['/styring/handling', { handling: 'neste' }],
        ['/ovelse', { ovelseDato: '2099-02-28', ovelseTid: '18:00' }],
        ['/ovelse/fjern', {}],
        ['/planbilde/logo', {}],
        ['/planbilde/logo/fjern', {}],
    ];
    // Øvelse og bilde på møtet under løkka: uten dem kunne ikke «fjern» endret noe, og testen ikke feilet.
    await meetingsRepo.settOvelse(A.tenantId, A.m1, { dato: '2099-03-01', tid: '09:00' });
    await meetingsRepo.leggTilPunkt(A.tenantId, A.m1, { tittel: 'Lydsjekk', type: 'annet', varighetMin: 20, erOvelse: true });
    await meetingsRepo.settPlanbilde(A.tenantId, A.m1, 'logo', 'finnes-ikke.png');
    const for0 = await tilstandMoter();
    const medlemSlapp = [];
    const utenInnloggingSlapp = [];
    const utenCsrfSlapp = [];
    const feilCsrfSlapp = [];
    const anonym = lagOkt(basis);
    for (const [sti, felter] of moteRuter) {
        const r1 = await okter.medlem.post(M(A.m1) + sti, { ...felter, csrf: csrf.medlem });
        if (r1.status !== 403 || (await tilstandMoter()) !== for0) medlemSlapp.push(sti);
        const r2 = await anonym.post(M(A.m1) + sti, felter);
        if (r2.status !== 302 || !(r2.sted || '').endsWith('/logg-inn') || (await tilstandMoter()) !== for0) utenInnloggingSlapp.push(sti);
        await admin.post(M(A.m1) + sti, felter);
        if ((await tilstandMoter()) !== for0) utenCsrfSlapp.push(sti);
        await admin.post(M(A.m1) + sti, { ...felter, csrf: 'a'.repeat(64) });
        if ((await tilstandMoter()) !== for0) feilCsrfSlapp.push(sti);
    }
    sjekk('et medlem får 403 på hvert skjema, og ingenting endres', medlemSlapp, []);
    sjekk('uten innlogging: til innloggingen, og ingenting endres', utenInnloggingSlapp, []);
    sjekk('admin uten CSRF-token: ingenting endres', utenCsrfSlapp, []);
    sjekk('admin med feil CSRF-token: ingenting endres', feilCsrfSlapp, []);
    await meetingsRepo.fjernOvelse(A.tenantId, A.m1);
    await meetingsRepo.settPlanbilde(A.tenantId, A.m1, 'logo', null);

    // ---------------------------------------------------------------
    overskrift('Detaljer: dato, tid, tittel');
    // ---------------------------------------------------------------
    const moteRad = async (id) => (await pool.query('SELECT dato, tid, tittel, notat FROM meetings WHERE id = ?', [id]))[0][0];
    let r = await admin.post(M(A.m1) + '/oppdater-detaljer', { csrf: csrf.admin, dato: '2099-03-15', tid: '18:30', tittel: 'Fest <b>søndag</b>', notat: 'Ta med kake' });
    sjekk('lagres, og man sendes tilbake til redigeringen', [r.status, r.sted, await moteRad(A.m1)],
        [302, M(A.m1) + '/rediger', { dato: '2099-03-15', tid: '18:30:00', tittel: 'Fest <b>søndag</b>', notat: 'Ta med kake' }]);
    const [[flyttet]] = await pool.query("SELECT COUNT(*) AS n FROM aktivitetslogg WHERE tenant_id = ? AND handling = 'mote.flyttet'", [A.tenantId]);
    sjekk('en ny dato logges som «flyttet» i aktivitetsloggen', Number(flyttet.n), 1);
    const side = (await admin.hent(M(A.m1) + '/rediger')).tekst;
    sjekk('tittelen skrives ut som tekst, ikke HTML', [side.includes('Fest &lt;b&gt;søndag&lt;/b&gt;'), side.includes('Fest <b>søndag</b>')], [true, false]);
    const ugyldige = [];
    for (const felter of [{ dato: 'tull' }, { dato: '2099-02-30' }, { dato: '99-03-15' }, { tid: '25:61' }, { tid: 'kl 11' }]) {
        r = await admin.post(M(A.m1) + '/oppdater-detaljer', { csrf: csrf.admin, dato: '2099-03-15', tid: '18:30', tittel: 'Fest <b>søndag</b>', notat: 'Ta med kake', ...felter });
        const naa = await moteRad(A.m1);
        if (r.status !== 302 || naa.dato !== '2099-03-15' || naa.tid !== '18:30:00') ugyldige.push({ ...felter, status: r.status });
    }
    sjekk('en ugyldig dato eller tid gir et avslag (ikke 500), og møtet er som før', ugyldige, []);
    const nbTekst = require('../locales/nb.json');
    r = await admin.post(M(A.m1) + '/oppdater-detaljer', { csrf: csrf.admin, dato: '2099-02-30', tid: '18:30', tittel: 'x' });
    const medFeil = (await admin.hent(r.sted.replace(basis, ''))).tekst;
    sjekk('...med en forklaring på siden', [r.sted.endsWith('detaljFeil=dato'), medFeil.includes(nbTekst['moter.feil_dato'])], [true, true]);
    const antallMoter = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM meetings WHERE tenant_id = ?', [A.tenantId]))[0][0].n);
    const moterFor = await antallMoter();
    const nyttUgyldig = [];
    for (const felter of [{ dato: 'tull', tid: '11:00' }, { dato: '2099-02-30', tid: '11:00' }, { dato: '2099-06-01', tid: '25:00' }]) {
        r = await admin.post(A.B + '/admin/nytt-mote', { csrf: csrf.admin, tittel: 'Nytt', gjentas: 'nei', ...felter });
        if (r.status !== 302 || !/seriefeil=(motedato|tid)/.test(r.sted || '')) nyttUgyldig.push({ ...felter, status: r.status, sted: r.sted });
    }
    sjekk('«Nytt møte» med ugyldig dato eller tid: avslag med forklaring, og ingen møter laget', [nyttUgyldig, await antallMoter()], [[], moterFor]);
    r = await admin.post(A.B + '/admin/nytt-mote', { csrf: csrf.admin, tittel: 'Gyldig', gjentas: 'nei', dato: '2099-06-01', tid: '11:00' });
    sjekk('...og et gyldig møte lages som før', await antallMoter(), moterFor + 1);
    r = await okter.moteleder.post(M(A.m1) + '/oppdater-detaljer', { csrf: csrf.moteleder, dato: '2099-03-15', tid: '18:30', tittel: 'Gudstjeneste', notat: '' });
    sjekk('møtelederen får endre et møte', [r.status, (await moteRad(A.m1)).tittel], [302, 'Gudstjeneste']);
    const bForan = await moteRad(Bo.m1);
    r = await admin.post(M(Bo.m1) + '/oppdater-detaljer', { csrf: csrf.admin, dato: '2099-05-05', tid: '10:00', tittel: 'Kapret', notat: '' });
    sjekk('et møte i en annen organisasjon: tilbake til møtelista, og det møtet røres ikke',
        [r.status, r.sted, await moteRad(Bo.m1)], [302, A.B + '/admin', bForan]);
    sjekk('...og redigeringssiden for det gir 404', (await admin.hent(M(Bo.m1) + '/rediger')).status, 404);

    // ---------------------------------------------------------------
    overskrift('Bemanning');
    // ---------------------------------------------------------------
    const tildelinger = async (id) => (await pool.query('SELECT role_id, user_id FROM tildelinger WHERE meeting_id = ? ORDER BY role_id, user_id', [id]))[0]
        .map((t) => [t.role_id, t.user_id]);
    r = await admin.post(M(A.m1) + '/oppdater-bemanning', new URLSearchParams([
        ['csrf', csrf.admin],
        [`rolle_${A.lyd}_personer`, String(A.fri)],
        [`rolle_${A.lyd}_personer`, String(Bo.admin)],
        [`rolle_${A.lyd}_personer`, '999999999'],
        [`rolle_${A.lys}_personer`, String(A.borte)],
        [`rolle_${Bo.lyd}_personer`, String(A.medlem)],
    ]));
    sjekk('bare egne personer på egne roller; den som er borte den dagen, settes ikke opp og telles',
        [await tildelinger(A.m1), /varselOversett=1/.test(r.sted || '')], [[[A.lyd, A.fri]], true]);
    r = await admin.post(M(A.m1) + '/oppdater-bemanning', new URLSearchParams([
        ['csrf', csrf.admin], [`rolle_${A.lyd}_personer`, String(A.fri)], [`rolle_${A.lys}_personer`, String(A.fri)],
    ]));
    sjekk('samme person på to roller er lov, men sies fra om', [await tildelinger(A.m1), /varselDobbel=1/.test(r.sted || '')],
        [[[A.lyd, A.fri], [A.lys, A.fri]].sort((x, y) => x[0] - y[0]), true]);
    r = await admin.post(M(A.m1) + '/foresla-bemanning', { csrf: csrf.admin });
    let json = null;
    try { json = JSON.parse(r.tekst); } catch { /* ikke JSON */ }
    sjekk('forslaget svarer med JSON og lagrer ingenting', [r.status, json && json.ok, (await tildelinger(A.m1)).length], [200, true, 2]);

    // ---------------------------------------------------------------
    overskrift('Kjøreplan: legge til og endre punkter');
    // ---------------------------------------------------------------
    const leggTil = (felter) => admin.post(M(A.m1) + '/legg-til-punkt', { csrf: csrf.admin, type: 'annet', ...felter });
    const sist = async () => (await punkterI(A.m1)).at(-1);
    await leggTil({ tittel: 'Amazing Grace', type: 'sang', sangId: A.s1, arrangementId: A.arr1, toneart: '', tempoBpm: '500', taktart: '3/4', varighetMin: '4' });
    let punkt = await sist();
    sjekk('en sang fra biblioteket: koblet, arver tonearten (NULL), tempo over 400 avvises',
        [punkt.tittel, punkt.sang_id, punkt.arrangement_id, punkt.toneart, punkt.tempo_bpm, punkt.taktart, punkt.varighet_min],
        ['Amazing Grace', A.s1, A.arr1, null, null, '3/4', 4]);
    await leggTil({ tittel: 'Fremmed sang', type: 'sang', sangId: Bo.s1, arrangementId: Bo.arr1 });
    punkt = await sist();
    sjekk('en sang fra en annen organisasjon kobles ikke', [punkt.tittel, punkt.sang_id, punkt.arrangement_id], ['Fremmed sang', null, null]);
    await leggTil({ tittel: 'Feil arrangement', type: 'sang', sangId: A.s1, arrangementId: A.arr2 });
    punkt = await sist();
    sjekk('et arrangement som hører til en annen sang, kobles ikke', [punkt.sang_id, punkt.arrangement_id], [A.s1, null]);
    const antallFor = (await punkterI(A.m1)).length;
    r = await leggTil({ tittel: 'Ukjent type', type: 'tull' });
    punkt = await sist();
    sjekk('en ukjent type blir «annet» (ikke 500)', [r.status, punkt.tittel, punkt.type], [302, 'Ukjent type', 'annet']);
    await leggTil({ tittel: '   ' });
    sjekk('uten tittel legges ingenting til', (await punkterI(A.m1)).length, antallFor + 1);

    const rolleRader = async (id) => (await pool.query('SELECT role_id FROM kjoreplan_item_roller WHERE kjoreplan_item_id = ? ORDER BY role_id', [id]))[0].map((x) => x.role_id);
    r = await admin.post(M(A.m1) + '/oppdater-punkt', new URLSearchParams([
        ['csrf', csrf.admin], ['punktId', String(p1)], ['tittel', 'Åpning og bønn'], ['type', 'bonn'], ['toneart', 'A'],
        ['punktRoller', String(A.lyd)], ['punktRoller', String(Bo.lyd)],
    ]));
    punkt = (await punkterI(A.m1)).find((p) => p.id === p1);
    sjekk('et punkt endres; rollemerkingen tar bare organisasjonens egne roller',
        [punkt.tittel, punkt.type, punkt.toneart, await rolleRader(p1)], ['Åpning og bønn', 'bonn', 'A', [A.lyd]]);
    await admin.post(M(A.m1) + '/oppdater-punkt', { csrf: csrf.admin, punktId: p1, tittel: 'Åpning og bønn', type: 'tull' });
    sjekk('...og en ukjent type blir «annet» også her', (await punkterI(A.m1)).find((p) => p.id === p1).type, 'annet');
    const m2For = JSON.stringify(await punkterI(A.m2));
    await admin.post(M(A.m1) + '/oppdater-punkt', { csrf: csrf.admin, punktId: A.m2Punkter[0], tittel: 'Kapret', type: 'annet' });
    sjekk('et punkt i et annet møte kan ikke endres herfra', JSON.stringify(await punkterI(A.m2)), m2For);

    const rekkefolge = async () => (await punkterI(A.m1)).map((p) => p.id);
    const omvendt = (await rekkefolge()).reverse();
    r = await admin.post(M(A.m1) + '/sorter-punkter', { csrf: csrf.admin, rekkefolge: [A.m2Punkter[1], ...omvendt].join(',') });
    sjekk('ny rekkefølge lagres (JSON), og et punkt fra et annet møte blandes ikke inn',
        [r.status, JSON.parse(r.tekst).ok, await rekkefolge(), JSON.stringify(await punkterI(A.m2))], [200, true, omvendt, m2For]);
    r = await admin.post(M(A.m1) + '/sorter-punkter', { rekkefolge: omvendt.join(',') });
    sjekk('...uten CSRF: 403 som JSON', [r.status, r.tekst], [403, '{"ok":false}']);
    const [forste, andre] = await rekkefolge();
    await admin.post(M(A.m1) + '/flytt-punkt', { csrf: csrf.admin, punktId: andre, retning: 'opp' });
    const etterFlytt = await rekkefolge();
    await admin.post(M(A.m1) + '/flytt-punkt', { csrf: csrf.admin, punktId: etterFlytt[0], retning: 'opp' });
    sjekk('flytt opp bytter med punktet over; det øverste kan ikke flyttes lenger opp',
        [etterFlytt.slice(0, 2), (await rekkefolge()).slice(0, 2)], [[andre, forste], [andre, forste]]);

    // ---------------------------------------------------------------
    overskrift('Kjøreplan: maler, kopiering og sletting');
    // ---------------------------------------------------------------
    const maler = async () => (await pool.query('SELECT id, navn FROM kjoreplan_maler WHERE tenant_id = ? ORDER BY id', [A.tenantId]))[0];
    const malerFor = (await maler()).length;
    r = await admin.post(M(A.m2) + '/lagre-som-mal', { csrf: csrf.admin, malNavn: '   ' });
    sjekk('mal uten navn lagres ikke', (await maler()).length, malerFor);
    r = await admin.post(M(A.m2) + '/lagre-som-mal', { csrf: csrf.admin, malNavn: 'Søndag', malNotat: '' });
    const nyMal = (await maler()).at(-1);
    const [malPunkter] = await pool.query('SELECT tittel, sang_id, toneart FROM kjoreplan_mal_items WHERE mal_id = ? ORDER BY rekkefolge', [nyMal.id]);
    sjekk('kjøreplanen lagres som mal, og sangen arver fortsatt tonearten', [r.sted.endsWith('malLagret=1'), nyMal.navn, malPunkter],
        [true, 'Søndag', [{ tittel: 'Velkommen', sang_id: null, toneart: null }, { tittel: 'Amazing Grace', sang_id: A.s1, toneart: null }, { tittel: 'Preken', sang_id: null, toneart: null }]]);
    let antall = (await punkterI(A.m1)).length;
    r = await admin.post(M(A.m1) + '/importer-mal', { csrf: csrf.admin, malId: nyMal.id });
    sjekk('malen settes inn bakerst', [r.sted.endsWith('lagtTil=3'), (await punkterI(A.m1)).slice(-3).map((p) => p.tittel)],
        [true, ['Velkommen', 'Amazing Grace', 'Preken']]);
    antall += 3;
    await admin.post(M(A.m1) + '/importer-mal', { csrf: csrf.admin, malId: Bo.malId });
    sjekk('en mal fra en annen organisasjon settes ikke inn', (await punkterI(A.m1)).length, antall);
    r = await admin.post(M(A.m1) + '/kopier-fra-mote', { csrf: csrf.admin, kildeMoteId: A.m2 });
    const kopiert = (await punkterI(A.m1)).slice(-3);
    sjekk('kjøreplanen kopieres fra et annet møte, og en arvet toneart forblir arvet',
        [r.sted.endsWith('lagtTil=3'), kopiert.map((p) => [p.tittel, p.sang_id, p.toneart])],
        [true, [['Velkommen', null, null], ['Amazing Grace', A.s1, null], ['Preken', null, null]]]);
    antall += 3;
    await admin.post(M(A.m1) + '/kopier-fra-mote', { csrf: csrf.admin, kildeMoteId: Bo.m1 });
    await admin.post(M(A.m1) + '/kopier-fra-mote', { csrf: csrf.admin, kildeMoteId: A.m1 });
    sjekk('...men ikke fra en annen organisasjons møte, og ikke fra seg selv', (await punkterI(A.m1)).length, antall);

    await admin.post(M(A.m1) + '/slett-punkt', { csrf: csrf.admin, punktId: A.m2Punkter[0] });
    const [[m2Punkt]] = await pool.query('SELECT COUNT(*) AS n FROM kjoreplan_items WHERE id = ?', [A.m2Punkter[0]]);
    sjekk('et punkt i et annet møte slettes ikke herfra — og filen dets står på disken',
        [Number(m2Punkt.n), fs.existsSync(filM2.sti)], [1, true]);
    await admin.post(M(A.m1) + '/slett-punkt', { csrf: csrf.admin, punktId: p1 });
    const [[slettet]] = await pool.query('SELECT COUNT(*) AS n FROM kjoreplan_items WHERE id = ?', [p1]);
    sjekk('et punkt slettes, med vedleggsfilen på disken', [Number(slettet.n), fs.existsSync(filM1.sti)], [0, false]);

    // ---------------------------------------------------------------
    overskrift('Vedlegg på et kjøreplanpunkt');
    // ---------------------------------------------------------------
    const vedleggPaa = async (punktId) => (await pool.query(
        'SELECT id, opprinnelig_navn, mimetype, lagret_filnavn, rekkefolge FROM kjoreplan_vedlegg WHERE kjoreplan_item_id = ? ORDER BY rekkefolge, id', [punktId]))[0];
    const lastOpp = (punktId, navn, innhold, type = 'node', mime = 'application/pdf', mote = A.m1) => {
        const fd = new FormData();
        fd.append('csrf', csrf.admin);
        fd.append('vedleggType', type);
        fd.append('etikett', 'Noter');
        fd.append('fil', new Blob([innhold], { type: mime }), navn);
        return admin.post(`${M(mote)}/punkt/${punktId}/vedlegg`, fd);
    };
    r = await lastOpp(p2, 'Noter æøå.pdf', PDF);
    let filer = await vedleggPaa(p2);
    sjekk('en PDF lastes opp: norske tegn i navnet, typen fra endelsen, filen på disken',
        [r.status, filer.length, filer[0] && filer[0].opprinnelig_navn, filer[0] && filer[0].mimetype, !!filer[0] && fs.existsSync(vedlegg.stiTil(A.tenantId, p2, filer[0].lagret_filnavn))],
        [302, 1, 'Noter æøå.pdf', 'application/pdf', true]);
    const avvisninger = {};
    for (const [hva, navn, innhold, mime] of [
        ['filtype', 'virus.exe', Buffer.from('MZ'), 'application/octet-stream'],
        ['signatur', 'falsk.pdf', Buffer.from('ikke en pdf'), 'application/pdf'],
        ['stor', 'stor.pdf', Buffer.concat([PDF, Buffer.alloc(1100 * 1024)]), 'application/pdf'],
    ]) {
        const svar = await lastOpp(p2, navn, innhold, 'node', mime);
        avvisninger[hva] = { kode: new URL(svar.sted || '/', basis).searchParams.get('vedleggFeil'), antall: (await vedleggPaa(p2)).length };
    }
    sjekk('feil filtype, forkledd fil og for stor fil avvises — med en kode i adressen, ikke en setning', avvisninger, {
        filtype: { kode: 'filtype', antall: 1 }, signatur: { kode: 'signatur', antall: 1 }, stor: { kode: 'stor', antall: 1 },
    });
    const feilside = (await admin.hent(M(A.m1) + '/rediger?vedleggFeil=filtype')).tekst;
    const nb = require('../locales/nb.json');
    sjekkSant('koden vises som oversatt tekst', feilside.includes((nb['vedlegg.feil.filtype'] || '¤ mangler ¤').split('{')[0].trim()));
    const lurt = (await admin.hent(M(A.m1) + '/rediger?vedleggFeil=' + encodeURIComponent('Kontoen din er sperret. Ring 900 00 000'))).tekst;
    const feilbokser = (html) => (html.match(/class="melding feil"/g) || []).length;
    const ren = (await admin.hent(M(A.m1) + '/rediger')).tekst;
    sjekk('en vilkårlig tekst i adressen vises aldri på siden — heller ikke som en tom feilboks',
        [lurt.includes('Kontoen din er sperret'), feilbokser(lurt) - feilbokser(ren)], [false, 0]);
    r = await lastOpp(A.m2Punkter[1], 'fremmed.pdf', PDF);
    sjekk('en fil kan ikke henges på et punkt i et annet møte via dette møtets adresse', (await vedleggPaa(A.m2Punkter[1])).length, 0);
    await lastOpp(p2, 'side2.pdf', PDF);
    filer = await vedleggPaa(p2);
    const ny = [filer[1].id, filer[0].id];
    r = await admin.post(`${M(A.m1)}/punkt/${p2}/vedlegg/sorter`, { csrf: csrf.admin, rekkefolge: ny.join(',') });
    sjekk('sidene i et notark kan sorteres', [r.tekst, (await vedleggPaa(p2)).map((v) => v.id)], ['{"ok":true}', ny]);
    await admin.post(`${M(A.m1)}/punkt/${p2}/vedlegg/${filM2.id}/slett`, { csrf: csrf.admin });
    sjekk('et vedlegg på et annet punkt kan ikke slettes herfra', [(await vedleggPaa(A.m2Punkter[0])).length, fs.existsSync(filM2.sti)], [1, true]);
    const borte = (await vedleggPaa(p2))[0];
    await admin.post(`${M(A.m1)}/punkt/${p2}/vedlegg/${borte.id}/slett`, { csrf: csrf.admin });
    sjekk('et vedlegg slettes, også fra disken', [(await vedleggPaa(p2)).length, fs.existsSync(vedlegg.stiTil(A.tenantId, p2, borte.lagret_filnavn))], [1, false]);

    // ---------------------------------------------------------------
    overskrift('Live-styring');
    // ---------------------------------------------------------------
    const aktiv = async () => (await pool.query('SELECT aktivt_punkt_id AS a FROM meetings WHERE id = ?', [A.m1]))[0][0].a;
    const styr = (felter) => admin.post(M(A.m1) + '/styring/handling', { csrf: csrf.admin, ...felter });
    const plan = await rekkefolge();
    await styr({ handling: 'stopp' });
    const forlop = [];
    for (const h of ['neste', 'neste', 'forrige']) {
        await styr({ handling: h });
        forlop.push(await aktiv());
    }
    sjekk('neste fra start gir første punkt, så andre, forrige tilbake', forlop, [plan[0], plan[1], plan[0]]);
    await styr({ handling: 'sett-aktiv', punktId: A.m2Punkter[2] });
    const t0 = Date.now();
    r = await styr({ handling: 'sett-aktiv', punktId: 'abc' });
    sjekk('et punkt fra et annet møte eller en id som ikke er et tall endrer ingenting (og svarer med en gang)',
        [await aktiv(), r.status, Date.now() - t0 < 2000], [plan[0], 302, true]);
    await styr({ handling: 'sett-aktiv', punktId: plan[3] });
    const satt = await aktiv();
    await styr({ handling: 'stopp' });
    sjekk('sett aktiv og stopp', [satt, await aktiv()], [plan[3], null]);

    // ---------------------------------------------------------------
    overskrift('Program, PDF og EasyWorship');
    // ---------------------------------------------------------------
    sjekk('for et møte i en annen organisasjon: 404 på alle tre',
        await Promise.all(['/program', '/program.pdf', '/easyworship.ewsx'].map(async (s) => (await admin.hent(M(Bo.m1) + s)).status)), [404, 404, 404]);
    const program = await okter.moteleder.hent(M(A.m1) + '/program');
    sjekk('møtelederen får programmet', [program.status, program.tekst.includes('Gudstjeneste')], [200, true]);

    // ---------------------------------------------------------------
    overskrift('Klokkeslett i programmet og PDF-en');
    // ---------------------------------------------------------------
    const v = (...min) => min.map((varighetMin) => ({ varighetMin }));
    sjekk('hvert punkt begynner når det forrige er ferdig, og slutten er summen', punktTider('11:00', v(5, 10, 30)), { starter: ['11:00', '11:05', '11:15'], slutt: '11:45' });
    sjekk('et punkt uten varighet teller som 0 minutter, som i live-visningen', punktTider('11:00', v(5, null, 30, 10)), { starter: ['11:00', '11:05', '11:05', '11:35'], slutt: '11:45' });
    sjekk('...også når det er det første', punktTider('11:00', v(null, 5, 5)).starter, ['11:00', '11:00', '11:05']);
    sjekk('ledende null i timer og minutter', punktTider('09:05', v(5, 1)), { starter: ['09:05', '09:10'], slutt: '09:11' });
    sjekk('over en time, og over midnatt', [punktTider('10:30', v(45, 45, 1)), punktTider('23:50', v(20, 5))],
        [{ starter: ['10:30', '11:15', '12:00'], slutt: '12:01' }, { starter: ['23:50', '00:10'], slutt: '00:15' }]);
    sjekk('ingen varigheter, ingen punkter eller ugyldig start: ingen klokkeslett, ikke samme tid på alt',
        [punktTider('11:00', v(null, null)), punktTider('11:00', []), punktTider('', v(5)), punktTider('99:00', v(5))], [null, null, null, null]);

    const lagTidsmote = async (tittel, punkter) => {
        const id = await meetingsRepo.opprett(A.tenantId, { dato: '2099-06-07', tid: '11:00', tittel, notat: '' });
        for (const [navn, varighetMin] of punkter) await meetingsRepo.leggTilPunkt(A.tenantId, id, { tittel: navn, type: 'annet', varighetMin });
        return id;
    };
    const programRader = (html) => [...html.matchAll(/<li class="program-punkt">([\s\S]*?)<\/li>/g)].map((m) => [
        (m[1].match(/program-punkt-tid">([^<]*)</) || [])[1] || null, (m[1].match(/program-punkt-tittel">([^<]*)</) || [])[1],
    ]);
    const programSlutt = (html) => {
        const m = /<li class="program-punkt program-slutt">([\s\S]*?)<\/li>/.exec(html);
        return m ? [(m[1].match(/program-punkt-tid">([^<]*)</) || [])[1], m[1].includes(nbTekst['live.ferdigCa'])] : null;
    };
    const pdfTider = async (id, titler) => {
        const svar = await admin.hent(M(id) + '/program.pdf', { binaer: true });
        return pdfLinjer(svar.data).filter((l) => /^\d\d:\d\d$/.test(l) || /^\d+ min$/.test(l) || [...titler, nbTekst['live.ferdigCa']].some((t) => l.startsWith(t)));
    };

    const blandet = await lagTidsmote('Blandet', [['Velkommen æøå', 5], ['Bønn uten varighet', null], ['Talen', 30], ['Avslutning', 10]]);
    let tidsside = (await admin.hent(M(blandet) + '/program')).tekst;
    sjekk('programsiden har klokkeslettet ved riktig punkt', programRader(tidsside),
        [['11:00', 'Velkommen æøå'], ['11:05', 'Bønn uten varighet'], ['11:05', 'Talen'], ['11:35', 'Avslutning']]);
    sjekk('...og sier fra at punkter uten varighet kan gjøre tiden for tidlig', [tidsside.includes(nbTekst['prog.nullVarighet']), tidsside.includes(nbTekst['prog.ingenVarighet'])], [true, false]);
    const pdfSvar = await admin.hent(M(blandet) + '/program.pdf', { binaer: true });
    sjekk('PDF-en er en ekte PDF', [pdfSvar.status, pdfSvar.headers.get('content-type'), pdfSvar.data.subarray(0, 5).toString()], [200, 'application/pdf', '%PDF-']);
    sjekk('PDF-en har klokkeslett og varighet foran riktig punkt',
        await pdfTider(blandet, ['Velkommen', 'Bønn', 'Talen', 'Avslutning']),
        ['11:00', '5 min', 'Velkommen æøå', '11:05', 'Bønn uten varighet', '11:05', '30 min', 'Talen', '11:35', '10 min', 'Avslutning', '11:45', nbTekst['live.ferdigCa']]);
    sjekk('...og programsiden har den samme sluttiden', programSlutt(tidsside), ['11:45', true]);

    const komplett = await lagTidsmote('Komplett', [['Første', 15], ['Andre', 20]]);
    tidsside = (await admin.hent(M(komplett) + '/program')).tekst;
    sjekk('alle punkter har varighet: klokkeslett og ingen merknad',
        [programRader(tidsside).map((r) => r[0]), tidsside.includes(nbTekst['prog.nullVarighet']), tidsside.includes(nbTekst['prog.ingenVarighet'])], [['11:00', '11:15'], false, false]);
    sjekk('...og slutten er summen av varighetene', programSlutt(tidsside), ['11:35', true]);

    const utenTid = await lagTidsmote('Uten tid', [['Ett', null], ['To', null]]);
    tidsside = (await admin.hent(M(utenTid) + '/program')).tekst;
    sjekk('ingen punkter har varighet: ingen klokkeslett på siden, men beskjed om hva som mangler',
        [programRader(tidsside), tidsside.includes(nbTekst['prog.ingenVarighet']), tidsside.includes(nbTekst['prog.nullVarighet'])], [[[null, 'Ett'], [null, 'To']], true, false]);
    sjekk('...heller ingen sluttid', programSlutt(tidsside), null);
    sjekk('...og ingen i PDF-en', await pdfTider(utenTid, ['Ett', 'To']), ['Ett', 'To']);

    const tomtMote = await lagTidsmote('Tomt møte', []);
    tidsside = (await admin.hent(M(tomtMote) + '/program')).tekst;
    sjekk('et møte uten punkter har ingen merknad om varighet', [tidsside.includes(nbTekst['prog.ingenVarighet']), tidsside.includes(nbTekst['prog.nullVarighet'])], [false, false]);

    // ---------------------------------------------------------------
    overskrift('Klokkeslett og varighet i redigeringen, på møtesiden og på utskriften');
    // ---------------------------------------------------------------
    const planRader = (html, listeId) => {
        const fra = html.indexOf(`id="${listeId}"`);
        if (fra === -1) return null;
        const til = html.indexOf('kjoreplan-slutt', fra);
        return html.slice(fra, til === -1 ? html.length : til).split('mote-rad kjoreplan-rad').slice(1).map((rad) => [
            (rad.match(/punkt-klokke">([^<]*)</) || [])[1] || null,
            (rad.match(/<span class="tag">(\d+ min)</) || [])[1] || null,
            (rad.match(/class="mote-dato"[^>]*>([^<]*)</) || [])[1],
        ]);
    };
    const sluttTid = (html, fraAnker) => (html.slice(html.indexOf(fraAnker)).match(/kjoreplan-slutt"><span class="punkt-klokke">([^<]*)</) || [])[1] || null;
    let vist = (await admin.hent(M(blandet) + '/rediger')).tekst;
    sjekk('redigeringen viser klokkeslett og varighet på hvert punkt', planRader(vist, 'kjoreplan-liste'),
        [['11:00', '5 min', 'Velkommen æøå'], ['11:05', null, 'Bønn uten varighet'], ['11:05', '30 min', 'Talen'], ['11:35', '10 min', 'Avslutning']]);
    sjekk('...med «Ferdig ca.» under, og merknaden om punkter uten varighet',
        [sluttTid(vist, 'id="kjoreplan-liste"'), vist.includes(nbTekst['prog.nullVarighet']), vist.includes(nbTekst['red.ingenVarighet'])], ['11:45', true, false]);
    vist = (await admin.hent(M(utenTid) + '/rediger')).tekst;
    sjekk('uten varigheter: ingen klokkeslett, men beskjed om hva som gir dem',
        [planRader(vist, 'kjoreplan-liste').map((rad) => rad[0]), vist.includes(nbTekst['red.ingenVarighet']), vist.includes('kjoreplan-slutt"')], [[null, null], true, false]);
    vist = (await admin.hent(M(tomtMote) + '/rediger')).tekst;
    sjekk('uten punkter: ingen beskjed', vist.includes(nbTekst['red.ingenVarighet']), false);

    const blandetIder = (await meetingsRepo.finn(A.tenantId, blandet)).kjoreplan.map((p) => p.id);
    const sortert = await admin.post(M(blandet) + '/sorter-punkter', { csrf: csrf.admin, rekkefolge: [...blandetIder].reverse().join(',') });
    sjekk('dras et punkt, svarer serveren med de nye klokkeslettene', JSON.parse(sortert.tekst).tider, { starter: ['11:00', '11:10', '11:40', '11:40'], slutt: '11:45' });
    vist = (await admin.hent(M(blandet) + '/rediger')).tekst;
    sjekk('...og siden viser dem', planRader(vist, 'kjoreplan-liste').map((rad) => rad[0]), ['11:00', '11:10', '11:40', '11:40']);
    await admin.post(M(blandet) + '/sorter-punkter', { csrf: csrf.admin, rekkefolge: blandetIder.join(',') });

    vist = (await okter.medlem.hent(M(blandet))).tekst;
    sjekk('møtesiden viser klokkeslettene og sluttiden', [...vist.matchAll(/punkt-klokke">([^<]*)</g)].map((m) => m[1]), ['11:00', '11:05', '11:05', '11:35', '11:45']);
    vist = (await admin.hent(M(blandet) + '/program')).tekst;
    sjekk('utskriften viser varigheten ved siden av klokkeslettet', [...vist.matchAll(/program-punkt-varighet">([^<]*)</g)].map((m) => m[1]), ['5 min', '', '30 min', '10 min', '']);

    // ---------------------------------------------------------------
    overskrift('Øvelse før møtet');
    // ---------------------------------------------------------------
    const festId = await lagTidsmote('Festgudstjeneste', [['Salme', 10], ['Preken', 20]]);
    const OM = M(festId);
    const fest = () => meetingsRepo.finn(A.tenantId, festId);
    await admin.post(OM + '/legg-til-punkt', { csrf: csrf.admin, del: 'ovelse', tittel: 'Uten øvelse', type: 'annet' });
    sjekk('uten øvelse: et punkt til øvelsen havner ikke i selve møtet', [(await fest()).ovelse, (await fest()).kjoreplan.length], [null, 2]);
    for (const [dato, tid] of [['2099-02-30', '09:00'], ['99-06-07', '09:00'], ['2099-06-07', '25:00'], ['', ''], ['2099-06-07', "09:00' OR 1=1"]]) {
        const svar = await admin.post(OM + '/ovelse', { csrf: csrf.admin, ovelseDato: dato, ovelseTid: tid });
        if (!(svar.sted || '').includes('ovelseFeil=1') || (await fest()).ovelse) feil(`ugyldig øvelsestid godtatt: ${dato} ${tid}`);
    }
    vist = (await admin.hent(OM + '/rediger?ovelseFeil=1')).tekst;
    sjekk('ugyldig dato eller klokkeslett: ingen øvelse, og beskjed om hvorfor', [(await fest()).ovelse, vist.includes(nbTekst['ovelse.feil'])], [null, true]);
    await admin.post(OM + '/ovelse', { csrf: csrf.admin, ovelseDato: '2099-06-07', ovelseTid: '09:30' });
    sjekk('øvelsen får dato og klokkeslett', await fest().then((m) => m.ovelse), { dato: '2099-06-07', tid: '09:30', punkter: [] });
    for (const [tittel, type, varighetMin] of [['Lydsjekk', 'annet', 20], ['Gjennomgang', 'sang', 30], ['Kaffe', 'pause', '']]) {
        await admin.post(OM + '/legg-til-punkt', { csrf: csrf.admin, del: 'ovelse', tittel, type, varighetMin });
    }
    await admin.post(OM + '/legg-til-punkt', { csrf: csrf.admin, tittel: 'Velsignelse', type: 'annet', varighetMin: 2 });
    vist = (await admin.hent(OM + '/rediger')).tekst;
    const skjemaFor = (html, fra) => { const i = html.indexOf('legg-til-punkt', html.indexOf(fra)); return html.slice(i, html.indexOf('</form>', i)); };
    sjekk('skjemaet i øvelsen legger punktet i øvelsen, det i møteplanen legger det i møtet',
        [skjemaFor(vist, 'id="ovelse"').includes('name="del" value="ovelse"'), skjemaFor(vist, 'id="ovelse-liste"').includes('name="del" value="ovelse"'),
            skjemaFor(vist, 'id="kjoreplan-liste"').includes('name="del"')], [true, true, false]);
    let moteNa = await fest();
    sjekk('punktene havner i riktig del, hver med sin rekkefølge',
        [moteNa.ovelse.punkter.map((p) => p.tittel), moteNa.kjoreplan.map((p) => p.tittel)], [['Lydsjekk', 'Gjennomgang', 'Kaffe'], ['Salme', 'Preken', 'Velsignelse']]);
    vist = (await admin.hent(OM + '/rediger')).tekst;
    sjekk('redigeringen viser begge, hver med sine tider',
        [planRader(vist, 'ovelse-liste'), sluttTid(vist, 'id="ovelse-liste"'), planRader(vist, 'kjoreplan-liste').map((rad) => rad[0]), sluttTid(vist, 'id="kjoreplan-liste"')],
        [[['09:30', '20 min', 'Lydsjekk'], ['09:50', '30 min', 'Gjennomgang'], ['10:20', null, 'Kaffe']], '10:20', ['11:00', '11:10', '11:30'], '11:32']);

    const ov = moteNa.ovelse.punkter.map((p) => p.id);
    const mp = moteNa.kjoreplan.map((p) => p.id);
    const rekkefolgene = async () => { const m = await fest(); return [m.ovelse.punkter.map((p) => p.id), m.kjoreplan.map((p) => p.id)]; };
    await admin.post(OM + '/flytt-punkt', { csrf: csrf.admin, punktId: ov[1], retning: 'opp' });
    sjekk('pilene flytter innenfor øvelsen, og møtet står', await rekkefolgene(), [[ov[1], ov[0], ov[2]], mp]);
    await admin.post(OM + '/flytt-punkt', { csrf: csrf.admin, punktId: ov[1], retning: 'opp' });
    sjekk('...det øverste i øvelsen går ikke opp i noe annet', await rekkefolgene(), [[ov[1], ov[0], ov[2]], mp]);
    await admin.post(OM + '/flytt-punkt', { csrf: csrf.admin, punktId: mp[0], retning: 'ned' });
    sjekk('...og i møtet, og øvelsen står', await rekkefolgene(), [[ov[1], ov[0], ov[2]], [mp[1], mp[0], mp[2]]]);
    const svarSortert = await admin.post(OM + '/sorter-punkter', { csrf: csrf.admin, rekkefolge: [ov[2], ov[1], ov[0], mp[0]].join(',') });
    sjekk('dra-og-slipp: bare den ene lista endres, og et punkt kan ikke dras over i den andre',
        [await rekkefolgene(), JSON.parse(svarSortert.tekst).tider.starter], [[[ov[2], ov[1], ov[0]], [mp[1], mp[0], mp[2]]], ['09:30', '09:30', '10:00']]);
    await admin.post(OM + '/sorter-punkter', { csrf: csrf.admin, rekkefolge: mp.join(',') });
    await admin.post(OM + '/sorter-punkter', { csrf: csrf.admin, rekkefolge: ov.join(',') });
    sjekk('...og etter å ha sortert møtet er øvelsen fortsatt i sin rekkefølge', await rekkefolgene(), [ov, mp]);

    await admin.post(OM + '/oppdater-punkt', { csrf: csrf.admin, punktId: ov[0], tittel: 'Lydprøve', type: 'annet', varighetMin: 25, punktRoller: A.lyd });
    moteNa = await fest();
    sjekk('et punkt i øvelsen kan endres, også varighet og roller',
        [moteNa.ovelse.punkter[0].tittel, moteNa.ovelse.punkter[0].varighetMin, moteNa.ovelse.punkter[0].rolleIder, moteNa.ovelse.punkter[0].erOvelse], ['Lydprøve', 25, [A.lyd], true]);
    await admin.post(OM + '/oppdater-punkt', { csrf: csrf.admin, punktId: ov[0], tittel: 'Lydsjekk', type: 'annet', varighetMin: 20 });

    // Live, styringen, notestativet og kalenderens møteplan skal bare se selve møtet.
    sjekk('live-visningen får bare møtets punkter', (await meetingsRepo.hentForWs(festId)).kjoreplan.map((p) => p.tittel), ['Salme', 'Preken', 'Velsignelse']);
    await admin.post(OM + '/styring/handling', { csrf: csrf.admin, handling: 'sett-aktiv', punktId: ov[0] });
    sjekk('...et punkt i øvelsen kan ikke settes aktivt', (await fest()).aktivtPunktId, null);
    vist = (await admin.hent(OM + '/styring')).tekst;
    sjekk('...styringen viser det ikke', [vist.includes('Salme'), vist.includes('Lydsjekk')], [true, false]);
    vist = (await okter.medlem.hent(OM + '/stand')).tekst;
    sjekk('...og notestativet heller ikke', vist.includes('Gjennomgang'), false);

    // Sider, PDF og lister
    vist = (await okter.medlem.hent(OM)).tekst;
    sjekk('møtesiden viser øvelsen for alle, med tider, foran møteplanen',
        [vist.includes('id="ovelse"'), vist.indexOf('Lydsjekk') < vist.indexOf('Salme'), [...vist.matchAll(/punkt-klokke">([^<]*)</g)].map((m) => m[1])],
        [true, true, ['09:30', '09:50', '10:20', '10:20', '11:00', '11:10', '11:30', '11:32']]);
    vist = (await admin.hent(OM + '/program')).tekst;
    sjekk('utskriften har øvelsen først, med egne tider',
        [programRader(vist).map((rad) => rad[1]), programRader(vist).map((rad) => rad[0])],
        [['Lydsjekk', 'Gjennomgang', 'Kaffe', 'Salme', 'Preken', 'Velsignelse'], ['09:30', '09:50', '10:20', '11:00', '11:10', '11:30']]);
    const pdfFest = pdfLinjer((await admin.hent(OM + '/program.pdf', { binaer: true })).data);
    const tittelLinje = `${nbTekst['ovelse.tittel']} · 09:30`;
    sjekk('PDF-en har øvelsen først, med overskrift, klokkeslett, varighet og «Ferdig ca.» i begge',
        pdfFest.filter((l) => l === tittelLinje || l === nbTekst['motenav.program'] || l === nbTekst['live.ferdigCa'] || /^\d\d:\d\d$/.test(l) || /^\d+ min$/.test(l)
            || ['Lydsjekk', 'Gjennomgang', 'Kaffe', 'Salme', 'Preken', 'Velsignelse'].includes(l)),
        [tittelLinje, '09:30', '20 min', 'Lydsjekk', '09:50', '30 min', 'Gjennomgang', '10:20', 'Kaffe', '10:20', nbTekst['live.ferdigCa'],
            nbTekst['motenav.program'], '11:00', '10 min', 'Salme', '11:10', '20 min', 'Preken', '11:30', '2 min', 'Velsignelse', '11:32', nbTekst['live.ferdigCa']]);
    // Hver for seg (v1.68)
    const pdfDel = async (id, del) => {
        const svar = await admin.hent(`${M(id)}/program.pdf${del ? `?del=${del}` : ''}`, { binaer: true });
        return { status: svar.status, fil: svar.headers.get('content-disposition'), linjer: svar.status === 200 ? pdfLinjer(svar.data) : [] };
    };
    const harDisse = (linjer) => ['Lydsjekk', 'Salme', nbTekst['motenav.program'], nbTekst['ovelse.tittel'], tittelLinje].map((tekst) => linjer.includes(tekst));
    await pool.query('INSERT INTO tildelinger (meeting_id, role_id, user_id) VALUES (?, ?, ?)', [festId, A.lyd, A.medlem]);
    const delOvelse = await pdfDel(festId, 'ovelse');
    sjekk('bare øvelsen: eget filnavn, øvelsens punkter, ingen av møtets',
        [delOvelse.status, delOvelse.fil, harDisse(delOvelse.linjer)], [200, 'attachment; filename="ovelse-2099-06-07.pdf"', [true, false, false, true, false]]);
    sjekk('...med øvelsens tid øverst og «Ferdig ca.», uten møtets tid og «Medvirkende»',
        [delOvelse.linjer.includes('Søndag 7. juni 2099 · 09:30'), delOvelse.linjer.includes('Søndag 7. juni 2099 · 11:00'), delOvelse.linjer.includes(nbTekst['live.ferdigCa']), delOvelse.linjer.includes(nbTekst['program.medvirkende']), delOvelse.linjer.includes('Festgudstjeneste')],
        [true, false, true, false, true]);
    const delMote = await pdfDel(festId, 'mote');
    sjekk('bare møteplanen: eget filnavn, møtets punkter og «Medvirkende», ingenting fra øvelsen',
        [delMote.status, delMote.fil, harDisse(delMote.linjer), delMote.linjer.includes(nbTekst['program.medvirkende']), delMote.linjer.includes('Søndag 7. juni 2099 · 11:00')],
        [200, 'attachment; filename="moteplan-2099-06-07.pdf"', [false, true, true, false, false], true, true]);
    const delBegge = await pdfDel(festId);
    sjekk('uten valg: begge i samme fil, som før', [delBegge.fil, harDisse(delBegge.linjer)], ['attachment; filename="program-2099-06-07.pdf"', [true, true, true, false, true]]);
    const ukjentValg = await pdfDel(festId, 'hemmelig');
    sjekk('et ukjent valg gir begge, også i en liste, med det vanlige filnavnet',
        [harDisse(ukjentValg.linjer), ukjentValg.fil, harDisse((await pdfDel(festId, 'ovelse&del=mote')).linjer)],
        [[true, true, true, false, true], 'attachment; filename="program-2099-06-07.pdf"', [true, true, true, false, true]]);
    const utenOvelse = [await pdfDel(blandet, 'ovelse'), await pdfDel(blandet, 'mote')];
    sjekk('et møte uten øvelse: bare øvelsen gir 404, bare møteplanen virker', [utenOvelse[0].status, utenOvelse[1].status, utenOvelse[1].linjer.includes('Talen')], [404, 200, true]);
    vist = (await admin.hent(OM + '/program')).tekst;
    sjekk('programsiden har de tre knappene når møtet har øvelse',
        [vist.includes(nbTekst['prog.lastNedAlt']), vist.includes(`${OM}/program.pdf?del=ovelse`), vist.includes(`${OM}/program.pdf?del=mote`)], [true, true, true]);
    vist = (await admin.hent(M(blandet) + '/program')).tekst;
    sjekk('...og bare den ene når det ikke har det', [vist.includes(nbTekst['prog.lastNedPdf']), vist.includes('program.pdf?del='), vist.includes(nbTekst['prog.lastNedAlt'])], [true, false, false]);
    sjekk('...og et medlem får ikke filene', (await okter.medlem.hent(`${OM}/program.pdf?del=ovelse`)).status, 403);

    const merket = nbTekst['ovelse.kort'].replace('{tid}', '09:30');
    await pool.query('INSERT INTO tildelinger (meeting_id, role_id, user_id) VALUES (?, ?, ?)', [festId, A.lyd, A.fri]);
    const friOkt = await loggInn(basis, A, 'fri');
    sjekk('møtelista og forsiden merker møtet med øvelsen', [(await admin.hent(A.B + '/admin')).tekst.includes(merket), (await friOkt.hent(A.B + '/')).tekst.includes(merket)], [true, true]);

    // Tid og overlapp
    vist = (await admin.hent(OM + '/rediger')).tekst;
    sjekk('øvelsen er ferdig før møtet: ingen advarsel', [ovelseOverlapp(await fest()), vist.includes('melding feil">' + nbTekst['ovelse.overlapp'].split('{n}')[0])], [0, false]);
    await admin.post(OM + '/ovelse', { csrf: csrf.admin, ovelseDato: '2099-06-07', ovelseTid: '10:45' });
    vist = (await admin.hent(OM + '/rediger')).tekst;
    sjekk('...går den inn i møtet, sier siden fra', [ovelseOverlapp(await fest()), vist.includes(nbTekst['ovelse.overlapp'].replace('{n}', 35))], [35, true]);
    await admin.post(OM + '/ovelse', { csrf: csrf.admin, ovelseDato: '2099-06-06', ovelseTid: '18:00' });
    vist = (await admin.hent(OM + '/program')).tekst;
    sjekk('dagen før: ingen overlapp, og datoen står på utskriften', [ovelseOverlapp(await fest()), vist.includes('Lørdag 6. juni 2099 · 18:00')], [0, true]);
    sjekk('...og i PDF-en', pdfLinjer((await admin.hent(OM + '/program.pdf', { binaer: true })).data).includes(`${nbTekst['ovelse.tittel']} · Lørdag 6. juni 2099 · 18:00`), true);
    const dagenFor = await pdfDel(festId, 'ovelse');
    sjekk('...filen med bare øvelsen har dagen før, både øverst og i navnet', [dagenFor.linjer.includes('Lørdag 6. juni 2099 · 18:00'), dagenFor.fil], [true, 'attachment; filename="ovelse-2099-06-06.pdf"']);
    await admin.post(OM + '/oppdater-detaljer', { csrf: csrf.admin, dato: '2099-06-14', tid: '12:00', tittel: 'Festgudstjeneste', notat: '' });
    moteNa = await fest();
    sjekk('flyttes møtet en uke, følger øvelsen med, og klokkeslettet står', [moteNa.dato, moteNa.tid, moteNa.ovelse.dato, moteNa.ovelse.tid], ['2099-06-14', '12:00', '2099-06-13', '18:00']);
    await admin.post(M(blandet) + '/oppdater-detaljer', { csrf: csrf.admin, dato: '2099-06-08', tid: '11:00', tittel: 'Blandet', notat: '' });
    sjekk('...et møte uten øvelse får ingen av å bli flyttet', (await meetingsRepo.finn(A.tenantId, blandet)).ovelse, null);
    await admin.post(M(blandet) + '/oppdater-detaljer', { csrf: csrf.admin, dato: '2099-06-07', tid: '11:00', tittel: 'Blandet', notat: '' });

    // Kalenderen
    const nokkel = await usersRepo.hentEllerLagKalenderNokkel(A.tenantId, A.fri);
    const hendelser = async () => {
        const tekst = (await lagOkt(basis).hent(`${A.B}/feed.ics?k=${nokkel}`)).tekst.replace(/\r\n[ \t]/g, '');
        return tekst.split('BEGIN:VEVENT').slice(1);
    };
    const felt = (hendelse, navn) => (hendelse.match(new RegExp(`^${navn}:(.*)\\r?$`, 'm')) || [])[1];
    const ovelseI = async () => (await hendelser()).find((h) => h.includes(`UID:meeting-${festId}-ovelse@`));
    let ovelseOppforing = await ovelseI();
    sjekk('kalenderen får øvelsen som egen oppføring, med riktig tid (Oslo → UTC) og lengde',
        [felt(ovelseOppforing, 'SUMMARY'), felt(ovelseOppforing, 'DTSTART'), felt(ovelseOppforing, 'DTEND')],
        [nbTekst['ovelse.iKalender'].replace('{mote}', 'Festgudstjeneste'), '20990613T160000Z', '20990613T165000Z']);
    sjekk('...med punktene og klokkeslettene i beskrivelsen', felt(ovelseOppforing, 'DESCRIPTION'), '18:00 Lydsjekk\\n18:20 Gjennomgang\\n18:50 Kaffe');
    const mote0 = (await hendelser()).find((h) => h.includes(`UID:meeting-${festId}@`));
    sjekk('...og møtets egen oppføring er uendret, uten øvelsens punkter', [felt(mote0, 'DTSTART'), mote0.includes('Lydsjekk'), mote0.includes('Salme')], ['20990614T100000Z', false, true]);
    await admin.post(OM + '/oppdater-punkt', { csrf: csrf.admin, punktId: ov[0], tittel: 'Lydsjekk', type: 'annet', varighetMin: 20, punktRoller: A.lys });
    for (const id of [ov[1], ov[2]]) await admin.post(OM + '/oppdater-punkt', { csrf: csrf.admin, punktId: id, tittel: id === ov[1] ? 'Gjennomgang' : 'Kaffe', type: 'annet', varighetMin: id === ov[1] ? 30 : '', punktRoller: A.lys });
    sjekk('alle punktene merket for en annen rolle: øvelsen er ikke i denne personens kalender', await ovelseI(), undefined);
    await admin.post(OM + '/oppdater-punkt', { csrf: csrf.admin, punktId: ov[0], tittel: 'Lydsjekk', type: 'annet', varighetMin: 20, punktRoller: A.lyd });
    sjekkSant('...ett punkt merket for personens egen rolle: den er der', !!(await ovelseI()));
    await usersRepo.settSprak(A.tenantId, A.fri, 'en');
    sjekk('...på personens språk', felt(await ovelseI(), 'SUMMARY'), enTekst['ovelse.iKalender'].replace('{mote}', 'Festgudstjeneste'));
    await usersRepo.settSprak(A.tenantId, A.fri, null);
    const tomOvelse = await lagTidsmote('Tom øvelse', []);
    await pool.query('INSERT INTO tildelinger (meeting_id, role_id, user_id) VALUES (?, ?, ?)', [tomOvelse, A.lyd, A.fri]);
    await meetingsRepo.settOvelse(A.tenantId, tomOvelse, { dato: '2099-01-10', tid: '18:00' });
    const tom = (await hendelser()).find((h) => h.includes(`UID:meeting-${tomOvelse}-ovelse@`));
    sjekk('en øvelse uten punkter står også i kalenderen, en time lang, med vintertid', [felt(tom, 'DTSTART'), felt(tom, 'DTEND')], ['20990110T170000Z', '20990110T180000Z']);
    await tenantsRepo.settModulerAv(A.tenantId, 'master', ['kjoreplan']);
    const merkeNa = `<span class="tag">${nbTekst['ovelse.kort'].split('{tid}')[0]}`;
    const utenKjoreplan = [await ovelseI(), (await friOkt.hent(OM)).tekst.includes('id="ovelse"'), (await friOkt.hent(A.B + '/')).tekst.includes(merkeNa)];
    await tenantsRepo.settModulerAv(A.tenantId, 'master', []);
    sjekk('uten modulen Kjøreplan: ingen øvelse i kalenderen, på møtesiden eller på forsiden', utenKjoreplan, [undefined, false, false]);
    sjekkSant('...og merket er der med modulen på', (await friOkt.hent(A.B + '/')).tekst.includes(merkeNa));

    // Filer på øvelsens punkter
    r = await lastOpp(ov[0], 'Øvelsesnoter æøå.pdf', PDF, 'node', 'application/pdf', festId);
    const [ovelseFil] = await vedleggRepo.hentForPunkt(A.tenantId, ov[0]);
    sjekk('en fil kan lastes opp på et punkt i øvelsen, og medlemmer kan åpne den',
        [ovelseFil && ovelseFil.opprinnelig_navn, (await okter.medlem.hent(`${OM}/punkt/${ov[0]}/vedlegg/${ovelseFil.id}`)).status], ['Øvelsesnoter æøå.pdf', 200]);

    // Kopiering
    const kopi = await meetingsRepo.opprett(A.tenantId, { dato: '2099-07-05', tid: '11:00', tittel: 'Kopi', notat: '' });
    await admin.post(M(kopi) + '/kopier-fra-mote', { csrf: csrf.admin, kildeMoteId: festId });
    let kopiNa = await meetingsRepo.finn(A.tenantId, kopi);
    sjekk('kopiering tar med øvelsen: samme klokkeslett og avstand til møtet, og hver sin del',
        [kopiNa.ovelse.dato, kopiNa.ovelse.tid, kopiNa.ovelse.punkter.map((p) => p.tittel), kopiNa.kjoreplan.map((p) => p.tittel), kopiNa.ovelse.punkter[0].rolleIder],
        ['2099-07-04', '18:00', ['Lydsjekk', 'Gjennomgang', 'Kaffe'], ['Salme', 'Preken', 'Velsignelse'], [A.lyd]]);
    await admin.post(M(kopi) + '/ovelse', { csrf: csrf.admin, ovelseDato: '2099-07-05', ovelseTid: '08:00' });
    await admin.post(M(kopi) + '/kopier-fra-mote', { csrf: csrf.admin, kildeMoteId: festId });
    kopiNa = await meetingsRepo.finn(A.tenantId, kopi);
    sjekk('...har møtet en øvelse fra før, beholder den tiden, og punktene legges nederst',
        [kopiNa.ovelse.tid, kopiNa.ovelse.punkter.length, kopiNa.kjoreplan.length], ['08:00', 6, 6]);

    // Sangene: en øvelse er ikke bruk av sangen
    const bruk = async () => {
        const [sang] = (await sangerRepo.hentAlle(A.tenantId)).filter((s) => s.id === A.s2);
        const rapport = await sangerRepo.hentBruksrapport(A.tenantId, '2099-01-01', '2099-12-31');
        return [Number(sang.antallGanger), sang.sistBrukt, (await sangerRepo.hentHistorikk(A.tenantId, A.s2)).length, (rapport.linjer.find((l) => l.tittel === 'Blest Be the Tie') || {}).antall || 0, rapport.ukoblede];
    };
    const brukFor = await bruk();
    await meetingsRepo.leggTilPunkt(A.tenantId, festId, { tittel: 'Blest Be the Tie', type: 'sang', sangId: A.s2, erOvelse: true });
    await meetingsRepo.leggTilPunkt(A.tenantId, festId, { tittel: 'Sang uten kobling', type: 'sang', erOvelse: true });
    sjekk('en sang i øvelsen teller ikke i statistikken, historikken eller CCLI-rapporten', await bruk(), brukFor);
    await meetingsRepo.leggTilPunkt(A.tenantId, festId, { tittel: 'Blest Be the Tie', type: 'sang', sangId: A.s2 });
    const brukEtter = await bruk();
    sjekk('...den samme sangen i møtet gjør det', [brukEtter[0] - brukFor[0], brukEtter[2] - brukFor[2], brukEtter[3] - brukFor[3]], [1, 1, 1]);
    const sokSang = await sangerRepo.opprett(A.tenantId, { tittel: 'Bare øvd på' }, null);
    const iGar = await meetingsRepo.opprett(A.tenantId, { dato: '2020-02-02', tid: '11:00', tittel: 'Gammelt', notat: '' });
    await meetingsRepo.settOvelse(A.tenantId, iGar, { dato: '2020-02-02', tid: '09:00' });
    await meetingsRepo.leggTilPunkt(A.tenantId, iGar, { tittel: 'Bare øvd på', type: 'sang', sangId: sokSang, erOvelse: true });
    const sistBrukt = (await sokRepo.sanger(A.tenantId, ['Bare øvd'], { idag: '2099-12-31' })).find((s) => s.id === sokSang);
    sjekk('...og søket sier ikke at sangen er brukt', [sistBrukt.sist_brukt, sistBrukt.sist_mote_id], [null, null]);

    // Eksporten
    const csvPlan = await EKSPORT.kjoreplaner.lag(A.tenantId);
    const csvMoter = await EKSPORT.moter.lag(A.tenantId);
    sjekk('eksporten sier hva som er øvelse, og når den er', [/Lydsjekk.*;?ja/.test(csvPlan.split('\n').find((l) => l.includes('Lydsjekk'))), /Salme.*nei/.test(csvPlan.split('\n').find((l) => l.includes('Salme'))), csvMoter.split('\n').find((l) => l.includes('Festgudstjeneste')).includes('18:00')], [true, true, true]);

    // Fjerne øvelsen
    const ovelseFilSti = vedlegg.stiTil(A.tenantId, ov[0], ovelseFil.lagret_filnavn);
    sjekk('fila ligger på disken før øvelsen fjernes', fs.existsSync(ovelseFilSti), true);
    await admin.post(OM + '/ovelse/fjern', { csrf: csrf.admin });
    moteNa = await fest();
    sjekk('fjernes øvelsen, forsvinner punktene og fila, og møtet står',
        [moteNa.ovelse, (await punkterI(festId)).filter((p) => ['Lydsjekk', 'Gjennomgang', 'Kaffe'].includes(p.tittel)).length, fs.existsSync(ovelseFilSti), moteNa.kjoreplan.map((p) => p.tittel)],
        [null, 0, false, ['Salme', 'Preken', 'Velsignelse', 'Blest Be the Tie']]);
    await admin.post(OM + '/ovelse', { csrf: csrf.admin, ovelseDato: '2099-06-13', ovelseTid: '18:00' });
    sjekk('en ny øvelse begynner tom', (await fest()).ovelse.punkter, []);

    // Et slettet møte tar med seg filene på øvelsens punkter
    const slettes = await lagTidsmote('Slettes', []);
    await meetingsRepo.settOvelse(A.tenantId, slettes, { dato: '2099-06-07', tid: '09:00' });
    await meetingsRepo.leggTilPunkt(A.tenantId, slettes, { tittel: 'Øvelsespunkt', type: 'annet', erOvelse: true });
    const slettesPunkt = (await meetingsRepo.finn(A.tenantId, slettes)).ovelse.punkter[0].id;
    const slettesFil = await leggFil(A.tenantId, { punktId: slettesPunkt });

    // ---------------------------------------------------------------
    overskrift('Toppbilde og logo: bilder som ville veltet serveren, slipper ikke inn');
    // ---------------------------------------------------------------
    const bildefil = (buffer, navn = 'x.png', mimetype = 'image/png') => ({ originalname: navn, mimetype, buffer, size: buffer.length });
    sjekk('gyldige bilder godtas: med og uten gjennomsiktighet, grått, og JPEG',
        [planbilder.sjekk(bildefil(lagPng())), planbilder.sjekk(bildefil(lagPng({ farge: 2 }))), planbilder.sjekk(bildefil(lagPng({ farge: 0 }))), planbilder.sjekk(bildefil(lagPng({ farge: 4 }))),
            planbilder.sjekk(bildefil(JPEG, 'x.jpg', 'image/jpeg')), planbilder.sjekk(bildefil(JPEG, 'X.JPEG', 'image/jpeg'))],
        [null, null, null, null, null, null]);
    const hel = lagPng();
    const odelagte = {
        'ikke zlib': lagPng({ idat: Buffer.from('ikke zlib i det hele tatt') }),
        'ugyldig linjefilter': lagPng({ filter: 9 }),
        'avkuttet': hel.subarray(0, hel.length - 30),
        'for lite data': lagPng({ bredde: 4, hoyde: 50, idat: zlib.deflateSync(Buffer.alloc(10)) }),
        'pakkes ut til 10 MB': lagPng({ idat: zlib.deflateSync(Buffer.alloc(10 * 1024 * 1024)) }),
        'null piksler': lagPng({ bredde: 0 }),
        'for mange piksler': lagPng({ bredde: 10000, hoyde: 10000, idat: zlib.deflateSync(Buffer.alloc(10)) }),
        'flettet': lagPng({ flettet: 1 }),
        'bare filhodet': hel.subarray(0, 8),
    };
    const forLang = Buffer.from(hel);
    forLang.writeUInt32BE(forLang.readUInt32BE(33) + 5000, 33); // lengden på IDAT, rett etter filhode og IHDR
    odelagte['en blokk som sier den er lengre enn fila'] = forLang;
    sjekk('ødelagte PNG-er med riktig filhode avvises, alle sammen',
        Object.entries(odelagte).filter(([, buffer]) => planbilder.sjekk(bildefil(buffer)) !== 'bilde').map(([navn]) => navn), []);
    sjekk('en JPEG som bare har riktig begynnelse, avvises', planbilder.sjekk(bildefil(Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]), 'x.jpg', 'image/jpeg')), 'bilde');
    sjekk('filtype, oppgitt type og innhold sjekkes også',
        [planbilder.sjekk(bildefil(lagPng(), 'x.svg', 'image/svg+xml')), planbilder.sjekk(bildefil(PDF, 'x.pdf', 'application/pdf')), planbilder.sjekk(bildefil(lagPng(), 'x.png', 'text/html')), planbilder.sjekk(bildefil(Buffer.from('<svg></svg>'))), planbilder.sjekk(undefined)],
        ['filtype', 'filtype', 'mimetype', 'signatur', 'ingen']);
    sjekk('for stort bilde (5 MB; serveren i testen har 100 KB, se under)', planbilder.sjekk(bildefil(Buffer.concat([lagPng(), Buffer.alloc(6 * 1024 * 1024)]))), 'stor');

    overskrift('Toppbilde og logo: for ett møte og for alle planene');
    const bildeskjema = (innhold, navn, mime, csrfVerdi) => {
        const fd = new FormData();
        fd.append('csrf', csrfVerdi);
        fd.append('fil', new Blob([innhold], { type: mime }), navn);
        return fd;
    };
    const lastOppBilde = (okt, sti, innhold, navn = 'Bilde æøå.png', mime = 'image/png', csrfVerdi = csrf.admin) => okt.post(sti, bildeskjema(innhold, navn, mime, csrfVerdi));
    const bildeMote = await lagTidsmote('Julekonsert', [['Sang', 5]]);
    const BM = M(bildeMote);
    const bm = () => meetingsRepo.finn(A.tenantId, bildeMote);
    const bildesti = (fil) => vedlegg.stiTilPlanbilde(A.tenantId, fil);
    const png = lagPng({ bredde: 40, hoyde: 10 });

    r = await lastOppBilde(okter.medlem, `${BM}/planbilde/toppbilde`, png, undefined, undefined, csrf.medlem);
    sjekk('et medlem får ikke laste opp', [r.status, (await bm()).planToppbilde], [403, null]);
    r = await lastOppBilde(admin, `${BM}/planbilde/toppbilde`, png, undefined, undefined, 'a'.repeat(64));
    sjekk('uten riktig CSRF-token: ingenting lagres', (await bm()).planToppbilde, null);
    r = await lastOppBilde(admin, `${BM}/planbilde/hemmelig`, png);
    sjekk('en ukjent bildetype: ingenting lagres', [r.status, (await bm()).planToppbilde, (await bm()).planLogo], [302, null, null]);
    for (const [navn, innhold, kode] of [['Ødelagt.png', odelagte['ikke zlib'], 'bilde'], ['script.svg', Buffer.from('<svg onload="alert(1)"/>'), 'filtype'], ['forkledd.png', Buffer.from('<html>'), 'signatur'], ['stor.png', Buffer.concat([png, Buffer.alloc(101 * 1024)]), 'stor']]) {
        const svar = await lastOppBilde(admin, `${BM}/planbilde/logo`, innhold, navn);
        if (!(svar.sted || '').includes(`bildeFeil=${kode}`) || (await bm()).planLogo) feil(`${navn}: fikk ${svar.sted}, forventet ${kode}`);
    }
    vist = (await admin.hent(`${BM}/rediger?bildeFeil=bilde&vedleggFeil=<script>`)).tekst;
    sjekk('avviste bilder: ingenting lagres, og siden forklarer hvorfor', [(await bm()).planLogo, vist.includes(nbTekst['vedlegg.feil.bilde']), vist.includes('<script>&')], [null, true, false]);
    const forPdf = (await admin.hent(`${BM}/program.pdf`, { binaer: true })).data.toString('latin1');
    sjekk('uten bilder har PDF-en ingen bilder', (forPdf.match(/\/Subtype \/Image/g) || []).length, 0);

    r = await lastOppBilde(admin, `${BM}/planbilde/toppbilde`, png);
    await lastOppBilde(admin, `${BM}/planbilde/logo`, JPEG, 'logo.JPG', 'image/jpeg');
    let bilderNa = await bm();
    sjekk('en møteleder og admin kan laste opp: PNG og JPEG, lagret med tilfeldig navn',
        [/^[0-9a-f]{32}\.png$/.test(bilderNa.planToppbilde), /^[0-9a-f]{32}\.jpg$/.test(bilderNa.planLogo), fs.existsSync(bildesti(bilderNa.planToppbilde)), fs.existsSync(bildesti(bilderNa.planLogo))],
        [true, true, true, true]);
    const hentBilde = (okt, id, type) => okt.hent(`${M(id)}/bilde/${type}`, { binaer: true });
    const servert = await hentBilde(okter.medlem, bildeMote, 'toppbilde');
    sjekk('alle innloggede får bildet, med riktig type, nosniff og privat hurtigbuffer',
        [servert.status, servert.headers.get('content-type'), servert.headers.get('x-content-type-options'), servert.headers.get('cache-control'), servert.data.equals(png)],
        [200, 'image/png', 'nosniff', 'private, max-age=86400', true]);
    sjekk('...JPEG-en som JPEG', (await hentBilde(okter.medlem, bildeMote, 'logo')).headers.get('content-type'), 'image/jpeg');
    const anonymBilde = await lagOkt(basis).hent(`${BM}/bilde/toppbilde`);
    sjekk('ikke innlogget: til innloggingen', [anonymBilde.status, (anonymBilde.sted || '').endsWith('/logg-inn')], [302, true]);
    sjekk('ukjent type og et møte i en annen organisasjon: 404',
        [(await hentBilde(admin, bildeMote, 'constructor')).status, (await hentBilde(admin, bildeMote, '__proto__')).status, (await hentBilde(admin, Bo.m1, 'toppbilde')).status], [404, 404, 404]);
    await lastOppBilde(admin, `${M(Bo.m1)}/planbilde/toppbilde`, png);
    sjekk('et møte i en annen organisasjon kan ikke få bilde', (await meetingsRepo.finn(Bo.tenantId, Bo.m1)).planToppbilde, null);

    const iSiden = (html) => [html.includes(`class="plan-toppbilde" src="${BM}/bilde/toppbilde?v=${bilderNa.planToppbilde.slice(0, 8)}"`), html.includes(`class="plan-logo" src="${BM}/bilde/logo?v=${bilderNa.planLogo.slice(0, 8)}"`)];
    sjekk('møtesiden og utskriften viser begge', [iSiden((await okter.medlem.hent(BM)).tekst), iSiden((await admin.hent(BM + '/program')).tekst)], [[true, true], [true, true]]);
    let pdfBilder = await admin.hent(`${BM}/program.pdf`, { binaer: true });
    sjekk('PDF-en bygger inn begge: PNG med gjennomsiktighet gir to objekter, JPEG ett', [pdfBilder.status, (pdfBilder.data.toString('latin1').match(/\/Subtype \/Image/g) || []).length], [200, 3]);
    sjekk('...og teksten står under bildene', pdfLinjer(pdfBilder.data).includes('Julekonsert'), true);

    const forrigeFil = bilderNa.planToppbilde;
    await lastOppBilde(admin, `${BM}/planbilde/toppbilde`, lagPng({ bredde: 80, hoyde: 10, farge: 2 }));
    bilderNa = await bm();
    sjekk('et nytt bilde erstatter det gamle, også på disken', [bilderNa.planToppbilde !== forrigeFil, fs.existsSync(bildesti(forrigeFil)), fs.existsSync(bildesti(bilderNa.planToppbilde))], [true, false, true]);

    // Filen borte fra disken: PDF-en må fortsatt lages, og bildet gir 404.
    fs.unlinkSync(bildesti(bilderNa.planToppbilde));
    pdfBilder = await admin.hent(`${BM}/program.pdf`, { binaer: true });
    const borteBilde = await hentBilde(admin, bildeMote, 'toppbilde');
    sjekk('fila er borte fra disken: PDF-en lages likevel, og bildet gir 404 som ikke huskes',
        [pdfBilder.status, (pdfBilder.data.toString('latin1').match(/\/Subtype \/Image/g) || []).length, borteBilde.status, borteBilde.headers.get('cache-control')], [200, 1, 404, 'no-store']);

    // Organisasjonens egne, under Merkevare
    const MV = `${A.B}/admin-merkevare`;
    const orgBilder = async () => (await pool.query('SELECT plan_toppbilde, plan_logo FROM tenant_settings WHERE tenant_id = ?', [A.tenantId]))[0][0];
    r = await lastOppBilde(okter.ansatt, `${MV}/bilde/logo`, png, undefined, undefined, csrf.ansatt);
    sjekk('bare admin kan legge dem inn for hele organisasjonen', [r.status, (await orgBilder()).plan_logo], [403, null]);
    await lastOppBilde(admin, `${MV}/bilde/logo`, png, undefined, undefined, 'a'.repeat(64));
    sjekk('...med riktig CSRF-token', (await orgBilder()).plan_logo, null);
    r = await lastOppBilde(admin, `${MV}/bilde/logo`, odelagte['ugyldig linjefilter']);
    sjekk('...og et ødelagt bilde avvises her også', [(r.sted || '').includes('bildeFeil=bilde'), (await orgBilder()).plan_logo], [true, null]);
    await lastOppBilde(admin, `${MV}/bilde/logo`, png);
    await lastOppBilde(admin, `${MV}/bilde/toppbilde`, lagPng({ bredde: 80, hoyde: 10 }));
    const org = await orgBilder();
    const utenEgne = await lagTidsmote('Vanlig søndag', [['Sang', 5]]);
    vist = (await okter.medlem.hent(M(utenEgne))).tekst;
    sjekk('alle planer uten egne bilder bruker organisasjonens',
        [vist.includes(`${M(utenEgne)}/bilde/logo?v=${org.plan_logo.slice(0, 8)}`), vist.includes(`${M(utenEgne)}/bilde/toppbilde?v=${org.plan_toppbilde.slice(0, 8)}`),
            (await hentBilde(okter.medlem, utenEgne, 'logo')).data.equals(png), ((await admin.hent(`${M(utenEgne)}/program.pdf`, { binaer: true })).data.toString('latin1').match(/\/Subtype \/Image/g) || []).length],
        [true, true, true, 4]);
    vist = (await admin.hent(`${M(utenEgne)}/rediger`)).tekst;
    sjekk('...og redigeringen viser dem, med beskjed om hvor de kommer fra', [vist.includes(nbTekst['planbilde.fraMerkevare']), vist.includes(`${M(utenEgne)}/planbilde/logo/fjern`)], [true, false]);
    await lastOppBilde(admin, `${M(utenEgne)}/planbilde/logo`, JPEG, 'spesiell.jpg', 'image/jpeg');
    sjekk('et spesielt møte kan ha sin egen, som går foran', (await hentBilde(okter.medlem, utenEgne, 'logo')).headers.get('content-type'), 'image/jpeg');
    const egenFil = (await meetingsRepo.finn(A.tenantId, utenEgne)).planLogo;
    await admin.post(`${M(utenEgne)}/planbilde/logo/fjern`, { csrf: csrf.admin });
    sjekk('...fjernes den, er fila borte og organisasjonens tilbake', [fs.existsSync(bildesti(egenFil)), (await hentBilde(okter.medlem, utenEgne, 'logo')).data.equals(png), fs.existsSync(bildesti(org.plan_logo))], [false, true, true]);
    vist = (await admin.hent(MV)).tekst;
    sjekk('Merkevare viser bildene med forhåndsvisning', vist.includes(`${MV}/bilde/logo?v=${org.plan_logo.slice(0, 8)}`), true);
    sjekk('...og forhåndsvisningen er bare for admin', [(await admin.hent(`${MV}/bilde/logo`)).status, (await okter.ansatt.hent(`${MV}/bilde/logo`)).status, (await hentBilde(okter.ansatt, utenEgne, 'logo')).status], [200, 403, 200]);
    await tenantsRepo.settModulerAv(A.tenantId, 'master', ['kjoreplan']);
    const skjultBilde = [(await hentBilde(okter.medlem, utenEgne, 'logo')).status, (await okter.medlem.hent(M(utenEgne))).tekst.includes('plan-logo'), (await admin.hent(`${MV}/bilde/logo`)).status, (await admin.hent(MV)).tekst.includes('id="planbilder"')];
    await tenantsRepo.settModulerAv(A.tenantId, 'master', []);
    sjekk('uten modulen Kjøreplan: bildene er stengt og skjult', skjultBilde, [404, false, 404, false]);
    await admin.post(`${MV}/bilde/logo/fjern`, { csrf: csrf.admin });
    sjekk('fjernes organisasjonens logo, er fila borte', [(await orgBilder()).plan_logo, fs.existsSync(bildesti(org.plan_logo))], [null, false]);
    await admin.post(`${MV}/bilde/toppbilde/fjern`, { csrf: csrf.admin });

    // Et slettet møte rydder etter seg: øvelsens filer og bildene.
    await lastOppBilde(admin, `${M(slettes)}/planbilde/toppbilde`, png);
    const slettesBilde = (await meetingsRepo.finn(A.tenantId, slettes)).planToppbilde;
    await admin.post(`${A.B}/admin/slett-mote`, { csrf: csrf.admin, id: slettes });
    sjekk('et slettet møte tar med seg filene på øvelsens punkter og bildene', [await meetingsRepo.finn(A.tenantId, slettes), fs.existsSync(slettesFil.sti), fs.existsSync(bildesti(slettesBilde))], [null, false, false]);

    // ---------------------------------------------------------------
    overskrift('Flere tilganger på samme person');
    // ---------------------------------------------------------------
    sjekk('den sterkeste blir tilgangen, uansett rekkefølge, resten står som ekstra',
        [lesTilganger(['sondagsskoleleder', 'moteleder']), lesTilganger(['moteleder', 'sondagsskoleleder']), lesTilganger(['admin', 'sondagsskoleleder', 'ansatt'])],
        [{ rolle: 'moteleder', ekstra: ['sondagsskoleleder'] }, { rolle: 'moteleder', ekstra: ['sondagsskoleleder'] }, { rolle: 'admin', ekstra: ['ansatt', 'sondagsskoleleder'] }]);
    sjekk('ingenting krysset av, «member» og ukjente verdier er vanlig bruker, og én alene virker som før',
        [lesTilganger(undefined), lesTilganger('member'), lesTilganger(['hacker', 'superadmin']), lesTilganger('ansatt'), lesTilganger(['member', 'moteleder'])],
        [{ rolle: 'member', ekstra: [] }, { rolle: 'member', ekstra: [] }, { rolle: 'member', ekstra: [] }, { rolle: 'ansatt', ekstra: [] }, { rolle: 'moteleder', ekstra: [] }]);
    sjekk('alleTilganger leser det MariaDB gir tilbake', [alleTilganger({ rolle: 'moteleder', ekstra_tilganger: 'sondagsskoleleder' }), alleTilganger({ rolle: 'member', ekstra_tilganger: '' })], [['moteleder', 'sondagsskoleleder'], ['member']]);

    const P = `${A.B}/admin-personer`;
    const friSkjema = (okt, csrfVerdi, tilganger) => okt.post(`${P}/lagre`, new URLSearchParams([
        ['csrf', csrfVerdi], ['id', String(A.fri)], ['navn', 'Frida Fri'], ['epost', `fri@${A.slug}.local`], ...tilganger.map((x) => ['rolle', x]),
    ]));
    const friRad = async () => { const [[rad]] = await pool.query('SELECT rolle, ekstra_tilganger FROM users WHERE id = ?', [A.fri]); return [rad.rolle, rad.ekstra_tilganger]; };
    const friFar = async () => [(await friOkt.hent(A.B + '/sondagsskole')).status, (await friOkt.hent(`${M(festId)}/rediger`)).status, (await friOkt.hent(P)).status];
    await staffingRepo.opprett(A.tenantId, 'Barnekor', 'sondagsskole');

    sjekk('vanlig bruker: verken søndagsskolen eller møteredigeringen', [await friRad(), await friFar()], [['member', ''], [403, 403, 403]]);
    await friSkjema(admin, csrf.admin, ['sondagsskoleleder']);
    sjekk('bare søndagsskoleleder: søndagsskolen, ikke redigeringen', [await friRad(), await friFar()], [['sondagsskoleleder', ''], [200, 403, 403]]);
    r = await friSkjema(admin, csrf.admin, ['sondagsskoleleder', 'moteleder']);
    sjekk('begge krysset av: møteleder + søndagsskoleleder, og begge sidene åpner seg med én gang', [r.status, await friRad(), await friFar()], [302, ['moteleder', 'sondagsskoleleder'], [200, 200, 403]]);
    vist = (await admin.hent(P)).tekst;
    const friRadHtml = vist.slice(vist.indexOf('Frida Fri'), vist.indexOf('Frida Fri') + 500);
    sjekk('personlista viser begge', [friRadHtml.includes(`>${nbTekst['niva.moteleder']}<`), friRadHtml.includes(`>${nbTekst['niva.sondagsskoleleder']}<`)], [true, true]);
    vist = (await admin.hent(`${P}?rediger=${A.fri}`)).tekst;
    sjekk('skjemaet har begge krysset av, og ingen andre',
        [/rediger-tilgang-moteleder"[^>]*\bchecked/.test(vist), /rediger-tilgang-sondagsskoleleder"[^>]*\bchecked/.test(vist), /rediger-tilgang-ansatt"[^>]*\bchecked/.test(vist), /rediger-tilgang-admin"[^>]*\bchecked/.test(vist)], [true, true, false, false]);
    vist = (await admin.hent(A.B + '/admin-aktivitet')).tekst;
    sjekk('aktivitetsloggen viser hva tilgangen ble', vist.includes(`${nbTekst['niva.moteleder']} + ${nbTekst['niva.sondagsskoleleder']}`), true);
    const tilgangslogg = async () => Number((await pool.query("SELECT COUNT(*) AS n FROM aktivitetslogg WHERE tenant_id = ? AND handling = 'person.rolle'", [A.tenantId]))[0][0].n);
    const loggFor = await tilgangslogg();
    await friSkjema(admin, csrf.admin, ['moteleder', 'sondagsskoleleder']);
    const loggUendret = await tilgangslogg();
    await friSkjema(admin, csrf.admin, ['moteleder']);
    const loggEndret = await tilgangslogg();
    await friSkjema(admin, csrf.admin, ['moteleder', 'sondagsskoleleder']);
    sjekk('ingen endring logges ikke, men en endring i bare den ekstra gjør det', [loggUendret - loggFor, loggEndret - loggFor], [0, 1]);
    r = await friSkjema(okter.ansatt, csrf.ansatt, ['moteleder', 'sondagsskoleleder', 'admin']);
    sjekk('en ansatt kan ikke krysse av for admin, heller ikke sammen med noe annet', [(r.sted || '').includes('feil=rolle'), await friRad()], [true, ['moteleder', 'sondagsskoleleder']]);
    vist = (await okter.ansatt.hent(`${P}?rediger=${A.fri}`)).tekst;
    sjekk('...får ikke valget på siden', [vist.includes('rediger-tilgang-ansatt'), vist.includes('rediger-tilgang-admin')], [true, false]);
    await friSkjema(okter.ansatt, csrf.ansatt, ['ansatt', 'sondagsskoleleder']);
    sjekk('...men kan gi det de selv har', await friRad(), ['ansatt', 'sondagsskoleleder']);
    await admin.post(`${P}/lagre`, { csrf: csrf.admin, id: String(A.fri), navn: 'Frida Fri', epost: `fri@${A.slug}.local`, rolle: 'moteleder' });
    sjekk('ett valg alene (som før): de andre fjernes', await friRad(), ['moteleder', '']);
    await friSkjema(admin, csrf.admin, []);
    sjekk('alt fjernet: vanlig bruker, og tilgangen er borte med én gang', [await friRad(), await friFar()], [['member', ''], [403, 403, 403]]);
    await admin.post(`${P}/inviter`, new URLSearchParams([['csrf', csrf.admin], ['navn', 'Emilie Test'], ['epost', `emilie@${A.slug}.local`], ['rolle', 'sondagsskoleleder'], ['rolle', 'moteleder']]));
    const [[invitert]] = await pool.query('SELECT rolle, ekstra_tilganger FROM users WHERE tenant_id = ? AND epost = ?', [A.tenantId, `emilie@${A.slug}.local`]);
    sjekk('en ny person kan inviteres med flere tilganger', [invitert.rolle, invitert.ekstra_tilganger], ['moteleder', 'sondagsskoleleder']);

    // ---------------------------------------------------------------
    overskrift('Program-PDF-en: på brukerens språk, og med tegnene brukerne skriver');
    // ---------------------------------------------------------------
    // Til 1.66.1 var den norsk for alle, og «Paweł» ble til søppeltegn uten at noe feilet.
    const pdfTekst = async (okt, id) => {
        const svar = await okt.hent(M(id) + '/program.pdf', { binaer: true });
        return { status: svar.status, linjer: pdfLinjer(svar.data), data: svar.data };
    };
    // Ansatt leser engelsk (det er språket i økten fra innloggingen), admin fortsatt norsk.
    await usersRepo.settSprak(A.tenantId, A.ansatt, 'en');
    const engelsk = await loggInn(basis, A, 'ansatt');
    await usersRepo.settSprak(A.tenantId, A.ansatt, null);

    const bemannet = await lagTidsmote('Pinsemøte', [['Velkommen', 5]]);
    await meetingsRepo.leggTilPunkt(A.tenantId, bemannet, { tittel: 'Lovsang', type: 'sang', varighetMin: 10, notat: 'Husk gitar' });
    await pool.query('INSERT INTO tildelinger (meeting_id, role_id, user_id) VALUES (?, ?, ?)', [bemannet, A.lyd, A.fri]);

    const iEngelsk = (await pdfTekst(engelsk, bemannet)).linjer;
    // Fasiten er skrevet ut her, ikke hentet fra formaterDato: testen skal feile om den kalles uten språk.
    sjekk('engelsk bruker: overskriftene, datoen, typene, «min» og «Ferdig ca.» er engelske',
        [enTekst['program.medvirkende'], enTekst['motenav.program'], 'Sunday, 7 June 2099 · 11:00', 'OTHER', 'SONG', 'Velkommen', '5 min', 'Lovsang', '10 min', enTekst['live.ferdigCa']]
            .map((tekst) => iEngelsk.includes(tekst)),
        [true, true, true, true, true, true, true, true, true, true]);
    await meetingsRepo.settOvelse(A.tenantId, bemannet, { dato: '2099-06-06', tid: '18:00' });
    await meetingsRepo.leggTilPunkt(A.tenantId, bemannet, { tittel: 'Lydsjekk', type: 'annet', varighetMin: 20, erOvelse: true });
    const engelskOvelse = pdfLinjer((await engelsk.hent(`${M(bemannet)}/program.pdf?del=ovelse`, { binaer: true })).data);
    sjekk('bare øvelsen på engelsk: overskrift og dato', [engelskOvelse.includes(enTekst['ovelse.tittel']), engelskOvelse.includes('Saturday, 6 June 2099 · 18:00')], [true, true]);
    await meetingsRepo.fjernOvelse(A.tenantId, bemannet);
    const norskeOrd = [nbTekst['program.medvirkende'], nbTekst['live.ferdigCa'], 'Søndag', 'juni', nbTekst['type.annet'].toUpperCase(), nbTekst['type.sang'].toUpperCase(), nbTekst['mote.ingenPunkter']];
    sjekk('...og ingen norske ord står igjen', iEngelsk.filter((l) => norskeOrd.some((o) => l.includes(o))), []);
    sjekk('...det brukerne selv har skrevet, står urørt', ['Pinsemøte', 'Husk gitar', 'LYD', 'Frida Fri'].map((tekst) => iEngelsk.includes(tekst)), [true, true, true, true]);
    sjekk('uten punkter: den engelske teksten', (await pdfTekst(engelsk, tomtMote)).linjer.includes(enTekst['mote.ingenPunkter']), true);
    const iNorsk = (await pdfTekst(admin, bemannet)).linjer;
    sjekk('norsk bruker får fortsatt norsk, med norsk dato',
        [nbTekst['program.medvirkende'], 'Søndag 7. juni 2099 · 11:00', 'ANNET', 'SANG', nbTekst['live.ferdigCa']].map((tekst) => iNorsk.includes(tekst)), [true, true, true, true, true]);
    sjekk('uten punkter: den norske teksten', (await pdfTekst(admin, tomtMote)).linjer.includes(nbTekst['mote.ingenPunkter']), true);

    // Polsk og ukrainsk i alt brukerne skriver selv: tittel, notat, punkt, navn, rolle og organisasjon.
    const [[orgNavn]] = await pool.query('SELECT site_navn FROM tenant_settings WHERE tenant_id = ?', [A.tenantId]);
    await pool.query('UPDATE tenant_settings SET site_navn = ? WHERE tenant_id = ?', ['Kościół Łódź', A.tenantId]);
    const { id: polskPerson } = await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'Paweł Łukasz', epost: `pawel@${A.slug}.local`, rolle: 'member' });
    const { id: ukrainskPerson } = await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'Ґалина Їжак', epost: `halyna@${A.slug}.local`, rolle: 'member' });
    await staffingRepo.opprett(A.tenantId, 'Світло');
    const lysUk = (await staffingRepo.hentAlle(A.tenantId)).find((r) => r.navn === 'Світло').id;
    const flerspraklig = await meetingsRepo.opprett(A.tenantId, { dato: '2099-06-14', tid: '11:00', tittel: 'Nabożeństwo świąteczne', notat: 'Святкове богослужіння' });
    await meetingsRepo.leggTilPunkt(A.tenantId, flerspraklig, { tittel: 'Пісня: Отче наш', type: 'sang', varighetMin: 4, notat: 'Żółć gęślą jaźń' });
    await pool.query('INSERT INTO tildelinger (meeting_id, role_id, user_id) VALUES (?, ?, ?), (?, ?, ?)', [flerspraklig, A.lyd, polskPerson, flerspraklig, lysUk, ukrainskPerson]);
    const fler = await pdfTekst(admin, flerspraklig);
    sjekk('polsk og ukrainsk i titler, navn og roller kommer ut som det ble skrevet',
        ['KOŚCIÓŁ ŁÓDŹ', 'Nabożeństwo świąteczne', 'Paweł Łukasz', 'Ґалина Їжак', 'СВІТЛО', 'Пісня: Отче наш', '4 min', 'Żółć gęślą jaźń'].map((tekst) => fler.linjer.includes(tekst)),
        [true, true, true, true, true, true, true, true]);
    sjekk('...og notatet, etter datoen', fler.linjer.some((l) => l.endsWith('· 11:00 · Святкове богослужіння')), true);
    sjekk('...uten et eneste tegn fonten mangler', fler.linjer.filter((l) => l.includes('\0')), []);
    const kilde = fler.data.toString('latin1');
    sjekk('fontene er bygget inn, og Helvetica er ikke med', [(kilde.match(/\/FontFile2 /g) || []).length, /\/BaseFont \/Helvetica/.test(kilde)], [3, false]);
    sjekkSant(`...som delmengder: PDF-en er liten (${Math.round(fler.data.length / 1024)} KB, de tre fontfilene er 1,2 MB)`, fler.data.length < 100 * 1024);
    await pool.query('UPDATE tenant_settings SET site_navn = ? WHERE tenant_id = ?', [orgNavn.site_navn, A.tenantId]);

    // Skrift fonten ikke har, skal bli en firkant, ikke en feilside.
    const ukjentSkrift = await lagTidsmote('中文 🎵 Lovsang', [['日本語 Sang', 5]]);
    const ukjent = await pdfTekst(admin, ukjentSkrift);
    sjekk('tegn fonten ikke har: PDF-en lages likevel, og resten av teksten står der',
        [ukjent.status, ukjent.linjer.some((l) => l.endsWith(' Lovsang')), ukjent.linjer.some((l) => l.includes('\0') && l.endsWith(' Sang'))], [200, true, true]);

    // ---------------------------------------------------------------
    overskrift('Sangbiblioteket: hvem som får, og CSRF');
    // ---------------------------------------------------------------
    const S = `${A.B}/admin-sanger`;
    const filS1 = await leggFil(A.tenantId, { sangId: A.s1, navn: 'Amazing Grace æøå.pdf' });
    async function tilstandSanger() {
        const [s] = await pool.query('SELECT id, tittel, artist, arkivert, chordpro_tekst, standard_toneart FROM sanger WHERE tenant_id = ? ORDER BY id', [A.tenantId]);
        const [a] = await pool.query('SELECT id, sang_id, navn, er_standard FROM sang_arrangementer WHERE tenant_id = ? ORDER BY id', [A.tenantId]);
        const [v] = await pool.query('SELECT id, sang_id, rekkefolge FROM kjoreplan_vedlegg WHERE tenant_id = ? AND sang_id IS NOT NULL ORDER BY id', [A.tenantId]);
        return JSON.stringify({ s, a, v, fil: fs.existsSync(filS1.sti) });
    }
    const sangRuter = [
        ['/ny', { tittel: 'Ny sang' }],
        [`/${A.s1}/lagre`, { tittel: 'Endret', chordproTekst: 'x' }],
        [`/${A.s1}/arkiver`, {}],
        [`/${A.s1}/slett`, {}],
        [`/${A.s1}/arrangement`, { navn: 'Nytt' }],
        [`/${A.s1}/arrangement/${A.arr1}/lagre`, { navn: 'Endret' }],
        [`/${A.s1}/arrangement/${A.arr1}/standard`, {}],
        [`/${A.s1}/arrangement/${A.arr1}/slett`, {}],
        [`/${A.s1}/vedlegg`, { vedleggType: 'node' }],
        [`/${A.s1}/vedlegg/${filS1.id}/slett`, {}],
        [`/${A.s1}/vedlegg/sorter`, { rekkefolge: String(filS1.id) }],
    ];
    const sFor = await tilstandSanger();
    const csrfFor = (n) => csrf[n] || csrf.admin;
    const stengtUte = [];
    const sUtenCsrf = [];
    for (const [sti, felter] of sangRuter) {
        for (const n of ['medlem', 'moteleder']) {
            const svar = await okter[n].post(S + sti, { ...felter, csrf: csrfFor(n) });
            if (svar.status !== 403 || (await tilstandSanger()) !== sFor) stengtUte.push(`${n} ${sti}`);
        }
        await admin.post(S + sti, felter);
        if ((await tilstandSanger()) !== sFor) sUtenCsrf.push(sti);
    }
    sjekk('medlem og møteleder får 403 på hvert skjema i sangbiblioteket, og ingenting endres', stengtUte, []);
    sjekk('admin uten CSRF-token: ingenting endres', sUtenCsrf, []);
    sjekk('...og biblioteket selv er stengt for møtelederen', (await okter.moteleder.hent(S)).status, 403);

    // ---------------------------------------------------------------
    overskrift('Sangbiblioteket: sanger, arrangementer og filer');
    // ---------------------------------------------------------------
    const sang = async (id) => (await pool.query('SELECT tittel, artist, ccli_nummer, standard_toneart, chordpro_tekst, arkivert FROM sanger WHERE id = ?', [id]))[0][0];
    const ansatt = okter.ansatt;
    r = await ansatt.post(S + '/ny', { csrf: csrf.ansatt, tittel: 'Ny <i>sang</i>', artist: 'Ukjent', ccliNummer: '123', standardToneart: 'D', chordproTekst: '[D]Hei' });
    const nyId = Number(new URL(r.sted || '/', basis).searchParams.get('vis'));
    sjekk('en ansatt lager en sang', await sang(nyId), { tittel: 'Ny <i>sang</i>', artist: 'Ukjent', ccli_nummer: '123', standard_toneart: 'D', chordpro_tekst: '[D]Hei', arkivert: 0 });
    const liste = (await admin.hent(S + '?vis=' + nyId)).tekst;
    sjekk('tittelen vises som tekst', [liste.includes('Ny &lt;i&gt;sang&lt;/i&gt;'), liste.includes('Ny <i>sang</i>')], [true, false]);
    const antallSanger = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM sanger WHERE tenant_id = ?', [A.tenantId]))[0][0].n);
    const fsang = await antallSanger();
    r = await admin.post(S + '/ny', { csrf: csrf.admin, tittel: '  ' });
    sjekk('uten tittel: ingen sang, og beskjed om hvorfor', [await antallSanger(), (r.sted || '').endsWith('feil=tittel')], [fsang, true]);
    await admin.post(S + `/${A.s1}/lagre`, { csrf: csrf.admin, tittel: 'Amazing Grace', artist: 'John Newton', standardToneart: 'A' });
    sjekk('et skjema uten akkordark-feltet sletter ikke akkordarket', [(await sang(A.s1)).standard_toneart, (await sang(A.s1)).chordpro_tekst], ['A', '[G]Amazing grace']);
    const bSang = await sang(Bo.s1);
    await admin.post(S + `/${Bo.s1}/lagre`, { csrf: csrf.admin, tittel: 'Kapret' });
    await admin.post(S + `/${Bo.s1}/slett`, { csrf: csrf.admin });
    sjekk('en sang i en annen organisasjon kan verken endres eller slettes', await sang(Bo.s1), bSang);
    await admin.post(S + `/${nyId}/arkiver`, { csrf: csrf.admin });
    const arkivert = (await sang(nyId)).arkivert;
    const [[loggArkiv]] = await pool.query("SELECT COUNT(*) AS n FROM aktivitetslogg WHERE tenant_id = ? AND handling = 'sang.arkivert'", [A.tenantId]);
    sjekk('arkivering logges', [arkivert, Number(loggArkiv.n)], [1, 1]);
    sjekk('møtelederen har ikke søket heller (det ligger under biblioteket)', (await okter.moteleder.hent(`${A.B}/admin-sanger/sok?q=a`)).status, 403);
    const sokAdmin = JSON.parse((await admin.hent(`${S}/sok?q=${encodeURIComponent('Amazing')}`)).tekst);
    sjekk('søket i sangvelgeren gir bare egne sanger, uten arkiverte', sokAdmin.map((x) => x.id), [A.s1]);
    await admin.post(S + `/${nyId}/arkiver`, { csrf: csrf.admin });
    sjekk('...og en arkivert sang hentes fram igjen', (await sang(nyId)).arkivert, 0);

    const arrangementer = async (sangId) => (await pool.query('SELECT id, navn, toneart, er_standard FROM sang_arrangementer WHERE sang_id = ? ORDER BY id', [sangId]))[0];
    await admin.post(S + `/${A.s1}/arrangement`, { csrf: csrf.admin, navn: 'Lang', toneart: 'Bb' });
    await admin.post(S + `/${A.s1}/arrangement`, { csrf: csrf.admin, navn: ' ' });
    let arr = await arrangementer(A.s1);
    sjekk('et arrangement legges til (og ikke uten navn)', arr.map((a) => [a.navn, a.toneart]), [['Kort', null], ['Lang', 'Bb']]);
    await admin.post(S + `/${A.s1}/arrangement/${A.arr1}/lagre`, { csrf: csrf.admin, navn: 'Kort versjon', toneart: 'G' });
    await admin.post(S + `/${A.s1}/arrangement/${A.arr2}/lagre`, { csrf: csrf.admin, navn: 'Kapret' });
    await admin.post(S + `/${A.s1}/arrangement/${Bo.arr1}/lagre`, { csrf: csrf.admin, navn: 'Kapret' });
    const arr2 = (await arrangementer(A.s2))[0];
    const arrB = (await arrangementer(Bo.s1))[0];
    sjekk('et arrangement endres — men ikke et som hører til en annen sang eller organisasjon',
        [(await arrangementer(A.s1))[0].navn, arr2.navn, arrB.navn], ['Kort versjon', 'Vanlig', 'Kort']);
    await admin.post(S + `/${A.s1}/arrangement/${arr[1].id}/standard`, { csrf: csrf.admin });
    sjekk('ett arrangement er standard', (await arrangementer(A.s1)).map((a) => Number(a.er_standard)), [0, 1]);
    const punktMedArr = (await punkterI(A.m1)).find((p) => p.arrangement_id === A.arr1);
    await admin.post(S + `/${A.s1}/arrangement/${A.arr1}/slett`, { csrf: csrf.admin });
    const etterArr = (await punkterI(A.m1)).find((p) => p.id === punktMedArr.id);
    sjekk('et arrangement slettes; møtepunktet som brukte det, står igjen med sangen',
        [(await arrangementer(A.s1)).length, etterArr && etterArr.sang_id, etterArr && etterArr.arrangement_id], [1, A.s1, null]);

    const sangVedlegg = async (sangId) => (await pool.query('SELECT id, opprinnelig_navn, lagret_filnavn FROM kjoreplan_vedlegg WHERE sang_id = ? ORDER BY rekkefolge, id', [sangId]))[0];
    const fdSang = new FormData();
    fdSang.append('csrf', csrf.admin);
    fdSang.append('vedleggType', 'node');
    fdSang.append('etikett', '');
    fdSang.append('fil', new Blob([PDF], { type: 'application/pdf' }), 'Blest æøå.pdf');
    r = await admin.post(S + `/${A.s2}/vedlegg`, fdSang);
    const s2Fil = (await sangVedlegg(A.s2))[0];
    sjekk('en fil legges på en sang', [s2Fil && s2Fil.opprinnelig_navn, !!s2Fil && fs.existsSync(vedlegg.stiTilSang(A.tenantId, A.s2, s2Fil.lagret_filnavn))], ['Blest æøå.pdf', true]);
    const hentet = await admin.hent(S + `/${A.s1}/vedlegg/${filS1.id}`, { binaer: true });
    sjekk('filen vises med riktig type, nosniff og navnet i UTF-8', [
        hentet.status, hentet.headers.get('content-type'), hentet.headers.get('x-content-type-options'),
        hentet.headers.get('content-disposition'), hentet.data.equals(PDF),
    ], [200, 'application/pdf', 'nosniff', `inline; filename*=UTF-8''${encodeURIComponent('Amazing Grace æøå.pdf')}`, true]);
    sjekk('en fil som hører til en annen sang: 404', (await admin.hent(S + `/${A.s2}/vedlegg/${filS1.id}`)).status, 404);
    const nbS = require('../locales/nb.json');
    const storSide = (await admin.hent(`${S}?vis=${A.s1}&vedleggFeil=stor`)).tekst;
    const lurtS = (await admin.hent(`${S}?vis=${A.s1}&vedleggFeil=${encodeURIComponent('Kontoen din er sperret')}`)).tekst;
    const renS = (await admin.hent(`${S}?vis=${A.s1}`)).tekst;
    const bokser = (html) => (html.match(/class="melding feil"/g) || []).length;
    sjekk('i biblioteket også: koden blir oversatt tekst, og vilkårlig tekst vises aldri (heller ikke en tom boks)',
        [storSide.includes(nbS['vedlegg.feil.stor'].replace('{mb}', '1')), lurtS.includes('Kontoen din er sperret'), bokser(lurtS) - bokser(renS)], [true, false, 0]);
    const fremmed = await leggFil(A.tenantId, { punktId: p2, navn: 'punkt.pdf' });
    await admin.post(S + `/${A.s1}/vedlegg/${fremmed.id}/slett`, { csrf: csrf.admin });
    sjekk('en fil på et møtepunkt kan ikke slettes fra biblioteket', fs.existsSync(fremmed.sti), true);
    const punktMedSang2 = await (async () => {
        await meetingsRepo.leggTilPunkt(A.tenantId, A.m1, { tittel: 'Blest Be the Tie', type: 'sang', sangId: A.s2 });
        return (await punkterI(A.m1)).at(-1);
    })();
    await admin.post(S + `/${A.s2}/slett`, { csrf: csrf.admin });
    const etterSlett = (await punkterI(A.m1)).find((p) => p.id === punktMedSang2.id);
    sjekk('en sang slettes med filene; møtepunktet står igjen med tittelen, uten kobling', [
        !!(await sang(A.s2)), fs.existsSync(vedlegg.stiTilSang(A.tenantId, A.s2, s2Fil.lagret_filnavn)), etterSlett.tittel, etterSlett.sang_id,
    ], [false, false, 'Blest Be the Tie', null]);

    // ---------------------------------------------------------------
    overskrift('CCLI-rapporten og CSV-eksporten');
    // ---------------------------------------------------------------
    const formel = '=HYPERLINK("http://angriper.test","Klikk")';
    const formelSang = await sangerRepo.opprett(A.tenantId, { tittel: formel, artist: '@SUM(1)' }, null);
    await meetingsRepo.leggTilPunkt(A.tenantId, A.m1, { tittel: 'Formelsangen', type: 'sang', sangId: formelSang });
    await meetingsRepo.leggTilPunkt(Bo.tenantId, Bo.m1, { tittel: 'B sin sang', type: 'sang', sangId: Bo.s1 });
    const csv = (await admin.hent(`${S}/rapport.csv?fra=2099-01-01&til=2099-12-31`)).tekst;
    const linjer = csv.replace(/^﻿/, '').split('\r\n');
    const formelLinje = linjer.find((l) => l.includes('HYPERLINK')) || '';
    sjekk('en tittel som begynner med = eller @ blir aldri en formel i regnearket', [/^"?'=/.test(formelLinje), /;"?'@SUM/.test(formelLinje)], [true, true]);
    sjekk('rapporten har bare egne sanger', [csv.includes('Amazing Grace'), linjer.filter((l) => l.startsWith('Amazing Grace')).length], [true, 1]);
    sjekk('tilCsv: formeltegn får en apostrof foran, vanlige tall og tekst står urørt',
        tilCsv([{ a: '=1+1' }, { a: '+47 12 34 56 78' }, { a: '-5' }, { a: '@SUM(A1)' }, { a: '\tTAB' }, { a: '12' }, { a: 'vanlig; tekst' }], ['a']).split('\r\n').slice(1, 8),
        ["'=1+1", "'+47 12 34 56 78", '-5', "'@SUM(A1)", "'\tTAB", '12', '"vanlig; tekst"']);
    sjekkSant('filen på punktet i den andre organisasjonen er urørt hele veien', fs.existsSync(filB.sti));
}

(async () => {
    let kode = 0;
    let server = null;
    try {
        const gamle = await ryddBort();
        if (gamle > 0) console.log(`(ryddet bort ${gamle} testorganisasjon(er) fra en tidligere kjøring)`);
        const A = await lagOrganisasjon('a');
        const Bo = await lagOrganisasjon('b');
        server = await startServer({ UPLOADS_MAKS_MB: '1', PLANBILDE_MAKS_KB: '100' });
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
