/**
 * Lys i Showflow, trinn 1 (v1.99, ROADMAP Fase 7): modulen, «Logg inn med Showflow» (src/routes/appInnlogging.js,
 * src/repos/appEnheter.js), app-API-et (src/routes/apiApp.js, og lese- og skriverutene med personens tilgang) og
 * maskinene under Min konto.
 *
 * Egen server og egne organisasjoner (`zz-lys-`), adresser `@zz-lys-…`, og maskinnavn som begynner med «zz-lys» (det er
 * dem ryddingen sletter: en innlogging som venter, har ingen organisasjon ennå).
 *
 *   npm run test-lys
 */
require('dotenv').config();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const meetingsRepo = require('../src/repos/meetings');
const appRepo = require('../src/repos/appEnheter');
const { iDag } = require('../src/helpers');
const nb = require('../locales/nb.json');
const { lagTeller, lagOkt, csrfFra, startServer } = require('./testhjelp');
const http = require('http');
const { tilgjengelighetsfunn, navigasjonsfunn, skriptfunn } = require('./test-crawl');

const PREFIKS = 'zz-lys-';
const PASSORD = 'Testpassord123!';
const teller = lagTeller();
const sjekk = teller.sjekk.bind(teller);
const { overskrift, feil, oppsummer } = teller;

async function ryddBort() {
    const [rader] = await pool.query('SELECT id FROM tenants WHERE slug LIKE ?', [PREFIKS + '%']);
    for (const r of rader) {
        await pool.query('DELETE FROM feillogg WHERE siste_tenant_id = ?', [r.id]);
        await pool.query('DELETE FROM tenants WHERE id = ?', [r.id]);
    }
    await pool.query("DELETE FROM app_innlogginger WHERE navn LIKE 'zz-lys%'");
    const [kontoer] = await pool.query('SELECT id FROM kontoer WHERE epost LIKE ?', [`%@${PREFIKS}%`]);
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
    return rader.length;
}

async function lagOrganisasjon(navn, personer) {
    const slug = `${PREFIKS}${navn}-${crypto.randomBytes(3).toString('hex')}`;
    const tenantId = await tenantsRepo.opprett({ slug, navn: `Zz Lys ${navn}`, kalenderDomene: 'test.local', opprettetAv: null });
    const o = { tenantId, slug, B: `/t/${slug}` };
    const hash = bcrypt.hashSync(PASSORD, 4);
    for (const [nokkel, rolle] of personer) {
        const u = await usersRepo.opprettInvitasjon(tenantId, { navn: nokkel[0].toUpperCase() + nokkel.slice(1), epost: `${nokkel}@${slug}.test`, rolle });
        await usersRepo.settPassordOgAktiver(u.id, hash);
        o[nokkel] = u.id;
    }
    return o;
}

const lysPa = (o) => pool.query("DELETE FROM tenant_moduler_av WHERE tenant_id = ? AND modul = 'lys'", [o.tenantId]);
const lysAv = (o) => pool.query("INSERT IGNORE INTO tenant_moduler_av (tenant_id, modul, niva) VALUES (?, 'lys', 'master')", [o.tenantId]);

