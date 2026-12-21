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
const besokRepo = require('../src/repos/besokstall');
const forslagRepo = require('../src/bemanningsforslag');
const sangerRepo = require('../src/repos/sanger');
const arrRepo = require('../src/repos/arrangementer');
const malerRepo = require('../src/repos/kjoreplanMaler');
const vedleggRepo = require('../src/repos/kjoreplanVedlegg');
const utilgjengelighetRepo = require('../src/repos/utilgjengelighet');
const vedlegg = require('../src/vedlegg');
const { tilCsv } = require('../src/eksport');
const { punktTider, iDag } = require('../src/helpers');
const nbTekst = require('../locales/nb.json');
const enTekst = require('../locales/en.json');
const { lagTeller, lagOkt, csrfFra, startServer, pdfLinjer, lagPng, JPEG } = require('./testhjelp');
const planbilder = require('../src/planbilder');
const WebSocket = require('ws');
const { verifiserLiveToken } = require('../src/liveAuth');
const styringRepo = require('../src/repos/styring');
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
        const [m] = await pool.query('SELECT id, dato, tid, tittel, notat, aktivt_punkt_id, aktivt_punkt_startet_at, ovelse_dato, ovelse_tid, live_ovelse, plan_toppbilde, plan_logo, plan_publisert FROM meetings WHERE tenant_id = ? ORDER BY id', [A.tenantId]);
        const [p] = await pool.query(
            `SELECT k.id, k.meeting_id, k.tittel, k.type, k.sang_id, k.arrangement_id, k.toneart, k.rekkefolge, k.er_ovelse, k.varighet_min,
                    k.forelder_id, k.lovsang_fyller
               FROM kjoreplan_items k JOIN meetings m ON m.id = k.meeting_id WHERE m.tenant_id = ? ORDER BY k.id`, [A.tenantId]);
        const [t] = await pool.query('SELECT t.meeting_id, t.role_id, t.user_id FROM tildelinger t JOIN meetings m ON m.id = t.meeting_id WHERE m.tenant_id = ? ORDER BY t.id', [A.tenantId]);
        const [v] = await pool.query('SELECT id, kjoreplan_item_id, sang_id, rekkefolge FROM kjoreplan_vedlegg WHERE tenant_id = ? ORDER BY id', [A.tenantId]);
        const [r] = await pool.query('SELECT k.kjoreplan_item_id, k.role_id FROM kjoreplan_item_roller k JOIN staffing_roles s ON s.id = k.role_id WHERE s.tenant_id = ? ORDER BY 1, 2', [A.tenantId]);
        const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM kjoreplan_maler WHERE tenant_id = ?', [A.tenantId]);
        const [s] = await pool.query('SELECT s.meeting_id, s.user_id, s.onsker_user_id FROM mote_styring s JOIN meetings m ON m.id = s.meeting_id WHERE m.tenant_id = ? ORDER BY s.meeting_id', [A.tenantId]);
        // Rollene og intercomkanalene på møtene (v1.93): et skjema som lager en av dem, skal også fanges når det ikke skal få.
        const [sr] = await pool.query('SELECT id, navn, meeting_id FROM staffing_roles WHERE tenant_id = ? ORDER BY id', [A.tenantId]);
        const [ik] = await pool.query(
            `SELECT k.id, k.navn, k.meeting_id, (SELECT GROUP_CONCAT(kr.role_id ORDER BY kr.role_id) FROM intercom_kanal_roller kr WHERE kr.kanal_id = k.id) AS roller
               FROM intercom_kanaler k WHERE k.tenant_id = ? ORDER BY k.id`, [A.tenantId]);
        return JSON.stringify({ m, p, t, v, r, s, sr, ik, maler: Number(n), filM1: fs.existsSync(filM1.sti) });
    }

    // ---------------------------------------------------------------
    overskrift('Møteredigering: hvem som får, og CSRF');
    // ---------------------------------------------------------------
    const [p1, p2] = A.m1Punkter;
    // En kanal på møtet (v1.93), så «lagre» og «slett» har noe å endre.
    const motekanal = await require('../src/repos/intercom').opprettMoteKanal(A.tenantId, A.m1, 'Fra testen');
    // En bolk på møtet under løkka (v1.106), så skjemaene har en å legge noe i. Slettes etter løkka.
    const lokkeBolk = await meetingsRepo.leggTilPunkt(A.tenantId, A.m1, { tittel: 'Bolk', type: 'bolk' });
    const moteRuter = [
        ['/oppdater-detaljer', { dato: '2099-04-01', tid: '12:00', tittel: 'Endret', notat: 'x' }],
        ['/oppdater-bemanning', { [`rolle_${A.lyd}_personer`]: A.fri }],
        ['/foresla-bemanning', {}],
        ['/legg-til-punkt', { tittel: 'Nytt', type: 'annet' }],
        // Bolker (v1.106): en ny bolk med Lovsang, et punkt inn i en bolk, og et punkt flyttet inn.
        ['/legg-til-punkt', { tittel: 'Ny bolk', type: 'bolk', varighetMin: '15', lovsangFyller: '1', lovsangSkjema: '1' }],
        ['/legg-til-punkt', { tittel: 'I bolken', type: 'sang', bolkId: String(lokkeBolk) }],
        ['/oppdater-punkt', { punktId: p1, tittel: 'Åpning', type: 'annet', bolkId: String(lokkeBolk) }],
        ['/oppdater-punkt', { punktId: lokkeBolk, tittel: 'Bolk', type: 'bolk', lovsangSkjema: '1', lovsangFyller: '1' }],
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
        ['/styring/puls', { be: 'ja' }],
        ['/styring/svar', { svar: 'ja' }],
        ['/styring/slipp', {}],
        ['/styring/punkt', { punktId: p1, tittel: 'Endret i styringen' }],
        ['/styring/nytt-punkt', { tittel: 'Nytt i styringen' }],
        ['/styring/synk', { punktId: p2, startet: '', varigheter: JSON.stringify({ [p1]: 77 }) }],
        // Beskjed til sceneklokka (v1.97): lagres på møtet, så øyeblikksbildet ser den.
        ['/styring/beskjed', { tekst: 'Kutt 2 min', farge: 'rod' }],
        ['/bemanningstype', { navn: 'Kamera' }],
        ['/ovelse', { ovelseDato: '2099-02-28', ovelseTid: '18:00' }],
        ['/ovelse/fjern', {}],
        ['/planbilde/logo', {}],
        ['/planbilde-visning', { skjul: 'tittel' }],
        ['/slutt-tekst', { del: 'mote', tekst: 'Kirkekaffe' }],
        ['/planbilde/logo/fjern', {}],
        // Kjøreplanen som utkast (v1.82): møtet er publisert, så «gjør til utkast» endrer noe.
        ['/publiser', { publisert: '0' }],
        // Intercomkanalene på møtet (v1.93).
        ['/intercom', { navn: 'Kamera/TV' }],
        [`/intercom/${motekanal}/lagre`, { navn: 'Endret', rolle: String(A.lyd) }],
        [`/intercom/${motekanal}/slett`, {}],
    ];
    // Øvelse og bilde på møtet under løkka: uten dem kunne ikke «fjern» endret noe, og testen ikke feilet.
    await meetingsRepo.settOvelse(A.tenantId, A.m1, { dato: '2099-03-01', tid: '09:00' });
    await meetingsRepo.leggTilPunkt(A.tenantId, A.m1, { tittel: 'Lydsjekk', type: 'annet', varighetMin: 20, erOvelse: true });
    await meetingsRepo.settPlanbilde(A.tenantId, A.m1, 'logo', 'finnes-ikke.png');
    await styringRepo.puls(A.tenantId, A.m1, A.admin);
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
    await meetingsRepo.slettPunkt(A.tenantId, A.m1, lokkeBolk);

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
    await admin.post(M(A.m1) + '/oppdater-punkt', { csrf: csrf.admin, punktId: p1, tittel: 'Åpning og bønn', type: 'annet' });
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
    sjekk('kjøreplanen lagres som mal, og sangen arver fortsatt tonearten', [r.sted === M(A.m2) + '/kjoreplan?malLagret=1', nyMal.navn, malPunkter],
        [true, 'Søndag', [{ tittel: 'Velkommen', sang_id: null, toneart: null }, { tittel: 'Amazing Grace', sang_id: A.s1, toneart: null }, { tittel: 'Preken', sang_id: null, toneart: null }]]);
    let antall = (await punkterI(A.m1)).length;
    r = await admin.post(M(A.m1) + '/importer-mal', { csrf: csrf.admin, malId: nyMal.id });
    sjekk('malen settes inn bakerst', [r.sted === M(A.m1) + '/kjoreplan?lagtTil=3', (await punkterI(A.m1)).slice(-3).map((p) => p.tittel)],
        [true, ['Velkommen', 'Amazing Grace', 'Preken']]);
    antall += 3;
    await admin.post(M(A.m1) + '/importer-mal', { csrf: csrf.admin, malId: Bo.malId });
    sjekk('en mal fra en annen organisasjon settes ikke inn', (await punkterI(A.m1)).length, antall);
    r = await admin.post(M(A.m1) + '/kopier-fra-mote', { csrf: csrf.admin, kildeMoteId: A.m2 });
    const kopiert = (await punkterI(A.m1)).slice(-3);
    sjekk('kjøreplanen kopieres fra et annet møte, og en arvet toneart forblir arvet',
        [r.sted === M(A.m1) + '/kjoreplan?lagtTil=3', kopiert.map((p) => [p.tittel, p.sang_id, p.toneart])],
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
    const [planLogg] = await pool.query(
        "SELECT handling, user_id, JSON_VALUE(verdier, '$.punkt') AS punkt FROM aktivitetslogg WHERE tenant_id = ? AND handling LIKE 'plan.%' ORDER BY id",
        [A.tenantId]);
    sjekk('kjøreplanen logger utførte endringer med riktig bruker, også ved import, sortering og kopiering',
        planLogg.map((rad) => [rad.handling, rad.user_id]), [
            ...Array.from({ length: 4 }, () => ['plan.punktLagtTil', A.admin]),
            ['plan.punktEndret', A.admin], ['plan.punktEndret', A.admin], ['plan.sortert', A.admin],
            ['plan.punktFlyttet', A.admin], ['plan.malImportert', A.admin], ['plan.kopiert', A.admin], ['plan.punktSlettet', A.admin],
        ]);
    sjekk('et slettet punkt beholder tittelen i loggen', planLogg.at(-1)?.punkt, 'Åpning og bønn');
    const planAktivitet = await admin.hent(A.B + '/admin-aktivitet?kategori=kjoreplaner');
    sjekk('kjøreplanfilteret viser punkt og handling, og skjuler andre kategorier',
        [planAktivitet.status, planAktivitet.tekst.includes('Slettet «Åpning og bønn» fra kjøreplanen'), planAktivitet.tekst.includes('Flyttet møtet')],
        [200, true, false]);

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
    const feilside = (await admin.hent(M(A.m1) + '/kjoreplan?vedleggFeil=filtype')).tekst;
    const nb = require('../locales/nb.json');
    sjekkSant('koden vises som oversatt tekst', feilside.includes((nb['vedlegg.feil.filtype'] || '¤ mangler ¤').split('{')[0].trim()));
    const lurt = (await admin.hent(M(A.m1) + '/kjoreplan?vedleggFeil=' + encodeURIComponent('Kontoen din er sperret. Ring 900 00 000'))).tekst;
    const feilbokser = (html) => (html.match(/class="melding feil"/g) || []).length;
    const ren = (await admin.hent(M(A.m1) + '/kjoreplan')).tekst;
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
    // Styringen er kontrollrommet fra 1.79: tilstanden sendes til /styring/synk, og knappene (neste, forrige, stopp) regnes ut
    // i kontrollrommet eller i src/styringHandling.js (API-et). Her: synk over HTTP, og knappelogikken direkte.
    const aktiv = async () => (await pool.query('SELECT aktivt_punkt_id AS a FROM meetings WHERE id = ?', [A.m1]))[0][0].a;
    const synkTil = (punktId) => admin.post(M(A.m1) + '/styring/synk', { csrf: csrf.admin, punktId: punktId === null ? '' : punktId, startet: '' });
    const styringHandling = require('../src/styringHandling');
    const knapp = async (handling, punktId) => styringHandling.utfor(A.tenantId, await meetingsRepo.finn(A.tenantId, A.m1), handling, punktId);
    const plan = await rekkefolge();
    await synkTil(null);
    const forlop = [];
    for (const h of ['neste', 'neste', 'forrige']) {
        await knapp(h);
        forlop.push(await aktiv());
    }
    sjekk('neste fra start gir første punkt, så andre, forrige tilbake', forlop, [plan[0], plan[1], plan[0]]);
    sjekk('et punkt fra et annet møte eller en id som ikke er et tall endrer ingenting', [await knapp('sett-aktiv', A.m2Punkter[2]), await knapp('sett-aktiv', 'abc'), await aktiv()], [undefined, undefined, plan[0]]);
    const t0 = Date.now();
    r = await admin.post(M(A.m1) + '/styring/synk', { csrf: csrf.admin, punktId: 'abc', startet: '' });
    const r2 = await admin.post(M(A.m1) + '/styring/synk', { csrf: csrf.admin, punktId: A.m2Punkter[2], startet: '' });
    sjekk('...heller ikke over HTTP (400, og svarer med en gang)', [await aktiv(), r.status, r2.status, Date.now() - t0 < 2000], [plan[0], 400, 400, true]);
    await synkTil(plan[3]);
    const satt = await aktiv();
    await synkTil(null);
    sjekk('sett aktiv og stopp', [satt, await aktiv()], [plan[3], null]);

    // ---------------------------------------------------------------
    overskrift('Tidsbruken etter møtet (v1.97): tidene fra styringen, og siden');
    // ---------------------------------------------------------------
    {
        // Tidene skrives der det aktive punktet settes. Her over HTTP, med starttider bakover i tid (som kontrollrommet sender
        // for trykk gjort uten nett), så et helt møte kan kjøres på et øyeblikk.
        const tider = async () => (await pool.query('SELECT kjoreplan_item_id AS p, planlagt_min AS plan, startet_at AS s, sluttet_at AS e FROM live_tider WHERE meeting_id = ? ORDER BY id', [A.m1]))[0];
        await pool.query('DELETE FROM live_tider WHERE meeting_id = ?', [A.m1]);
        const naa = Date.now();
        const synkVed = (punktId, minFor) => admin.post(M(A.m1) + '/styring/synk', { csrf: csrf.admin, punktId: punktId === null ? '' : punktId, startet: punktId === null ? '' : String(naa - minFor * 60000) });
        const forPlan = (await meetingsRepo.finn(A.tenantId, A.m1)).kjoreplan;
        await synkVed(forPlan[0].id, 30);
        await synkVed(forPlan[0].id, 30);
        await synkVed(forPlan[1].id, 20);
        await synkVed(null);
        const rader = await tider();
        sjekk('hvert punkt får en rad med planen da det startet, og det som sendes to ganger, gir ingen ny rad',
            [rader.length, rader.map((r) => r.p), rader.map((r) => r.plan), rader.every((r) => r.e !== null)],
            [2, [forPlan[0].id, forPlan[1].id], [forPlan[0].varighetMin || null, forPlan[1].varighetMin || null], true]);
        sjekk('...det første sluttet da det neste startet', String(rader[0].e), String(rader[1].s));
        const side = await admin.hent(M(A.m1) + '/tidsbruk');
        sjekk('siden: tabellen med punktene, også de som ikke er kjørt', [side.status, side.tekst.includes('class="tidsbruk-tabell"'), side.tekst.includes(nbTekst['tidsbruk.ikkeKjort'])], [200, true, true]);
        sjekk('...for den som kan redigere møtet, ikke for et medlem, og ikke for en annen organisasjons møte',
            [(await okter.moteleder.hent(M(A.m1) + '/tidsbruk')).status, (await okter.medlem.hent(M(A.m1) + '/tidsbruk')).status !== 200, (await admin.hent(M(Bo.m1) + '/tidsbruk')).status],
            [200, true, 404]);
    }

    // ---------------------------------------------------------------
    overskrift('Beskjed til sceneklokka (v1.97)');
    // ---------------------------------------------------------------
    {
        const lagret = async () => (await pool.query('SELECT scene_beskjed AS b FROM meetings WHERE id = ?', [A.m1]))[0][0].b;
        const send = (okt, csrfVerdi, felter) => okt.post(M(A.m1) + '/styring/beskjed', { csrf: csrfVerdi, ...felter });
        // Admin styrer møtet (fra delen over); møtelederen er i kontrollrommet uten å styre, og kan likevel sende (valgt av brukeren).
        await admin.post(M(A.m1) + '/styring/puls', { csrf: csrf.admin, be: 'ja' });
        let r = await send(okter.moteleder, csrf.moteleder, { tekst: '  Kutt 2 min\r\nTalen  ', storrelse: 'storst', farge: 'bla', plassering: 'midt', id: 'kabc123' });
        let b = JSON.parse(await lagret());
        sjekk('en som ikke styrer, kan sende: lagret med stilen, teksten trimmet, linjeskiftet beholdt, og id-en fra kontrollrommet',
            [r.status, b.tekst, b.storrelse, b.farge, b.plassering, b.id], [200, 'Kutt 2 min\nTalen', 'storst', 'bla', 'midt', 'kabc123']);
        r = await send(admin, csrf.admin, { tekst: 'x'.repeat(500), storrelse: 'enorm', farge: 'red; background:url(x)', plassering: 'venstre', id: 'IKKE GYLDIG' });
        b = JSON.parse(await lagret());
        sjekk('bare navnene i lista: alt annet blir standarden, teksten kortes til 200 tegn, og en ugyldig id byttes ut',
            [b.tekst.length, b.storrelse, b.farge, b.plassering, /^[a-z0-9]+$/.test(b.id) && b.id !== 'IKKE GYLDIG'], [200, 'stor', 'gul', 'nede', true]);
        const data = JSON.parse((await admin.hent(M(A.m1) + '/styring/data')).tekst);
        sjekk('kontrollrommet får beskjeden med dataene', data.sceneBeskjed && data.sceneBeskjed.farge, 'gul');
        const ws = await meetingsRepo.hentForWs(A.m1);
        sjekk('...og den går ut i live-statusen', ws.sceneBeskjed && ws.sceneBeskjed.tekst.length, 200);
        r = await send(admin, csrf.admin, { tekst: '   ' });
        sjekk('tom tekst fjerner beskjeden', [r.status, await lagret()], [200, null]);
        r = await send(okter.medlem, csrf.medlem, { tekst: 'Fra et medlem' });
        const utenCsrf = await admin.post(M(A.m1) + '/styring/beskjed', { tekst: 'Uten CSRF' });
        const annen = await admin.post(M(Bo.m1) + '/styring/beskjed', { csrf: csrf.admin, tekst: 'Annen organisasjon' });
        sjekk('et medlem, uten CSRF og en annen organisasjons møte: ingenting lagres',
            [r.status !== 200, utenCsrf.status, annen.status !== 200, await lagret(), (await pool.query('SELECT scene_beskjed AS b FROM meetings WHERE id = ?', [Bo.m1]))[0][0].b],
            [true, 403, true, null, null]);
    }
    sjekk('den gamle styringssiden sender til kontrollrommet', [(await admin.hent(M(A.m1) + '/styring')).sted], [`${A.B}/kontrollrom/${A.m1}`]);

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
    // Siste linje er en <p> på møtesiden og et skjema i redigeringen (v1.71), med klokkeslettet først i begge.
    const sluttTid = (html, fraAnker) => (html.slice(html.indexOf(fraAnker)).match(/class="kjoreplan-slutt[^"]*"[^>]*>[\s\S]*?<span class="punkt-klokke">([^<]*)</) || [])[1] || null;
    let vist = (await admin.hent(M(blandet) + '/kjoreplan')).tekst;
    sjekk('kjøreplanens side viser klokkeslett og varighet på hvert punkt', planRader(vist, 'kjoreplan-liste'),
        [['11:00', '5 min', 'Velkommen æøå'], ['11:05', null, 'Bønn uten varighet'], ['11:05', '30 min', 'Talen'], ['11:35', '10 min', 'Avslutning']]);
    sjekk('...med «Ferdig ca.» under, og merknaden om punkter uten varighet',
        [sluttTid(vist, 'id="kjoreplan-liste"'), vist.includes(nbTekst['prog.nullVarighet']), vist.includes(nbTekst['red.ingenVarighet'])], ['11:45', true, false]);
    vist = (await admin.hent(M(utenTid) + '/kjoreplan')).tekst;
    sjekk('uten varigheter: ingen klokkeslett, men beskjed om hva som gir dem',
        [planRader(vist, 'kjoreplan-liste').map((rad) => rad[0]), vist.includes(nbTekst['red.ingenVarighet']), /class="kjoreplan-slutt[ "]/.test(vist)], [[null, null], true, false]);
    vist = (await admin.hent(M(tomtMote) + '/kjoreplan')).tekst;
    sjekk('uten punkter: ingen beskjed', vist.includes(nbTekst['red.ingenVarighet']), false);

    const blandetIder = (await meetingsRepo.finn(A.tenantId, blandet)).kjoreplan.map((p) => p.id);
    const sortert = await admin.post(M(blandet) + '/sorter-punkter', { csrf: csrf.admin, rekkefolge: [...blandetIder].reverse().join(',') });
    sjekk('dras et punkt, svarer serveren med de nye klokkeslettene', JSON.parse(sortert.tekst).tider, { starter: ['11:00', '11:10', '11:40', '11:40'], slutt: '11:45' });
    vist = (await admin.hent(M(blandet) + '/kjoreplan')).tekst;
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
    vist = (await admin.hent(OM + '/ovelse?ovelseFeil=1')).tekst;
    sjekk('ugyldig dato eller klokkeslett: ingen øvelse, og beskjed om hvorfor', [(await fest()).ovelse, vist.includes(nbTekst['ovelse.feil'])], [null, true]);
    await admin.post(OM + '/ovelse', { csrf: csrf.admin, ovelseDato: '2099-06-07', ovelseTid: '09:30' });
    sjekk('øvelsen får dato og klokkeslett', await fest().then((m) => m.ovelse), { dato: '2099-06-07', tid: '09:30', punkter: [] });
    for (const [tittel, type, varighetMin] of [['Lydsjekk', 'annet', 20], ['Gjennomgang', 'sang', 30], ['Kaffe', 'pause', '']]) {
        await admin.post(OM + '/legg-til-punkt', { csrf: csrf.admin, del: 'ovelse', tittel, type, varighetMin });
    }
    await admin.post(OM + '/legg-til-punkt', { csrf: csrf.admin, tittel: 'Velsignelse', type: 'annet', varighetMin: 2 });
    vist = (await admin.hent(OM + '/ovelse')).tekst;
    const vistK = (await admin.hent(OM + '/kjoreplan')).tekst;
    const skjemaFor = (html, fra) => { const i = html.indexOf('legg-til-punkt', html.indexOf(fra)); return html.slice(i, html.indexOf('</form>', i)); };
    sjekk('skjemaet i øvelsen legger punktet i øvelsen, det i møteplanen legger det i møtet',
        [skjemaFor(vist, 'id="ovelse"').includes('name="del" value="ovelse"'), skjemaFor(vist, 'id="ovelse-liste"').includes('name="del" value="ovelse"'),
            skjemaFor(vistK, 'id="kjoreplan-liste"').includes('name="del"')], [true, true, false]);
    let moteNa = await fest();
    sjekk('punktene havner i riktig del, hver med sin rekkefølge',
        [moteNa.ovelse.punkter.map((p) => p.tittel), moteNa.kjoreplan.map((p) => p.tittel)], [['Lydsjekk', 'Gjennomgang', 'Kaffe'], ['Salme', 'Preken', 'Velsignelse']]);
    vist = (await admin.hent(OM + '/ovelse')).tekst;
    const vistK2 = (await admin.hent(OM + '/kjoreplan')).tekst;
    sjekk('sidene viser hver sin liste, med sine tider',
        [planRader(vist, 'ovelse-liste'), sluttTid(vist, 'id="ovelse-liste"'), planRader(vistK2, 'kjoreplan-liste').map((rad) => rad[0]), sluttTid(vistK2, 'id="kjoreplan-liste"')],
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
    r = await admin.post(OM + '/styring/synk', { csrf: csrf.admin, punktId: ov[0], startet: '' });
    sjekk('...et punkt i øvelsen kan ikke settes aktivt', [r.status, (await fest()).aktivtPunktId], [400, null]);
    let data = JSON.parse((await admin.hent(OM + '/styring/data')).tekst);
    sjekk('...kontrollrommet får det ikke', [data.punkter.map((p) => p.tittel), data.del, data.harOvelse], [['Salme', 'Preken', 'Velsignelse'], 'mote', true]);
    vist = (await okter.medlem.hent(OM + '/stand')).tekst;
    sjekk('...og notestativet heller ikke', vist.includes('Gjennomgang'), false);

    // Øvelsen live (v1.75): styreren bytter mellom møtet og øvelsen
    const liveTilstand = async () => (await pool.query('SELECT live_ovelse AS ovelse, aktivt_punkt_id AS punkt FROM meetings WHERE id = ?', [festId]))[0][0];
    // Bryteren i kontrollrommet sender `del` med tilstanden til /styring/synk; «Neste» regnes ut der eller i styringHandling.
    const synkFest = (felter, okt = admin, csrfVerdi = csrf.admin) => okt.post(OM + '/styring/synk', { csrf: csrfVerdi, startet: '', ...felter });
    const knappFest = async (handling, punktId) => require('../src/styringHandling').utfor(A.tenantId, await fest(), handling, punktId);
    await synkFest({ punktId: mp[0] });
    await synkFest({ del: 'ovelse', punktId: '' }, okter.medlem, csrf.medlem);
    await synkFest({ del: 'ovelse', punktId: '' }, admin, 'feil');
    sjekk('et medlem og et skjema uten CSRF bytter ikke', await liveTilstand(), { ovelse: 0, punkt: mp[0] });
    r = await synkFest({ del: 'ovelse', punktId: '' });
    sjekk('styreren bytter til øvelsen, og det som gikk i møtet, stoppes', [r.status, await liveTilstand()], [200, { ovelse: 1, punkt: null }]);
    let ws = await meetingsRepo.hentForWs(festId);
    sjekk('live-visningen får øvelsens punkter, merket som øvelsen, med øvelsens starttid',
        [ws.kjoreplan.map((p) => p.tittel), ws.del, ws.start], [['Lydsjekk', 'Gjennomgang', 'Kaffe'], 'ovelse', { dato: '2099-06-07', tid: '09:30' }]);
    await synkFest({ punktId: ov[0] });
    sjekk('...et punkt i øvelsen kan settes aktivt', (await liveTilstand()).punkt, ov[0]);
    r = await synkFest({ punktId: mp[0] });
    sjekk('...men ikke et punkt i møtet mens øvelsen kjøres', [r.status, (await liveTilstand()).punkt], [400, ov[0]]);
    await knappFest('neste');
    await knappFest('neste');
    sjekk('«Neste» går gjennom øvelsen', await liveTilstand(), { ovelse: 1, punkt: ov[2] });
    const statusSist = await require('../src/ws').byggStatus(await meetingsRepo.hentForWs(festId), A.admin, 'nb');
    sjekk('...og på det siste punktet sier live-visningen at møtet kommer etter', [statusSist.del, statusSist.aktivt.tittel, statusSist.neste && statusSist.neste.tittel], ['ovelse', 'Kaffe', 'Salme']);
    data = JSON.parse((await admin.hent(OM + '/styring/data')).tekst);
    sjekk('kontrollrommet får øvelsen: punktene, tidene, og møtet som kommer etter (til «Start <møtet> →»)',
        [data.del, data.punkter.map((p) => p.tittel), data.tider.starter, data.videre && data.videre.punkter[0].tittel, data.mote.tittel],
        ['ovelse', ['Lydsjekk', 'Gjennomgang', 'Kaffe'], ['09:30', '09:50', '10:20'], 'Salme', 'Festgudstjeneste']);
    await synkFest({ punktId: ov[2], varigheter: JSON.stringify({ [ov[2]]: 5 }) });
    sjekk('tiden på punktet som går i øvelsen kan endres fra kontrollrommet', (await fest()).ovelse.punkter[2].varighetMin, 5);
    r = await admin.post(OM + '/styring/punkt', { csrf: csrf.admin, punktId: ov[2], tittel: 'Kaffe og prat', varighetMin: 15, punktNotat: '' });
    const ikkeIMotet = await admin.post(OM + '/styring/punkt', { csrf: csrf.admin, punktId: mp[0], tittel: 'Endret fra øvelsen', varighetMin: 1, punktNotat: '' });
    moteNa = await fest();
    sjekk('«Endre» i kontrollrommet: et punkt i øvelsen (svaret er den nye planen), men ikke et punkt i møtet imens',
        [r.status, JSON.parse(r.tekst).punkter[2].tittel, ikkeIMotet.status, moteNa.ovelse.punkter[2].tittel, moteNa.ovelse.punkter[2].varighetMin, moteNa.kjoreplan[0].tittel],
        [200, 'Kaffe og prat', 400, 'Kaffe og prat', 15, 'Salme']);
    r = await admin.post(OM + '/styring/nytt-punkt', { csrf: csrf.admin, tittel: 'Ekstra gjennomgang', varighetMin: 10 });
    moteNa = await fest();
    sjekk('«Nytt punkt» havner i øvelsen, etter det som går',
        [r.status, moteNa.ovelse.punkter.map((p) => p.tittel), moteNa.kjoreplan.length], [200, ['Lydsjekk', 'Gjennomgang', 'Kaffe og prat', 'Ekstra gjennomgang'], 3]);
    const ekstra = moteNa.ovelse.punkter[3].id;
    data = JSON.parse((await admin.hent(OM + '/styring/data')).tekst);
    sjekk('kontrollrommets data: øvelsen, at møtet har en, og øvelsens punkter og tider',
        [data.del, data.harOvelse, data.start, data.punkter.map((p) => p.tittel), data.tider.starter[0]],
        ['ovelse', true, { dato: '2099-06-07', tid: '09:30' }, ['Lydsjekk', 'Gjennomgang', 'Kaffe og prat', 'Ekstra gjennomgang'], '09:30']);
    vist = (await okter.medlem.hent(`${A.B}/live/${festId}`)).tekst;
    sjekk('live-visningen er merket med øvelsen, og regner fra øvelsens start',
        [/id="live-del"(?! hidden)/.test(vist), vist.includes("new Date('2099-06-07T09:30')")], [true, true]);
    vist = (await okter.medlem.hent(`${A.B}/live/${festId}/scene`)).tekst;
    sjekk('...og sceneklokka også', [/id="scene-del"(?! hidden)/.test(vist), vist.includes('"2099-06-07T09:30"')], [true, true]);
    let synkSvar = await admin.post(OM + '/styring/synk', { csrf: csrf.admin, del: 'ovelse', punktId: mp[1], startet: '' });
    sjekk('kontrollrommet: et punkt i møtet mens øvelsen kjøres, avvises', [synkSvar.status, (await liveTilstand()).punkt], [400, ov[2]]);
    synkSvar = await admin.post(OM + '/styring/synk', { csrf: csrf.admin, punktId: ekstra, startet: '', varigheter: JSON.stringify({ [ekstra]: 12, [mp[1]]: 99 }) });
    moteNa = await fest();
    sjekk('...uten `del` gjelder øvelsen som kjøres, og varigheter bare i den',
        [synkSvar.status, (await liveTilstand()).punkt, moteNa.ovelse.punkter[3].varighetMin, moteNa.kjoreplan[1].varighetMin], [200, ekstra, 12, 20]);
    await knappFest('neste');
    sjekk('«Neste» etter det siste punktet i øvelsen går rett over til møtet og starter det første punktet', await liveTilstand(), { ovelse: 0, punkt: mp[0] });
    ws = await meetingsRepo.hentForWs(festId);
    sjekk('...og live-visningen viser møtet', [ws.del, ws.kjoreplan[0].tittel, ws.forsteIMotet], ['mote', 'Salme', null]);
    await synkFest({ del: 'ovelse', punktId: ekstra });
    synkSvar = await admin.post(OM + '/styring/synk', { csrf: csrf.admin, del: 'mote', punktId: mp[1], startet: '' });
    sjekk('...og med `del` som tilstand bytter det tilbake til møtet', [synkSvar.status, await liveTilstand(), JSON.parse(synkSvar.tekst).del], [200, { ovelse: 0, punkt: mp[1] }, 'mote']);
    ws = await meetingsRepo.hentForWs(festId);
    sjekk('...og live-visningen får møtet igjen', [ws.kjoreplan.map((p) => p.tittel), ws.del], [['Salme', 'Preken', 'Velsignelse'], 'mote']);
    await meetingsRepo.slettPunkt(A.tenantId, festId, ekstra);
    await synkFest({ punktId: '' });
    await pool.query("UPDATE kjoreplan_items SET tittel = 'Kaffe', varighet_min = NULL WHERE id = ?", [ov[2]]);

    const utenOvelseLive = await lagTidsmote('Uten øvelse live', [['Eneste', 5]]);
    const synkUten = await admin.post(M(utenOvelseLive) + '/styring/synk', { csrf: csrf.admin, del: 'ovelse', punktId: '', startet: '' });
    sjekk('et møte uten øvelse kan ikke kjøre en øvelse', [synkUten.status, (await pool.query('SELECT live_ovelse AS o FROM meetings WHERE id = ?', [utenOvelseLive]))[0][0].o], [400, 0]);
    sjekk('...og kontrollrommet viser ingen bryter der', JSON.parse((await admin.hent(M(utenOvelseLive) + '/styring/data')).tekst).harOvelse, false);
    const tomtShow = await lagTidsmote('Øvelse uten show', []);
    await meetingsRepo.settOvelse(A.tenantId, tomtShow, { dato: '2099-06-07', tid: '09:00' });
    await meetingsRepo.leggTilPunkt(A.tenantId, tomtShow, { tittel: 'Bare øvelse', type: 'annet', varighetMin: 5, erOvelse: true });
    const bareOvelse = (await meetingsRepo.finn(A.tenantId, tomtShow)).ovelse.punkter[0].id;
    await admin.post(M(tomtShow) + '/styring/synk', { csrf: csrf.admin, del: 'ovelse', punktId: bareOvelse, startet: '' });
    const nesteSvar = await require('../src/styringHandling').utfor(A.tenantId, await meetingsRepo.finn(A.tenantId, tomtShow), 'neste');
    sjekk('uten punkter i møtet blir «Neste» stående på det siste punktet i øvelsen',
        [nesteSvar, (await pool.query('SELECT live_ovelse AS ovelse, aktivt_punkt_id AS punkt FROM meetings WHERE id = ?', [tomtShow]))[0][0]], [bareOvelse, { ovelse: 1, punkt: bareOvelse }]);
    const fjernLive = await lagTidsmote('Fjern under øvelsen', [['Møtepunkt', 5]]);
    await meetingsRepo.settOvelse(A.tenantId, fjernLive, { dato: '2099-06-07', tid: '09:00' });
    await meetingsRepo.leggTilPunkt(A.tenantId, fjernLive, { tittel: 'Øvelsespunkt', type: 'annet', varighetMin: 5, erOvelse: true });
    const fjernPunkt = (await meetingsRepo.finn(A.tenantId, fjernLive)).ovelse.punkter[0].id;
    await admin.post(M(fjernLive) + '/styring/synk', { csrf: csrf.admin, del: 'ovelse', punktId: fjernPunkt, startet: '' });
    await admin.post(M(fjernLive) + '/ovelse/fjern', { csrf: csrf.admin });
    sjekk('fjernes øvelsen mens den kjøres, går live tilbake til møtet uten noe aktivt',
        (await pool.query('SELECT live_ovelse AS ovelse, aktivt_punkt_id AS punkt FROM meetings WHERE id = ?', [fjernLive]))[0][0], { ovelse: 0, punkt: null });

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
    vist = (await admin.hent(OM + '/ovelse')).tekst;
    sjekk('øvelsen er ferdig før møtet: ingen advarsel', [ovelseOverlapp(await fest()), vist.includes('melding feil">' + nbTekst['ovelse.overlapp'].split('{n}')[0])], [0, false]);
    await admin.post(OM + '/ovelse', { csrf: csrf.admin, ovelseDato: '2099-06-07', ovelseTid: '10:45' });
    vist = (await admin.hent(OM + '/ovelse')).tekst;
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

    // Malene og de faste møtene tar med øvelsen (v1.74)
    await admin.post(OM + '/lagre-som-mal', { csrf: csrf.admin, malNavn: 'Fest med øvelse' });
    const [[festMalRad]] = await pool.query('SELECT id FROM kjoreplan_maler WHERE tenant_id = ? AND navn = ?', [A.tenantId, 'Fest med øvelse']);
    const festMal = await malerRepo.finn(A.tenantId, festMalRad.id);
    sjekk('en mal fra et møte med øvelse tar med klokkeslettet, dagene før møtet og hvilke punkter som er øvelsen',
        [festMal.ovelse_tid, festMal.ovelse_dager, festMal.punkter.filter((p) => p.er_ovelse).map((p) => p.tittel),
            festMal.punkter.filter((p) => !p.er_ovelse).map((p) => p.tittel), festMal.punkter.find((p) => p.tittel === 'Lydsjekk').rolleIder],
        ['18:00:00', -1, ['Lydsjekk', 'Gjennomgang', 'Kaffe'], ['Salme', 'Preken', 'Velsignelse'], [A.lyd]]);
    vist = (await admin.hent(`${A.B}/admin-maler?vis=${festMal.id}`)).tekst;
    sjekk('...og malsiden viser øvelsen for seg, med dagen før',
        [vist.includes(nbTekst['ovelse.tittel']), vist.includes(nbTekst['maleradm.ovelseDagenFor'].replace('{tid}', '18:00')),
            vist.indexOf('Kaffe') < vist.indexOf(nbTekst['maleradm.punkterIMalen'])], [true, true, true]);
    const ovMalMote = await meetingsRepo.opprett(A.tenantId, { dato: '2099-08-02', tid: '11:00', tittel: 'Fra mal', notat: '' });
    await admin.post(M(ovMalMote) + '/importer-mal', { csrf: csrf.admin, malId: festMal.id });
    let fraMal = await meetingsRepo.finn(A.tenantId, ovMalMote);
    sjekk('malen satt inn i et møte uten øvelse: øvelsen kommer dagen før, med punktene og rollene',
        [fraMal.ovelse && fraMal.ovelse.dato, fraMal.ovelse && fraMal.ovelse.tid, fraMal.ovelse && fraMal.ovelse.punkter.map((p) => p.tittel),
            fraMal.kjoreplan.map((p) => p.tittel), fraMal.ovelse && fraMal.ovelse.punkter[0].rolleIder],
        ['2099-08-01', '18:00', ['Lydsjekk', 'Gjennomgang', 'Kaffe'], ['Salme', 'Preken', 'Velsignelse'], [A.lyd]]);
    await admin.post(M(ovMalMote) + '/ovelse', { csrf: csrf.admin, ovelseDato: '2099-08-02', ovelseTid: '08:30' });
    await admin.post(M(ovMalMote) + '/importer-mal', { csrf: csrf.admin, malId: festMal.id });
    fraMal = await meetingsRepo.finn(A.tenantId, ovMalMote);
    sjekk('...har møtet en øvelse fra før, beholder den tiden, og punktene legges nederst i hver sin del',
        [fraMal.ovelse.dato, fraMal.ovelse.tid, fraMal.ovelse.punkter.length, fraMal.kjoreplan.length], ['2099-08-02', '08:30', 6, 6]);
    const utenOvelseMote = await meetingsRepo.opprett(A.tenantId, { dato: '2099-08-09', tid: '11:00', tittel: 'Gammel mal', notat: '' });
    await admin.post(M(utenOvelseMote) + '/importer-mal', { csrf: csrf.admin, malId: A.malId });
    sjekk('...en mal uten øvelse gir ingen øvelse', (await meetingsRepo.finn(A.tenantId, utenOvelseMote)).ovelse, null);
    await pool.query('UPDATE kjoreplan_mal_items SET er_ovelse = TRUE WHERE mal_id = ? ORDER BY rekkefolge LIMIT 1', [A.malId]);
    const ovUtenTid = await meetingsRepo.opprett(A.tenantId, { dato: '2099-08-16', tid: '11:00', tittel: 'Uten tid', notat: '' });
    await admin.post(M(ovUtenTid) + '/importer-mal', { csrf: csrf.admin, malId: A.malId });
    const ovUtenTidNa = await meetingsRepo.finn(A.tenantId, ovUtenTid);
    sjekk('...og et øvelsespunkt i en mal uten klokkeslett blir ikke usynlig i et møte uten øvelse',
        [ovUtenTidNa.ovelse, (await pool.query('SELECT COUNT(*) AS n FROM kjoreplan_items WHERE meeting_id = ? AND er_ovelse = TRUE', [ovUtenTid]))[0][0].n],
        [null, 0]);
    await pool.query('UPDATE kjoreplan_mal_items SET er_ovelse = FALSE WHERE mal_id = ?', [A.malId]);

    const serierRepo = require('../src/repos/moteserier');
    const { lesMonster } = require('../src/moteserie');
    const serieId = await serierRepo.opprett(A.tenantId, {
        ...lesMonster({ gjentas: 'uke1', startDato: '2099-09-06', sluttDato: '2099-09-27' }).serie,
        tittel: 'Fast med øvelse', tid: '11:00', kjoreplanMalId: festMal.id,
    });
    const serieMoter = await serierRepo.fyllFram(A.tenantId, serieId, { idag: '2099-09-01' });
    const serieForste = await meetingsRepo.finn(A.tenantId, serieMoter[0]);
    sjekk('faste møter med malen får øvelsen dagen før hvert møte',
        [serieMoter.length, serieForste.dato, serieForste.ovelse && serieForste.ovelse.dato, serieForste.ovelse && serieForste.ovelse.tid, serieForste.ovelse && serieForste.ovelse.punkter.length, serieForste.kjoreplan.length],
        [4, '2099-09-06', '2099-09-05', '18:00', 3, 3]);
    await meetingsRepo.settOvelse(A.tenantId, serieMoter[1], { dato: '2099-09-13', tid: '09:00' });
    await serierRepo.stopp(A.tenantId, serieId, { idag: '2099-09-01' });
    const serieIgjen = (await pool.query('SELECT id FROM meetings WHERE id IN (?) ORDER BY dato', [serieMoter]))[0].map((r) => r.id);
    sjekk('...stoppes serien, er en øvelse som er lik malens ikke en endring, men en flyttet øvelse er det', serieIgjen, [serieMoter[1]]);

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
    overskrift('Styringen: bare én om gangen');
    // ---------------------------------------------------------------
    const styrtMote = await lagTidsmote('Styrt møte', [['Første', 10], ['Andre', 5]]);
    const ST = `${M(styrtMote)}/styring`;
    const pulsFor = async (okt, csrfVerdi, be) => JSON.parse((await okt.post(`${ST}/puls`, { csrf: csrfVerdi, ...(be ? { be } : {}) })).tekst);
    const hosStyring = {
        admin: (be) => pulsFor(admin, csrf.admin, be),
        leder: (be) => pulsFor(okter.moteleder, csrf.moteleder, be),
        ansatt: (be) => pulsFor(okter.ansatt, csrf.ansatt, be),
    };
    const svarFra = async (okt, csrfVerdi, svarVerdi) => JSON.parse((await okt.post(`${ST}/svar`, { csrf: csrfVerdi, svar: svarVerdi })).tekst);
    const styringRaden = async () => (await pool.query('SELECT user_id, onsker_user_id FROM mote_styring WHERE meeting_id = ?', [styrtMote]))[0][0] || null;
    const flyttStyring = (felt, sek, mote = styrtMote) => pool.query(`UPDATE mote_styring SET ${felt} = ${felt} - INTERVAL ? SECOND WHERE meeting_id = ?`, [sek, mote]);
    const aktivtI = async () => (await pool.query('SELECT aktivt_punkt_id AS a FROM meetings WHERE id = ?', [styrtMote]))[0][0].a;
    const nullstill = async () => { await pool.query('DELETE FROM mote_styring WHERE meeting_id = ?', [styrtMote]); };
    // Et trykk i kontrollrommet: det regner ut punktet og sender tilstanden til /synk (1.79; den gamle styringssiden er borte).
    const trykkStyring = async (okt, csrfVerdi, handling) => {
        const m = await meetingsRepo.finn(A.tenantId, styrtMote);
        const ider = m.kjoreplan.map((p) => p.id);
        const i = ider.indexOf(m.aktivtPunktId);
        const ny = handling === 'stopp' ? null : handling === 'forrige' ? (i > 0 ? ider[i - 1] : m.aktivtPunktId) : (i === -1 ? ider[0] : ider[Math.min(i + 1, ider.length - 1)]);
        return okt.post(`${ST}/synk`, { csrf: csrfVerdi, punktId: ny === null ? '' : ny, startet: '' });
    };
    const lesData = async (okt) => JSON.parse((await okt.hent(`${ST}/data`)).tekst);

    let vistStyring = await okter.moteleder.hent(`${ST}/data`);
    sjekk('å åpne kontrollrommet endrer ingenting: uten puls har ingen styringen', [vistStyring.status, await styringRaden()], [200, null]);
    sjekk('...og den som åpner en ledig styring, kan bruke knappene', JSON.parse(vistStyring.tekst).styring.min, true);

    let adminPuls = await hosStyring.admin('auto');
    sjekk('den første tar styringen', [adminPuls.status, adminPuls.min, adminPuls.foresporsel, (await styringRaden()).user_id], ['min', true, null, A.admin]);
    await okter.moteleder.hent(`${ST}/data`);
    sjekk('en annen som bare åpner siden, spør ikke om noe', (await styringRaden()).onsker_user_id, null);
    const sattData = await lesData(okter.moteleder);
    sjekk('...men ser hvem som styrer, og knappene er døde', [sattData.styring.min, sattData.styring.styrer], [false, 'Admin']);
    await trykkStyring(admin, csrf.admin, 'neste');
    const forsteAktiv = await aktivtI();
    await trykkStyring(okter.moteleder, csrf.moteleder, 'neste');
    sjekk('den som styrer, får trykke, en annen med tilgang får det ikke', [forsteAktiv !== null, await aktivtI()], [true, forsteAktiv]);
    for (const [sti, felter] of [['synk', { punktId: forsteAktiv, startet: '', varigheter: JSON.stringify({ [forsteAktiv]: 15 }) }], ['punkt', { punktId: forsteAktiv, tittel: 'Kapret' }], ['nytt-punkt', { tittel: 'Kapret' }]]) {
        await okter.moteleder.post(`${ST}/${sti}`, { csrf: csrf.moteleder, ...felter });
    }
    const styringUendret = (await meetingsRepo.finn(A.tenantId, styrtMote)).kjoreplan;
    sjekk('...heller ikke endre tid, punkt eller legge til', [styringUendret.map((p) => p.tittel), styringUendret[0].varighetMin], [['Første', 'Andre'], 10]);

    // Spørsmålet
    let lederPuls = await hosStyring.leder('auto');
    sjekk('kommer en annen inn, ber siden om styringen, og ser hvem og hvor lenge', [lederPuls.status, lederPuls.min, lederPuls.styrer, lederPuls.sekunder >= 58 && lederPuls.sekunder <= 60], ['venter', false, 'Admin', true]);
    adminPuls = await hosStyring.admin();
    sjekk('...den som styrer, får spørsmålet med navn og nedtelling, og beholder knappene imens', [adminPuls.status, adminPuls.foresporsel.navn, adminPuls.foresporsel.sekunder >= 58], ['min', 'Møteleder', true]);
    await trykkStyring(admin, csrf.admin, 'neste');
    sjekk('...og kan fortsatt trykke mens den venter', (await aktivtI()) !== forsteAktiv, true);
    let ansattPuls = await hosStyring.ansatt('auto');
    sjekk('en tredje kommer ikke foran, og ser hvem som venter', [ansattPuls.status, ansattPuls.onsker, (await styringRaden()).onsker_user_id], ['annen', 'Møteleder', A.moteleder]);
    ansattPuls = await hosStyring.ansatt('ja');
    sjekk('...heller ikke med knappen', (await styringRaden()).onsker_user_id, A.moteleder);

    // Nei
    await svarFra(okter.moteleder, csrf.moteleder, 'ja');
    sjekk('den som venter, kan ikke svare ja selv', [(await styringRaden()).user_id, (await styringRaden()).onsker_user_id], [A.admin, A.moteleder]);
    await svarFra(admin, csrf.admin, 'nei');
    sjekk('nei: den som styrer, beholder, og spørsmålet er borte', [await styringRaden(), (await hosStyring.admin()).foresporsel], [{ user_id: A.admin, onsker_user_id: null }, null]);
    lederPuls = await hosStyring.leder();
    sjekk('...den andre får vite det', [lederPuls.status, lederPuls.styrer], ['avslatt', 'Admin']);
    lederPuls = await hosStyring.leder('auto');
    sjekk('...og siden spør ikke på nytt av seg selv, selv om den lastes på nytt', [lederPuls.status, (await styringRaden()).onsker_user_id], ['avslatt', null]);
    await flyttStyring('avslatt_tid', styringRepo.AVSLATT_PAUSE_SEK + 1);
    lederPuls = await hosStyring.leder('auto');
    sjekk('...først når det har gått en stund', lederPuls.status, 'venter');
    await svarFra(admin, csrf.admin, 'nei');
    lederPuls = await hosStyring.leder('ja');
    sjekk('knappen ber på nytt med én gang', [lederPuls.status, (await styringRaden()).onsker_user_id], ['venter', A.moteleder]);

    // Ett minutt
    await flyttStyring('onsket_tid', 50);
    adminPuls = await hosStyring.admin();
    sjekk('før minuttet er gått: ingenting skjer, og nedtellingen er riktig', [adminPuls.status, adminPuls.foresporsel.sekunder <= 10], ['min', true]);
    await flyttStyring('onsket_tid', 11);
    await hosStyring.leder();
    adminPuls = await hosStyring.admin();
    sjekk('ingen svar innen ett minutt: den nye tar over, sett fra den som styrte', [adminPuls.status, adminPuls.min, adminPuls.styrer, await styringRaden()], ['annen', false, 'Møteleder', { user_id: A.moteleder, onsker_user_id: null }]);
    const adminKnapp = await aktivtI();
    await trykkStyring(admin, csrf.admin, 'forrige');
    await trykkStyring(okter.moteleder, csrf.moteleder, 'forrige');
    sjekk('...den gamle kan ikke lenger trykke, den nye kan', (await aktivtI()) !== adminKnapp, true);
    // Siden til den som mistet styringen, lastes på nytt og pulser «auto». Ba den, ville styringen hoppet hvert minutt.
    adminPuls = await hosStyring.admin('auto');
    sjekk('den som mistet styringen, ber ikke om den tilbake av seg selv', [adminPuls.status, (await styringRaden()).onsker_user_id], ['annen', null]);
    await flyttStyring('mistet_tid', styringRepo.AVSLATT_PAUSE_SEK + 1);
    sjekk('...først når det har gått en stund', (await hosStyring.admin('auto')).status, 'venter');
    await flyttStyring('onsket_tid', 61);
    lederPuls = await hosStyring.admin();
    sjekk('...det samme når pulsen kommer fra den som venter', [lederPuls.status, (await styringRaden()).user_id], ['min', A.admin]);
    await hosStyring.leder('ja');
    sjekk('...knappen virker med én gang etter å ha mistet den', (await styringRaden()).onsker_user_id, A.moteleder);
    await svarFra(admin, csrf.admin, 'nei');

    // Ja
    await hosStyring.leder('ja');
    const svarJa = await svarFra(admin, csrf.admin, 'ja');
    sjekk('ja: den nye tar over med én gang', [svarJa.status, await styringRaden(), (await hosStyring.leder()).status], ['annen', { user_id: A.moteleder, onsker_user_id: null }, 'min']);
    await svarFra(admin, csrf.admin, 'ja');
    sjekk('...og den som ikke styrer, kan ikke gi den videre', (await styringRaden()).user_id, A.moteleder);
    adminPuls = await hosStyring.admin('auto');
    sjekk('...den som ga fra seg styringen, ber heller ikke om den tilbake av seg selv', [adminPuls.status, (await styringRaden()).onsker_user_id], ['annen', null]);

    // Noen har gått
    await hosStyring.admin('ja');
    await flyttStyring('onsket_tid', 61);
    await flyttStyring('onsker_sist_sett', styringRepo.ONSKER_BORTE_SEK + 1);
    sjekk('den som ba, har gått: styringen gis ikke til noen som ikke er der', [(await hosStyring.leder()).status, await styringRaden()], ['min', { user_id: A.moteleder, onsker_user_id: null }]);
    await hosStyring.admin('ja');
    await flyttStyring('onsker_sist_sett', 10);
    await hosStyring.admin();
    await flyttStyring('onsker_sist_sett', 10);
    sjekk('...men så lenge pulsen kommer, er den der', [(await hosStyring.leder()).foresporsel.navn], ['Admin']);
    await okter.moteleder.post(`${ST}/slipp`, { csrf: csrf.moteleder });
    sjekk('den som styrer, går, med noen som venter: den som venter, tar over med én gang', await styringRaden(), { user_id: A.admin, onsker_user_id: null });
    await okter.moteleder.hent(`${ST}/data`);
    await hosStyring.leder('ja');
    await okter.moteleder.post(`${ST}/slipp`, { csrf: csrf.moteleder });
    sjekk('den som venter, går: spørsmålet er borte', await styringRaden(), { user_id: A.admin, onsker_user_id: null });
    await okter.moteleder.post(`${ST}/slipp`, { csrf: csrf.moteleder });
    sjekk('...og kan ikke slippe for en annen', (await styringRaden()).user_id, A.admin);
    await admin.post(`${ST}/slipp`, { csrf: csrf.admin });
    sjekk('den som styrer, går alene: styringen er ledig', await styringRaden(), null);
    sjekk('...og neste får den uten spørsmål', (await hosStyring.leder('auto')).status, 'min');
    await flyttStyring('sist_sett', 61);
    sjekk('borte i et minutt (en fane i bakgrunnen pulser så sjelden): fortsatt den som styrer', [(await hosStyring.admin()).status, (await styringRaden()).user_id], ['annen', A.moteleder]);
    await hosStyring.leder();
    await flyttStyring('sist_sett', 61);
    sjekk('...og hver puls teller, så det ikke legges sammen', [(await hosStyring.admin()).status, (await styringRaden()).user_id], ['annen', A.moteleder]);
    await flyttStyring('sist_sett', 91);
    sjekk('borte lenge: kontrollrommet viser styringen som ledig', (await lesData(admin)).styring.min, true);
    sjekk('...og neste tar den uten å spørre', [(await hosStyring.admin()).status, (await styringRaden()).user_id], ['min', A.admin]);
    await flyttStyring('sist_sett', styringRepo.BORTE_SEK + 1);
    sjekk('kommer den som var borte tilbake uten at noen tok over, styrer den fortsatt', [(await hosStyring.admin()).status, (await styringRaden()).user_id], ['min', A.admin]);
    await hosStyring.leder('ja');
    await flyttStyring('sist_sett', styringRepo.BORTE_SEK + 1);
    sjekk('den som styrer, er borte og en venter: den som venter, får den, ikke en tredje', [(await hosStyring.ansatt()).status, (await styringRaden()).user_id], ['annen', A.moteleder]);

    // Samtidig, og grensene
    await nullstill();
    const styringSamtidig = await Promise.all([hosStyring.admin('auto'), hosStyring.leder('auto'), hosStyring.ansatt('auto')]);
    const styringUtfall = styringSamtidig.map((s) => s.status).sort();
    sjekk('tre styringSamtidig: nøyaktig én styrer, én venter, én ser på', styringUtfall, ['annen', 'min', 'venter']);
    await nullstill();
    const styringUtenCsrf = await admin.post(`${ST}/puls`, { be: 'ja' });
    sjekk('uten CSRF: 403, og ingen styring', [styringUtenCsrf.status, await styringRaden()], [403, null]);
    const styringIAnnenOrg = await admin.post(`${M(Bo.m1)}/styring/puls`, { csrf: csrf.admin, be: 'ja' });
    const [[styringIAnnen]] = await pool.query('SELECT COUNT(*) AS n FROM mote_styring WHERE meeting_id = ?', [Bo.m1]);
    sjekk('et møte i en annen organisasjon: 404, og ingen rad', [styringIAnnenOrg.status, Number(styringIAnnen.n), await styringRepo.puls(Bo.tenantId, styrtMote, A.admin)], [404, 0, null]);
    sjekk('et medlem får ikke være med', (await okter.medlem.post(`${ST}/puls`, { csrf: csrf.medlem, be: 'ja' })).status, 403);
    await hosStyring.admin('auto');
    const { id: forsvinner } = await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'Forsvinner', epost: `forsvinner@${A.slug}.local`, rolle: 'moteleder' });
    await pool.query('UPDATE mote_styring SET onsker_user_id = ?, onsket_tid = NOW(), onsker_sist_sett = NOW() WHERE meeting_id = ?', [forsvinner, styrtMote]);
    await pool.query('DELETE FROM users WHERE id = ?', [forsvinner]);
    sjekk('en person som slettes mens den venter: spørsmålet er borte', await styringRaden(), { user_id: A.admin, onsker_user_id: null });
    const kortMote = await lagTidsmote('Slettes igjen', []);
    await styringRepo.puls(A.tenantId, kortMote, A.admin);
    await meetingsRepo.slett(A.tenantId, kortMote);
    const [[styringEtterSlett]] = await pool.query('SELECT COUNT(*) AS n FROM mote_styring WHERE meeting_id = ?', [kortMote]);
    sjekk('et slettet møte tar styringRaden med seg', Number(styringEtterSlett.n), 0);

    // ---------------------------------------------------------------
    overskrift('Styringen: klokke, tid igjen og kjapp endring');
    // ---------------------------------------------------------------
    await nullstill();
    await hosStyring.admin('auto');
    await trykkStyring(admin, csrf.admin, 'stopp');
    let styringData = await lesData(admin);
    sjekk('kontrollrommet får «Ferdig ca.» og klokkeslettet på hvert punkt, også før møtet er i gang, og ingenting startet',
        [styringData.tider.slutt, styringData.tider.starter, styringData.startet, styringData.aktivtPunktId], ['11:15', ['11:00', '11:10'], null, null]);
    await trykkStyring(admin, csrf.admin, 'neste');
    styringData = await lesData(admin);
    sjekk('punktet i gang: kontrollrommet vet når det startet og hvor lenge det varer',
        [/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(styringData.startet), styringData.punkter[0].varighetMin, styringData.aktivtPunktId === styringData.punkter[0].id], [true, 10, true]);

    // Tidsjusteringen regnes ut i kontrollrommet (og i API-et for Stream Deck, som bruker justerAktivtPunkt). Her: regelen
    // i datalaget, og at /synk bare godtar gyldige varigheter.
    const styringPunktene = async () => (await meetingsRepo.finn(A.tenantId, styrtMote)).kjoreplan;
    const styringJuster = (endring) => meetingsRepo.justerAktivtPunkt(A.tenantId, styrtMote, endring);
    await styringJuster(5);
    sjekk('+5 på punktet som går', (await styringPunktene())[0].varighetMin, 15);
    await styringJuster(-1);
    sjekk('-1', (await styringPunktene())[0].varighetMin, 14);
    const forsteId = (await styringPunktene())[0].id;
    for (const ugyldig of [0, 5000, 'abc', -3]) await admin.post(`${ST}/synk`, { csrf: csrf.admin, punktId: forsteId, startet: '', varigheter: JSON.stringify({ [forsteId]: ugyldig }) });
    sjekk('ugyldige varigheter fra kontrollrommet gjør ingenting', (await styringPunktene())[0].varighetMin, 14);
    await pool.query('UPDATE kjoreplan_items SET varighet_min = 3 WHERE id = ?', [forsteId]);
    await styringJuster(-5);
    sjekk('aldri under ett minutt', (await styringPunktene())[0].varighetMin, 3);
    await pool.query('UPDATE kjoreplan_items SET varighet_min = NULL WHERE id = ?', [forsteId]);
    await styringJuster(-1);
    const utenVarighet = (await styringPunktene())[0].varighetMin;
    await styringJuster(1);
    sjekk('et punkt uten varighet kan få, men ikke miste', [utenVarighet, (await styringPunktene())[0].varighetMin], [null, 1]);
    await pool.query('UPDATE kjoreplan_items SET varighet_min = 10 WHERE id = ?', [forsteId]);
    await trykkStyring(admin, csrf.admin, 'stopp');
    await styringJuster(5);
    sjekk('ingenting i gang: ingenting å justere', (await styringPunktene()).map((p) => p.varighetMin), [10, 5]);

    const sangPunkt = await lagTidsmote('Med sang', []);
    await meetingsRepo.leggTilPunkt(A.tenantId, sangPunkt, { tittel: 'Amazing Grace', type: 'sang', sangId: A.s1, toneart: 'A', tempoBpm: 90, varighetMin: 4 });
    await meetingsRepo.settOvelse(A.tenantId, sangPunkt, { dato: '2099-06-07', tid: '09:00' });
    await meetingsRepo.leggTilPunkt(A.tenantId, sangPunkt, { tittel: 'Øvelsespunkt', type: 'annet', erOvelse: true });
    const sangM = await meetingsRepo.finn(A.tenantId, sangPunkt);
    await admin.post(`${M(sangPunkt)}/styring/punkt`, { csrf: csrf.admin, punktId: sangM.kjoreplan[0].id, tittel: 'Annen tittel', varighetMin: 6, punktNotat: 'Kort versjon' });
    let sangEtter = (await meetingsRepo.finn(A.tenantId, sangPunkt)).kjoreplan[0];
    const [[sangRad]] = await pool.query('SELECT tittel FROM kjoreplan_items WHERE id = ?', [sangEtter.id]);
    sjekk('kjapp endring: den lagrede tittelen på en sang står også (den brukes hvis sangen slettes)', sangRad.tittel, 'Amazing Grace');
    sjekk('kjapp endring av en sang: varighet og notat, og tittel, toneart og tempo står',
        [sangEtter.varighetMin, sangEtter.notat, sangEtter.tittel, sangEtter.egenToneart, sangEtter.egenTempoBpm, sangEtter.sangId], [6, 'Kort versjon', 'Amazing Grace', 'A', 90, A.s1]);
    vistStyring = JSON.parse((await admin.hent(`${M(sangPunkt)}/styring/data`)).tekst);
    sjekk('...og kontrollrommet vet at det er en sang (tittelfeltet er sperret der)', vistStyring.punkter.map((p) => p.sang), [true]);
    await admin.post(`${M(sangPunkt)}/styring/punkt`, { csrf: csrf.admin, punktId: sangM.ovelse.punkter[0].id, tittel: 'Kapret' });
    await admin.post(`${M(sangPunkt)}/styring/punkt`, { csrf: csrf.admin, punktId: A.m2Punkter[0], tittel: 'Kapret' });
    const [[styringKapret]] = await pool.query("SELECT COUNT(*) AS n FROM kjoreplan_items WHERE tittel = 'Kapret'");
    sjekk('...et punkt i øvelsen eller et annet møte kan ikke endres herfra', Number(styringKapret.n), 0);

    const forstePunkt = (await styringPunktene())[0];
    r = await admin.post(`${ST}/punkt`, { csrf: csrf.admin, punktId: forstePunkt.id, tittel: '  ', varighetMin: 99 });
    sjekk('tom tittel: 400, og ingenting lagres', r.status, 400);
    sjekk('...ingenting lagres', [(await styringPunktene())[0].tittel, (await styringPunktene())[0].varighetMin], ['Første', 10]);
    await admin.post(`${ST}/punkt`, { csrf: csrf.admin, punktId: forstePunkt.id, tittel: 'Første <b>ny</b>', varighetMin: 'mye', punktNotat: '' });
    // Kontrollrommet skriver titlene med textContent (sjekket i test-nettleser); siden selv har ingen av dem.
    sjekk('ugyldig varighet blir ingen varighet, og tittelen lagres som tekst og står ikke i kontrollrommets side',
        [(await styringPunktene())[0].varighetMin, (await styringPunktene())[0].tittel, (await admin.hent(`${A.B}/kontrollrom/${styrtMote}`)).tekst.includes('<b>ny')], [null, 'Første <b>ny</b>', false]);
    await admin.post(`${ST}/punkt`, { csrf: csrf.admin, punktId: forstePunkt.id, tittel: 'Første', varighetMin: 10 });

    r = await admin.post(`${ST}/nytt-punkt`, { csrf: csrf.admin, tittel: '   ' });
    sjekk('nytt punkt uten tittel: 400, og ingenting', [r.status, (await styringPunktene()).length], [400, 2]);
    await admin.post(`${ST}/nytt-punkt`, { csrf: csrf.admin, tittel: 'Nederst', varighetMin: 3 });
    sjekk('nytt punkt når ingenting går: nederst', (await styringPunktene()).map((p) => [p.tittel, p.varighetMin]), [['Første', 10], ['Andre', 5], ['Nederst', 3]]);
    await trykkStyring(admin, csrf.admin, 'neste');
    await admin.post(`${ST}/nytt-punkt`, { csrf: csrf.admin, tittel: 'Ekstra sang', varighetMin: 4 });
    sjekk('nytt punkt når noe går: rett etter det', (await styringPunktene()).map((p) => p.tittel), ['Første', 'Ekstra sang', 'Andre', 'Nederst']);
    sjekk('...det aktive punktet er det samme, og live ser det nye', [(await meetingsRepo.finn(A.tenantId, styrtMote)).aktivtPunktId, (await meetingsRepo.hentForWs(styrtMote)).kjoreplan[1].tittel], [forstePunkt.id, 'Ekstra sang']);
    const foerSig = JSON.parse((await admin.post(`${ST}/puls`, { csrf: csrf.admin })).tekst).signatur;
    await admin.post(`${ST}/punkt`, { csrf: csrf.admin, punktId: forstePunkt.id, tittel: 'Første', varighetMin: 12 });
    const etterSig = JSON.parse((await admin.post(`${ST}/puls`, { csrf: csrf.admin })).tekst).signatur;
    sjekk('pulsen sier fra når noe er endret, så de andre ser det', foerSig !== etterSig, true);

    // ---------------------------------------------------------------
    overskrift('Egne bemanningstyper på ett møte');
    // ---------------------------------------------------------------
    const konsert = await lagTidsmote('Konsert', [['Sang', 5]]);
    const annetMote = await lagTidsmote('Annet møte', [['Sang', 5]]);
    const KM = M(konsert);
    const typerI = async (id = konsert) => (await pool.query('SELECT id, navn FROM staffing_roles WHERE meeting_id = ? ORDER BY id', [id]))[0];
    const nyType = (navn, mote = konsert, okt = admin, c = csrf.admin) => okt.post(`${M(mote)}/bemanningstype`, { csrf: c, navn });
    let svarType = await nyType('Kamera <b>1</b>');
    const [kamera] = await typerI();
    sjekk('en type legges til på møtet', [svarType.status, kamera.navn, (await pool.query('SELECT tenant_id, gruppe, er_matrolle FROM staffing_roles WHERE id = ?', [kamera.id]))[0][0]], [302, 'Kamera <b>1</b>', { tenant_id: A.tenantId, gruppe: null, er_matrolle: 0 }]);
    sjekk('en møteleder får også', [(await nyType('Bilder', konsert, okter.moteleder, csrf.moteleder)).status, (await typerI()).length], [302, 2]);
    await pool.query('DELETE FROM staffing_roles WHERE meeting_id = ? AND navn = ?', [konsert, 'Bilder']);
    sjekk('et medlem får ikke', [(await nyType('Kapret', konsert, okter.medlem, csrf.medlem)).status, (await typerI()).length], [403, 1]);
    await admin.post(`${KM}/bemanningstype`, { navn: 'Uten CSRF' });
    sjekk('uten CSRF lages ingen type', (await typerI()).length, 1);
    svarType = await nyType('  ');
    const svarDobbel = await nyType('KAMERA <B>1</B>');
    const svarSammeSomOrg = await nyType('lyd');
    sjekk('tomt navn, samme navn og navnet på en av organisasjonens roller avvises, med beskjed',
        [(svarType.sted || '').includes('typeFeil=1'), (svarDobbel.sted || '').includes('typeFeil=1'), (svarSammeSomOrg.sted || '').includes('typeFeil=1'), (await typerI()).length], [true, true, true, 1]);
    sjekk('...og siden forklarer det', (await admin.hent(`${KM}/rediger?typeFeil=1`)).tekst.includes(nbTekst['bemanningstype.feil']), true);
    await nyType('Kamera <b>1</b>', annetMote);
    sjekk('det samme navnet går fint på et annet møte', (await typerI(annetMote)).length, 1);
    const [annenType] = await typerI(annetMote);
    await admin.post(`${M(Bo.m1)}/bemanningstype`, { csrf: csrf.admin, navn: 'Kapret' });
    sjekk('et møte i en annen organisasjon får ingen type, heller ikke rett i datalaget', [await staffingRepo.opprettForMote(A.tenantId, Bo.m1, 'Kapret'), (await typerI(Bo.m1)).length], [null, 0]);
    await nyType('x'.repeat(300), annetMote);
    sjekk('et for langt navn kortes av', (await typerI(annetMote))[1].navn.length, 100);
    await pool.query('DELETE FROM staffing_roles WHERE id = ?', [(await typerI(annetMote))[1].id]);

    let redigerSide = (await admin.hent(`${KM}/rediger`)).tekst;
    const rollerISkjema = (html) => JSON.parse((html.match(/const BEMANNING_ROLLER = (\[.*?\]);/) || [])[1]).map((r) => r.navn);
    sjekk('skjemaet på møtet har den, sist, og navnet er ren tekst', [rollerISkjema(redigerSide).slice(-1)[0], redigerSide.includes('Kamera &lt;b&gt;1&lt;/b&gt;'), redigerSide.includes('<div class="mote-dato">Kamera <b>')], ['Kamera <b>1</b>', true, false]);
    sjekk('...men ikke på et møte uten typer', rollerISkjema((await admin.hent(`${M(A.m2)}/rediger`)).tekst).includes('Kamera <b>1</b>'), false);
    sjekk('den er ikke under Roller, i matrisen, på personene eller blant organisasjonens roller',
        [(await admin.hent(`${A.B}/admin-roller`)).tekst.includes('Kamera &lt;b&gt;'), (await admin.hent(`${A.B}/admin/matrise`)).tekst.includes('Kamera &lt;b&gt;'), (await admin.hent(`${A.B}/admin-personer?rediger=${A.fri}`)).tekst.includes('Kamera &lt;b&gt;'), (await staffingRepo.hentAlle(A.tenantId)).some((r) => r.id === kamera.id)],
        [false, false, false, false]);

    const tildeltI = async (id = konsert) => (await pool.query('SELECT role_id, user_id FROM tildelinger WHERE meeting_id = ? ORDER BY role_id', [id]))[0];
    await admin.post(`${KM}/oppdater-bemanning`, { csrf: csrf.admin, [`rolle_${kamera.id}_personer`]: A.medlem, [`rolle_${A.lyd}_personer`]: A.fri, [`rolle_${annenType.id}_personer`]: A.ansatt });
    sjekk('folk settes opp på den, og en type fra et annet møte godtas ikke', await tildeltI(), [{ role_id: A.lyd, user_id: A.fri }, { role_id: kamera.id, user_id: A.medlem }]);
    const [[varsel]] = await pool.query("SELECT COUNT(*) AS n FROM varsler WHERE tenant_id = ? AND user_id = ? AND verdier LIKE '%Kamera%'", [A.tenantId, A.medlem]);
    sjekk('...personen får varsel, som ellers', Number(varsel.n) >= 1, true);
    vist = (await okter.medlem.hent(KM)).tekst;
    sjekk('...det står på møtesiden, som ren tekst', [vist.includes('rolle-blokk-tittel">Kamera &lt;b&gt;1&lt;/b&gt;<'), vist.includes('rolle-blokk-tittel">Kamera <b>')], [true, false]);
    sjekk('...i PDF-en', pdfLinjer((await admin.hent(`${KM}/program.pdf`, { binaer: true })).data).includes('KAMERA <B>1</B>'), true);
    sjekk('...på utskriften og i møtelista', [(await admin.hent(`${KM}/program`)).tekst.includes('Kamera &lt;b&gt;1&lt;/b&gt;'), (await admin.hent(`${A.B}/admin`)).tekst.includes('Kamera &lt;b&gt;1&lt;/b&gt;: ')], [true, true]);
    const kameraFeed = (await lagOkt(basis).hent(`${A.B}/feed.ics?k=${await usersRepo.hentEllerLagKalenderNokkel(A.tenantId, A.medlem)}`)).tekst.replace(/\r\n[ \t]/g, '');
    sjekk('...og i personens kalender', kameraFeed.includes('SUMMARY:Konsert – Kamera <b>1</b>'), true);

    await admin.post(`${KM}/oppdater-bemanning`, { csrf: csrf.admin, [`rolle_${kamera.id}_personer`]: A.medlem, [`rolle_${A.lyd}_personer`]: A.borte });
    sjekk('å lagre bemanningen igjen beholder den', (await tildeltI()).find((x) => x.role_id === kamera.id).user_id, A.medlem);
    await admin.post(`${A.B}/admin/matrise/bemanning`, { csrf: csrf.admin, moteId: konsert, roleId: A.lyd, userIder: A.fri });
    sjekk('...matrisen, som bare viser de andre, lar den stå', await tildeltI(), [{ role_id: A.lyd, user_id: A.fri }, { role_id: kamera.id, user_id: A.medlem }]);
    sjekk('...og matrisen kan ikke bemanne den', (await admin.post(`${A.B}/admin/matrise/bemanning`, { csrf: csrf.admin, moteId: konsert, roleId: kamera.id, userIder: A.fri })).status, 404);
    await admin.post(`${KM}/oppdater-punkt`, { csrf: csrf.admin, punktId: (await punkterI(konsert))[0].id, tittel: 'Sang', type: 'annet', varighetMin: 5, punktRoller: kamera.id });
    sjekk('et punkt i møtet kan merkes med den', (await meetingsRepo.finn(A.tenantId, konsert)).kjoreplan[0].rolleIder, [kamera.id]);
    await okter.medlem.post(`${KM}/svar`, { csrf: csrf.medlem, roleId: kamera.id, svar: 'avslatt', notat: 'Syk' });
    const [[avbud]] = await pool.query("SELECT COUNT(*) AS n FROM varsler WHERE tenant_id = ? AND user_id = ? AND verdier LIKE '%Kamera%'", [A.tenantId, A.admin]);
    sjekk('et avbud på den varsler med riktig navn', Number(avbud.n) >= 1, true);

    // Fjerne
    const [[orgFor]] = await pool.query('SELECT COUNT(*) AS n FROM staffing_roles WHERE id = ?', [A.lyd]);
    await admin.post(`${KM}/bemanningstype/${annenType.id}/fjern`, { csrf: csrf.admin });
    await admin.post(`${KM}/bemanningstype/${kamera.id}/fjern`, {});
    await okter.medlem.post(`${KM}/bemanningstype/${kamera.id}/fjern`, { csrf: csrf.medlem });
    const [[orgEtter]] = await pool.query('SELECT COUNT(*) AS n FROM staffing_roles WHERE id = ?', [A.lyd]);
    sjekk('et annet møtes type, uten CSRF eller som medlem: ingenting fjernes',
        [orgFor.n, orgEtter.n, (await typerI()).length, (await typerI(annetMote)).length], [1, 1, 1, 1]);
    const varslerFor = Number((await pool.query('SELECT COUNT(*) AS n FROM varsler WHERE tenant_id = ? AND user_id = ?', [A.tenantId, A.medlem]))[0][0].n);
    await admin.post(`${KM}/bemanningstype/${kamera.id}/fjern`, { csrf: csrf.admin });
    const varslerEtter = Number((await pool.query('SELECT COUNT(*) AS n FROM varsler WHERE tenant_id = ? AND user_id = ?', [A.tenantId, A.medlem]))[0][0].n);
    sjekk('fjernes typen, er den og vakten borte, de andre står, og den som sto der, får vite det',
        [await typerI(), await tildeltI(), varslerEtter > varslerFor, (await meetingsRepo.finn(A.tenantId, konsert)).kjoreplan[0].rolleIder], [[], [{ role_id: A.lyd, user_id: A.fri }], true, []]);
    await meetingsRepo.slett(A.tenantId, annetMote);
    sjekk('et slettet møte tar typen med seg', (await pool.query('SELECT COUNT(*) AS n FROM staffing_roles WHERE id = ?', [annenType.id]))[0][0].n, 0);

    // Fjerne en av organisasjonens roller fra ett møte
    const utenLys = await lagTidsmote('Uten lyd', [['Sang', 5]]);
    const medLyd = await lagTidsmote('Med lyd', [['Sang', 5]]);
    const UL = M(utenLys);
    const rolleIderI = (html) => JSON.parse((html.match(/const BEMANNING_ROLLER = (\[.*?\]);/) || [])[1]).map((r) => r.id);
    await admin.post(`${UL}/oppdater-bemanning`, { csrf: csrf.admin, [`rolle_${A.lyd}_personer`]: A.medlem });
    await admin.post(`${UL}/oppdater-punkt`, { csrf: csrf.admin, punktId: (await punkterI(utenLys))[0].id, tittel: 'Sang', type: 'annet', varighetMin: 5, punktRoller: A.lyd });
    await admin.post(`${M(medLyd)}/oppdater-bemanning`, { csrf: csrf.admin, [`rolle_${A.lyd}_personer`]: A.fri });
    await admin.post(`${UL}/bemanningstype/${A.lyd}/fjern`, {});
    await okter.medlem.post(`${UL}/bemanningstype/${A.lyd}/fjern`, { csrf: csrf.medlem });
    sjekk('uten CSRF eller som medlem fjernes ingen rolle', [(await staffingRepo.hentFjernetFraMote(A.tenantId, utenLys)).length, (await tildeltI(utenLys)).length], [0, 1]);
    const varslerForFjern = Number((await pool.query('SELECT COUNT(*) AS n FROM varsler WHERE tenant_id = ? AND user_id = ?', [A.tenantId, A.medlem]))[0][0].n);
    await admin.post(`${UL}/bemanningstype/${A.lyd}/fjern`, { csrf: csrf.admin });
    sjekk('en av organisasjonens roller kan fjernes: vakten går, personen får vite det, og punktets merking er borte',
        [await tildeltI(utenLys), Number((await pool.query('SELECT COUNT(*) AS n FROM varsler WHERE tenant_id = ? AND user_id = ?', [A.tenantId, A.medlem]))[0][0].n) > varslerForFjern, (await meetingsRepo.finn(A.tenantId, utenLys)).kjoreplan[0].rolleIder],
        [[], true, []]);
    sjekk('...rollen består: i organisasjonen, under Roller og på andre møter, med folkene sine',
        [(await staffingRepo.hentAlle(A.tenantId)).some((r) => r.id === A.lyd), (await staffingRepo.hentForMote(A.tenantId, medLyd)).some((r) => r.id === A.lyd), (await tildeltI(medLyd)).length], [true, true, 1]);
    redigerSide = (await admin.hent(`${UL}/rediger`)).tekst;
    sjekk('...den er ute av skjemaet, og står under «Fjernet» med «Legg tilbake»',
        [rolleIderI(redigerSide).includes(A.lyd), redigerSide.includes(`/bemanningstype/${A.lyd}/tilbake`), redigerSide.includes(`/bemanningstype/${A.lyd}/fjern`)], [false, true, false]);
    sjekk('...skjemaet på et annet møte har den', rolleIderI((await admin.hent(`${M(medLyd)}/rediger`)).tekst).includes(A.lyd), true);
    await admin.post(`${UL}/oppdater-bemanning`, { csrf: csrf.admin, [`rolle_${A.lyd}_personer`]: A.medlem });
    sjekk('...og den kan ikke bemannes med et skjema som sender den likevel', await tildeltI(utenLys), []);
    sjekk('...heller ikke gjennom matrisen', (await admin.post(`${A.B}/admin/matrise/bemanning`, { csrf: csrf.admin, moteId: utenLys, roleId: A.lyd, userIder: A.fri })).status, 404);
    await pool.query('INSERT IGNORE INTO user_vanlige_roller (user_id, role_id) VALUES (?, ?)', [A.fri, A.lyd]);
    sjekk('...bemanningsforslaget foreslår den ikke, men gjør det på et annet møte',
        [(await forslagRepo.foreslaa(A.tenantId, await meetingsRepo.finn(A.tenantId, utenLys))).forslag.some((f) => f.roleId === A.lyd),
            (await forslagRepo.foreslaa(A.tenantId, await meetingsRepo.finn(A.tenantId, await lagTidsmote('Tomt møte', [['Sang', 5]])))).forslag.some((f) => f.roleId === A.lyd)], [false, true]);
    await pool.query('DELETE FROM user_vanlige_roller WHERE user_id = ? AND role_id = ?', [A.fri, A.lyd]);
    const matriseSide = (await admin.hent(`${A.B}/admin/matrise`)).tekst;
    sjekk('...matrisen viser en strek for det møtet, og en vanlig celle for andre',
        [matriseSide.includes(`data-mote-id="${utenLys}" data-rolle-id="${A.lyd}"`), matriseSide.includes(`data-mote-id="${medLyd}" data-rolle-id="${A.lyd}"`), matriseSide.includes('matrise-fjernet')], [false, true, true]);
    const hullTall = Number((/(\d+) ubemannede roller/.exec(matriseSide) || [])[1]);
    sjekk('...og en fjernet rolle teller ikke som et hull', hullTall, (matriseSide.match(/<td class="matrise-hull"/g) || []).length);
    // Punkter kopiert inn: merkingen følger ikke med for en rolle som er fjernet herfra.
    await admin.post(`${M(medLyd)}/oppdater-punkt`, { csrf: csrf.admin, punktId: (await punkterI(medLyd))[0].id, tittel: 'Sang', type: 'annet', varighetMin: 5, punktRoller: A.lyd });
    await admin.post(`${UL}/kopier-fra-mote`, { csrf: csrf.admin, kildeMoteId: medLyd });
    const kopiertePunkter = (await meetingsRepo.finn(A.tenantId, utenLys)).kjoreplan;
    sjekk('...punkter kopiert inn tar ikke med merkingen for den', [kopiertePunkter.length, kopiertePunkter[kopiertePunkter.length - 1].rolleIder], [2, []]);
    // Søndagsskolen viser organisasjonens roller, og må spørre selv.
    await staffingRepo.opprett(A.tenantId, 'Småbarn', 'sondagsskole');
    const smabarn = (await staffingRepo.hentAlle(A.tenantId)).find((r) => r.navn === 'Småbarn').id;
    await staffingRepo.fjernFraMote(A.tenantId, utenLys, smabarn);
    const ssSide = (await admin.hent(`${A.B}/sondagsskole`)).tekst;
    sjekk('...søndagsskolen viser en strek for det møtet, og en vanlig celle for andre',
        [ssSide.includes(`data-mote-id="${utenLys}" data-rolle-id="${smabarn}"`), ssSide.includes(`data-mote-id="${medLyd}" data-rolle-id="${smabarn}"`), ssSide.includes('matrise-fjernet')], [false, true, true]);
    sjekk('...og den kan ikke bemannes der', (await admin.post(`${A.B}/sondagsskole/bemanning`, { csrf: csrf.admin, moteId: utenLys, roleId: smabarn, userIder: A.fri })).status, 403);
    await staffingRepo.slett(A.tenantId, smabarn);
    // Vilkårene i datalaget. Rutene ville stoppet de fleste av disse før de kom hit.
    const vakt = await staffingRepo.opprettForMote(A.tenantId, medLyd, 'Vakt');
    await staffingRepo.fjernFraMote(A.tenantId, medLyd, vakt);
    await staffingRepo.slettForMote(A.tenantId, medLyd, A.lyd);
    await staffingRepo.slettForMote(Bo.tenantId, medLyd, vakt);
    await staffingRepo.slettForMote(A.tenantId, utenLys, vakt);
    await staffingRepo.fjernFraMote(Bo.tenantId, medLyd, A.lyd);
    sjekk('i datalaget: en egen type kan ikke «fjernes», og bare den selv kan slettes, av riktig organisasjon og møte',
        [(await staffingRepo.hentFjernetFraMote(A.tenantId, medLyd)).length, (await staffingRepo.hentAlle(A.tenantId)).some((r) => r.id === A.lyd), (await typerI(medLyd)).map((r) => r.id)], [0, true, [vakt]]);
    sjekk('...og lista over fjernede roller er organisasjonens egen', [(await staffingRepo.hentFjernetFraMote(Bo.tenantId, utenLys)).length, await staffingRepo.hentFjernetForMoter(Bo.tenantId, [utenLys]), [...(await staffingRepo.hentFjernetForMoter(A.tenantId, [utenLys]))[utenLys]]], [0, {}, [A.lyd]]);
    await staffingRepo.slettForMote(A.tenantId, medLyd, vakt);
    await admin.post(`${UL}/bemanningstype/${A.lyd}/tilbake`, {});
    sjekk('uten CSRF legges den ikke tilbake', (await staffingRepo.hentFjernetFraMote(A.tenantId, utenLys)).length, 1);
    await admin.post(`${M(Bo.m1)}/bemanningstype/${Bo.lyd}/fjern`, { csrf: csrf.admin });
    await staffingRepo.fjernFraMote(A.tenantId, utenLys, Bo.lyd);
    await staffingRepo.fjernFraMote(Bo.tenantId, utenLys, A.lyd);
    await staffingRepo.leggTilbakePaMote(Bo.tenantId, utenLys, A.lyd);
    sjekk('en annen organisasjon kan ikke fjerne eller legge tilbake', [(await staffingRepo.hentFjernetFraMote(Bo.tenantId, Bo.m1)).length, (await staffingRepo.hentFjernetFraMote(A.tenantId, utenLys)).map((r) => r.id)], [0, [A.lyd]]);
    await admin.post(`${UL}/bemanningstype/${A.lyd}/tilbake`, { csrf: csrf.admin });
    sjekk('legges den tilbake, er den i skjemaet igjen, tom', [rolleIderI((await admin.hent(`${UL}/rediger`)).tekst).includes(A.lyd), await tildeltI(utenLys)], [true, []]);
    await admin.post(`${UL}/bemanningstype/${A.lyd}/fjern`, { csrf: csrf.admin });
    await meetingsRepo.slett(A.tenantId, utenLys);
    sjekk('et slettet møte tar merket med seg, og rollen består', [(await pool.query('SELECT COUNT(*) AS n FROM mote_roller_av WHERE meeting_id = ?', [utenLys]))[0][0].n, (await staffingRepo.hentAlle(A.tenantId)).some((r) => r.id === A.lyd)], [0, true]);

    // ---------------------------------------------------------------
    overskrift('Kjøreplanen og øvelsen på hver sin side (v1.94)');
    // ---------------------------------------------------------------
    {
        const psId = await lagTidsmote('Plansider', [['Velkommen', 5], ['Lovsang', 20], ['Tale', 25], ['Bønn', 5], ['Avslutning', 5]]);
        const PS = M(psId);
        const boks = (html, del) => { const i = html.indexOf(`href="${PS}/${del}"`); return i === -1 ? '' : html.slice(i, html.indexOf('</a>', i)); };
        let red = (await admin.hent(`${PS}/rediger`)).tekst;
        sjekk('redigeringen har en boks for hver, uten listene og skjemaene for punktene',
            [!!boks(red, 'kjoreplan'), !!boks(red, 'ovelse'), red.includes('id="kjoreplan-liste"'), red.includes('/legg-til-punkt"'), red.includes('/importer-mal"'), red.includes('id="ovelse-liste"'), red.includes(`action="${PS}/ovelse"`)],
            [true, true, false, false, false, false, false]);
        sjekk('...kjøreplanens boks: antall punkter, når den er ferdig, og de fire første',
            [boks(red, 'kjoreplan').includes(nbTekst['planBoks.punkter'].replace('{n}', 5)), boks(red, 'kjoreplan').includes(nbTekst['planBoks.ferdig'].replace('{tid}', '12:00')),
                boks(red, 'kjoreplan').includes('Velkommen · Lovsang · Tale · Bønn …')], [true, true, true]);
        sjekk('...øvelsens boks: ingen øvelse ennå', boks(red, 'ovelse').includes(nbTekst['planBoks.ingenOvelse']), true);

        let side = (await admin.hent(`${PS}/ovelse`)).tekst;
        sjekk('øvelsens side uten øvelse: skjemaet for tiden, og kjøreplanens boks',
            [side.includes(`action="${PS}/ovelse"`), side.includes(nbTekst['ovelse.leggTil']), side.includes('id="ovelse-liste"'), !!boks(side, 'kjoreplan'), !!boks(side, 'ovelse')], [true, true, false, true, false]);
        r = await admin.post(`${PS}/ovelse`, { csrf: csrf.admin, ovelseDato: '2099-06-06', ovelseTid: '18:00' });
        const r2 = await admin.post(`${PS}/ovelse`, { csrf: csrf.admin, ovelseDato: '2099-02-30', ovelseTid: '18:00' });
        sjekk('øvelsen lagres på sin egen side, og en ugyldig dato sender tilbake dit med beskjeden', [r.sted, r2.sted], [`${PS}/ovelse`, `${PS}/ovelse?ovelseFeil=1`]);
        r = await admin.post(`${PS}/legg-til-punkt`, { csrf: csrf.admin, del: 'ovelse', tittel: 'Lydsjekk', type: 'annet', varighetMin: 30 });
        let r3 = await admin.post(`${PS}/legg-til-punkt`, { csrf: csrf.admin, tittel: 'Kunngjøringer', type: 'annet' });
        sjekk('et nytt punkt: tilbake til siden det ble lagt til fra', [r.sted, r3.sted], [`${PS}/ovelse`, `${PS}/kjoreplan`]);

        side = (await admin.hent(`${PS}/ovelse`)).tekst;
        sjekk('øvelsens side: lista, skjemaet for et nytt punkt i øvelsen, «Fjern øvelsen» og kjøreplanens boks',
            [side.includes('id="ovelse-liste"'), /action="[^"]*\/legg-til-punkt"[\s\S]*?name="del" value="ovelse"/.test(side), side.includes(`action="${PS}/ovelse/fjern"`), !!boks(side, 'kjoreplan'), side.includes('id="kjoreplan-liste"')],
            [true, true, true, true, false]);
        side = (await admin.hent(`${PS}/kjoreplan`)).tekst;
        const nyttSkjema = (side.match(/action="[^"]*\/legg-til-punkt"[\s\S]*?<\/form>/) || [''])[0];
        sjekk('kjøreplanens side: lista, et nytt punkt i møtet, mal og kopiering, lagre som mal, publiseringen og øvelsens boks',
            [side.includes('id="kjoreplan-liste"'), !!nyttSkjema && !nyttSkjema.includes('name="del"'), side.includes(`action="${PS}/importer-mal"`), side.includes(`action="${PS}/lagre-som-mal"`),
                side.includes('name="tilbake" value="kjoreplan"'), !!boks(side, 'ovelse'), side.includes('id="ovelse-liste"')], [true, true, true, true, true, true, false]);
        sjekk('...med Rediger merket i møtemenyen og en lenke tilbake til redigeringen',
            [/class="mote-nav-lenke aktiv"\s*aria-current="page">[^<]*<\/a>/.exec(side)[0].includes(nbTekst['motenav.rediger']), side.includes(`href="${PS}/rediger">${nbTekst['planside.tilRedigering']}`)], [true, true]);
        red = (await admin.hent(`${PS}/rediger`)).tekst;
        sjekk('redigeringens øvelsesboks viser dagen, tiden og punktet', [boks(red, 'ovelse').includes('18:00'), boks(red, 'ovelse').includes(nbTekst['planBoks.punkterEn'].replace('{n}', 1)), boks(red, 'ovelse').includes('Lydsjekk')], [true, true, true]);

        const ps = await meetingsRepo.finn(A.tenantId, psId);
        const ovP = ps.ovelse.punkter[0];
        const moP = ps.kjoreplan.find((p) => p.tittel === 'Kunngjøringer');
        const steder = async (sti, felter) => [(await admin.post(`${PS}${sti}`, { csrf: csrf.admin, ...felter(ovP) })).sted, (await admin.post(`${PS}${sti}`, { csrf: csrf.admin, ...felter(moP) })).sted];
        sjekk('endre og flytte: tilbake etter hvor punktet står', [
            await steder('/oppdater-punkt', (p) => ({ punktId: p.id, tittel: p.tittel, type: 'annet' })),
            await steder('/flytt-punkt', (p) => ({ punktId: p.id, retning: 'opp' })),
        ], [[`${PS}/ovelse`, `${PS}/kjoreplan`], [`${PS}/ovelse`, `${PS}/kjoreplan`]]);
        sjekk('...også siste linje, med ankeret til lista', await steder('/slutt-tekst', (p) => ({ del: p.erOvelse ? 'ovelse' : 'mote', tekst: '' })),
            [`${PS}/ovelse#ovelse-liste`, `${PS}/kjoreplan#kjoreplan-liste`]);
        const filtype = await lastOpp(ovP.id, 'program.exe', Buffer.from('MZ'), 'annet', 'application/octet-stream', psId);
        const forStor = await lastOpp(ovP.id, 'stor.pdf', Buffer.concat([PDF, Buffer.alloc(1100 * 1024)]), 'node', 'application/pdf', psId);
        const iMotet = await lastOpp(moP.id, 'program.exe', Buffer.from('MZ'), 'annet', 'application/octet-stream', psId);
        sjekk('en avvist fil: tilbake til siden punktet står på, med beskjeden (også når opplastingen stoppes underveis)',
            [filtype.sted, forStor.sted, iMotet.sted], [`${PS}/ovelse?vedleggFeil=filtype`, `${PS}/ovelse?vedleggFeil=stor`, `${PS}/kjoreplan?vedleggFeil=filtype`]);
        side = (await admin.hent(`${PS}/ovelse?vedleggFeil=filtype`)).tekst;
        sjekk('...og øvelsens side viser den', side.includes((nbTekst['vedlegg.feil.filtype'] || '¤').split('{')[0].trim()), true);
        sjekk('publisering fra kjøreplanens side: tilbake dit', (await admin.post(`${PS}/publiser`, { csrf: csrf.admin, publisert: '1', tilbake: 'kjoreplan' })).sted, `${PS}/kjoreplan`);
        r = await admin.post(`${PS}/kopier-fra-mote`, { csrf: csrf.admin, kildeMoteId: blandet });
        sjekk('kopier fra et annet møte: til kjøreplanens side med antallet', r.sted, `${PS}/kjoreplan?lagtTil=4`);
        sjekk('slett: tilbake etter hvor punktet sto', [(await admin.post(`${PS}/slett-punkt`, { csrf: csrf.admin, punktId: ovP.id })).sted, (await admin.post(`${PS}/slett-punkt`, { csrf: csrf.admin, punktId: moP.id })).sted],
            [`${PS}/ovelse`, `${PS}/kjoreplan`]);
        sjekk('«Fjern øvelsen»: tilbake til redigeringen, der boksen sier at det ikke er noen', [(await admin.post(`${PS}/ovelse/fjern`, { csrf: csrf.admin })).sted,
            boks((await admin.hent(`${PS}/rediger`)).tekst, 'ovelse').includes(nbTekst['planBoks.ingenOvelse'])], [`${PS}/rediger#plan`, true]);
        sjekk('et medlem får ikke sidene, og et møte i en annen organisasjon finnes ikke',
            [(await okter.medlem.hent(`${PS}/kjoreplan`)).status, (await okter.medlem.hent(`${PS}/ovelse`)).status, (await admin.hent(`${M(Bo.m1)}/kjoreplan`)).status, (await admin.hent(`${M(Bo.m1)}/ovelse`)).status],
            [403, 403, 404, 404]);
        const tomt = await lagTidsmote('Uten punkter', []);
        sjekk('et møte uten punkter: boksen sier det', boks((await admin.hent(`${M(tomt)}/rediger`)).tekst.replaceAll(`${M(tomt)}/`, `${PS}/`), 'kjoreplan').includes(nbTekst['planBoks.ingenPunkter']), true);
    }

    // ---------------------------------------------------------------
    overskrift('Bolker på kjøreplanens side (v1.106): skjemaene, innrykket og slettingen');
    // ---------------------------------------------------------------
    {
        const T = A.tenantId;
        const BK = await meetingsRepo.opprett(T, { dato: '2099-10-01', tid: '11:00', tittel: 'Bolker i skjemaet', notat: '' });
        const BK2 = await meetingsRepo.opprett(T, { dato: '2099-10-02', tid: '11:00', tittel: 'Et annet møte', notat: '' });
        const fremmedBolk = await meetingsRepo.leggTilPunkt(T, BK2, { tittel: 'Annen bolk', type: 'bolk' });
        const velk = await meetingsRepo.leggTilPunkt(T, BK, { tittel: 'Velkommen', type: 'tale', varighetMin: 3 });
        const P = M(BK);
        const leggTil = (felter) => admin.post(P + '/legg-til-punkt', { csrf: csrf.admin, ...felter });
        const rader = async () => (await pool.query('SELECT id, tittel, type, forelder_id, lovsang_fyller FROM kjoreplan_items WHERE meeting_id = ? ORDER BY rekkefolge, id', [BK]))[0];
        const finnId = async (tittel) => (await rader()).find((r) => r.tittel === tittel)?.id;

        await leggTil({ tittel: 'Lovsang', type: 'bolk', varighetMin: '15', lovsangFyller: '1', lovsangSkjema: '1' });
        const bolk = await finnId('Lovsang');
        await leggTil({ tittel: 'Tale', type: 'tale', varighetMin: '20' });
        const r1 = await leggTil({ tittel: 'Store Gud', type: 'sang', varighetMin: '5', bolkId: String(bolk) });
        await leggTil({ tittel: 'Hosianna', type: 'sang', varighetMin: '7', bolkId: String(bolk) });
        const [s1, s2, tale] = [await finnId('Store Gud'), await finnId('Hosianna'), await finnId('Tale')];
        const antallFor = (await rader()).length;
        await leggTil({ tittel: 'I en annens bolk', type: 'sang', bolkId: String(fremmedBolk) });
        await leggTil({ tittel: 'I en tale', type: 'sang', bolkId: String(tale) });
        await leggTil({ tittel: 'Med tull', type: 'sang', bolkId: 'abc' });
        sjekk('«Legg til punkt»: en bolk med Lovsang, og to sanger inni som står rett etter den, også lagt til etter talen', [
            r1.sted, (await rader()).map((r) => [r.tittel, r.type, r.forelder_id, Number(r.lovsang_fyller)]),
        ], [`${P}/kjoreplan`, [['Velkommen', 'tale', null, 0], ['Lovsang', 'bolk', null, 1], ['Store Gud', 'sang', bolk, 0], ['Hosianna', 'sang', bolk, 0], ['Tale', 'tale', null, 0]]]);
        sjekk('en bolk fra et annet møte, et punkt som ikke er en bolk, eller tull: ingen rad', (await rader()).length, antallFor);

        let side = (await admin.hent(`${P}/kjoreplan`)).tekst;
        const fra = side.indexOf(`data-punkt-id="${bolk}"`);
        const bolkDel = fra === -1 ? '' : side.slice(fra, side.indexOf(`data-punkt-id="${tale}"`));
        sjekk('siden: bolken er en rad med sin egen liste, sangene står i den, talen utenfor, og «12 av 15 min»', [
            fra !== -1 && side.lastIndexOf('<li', fra) > side.lastIndexOf('</li>', fra) && side.slice(side.lastIndexOf('<li', fra), fra).includes('kjoreplan-bolk'),
            bolkDel.includes('kjoreplan-bolk-innhold'), bolkDel.includes(`data-punkt-id="${s1}"`), bolkDel.includes(`data-punkt-id="${s2}"`),
            bolkDel.includes(nbTekst['red.bolkBudsjett'].replace('{brukt}', 12).replace('{n}', 15)), bolkDel.includes('bolk-budsjett over'),
        ], [true, true, true, true, true, false]);
        sjekk('...og skjemaene inni bolken sender bolkens id, og «Lovsang kan fylle denne» står i skjemaet for nye punkter',
            [bolkDel.includes(`name="bolkId" value="${bolk}"`), side.includes('name="lovsangFyller"')], [true, true]);

        // Endre: over budsjettet, ut og inn av bolken, merket.
        const endre = (id, felter) => admin.post(P + '/oppdater-punkt', { csrf: csrf.admin, punktId: String(id), ...felter });
        await endre(s2, { tittel: 'Hosianna', type: 'sang', varighetMin: '11' });
        side = (await admin.hent(`${P}/kjoreplan`)).tekst;
        sjekk('over budsjettet: «16 av 15 min» i rødt', side.includes(`bolk-budsjett over">${nbTekst['red.bolkBudsjett'].replace('{brukt}', 16).replace('{n}', 15)}`), true);
        await endre(s1, { tittel: 'Store Gud', type: 'sang', varighetMin: '5', bolkId: '' });
        sjekk('«Bolk: ikke i en bolk» flytter punktet ut, rett etter bolken', (await rader()).map((r) => [r.tittel, r.forelder_id]),
            [['Velkommen', null], ['Lovsang', null], ['Hosianna', bolk], ['Store Gud', null], ['Tale', null]]);
        await endre(s1, { tittel: 'Store Gud', type: 'sang', varighetMin: '5', bolkId: String(bolk) });
        await endre(s1, { tittel: 'Ikke lagret', type: 'sang', varighetMin: '5', bolkId: String(tale) });
        sjekk('...og inn igjen bakerst; en bolk som ikke er en bolk, lagrer ingenting', (await rader()).map((r) => [r.tittel, r.forelder_id]),
            [['Velkommen', null], ['Lovsang', null], ['Hosianna', bolk], ['Store Gud', bolk], ['Tale', null]]);
        await endre(bolk, { tittel: 'Lovsang', type: 'bolk', varighetMin: '15' });
        const utenMerke = Number((await rader()).find((r) => r.id === bolk).lovsang_fyller);
        await endre(bolk, { tittel: 'Lovsang', type: 'bolk', varighetMin: '15', lovsangSkjema: '1' });
        sjekk('«Lovsang kan fylle» røres bare når skjemaet viste valget', [utenMerke, Number((await rader()).find((r) => r.id === bolk).lovsang_fyller)], [1, 0]);
        await endre(bolk, { tittel: 'Lovsang', type: 'bolk', varighetMin: '15', lovsangSkjema: '1', lovsangFyller: '1' });

        // Dra-og-slipp: svaret har id-ene, så siden kan sette klokkeslettene på riktig rad.
        const sortert = await admin.post(P + '/sorter-punkter', { csrf: csrf.admin, rekkefolge: `${s1},${s2}` });
        sjekk('sortering innen bolken: svaret har hele lista og klokkeslettene', (() => { try { const j = JSON.parse(sortert.tekst); return [j.ider, j.tider.starter]; } catch { return [sortert.status]; } })(),
            [[velk, bolk, s1, s2, tale], ['11:00', '11:03', '11:03', '11:08', '11:19']]);
        // En gammel fane der et punkt fortsatt står øverst, men er flyttet inn i bolken: avvist med en feilkode, så siden
        // sier fra og laster på nytt i stedet for å vise en rekkefølge som ikke ble lagret.
        const forBlandet = (await rader()).map((r) => r.id);
        const blandet = await admin.post(P + '/sorter-punkter', { csrf: csrf.admin, rekkefolge: `${tale},${s1},${velk},${bolk}` });
        sjekk('dra-og-slipp med punkter fra to nivåer: 409, og ingenting flyttet', [blandet.status, (await rader()).map((r) => r.id)], [409, forBlandet]);

        // Slette bolken: punktene inni og filene deres, ingen andre filer.
        const filInni = await leggFil(T, { punktId: s1, navn: 'inni.pdf' });
        const filUtenfor = await leggFil(T, { punktId: velk, navn: 'utenfor.pdf' });
        side = (await admin.hent(`${P}/kjoreplan`)).tekst;
        sjekk('«Slett» på bolken sier hvor mange punkter som går med',
            side.includes(nbTekst['bolk.slettBekreft'].replace('{tittel}', 'Lovsang').replace('{n}', 2)), true);
        await admin.post(P + '/slett-punkt', { csrf: csrf.admin, punktId: String(bolk) });
        sjekk('slettet bolk: punktene inni og fila deres er borte, fila på et annet punkt står',
            [(await rader()).map((r) => r.tittel), fs.existsSync(filInni.sti), fs.existsSync(filUtenfor.sti), fs.existsSync(filM2.sti)],
            [['Velkommen', 'Tale'], false, true, true]);
    }

    // ---------------------------------------------------------------
    overskrift('Bolker: maler, «Kopier fra» og faste møter (v1.106)');
    // ---------------------------------------------------------------
    {
        const T = A.tenantId;
        const nyttMote = (dato, tittel) => meetingsRepo.opprett(T, { dato, tid: '11:00', tittel, notat: '' });
        const leggTil = (moteId, felter) => meetingsRepo.leggTilPunkt(T, moteId, felter);
        // Hvert punkt: [tittel, type, indeksen til bolken i samme liste, «Lovsang kan fylle», varighet].
        const strukturAv = (liste) => liste.map((p) => [p.tittel, p.type, p.bolkId ? liste.findIndex((q) => q.id === p.bolkId) : null, p.lovsangFyller, p.varighetMin]);
        const struktur = async (id) => strukturAv((await meetingsRepo.finn(T, id)).kjoreplan);
        const tider = async (id) => { const m = await meetingsRepo.finn(T, id); return punktTider(m.tid, m.kjoreplan); };
        const malId = async (navn) => (await pool.query('SELECT id FROM kjoreplan_maler WHERE tenant_id = ? AND navn = ? ORDER BY id DESC LIMIT 1', [T, navn]))[0][0].id;

        const BM = await nyttMote('2099-10-04', 'Med bolk');
        await leggTil(BM, { tittel: 'Velkommen', type: 'tale', varighetMin: 3 });
        const bolk = await leggTil(BM, { tittel: 'Lovsang', type: 'bolk', varighetMin: 15, lovsangFyller: true });
        await leggTil(BM, { tittel: 'Amazing Grace', type: 'sang', sangId: A.s1, varighetMin: 5, bolkId: bolk });
        await leggTil(BM, { tittel: 'Hosianna', type: 'sang', varighetMin: 7, bolkId: bolk });
        await leggTil(BM, { tittel: 'Tale', type: 'tale', varighetMin: 20 });
        const forventet = [
            ['Velkommen', 'tale', null, false, 3], ['Lovsang', 'bolk', null, true, 15],
            ['Amazing Grace', 'sang', 1, false, 5], ['Hosianna', 'sang', 1, false, 7], ['Tale', 'tale', null, false, 20],
        ];
        sjekk('møtet med bolken står som ventet', [await struktur(BM), await tider(BM)],
            [forventet, { starter: ['11:00', '11:03', '11:03', '11:08', '11:15'], slutt: '11:35' }]);

        await admin.post(M(BM) + '/lagre-som-mal', { csrf: csrf.admin, malNavn: 'Med lovsangsbolk' });
        const bolkMal = await malId('Med lovsangsbolk');
        const [malRader] = await pool.query(
            `SELECT i.tittel, b.tittel AS bolk, i.lovsang_fyller FROM kjoreplan_mal_items i LEFT JOIN kjoreplan_mal_items b ON b.id = i.forelder_id
              WHERE i.mal_id = ? ORDER BY i.rekkefolge`, [bolkMal]);
        sjekk('«Lagre som mal»: malen har bolken med punktene inni, og merket for Lovsang',
            malRader.map((r) => [r.tittel, r.bolk, Number(r.lovsang_fyller)]),
            [['Velkommen', null, 0], ['Lovsang', null, 1], ['Amazing Grace', 'Lovsang', 0], ['Hosianna', 'Lovsang', 0], ['Tale', null, 0]]);
        const malLest = await malerRepo.finn(T, bolkMal);
        sjekk('malpunktene har bolkId og lovsangFyller når de leses', [malLest.punkter[2].bolkId, malLest.punkter[1].lovsangFyller], [malLest.punkter[1].id, true]);
        // Malsiden viser bolken som en overskrift uten nummer, og punktene inni rykket inn, nummerert som det som kjøres.
        const malSide = (await admin.hent(`${A.B}/admin-maler?vis=${bolkMal}`)).tekst;
        const malRad = (tittel) => {
            const i = malSide.indexOf(`${tittel}</div>`);
            const li = malSide.lastIndexOf('<li class="mote-rad', i);
            const dato = malSide.lastIndexOf('<div class="mote-dato"', i);
            const tekst = malSide.slice(malSide.indexOf('>', dato) + 1, i + tittel.length).trim();
            return [malSide.slice(li, malSide.indexOf('>', li)).replace(/^<li class="|"$/g, ''), (tekst.match(/^(\d+)\. /) || [])[1] || null];
        };
        sjekk('malsiden: bolken er en overskrift uten nummer, punktene inni er rykket inn og nummerert',
            ['Velkommen', 'Lovsang', 'Amazing Grace', 'Hosianna', 'Tale'].map(malRad),
            [['mote-rad', '1'], ['mote-rad punkt-bolk', null], ['mote-rad punkt-i-bolk', '2'], ['mote-rad punkt-i-bolk', '3'], ['mote-rad', '4']]);

        const fraMal = await nyttMote('2099-10-11', 'Fra malen');
        await admin.post(M(fraMal) + '/importer-mal', { csrf: csrf.admin, malId: bolkMal });
        sjekk('«Sett inn mal» gir samme bolk, merking og tider', [await struktur(fraMal), await tider(fraMal)], [forventet, await tider(BM)]);

        const kopi = await nyttMote('2099-10-18', 'Kopi');
        await admin.post(M(kopi) + '/kopier-fra-mote', { csrf: csrf.admin, kildeMoteId: BM });
        sjekk('«Kopier fra» gir det samme', await struktur(kopi), forventet);
        await admin.post(M(kopi) + '/kopier-fra-mote', { csrf: csrf.admin, kildeMoteId: BM });
        sjekk('...og kopiert en gang til står den nye bolken bakerst med sine egne punkter',
            await struktur(kopi), [...forventet, ...forventet.map(([a, b, f, l, v]) => [a, b, f === null ? null : f + 5, l, v])]);

        const serier = require('../src/repos/moteserier');
        const { lesMonster: monster } = require('../src/moteserie');
        const bolkSerie = await serier.opprett(T, {
            ...monster({ gjentas: 'uke1', startDato: '2099-11-01', sluttDato: '2099-11-08' }).serie,
            tittel: 'Fast med bolk', tid: '11:00', kjoreplanMalId: bolkMal,
        });
        const bolkMoter = await serier.fyllFram(T, bolkSerie, { idag: '2099-10-20' });
        sjekk('faste møter med malen får bolken', [bolkMoter.length, ...await Promise.all(bolkMoter.map(struktur))], [2, forventet, forventet]);

        // Øvelsen: en bolk der også. Uten øvelse i møtet faller øvelsens punkter bort, og møtets bolk beholder punktene sine.
        await meetingsRepo.settOvelse(T, BM, { dato: '2099-10-03', tid: '18:00' });
        const ovB = await leggTil(BM, { tittel: 'Øvelse lovsang', type: 'bolk', varighetMin: 30, erOvelse: true });
        await leggTil(BM, { tittel: 'Gjennomgang', type: 'sang', varighetMin: 10, bolkId: ovB, erOvelse: true });
        await admin.post(M(BM) + '/lagre-som-mal', { csrf: csrf.admin, malNavn: 'Bolk med øvelse' });
        const ovMal = await malId('Bolk med øvelse');
        const medOv = await nyttMote('2099-10-25', 'Med øvelse');
        await admin.post(M(medOv) + '/importer-mal', { csrf: csrf.admin, malId: ovMal });
        const medOvNa = await meetingsRepo.finn(T, medOv);
        sjekk('en mal med en bolk i øvelsen: begge listene får sin bolk',
            [strukturAv(medOvNa.ovelse ? medOvNa.ovelse.punkter : []), strukturAv(medOvNa.kjoreplan)],
            [[['Øvelse lovsang', 'bolk', null, false, 30], ['Gjennomgang', 'sang', 0, false, 10]], forventet]);
        await pool.query('UPDATE kjoreplan_maler SET ovelse_tid = NULL WHERE id = ?', [ovMal]);
        const utenOv = await nyttMote('2099-11-15', 'Uten øvelse');
        await admin.post(M(utenOv) + '/importer-mal', { csrf: csrf.admin, malId: ovMal });
        const utenOvNa = await meetingsRepo.finn(T, utenOv);
        sjekk('...uten øvelse faller øvelsens bolk bort, og møtets bolk beholder punktene sine', [utenOvNa.ovelse, strukturAv(utenOvNa.kjoreplan)], [null, forventet]);
    }

    // ---------------------------------------------------------------
    overskrift('Bolker under møtet (v1.106): kontrollrommet, «Neste», live-statusen, «Nytt punkt» og tidsbruken');
    // ---------------------------------------------------------------
    {
        const T = A.tenantId;
        const LM = await meetingsRepo.opprett(T, { dato: '2099-10-06', tid: '11:00', tittel: 'Bolk live', notat: '' });
        const P = M(LM);
        const leggTil = (felter) => meetingsRepo.leggTilPunkt(T, LM, felter);
        const velk = await leggTil({ tittel: 'Velkommen', type: 'tale', varighetMin: 3 });
        const lovsang = await leggTil({ tittel: 'Lovsang', type: 'bolk', varighetMin: 15 });
        const s1 = await leggTil({ tittel: 'Store Gud', type: 'sang', varighetMin: 5, bolkId: lovsang });
        const s2 = await leggTil({ tittel: 'Hosianna', type: 'sang', varighetMin: 5, bolkId: lovsang });
        const bonn = await leggTil({ tittel: 'Bønn', type: 'bolk', varighetMin: 4 });
        const tale = await leggTil({ tittel: 'Tale', type: 'tale', varighetMin: 20 });
        const aktivNa = async () => (await pool.query('SELECT aktivt_punkt_id AS a FROM meetings WHERE id = ?', [LM]))[0][0].a;
        const handling = require('../src/styringHandling');
        const trykk = async (h) => handling.utfor(T, await meetingsRepo.finn(T, LM), h);
        const synk = (punktId) => admin.post(P + '/styring/synk', { csrf: csrf.admin, punktId: punktId === null ? '' : punktId, startet: '' });
        const styringsdata = async () => { try { return JSON.parse((await admin.hent(P + '/styring/data')).tekst); } catch { return {}; } };
        const status = async () => require('../src/ws').byggStatus(await meetingsRepo.hentForWs(LM), A.admin, 'nb');
        const medBolk = (p) => (p && p.bolk ? [p.bolk.tittel, p.bolk.nr, p.bolk.antall] : null);

        await synk(null);
        const data = await styringsdata();
        sjekk('kontrollrommet får det som kjøres: bolken med innhold er tatt ut, punktene inni har bolken, den tomme står',
            (data.punkter || []).map((p) => [p.tittel, medBolk(p)]),
            [['Velkommen', null], ['Store Gud', ['Lovsang', 1, 2]], ['Hosianna', ['Lovsang', 2, 2]], ['Bønn', null], ['Tale', null]]);
        sjekk('...med klokkeslettene for dem, og ingen bolk som går', [data.tider && data.tider.starter, data.aktivBolk], [['11:00', '11:03', '11:08', '11:13', '11:17'], null]);

        const forlop = [];
        for (let n = 0; n < 5; n++) { await trykk('neste'); forlop.push(await aktivNa()); }
        sjekk('«Neste» går gjennom bolken punkt for punkt, og den tomme bolken er ett punkt', forlop, [velk, s1, s2, bonn, tale]);
        const rapport = require('../src/tidsbruk').lagRapport(await require('../src/repos/liveTider').hentForMote(T, LM), await meetingsRepo.finn(T, LM));
        sjekk('tidsbruken: planen er det som kjøres, uten bolken med innhold, og slutten er summen av det',
            [rapport.deler[0] && rapport.deler[0].punkter.map((p) => p.tittel), rapport.deler[0] && rapport.deler[0].slutt.plan],
            [['Velkommen', 'Store Gud', 'Hosianna', 'Bønn', 'Tale'], '11:37']);

        const tilBolken = await synk(lovsang);
        const tilSangen = await synk(s2);
        sjekk('synk: en bolk med innhold kan ikke settes aktiv (400), et punkt i den kan', [tilBolken.status, tilSangen.status, await aktivNa()], [400, 200, s2]);
        let st = await status();
        sjekk('live-statusen: det aktive punktet og lista har bolken, og «Neste» er det som kommer etter',
            [medBolk(st.aktivt), medBolk(st.kjoreplan.find((k) => k.id === s1)), st.kjoreplan.find((k) => k.id === velk).bolk, st.neste && st.neste.tittel, medBolk(st.neste)],
            [['Lovsang', 2, 2], ['Lovsang', 1, 2], null, 'Bønn', null]);

        // «Nytt punkt» i kontrollrommet: i bolken når det som går, står i en bolk.
        const rekke = async () => (await pool.query('SELECT tittel, forelder_id FROM kjoreplan_items WHERE meeting_id = ? AND er_ovelse = FALSE ORDER BY rekkefolge, id', [LM]))[0].map((r) => [r.tittel, r.forelder_id]);
        await synk(s1);
        await admin.post(P + '/styring/nytt-punkt', { csrf: csrf.admin, tittel: 'Ekstra sang', varighetMin: 4 });
        sjekk('«Nytt punkt» mens et punkt i bolken går: det nye står i bolken, rett etter', (await rekke()).slice(1, 5),
            [['Lovsang', null], ['Store Gud', lovsang], ['Ekstra sang', lovsang], ['Hosianna', lovsang]]);
        await synk(velk);
        await admin.post(P + '/styring/nytt-punkt', { csrf: csrf.admin, tittel: 'Kunngjøring', varighetMin: 2 });
        sjekk('...og mens et punkt utenfor går: rett etter det, utenfor bolken', (await rekke()).slice(0, 3),
            [['Velkommen', null], ['Kunngjøring', null], ['Lovsang', null]]);

        // Review Focus 2: den tomme bolken går, og får sitt første punkt.
        await synk(bonn);
        const fadervar = await leggTil({ tittel: 'Fadervår', type: 'annet', varighetMin: 2, bolkId: bonn });
        st = await status();
        sjekk('en bolk som går, får sitt første punkt: live viser bolken, og «Neste» er det nye punktet',
            [st.aktivt && st.aktivt.id, st.aktivt && st.aktivt.tittel, st.neste && st.neste.tittel, medBolk(st.neste)], [bonn, 'Bønn', 'Fadervår', ['Bønn', 1, 1]]);
        const dataB = await styringsdata();
        sjekk('...kontrollrommet får vite hvilken bolk som går', dataB.aktivBolk, { id: bonn, tittel: 'Bønn', forsteId: fadervar });
        const igjen = await synk(bonn);
        sjekk('...og kan sende den samme tilstanden igjen uten å få 400', [igjen.status, await aktivNa()], [200, bonn]);
        await trykk('neste');
        sjekk('...«Neste» går til det nye punktet', await aktivNa(), fadervar);
        await meetingsRepo.settAktivtPunkt(T, LM, bonn);
        await trykk('forrige');
        sjekk('...og «Forrige» fra bolken går til punktet før den', await aktivNa(), s2);
        await synk(null);

        // Kontrollrommet henter på nytt når signaturen endres: et punkt flyttet inn i en bolk endrer ikke rekkefølgen av det som
        // kjøres (Tale står rett etter bolken), men bolken over det.
        const forFlytt = (await styringsdata()).signatur;
        await meetingsRepo.oppdaterPunkt(T, LM, tale, { tittel: 'Tale', type: 'tale', varighetMin: 20, bolkId: bonn });
        const etterFlytt = await styringsdata();
        sjekk('signaturen til kontrollrommet endres når et punkt flyttes inn i en bolk',
            [etterFlytt.signatur !== forFlytt, medBolk((etterFlytt.punkter || []).find((p) => p.id === tale))], [true, ['Bønn', 2, 2]]);
    }

    // ---------------------------------------------------------------
    overskrift('Bolker i visningen (v1.106): møtesiden, programmet, PDF-en, planboksen, møtelista og kalenderen');
    // ---------------------------------------------------------------
    {
        const T = A.tenantId;
        const VM = await meetingsRepo.opprett(T, { dato: '2098-12-30', tid: '11:00', tittel: 'Bolk vist', notat: '' });
        await meetingsRepo.leggTilPunkt(T, VM, { tittel: 'Velkommen', type: 'tale', varighetMin: 3 });
        const lov = await meetingsRepo.leggTilPunkt(T, VM, { tittel: 'Lovsang', type: 'bolk', varighetMin: 15, notat: 'Leder velger sangene' });
        await meetingsRepo.leggTilPunkt(T, VM, { tittel: 'Store Gud', type: 'sang', varighetMin: 5, bolkId: lov });
        await meetingsRepo.leggTilPunkt(T, VM, { tittel: 'Hosianna', type: 'sang', varighetMin: 7, bolkId: lov });
        await meetingsRepo.leggTilPunkt(T, VM, { tittel: 'Bønn', type: 'bolk', varighetMin: 4 });
        await meetingsRepo.leggTilPunkt(T, VM, { tittel: 'Tale', type: 'tale', varighetMin: 20 });
        const min = (n) => nbTekst['felles.antallMinutter'].replace('{n}', n);

        // Møtesiden: [klasse, klokkeslett, varighet, tittel] for hver rad i kjøreplanen.
        const moteRader = (html) => [...html.matchAll(/<li class="mote-rad([^"]*)" id="punkt-\d+"[^>]*>([\s\S]*?)<div class="mote-dato[^"]*"[^>]*>([^<]*)</g)].map((m) => [
            m[1].trim(), (m[2].match(/punkt-klokke">([^<]*)</) || [])[1] || null, (m[2].match(/class="tag">(\d+ min)</) || [])[1] || null, m[3],
        ]);
        sjekk('møtesiden: bolken som overskrift med klokkeslettet til første sang og uten egen varighet, og sangene rykket inn',
            moteRader((await admin.hent(M(VM))).tekst), [
                ['', '11:00', min(3), 'Velkommen'], ['punkt-bolk', '11:03', null, 'Lovsang'], ['punkt-i-bolk', '11:03', min(5), 'Store Gud'],
                ['punkt-i-bolk', '11:08', min(7), 'Hosianna'], ['', '11:15', min(4), 'Bønn'], ['', '11:19', min(20), 'Tale'],
            ]);

        // Programsiden: [klasse, tid, varighet, tittel], og bare det som kjøres, har nummer.
        const prog = (await admin.hent(M(VM) + '/program')).tekst;
        const progRader = [...prog.matchAll(/<li class="program-punkt( [^"]*)?">([\s\S]*?)<\/li>/g)].filter((m) => !(m[1] || '').includes('program-slutt')).map((m) => [
            (m[1] || '').trim(), (m[2].match(/program-punkt-tid">([^<]*)</) || [])[1] || null,
            ((m[2].match(/program-punkt-varighet">([^<]*)</) || [])[1] || '').trim() || null, (m[2].match(/program-punkt-tittel">([^<]*)</) || [])[1],
        ]);
        sjekk('programsiden: bolken som overskrift, sangene rykket inn', progRader, [
            ['', '11:00', min(3), 'Velkommen'], ['punkt-bolk', '11:03', null, 'Lovsang'], ['punkt-i-bolk', '11:03', min(5), 'Store Gud'],
            ['punkt-i-bolk', '11:08', min(7), 'Hosianna'], ['', '11:15', min(4), 'Bønn'], ['', '11:19', min(20), 'Tale'],
        ]);
        sjekk('...bare de fem som kjøres, har nummer, og slutten er 11:39', [(prog.match(/class="program-punkt-nr"/g) || []).length, prog.includes('program-punkt-tid">11:39<')], [5, true]);

        // PDF-en: klokkeslett, varighet og titler i rekkefølge, og numrene.
        const pdf = pdfLinjer((await admin.hent(M(VM) + '/program.pdf', { binaer: true })).data);
        const titler = ['Velkommen', 'Lovsang', 'Store Gud', 'Hosianna', 'Bønn', 'Tale'];
        sjekk('PDF-en: «Lovsang» på bolkens linje med klokkeslettet til første sang og ingen egen varighet',
            pdf.filter((l) => /^\d\d:\d\d$/.test(l) || /^\d+ min$/.test(l) || [...titler, nbTekst['live.ferdigCa']].includes(l)),
            ['11:00', min(3), 'Velkommen', '11:03', 'Lovsang', '11:03', min(5), 'Store Gud', '11:08', min(7), 'Hosianna',
                '11:15', min(4), 'Bønn', '11:19', min(20), 'Tale', '11:39', nbTekst['live.ferdigCa']]);
        sjekk('...bolkens notat står, og bare det som kjøres, har nummer', [pdf.includes('Leder velger sangene'), pdf.filter((l) => /^\d$/.test(l))], [true, ['1', '2', '3', '4', '5']]);

        // Planboksen på redigeringen og møtelista: antallet er det som kjøres; boksen viser øverste nivå.
        const red = (await admin.hent(M(VM) + '/rediger')).tekst;
        sjekk('planboksen: antallet som kjøres, og bolken med antallet sanger i parentes',
            [red.includes(`>${nbTekst['planBoks.punkter'].replace('{n}', 5)}`), (red.match(/class="plan-boks-punkter">([^<]*)</) || [])[1]],
            [true, 'Velkommen · Lovsang (2) · Bønn · Tale']);
        const liste = (await admin.hent(A.B + '/admin')).tekst;
        const iLista = liste.indexOf('>Bolk vist<');
        sjekk('møtelista: antallet som kjøres', iLista !== -1 && liste.slice(iLista, iLista + 4000).split('rad-knapper')[0].includes(nbTekst['moter.antallPunkter'].replace('{n}', 5)), true);

        // Kalenderen: bolken som et punkt, innholdet med «– » foran; i øvelsen med klokkeslettet.
        await meetingsRepo.settOvelse(T, VM, { dato: '2098-12-29', tid: '18:00' });
        const ovLov = await meetingsRepo.leggTilPunkt(T, VM, { tittel: 'Gjennomgang', type: 'bolk', varighetMin: 30, erOvelse: true });
        await meetingsRepo.leggTilPunkt(T, VM, { tittel: 'Store Gud', type: 'sang', varighetMin: 10, erOvelse: true, bolkId: ovLov });
        await meetingsRepo.leggTilPunkt(T, VM, { tittel: 'Kaffe', type: 'annet', varighetMin: 15, erOvelse: true });
        const ics = require('../src/ics').bygIcs({
            moter: [await meetingsRepo.finn(T, VM)], roller: [], personer: [], kalendernavn: 'Test', tenantSlug: 'zz-red', kalenderDomene: 'test.invalid',
            moteVarighetMin: 90, baseUrl: 'https://test.invalid', tenantBasePath: '/t/zz-red', ovelseTittel: (n) => `Øvelse – ${n}`,
        }).replace(/\r\n[ \t]/g, '');
        const beskrivelser = [...ics.matchAll(/^DESCRIPTION:(.*)\r?$/gm)].map((m) => m[1]);
        sjekk('kalenderen: bolken som et punkt, sangene med «– » foran',
            beskrivelser.some((b) => b.includes('\\n- Velkommen\\n- Lovsang\\n  – Store Gud\\n  – Hosianna\\n- Bønn\\n- Tale')), true);
        sjekk('...og i øvelsen med klokkeslettet', beskrivelser.includes('18:00 Gjennomgang\\n18:00 – Store Gud\\n18:10 Kaffe'), true);

        // Uten egen varighet på en bolk med innhold: ingen beskjed om punkter uten varighet (sangene har).
        await meetingsRepo.oppdaterPunkt(T, VM, lov, { tittel: 'Lovsang', type: 'bolk', varighetMin: null, notat: 'Leder velger sangene' });
        const prog2 = (await admin.hent(M(VM) + '/program')).tekst;
        sjekk('en bolk med innhold og uten egen varighet gir ingen beskjed om punkter uten varighet', prog2.includes(nbTekst['prog.nullVarighet']), false);
        await meetingsRepo.oppdaterPunkt(T, VM, (await meetingsRepo.finn(T, VM)).kjoreplan.find((p) => p.tittel === 'Bønn').id, { tittel: 'Bønn', type: 'bolk', varighetMin: null });
        sjekk('...men en tom bolk uten varighet gir den', (await admin.hent(M(VM) + '/program')).tekst.includes(nbTekst['prog.nullVarighet']), true);
    }

    // ---------------------------------------------------------------
    overskrift('Rekkefølgen på møtesidene');
    // ---------------------------------------------------------------
    // Testdataene må få fram alle delene: ellers er en del bare borte, og sjekken kan ikke feile på den.
    const rekkeMote = await lagTidsmote('Rekkefølge', [['Sang', 5]]);
    await meetingsRepo.settOvelse(A.tenantId, rekkeMote, { dato: '2099-03-01', tid: '09:00' });
    await meetingsRepo.settTildelinger(A.tenantId, rekkeMote, [{ roleId: A.lyd, userId: A.admin }]);
    await usersRepo.settDesignTilgang(A.tenantId, A.admin, { kanBestille: true, erDesigner: false });
    await besokRepo.opprettKategori(A.tenantId, 'Rekkefølge');
    const plasser = (html, merker) => merker.map((m) => html.indexOf(m));
    const stigende = (tall) => tall.every((n, i) => n >= 0 && (i === 0 || n > tall[i - 1]));
    const visningRekke = (await admin.hent(M(rekkeMote))).tekst;
    const visningMerker = plasser(visningRekke, ['ovelse.tittel', 'mote.kjoreplan', 'mote.bemanning', 'chat.tittel', 'mote.mineNotater', 'design.motekort.tittel', 'besok.tittel'].map((k) => `<h2>${nbTekst[k]}`).concat(`<h2>🍽 ${nbTekst['mat.tittel']}`));
    sjekk('møtesiden: øvelse, kjøreplan, bemanning, chat, notater, design, besøkende, mat', [visningMerker, stigende(visningMerker)].slice(1), [true]);
    sjekk('...med din egen vakt øverst, siden den er noe du må svare på', visningRekke.indexOf(`<h2>${nbTekst['svar.dinOppgave']}`) < visningMerker[0] && visningRekke.indexOf(`<h2>${nbTekst['svar.dinOppgave']}`) > 0, true);
    const redigerRekke = (await admin.hent(`${M(rekkeMote)}/rediger`)).tekst;
    const redigerMerker = plasser(redigerRekke, [`/mote/${rekkeMote}/kjoreplan"`, `/mote/${rekkeMote}/ovelse"`, `<h2>${nbTekst['mote.bemanning']}`, 'id="planbilder"']);
    sjekk('redigeringen: boksene for kjøreplanen og øvelsen, bemanning, toppbilde og logo', stigende(redigerMerker), true);
    await usersRepo.settDesignTilgang(A.tenantId, A.admin, { kanBestille: false, erDesigner: false });
    const programRekke = (await admin.hent(`${M(rekkeMote)}/program`)).tekst;
    // Medvirkende står nederst, i PDF-en og på siden. Testdataene har både øvelse og bemanning.
    const pdfRekke = pdfLinjer((await admin.hent(`${M(rekkeMote)}/program.pdf`, { binaer: true })).data);
    const medvirkendePlass = pdfRekke.indexOf(nbTekst['program.medvirkende']);
    sjekk('PDF-en: øvelsen, programmet, og medvirkende til slutt, med rollene under',
        stigende([pdfRekke.findIndex((l) => l.startsWith(nbTekst['ovelse.tittel'])), pdfRekke.indexOf(nbTekst['motenav.program']), pdfRekke.lastIndexOf('Sang'), medvirkendePlass, pdfRekke.indexOf('LYD')]), true);
    const pdfMote = pdfLinjer((await admin.hent(`${M(rekkeMote)}/program.pdf?del=mote`, { binaer: true })).data);
    sjekk('...også i filen med bare møteplanen', stigende([pdfMote.indexOf(nbTekst['motenav.program']), pdfMote.indexOf(nbTekst['program.medvirkende'])]), true);
    sjekk('...og på programsiden', stigende(plasser(programRekke, [`<h2>${nbTekst['motenav.program']}`, `<h2>${nbTekst['program.medvirkende']}`, '</main>'])), true);
    // Mange roller: lista begynner langt nede på siden, og går over på neste. En rad skal aldri deles.
    const mangeRoller = await lagTidsmote('Mange roller', [['Sang', 5]]);
    const typer = [];
    for (let i = 0; i < 44; i++) typer.push(await staffingRepo.opprettForMote(A.tenantId, mangeRoller, `Rolle ${i}`));
    await meetingsRepo.settTildelinger(A.tenantId, mangeRoller, typer.map((roleId) => ({ roleId, userId: A.medlem })));
    const mangeData = (await admin.hent(`${M(mangeRoller)}/program.pdf`, { binaer: true })).data;
    const mangeSider = [...mangeData.toString('latin1').matchAll(/stream\n([\s\S]*?)\nendstream/g)].map((m) => {
        try { return zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1'); } catch { return null; }
    }).filter((s) => s && /\bTJ\b/.test(s));
    const radPlasser = mangeSider.map((s) => [...s.matchAll(/1 0 0 1 ([\d.]+) ([\d.]+) Tm\s*\/F\d+ 8 Tf/g)].map((m) => [Number(m[1]), Number(m[2])]));
    const midten = 297;
    const delteRader = radPlasser.flatMap((p) => p.filter(([x, y]) => x > midten && !p.some(([x2, y2]) => x2 < midten && y2 === y)));
    sjekk('...44 roller går over på neste side uten å dele en rad, og uten tomme sider',
        [mangeSider.length >= 2, mangeSider.length <= 3, delteRader, pdfLinjer(mangeData).filter((l) => /^ROLLE \d+$/.test(l)).length, radPlasser.filter((p) => p.length === 0).length <= 1], [true, true, [], 44, true]);
    await meetingsRepo.slett(A.tenantId, mangeRoller);
    sjekk('programmet: knappene og forklaringen står nederst, under selve programmet', programRekke.indexOf('</main>') > 0 && programRekke.indexOf('</main>') < programRekke.indexOf('class="program-verktoylinje') && programRekke.includes('program.pdf?del=ovelse'), true);

    // ---------------------------------------------------------------
    overskrift('Hva som står under toppbildet');
    // ---------------------------------------------------------------
    const uMote = await lagTidsmote('Julecountry', [['Sang', 5]]);
    const UM = M(uMote);
    const U_NAVN = (await tenantsRepo.hentTenantVedId(A.tenantId)).settings.siteNavn;
    const U_NAVN_PDF = U_NAVN.toUpperCase();
    const uTid = '11:00';
    const uPdfTekst = async (sti) => pdfLinjer((await admin.hent(sti, { binaer: true })).data).join('\n');
    const uVelg = (sti, ...valg) => admin.post(sti, new URLSearchParams([['csrf', csrf.admin], ...valg.map((v) => ['skjul', v])]));
    const uIPdf = async (sti = `${UM}/program.pdf`) => {
        const tekst = await uPdfTekst(sti);
        return [tekst.includes(U_NAVN_PDF), tekst.includes('Julecountry'), /· \d\d:\d\d/.test(tekst.split(nbTekst['motenav.program'])[0])];
    };
    const uPaSiden = async (sti = `${UM}/program`) => {
        const s = (await admin.hent(sti)).tekst;
        return [s.includes('class="eyebrow"'), s.includes('<h1>Julecountry') , s.includes('class="tid"')];
    };
    await uVelg(`${UM}/planbilde-visning`, 'navn', 'tittel', 'dato');
    sjekk('uten toppbilde skjules ingenting, selv om det er krysset av', [await uIPdf(), await uPaSiden()], [[true, true, true], [true, true, true]]);
    const uLastOpp = async (sti) => {
        const skjema = new FormData();
        skjema.append('csrf', csrf.admin);
        skjema.append('fil', new Blob([lagPng({ bredde: 40, hoyde: 10, farge: 2 })], { type: 'image/png' }), 'topp.png');
        return admin.post(sti, skjema);
    };
    await uLastOpp(`${UM}/planbilde/toppbilde`);
    sjekk('med toppbilde: alt tre borte, i PDF-en og på siden', [await uIPdf(), await uPaSiden()], [[false, false, false], [false, false, false]]);
    sjekk('...tittelen står igjen for skjermlesere', (await admin.hent(`${UM}/program`)).tekst.includes('<h1 class="program-skjult">Julecountry'), true);
    sjekk('...og møtesiden beholder overskriften', (await admin.hent(UM)).tekst.includes('Julecountry'), true);
    for (const [uValg, uVentet] of [['navn', [false, true, true]], ['tittel', [true, false, true]], ['dato', [true, true, false]]]) {
        await uVelg(`${UM}/planbilde-visning`, uValg);
        sjekk(`bare ${uValg}: resten står`, [await uIPdf(), await uPaSiden()], [uVentet, uVentet]);
    }
    await uVelg(`${UM}/planbilde-visning`);
    sjekk('ingen kryss: alt vises igjen', [await uIPdf(), (await meetingsRepo.finn(A.tenantId, uMote)).planSkjul], [[true, true, true], '']);
    await admin.post(`${UM}/planbilde-visning`, new URLSearchParams([['csrf', csrf.admin], ['skjul', 'tull'], ['skjul', "dato'; DROP TABLE meetings"], ['skjul', 'navn']]));
    sjekk('ukjente verdier kastes', (await meetingsRepo.finn(A.tenantId, uMote)).planSkjul, 'navn');
    await admin.post(`${UM}/planbilde-visning`, new URLSearchParams([['skjul', 'dato']]));
    await okter.medlem.post(`${UM}/planbilde-visning`, new URLSearchParams([['csrf', csrf.medlem], ['skjul', 'dato']]));
    sjekk('uten CSRF eller som medlem: ingen endring', (await meetingsRepo.finn(A.tenantId, uMote)).planSkjul, 'navn');
    await meetingsRepo.settPlanSkjul(Bo.tenantId, uMote, ['dato']);
    sjekk('en annen organisasjon kan ikke endre det, heller ikke rett i datalaget', (await meetingsRepo.finn(A.tenantId, uMote)).planSkjul, 'navn');
    const uSkjema = (await admin.hent(`${UM}/rediger`)).tekst;
    sjekk('skjemaet viser valget, der bildet lastes opp', [/name="skjul" value="navn" checked/.test(uSkjema), /name="skjul" value="tittel" checked/.test(uSkjema), uSkjema.indexOf('name="skjul"') > uSkjema.indexOf('id="planbilder"')], [true, false, true]);

    // Øvelsens egen PDF: tiden er øvelsens, ikke det bildet viser.
    await meetingsRepo.settOvelse(A.tenantId, uMote, { dato: '2099-03-01', tid: '09:15' });
    await uVelg(`${UM}/planbilde-visning`, 'dato');
    sjekk('filen med bare øvelsen beholder øvelsens tid', (await uPdfTekst(`${UM}/program.pdf?del=ovelse`)).includes('09:15'), true);
    sjekk('...filen med møtet har ikke møtets', (await uPdfTekst(`${UM}/program.pdf?del=mote`)).split(nbTekst['motenav.program'])[0].includes(uTid), false);

    // Uten tittel er overskriften datoen.
    const uUtenTittel = await meetingsRepo.opprett(A.tenantId, { dato: '2099-05-02', tid: '10:00', tittel: '', notat: '' });
    await uLastOpp(`${M(uUtenTittel)}/planbilde/toppbilde`);
    await uVelg(`${M(uUtenTittel)}/planbilde-visning`, 'tittel');
    sjekk('uten tittel: å skjule tittelen tar ikke datoen', (await uPdfTekst(`${M(uUtenTittel)}/program.pdf`)).includes('2099'), true);
    await uVelg(`${M(uUtenTittel)}/planbilde-visning`, 'dato');
    sjekk('...det gjør valget for datoen', (await uPdfTekst(`${M(uUtenTittel)}/program.pdf`)).split(nbTekst['motenav.program'])[0].includes('2099'), false);

    // Merkevare: for alle møtene, så sant møtet ikke har valgt selv.
    const uArver = await lagTidsmote('Julecountry', [['Sang', 5]]);
    const UA = M(uArver);
    await uLastOpp(`${A.B}/admin-merkevare/bilde/toppbilde`);
    await uVelg(`${A.B}/admin-merkevare/bilde-visning`, 'tittel');
    sjekk('Merkevare: et møte uten eget uValg følger det, også med organisasjonens bilde', [(await uIPdf(`${UA}/program.pdf`))[1], (await meetingsRepo.finn(A.tenantId, uArver)).planSkjul], [false, null]);
    sjekk('...og skjemaet på møtet viser det', /name="skjul" value="tittel" checked/.test((await admin.hent(`${UA}/rediger`)).tekst), true);
    await uVelg(`${UA}/planbilde-visning`);
    sjekk('...møtets eget uValg går foran, også «vis alt»', (await uIPdf(`${UA}/program.pdf`))[1], true);
    sjekk('...et møte med eget uValg røres ikke av Merkevare', (await uIPdf())[1], true);
    await admin.post(`${A.B}/admin-merkevare/bilde-visning`, new URLSearchParams([['skjul', 'dato']]));
    await okter.medlem.post(`${A.B}/admin-merkevare/bilde-visning`, new URLSearchParams([['csrf', csrf.medlem], ['skjul', 'dato']]));
    sjekk('Merkevare uten CSRF eller som medlem: ingen endring', (await tenantsRepo.hentTenantVedId(A.tenantId)).settings.planSkjul, 'tittel');
    await uVelg(`${A.B}/admin-merkevare/bilde-visning`);
    sjekk('en annen organisasjon påvirkes ikke', (await tenantsRepo.hentTenantVedId(Bo.tenantId)).settings.planSkjul, '');
    await admin.post(`${A.B}/admin-merkevare/bilde/toppbilde/fjern`, { csrf: csrf.admin });

    // ---------------------------------------------------------------
    overskrift('Teksten på siste linje');
    // ---------------------------------------------------------------
    const sMote = await lagTidsmote('Sluttekst', [['Sang', 5], ['Tale', 20]]);
    await meetingsRepo.settOvelse(A.tenantId, sMote, { dato: '2099-03-01', tid: '09:00' });
    await meetingsRepo.leggTilPunkt(A.tenantId, sMote, { tittel: 'Lydsjekk', type: 'annet', varighetMin: 30, erOvelse: true });
    const SM = M(sMote);
    const FERDIG = nbTekst['live.ferdigCa'];
    const sLinjer = async (sti = `${SM}/program.pdf`) => pdfLinjer((await admin.hent(sti, { binaer: true })).data);
    const sSider = async () => [(await admin.hent(SM)).tekst, (await admin.hent(`${SM}/program`)).tekst];
    const sett = (felter) => admin.post(`${SM}/slutt-tekst`, { csrf: csrf.admin, ...felter });
    let [sVisning, sProgram] = await sSider();
    sjekk('standard: «Ferdig ca.» på begge listene, på møtesiden, programsiden og i PDF-en',
        [(sVisning.match(new RegExp(`</span> ${FERDIG}</p>`, 'g')) || []).length, (sProgram.match(new RegExp(`<div>${FERDIG}</div>`, 'g')) || []).length, (await sLinjer()).filter((l) => l === FERDIG).length], [2, 2, 2]);
    const sRediger = (await admin.hent(`${SM}/kjoreplan`)).tekst + (await admin.hent(`${SM}/ovelse`)).tekst;
    sjekk('kjøreplanens og øvelsens side har et felt hver, tomt med «Ferdig ca.» som plassholder',
        [(sRediger.match(/action="[^"]*\/slutt-tekst"/g) || []).length, sRediger.includes('name="del" value="ovelse"'), sRediger.includes(`name="tekst" value="" placeholder="${FERDIG}"`)], [2, true, true]);

    await sett({ del: 'mote', tekst: '  Kirke<b>kaffe</b>   i   salen  ' });
    [sVisning, sProgram] = await sSider();
    const sPdf = await sLinjer();
    sjekk('egen tekst på møtet: på møtesiden, programsiden og i PDF-en, som ren tekst og uten ekstra mellomrom',
        [sVisning.includes('</span> Kirke&lt;b&gt;kaffe&lt;/b&gt; i salen</p>'), sProgram.includes('<div>Kirke&lt;b&gt;kaffe&lt;/b&gt; i salen</div>'), sPdf.includes('Kirke<b>kaffe</b> i salen'), sVisning.includes('Kirke<b>')], [true, true, true, false]);
    sjekk('...øvelsen har fortsatt «Ferdig ca.»', [sPdf.filter((l) => l === FERDIG).length, (sVisning.match(new RegExp(`</span> ${FERDIG}</p>`, 'g')) || []).length], [1, 1]);
    sjekk('...og kjøreplanens side viser teksten i feltet', (await admin.hent(`${SM}/kjoreplan`)).tekst.includes('name="tekst" value="Kirke&lt;b&gt;kaffe&lt;/b&gt; i salen"'), true);
    const sLive = (await admin.hent(`/t/${A.slug}/live/${sMote}`)).tekst;
    sjekk('...live-visningen viser fortsatt «Ferdig ca.», som en status', [sLive.includes(FERDIG), sLive.includes('Kirke&lt;b&gt;kaffe')], [true, false]);

    await sett({ del: 'ovelse', tekst: 'Middag' });
    sjekk('øvelsen får sin egen tekst, og møtet beholder sin', [(await sLinjer(`${SM}/program.pdf?del=ovelse`)).includes('Middag'), (await sLinjer(`${SM}/program.pdf?del=mote`)).includes('Kirke<b>kaffe</b> i salen'), (await meetingsRepo.finn(A.tenantId, sMote)).ovelseSluttTekst], [true, true, 'Middag']);
    await sett({ del: 'mote', tekst: 'x'.repeat(200) });
    sjekk('en lang tekst kortes av', (await meetingsRepo.finn(A.tenantId, sMote)).sluttTekst.length, 80);
    await sett({ del: 'tull', tekst: 'Ukjent del' });
    sjekk('en ukjent del gjelder møtet, aldri noe annet', [(await meetingsRepo.finn(A.tenantId, sMote)).sluttTekst, (await meetingsRepo.finn(A.tenantId, sMote)).ovelseSluttTekst], ['Ukjent del', 'Middag']);
    await sett({ del: 'mote', tekst: '   ' });
    // Rett i databasen: '' i stedet for NULL ville sett likt ut, men gjort møtet «rørt» for en serie.
    sjekk('tomt felt: tilbake til «Ferdig ca.», og lagret som ingenting', [(await pool.query('SELECT slutt_tekst FROM meetings WHERE id = ?', [sMote]))[0][0].slutt_tekst, (await sLinjer(`${SM}/program.pdf?del=mote`)).includes(FERDIG)], [null, true]);
    await admin.post(`${SM}/slutt-tekst`, { del: 'mote', tekst: 'Uten CSRF' });
    await okter.medlem.post(`${SM}/slutt-tekst`, { csrf: csrf.medlem, del: 'mote', tekst: 'Medlem' });
    await meetingsRepo.settSluttTekst(Bo.tenantId, sMote, 'mote', 'Annen organisasjon');
    sjekk('uten CSRF, som medlem eller fra en annen organisasjon: ingen endring', (await meetingsRepo.finn(A.tenantId, sMote)).sluttTekst, null);
    await meetingsRepo.fjernOvelse(A.tenantId, sMote);
    sjekk('fjernes øvelsen, går teksten med', (await pool.query('SELECT ovelse_slutt_tekst FROM meetings WHERE id = ?', [sMote]))[0][0].ovelse_slutt_tekst, null);

    // ---------------------------------------------------------------
    overskrift('Møtemenyen: «Under møtet»');
    // ---------------------------------------------------------------
    const menyen = (html) => {
        const nav = (html.match(/<nav class="mote-nav"[\s\S]*?<\/nav>/) || [''])[0];
        const [foran, meny = ''] = nav.split('<details class="mote-nav-meny">');
        const navn = (del) => [...del.matchAll(/<a href="[^"]*"[^>]*>([^<]*)<\/a>/g)].map((m) => m[1].trim());
        return { knapper: navn(foran), meny: navn(meny), harMeny: nav.includes('mote-nav-meny') };
    };
    const n = (k) => nbTekst[`motenav.${k}`];
    const adminMeny = menyen((await admin.hent(M(A.m1))).tekst);
    // Styringen ER kontrollrommet fra 1.79: én oppføring.
    sjekk('admin: Oversikt, Rediger og Program som knapper, og live, styring, sceneklokke, notestativ og tidsbruk (v1.97) under «Under møtet»',
        [adminMeny.knapper, adminMeny.meny], [[n('oversikt'), n('rediger'), n('program')], [n('live'), n('styring'), n('scene'), n('notestativ'), n('tidsbruk')]]);
    const medlemMeny = menyen((await okter.medlem.hent(M(A.m1))).tekst);
    sjekk('medlem: bare Oversikt som knapp, og uten Styring, Kontrollrom og Tidsbruk i menyen', [medlemMeny.knapper, medlemMeny.meny], [[n('oversikt')], [n('live'), n('scene'), n('notestativ')]]);
    const redigerMeny = (await admin.hent(`${M(A.m1)}/rediger`)).tekst;
    sjekk('på redigeringen er Rediger merket, og menyen har navnet sitt', [/class="mote-nav-lenke aktiv"\s*aria-current="page">[^<]*<\/a>/.exec(redigerMeny)[0].includes(n('rediger')), redigerMeny.includes(`${n('underMotet')} <span aria-hidden="true">▾</span>`)], [true, true]);
    sjekk('...og menyen lukkes av det samme skriptet som de andre menyene', redigerMeny.includes("'.varsel-meny, .nav-nedtrekk, .profil-meny, .mote-nav-meny'"), true);

    // Fase 6 C (v1.85): overskriften er organisasjonens navn (ikke «Admin»), og «Slett» på et punkt ligger under «Endre» og spør først.
    const [[innst]] = await pool.query('SELECT site_navn FROM tenant_settings WHERE tenant_id = ?', [A.tenantId]);
    sjekk('redigeringssiden har organisasjonens navn som overskrift, ikke «Admin»', (/<h1>([^<]*)<\/h1>/.exec(redigerMeny) || [])[1], innst.site_navn);
    const kjoreplanSide = (await admin.hent(`${M(A.m1)}/kjoreplan`)).tekst;
    const radKnapper = [...kjoreplanSide.matchAll(/<div class="rad-knapper">([\s\S]*?)<\/div>\s*<\/li>/g)].map((m) => m[1]);
    const slettSkjema = [...kjoreplanSide.matchAll(/<form method="post" action="[^"]*\/slett-punkt" class="punkt-slett"\s*data-bekreft="([^"]*)">/g)].map((m) => m[1]);
    const iEndre = [...kjoreplanSide.matchAll(/<details class="punkt-rediger">([\s\S]*?)<\/details>/g)].every((m) => m[1].includes('/slett-punkt"'));
    sjekk('«Slett» står under «Endre» på hvert punkt, spør først, og ikke lenger ved pilene',
        [radKnapper.length > 0, radKnapper.some((k) => k.includes('slett-punkt')), slettSkjema.length === radKnapper.length, slettSkjema.every((b) => b.startsWith('Slette «')), iEndre],
        [true, false, true, true, true]);
    const matrise = (await admin.hent(`${A.B}/admin/matrise`)).tekst;
    sjekk('matrisen: rollens navn på hver celle, til kortene på telefon', [matrise.includes('data-rolle="Lyd"'), matrise.includes('data-rolle="Lys"'), (matrise.match(/data-celle /g) || []).length === (matrise.match(/data-celle [^>]*data-rolle="/g) || []).length], [true, true, true]);

    // ---------------------------------------------------------------
    overskrift('Sceneklokka');
    // ---------------------------------------------------------------
    const SC = `${A.B}/live/${styrtMote}/scene`;
    await meetingsRepo.settAktivtPunkt(A.tenantId, styrtMote, forstePunkt.id);
    await pool.query("INSERT INTO mote_notater (tenant_id, user_id, meeting_id, notat) VALUES (?, ?, ?, 'Hemmelig scenenotat')", [A.tenantId, A.medlem, styrtMote]);
    await meetingsRepo.oppdaterPunktKjapt(A.tenantId, styrtMote, forstePunkt.id, { tittel: 'Første', varighetMin: 12, notat: 'Privat punktnotat' });
    const scene = await okter.medlem.hent(SC);
    sjekk('alle innloggede får åpne den, med møtets navn og store tall, og styrer ikke noe',
        [scene.status, scene.tekst.includes('class="scene-mote">Styrt møte<'), scene.tekst.includes('id="scene-tid"'), scene.tekst.includes('name="csrf"')], [200, true, true, false]);
    sjekk('ingen personlige notater på en skjerm alle ser', [scene.tekst.includes('Hemmelig scenenotat'), scene.tekst.includes('Privat punktnotat')], [false, false]);
    const serverTid = Number((scene.tekst.match(/const SCENE = \{[\s\S]*?avvik: (\d+) - Date\.now\(\)/) || [])[1]);
    sjekk('siden får serverens klokke, så en skjerm med feil klokke viser riktig tid igjen', Math.abs(serverTid - Date.now()) < 30000, true);
    const anonymScene = lagOkt(basis);
    sjekk('ikke innlogget: til innloggingen', [(await anonymScene.hent(SC)).status, ((await anonymScene.hent(SC)).sted || '').endsWith('/logg-inn'), (await anonymScene.hent(`${SC}/token`)).status], [302, true, 302]);
    sjekk('et møte i en annen organisasjon eller et som ikke finnes: 404',
        [(await admin.hent(`${A.B}/live/${Bo.m1}/scene`)).status, (await admin.hent(`${A.B}/live/999999999/scene`)).status, (await admin.hent(`${A.B}/live/${Bo.m1}/scene/token`)).status], [404, 404, 404]);
    const lenkeTilScene = `href="${SC}"`;
    sjekk('lenket fra møtesiden, og fra styringen og live i ny visning',
        [(await okter.medlem.hent(M(styrtMote))).tekst.includes(lenkeTilScene), (await admin.hent(`${A.B}/kontrollrom/${styrtMote}`)).tekst.includes('id="kr-scene"'), (await okter.medlem.hent(`${A.B}/live/${styrtMote}`)).tekst.includes(lenkeTilScene)],
        [true, true, true]);
    const wsAdr = JSON.parse((scene.tekst.match(/wsUrl: ("[^"]+")/) || [])[1]);
    const nyAdr = JSON.parse((await okter.medlem.hent(`${SC}/token`)).tekst).wsUrl;
    sjekk('nytt token for den samme personen og det samme møtet, så en skjerm kan stå på i timevis',
        [verifiserLiveToken(new URL(nyAdr, basis).searchParams.get('token'), styrtMote), verifiserLiveToken(new URL(nyAdr, basis).searchParams.get('token'), Bo.m1)], [{ userId: A.medlem }, null]);
    // Det siden lever av: den ekte kanalen, med adressen fra siden.
    const forsteMelding = (adresse) => new Promise((ok, feilet) => {
        const socket = new WebSocket(basis.replace('http', 'ws') + adresse);
        const stopp = setTimeout(() => { socket.terminate(); feilet(new Error('ingen melding fra WebSocket')); }, 5000);
        socket.on('message', (rå) => { clearTimeout(stopp); socket.close(); ok(JSON.parse(rå)); });
        socket.on('error', (f) => { clearTimeout(stopp); feilet(f); });
    });
    const melding = await forsteMelding(wsAdr);
    sjekk('kanalen gir det klokka trenger: tittel, varighet, når det startet og hva som er neste',
        [melding.aktivt.tittel, melding.aktivt.varighetMin, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(melding.aktivt.startetAt), melding.neste.tittel], ['Første', 12, true, 'Ekstra sang']);

    // ---------------------------------------------------------------
    overskrift('Kontrollrommet');
    // ---------------------------------------------------------------
    // I dag, så møtet står øverst på startsiden (den viser fra i går, og testmøtene ellers er i 2099).
    const krMote = await meetingsRepo.opprett(A.tenantId, { dato: iDag(), tid: '11:00', tittel: 'Kontrollrom', notat: '' });
    for (const [navn, varighetMin] of [['Velkommen', 5], ['Sang', 4], ['Tale', 30]]) await meetingsRepo.leggTilPunkt(A.tenantId, krMote, { tittel: navn, type: 'annet', varighetMin });
    await meetingsRepo.settOvelse(A.tenantId, krMote, { dato: iDag(), tid: '09:00' });
    await meetingsRepo.leggTilPunkt(A.tenantId, krMote, { tittel: 'Lydsjekk', type: 'annet', varighetMin: 20, erOvelse: true });
    const KRM = M(krMote);
    const KRS = `${A.B}/kontrollrom`;
    const krM = await meetingsRepo.finn(A.tenantId, krMote);
    const [kp1, kp2, kp3] = krM.kjoreplan.map((p) => p.id);
    const krOvelse = krM.ovelse.punkter[0].id;
    const krTilstand = async () => (await pool.query('SELECT aktivt_punkt_id AS punkt, aktivt_punkt_startet_at AS startet FROM meetings WHERE id = ?', [krMote]))[0][0];
    const krVarighet = async (id) => (await pool.query('SELECT varighet_min AS v FROM kjoreplan_items WHERE id = ?', [id]))[0][0].v;
    const synk = (okt, csrfVerdi, felter) => okt.post(`${KRM}/styring/synk`, { csrf: csrfVerdi, ...felter });
    const utc = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
    const fraUtc = (tekst) => Date.parse(tekst.replace(' ', 'T') + 'Z');

    const krData = await admin.hent(`${KRM}/styring/data`);
    const krJson = JSON.parse(krData.tekst);
    sjekk('dataene: punktene i selve møtet (ikke øvelsen) med typen på brukerens språk og klokkeslettene, og ingenting i gang',
        [krData.status, krJson.punkter.map((p) => [p.tittel, p.varighetMin]), krJson.punkter[0].type, krJson.tider.starter, krJson.aktivtPunktId, krJson.startet],
        [200, [['Velkommen', 5], ['Sang', 4], ['Tale', 30]], nbTekst['type.annet'], ['11:00', '11:05', '11:09'], null, null]);
    sjekk('...å hente dem endrer ingenting: ingen har styringen', (await pool.query('SELECT COUNT(*) AS n FROM mote_styring WHERE meeting_id = ?', [krMote]))[0][0].n, 0);
    const krPuls = JSON.parse((await admin.post(`${KRM}/styring/puls`, { csrf: csrf.admin, be: 'auto' })).tekst);
    sjekk('...og de har CSRF-tokenet, serverens klokke og samme signatur som pulsen',
        [krJson.csrf === csrf.admin, Math.abs(krJson.serverNaa - Date.now()) < 30000, krJson.signatur === krPuls.signatur, krPuls.min], [true, true, true, true]);
    sjekk('medlem, ikke innlogget, en annen organisasjons møte og et som ikke finnes: ingen data',
        [(await okter.medlem.hent(`${KRM}/styring/data`)).status, (await lagOkt(basis).hent(`${KRM}/styring/data`)).status,
            (await admin.hent(`${M(Bo.m1)}/styring/data`)).status, (await admin.hent(`${M(999999999)}/styring/data`)).status], [403, 302, 404, 404]);

    const krNaa = Date.now();
    let krSvar = await synk(admin, csrf.admin, { punktId: kp2, startet: krNaa - 5 * 60000 });
    sjekk('synk: punktet, og tiden det faktisk startet (fem minutter siden, uten nett)', [krSvar.status, await krTilstand()], [200, { punkt: kp2, startet: utc(krNaa - 5 * 60000) }]);
    const krSvarJson = JSON.parse(krSvar.tekst);
    sjekk('...og svaret er de nye dataene, så kontrollrommet ikke må spørre igjen', [krSvarJson.aktivtPunktId, krSvarJson.startet, krSvarJson.styring.min], [kp2, utc(krNaa - 5 * 60000), true]);
    for (const [hva, startet] of [['for to døgn siden', krNaa - 48 * 3600000], ['en time fram', krNaa + 3600000], ['som ikke er et tall', 'i går'], ['som mangler', '']]) {
        const foer = Date.now();
        await synk(admin, csrf.admin, { punktId: kp3, startet });
        const t = await krTilstand();
        sjekk(`en starttid ${hva}: nå i stedet`, [t.punkt, Math.abs(fraUtc(t.startet) - foer) < 5000], [kp3, true]);
    }
    const m2Varighet = await krVarighet(A.m2Punkter[0]);
    await synk(admin, csrf.admin, { punktId: kp1, startet: Date.now(), varigheter: JSON.stringify({ [kp1]: 7, [kp2]: 9, [kp3]: 5000, [krOvelse]: 99, [A.m2Punkter[0]]: 99, [Bo.m1Punkter[0]]: 99, abc: 5 }) });
    sjekk('varighetene som ble endret, også på punkter som er ferdige, men bare i selve møtet og bare gyldige',
        [await krVarighet(kp1), await krVarighet(kp2), await krVarighet(kp3), await krVarighet(krOvelse), await krVarighet(A.m2Punkter[0])], [7, 9, 30, 20, m2Varighet]);
    await synk(admin, csrf.admin, { punktId: kp2, startet: Date.now(), varigheter: 'ikke json' });
    sjekk('ødelagte varigheter: resten virker', (await krTilstand()).punkt, kp2);
    await synk(admin, csrf.admin, { punktId: '' });
    sjekk('uten punkt: stoppet', await krTilstand(), { punkt: null, startet: null });

    await synk(admin, csrf.admin, { punktId: kp2, startet: Date.now() });
    const krFoer = JSON.stringify(await krTilstand());
    const krSlapp = [];
    for (const [hva, punktId] of [['et punkt i øvelsen', krOvelse], ['et punkt i et annet møte', A.m2Punkter[0]], ['en annen organisasjons punkt', Bo.m1Punkter[0]], ['noe som ikke er et tall', 'abc']]) {
        const svar = await synk(admin, csrf.admin, { punktId });
        if (svar.status !== 400 || JSON.stringify(await krTilstand()) !== krFoer) krSlapp.push(hva);
    }
    sjekk('400 og ingen endring for et punkt som ikke hører til selve møtet', krSlapp, []);
    const lederSynk = await synk(okter.moteleder, csrf.moteleder, { punktId: kp3, startet: Date.now() });
    sjekk('en annen med tilgang som ikke styrer: 409 med hvem som styrer, og ingen endring',
        [lederSynk.status, JSON.parse(lederSynk.tekst).styring.styrer, JSON.stringify(await krTilstand())], [409, 'Admin', krFoer]);
    await flyttStyring('sist_sett', styringRepo.BORTE_SEK + 60, krMote);
    sjekk('lenge uten nett: den som styrte, styrer fortsatt når ingen andre har tatt over', [(await synk(admin, csrf.admin, { punktId: kp3, startet: Date.now() - 60000 })).status, (await krTilstand()).punkt], [200, kp3]);
    await flyttStyring('sist_sett', styringRepo.BORTE_SEK + 5, krMote);
    await okter.moteleder.post(`${KRM}/styring/puls`, { csrf: csrf.moteleder });
    const etterBorte = await synk(admin, csrf.admin, { punktId: kp1, startet: Date.now() });
    sjekk('...men tok en annen over imens, kommer det ikke fram, og svaret sier hvem', [etterBorte.status, JSON.parse(etterBorte.tekst).styring.styrer, (await krTilstand()).punkt], [409, 'Møteleder', kp3]);

    const krListe = await admin.hent(KRS);
    sjekk('startsiden: møtene med punkter, med lenke til hvert, og kontrollrommets eget manifest',
        [krListe.status, krListe.tekst.includes(`href="${KRS}/${krMote}"`), krListe.tekst.includes(`href="${KRS}/manifest.webmanifest"`), krListe.tekst.includes(`href="${A.B}/manifest.webmanifest"`)], [200, true, true, false]);
    const krSide = await admin.hent(`${KRS}/${krMote}`);
    sjekk('kontrollrommet: eget manifest, vei tilbake, og ingen CSRF i siden (den tas vare på for å virke uten nett)',
        [krSide.status, krSide.tekst.includes(`href="${KRS}/manifest.webmanifest"`), krSide.tekst.includes('data-tilbake'), krSide.tekst.includes(csrf.admin), krSide.tekst.includes('name="csrf"')], [200, true, true, false, false]);
    const krScene = await admin.hent(`${KRS}/${krMote}/scene`);
    sjekk('sceneklokka i kontrollrommet: «Lukk» fører tilbake dit, og ikke noe token i siden',
        [krScene.status, krScene.tekst.includes(`href="${KRS}/${krMote}" data-tilbake`), /wsUrl: ""/.test(krScene.tekst), krScene.tekst.includes('token=')], [200, true, true, false]);
    const anonymKr = lagOkt(basis);
    sjekk('medlem: 403 på sidene; ikke innlogget: til innloggingen',
        [(await okter.medlem.hent(KRS)).status, (await okter.medlem.hent(`${KRS}/${krMote}`)).status, (await okter.medlem.hent(`${KRS}/${krMote}/scene`)).status, (await anonymKr.hent(`${KRS}/${krMote}`)).status],
        [403, 403, 403, 302]);
    sjekk('en annen organisasjons møte, eller et som ikke finnes: 404',
        [(await admin.hent(`${KRS}/${Bo.m1}`)).status, (await admin.hent(`${KRS}/${Bo.m1}/scene`)).status, (await admin.hent(`${KRS}/999999999`)).status], [404, 404, 404]);
    const krManifest = await anonymKr.hent(`${KRS}/manifest.webmanifest`);
    const mf = JSON.parse(krManifest.tekst);
    sjekk('manifestet uten innlogging (nettleseren sender ingen informasjonskapsler): en egen app som starter i kontrollrommet',
        [krManifest.status, mf.id, mf.start_url, mf.scope, mf.display, mf.short_name], [200, KRS, KRS, KRS, 'standalone', nbTekst['kontrollrom.tittel']]);
    sjekk('«Styring» i møtemenyen er kontrollrommet, og den gamle adressen sender dit, men ikke for et medlem',
        [(await admin.hent(M(krMote))).tekst.includes(`href="${KRS}/${krMote}"`), (await admin.hent(`${KRM}/styring`)).sted, (await okter.medlem.hent(M(krMote))).tekst.includes(`${KRS}/${krMote}`)],
        [true, `${KRS}/${krMote}`, false]);
    const sw = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
    const swSide = new RegExp(sw.match(/const KONTROLLROM_SIDE = \/(.*)\/;/)[1]);
    sjekk('service workeren tar vare på kontrollrommets sider, på /t/<navn>/ og på et egendomene, og ingen andre',
        [swSide.test(`/t/${A.slug}/kontrollrom`), swSide.test(`/t/${A.slug}/kontrollrom/12`), swSide.test('/kontrollrom/12/scene'), swSide.test(`/t/${A.slug}/mote/12`), swSide.test(`/t/${A.slug}/kontrollrommet`)],
        [true, true, true, false, false]);

    // ---------------------------------------------------------------
    overskrift('Informasjon til alle som er med');
    // ---------------------------------------------------------------
    const infoMote = await lagTidsmote('Infomøte', [['Sang', 5]]);
    await meetingsRepo.settOvelse(A.tenantId, infoMote, { dato: '2099-06-07', tid: '09:00' });
    await meetingsRepo.leggTilPunkt(A.tenantId, infoMote, { tittel: 'Lydsjekk', type: 'annet', varighetMin: 20, erOvelse: true });
    const IM = M(infoMote);
    await admin.post(IM + '/oppdater-detaljer', { csrf: csrf.admin, dato: '2099-06-07', tid: '11:00', tittel: 'Infomøte', notat: 'Møt opp tidlig.\r\nTa med noter & <b>kaffe</b>' });
    const iBoks = (html, klasse) => { const i = html.indexOf(`class="${klasse}"`); return i === -1 ? null : html.slice(i, html.indexOf('</p>', i)); };
    const riktigTekst = (boks) => [!!boks && boks.includes('Møt opp tidlig.\r\nTa med noter &amp; &lt;b&gt;kaffe&lt;/b&gt;'), !!boks && boks.includes('<b>kaffe')];
    vist = (await okter.medlem.hent(IM)).tekst;
    sjekk('møtesiden: egen boks for alle, med linjeskift og som ren tekst', riktigTekst(iBoks(vist, 'plan-info')), [true, false]);
    sjekk('...og overskriften står i boksen', iBoks(vist, 'plan-info').includes(nbTekst['plan.informasjon']), true);
    vist = (await okter.medlem.hent(`${A.B}/live/${infoMote}`)).tekst;
    sjekk('live-visningen: øverst, åpen, kan lukkes, og som ren tekst', [riktigTekst(iBoks(vist, 'live-info')), vist.includes('<details class="live-info" open>'), vist.indexOf('live-info') < vist.indexOf('id="live-innhold"')], [[true, false], true, true]);
    vist = (await admin.hent(IM + '/program')).tekst;
    sjekk('utskriften: egen boks, og ikke lenger etter datoen', [riktigTekst(iBoks(vist, 'plan-info')), /class="tid">[^<]*Møt opp/.test(vist)], [[true, false], false]);
    const infoPdf = async (del, okt = admin) => pdfLinjer((await okt.hent(`${IM}/program.pdf${del ? `?del=${del}` : ''}`, { binaer: true })).data);
    const tekstlinjer = [nbTekst['plan.informasjon'], 'Møt opp tidlig.', 'Ta med noter & <b>kaffe</b>'];
    let infoLinjer = await infoPdf();
    sjekk('PDF-en: overskrift og hver linje for seg, som ren tekst, foran planene og uten rare tegn',
        [infoLinjer.filter((l) => tekstlinjer.includes(l)), infoLinjer.indexOf(nbTekst['plan.informasjon']) < infoLinjer.indexOf('Lydsjekk'), infoLinjer.filter((l) => /[\0\r]/.test(l)), infoLinjer.includes('Søndag 7. juni 2099 · 11:00')],
        [tekstlinjer, true, [], true]);
    sjekk('...også i filene med bare øvelsen og bare møteplanen',
        [(await infoPdf('ovelse')).filter((l) => tekstlinjer.includes(l)), (await infoPdf('mote')).filter((l) => tekstlinjer.includes(l))], [tekstlinjer, tekstlinjer]);
    sjekk('...og overskriften på brukerens språk', (await infoPdf('', await (async () => {
        await usersRepo.settSprak(A.tenantId, A.ansatt, 'en');
        const okt = await loggInn(basis, A, 'ansatt');
        await usersRepo.settSprak(A.tenantId, A.ansatt, null);
        return okt;
    })())).includes(enTekst['plan.informasjon']), true);
    const langTekst = Array.from({ length: 150 }, (_, i) => `Linje nummer ${i + 1}`).join('\r\n');
    await admin.post(IM + '/oppdater-detaljer', { csrf: csrf.admin, dato: '2099-06-07', tid: '11:00', tittel: 'Infomøte', notat: langTekst });
    infoLinjer = await infoPdf();
    sjekk('en tekst lengre enn siden: PDF-en lages, og alt står der, foran planene', [infoLinjer.includes('Linje nummer 1'), infoLinjer.includes('Linje nummer 150'), infoLinjer.indexOf('Linje nummer 150') < infoLinjer.indexOf('Lydsjekk')], [true, true, true]);
    await admin.post(IM + '/oppdater-detaljer', { csrf: csrf.admin, dato: '2099-06-07', tid: '11:00', tittel: 'Infomøte', notat: '   ' });
    sjekk('uten tekst: ingen boks noe sted',
        [(await okter.medlem.hent(IM)).tekst.includes('class="plan-info"'), (await okter.medlem.hent(`${A.B}/live/${infoMote}`)).tekst.includes('live-info"'), (await admin.hent(IM + '/program')).tekst.includes('class="plan-info"'), (await infoPdf()).includes(nbTekst['plan.informasjon'])],
        [false, false, false, false]);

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
    vist = (await admin.hent(`${BM}/rediger?bildeFeil=bilde&vedleggFeil=<script>`)).tekst + (await admin.hent(`${BM}/kjoreplan?vedleggFeil=<script>`)).tekst;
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
    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
    sjekk('logoen i appen står ytterst til høyre, etter knappene', [/\.topp > \.tenant-logo,\s*\.topp > picture \{\s*order: 3;\s*margin-left: auto;/.test(css), /\.topplinje > \.topp \{\s*display: contents;/.test(css), /\.topplinje > \.topp-hoyre \{ order: 2; \}/.test(css)], [true, true, true]);
    sjekk('...og logoen står til høyre, og gjentas på hver utskrevne side', [/\.plan-logo \{[^}]*margin: 0 0 0\.75rem auto/.test(css), /@media print \{ \.plan-logo \{ position: fixed; top: 0; right: 0;/.test(css)], [true, true]);
    let pdfBilder = await admin.hent(`${BM}/program.pdf`, { binaer: true });
    sjekk('PDF-en bygger inn begge: PNG med gjennomsiktighet gir to objekter, JPEG ett', [pdfBilder.status, (pdfBilder.data.toString('latin1').match(/\/Subtype \/Image/g) || []).length], [200, 3]);
    sjekk('...og teksten står under bildene', pdfLinjer(pdfBilder.data).includes('Julekonsert'), true);

    const forrigeFil = bilderNa.planToppbilde;
    await lastOppBilde(admin, `${BM}/planbilde/toppbilde`, lagPng({ bredde: 80, hoyde: 10, farge: 2 }));
    bilderNa = await bm();
    sjekk('et nytt bilde erstatter det gamle, også på disken', [bilderNa.planToppbilde !== forrigeFil, fs.existsSync(bildesti(forrigeFil)), fs.existsSync(bildesti(bilderNa.planToppbilde))], [true, false, true]);

    // Logoen i høyre hjørne på hver side, og teksten under den. Sidene tegnes bak zlib, så de pakkes ut her.
    const pdfSider = (pdf) => [...pdf.toString('latin1').matchAll(/stream\n([\s\S]*?)\nendstream/g)].map((m) => {
        try { return zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1'); } catch { return ''; }
    }).filter((innhold) => /\bBT\b/.test(innhold));
    const bilderPa = (side) => [...side.matchAll(/([\d.]+) 0 0 -([\d.]+) ([\d.]+) ([\d.]+) cm\s*\/\w+ Do/g)].map((m) => ({ bredde: Number(m[1]), hoyde: Number(m[2]), x: Number(m[3]), bunn: Number(m[4]) }));
    const langPlan = await lagTidsmote('Lang plan', Array.from({ length: 30 }, (_, i) => [`Punkt ${i + 1}`, 5]));
    await lastOppBilde(admin, `${M(langPlan)}/planbilde/logo`, lagPng({ bredde: 100, hoyde: 40 }));
    const SIDEBREDDE = 595.28;
    const MARG = 42;
    let sider = pdfSider((await admin.hent(`${M(langPlan)}/program.pdf`, { binaer: true })).data);
    const logoer = sider.map((side) => bilderPa(side));
    sjekk('en plan over flere sider: logoen står på hver av dem', [sider.length >= 2, logoer.every((b) => b.length === 1)], [true, true]);
    sjekk('...i høyre hjørne, helt ut til margen, øverst på siden', logoer.every(([b]) => Math.abs(b.x + b.bredde - (SIDEBREDDE - MARG)) < 0.01 && b.bunn <= 60), true);
    // Teksten: y-en i et tekstobjekt regnes fra bunnen av siden, så den høyeste teksten har størst tall.
    const hoyesteTekst = (side) => Math.max(...[...side.matchAll(/1 0 0 1 [\d.]+ ([\d.]+) Tm/g)].map((m) => Number(m[1])));
    const SIDEHOYDE = 841.89;
    sjekk('...og teksten begynner under den, også på de neste sidene', sider.every((side) => hoyesteTekst(side) < SIDEHOYDE - (14 + 40)), true);
    await admin.post(`${M(langPlan)}/oppdater-detaljer`, { csrf: csrf.admin, dato: '2099-06-07', tid: '11:00', tittel: 'Lang plan', notat: Array.from({ length: 120 }, (_, i) => `Infolinje ${i + 1}`).join('\n') });
    sider = pdfSider((await admin.hent(`${M(langPlan)}/program.pdf`, { binaer: true })).data);
    sjekk('...det samme når en lang tekst brytes over på neste side av seg selv', [sider.length >= 3, sider.every((side) => bilderPa(side).length === 1 && hoyesteTekst(side) < SIDEHOYDE - (14 + 40))], [true, true]);
    await lastOppBilde(admin, `${M(langPlan)}/planbilde/toppbilde`, lagPng({ bredde: 400, hoyde: 100, farge: 2 }));
    sider = pdfSider((await admin.hent(`${M(langPlan)}/program.pdf`, { binaer: true })).data);
    sjekk('toppbildet bare på første side, logoen på alle', sider.map((side) => bilderPa(side).length), sider.map((_, i) => (i === 0 ? 2 : 1)));
    // Aldri beskåret: formatet på det som tegnes, er bildets eget.
    const firkantMote = await lagTidsmote('Toppbilde i annet format', [['Sang', 5]]);
    const tegnetToppbilde = async (bredde, hoyde) => {
        await lastOppBilde(admin, `${M(firkantMote)}/planbilde/toppbilde`, lagPng({ bredde, hoyde, farge: 2 }));
        return bilderPa(pdfSider((await admin.hent(`${M(firkantMote)}/program.pdf`, { binaer: true })).data)[0])[0];
    };
    const bredtBilde = await tegnetToppbilde(800, 100);
    const firkantBilde = await tegnetToppbilde(400, 300);
    const hoytBilde = await tegnetToppbilde(100, 400);
    sjekk('toppbildet beholder formatet sitt i PDF-en, bredt, firkantet og høyt',
        [bredtBilde, firkantBilde, hoytBilde].map((b) => Math.round((b.bredde / b.hoyde) * 100) / 100), [8, 1.33, 0.25]);
    sjekk('...et bredt bilde fyller bredden, et firkantet er stort nok til å se, og ingenting går utenfor',
        [Math.round(bredtBilde.bredde), firkantBilde.hoyde >= 200, [bredtBilde, firkantBilde, hoytBilde].every((b) => b.bredde <= SIDEBREDDE - 2 * MARG + 0.01 && b.hoyde <= 240)], [511, true, true]);
    const stilark = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
    const toppbildeRegel = (stilark.match(/\.plan-toppbilde \{[^}]*\}/) || [''])[0];
    sjekk('...og på sidene: hele bildet vises', [toppbildeRegel.includes('object-fit: contain'), toppbildeRegel.includes('cover')], [true, false]);
    await lastOppBilde(admin, `${M(langPlan)}/planbilde/logo`, lagPng({ bredde: 2000, hoyde: 2000 }));
    sider = pdfSider((await admin.hent(`${M(langPlan)}/program.pdf`, { binaer: true })).data);
    const storLogo = bilderPa(sider[1])[0];
    sjekk('en stor logo skaleres ned til hjørnet', [storLogo.bredde <= 120, storLogo.hoyde <= 40], [true, true]);
    await lastOppBilde(admin, `${M(langPlan)}/planbilde/logo`, lagPng({ bredde: 16, hoyde: 16 }));
    const litenLogo = bilderPa(pdfSider((await admin.hent(`${M(langPlan)}/program.pdf`, { binaer: true })).data)[0])[0];
    sjekk('...og en liten blåses ikke opp', [litenLogo.bredde, litenLogo.hoyde], [16, 16]);
    fs.unlinkSync(bildesti((await meetingsRepo.finn(A.tenantId, langPlan)).planLogo));
    const utenLogoFil = await admin.hent(`${M(langPlan)}/program.pdf`, { binaer: true });
    sjekk('logofila er borte fra disken: PDF-en lages likevel', [utenLogoFil.status, pdfLinjer(utenLogoFil.data).includes('Lang plan')], [200, true]);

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

    // Lovsang (v1.106): utenfor kjeden (gir sangbiblioteket, som møteleder ikke har), bare i ekstra_tilganger.
    const { harLovsang } = require('../src/tilganger');
    sjekk('Lovsang er aldri tilgangen, bare ekstra, og alleTilganger leser den',
        [lesTilganger(['lovsang']), lesTilganger(['lovsang', 'moteleder']), alleTilganger({ rolle: 'member', ekstra_tilganger: 'lovsang' })],
        [{ rolle: 'member', ekstra: ['lovsang'] }, { rolle: 'moteleder', ekstra: ['lovsang'] }, ['member', 'lovsang']]);
    const moduler = (...m) => ({ moduler: new Set(m) });
    sjekk('harLovsang: avkrysset OG modulene Kjøreplan og Sanger',
        [harLovsang({ rolle: 'member', ekstra_tilganger: 'lovsang' }, moduler('kjoreplan', 'sanger')), harLovsang({ rolle: 'member', ekstra_tilganger: 'lovsang' }, moduler('kjoreplan')),
            harLovsang({ rolle: 'member', ekstra_tilganger: 'lovsang' }, moduler('sanger')), harLovsang({ rolle: 'admin', ekstra_tilganger: 'moteleder' }, moduler('kjoreplan', 'sanger'))],
        [true, false, false, false]);
    const SB = `${A.B}/admin-sanger`;
    const friLovsang = async () => [(await friOkt.hent(SB)).status, (await friOkt.hent(`${M(festId)}/rediger`)).status, (await friOkt.hent(P)).status];
    vist = (await admin.hent(`${P}?rediger=${A.fri}`)).tekst;
    sjekk('personsiden har Lovsang å krysse av', vist.includes('id="rediger-tilgang-lovsang"'), true);
    await friSkjema(admin, csrf.admin, ['lovsang']);
    sjekk('admin krysser av Lovsang: vanlig bruker med Lovsang som ekstra, sangbiblioteket åpnes med én gang (ikke redigeringen eller personene)',
        [await friRad(), await friLovsang()], [['member', 'lovsang'], [200, 403, 403]]);
    vist = (await admin.hent(P)).tekst;
    sjekk('...og personlista viser Lovsang', vist.slice(vist.indexOf('Frida Fri'), vist.indexOf('Frida Fri') + 500).includes(`>${nbTekst['niva.lovsang']}<`), true);
    await friSkjema(okter.ansatt, csrf.ansatt, ['moteleder', 'lovsang']);
    sjekk('en ansatt kan også krysse av Lovsang', await friRad(), ['moteleder', 'lovsang']);
    r = await friSkjema(okter.moteleder, csrf.moteleder, ['lovsang']);
    sjekk('en møteleder kan ikke (personsiden er stengt for dem)', [r.status, await friRad()], [403, ['moteleder', 'lovsang']]);
    await friSkjema(admin, csrf.admin, ['moteleder']);
    sjekk('tatt bort: biblioteket stenges ved neste forespørsel, uten ny innlogging', [await friRad(), (await friOkt.hent(SB)).status], [['moteleder', ''], 403]);
    await friSkjema(admin, csrf.admin, ['lovsang']);
    await tenantsRepo.settModulerAv(A.tenantId, 'master', ['sanger']);
    vist = (await admin.hent(`${P}?rediger=${A.fri}`)).tekst;
    sjekk('uten modulen Sanger: ingen avkrysning, og biblioteket er borte', [vist.includes('tilgang-lovsang'), (await friOkt.hent(SB)).status], [false, 404]);
    await friSkjema(admin, csrf.admin, ['moteleder']);
    sjekk('...og å lagre personen da tar ikke bort Lovsang (skjemaet viste den ikke)', await friRad(), ['moteleder', 'lovsang']);
    await tenantsRepo.settModulerAv(A.tenantId, 'master', []);
    await friSkjema(admin, csrf.admin, []);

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
    sjekk('...og informasjonen, i boksen under datoen', fler.linjer.includes('Святкове богослужіння'), true);
    sjekk('...uten et eneste tegn fonten mangler', fler.linjer.filter((l) => l.includes('\0')), []);
    const kilde = fler.data.toString('latin1');
    sjekk('fontene er bygget inn, og Helvetica er ikke med', [(kilde.match(/\/FontFile2 /g) || []).length, /\/BaseFont \/Helvetica/.test(kilde)], [3, false]);
    sjekkSant(`...som delmengder: PDF-en er liten (${Math.round(fler.data.length / 1024)} KB, de tre fontfilene er 1,2 MB)`, fler.data.length < 100 * 1024);
    await pool.query('UPDATE tenant_settings SET site_navn = ? WHERE tenant_id = ?', [orgNavn.site_navn, A.tenantId]);

    // Bokstaver fonten ikke har (kinesisk, japansk), blir en firkant, ikke en feilside. Emoji tas bort, med mellomrommet (1.110.1).
    const ukjentSkrift = await lagTidsmote('中文 🎵 Lovsang', [['日本語 Sang', 5], ['🎄 Julesang 🎅🏽', 4]]);
    const ukjent = await pdfTekst(admin, ukjentSkrift);
    sjekk('tegn fonten ikke har: PDF-en lages likevel, bokstavene som firkanter og emojiene borte',
        [ukjent.status, ...['\0\0 Lovsang', '\0\0\0 Sang', 'Julesang'].map((l) => ukjent.linjer.includes(l)), ukjent.linjer.filter((l) => l.includes('\0')).length],
        [200, true, true, true, 2]);

    // ---------------------------------------------------------------
    overskrift('Sangbiblioteket: hvem som får, og CSRF');
    // ---------------------------------------------------------------
    const S = `${A.B}/admin-sanger`;

    // Den åpne sangen står over lista (1.103.1): med over 1000 sanger lå redigeringen helt nederst (brukeren, 7. des 2026),
    // og «Skjul» på den åpne sangen åpnet den samme sangen igjen.
    {
        const [[s1rad]] = await pool.query('SELECT tittel FROM sanger WHERE id = ?', [A.s1]);
        const sok = s1rad.tittel.split(' ')[0];
        const side = (await admin.hent(`${S}?vis=${A.s1}&sok=${encodeURIComponent(sok)}`)).tekst;
        const skjema = side.indexOf(`action="${S}/${A.s1}/lagre"`);
        sjekk('den åpne sangen står over lista', skjema !== -1 && skjema < side.indexOf('class="mote-liste"'), true);
        const tilLista = `href="${S}?sok=${encodeURIComponent(sok)}"`;
        sjekk('«Skjul» på den åpne sangen går til lista med søket, uten sangen',
            side.includes(`${tilLista} class="knapp liten"`) && !side.includes(`?vis=${A.s1}&amp;sok=${encodeURIComponent(sok)}" class="knapp liten"`), true);
        sjekk('den åpne sangen har en lukkelenke til lista', side.includes(`${tilLista} data-tilbake`), true);
        sjekk('de andre sangene beholder søket når de åpnes', /\?vis=\d+&amp;sok=/.test(side), true);
        sjekk('uten søk går lukkelenken til hele lista', (await admin.hent(`${S}?vis=${A.s1}`)).tekst.includes(`href="${S}" data-tilbake`), true);
    }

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

    // Lovsang (v1.106): biblioteket, søket, ny sang, lagre, arrangementer og filer; ikke arkiver, slett eller rapporten.
    {
        const u = await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'Lars Lovsang', epost: `lovsang@${A.slug}.local`, rolle: 'member' });
        await usersRepo.settPassordOgAktiver(u.id, bcrypt.hashSync(PASSORD, 4));
        await usersRepo.settEkstraTilganger(A.tenantId, u.id, ['lovsang']);
        const lov = await loggInn(basis, A, 'lovsang');
        const lovCsrf = csrfFra((await lov.hent(S)).tekst);
        const lovStengt = [];
        for (const sti of [`/${A.s1}/arkiver`, `/${A.s1}/slett`]) {
            const svar = await lov.post(S + sti, { csrf: lovCsrf });
            if (svar.status !== 403 || (await tilstandSanger()) !== sFor) lovStengt.push(sti);
        }
        // Henting fra sangkildene (v1.105) er også bare for admin og ansatt.
        for (const sti of ['/rapport', '/rapport.csv', '/hent']) if ((await lov.hent(S + sti)).status !== 403) lovStengt.push(sti);
        if ((await lov.post(S + '/hent', { csrf: lovCsrf })).status !== 403 || (await tilstandSanger()) !== sFor) lovStengt.push('POST /hent');
        sjekk('Lovsang: 403 på arkiver, slett, rapporten og henting fra sangkildene, og ingenting endres', lovStengt, []);
        const lovSide = await lov.hent(`${S}?vis=${A.s1}`);
        sjekk('...biblioteket og søket åpnes, uten arkiver, slett og rapporten på siden',
            [lovSide.status, (await lov.hent(S + '/sok?q=Amazing')).status, lovSide.tekst.includes('/arkiver"'), lovSide.tekst.includes(`/${A.s1}/slett"`), lovSide.tekst.includes('/rapport"'),
                lovSide.tekst.includes('/admin-sanger/hent"')],
            [200, 200, false, false, false, false]);
        sjekk('...admin ser dem fortsatt', [(await admin.hent(`${S}?vis=${A.s1}`)).tekst.includes(`/${A.s1}/slett"`), (await admin.hent(S)).tekst.includes('/rapport"')], [true, true]);
        r = await lov.post(S + '/ny', { csrf: lovCsrf, tittel: 'Lovsangens sang' });
        const lovSang = Number(new URL(r.sted || '/', basis).searchParams.get('vis'));
        await lov.post(S + `/${lovSang}/lagre`, { csrf: lovCsrf, tittel: 'Lovsangens sang', standardToneart: 'E' });
        await lov.post(S + `/${lovSang}/arrangement`, { csrf: lovCsrf, navn: 'Kort' });
        const [[lagret]] = await pool.query('SELECT tittel, standard_toneart AS toneart, (SELECT COUNT(*) FROM sang_arrangementer WHERE sang_id = sanger.id) AS arr FROM sanger WHERE id = ? AND tenant_id = ?', [lovSang, A.tenantId]);
        sjekk('...men lager og lagrer en sang, med et arrangement', [lagret && lagret.tittel, lagret && lagret.toneart, lagret && Number(lagret.arr)], ['Lovsangens sang', 'E', 1]);
        const lenke = `href="${A.B}/admin-sanger"`;
        sjekk('menyen har biblioteket for Lovsang, ikke for et vanlig medlem', [(await lov.hent(A.B + '/')).tekst.includes(lenke), (await okter.medlem.hent(A.B + '/')).tekst.includes(lenke)], [true, false]);
        sjekk('søket lenker sanger til biblioteket for Lovsang', (await lov.hent(`${A.B}/sok?q=Lovsangens`)).tekst.includes(`/admin-sanger?vis=${lovSang}`), true);
        await pool.query('DELETE FROM sanger WHERE id = ? AND tenant_id = ?', [lovSang, A.tenantId]);
    }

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
    const lastOppSang = (sangId, navn, innhold, mime) => {
        const fd = new FormData();
        fd.append('csrf', csrf.admin);
        fd.append('vedleggType', 'node');
        fd.append('fil', new Blob([innhold], { type: mime }), navn);
        return admin.post(`${S}/${sangId}/vedlegg`, fd);
    };
    r = await lastOppSang(A.s2, 'Blest æøå.pdf', PDF, 'application/pdf');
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

    const notebilde = lagPng();
    await lastOppSang(A.s2, 'Side 1.png', notebilde, 'image/png');
    await lastOppSang(A.s2, 'Side 2.png', notebilde, 'image/png');
    const standSide = (aksjon, sideIndex) => okter.medlem.post(`${M(A.m1)}/punkt/${punktMedSang2.id}/stand-side`, {
        csrf: csrf.medlem, aksjon, sideIndex,
    });
    await standSide('ta-lederskap', 0);
    let sidesvar = await standSide('sett-side', 1);
    sjekk('notestativet synkroniserer side 2 i et noteark fra sangbiblioteket',
        [sidesvar.status, JSON.parse(sidesvar.tekst).standSide?.sideIndex], [200, 1]);

    await lastOpp(punktMedSang2.id, 'Ekstra side.png', notebilde, 'node', 'image/png');
    await lastOpp(punktMedSang2.id, 'Komplett noteark.pdf', PDF);
    const standHtml = (await okter.medlem.hent(M(A.m1) + '/stand')).tekst;
    sidesvar = await standSide('sett-side', 99);
    sjekk('notestativet blar bare mellom bildene fra biblioteket og møtepunktet',
        [standHtml.includes(`data-punkt-id="${punktMedSang2.id}" data-antall="3"`), sidesvar.status, JSON.parse(sidesvar.tekst).standSide?.sideIndex],
        [true, 200, 2]);
    await standSide('slipp-lederskap', 0);

    // Øvelsen (v1.87): har øvelsen egne sanger, viser notestativet øvelsens eller møtets liste. Uten valg i adressen
    // følger det den styreren kjører. Rutene bak kortene (egen toneart, lederskap, merknader) må kjenne øvelsens punkter.
    {
        const lagMote = async (tittel, medSangIOvelsen) => {
            const id = await meetingsRepo.opprett(A.tenantId, { dato: '2099-07-05', tid: '11:00', tittel, notat: '' });
            await meetingsRepo.settOvelse(A.tenantId, id, { dato: '2099-07-04', tid: '18:00' });
            await meetingsRepo.leggTilPunkt(A.tenantId, id, { tittel: 'Lydsjekk', type: 'annet', erOvelse: true });
            if (medSangIOvelsen) await meetingsRepo.leggTilPunkt(A.tenantId, id, { tittel: 'Blest Be the Tie', type: 'sang', sangId: A.s2, erOvelse: true });
            await meetingsRepo.leggTilPunkt(A.tenantId, id, { tittel: 'Amazing Grace', type: 'sang', sangId: A.s1 });
            const p = await punkterI(id);
            return { id, lydsjekk: p.find((x) => x.tittel === 'Lydsjekk').id, ovelseSang: (p.find((x) => x.tittel === 'Blest Be the Tie') || {}).id, moteSang: p.find((x) => x.tittel === 'Amazing Grace').id };
        };
        const ov = await lagMote('Med sang i øvelsen', true);
        const uten = await lagMote('Øvelse uten sanger', false);
        const stand = async (mote, sporring = '', okt = okter.medlem) => (await okt.hent(`${M(mote.id)}/stand${sporring}`)).tekst;
        // Hva siden viser: [øvelsens sang, møtets sang, lydsjekken, fanene, hvilken del skriptet får, hvilken fane som er «du er her»]
        const viser = (html, mote) => [
            html.includes(`class="stand-kort" data-punkt-id="${mote.ovelseSang}"`), html.includes(`class="stand-kort" data-punkt-id="${mote.moteSang}"`),
            html.includes(`data-punkt-id="${mote.lydsjekk}"`), html.includes('class="stand-deler"'),
            (html.match(/var STAND_DEL = "(\w+)"/) || [])[1], (html.match(/stand\?del=(\w+)" class="stand-del aktiv" aria-current="page"/) || [])[1] || null,
        ];
        sjekk('notestativet med sanger i øvelsen: uten valg vises møtets liste, med faner for å bytte',
            viser(await stand(ov), ov), [false, true, false, true, 'mote', 'mote']);
        sjekk('...«?del=ovelse» viser øvelsens sanger (ikke lydsjekken, ikke møtets), og et ukjent valg gir standarden',
            [viser(await stand(ov, '?del=ovelse'), ov), viser(await stand(ov, '?del=tull'), ov)],
            [[true, false, false, true, 'ovelse', 'ovelse'], [false, true, false, true, 'mote', 'mote']]);
        await meetingsRepo.settLiveDel(A.tenantId, ov.id, true);
        sjekk('...når styreren kjører øvelsen, er øvelsen standarden, og «?del=mote» viser møtet',
            [viser(await stand(ov), ov), viser(await stand(ov, '?del=mote'), ov)],
            [[true, false, false, true, 'ovelse', 'ovelse'], [false, true, false, true, 'mote', 'mote']]);
        await meetingsRepo.settLiveDel(A.tenantId, uten.id, true);
        const utenHtml = await stand(uten, '?del=ovelse');
        sjekk('en øvelse uten sanger: ingen faner, og møtets sanger vises uansett valg og hva som kjøres',
            [utenHtml.includes(`class="stand-kort" data-punkt-id="${uten.moteSang}"`), utenHtml.includes('class="stand-deler"'), (utenHtml.match(/var STAND_DEL = "(\w+)"/) || [])[1]],
            [true, false, 'mote']);
        const pres = (await okter.medlem.hent(`${M(ov.id)}/stand-presentasjon`)).tekst;
        sjekk('presentasjonsvisningen har begge listene, så den følger lederen også under øvelsen',
            [pres.includes(`"id":${ov.ovelseSang},`), pres.includes(`"id":${ov.moteSang},`), pres.includes(`"id":${ov.lydsjekk},`)], [true, true, false]);

        const iOvelsen = (sti, felter) => okter.medlem.post(`${M(ov.id)}/punkt/${ov.ovelseSang}/${sti}`, Object.assign({ csrf: csrf.medlem }, felter));
        r = await iOvelsen('min-toneart', { toneart: 'D' });
        const [[egen]] = await pool.query('SELECT toneart FROM bruker_sang_toneart WHERE user_id = ? AND sang_id = ?', [A.medlem, A.s2]);
        const leder = await iOvelsen('stand-side', { aksjon: 'ta-lederskap' });
        sjekk('et punkt i øvelsen: egen toneart lagres, og du kan ta lederskapet på det',
            [r.status, egen && egen.toneart, leder.status, JSON.parse(leder.tekst).standSide?.punktId], [200, 'D', 200, ov.ovelseSang]);
        await iOvelsen('stand-side', { aksjon: 'slipp-lederskap' });

        // Merknader: notene fra sangbiblioteket (de fleste) hører til sangen, ikke punktet.
        const s2Bilde = (await sangVedlegg(A.s2)).find((v) => v.opprinnelig_navn === 'Side 1.png');
        const merknad = (mote, punktId) => okter.medlem.post(`${M(mote)}/punkt/${punktId}/vedlegg/${s2Bilde.id}/merknad`, { csrf: csrf.medlem, data: '{"streker":[7]}' });
        const lagret = async () => (await pool.query('SELECT data FROM vedlegg_merknader WHERE vedlegg_id = ? AND user_id = ?', [s2Bilde.id, A.medlem]))[0].map((x) => x.data);
        const viaFeilSang = (await merknad(ov.id, ov.moteSang)).status;
        const viaAnnetMote = (await merknad(uten.id, ov.ovelseSang)).status;
        const forLagring = await lagret();
        r = await merknad(ov.id, ov.ovelseSang);
        sjekk('merknader på et noteark fra sangbiblioteket lagres (også fra øvelsen), men bare via et punkt med DEN sangen i DET møtet',
            [viaFeilSang, viaAnnetMote, forLagring, r.status, await lagret()], [404, 404, [], 200, ['{"streker":[7]}']]);

        await meetingsRepo.settPlanPublisert(A.tenantId, ov.id, false);
        const utkast = await stand(ov, '?del=ovelse');
        sjekk('et utkast: medlemmet ser verken øvelsens eller møtets sanger i notestativet, og ingen faner; admin ser dem',
            [viser(utkast, ov).slice(0, 4), viser(await stand(ov, '?del=ovelse', admin), ov).slice(0, 4)],
            [[false, false, false, false], [true, false, false, true]]);
        await meetingsRepo.settPlanPublisert(A.tenantId, ov.id, true);
    }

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
