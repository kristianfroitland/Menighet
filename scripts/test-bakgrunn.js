/**
 * Bakgrunnsjobbene og modulene som bare var prøvd for hånd (v1.74): påminnelsene på e-post (også med øvelsen
 * før møtet), kalenderimporten mot en ekte kalenderfil, og tofaktor (TOTP og reservekodene).
 *
 * Ingen server: jobbene kalles rett, slik timesjobben i server.js gjør. E-posten går til et falskt smtp2go-API
 * i denne prosessen (`config.epost` pekes dit før noe sendes, så en ekte nøkkel i .env aldri brukes), og
 * kalenderen hentes fra en lokal HTTP-server (`tillatPrivat`, som bare testene sender).
 *
 * Organisasjonen heter `zz-bkg-…` og adressene `@zz-bkg.test`; det er dem ryddingen sletter. Jobbene som kjøres,
 * gjelder bare testens organisasjon (`kjorForTenant`, `synkroniserTenant`), så ingenting her kan røre andres data.
 *
 *   npm run test-bakgrunn
 */
require('dotenv').config();
const http = require('http');
const crypto = require('crypto');
const { pool } = require('../src/db');
const { config } = require('../src/config');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const meetingsRepo = require('../src/repos/meetings');
const staffingRepo = require('../src/repos/staffingRoles');
const punktRoller = require('../src/repos/punktRoller');
const kalenderRepo = require('../src/repos/kalender');
const paaminnelser = require('../src/paaminnelser');
const kalenderimport = require('../src/kalenderimport');
const totp = require('../src/totp');
const tofaktor = require('../src/tofaktor');
const { formaterDato } = require('../src/helpers');
const { lagOversetter } = require('../src/i18n');
const nb = require('../locales/nb.json');
const en = require('../locales/en.json');
const { lagTeller } = require('./testhjelp');

const PREFIKS = 'zz-bkg-';
const DOMENE = 'zz-bkg.test';
const teller = lagTeller();
const { sjekk, overskrift, feil, oppsummer } = {
    sjekk: teller.sjekk.bind(teller), overskrift: teller.overskrift, feil: teller.feil, oppsummer: teller.oppsummer,
};

async function ryddBort() {
    const [rader] = await pool.query('SELECT id FROM tenants WHERE slug LIKE ?', [PREFIKS + '%']);
    for (const r of rader) {
        await pool.query('DELETE FROM feillogg WHERE siste_tenant_id = ?', [r.id]);
        await pool.query('DELETE FROM tenants WHERE id = ?', [r.id]);
    }
    const [kontoer] = await pool.query('SELECT id FROM kontoer WHERE epost LIKE ?', [`%@${DOMENE}`]);
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
    return rader.length;
}

/** Et lite falskt smtp2go-API. `feiler` = svarer 200 med failed: 1, slik det ekte gjør. */
function lagEpostStub() {
    const stub = { meldinger: [], feiler: false };
    stub.server = http.createServer((req, res) => {
        let kropp = '';
        req.on('data', (d) => { kropp += d; });
        req.on('end', () => {
            res.setHeader('Content-Type', 'application/json');
            if (stub.feiler) return res.end(JSON.stringify({ data: { succeeded: 0, failed: 1 } }));
            stub.meldinger.push(JSON.parse(kropp));
            res.end(JSON.stringify({ data: { succeeded: 1, failed: 0 } }));
        });
    });
    return new Promise((ok) => stub.server.listen(0, '127.0.0.1', () => {
        stub.url = `http://127.0.0.1:${stub.server.address().port}/v3/email/send`;
        ok(stub);
    }));
}

