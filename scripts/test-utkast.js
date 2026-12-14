/**
 * Kjøreplanen som utkast (v1.82, src/planUtkast.js, migrering 078).
 *
 * Egen server og egne organisasjoner (`zz-utk-`). Sjekker hvert sted en vanlig bruker kan se kjøreplanen (møtesiden,
 * notestativet, live-visningen og WebSocket-statusen, kalenderfeeden og søket) mens den er utkast og etter at den er
 * publisert; at møteredigerere ser den hele tiden; publiseringen (hvem får, CSRF, varsel til bemanningen bare én gang,
 * aktivitetsloggen, en annen organisasjon); menighetens valg for nye kjøreplaner; og at omtaler i et utkast ikke varsler.
 *
 *   npm run test-utkast
 */
require('dotenv').config();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const WebSocket = require('ws');
const { pool } = require('../src/db');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const meetingsRepo = require('../src/repos/meetings');
const staffingRepo = require('../src/repos/staffingRoles');
const { lagLiveToken } = require('../src/liveAuth');
const nb = require('../locales/nb.json');
const { lagTeller, lagOkt, csrfFra, startServer } = require('./testhjelp');

const PREFIKS = 'zz-utk-';
const PASSORD = 'Testpassord123!';
const HEMMELIG = 'Hemmelig sang';
const HEMMELIG_OVELSE = 'Hemmelig lydsjekk';
const teller = lagTeller();
const sjekk = teller.sjekk.bind(teller);
const { overskrift, oppsummer } = teller;
const vent = (ms) => new Promise((r) => setTimeout(r, ms));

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
    const tenantId = await tenantsRepo.opprett({ slug, navn: `Zz Utk ${navn}`, kalenderDomene: 'test.local', opprettetAv: null });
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

/** En live-tilkobling som samler statusmeldingene. */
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
        await vent(30);
    }
    return pred();
}

