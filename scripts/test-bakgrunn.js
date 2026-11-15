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

    // ---------------------------------------------------------------
    overskrift('Webhooks: levering, signatur, nye forsøk og stopp (v1.91)');
    // ---------------------------------------------------------------
    // Mottakeren er en lokal HTTP-server. Serveren sender aldri dit (interne adresser er stengt); testen kjører køen
    // selv med `tillatPrivat` og `bare` (bare testens egne webhooks), slik timesjobben kjører den uten.
    const webhooks = require('../src/webhooks');
    const intRepo = require('../src/repos/integrasjoner');
    const serierRepo = require('../src/repos/moteserier');
    const { lesMonster } = require('../src/moteserie');
    const mottak = { forespørsler: [], status: 200, forsinkelse: 0, omdiriger: null };
    mottak.server = http.createServer((req, res) => {
        let kropp = '';
        req.setEncoding('utf8');
        req.on('data', (d) => { kropp += d; });
        req.on('end', () => {
            mottak.forespørsler.push({ metode: req.method, sti: req.url, hoder: req.headers, kropp });
            setTimeout(() => {
                if (res.destroyed || res.writableEnded) return;
                if (mottak.omdiriger) {
                    res.writeHead(302, { Location: mottak.omdiriger });
                    return res.end();
                }
                res.statusCode = mottak.status;
                res.end('ok');
            }, mottak.forsinkelse);
        });
    });
    await new Promise((ok) => mottak.server.listen(0, '127.0.0.1', ok));
    const port = mottak.server.address().port;
    const hook = await intRepo.lagWebhook(tenantId, { navn: 'Mottak', url: `http://127.0.0.1:${port}/hook`, vert: `127.0.0.1:${port}`, hendelser: webhooks.HENDELSER });
    const kjorKo = (bare = [hook.id]) => webhooks.kjor({ bare, tillatPrivat: true });
    const rader = async (id = hook.id) => (await pool.query('SELECT * FROM webhook_leveringer WHERE webhook_id = ? ORDER BY id', [id]))[0];
    const siste = () => {
        const f = mottak.forespørsler[mottak.forespørsler.length - 1];
        return f ? { ...f, json: JSON.parse(f.kropp) } : null;
    };

    const wm = await meetingsRepo.opprett(tenantId, { dato: dag(10), tid: '11:00', tittel: 'Webhookmøte', notat: 'Informasjon' });
    await kjorKo();
    let f = siste();
    const [t, v1] = ((f && f.hoder['showflow-signatur']) || '').split(',').map((d) => d.split('=')[1]);
    const ventet = crypto.createHmac('sha256', hook.hemmelighet).update(`${t}.${f && f.kropp}`).digest('hex');
    sjekk('et nytt møte blir sendt som en POST med JSON, og signaturen stemmer med nøkkelen', [
        mottak.forespørsler.length, f.metode, f.sti, f.hoder['content-type'], f.hoder['user-agent'], f.hoder['showflow-hendelse'],
        f.hoder['showflow-levering'] === f.json.id, v1 === ventet, Math.abs(Date.now() / 1000 - Number(t)) < 60,
    ], [1, 'POST', '/hook', 'application/json', 'Showflow-Webhook/1.0', 'mote.opprettet', true, true, true]);
    sjekk('...med møtet og lenken til det', f.json.data.mote,
        { id: wm, dato: dag(10), tid: '11:00', tittel: 'Webhookmøte', avlyst: false, url: `https://app.${DOMENE}/t/${slug}/mote/${wm}` });
    sjekk('...og leveringen står som levert', (await rader()).map((r) => [r.status, r.http_status, r.forsok]), [['levert', 200, 1]]);

    await meetingsRepo.settTildelinger(tenantId, wm, [{ roleId: lyd, userId: lars }]);
    await kjorKo();
    f = siste();
    sjekk('bemanningen: hvem som ble satt på', [f.json.type, f.json.data.lagtTil, f.json.data.fjernet],
        ['bemanning.endret', [{ rolle: { id: lyd, navn: 'Lyd' }, person: { id: lars, navn: 'Lars' } }], []]);
    await meetingsRepo.settSvar(tenantId, wm, lars, lyd, 'bekreftet', 'Gleder meg');
    await kjorKo();
    f = siste();
    sjekk('et svar: med svaret, uten merknaden', [f.json.type, f.json.data.svar, f.json.data.rolle.navn, f.kropp.includes('Gleder meg')], ['bemanning.svar', 'bekreftet', 'Lyd', false]);
    await meetingsRepo.settTildelinger(tenantId, wm, []);
    await kjorKo();
    sjekk('...og hvem som ble tatt av', [siste().json.data.lagtTil, siste().json.data.fjernet],
        [[], [{ rolle: { id: lyd, navn: 'Lyd' }, person: { id: lars, navn: 'Lars' } }]]);
    const forPlan = mottak.forespørsler.length;
    await meetingsRepo.settPlanPublisert(tenantId, wm, false);
    await meetingsRepo.settPlanPublisert(tenantId, wm, true);
    await meetingsRepo.settPlanPublisert(tenantId, wm, true);
    await kjorKo();
    sjekk('kjøreplanen: bare publiseringen, én gang', mottak.forespørsler.slice(forPlan).map((x) => JSON.parse(x.kropp).type), ['plan.publisert']);
    await meetingsRepo.oppdaterDetaljer(tenantId, wm, { dato: dag(11), tid: '12:00', tittel: 'Flyttet møte', notat: '' });
    await kjorKo();
    sjekk('endret: møtet slik det er nå', [siste().json.type, siste().json.data.mote.dato, siste().json.data.mote.tittel], ['mote.endret', dag(11), 'Flyttet møte']);
    await meetingsRepo.slett(tenantId, wm);
    await kjorKo();
    sjekk('slettet: møtet slik det var', [siste().json.type, siste().json.data.mote.id, siste().json.data.mote.tittel], ['mote.slettet', wm, 'Flyttet møte']);

    // Faste møter og kalenderen lager og endrer møter med sin egen SQL; de er koblet inn for seg.
    const forSerie = mottak.forespørsler.length;
    const { serie } = lesMonster({ gjentas: 'uke1', startDato: dag(2), sluttDato: dag(16) });
    const serieId = await serierRepo.opprett(tenantId, { ...serie, tittel: 'Ukesmøte', tid: '19:00', notat: '' }, null);
    const nye = await serierRepo.fyllFram(tenantId, serieId);
    for (let i = 0; i < nye.length + 1; i++) await kjorKo();
    const serieH = mottak.forespørsler.slice(forSerie).map((x) => JSON.parse(x.kropp));
    sjekk('faste møter: én hendelse per nytt møte, med kilden', [nye.length >= 2, serieH.length, serieH.every((h) => h.type === 'mote.opprettet' && h.data.kilde === 'serie')],
        [true, nye.length, true]);
    const forEndring = mottak.forespørsler.length;
    await serierRepo.oppdater(tenantId, serieId, { tittel: 'Nytt navn', tid: '19:00', notat: '', sluttDato: dag(16), kjoreplanMalId: null });
    for (let i = 0; i < nye.length + 1; i++) await kjorKo();
    const endringH = mottak.forespørsler.slice(forEndring).map((x) => JSON.parse(x.kropp));
    sjekk('...endre hele serien: én «endret» per møte som fikk ny tittel', [endringH.length, endringH.every((h) => h.type === 'mote.endret' && h.data.mote.tittel === 'Nytt navn')],
        [nye.length, true]);
    const forStopp = mottak.forespørsler.length;
    await serierRepo.stopp(tenantId, serieId);
    for (let i = 0; i < nye.length + 1; i++) await kjorKo();
    const stoppH = mottak.forespørsler.slice(forStopp).map((x) => JSON.parse(x.kropp));
    sjekk('...stopp: én «slettet» per møte som forsvant', [stoppH.length, stoppH.every((h) => h.type === 'mote.slettet' && h.data.kilde === 'serie')], [nye.length, true]);

    const forKalender = mottak.forespørsler.length;
    await kalenderRepo.registrerForekomst(tenantId, { nokkel: `webhook@${DOMENE}`, tittel: 'Fra kalenderen', dato: dag(40), tid: '10:00' });
    const whForslag = (await kalenderRepo.hentForslag(tenantId)).find((x) => x.ekstern_nokkel === `webhook@${DOMENE}`);
    const kalMote = await kalenderRepo.godta(tenantId, whForslag);
    await kalenderRepo.registrerForekomst(tenantId, { nokkel: `webhook@${DOMENE}`, tittel: 'Nytt i kalenderen', dato: dag(40), tid: '10:00' });
    await kalenderRepo.registrerForekomst(tenantId, { nokkel: `webhook@${DOMENE}`, tittel: 'Nytt i kalenderen', dato: dag(40), tid: '10:00' });
    for (let i = 0; i < 3; i++) await kjorKo();
    const kalH = mottak.forespørsler.slice(forKalender).map((x) => JSON.parse(x.kropp)).filter((h) => h.data.mote.id === kalMote);
    sjekk('kalenderen: godtatt, så endret der (bare når noe faktisk er endret)', kalH.map((h) => [h.type, h.data.kilde, h.data.mote.tittel]),
        [['mote.opprettet', 'kalender', 'Fra kalenderen'], ['mote.endret', 'kalender', 'Nytt i kalenderen']]);
    const forBorte = mottak.forespørsler.length;
    await kalenderRepo.markerBortfalte(tenantId, [`annet@${DOMENE}`]);
    for (let i = 0; i < 10; i++) await kjorKo();
    const borte = mottak.forespørsler.slice(forBorte).map((x) => JSON.parse(x.kropp)).find((h) => h.data.mote.id === kalMote);
    sjekk('...borte fra kalenderen: «endret» med avlyst', borte && [borte.type, borte.data.mote.avlyst], ['mote.endret', true]);

    // Feil, nye forsøk og stopp.
    mottak.status = 500;
    const feilMote = await meetingsRepo.opprett(tenantId, { dato: dag(12), tid: '11:00', tittel: 'Feiler', notat: '' });
    await kjorKo();
    const [[forsok1]] = await pool.query(
        `SELECT status, forsok, http_status, feilkode, TIMESTAMPDIFF(SECOND, NOW(), neste_forsok) AS om FROM webhook_leveringer
          WHERE webhook_id = ? ORDER BY id DESC LIMIT 1`, [hook.id]);
    sjekk('mottakeren svarer 500: et nytt forsøk om et minutt, og webhooken er fortsatt på',
        [forsok1.status, forsok1.forsok, forsok1.http_status, forsok1.feilkode, forsok1.om > 45 && forsok1.om <= 60,
            (await pool.query('SELECT aktiv, feil_pa_rad FROM webhooks WHERE id = ?', [hook.id]))[0][0]],
        ['venter', 1, 500, 'status', true, { aktiv: 1, feil_pa_rad: 0 }]);
    await pool.query("UPDATE webhook_leveringer SET forsok = ?, neste_forsok = NOW() WHERE webhook_id = ? AND status = 'venter'", [webhooks.VENT_MIN.length, hook.id]);
    await kjorKo();
    sjekk('...etter siste forsøk: feilet, og én feil på rad', [(await rader()).pop().status, (await pool.query('SELECT feil_pa_rad FROM webhooks WHERE id = ?', [hook.id]))[0][0].feil_pa_rad],
        ['feilet', 1]);
    mottak.status = 200;
    await meetingsRepo.opprett(tenantId, { dato: dag(13), tid: '10:00', tittel: 'Kom fram', notat: '' });
    await kjorKo();
    sjekk('...en levering som kommer fram, nullstiller telleren', (await pool.query('SELECT feil_pa_rad FROM webhooks WHERE id = ?', [hook.id]))[0][0].feil_pa_rad, 0);
    mottak.status = 500;
    for (let i = 0; i < webhooks.STOPP_ETTER; i++) await meetingsRepo.opprett(tenantId, { dato: dag(13), tid: '11:00', tittel: `Feiler ${i}`, notat: '' });
    await pool.query("UPDATE webhook_leveringer SET forsok = ?, neste_forsok = NOW() WHERE webhook_id = ? AND status = 'venter'", [webhooks.VENT_MIN.length, hook.id]);
    for (let i = 0; i < webhooks.STOPP_ETTER; i++) await kjorKo();
    const stoppet = (await pool.query('SELECT aktiv, stoppet_grunn, feil_pa_rad FROM webhooks WHERE id = ?', [hook.id]))[0][0];
    sjekk(`${webhooks.STOPP_ETTER} feil på rad: webhooken stoppes`, stoppet, { aktiv: 0, stoppet_grunn: 'feil', feil_pa_rad: webhooks.STOPP_ETTER });
    const forStoppet = (await rader()).length;
    await meetingsRepo.opprett(tenantId, { dato: dag(14), tid: '11:00', tittel: 'Etter stopp', notat: '' });
    sjekk('...og får ingenting nytt i køen', (await rader()).length, forStoppet);
    mottak.status = 200;
    await intRepo.settAktiv(tenantId, hook.id, true);
    await meetingsRepo.opprett(tenantId, { dato: dag(14), tid: '12:00', tittel: 'På igjen', notat: '' });
    await kjorKo();
    sjekk('på igjen: leveres, og telleren er nullstilt', [(await rader()).pop().status, (await pool.query('SELECT aktiv, feil_pa_rad FROM webhooks WHERE id = ?', [hook.id]))[0][0]],
        ['levert', { aktiv: 1, feil_pa_rad: 0 }]);

    process.env.WEBHOOK_TIDSFRIST_MS = '300';
    mottak.forsinkelse = 1500;
    await meetingsRepo.opprett(tenantId, { dato: dag(15), tid: '11:00', tittel: 'Treg', notat: '' });
    await kjorKo();
    sjekk('en mottaker som ikke svarer i tide: tidsavbrudd og nytt forsøk', [(await rader()).pop().feilkode, (await rader()).pop().status], ['tid', 'venter']);
    delete process.env.WEBHOOK_TIDSFRIST_MS;
    mottak.forsinkelse = 0;
    await pool.query("UPDATE webhook_leveringer SET status = 'avbrutt' WHERE webhook_id = ? AND status = 'venter'", [hook.id]);

    mottak.omdiriger = `http://127.0.0.1:${port}/omdirigert`;
    await meetingsRepo.opprett(tenantId, { dato: dag(15), tid: '12:00', tittel: 'Omdirigert', notat: '' });
    await kjorKo();
    sjekk('en omdirigering følges ikke: 302 er en feil, og ingenting sendes videre',
        [(await rader()).pop().http_status, (await rader()).pop().feilkode, mottak.forespørsler.some((x) => x.sti === '/omdirigert')], [302, 'status', false]);
    mottak.omdiriger = null;
    await pool.query("UPDATE webhook_leveringer SET status = 'avbrutt' WHERE webhook_id = ? AND status = 'venter'", [hook.id]);

    // Interne adresser: uten `tillatPrivat` (slik serveren sender) når ingenting fram, verken med en IP eller et navn.
    const forIntern = mottak.forespørsler.length;
    const ip = await intRepo.lagWebhook(tenantId, { navn: 'IP', url: `https://127.0.0.1:${port}/x`, vert: 'x', hendelser: ['mote.opprettet'] });
    const navnHook = await intRepo.lagWebhook(tenantId, { navn: 'Navn', url: `https://localhost:${port}/x`, vert: 'x', hendelser: ['mote.opprettet'] });
    const httpHook = await intRepo.lagWebhook(tenantId, { navn: 'Http', url: 'http://hooks.zz-bkg.invalid/x', vert: 'x', hendelser: ['mote.opprettet'] });
    await intRepo.settAktiv(tenantId, hook.id, false);
    await meetingsRepo.opprett(tenantId, { dato: dag(16), tid: '11:00', tittel: 'Internt', notat: '' });
    await webhooks.kjor({ bare: [ip.id, navnHook.id, httpHook.id] });
    sjekk('interne adresser og http: aldri sendt (serveren sender slik)',
        [(await rader(ip.id))[0].feilkode, (await rader(navnHook.id))[0].feilkode, (await rader(httpHook.id))[0].feilkode, mottak.forespørsler.length - forIntern],
        ['privat', 'privat', 'adresse', 0]);
    for (const w of [ip, navnHook, httpHook]) await intRepo.slettWebhook(tenantId, w.id);
    await intRepo.settAktiv(tenantId, hook.id, true);

    const forSamtidig = mottak.forespørsler.length;
    for (let i = 0; i < 5; i++) await meetingsRepo.opprett(tenantId, { dato: dag(17), tid: '11:00', tittel: `Samtidig ${i}`, notat: '' });
    await Promise.all([kjorKo(), kjorKo(), kjorKo()]);
    for (let i = 0; i < 5; i++) await kjorKo();
    const samtidige = mottak.forespørsler.slice(forSamtidig).map((x) => JSON.parse(x.kropp).id);
    sjekk('tre som kjører køen samtidig: hver hendelse sendes nøyaktig én gang', [samtidige.length, new Set(samtidige).size], [5, 5]);

    let test = await webhooks.sendTest(tenantId, hook.id, { slug, tillatPrivat: true });
    sjekk('«Send en test»: en ping, levert med én gang', [test.levert, test.httpStatus, siste().json.type, siste().json.data.webhook.navn], [true, 200, 'ping', 'Mottak']);
    mottak.status = 503;
    test = await webhooks.sendTest(tenantId, hook.id, { slug, tillatPrivat: true });
    sjekk('...feiler den, prøves den ikke igjen, og den teller ikke mot stopp',
        [test.levert, test.feilkode, (await rader()).pop().status, (await pool.query('SELECT feil_pa_rad FROM webhooks WHERE id = ?', [hook.id]))[0][0].feil_pa_rad],
        [false, 'status', 'feilet', 0]);
    mottak.status = 200;

    // Grensen for det som venter, og ryddingen (bare testens egne webhooks, og en «kanari» som må stå).
    const full = await intRepo.lagWebhook(tenantId, { navn: 'Full', url: 'https://hooks.zz-bkg.invalid/full', vert: 'x', hendelser: ['mote.opprettet'] });
    const verdier = Array.from({ length: intRepo.MAKS_VENTENDE }, (_, i) => `(${full.id}, 'h${i}', 'mote.opprettet', '{}', 'venter', NOW() + INTERVAL 1 DAY)`).join(',');
    await pool.query(`INSERT INTO webhook_leveringer (webhook_id, hendelse_id, type, innhold, status, neste_forsok) VALUES ${verdier}`);
    sjekk(`høyst ${intRepo.MAKS_VENTENDE} venter per webhook`, await intRepo.leggIKo(full.id, { hendelseId: 'x', type: 'mote.opprettet', innhold: '{}' }), null);
    const kanari = await intRepo.lagWebhook(tenantId, { navn: 'Kanari', url: 'https://hooks.zz-bkg.invalid/k', vert: 'x', hendelser: ['mote.opprettet'] });
    await pool.query("INSERT INTO webhook_leveringer (webhook_id, hendelse_id, type, innhold, status, laget) VALUES (?, 'k', 'mote.opprettet', '{}', 'levert', NOW() - INTERVAL 40 DAY)", [kanari.id]);
    await pool.query('UPDATE webhook_leveringer SET laget = NOW() - INTERVAL 40 DAY WHERE webhook_id = ?', [hook.id]);
    sjekk('ryddingen: uten id-er å rydde blant gjør den ingenting', await intRepo.ryddLeveringer(webhooks.LAGRES_DAGER, { bare: [] }), 0);
    await intRepo.ryddLeveringer(webhooks.LAGRES_DAGER, { bare: [hook.id] });
    sjekk(`...leveringer eldre enn ${webhooks.LAGRES_DAGER} dager slettes, en annen webhooks står`, [(await rader()).length, (await rader(kanari.id)).length], [0, 1]);
    await intRepo.slettWebhook(tenantId, hook.id);
    sjekk('en slettet webhook tar køen med seg', Number((await pool.query('SELECT COUNT(*) AS n FROM webhook_leveringer WHERE webhook_id = ?', [hook.id]))[0][0].n), 0);
    mottak.server.close();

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