/** Serverer `kalender.tekst` (og `kalender.status`) på en lokal adresse. */
function lagKalenderServer() {
    const kalender = { tekst: '', status: 200, forsinkelse: 0 };
    kalender.server = http.createServer((req, res) => {
        setTimeout(() => {
            res.statusCode = kalender.status;
            res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
            res.end(kalender.tekst);
        }, kalender.forsinkelse);
    });
    return new Promise((ok) => kalender.server.listen(0, '127.0.0.1', () => {
        kalender.url = `http://127.0.0.1:${kalender.server.address().port}/kalender.ics`;
        ok(kalender);
    }));
}

function leggTilDager(dato, dager) {
    const d = new Date(`${dato}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + dager);
    return d.toISOString().slice(0, 10);
}

/** Klokkeslettet i Oslo for et UTC-tidspunkt, slik importen skal regne det. */
function osloTid(utc) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', hour: '2-digit', minute: '2-digit', hour12: false }).format(utc);
}

async function main() {
    const ryddet = await ryddBort();
    if (ryddet) console.log(`(ryddet bort ${ryddet} gammel testorganisasjon(er))`);

    const stub = await lagEpostStub();
    const kalender = await lagKalenderServer();
    // Før noe sendes: all e-post i denne prosessen går til det falske API-et.
    config.epost.apiUrl = stub.url;
    config.epost.apiNokkel = 'test-nokkel';
    config.epost.fra = `showflow@${DOMENE}`;
    config.baseUrlOverride = `https://app.${DOMENE}`;

    const slug = `${PREFIKS}${crypto.randomBytes(4).toString('hex')}`;
    const tenantId = await tenantsRepo.opprett({ slug, navn: 'Zz Bakgrunn', kalenderDomene: DOMENE, opprettetAv: null });
    await pool.query('UPDATE tenant_settings SET paaminnelse_dager = 3 WHERE tenant_id = ?', [tenantId]);
    await staffingRepo.opprett(tenantId, 'Lyd', null, false);
    await staffingRepo.opprett(tenantId, 'Vert', null, false);
    const [[{ id: lyd }]] = await pool.query("SELECT id FROM staffing_roles WHERE tenant_id = ? AND navn = 'Lyd'", [tenantId]);
    const [[{ id: vert }]] = await pool.query("SELECT id FROM staffing_roles WHERE tenant_id = ? AND navn = 'Vert'", [tenantId]);

    const person = async (navn, sprak) => {
        const { id } = await usersRepo.opprettInvitasjon(tenantId, { navn, epost: `${navn.toLowerCase()}@${DOMENE}`, rolle: 'member' });
        await pool.query("UPDATE users SET status = 'active', sprak = ? WHERE id = ?", [sprak, id]);
        return id;
    };
    const lars = await person('Lars', 'nb');
    const vera = await person('Vera', 'nb');
    const eve = await person('Eve', 'en');

    const [[{ idag }]] = await pool.query("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS idag");
    const dag = (n) => leggTilDager(idag, n);
    const mote = async (tittel, dato, tildelinger) => {
        const id = await meetingsRepo.opprett(tenantId, { dato, tid: '11:00', tittel, notat: '' });
        for (const [roleId, userId, svar] of tildelinger) {
            await pool.query('INSERT INTO tildelinger (meeting_id, role_id, user_id, svar) VALUES (?, ?, ?, ?)', [id, roleId, userId, svar || 'bekreftet']);
        }
        return id;
    };
    const ovelse = async (moteId, dato, rolleIder) => {
        await meetingsRepo.settOvelse(tenantId, moteId, { dato, tid: '18:00' });
        if (rolleIder === null) return; // en øvelse uten punkter
        await meetingsRepo.leggTilPunkt(tenantId, moteId, { tittel: 'Lydsjekk', type: 'annet', varighetMin: 30, erOvelse: true });
        const [[{ id }]] = await pool.query('SELECT MAX(id) AS id FROM kjoreplan_items WHERE meeting_id = ?', [moteId]);
        await punktRoller.sett(id, rolleIder, [lyd, vert]);
    };
    const sendteFor = async (moteId) => (await pool.query(
        'SELECT user_id FROM sendte_paaminnelser WHERE meeting_id = ? ORDER BY user_id', [moteId]))[0].map((r) => r.user_id);
    const epostTil = (navn, tittel) => stub.meldinger.find((m) => m.to[0].includes(`${navn.toLowerCase()}@`) && m.subject.includes(tittel));
    const ovelseNb = nb['epost.paOvelse'].split('{tidspunkt}')[0];
    const ovelseEn = en['epost.paOvelse'].split('{tidspunkt}')[0];

    overskrift('Påminnelser på e-post');
    const naer = await mote('Nær', dag(2), [[lyd, lars], [vert, vera]]);
    const langt = await mote('Langt unna', dag(10), [[lyd, lars]]);
    const medOvelse = await mote('Med øvelse', dag(5), [[lyd, lars], [vert, vera], [lyd, eve]]);
    await ovelse(medOvelse, dag(2), [lyd]);
    const ovelseForbi = await mote('Øvelsen er forbi', dag(2), [[lyd, lars]]);
    await ovelse(ovelseForbi, dag(-1), [lyd]);
    const forAlle = await mote('Øvelse for alle', dag(5), [[vert, vera]]);
    await ovelse(forAlle, dag(1), []);
    const tomOvelse = await mote('Øvelse uten punkter', dag(5), [[vert, vera]]);
    await ovelse(tomOvelse, dag(1), null);
    const avslatt = await mote('Avslått', dag(2), [[lyd, lars, 'avslatt']]);

    let sendt = await paaminnelser.kjorForTenant(tenantId);
    sjekk('første kjøring sender til alle som er innenfor fristen', sendt, 7);
    sjekk('møtet om to dager: begge får påminnelse', await sendteFor(naer), [lars, vera].sort((a, b) => a - b));
    sjekk('møtet om ti dager: ingen ennå', await sendteFor(langt), []);
    sjekk('møtet om fem dager med øvelse om to: de øvelsen gjelder, får den nå, men ikke verten',
        await sendteFor(medOvelse), [lars, eve].sort((a, b) => a - b));
    sjekk('...en øvelse uten roller gjelder alle', await sendteFor(forAlle), [vera]);
    sjekk('...og en øvelse uten punkter også', await sendteFor(tomOvelse), [vera]);
    sjekk('den som har sagt nei, får ingen påminnelse', await sendteFor(avslatt), []);

    const tidspunktNb = `${formaterDato(dag(2), lagOversetter('nb'))} kl. 18:00`;
    const tilLars = epostTil('Lars', 'Med øvelse');
    sjekk('e-posten nevner øvelsen med dato og klokkeslett, i teksten og i HTML-en',
        [!!tilLars, tilLars && tilLars.text_body.includes(`${ovelseNb}${tidspunktNb}`), tilLars && tilLars.html_body.includes(`<strong>${tidspunktNb}</strong>`)],
        [true, true, true]);
    const tilEve = epostTil('Eve', 'Med øvelse');
    const tidspunktEn = `${formaterDato(dag(2), lagOversetter('en'))} at 18:00`;
    sjekk('...på mottakerens språk, også datoen og klokkeslettet',
        [!!tilEve, tilEve && tilEve.text_body.includes(`${ovelseEn}${tidspunktEn}`), tilEve && tilEve.text_body.includes(ovelseNb)], [true, true, false]);
    sjekk('...og ikke når møtet ikke har noen øvelse, eller den er forbi',
        [epostTil('Lars', 'Nær').text_body.includes(ovelseNb), epostTil('Lars', 'Øvelsen er forbi').text_body.includes(ovelseNb)], [false, false]);
    const tilLarsNaer = epostTil('Lars', 'Nær');
    sjekk('påminnelsen har rollen, møtet og en lenke til møtet på organisasjonens adresse',
        [tilLarsNaer.text_body.includes('Lyd'), tilLarsNaer.text_body.includes(`https://app.${DOMENE}/t/${slug}/mote/${naer}`), tilLarsNaer.sender.includes(`showflow@${DOMENE}`)],
        [true, true, true]);

    sendt = await paaminnelser.kjorForTenant(tenantId);
    sjekk('neste kjøring sender ingenting på nytt', [sendt, stub.meldinger.length], [0, 7]);

    await pool.query('UPDATE meetings SET dato = ? WHERE id = ?', [dag(3), medOvelse]);
    sendt = await paaminnelser.kjorForTenant(tenantId);
    const tilVera = epostTil('Vera', 'Med øvelse');
    sjekk('når selve møtet er innenfor fristen, får verten påminnelsen, uten øvelsen',
        [sendt, await sendteFor(medOvelse), tilVera && tilVera.text_body.includes(ovelseNb)], [1, [lars, vera, eve].sort((a, b) => a - b), false]);

    const utenEpost = await mote('Uten e-post', dag(1), [[lyd, lars]]);
    config.epost.apiNokkel = '';
    sendt = await paaminnelser.kjorForTenant(tenantId);
    sjekk('uten e-post står jobben stille, og ingen påminnelse brukes opp', [sendt, await sendteFor(utenEpost)], [0, []]);
    config.epost.apiNokkel = 'test-nokkel';
    stub.feiler = true;
    sendt = await paaminnelser.kjorForTenant(tenantId);
    sjekk('når smtp2go svarer «failed», telles den ikke som sendt, men merkes (ingen e-post hver time)', [sendt, await sendteFor(utenEpost)], [0, [lars]]);
    stub.feiler = false;

    const utenModul = await mote('Uten bemanning', dag(1), [[lyd, lars]]);
    await pool.query("INSERT INTO tenant_moduler_av (tenant_id, modul, niva) VALUES (?, 'bemanning', 'master')", [tenantId]);
    sendt = await paaminnelser.kjorForTenant(tenantId);
    sjekk('uten modulen Bemanning sendes ingen påminnelser', [sendt, await sendteFor(utenModul)], [0, []]);
    await pool.query('DELETE FROM tenant_moduler_av WHERE tenant_id = ?', [tenantId]);
    await pool.query('UPDATE tenant_settings SET paaminnelse_dager = 0 WHERE tenant_id = ?', [tenantId]);
    const [[{ medPaa }]] = await pool.query(
        `SELECT COUNT(*) AS medPaa FROM tenant_settings ts JOIN tenants t ON t.id = ts.tenant_id
          WHERE ts.tenant_id = ? AND t.status = 'active' AND ts.paaminnelse_dager > 0`, [tenantId]);
    sjekk('«ikke send» tar organisasjonen ut av timesjobben', medPaa, 0);
    await pool.query('UPDATE tenant_settings SET paaminnelse_dager = 3 WHERE tenant_id = ?', [tenantId]);

    overskrift('Kalenderimporten mot en ekte kalenderfil');
    const utcDato = dag(30);
    const utcStart = new Date(`${utcDato}T10:00:00Z`);
    const ics = (hendelser) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//zz//test//NO', ...hendelser, 'END:VCALENDAR'].join('\r\n');
    const enkel = (tittel, tid) => [
        'BEGIN:VEVENT', `UID:enkel@${DOMENE}`, `DTSTART;TZID=Europe/Oslo:${dag(7).replace(/-/g, '')}T${tid}00`,
        `DTEND;TZID=Europe/Oslo:${dag(7).replace(/-/g, '')}T130000`, `SUMMARY:${tittel}`, 'END:VEVENT'];
    const fast = [
        'BEGIN:VEVENT', `UID:fast@${DOMENE}`, `DTSTART;TZID=Europe/Oslo:${dag(14).replace(/-/g, '')}T190000`,
        'RRULE:FREQ=WEEKLY;COUNT=3', `EXDATE;TZID=Europe/Oslo:${dag(21).replace(/-/g, '')}T190000`, 'SUMMARY:Bønnemøte', 'END:VEVENT'];
    const utc = ['BEGIN:VEVENT', `UID:utc@${DOMENE}`, `DTSTART:${utcDato.replace(/-/g, '')}T100000Z`, 'SUMMARY:Konsert', 'END:VEVENT'];
    kalender.tekst = ics([...enkel('Gudstjeneste', '1100'), ...fast, ...utc]);
    await kalenderRepo.lagreFeed(tenantId, { url: kalender.url, aktivert: true });
    const synk = () => kalenderimport.synkroniserTenant(tenantId, { hentValg: { tillatPrivat: true } });

    let svar = await synk();
    const forslag = () => kalenderRepo.hentForslag(tenantId).then((r) => r.map((f) => [f.tittel, f.dato, String(f.tid).slice(0, 5)]));
    sjekk('hendelsene blir forslag: enkelt, gjentakende uten den strøkne datoen, og UTC-tid i norsk tid',
        [svar.nyeForslag, await forslag()],
        [4, [['Gudstjeneste', dag(7), '11:00'], ['Bønnemøte', dag(14), '19:00'], ['Bønnemøte', dag(28), '19:00'], ['Konsert', utcDato, osloTid(utcStart)]]]);
    svar = await synk();
    sjekk('en ny synk lager ingen nye forslag', [svar.nyeForslag, (await forslag()).length], [0, 4]);

    const alleForslag = await kalenderRepo.hentForslag(tenantId);
    const gudstjeneste = await kalenderRepo.godta(tenantId, alleForslag.find((f) => f.tittel === 'Gudstjeneste'));
    await kalenderRepo.avvis(tenantId, alleForslag.find((f) => f.tittel === 'Konsert').id);
    kalender.tekst = ics([...enkel('Gudstjeneste med dåp', '1200'), ...fast, ...utc]);
    svar = await synk();
    let godtatt = await meetingsRepo.finn(tenantId, gudstjeneste);
    sjekk('et godtatt møte følger kalenderen: ny tittel og nytt klokkeslett', [svar.oppdaterteMoter, godtatt.tittel, godtatt.tid], [1, 'Gudstjeneste med dåp', '12:00']);
    sjekk('...og et avvist forslag kommer ikke tilbake', (await forslag()).map((f) => f[0]), ['Bønnemøte', 'Bønnemøte']);

    await meetingsRepo.oppdaterDetaljer(tenantId, gudstjeneste, { dato: dag(7), tid: '12:00', tittel: 'Lokal tittel', notat: '' });
    await synk();
    godtatt = await meetingsRepo.finn(tenantId, gudstjeneste);
    sjekk('det noen har endret i appen, står til kalenderen selv endres', godtatt.tittel, 'Lokal tittel');

    kalender.tekst = ics([...fast]);
    svar = await synk();
    godtatt = await meetingsRepo.finn(tenantId, gudstjeneste);
    sjekk('fjernes hendelsen fra kalenderen, blir møtet merket avlyst (ikke slettet)', [svar.avlyste, !!godtatt, godtatt && godtatt.kalenderAvlyst], [1, true, true]);

    kalender.status = 500;
    svar = await synk();
    const feedNa = await kalenderRepo.hentFeed(tenantId);
    sjekk('en kalender som svarer 500, gir en feil som lagres, og ingenting slettes',
        [!!svar.feil, !!feedNa.siste_feil, (await forslag()).length], [true, true, 2]);
    kalender.status = 200;
    kalender.tekst = '<html>ikke en kalender</html>';
    svar = await synk();
    sjekk('...og en side som ikke er en kalenderfil, også', [!!svar.feil, (await forslag()).length], [true, 2]);
    kalender.tekst = ics([...fast]);
    kalender.forsinkelse = 300;
    const [forste, andre] = await Promise.all([synk(), synk()]);
    kalender.forsinkelse = 0;
    sjekk('to synker samtidig: den andre hoppes over', [!!forste.feil, andre.pagar], [false, true]);
    sjekk('...og den vellykkede nullstiller feilen', (await kalenderRepo.hentFeed(tenantId)).siste_feil, null);
    const uten = await kalenderimport.synkroniserTenant(tenantId);
    sjekk('uten testens unntak når importen ikke en intern adresse', !!uten.feil, true);

    overskrift('Tofaktor: koder og reservekoder');
    // RFC 6238, vedlegg B (SHA-1): nøkkelen «12345678901234567890», 8 sifre gir 94287082 og 07081804; appene bruker de 6 siste.
    const rfc = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    sjekk('kodene er de samme som i RFC 6238', [totp.kodeFor(rfc, Math.floor(59 / 30)), totp.kodeFor(rfc, Math.floor(1111111109 / 30))], ['287082', '081804']);
    sjekk('koden godtas i sitt eget vindu og ett vindu på hver side, ikke to',
        [totp.verifiser(rfc, '287082', 59000), totp.verifiser(rfc, '287082', 59000 + 30000), totp.verifiser(rfc, '287082', 59000 + 60000)],
        [true, true, false]);
    sjekk('mellomrom godtas, men ikke bokstaver, for få sifre eller en tom hemmelighet',
        [totp.verifiser(rfc, '287 082', 59000), totp.verifiser(rfc, '28708a', 59000), totp.verifiser(rfc, '28708', 59000), totp.verifiser('', '287082', 59000)],
        [true, false, false, false]);
    const hemmelighet = totp.lagHemmelighet();
    const koder = totp.lagReservekoder(3);
    const rad = { totp_aktivert: true, totp_hemmelighet: tofaktor.krypterHemmelighet(hemmelighet), totp_reservekoder: tofaktor.hashReservekoder(koder) };
    sjekk('hemmeligheten lagres kryptert, og kan leses tilbake', [rad.totp_hemmelighet.includes(hemmelighet), tofaktor.hemmelighetFor(rad)], [false, hemmelighet]);
    const naKode = totp.kodeFor(hemmelighet, Math.floor(Date.now() / 1000 / totp.STEG_SEKUNDER));
    sjekk('koden fra appen godtas', (await tofaktor.sjekkKode(rad, naKode)).ok, true);
    const brukt = await tofaktor.sjekkKode(rad, koder[1].toLowerCase());
    sjekk('en reservekode godtas (uansett store/små bokstaver), og fjernes fra lista', [brukt.ok, brukt.viaReservekode, brukt.antallIgjen], [true, true, 2]);
    const etterpa = { ...rad, totp_reservekoder: brukt.nyeReservekoder };
    sjekk('...og virker ikke en gang til, men de andre gjør det',
        [(await tofaktor.sjekkKode(etterpa, koder[1])).ok, (await tofaktor.sjekkKode(etterpa, koder[0])).ok], [false, true]);
    sjekk('en feil kode og en tom verdi avvises', [(await tofaktor.sjekkKode(rad, '000000')).ok, (await tofaktor.sjekkKode(rad, '')).ok], [naKode === '000000', false]);
    sjekk('uten aktivert tofaktor har kontoen ikke tofaktor', [tofaktor.harTofaktor(rad), tofaktor.harTofaktor({ ...rad, totp_aktivert: false })], [true, false]);

    stub.server.close();
    kalender.server.close();
}

main()
    .catch((e) => feil(`uventet feil: ${e.stack || e.message}`))
    .finally(async () => {
        try {
            const n = await ryddBort();
            console.log(`\n(ryddet bort ${n} testorganisasjon(er))`);
        } catch (e) {
            feil(`ryddingen feilet: ${e.message}`);
        }
        await pool.end();
        process.exit(oppsummer());
    });