async function main() {
    const ryddet = await ryddBort();
    if (ryddet) console.log(`(ryddet bort ${ryddet} gammel testorganisasjon(er))`);
    const A = await lagOrganisasjon('a', [['admin', 'Admin', 'admin'], ['ansatt', 'Arne Ansatt', 'ansatt'], ['leder', 'Lise Leder', 'moteleder'],
        ['medlem', 'Mona Medlem', 'member'], ['annen', 'Anders Annen', 'member'], ['lovsang', 'Lars Lovsang', 'member']]);
    await usersRepo.settEkstraTilganger(A.tenantId, A.lovsang, ['lovsang']);
    const Bo = await lagOrganisasjon('b', [['admin', 'Admin B', 'admin']]);
    await staffingRepo.opprett(A.tenantId, 'Lyd');
    const lyd = (await staffingRepo.hentAlle(A.tenantId)).find((r) => r.navn === 'Lyd').id;
    const M = await meetingsRepo.opprett(A.tenantId, { dato: '2099-12-20', tid: '18:00', tittel: 'Julecountry', notat: '' });
    // En sang: notestativet og presentasjonen viser bare sanger, så et annet punkt kunne aldri vært med der.
    await meetingsRepo.leggTilPunkt(A.tenantId, M, { tittel: HEMMELIG, type: 'sang', varighetMin: 4 });
    await meetingsRepo.settOvelse(A.tenantId, M, { dato: '2099-12-20', tid: '16:00' });
    await meetingsRepo.leggTilPunkt(A.tenantId, M, { tittel: HEMMELIG_OVELSE, type: 'annet', varighetMin: 20, erOvelse: true });
    await meetingsRepo.settTildelinger(A.tenantId, M, [{ roleId: lyd, userId: A.medlem }, { roleId: lyd, userId: A.leder }, { roleId: lyd, userId: A.lovsang }]);
    const punkt = (await meetingsRepo.finn(A.tenantId, M)).kjoreplan[0].id;
    const publisert = async () => (await pool.query('SELECT plan_publisert AS p FROM meetings WHERE id = ?', [M]))[0][0].p;
    const varsler = async (userId) => (await pool.query("SELECT COUNT(*) AS n FROM varsler WHERE user_id = ? AND nokkel = 'varseltekst.planPublisert'", [userId]))[0][0].n;
    const logg = async (handling) => (await pool.query('SELECT COUNT(*) AS n FROM aktivitetslogg WHERE tenant_id = ? AND handling = ?', [A.tenantId, handling]))[0][0].n;

    const server = await startServer({ SMTP2GO_API_KEY: '', LIVE_SJEKK_MS: '300' });
    const { basis } = server;
    const wsBasis = basis.replace('http', 'ws');
    console.log(`(starter egen server på ${basis})`);
    const klienter = [];
    try {
        const admin = await loggInn(basis, A, 'admin');
        const leder = await loggInn(basis, A, 'leder');
        const ansatt = await loggInn(basis, A, 'ansatt');
        const medlem = await loggInn(basis, A, 'medlem');
        const lovsang = await loggInn(basis, A, 'lovsang');
        const adminB = await loggInn(basis, Bo, 'admin');
        const csrfAdmin = csrfFra((await admin.hent(`${A.B}/mote/${M}/rediger`)).tekst);
        const csrfLeder = csrfFra((await leder.hent(`${A.B}/mote/${M}/rediger`)).tekst);

        overskrift('Menighetens valg for nye kjøreplaner');
        sjekk('et møte som finnes, og et nytt møte uten valget: publisert', [await publisert(), (await meetingsRepo.finn(A.tenantId, M)).planPublisert], [1, true]);
        await leder.post(A.B + '/admin-oppsett/plan-utkast', { csrf: csrfLeder, utkast: '1' });
        // En ansatt kommer inn på Oppsett (det gjør ikke møtelederen), så det er den som prøver admin-sjekken i ruten.
        await ansatt.post(A.B + '/admin-oppsett/plan-utkast', { csrf: csrfFra((await ansatt.hent(A.B + '/admin-oppsett')).tekst), utkast: '1' });
        await admin.post(A.B + '/admin-oppsett/plan-utkast', { csrf: 'feil', utkast: '1' });
        const valg = async () => (await pool.query('SELECT nye_planer_utkast AS v FROM tenant_settings WHERE tenant_id = ?', [A.tenantId]))[0][0].v;
        sjekk('bare admin kan slå det på (ikke ansatt eller møteleder), og ikke uten CSRF', await valg(), 0);
        sjekk('valget står i Oppsett', (await admin.hent(A.B + '/admin-oppsett')).tekst.includes('name="utkast"'), true);
        await admin.post(A.B + '/admin-oppsett/plan-utkast', { csrf: csrfAdmin, utkast: '1' });
        await admin.post(A.B + '/admin/nytt-mote', { csrf: csrfAdmin, dato: '2099-12-27', tid: '11:00', tittel: 'Nytt etter valget', gjentas: 'nei' });
        const [[nytt]] = await pool.query("SELECT plan_publisert AS p FROM meetings WHERE tenant_id = ? AND tittel = 'Nytt etter valget'", [A.tenantId]);
        const fraKalender = await meetingsRepo.opprett(A.tenantId, { dato: '2099-12-28', tid: '11:00', tittel: 'Fra kalenderen', notat: '' });
        const fraB = await meetingsRepo.opprett(Bo.tenantId, { dato: '2099-12-28', tid: '11:00', tittel: 'B', notat: '' });
        sjekk('slått på: et nytt møte (også fra kalenderen og faste møter) er utkast; en annen organisasjon påvirkes ikke',
            [nytt && nytt.p, (await meetingsRepo.finn(A.tenantId, fraKalender)).planPublisert, (await meetingsRepo.finn(Bo.tenantId, fraB)).planPublisert, await publisert()],
            [0, false, true, 1]);
        await admin.post(A.B + '/admin-oppsett/plan-utkast', { csrf: csrfAdmin });
        sjekk('...og av igjen', await valg(), 0);

        overskrift('Gjøre til utkast');
        await medlem.post(`${A.B}/mote/${M}/publiser`, { csrf: csrfFra((await medlem.hent(`${A.B}/mote/${M}`)).tekst), publisert: '0' });
        await admin.post(`${A.B}/mote/${M}/publiser`, { csrf: 'feil', publisert: '0' });
        await adminB.post(`${Bo.B}/mote/${M}/publiser`, { csrf: csrfFra((await adminB.hent(`${Bo.B}/admin`)).tekst), publisert: '0' });
        sjekk('ikke et medlem, ikke uten CSRF, og ikke fra en annen organisasjon', await publisert(), 1);
        let r = await admin.post(`${A.B}/mote/${M}/publiser`, { csrf: csrfAdmin, publisert: '0' });
        sjekk('admin gjør planen til utkast (tilbake til redigeringen), uten varsel, og det står i aktivitetsloggen',
            [await publisert(), (r.sted || '').endsWith(`/mote/${M}/rediger`), await varsler(A.medlem), await logg('mote.planUtkast')], [0, true, 0, 1]);

        overskrift('Mens planen er utkast');
        r = await medlem.hent(`${A.B}/mote/${M}`);
        sjekk('møtesiden for et medlem: møtet og bemanningen, men ingen punkter (heller ikke øvelsens), og beskjeden i begge',
            [r.status, r.tekst.includes('Julecountry'), r.tekst.includes(HEMMELIG), r.tekst.includes(HEMMELIG_OVELSE), r.tekst.split(nb['utkast.ikkePublisert']).length - 1, r.tekst.includes('/publiser"')],
            [200, true, false, false, 2, false]);
        r = await leder.hent(`${A.B}/mote/${M}`);
        sjekk('...en møteleder ser alt, merket som utkast, med «Publiser»', [r.tekst.includes(HEMMELIG), r.tekst.includes(HEMMELIG_OVELSE), r.tekst.includes(nb['utkast.forklaring']), r.tekst.includes('/publiser"')], [true, true, true, true]);
        sjekk('...og redigeringssiden og møtelista sier det samme', [(await leder.hent(`${A.B}/mote/${M}/rediger`)).tekst.includes(nb['utkast.publiser']), (await admin.hent(`${A.B}/admin`)).tekst.includes('plan-utkast-merke')], [true, true]);
        sjekk('notestativet og presentasjonen for et medlem: ingen punkter', [(await medlem.hent(`${A.B}/mote/${M}/stand`)).tekst.includes(HEMMELIG), (await medlem.hent(`${A.B}/mote/${M}/stand-presentasjon`)).tekst.includes(HEMMELIG)], [false, false]);
        const medlemCsrf = csrfFra((await medlem.hent(`${A.B}/mote/${M}`)).tekst);
        r = await medlem.post(`${A.B}/mote/${M}/notat`, { csrf: medlemCsrf, punktId: punkt, notat: 'mitt' });
        sjekk('det som hører til punktene (her et eget notat) er stengt for et medlem', r.status, 404);
        const liveM = liveKlient(wsBasis, A.medlem, M);
        const liveL = liveKlient(wsBasis, A.leder, M);
        klienter.push(liveM, liveL);
        await Promise.all([liveM.apen, liveL.apen]);
        await ventPaa(() => liveM.siste() && liveL.siste());
        sjekk('live over WebSocket: et medlem får beskjeden og ingen punkter, møtelederen får planen',
            [liveM.siste().planSkjult, liveM.siste().kjoreplan.length, liveL.siste().planSkjult, liveL.siste().kjoreplan.map((p) => p.tittel)], [true, 0, undefined, [HEMMELIG]]);
        sjekk('...og live-siden har teksten til beskjeden', (await medlem.hent(`${A.B}/live/${M}`)).tekst.includes(nb['utkast.ikkePublisert']), true);
        // Linjene brettes etter 75 byte (RFC 5545): foldes ut før søket, ellers avgjør lengden på bemanningen om en tittel blir funnet.
        const feed = async (id) => (await lagOkt(basis).hent(`${A.B}/feed.ics?k=${encodeURIComponent(await usersRepo.hentEllerLagKalenderNokkel(A.tenantId, id))}`)).tekst.replace(/\r\n[ \t]/g, '');
        const feedM = await feed(A.medlem);
        const feedL = await feed(A.leder);
        sjekk('kalenderen: et medlem får møtet og øvelsen, men ingen punkter; møtelederen får dem',
            [feedM.includes('SUMMARY:Julecountry'), feedM.includes('-ovelse@'), feedM.includes(HEMMELIG), feedM.includes(HEMMELIG_OVELSE), feedL.includes(HEMMELIG), feedL.includes(HEMMELIG_OVELSE)],
            [true, true, false, false, true, true]);
        // Lengden på møtets oppføring i minutter (v1.89): følger kjøreplanen når den er publisert.
        const moteLengde = (ics) => {
            const del = ics.split('BEGIN:VEVENT').find((v) => v.includes(`UID:meeting-${M}@`)) || '';
            const tid = (navn) => { const m = new RegExp(navn + ':(\\d{4})(\\d\\d)(\\d\\d)T(\\d\\d)(\\d\\d)').exec(del); return m ? Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5]) : NaN; };
            return (tid('DTEND') - tid('DTSTART')) / 60000;
        };
        sjekk('...og mens kjøreplanen er et utkast, har møtet den faste lengden i kalenderen (120 min), også for møtelederen som ser punktene',
            [moteLengde(feedM), moteLengde(feedL)], [120, 120]);
        const sok = async (okt) => (await okt.hent(`${A.B}/sok?q=${encodeURIComponent('Hemmelig')}`)).tekst;
        sjekk('søket: et medlem treffer ikke punktene, møtelederen gjør', [(await sok(medlem)).includes(`/mote/${M}`), (await sok(leder)).includes(`/mote/${M}`)], [false, true]);
        // «Sist brukt» på en sang i søket (v1.85): et møte i dag med kjøreplanen som utkast røper ikke at sangen står der.
        const sang = await require('../src/repos/sanger').opprett(A.tenantId, { tittel: 'Hemmeligsalme' }, null);
        const iDagMote = await meetingsRepo.opprett(A.tenantId, { dato: require('../src/helpers').iDag(), tid: '00:01', tittel: 'I dag', notat: '' });
        await meetingsRepo.leggTilPunkt(A.tenantId, iDagMote, { tittel: 'Hemmeligsalme', type: 'sang', sangId: sang });
        await meetingsRepo.settPlanPublisert(A.tenantId, iDagMote, false);
        const sangSok = async (okt) => (await okt.hent(`${A.B}/sok?q=Hemmeligsalme`)).tekst;
        sjekk('søket: «sist brukt» på en sang regner ikke med et utkast for et medlem, men gjør det for møtelederen',
            [(await sangSok(medlem)).includes('Hemmeligsalme'), (await sangSok(medlem)).includes(`/mote/${iDagMote}"`), (await sangSok(leder)).includes(`/mote/${iDagMote}"`)], [true, false, true]);
        await pool.query('DELETE FROM meetings WHERE id = ? AND tenant_id = ?', [iDagMote, A.tenantId]);
        const data = JSON.parse((await leder.hent(`${A.B}/mote/${M}/styring/data`)).tekst);
        sjekk('kontrollrommet får vite at planen er utkast', data.planPublisert, false);
        // Lovsang (v1.106): ser utkastet overalt der en møteredigerer gjør det, men kan ikke publisere; uten modulen Sanger ikke.
        const lovsangSer = async () => {
            const side = (await lovsang.hent(`${A.B}/mote/${M}`)).tekst;
            const k = liveKlient(wsBasis, A.lovsang, M);
            klienter.push(k);
            await k.apen;
            await ventPaa(() => k.siste());
            const svar = [side.includes(HEMMELIG), side.includes(HEMMELIG_OVELSE), (await lovsang.hent(`${A.B}/mote/${M}/stand`)).tekst.includes(HEMMELIG),
                !!k.siste() && k.siste().kjoreplan.length === 1, (await feed(A.lovsang)).includes(HEMMELIG), (await sok(lovsang)).includes(`/mote/${M}`)];
            k.ws.terminate();
            return svar;
        };
        sjekk('Lovsang ser utkastet: møtesiden (også øvelsen), notestativet, live, kalenderen og søket', await lovsangSer(), [true, true, true, true, true, true]);
        sjekk('...men får ikke «Publiser»', (await lovsang.hent(`${A.B}/mote/${M}`)).tekst.includes('/publiser"'), false);
        await tenantsRepo.settModulerAv(A.tenantId, 'master', ['sanger']);
        sjekk('...uten modulen Sanger: ingenting av det', await lovsangSer(), [false, false, false, false, false, false]);
        await tenantsRepo.settModulerAv(A.tenantId, 'master', []);
        const liveLov = liveKlient(wsBasis, A.lovsang, M);
        klienter.push(liveLov);
        await liveLov.apen;
        await ventPaa(() => liveLov.siste() && liveLov.siste().kjoreplan.length === 1);
        await usersRepo.settEkstraTilganger(A.tenantId, A.lovsang, []);
        const mistet = await ventPaa(() => liveLov.siste() && liveLov.siste().planSkjult === true);
        sjekk('...og Lovsang tatt bort mens live er åpen: planen forsvinner uten å laste siden på nytt', mistet, true);
        sjekk('...og møtesiden ved neste forespørsel', (await lovsang.hent(`${A.B}/mote/${M}`)).tekst.includes(HEMMELIG), false);
        await usersRepo.settEkstraTilganger(A.tenantId, A.lovsang, ['lovsang']);

        await leder.post(`${A.B}/mote/${M}/oppdater-punkt`, { csrf: csrfLeder, punktId: punkt, tittel: HEMMELIG, type: 'annet', punktNotat: 'Husk @Mona Medlem' });
        const omtaler = async () => (await pool.query("SELECT COUNT(*) AS n FROM varsler WHERE user_id = ? AND type = 'omtale'", [A.medlem]))[0][0].n;
        sjekk('en omtale i et punkt mens planen er utkast, varsler ikke', await omtaler(), 0);

        overskrift('Publisere');
        await medlem.post(`${A.B}/mote/${M}/publiser`, { csrf: medlemCsrf, publisert: '1' });
        sjekk('et medlem kan ikke publisere', await publisert(), 0);
        r = await leder.post(`${A.B}/mote/${M}/publiser`, { csrf: csrfLeder, publisert: '1', tilbake: 'mote' });
        await leder.post(`${A.B}/mote/${M}/publiser`, { csrf: csrfLeder, publisert: '1' });
        sjekk('møtelederen publiserer (fra møtesiden, og tilbake dit)', [await publisert(), (r.sted || '').endsWith(`/mote/${M}`)], [1, true]);
        sjekk('varsel til bemanningen, én gang (også ved dobbeltklikk), ikke til den som publiserte eller andre',
            [await varsler(A.medlem), await varsler(A.leder), await varsler(A.annen), await logg('mote.planPublisert')], [1, 0, 0, 1]);
        const [[varsel]] = await pool.query("SELECT lenke, verdier FROM varsler WHERE user_id = ? AND nokkel = 'varseltekst.planPublisert'", [A.medlem]);
        sjekk('...med lenke til møtet og møtets navn', [varsel.lenke, JSON.parse(varsel.verdier).mote.tittel], [`${A.B}/mote/${M}`, 'Julecountry']);
        const fikkPlan = await ventPaa(() => liveM.siste() && liveM.siste().kjoreplan.length === 1);
        sjekk('den som står i live-visningen, får planen med én gang', fikkPlan, true);
        r = await medlem.hent(`${A.B}/mote/${M}`);
        sjekk('publisert: medlemmet ser punktene, øvelsens også, på møtesiden, i kalenderen og i søket',
            [r.tekst.includes(HEMMELIG), r.tekst.includes(HEMMELIG_OVELSE), r.tekst.includes(nb['utkast.ikkePublisert']), (await feed(A.medlem)).includes(HEMMELIG), (await sok(medlem)).includes(`/mote/${M}`)],
            [true, true, false, true, true]);
        await pool.query('UPDATE kjoreplan_items SET varighet_min = 35 WHERE id = ?', [punkt]);
        sjekk('...og kalenderoppføringen varer nå så lenge kjøreplanen sier (35 min), ikke den faste lengden (v1.89)',
            [moteLengde(await feed(A.medlem)), moteLengde(await feed(A.leder))], [35, 35]);
        r = await medlem.post(`${A.B}/mote/${M}/notat`, { csrf: medlemCsrf, punktId: punkt, notat: 'mitt' });
        sjekk('...og kan skrive sitt eget notat på et punkt', r.status, 302);
        sjekk('redigeringssiden: «Gjør til utkast» når planen er publisert', (await leder.hent(`${A.B}/mote/${M}/rediger`)).tekst.includes(nb['utkast.tilUtkast']), true);

        overskrift('Rollen og statusen i en åpen live-visning (v1.83.1)');
        await admin.post(`${A.B}/mote/${M}/publiser`, { csrf: csrfAdmin, publisert: '0' });
        await ventPaa(() => liveM.siste() && liveM.siste().planSkjult === true);
        await pool.query("UPDATE users SET rolle = 'moteleder' WHERE id = ?", [A.medlem]);
        const ser = await ventPaa(() => liveM.siste() && !liveM.siste().planSkjult && liveM.siste().kjoreplan.length === 1);
        await pool.query("UPDATE users SET rolle = 'member' WHERE id = ?", [A.medlem]);
        const serIkke = await ventPaa(() => liveM.siste() && liveM.siste().planSkjult === true);
        sjekk('blir medlemmet møteleder, ser det utkastet uten å laste siden på nytt, og omvendt', [ser, serIkke], [true, true]);
        const lukket = new Promise((r) => liveM.ws.on('close', (kode) => r(kode)));
        await pool.query("UPDATE users SET status = 'disabled' WHERE id = ?", [A.medlem]);
        const kode = await Promise.race([lukket, vent(3000).then(() => 'tidsavbrudd')]);
        const igjen = liveKlient(wsBasis, A.medlem, M);
        klienter.push(igjen);
        sjekk('deaktivert: koblet fra (4001), og kommer ikke inn igjen med det samme tokenet', [kode, await igjen.apen], [4001, false]);
    } finally {
        for (const k of klienter) { try { k.ws.terminate(); } catch (e) { /* lukket */ } }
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