async function main() {
    const ryddet = await ryddBort();
    if (ryddet) console.log(`(ryddet bort ${ryddet} gammel testorganisasjon(er))`);
    const A = await lagOrganisasjon('a', [['admin', 'admin'], ['ansatt', 'ansatt'], ['moteleder', 'moteleder'], ['medlem', 'member']]);
    const C = await lagOrganisasjon('c', [['admin', 'admin']]);
    // Lys' oppdateringsside (v1.100), falsk: den nyeste Mac-utgaven peker til en ANNEN vert og skal hoppes over.
    let utgavekall = 0;
    const falskSide = http.createServer((req, res) => {
        utgavekall++;
        const o = `http://127.0.0.1:${falskSide.address().port}`;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify([
            { version: '0.9.0', build: 18, platform: 'macos', channel: 'stable', architecture: 'arm64', url: 'https://annen.example/Lys-0.9.0.zip', bytes: 1, sha256: 'a'.repeat(64) },
            { version: '0.8.0', build: 17, platform: 'macos', channel: 'stable', architecture: 'arm64', minimumMacos: '14.0', url: `${o}/Lys-0.8.0-17-arm64.zip`, bytes: 7864320, sha256: 'b'.repeat(64) },
            { version: '0.7.8', build: 16, platform: 'macos', channel: 'stable', architecture: 'arm64', minimumMacos: '14.0', url: `${o}/Lys-0.7.8-16-arm64.zip`, bytes: 7822837, sha256: 'c'.repeat(64) },
            { version: '0.8.0', build: 17, platform: 'windows', channel: 'preview', architecture: 'windows-x64', minimumWindows: '11', url: `${o}/Lys-0.8.0-17-windows-x64.exe`, bytes: 71099579, sha256: 'd'.repeat(64) },
        ]));
    });
    await new Promise((r) => falskSide.listen(0, '127.0.0.1', r));
    const falskOrigin = `http://127.0.0.1:${falskSide.address().port}`;
    const server = await startServer({ SMTP2GO_API_KEY: '', LYS_UTGAVER_URL: `${falskOrigin}/api/utgaver` });
    const { basis } = server;
    console.log(`(starter egen server på ${basis})`);

    // Det Lys kaller: JSON uten økt.
    const lys = async (sti, kropp, { nokkel, metode = 'POST', versjon } = {}) => {
        const headers = {};
        if (kropp !== undefined) headers['Content-Type'] = 'application/json';
        if (nokkel) headers.Authorization = `Bearer ${nokkel}`;
        if (versjon) headers['X-Lys-Versjon'] = versjon;
        const svar = await fetch(basis + sti, { method: metode, headers, body: kropp === undefined ? undefined : JSON.stringify(kropp), redirect: 'manual' });
        const tekst = await svar.text();
        let json = null;
        try { json = JSON.parse(tekst); } catch { /* ikke JSON */ }
        return { status: svar.status, json, tekst };
    };
    const startInnlogging = async (navn = 'zz-lys Mac i salen') => (await lys('/api/app/innlogging', { navn, plattform: 'mac', versjon: '0.8.0' })).json || {};
    const sporNokkel = (enhetskode) => lys('/api/app/innlogging/nokkel', { enhetskode });
    const app = (o, sti, nokkel, valg = {}) => lys(`${o.B}/api/app/v1/${sti}`, valg.kropp, { nokkel, metode: valg.metode || 'GET', versjon: valg.versjon });
    const loggInn = async (o, hvem, okt = lagOkt(basis)) => {
        const r = await okt.post('/logg-inn', { epost: `${hvem}@${o.slug}.test`, passord: PASSORD });
        return Object.assign(okt, { etterInnlogging: r.sted });
    };
    const logget = async (o, handling) => (await pool.query(
        'SELECT user_id, bruker_navn, verdier FROM aktivitetslogg WHERE tenant_id = ? AND handling = ? ORDER BY id DESC LIMIT 1', [o.tenantId, handling]))[0][0] || {};

    try {
        // ---------------------------------------------------------------
        overskrift('Modulen er av som standard');
        // ---------------------------------------------------------------
        const [[avRad]] = await pool.query("SELECT niva FROM tenant_moduler_av WHERE tenant_id = ? AND modul = 'lys'", [A.tenantId]);
        sjekk('en ny organisasjon har Lys slått av på master-nivå', avRad && avRad.niva, 'master');
        await lysPa(A);
        await lysPa(C);

        // ---------------------------------------------------------------
        overskrift('«Logg inn med Showflow»: Lys ber om en innlogging');
        // ---------------------------------------------------------------
        const forste = await startInnlogging();
        sjekk('brukerkode som «ABCD-EFGH», en hemmelig enhetskode, og adressen til godkjenningen', [
            /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(forste.brukerkode || ''), /^[A-Za-z0-9_-]{43}$/.test(forste.enhetskode || ''),
            (forste.adresse || '').endsWith(`/app/koble?kode=${(forste.brukerkode || '').replace('-', '')}`), forste.gyldigMin,
        ], [true, true, true, appRepo.GYLDIG_MIN]);
        const [[innRad]] = await pool.query('SELECT enhetskode_hash, status FROM app_innlogginger WHERE brukerkode = ?', [(forste.brukerkode || '').replace('-', '')]);
        sjekk('...bare hashen av enhetskoden lagres', [innRad && innRad.enhetskode_hash === crypto.createHash('sha256').update(forste.enhetskode || '').digest('hex'), innRad && innRad.status],
            [true, 'venter']);
        sjekk('uten navn: 400', (await lys('/api/app/innlogging', { plattform: 'mac' })).json, { ok: false, feil: 'felt' });
        sjekk('før godkjenning: «venter», og en ukjent enhetskode er utløpt', [(await sporNokkel(forste.enhetskode)).json, (await sporNokkel('x'.repeat(43))).json],
            [{ ok: true, status: 'venter' }, { ok: false, feil: 'utlopt' }]);

        // ---------------------------------------------------------------
        overskrift('Godkjenningen i nettleseren');
        // ---------------------------------------------------------------
        const kode = (forste.brukerkode || '').replace('-', '');
        const adminOkt = lagOkt(basis);
        let r = await adminOkt.hent(`/app/koble?kode=${kode}`);
        sjekk('ikke innlogget: til kontoinnloggingen', [r.status, r.sted], [302, '/logg-inn']);
        await loggInn(A, 'admin', adminOkt);
        sjekk('...og etter innloggingen tilbake til godkjenningen (ikke rett inn i organisasjonen)', adminOkt.etterInnlogging, '/app/koble');
        r = await adminOkt.hent('/app/koble');
        const adminCsrf = csrfFra(r.tekst);
        sjekk('siden viser koden, maskinen, advarselen og menigheten', [
            r.status, r.tekst.includes(forste.brukerkode), r.tekst.includes('zz-lys Mac i salen'), r.tekst.includes(nb['appkoble.advarsel']), r.tekst.includes('Zz Lys a'),
        ], [200, true, true, true, true]);
        sjekk('...uten funn i tilgjengeligheten', tilgjengelighetsfunn(r.tekst), []);
        await adminOkt.post('/app/koble', { kode, id: A.admin });
        await adminOkt.post('/app/koble', { csrf: adminCsrf, kode, id: C.admin });
        await adminOkt.post('/app/koble', { csrf: adminCsrf, kode, id: A.medlem });
        sjekk('uten CSRF, en annen organisasjons rad eller en annen persons rad: ingenting godkjent', (await sporNokkel(forste.enhetskode)).json, { ok: true, status: 'venter' });
        r = await adminOkt.post('/app/koble', { csrf: adminCsrf, kode, id: A.admin });
        sjekk('godkjent: siden sier hvor Lys er koblet til, og det står i aktivitetsloggen', [
            r.status, r.tekst.includes('Zz Lys a'), (await logget(A, 'lys.koblet')).bruker_navn, JSON.parse((await logget(A, 'lys.koblet')).verdier || '{}').navn,
        ], [200, true, 'Admin', 'zz-lys Mac i salen']);
        const hentet = (await sporNokkel(forste.enhetskode)).json || {};
        const nokkel = hentet.nokkel || '';
        sjekk('Lys henter nøkkelen én gang, med organisasjonen (navnet folk kjenner, ikke standardnavnet «Showflow») og personen', [
            hentet.status, /^lys_[A-Za-z0-9_-]{43}$/.test(nokkel), hentet.organisasjon && hentet.organisasjon.slug, hentet.organisasjon && hentet.organisasjon.navn,
            hentet.person && hentet.person.navn, (await sporNokkel(forste.enhetskode)).json,
        ], ['klar', true, A.slug, 'Zz Lys a', 'Admin', { ok: false, feil: 'utlopt' }]);
        const [[enhet]] = await pool.query('SELECT id, token_hash, navn, plattform, versjon FROM app_enheter WHERE tenant_id = ? AND user_id = ?', [A.tenantId, A.admin]);
        sjekk('...maskinen er lagret med bare hashen av nøkkelen', [enhet && enhet.token_hash === crypto.createHash('sha256').update(nokkel).digest('hex'), enhet && enhet.navn, enhet && enhet.plattform],
            [true, 'zz-lys Mac i salen', 'mac']);

        const avvist = await startInnlogging();
        await adminOkt.post('/app/koble/avvis', { csrf: adminCsrf, kode: avvist.brukerkode });
        sjekk('avvist: Lys får «avvist», og koden kan ikke godkjennes etterpå', [
            (await sporNokkel(avvist.enhetskode)).json, (await adminOkt.post('/app/koble', { csrf: adminCsrf, kode: avvist.brukerkode, id: A.admin })).tekst.includes(nb['appkoble.utlopt']),
        ], [{ ok: false, feil: 'avvist' }, true]);
        const utlopt = await startInnlogging();
        await pool.query("UPDATE app_innlogginger SET utloper = NOW() - INTERVAL 1 MINUTE WHERE brukerkode = ?", [(utlopt.brukerkode || '').replace('-', '')]);
        sjekk('utløpt: siden kjenner ikke koden, og Lys får «utlopt»', [
            (await adminOkt.hent(`/app/koble?kode=${utlopt.brukerkode}`)).tekst.includes(nb['appkoble.ukjent']), (await sporNokkel(utlopt.enhetskode)).json,
        ], [true, { ok: false, feil: 'utlopt' }]);

        const medlemOkt = await loggInn(A, 'medlem');
        const tilMedlem = await startInnlogging();
        r = await medlemOkt.hent(`/app/koble?kode=${tilMedlem.brukerkode}`);
        const medlemCsrf = csrfFra(r.tekst);
        await medlemOkt.post('/app/koble', { csrf: medlemCsrf, kode: tilMedlem.brukerkode, id: A.medlem });
        sjekk('et medlem kan ikke bruke Lys: siden sier det, og ingenting godkjennes', [r.tekst.includes(nb['appkoble.ingenOrg']), (await sporNokkel(tilMedlem.enhetskode)).json],
            [true, { ok: true, status: 'venter' }]);
        await lysAv(A);
        r = await adminOkt.hent(`/app/koble?kode=${tilMedlem.brukerkode}`);
        sjekk('uten modulen Lys: ingen menighet å velge', r.tekst.includes(nb['appkoble.ingenOrg']), true);
        await lysPa(A);

        // ---------------------------------------------------------------
        overskrift('App-API-et: nøkkelen, modulen og rollen');
        // ---------------------------------------------------------------
        r = await app(A, 'meg', nokkel, { versjon: '0.8.1' });
        sjekk('/meg: personen, organisasjonen, maskinen og hva den kan, uten hurtigbuffer', [
            r.status, r.json && r.json.person, r.json && [r.json.organisasjon.slug, r.json.organisasjon.navn], r.json && r.json.enhet.navn, r.json && r.json.kan,
            (await pool.query('SELECT versjon FROM app_enheter WHERE id = ?', [enhet.id]))[0][0].versjon,
        ], [200, { id: A.admin, navn: 'Admin', rolle: 'admin' }, [A.slug, 'Zz Lys a'], 'zz-lys Mac i salen', { sanger: true, endreSanger: true }, '0.8.1']);
        sjekk('uten nøkkel, feil nøkkel, eller i en annen organisasjon: 401', [
            (await app(A, 'meg')).json, (await app(A, 'meg', 'lys_' + 'a'.repeat(43))).status, (await app(C, 'meg', nokkel)).status,
        ], [{ ok: false, feil: 'nokkel' }, 401, 401]);
        await lysAv(A);
        sjekk('modulen av: 404 `modul`', (await app(A, 'meg', nokkel)).json, { ok: false, feil: 'modul' });
        await lysPa(A);
        await pool.query("UPDATE users SET rolle = 'member' WHERE id = ?", [A.admin]);
        sjekk('mister personen rollen: 403 `tilgang` med én gang', (await app(A, 'meg', nokkel)).json, { ok: false, feil: 'tilgang' });
        await pool.query("UPDATE users SET rolle = 'admin', status = 'disabled' WHERE id = ?", [A.admin]);
        sjekk('deaktivert: 401', (await app(A, 'meg', nokkel)).status, 401);
        await pool.query("UPDATE users SET status = 'active' WHERE id = ?", [A.admin]);
        sjekk('ukjent adresse i app-API-et: JSON 404', (await app(A, 'tull', nokkel)).json, { ok: false, feil: 'finnes-ikke' });
        sjekk('en organisasjonsnøkkel eller den personlige Stream Deck-nøkkelen virker ikke her', [
            (await app(A, 'meg', 'sfk_' + 'a'.repeat(43))).status, (await app(A, 'meg', 'b'.repeat(64))).status,
        ], [401, 401]);

        // ---------------------------------------------------------------
        overskrift('App-API-et: møtene og sangbiblioteket');
        // ---------------------------------------------------------------
        await pool.query("INSERT IGNORE INTO tenant_moduler_av (tenant_id, modul, niva) VALUES (?, 'integrasjoner', 'master')", [A.tenantId]);
        const mote = await meetingsRepo.opprett(A.tenantId, { dato: iDag(), tid: '11:00', tittel: 'Søndag med Lys', notat: '' });
        await meetingsRepo.leggTilPunkt(A.tenantId, mote, { tittel: 'Velkommen', type: 'annet', varighetMin: 5 });
        r = await app(A, `moter/${mote}`, nokkel);
        sjekk('møtet med kjøreplanen, også uten modulen Integrasjoner (den gjelder bare organisasjonens nøkler)',
            [r.status, r.json && r.json.mote && r.json.mote.kjoreplan.map((p) => p.tittel)], [200, ['Velkommen']]);
        sjekk('...og lista over møter', (((await app(A, 'moter', nokkel)).json || {}).moter || []).some((m) => m.id === mote), true);
        r = await app(A, `live/neste?mote=${mote}`, nokkel, { metode: 'POST' });
        sjekk('Lys følger og styrer møtet som personen selv, uten den personlige Stream Deck-nøkkelen', [
            r.status, r.json && r.json.punkt, r.json && r.json.kan_styre, ((await app(A, `live?mote=${mote}`, nokkel)).json || {}).punkt,
            (await pool.query('SELECT user_id FROM mote_styring WHERE meeting_id = ?', [mote]))[0].map((x) => x.user_id),
        ], [200, 'Velkommen', true, 'Velkommen', [A.admin]]);
        await pool.query(
            "INSERT INTO sanger (tenant_id, tittel, ccli_nummer, chordpro_tekst, oppdatert) VALUES (?, 'Store Gud', '14181', '{comment: Vers 1}\\n[G]Store [C]Gud, når jeg\\n\\n{comment: Refreng}\\nDa bryter', '2026-01-01 10:00:00'), (?, 'Uendret', NULL, NULL, '2026-01-01 10:00:00')",
            [A.tenantId, A.tenantId]);
        const [[storeGud]] = await pool.query("SELECT id FROM sanger WHERE tenant_id = ? AND tittel = 'Store Gud'", [A.tenantId]);
        r = await app(A, 'bibliotek', nokkel);
        const gud = r.json && r.json.sanger.find((s) => s.id === storeGud.id);
        sjekk('biblioteket MED teksten, som ren tekst med delene i hakeparentes, og ChordPro', [
            r.status, gud && gud.tekst, gud && gud.chordpro.startsWith('{comment: Vers 1}'), r.json && r.json.ider.length, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}$/.test((r.json || {}).merke || ''),
        ], [200, '[Vers 1]\nStore Gud, når jeg\n\n[Refreng]\nDa bryter', true, 2, true]);
        const merke = r.json.merke;
        await pool.query("UPDATE sanger SET artist = 'Carl Boberg' WHERE id = ?", [storeGud.id]);
        r = await app(A, `bibliotek?siden=${encodeURIComponent(merke)}`, nokkel);
        sjekk('siden merket: bare sangen som er endret, og fortsatt alle id-ene', [r.json && r.json.sanger.map((s) => s.tittel), r.json && r.json.ider.length], [['Store Gud'], 2]);
        sjekk('et merke som ikke er et merke: 400', (await app(A, 'bibliotek?siden=tull', nokkel)).json, { ok: false, feil: 'felt' });
        sjekk('lese-API-et med organisasjonens nøkkel gir fortsatt aldri teksten (ingen /bibliotek der)', (await lys(`${A.B}/api/v1/bibliotek`, undefined, { metode: 'GET', nokkel: 'sfk_' + 'a'.repeat(43) })).json.feil,
            'nokkel');

        // ---------------------------------------------------------------
        overskrift('App-API-et: endringer fra Lys er personens');
        // ---------------------------------------------------------------
        const nokkelFor = async (hvem) => {
            const inn = await startInnlogging(`zz-lys ${hvem}`);
            const okt = await loggInn(A, hvem);
            const side = await okt.hent(`/app/koble?kode=${inn.brukerkode}`);
            await okt.post('/app/koble', { csrf: csrfFra(side.tekst), kode: inn.brukerkode, id: A[hvem] });
            return ((await sporNokkel(inn.enhetskode)).json || {}).nokkel;
        };
        const moteleder = await nokkelFor('moteleder');
        r = await app(A, `moter/${mote}/kjoreplan`, moteleder, { metode: 'POST', kropp: { tittel: 'Fra Lys', notat: 'Takk @Medlem og @Moteleder' } });
        const etter = await logget(A, 'plan.punktLagtTil');
        sjekk('en møteleder legger til et punkt: aktivitetsloggen har personen, ikke en nøkkel', [r.status, etter.user_id, etter.bruker_navn], [201, A.moteleder, 'Moteleder']);
        const omtaleTil = async (id) => Number((await pool.query("SELECT COUNT(*) AS n FROM varsler WHERE tenant_id = ? AND user_id = ? AND type = 'omtale'", [A.tenantId, id]))[0][0].n);
        sjekk('...@omtalen varsler den nevnte, men ikke personen selv', [await omtaleTil(A.medlem), await omtaleTil(A.moteleder)], [1, 0]);
        sjekk('en møteleder kan lese sangene, men ikke endre dem (som i appen)', [
            (await app(A, 'bibliotek', moteleder)).status, (await app(A, 'sanger', moteleder, { metode: 'POST', kropp: { tittel: 'X' } })).json.feil,
            (await app(A, 'meg', moteleder)).json.kan.endreSanger,
        ], [200, 'omfang', false]);
        r = await app(A, 'sanger/synk', nokkel, { metode: 'POST', kropp: { sanger: [{ id: storeGud.id, tittel: 'Store Gud', tekst: '[Vers 1]\nStore Gud, når jeg i undring' }] } });
        sjekk('admin synkroniserer en sang fra Lys: teksten blir ChordPro, og loggen har personen', [
            r.json && r.json.sanger[0].handling, (await pool.query('SELECT chordpro_tekst AS t FROM sanger WHERE id = ?', [storeGud.id]))[0][0].t, (await logget(A, 'sang.api')).bruker_navn,
        ], ['endret', '{comment: Vers 1}\nStore Gud, når jeg i undring', 'Admin']);
        const lang = 'Store Gud, når jeg i undring\n'.repeat(180);
        r = await app(A, 'sanger/synk', nokkel, { metode: 'POST', kropp: { sanger: Array.from({ length: 20 }, (_, i) => ({ tittel: `zz Lang ${i}`, tekst: lang })) } });
        sjekk('store forespørsler (over 64 kB) går også gjennom app-API-et', r.status, 200);

        // ---------------------------------------------------------------
        overskrift('Min konto: maskinene');
        // ---------------------------------------------------------------
        // Godkjenningen logget bare inn med kontoen; Min konto krever at personen er inne i menigheten.
        const adminInne = lagOkt(basis);
        await adminInne.post(`${A.B}/logg-inn`, { epost: `admin@${A.slug}.test`, passord: PASSORD });
        let side = await adminInne.hent(`${A.B}/min-konto`);
        sjekk('admin ser maskinen sin under Min konto, med knappen for å koble fra', [side.status, side.tekst.includes('id="lys"'), side.tekst.includes('zz-lys Mac i salen'),
            side.tekst.includes(`/min-konto/lys/${enhet.id}/fjern`)], [200, true, true, true]);
        sjekk('...uten funn i tilgjengeligheten', tilgjengelighetsfunn(side.tekst), []);
        const medlemInne = lagOkt(basis);
        await medlemInne.post(`${A.B}/logg-inn`, { epost: `medlem@${A.slug}.test`, passord: PASSORD });
        sjekk('et medlem ser ikke delen', [(await medlemInne.hent(`${A.B}/min-konto`)).status, (await medlemInne.hent(`${A.B}/min-konto`)).tekst.includes('id="lys"')], [200, false]);
        const kontoCsrf = csrfFra(side.tekst);
        const [[ledersEnhet]] = await pool.query('SELECT id FROM app_enheter WHERE tenant_id = ? AND user_id = ?', [A.tenantId, A.moteleder]);
        await adminInne.post(`${A.B}/min-konto/lys/${enhet.id}/fjern`, {});
        await adminInne.post(`${A.B}/min-konto/lys/${ledersEnhet.id}/fjern`, { csrf: kontoCsrf });
        sjekk('uten CSRF, eller en annens maskin: ingenting kobles fra', [(await app(A, 'meg', nokkel)).status, (await app(A, 'meg', moteleder)).status], [200, 200]);
        await adminInne.post(`${A.B}/min-konto/lys/${enhet.id}/fjern`, { csrf: kontoCsrf });
        sjekk('koblet fra: nøkkelen virker ikke lenger, og det står i aktivitetsloggen', [(await app(A, 'meg', nokkel)).status, (await logget(A, 'lys.frakoblet')).bruker_navn], [401, 'Admin']);
        await lysAv(A);
        sjekk('uten modulen: ingen Lys-del under Min konto', (await adminInne.hent(`${A.B}/min-konto`)).tekst.includes('id="lys"'), false);
        await lysPa(A);

        // ---------------------------------------------------------------
        overskrift('Demo, rydding og takstgrensen');
        // ---------------------------------------------------------------
        await pool.query('UPDATE tenants SET demo_utloper = NOW() + INTERVAL 1 DAY WHERE id = ?', [A.tenantId]);
        sjekk('i en demo er app-API-et stengt', (await app(A, 'meg', moteleder)).status, 403);
        await pool.query('UPDATE tenants SET demo_utloper = NULL WHERE id = ?', [A.tenantId]);
        // Utloggingen i Lys (v1.100.1) og navnet i /organisasjon.
        const orgSvar = ((await app(A, 'organisasjon', moteleder)).json || {}).organisasjon || {};
        sjekk('/organisasjon gir navnet folk kjenner, ikke standardnavnet', [orgSvar.navn, orgSvar.slug], ['Zz Lys a', A.slug]);
        r = await app(A, 'logg-ut', moteleder, { metode: 'POST' });
        sjekk('Lys logger ut: maskinen er koblet fra, nøkkelen virker ikke, og det står i aktivitetsloggen med personen', [
            r.json, (await app(A, 'meg', moteleder)).status, (await pool.query('SELECT COUNT(*) AS n FROM app_enheter WHERE tenant_id = ? AND user_id = ?', [A.tenantId, A.moteleder]))[0][0].n,
            (await logget(A, 'lys.frakoblet')).bruker_navn,
        ], [{ ok: true }, 401, 0, 'Moteleder']);
        // Ryddingen: bare testens egne rader, og en «kanari» utenfor `bare` som må stå.
        await pool.query("UPDATE app_innlogginger SET utloper = NOW() - INTERVAL 2 DAY WHERE navn LIKE 'zz-lys%'");
        const [egne] = await pool.query("SELECT id FROM app_innlogginger WHERE navn LIKE 'zz-lys%' ORDER BY id");
        const kanari = egne.pop();
        const ryddetBort = await appRepo.ryddUtlopte({ bare: egne.map((x) => x.id) });
        sjekk('ryddingen sletter utløpte innlogginger, bare dem den får', [ryddetBort, Number((await pool.query('SELECT COUNT(*) AS n FROM app_innlogginger WHERE id = ?', [kanari.id]))[0][0].n)],
            [egne.length, 1]);
        let sist = 0;
        for (let i = 0; i < 12; i++) sist = (await lys('/api/app/innlogging', { navn: `zz-lys ${i}` })).status;
        sjekk('mange innlogginger fra samme sted: 429', sist, 429);

        // ---------------------------------------------------------------
        overskrift('Nedlastingssiden og salgssiden (v1.100)');
        // ---------------------------------------------------------------
        const besok = (sti, sprak = 'en') => fetch(basis + sti, { headers: { 'Accept-Language': sprak }, redirect: 'manual' });
        let svar = await besok('/lys');
        let html = await svar.text();
        sjekk('/lys: den nyeste Mac-utgaven på riktig vert (ikke en annen vert), og Windows som forhåndsversjon, med størrelse og sjekksum', [
            svar.status, html.includes('Version 0.8.0'), html.includes('annen.example'), html.includes('0.9.0'), html.includes('Preview'),
            html.includes('7.5 MB'), html.includes('b'.repeat(64)), html.includes('macOS 14 or later'), html.includes('href="/lys/last-ned/mac"'),
        ], [200, true, false, false, true, true, true, true, true]);
        sjekk('...uten funn i tilgjengeligheten, med vei tilbake, og bare skript med sidens engangskode',
            [tilgjengelighetsfunn(html), navigasjonsfunn(html, basis, '/lys'), skriptfunn(html, svar.headers.get('content-security-policy'))], [[], [], []]);
        sjekk('norsk nettleser til /no/lys, og den er på norsk', [(await besok('/lys', 'nb')).headers.get('location'), (await (await besok('/no/lys', 'nb')).text()).includes('Versjon 0.8.0')],
            ['/no/lys', true]);
        sjekk('nedlastingen sender videre til filen på Lys-siden, og en ukjent plattform finnes ikke', [
            (await besok('/lys/last-ned/mac')).headers.get('location'), (await besok('/lys/last-ned/windows')).headers.get('location'), (await besok('/lys/last-ned/linux')).status,
        ], [`${falskOrigin}/Lys-0.8.0-17-arm64.zip`, `${falskOrigin}/Lys-0.8.0-17-windows-x64.exe`, 404]);
        // Windows (v1.102): forhåndsversjonen er merket, og «ukjent utgiver» står til lys.wlg.no sier at signaturen er kontrollert.
        const { velg } = require('../src/lysUtgaver');
        const windows = (verifiedPublisher) => velg([{ version: '0.8.0', build: 17, platform: 'windows', channel: 'preview', url: 'https://x.test/f.exe', verifiedPublisher }], 'https://x.test').windows.kjentUtgiver;
        sjekk('/lys: Windows er merket som forhåndsversjon og kan advare om ukjent utgiver; kjent utgiver bare med et navn fra Lys-siden', [
            html.includes('The Windows version is a preview'), html.includes('Windows may warn that the publisher is unknown'), html.includes('Coming in the next version'),
            windows('WLG Media'), windows(null), windows(true), windows('  '),
        ], [true, true, false, true, false, false, false]);
        sjekk('utgavene hentes én gang og huskes, ikke for hvert besøk', utgavekall, 1);
        const salg = await (await besok('/?lang=en')).text();
        const salgNo = await (await besok('/no', 'nb')).text();
        sjekk('salgssiden har delen om Lys med lenken til nedlastingen, på begge språk, og sitemap har sidene', [
            salg.includes('id="lys"'), salg.includes('href="/lys"'), salgNo.includes('href="/no/lys"'), (await (await besok('/sitemap.xml')).text()).includes('/no/lys</loc>'),
        ], [true, true, true, true]);
        // Skjermbildene av Lys (v1.101): hvert bilde på sidene finnes, er et bilde, og har en beskrivelse.
        const bilder = [...new Set([...html.matchAll(/<img src="([^"]+)"[^>]*>/g), ...salg.matchAll(/<img src="(\/salg\/lys\/[^"]+)"[^>]*>/g)].map((x) => x[1]))];
        const svarBilder = await Promise.all(bilder.map(async (src) => { const b = await fetch(basis + src); return [src.split('?')[0], b.status, b.headers.get('content-type')]; }));
        sjekk('skjermbildene av Lys finnes, er bilder og har alt-tekst', [
            svarBilder.filter(([, status, type]) => status !== 200 || !/^image\//.test(type || '')), bilder.length >= 4,
            [...html.matchAll(/<img [^>]*>/g)].every((x) => / alt="[^"]{10,}"/.test(x[0])), salg.includes('/salg/lys/kontroll.jpg'),
        ], [[], true, true, true]);
        const kontoSide = await adminInne.hent(`${A.B}/min-konto`);
        sjekk('Min konto lenker til nedlastingssiden hos oss', kontoSide.tekst.includes(`${basis}/no/lys`) || kontoSide.tekst.includes(`${basis}/lys`), true);
    } finally {
        await server.stopp();
        falskSide.close();
    }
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
