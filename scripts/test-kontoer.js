/**
 * Én konto på tvers av organisasjoner (v1.64), over HTTP. Se `kontoer` i migrering 061.
 *
 * Sjekker at
 *  - en invitasjon som går på e-post, bekrefter kontoen, og at en person med bekreftet konto
 *    legges til i en ny organisasjon med én gang (med e-post om det), uten nytt passord;
 *  - innloggingen på showflow.church tar e-post OG passord, viser organisasjonene først etter
 *    riktig passord (og tofaktor), lar bare velge blant personens egne, og røper ingenting;
 *  - et passord en admin kan kjenne (satt av admin, eller via en lenke admin har sett), aldri
 *    åpner en ny organisasjon — heller ikke via «bli med med passordet du har»;
 *  - organisasjonens admin ikke kan røre passord, tofaktor, sperre eller e-post på en konto som
 *    brukes et annet sted, mens master-admin kan;
 *  - gjettingssperren er kontoens, et egendomene velger organisasjonen selv, og en demo aldri
 *    kobler seg til ekte kontoer.
 * Datalagets regler (og migreringen) prøves i test-tilgang.
 *
 * Kjøres med: npm run test-kontoer. Egen server og egne organisasjoner `zz-kto-`. E-post går til
 * en liten falsk e-posttjener på maskinen (serveren startes med SMTP_TILLAT_INTERNE=1).
 */
require('dotenv').config();
const net = require('net');
const http = require('http');
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const designRepo = require('../src/repos/design');
const totp = require('../src/totp');
const tofaktor = require('../src/tofaktor');
const { lagTeller, lagOkt, csrfFra, startServer } = require('./testhjelp');
const { tilgjengelighetsfunn } = require('./test-crawl');

const PREFIKS = 'zz-kto-';
const PASSORD = 'Testpassord123!';
const teller = lagTeller();
const sjekk = teller.sjekk.bind(teller);
const overskrift = teller.overskrift;
const nb = require('../locales/nb.json');

// Demoer testen lager: «demo-»-adresser, så PREFIKS fanger dem ikke.
const demoer = [];

async function ryddBort() {
    for (const id of demoer.splice(0)) await pool.query("DELETE FROM tenants WHERE id = ? AND slug LIKE 'demo-%'", [id]);
    const [rader] = await pool.query('SELECT id FROM tenants WHERE slug LIKE ?', [PREFIKS + '%']);
    for (const r of rader) {
        await pool.query('DELETE FROM feillogg WHERE siste_tenant_id = ?', [r.id]);
        await pool.query('DELETE FROM tenants WHERE id = ?', [r.id]);
    }
    await pool.query('DELETE FROM master_admins WHERE epost LIKE ?', [PREFIKS + '%']);
    await pool.query('DELETE FROM feillogg WHERE sti LIKE ?', [`/t/${PREFIKS}%`]);
    // Kontoene, nå uten rader. Bare ved id, og bare de uten rader (lærdommen fra 13. okt 2026).
    const [kontoer] = await pool.query('SELECT id FROM kontoer WHERE epost LIKE ?', [`%${PREFIKS}%`]);
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
    return rader.length;
}

/** En falsk e-posttjener: svarer 250 på alt og tar vare på hver melding. Må stå på en e-postport. */
async function lagSmtpStub() {
    const meldinger = [];
    const server = net.createServer((sock) => {
        sock.setEncoding('utf8');
        let buffer = '';
        let iData = false;
        let data = '';
        const svar = (l) => sock.write(l + '\r\n');
        svar('220 stub ESMTP');
        sock.on('data', (bit) => {
            buffer += bit;
            let i;
            while ((i = buffer.indexOf('\r\n')) !== -1) {
                const linje = buffer.slice(0, i);
                buffer = buffer.slice(i + 2);
                if (iData) {
                    if (linje === '.') { iData = false; meldinger.push(data); data = ''; svar('250 OK'); }
                    else data += (linje.startsWith('..') ? linje.slice(1) : linje) + '\n';
                    continue;
                }
                const kommando = linje.slice(0, 4).toUpperCase();
                if (kommando === 'EHLO' || kommando === 'HELO') svar('250 stub');
                else if (kommando === 'DATA') { iData = true; svar('354 send'); }
                else if (kommando === 'QUIT') { svar('221 bye'); sock.end(); }
                else svar('250 OK');
            }
        });
        sock.on('error', () => {});
    });
    // Organisasjonenes e-post går bare til e-postporter (mailer.js#SMTP_PORTER).
    for (const port of [2525, 8025, 8465]) {
        const ok = await new Promise((r) => {
            server.once('error', () => r(false));
            server.listen(port, '127.0.0.1', () => r(true));
        });
        if (ok) return { server, port, meldinger };
    }
    throw new Error('ingen ledig e-postport (2525, 8025, 8465) til den falske e-posttjeneren');
}

/** Meldingene til én adresse fra og med nr. `fra`, avkodet (quoted-printable og base64) så lenkene kan leses. */
function eposterTil(stub, adresse, fra = 0) {
    return stub.meldinger.slice(fra).filter((m) => new RegExp(`^To:.*${adresse.replace(/[.+]/g, '\\$&')}`, 'mi').test(m)).map((m) => {
        const qp = m.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
        const b64 = (m.match(/\n\n([A-Za-z0-9+/=\n]{40,})/g) || []).map((b) => Buffer.from(b.replace(/\s/g, ''), 'base64').toString('utf8'));
        return [qp, ...b64].join('\n');
    });
}

/** Rå forespørsel med egen Host-header (fetch nekter å sette den). */
function beMedVertsnavn(port, sti, vertsnavn, { metode = 'GET', felter } = {}) {
    return new Promise((resolve, reject) => {
        const kropp = felter ? new URLSearchParams(felter).toString() : null;
        const headere = { Host: vertsnavn };
        if (kropp !== null) {
            headere['Content-Type'] = 'application/x-www-form-urlencoded';
            headere['Content-Length'] = Buffer.byteLength(kropp);
        }
        const r = http.request({ host: '127.0.0.1', port, path: sti, method: metode, headers: headere }, (svar) => {
            let tekst = '';
            svar.setEncoding('utf8');
            svar.on('data', (d) => { tekst += d; });
            svar.on('end', () => resolve({ status: svar.statusCode, sted: svar.headers.location || null, tekst }));
        });
        r.on('error', reject);
        if (kropp !== null) r.write(kropp);
        r.end();
    });
}

async function lagOrganisasjon(navn, { smtpPort = null } = {}) {
    const slug = PREFIKS + navn + '-' + Math.random().toString(36).slice(2, 8);
    const T = await tenantsRepo.opprett({ slug, navn: `Kontotest ${navn}`, kalenderDomene: 'test.local', opprettetAv: null });
    if (smtpPort) {
        await tenantsRepo.lagreSmtpConfig(T, { aktivert: true, host: '127.0.0.1', port: smtpPort, sikker: false, fraEpost: `post@${slug}.local`, fraNavn: navn });
    }
    const admin = await usersRepo.opprettInvitasjon(T, { navn: `Admin ${navn}`, epost: `admin@${slug}.local`, rolle: 'admin' });
    await usersRepo.settPassordOgAktiver(admin.id, bcrypt.hashSync(PASSORD, 4));
    return { T, slug, B: `/t/${slug}`, navn: `Kontotest ${navn}`, admin: admin.id, adminEpost: `admin@${slug}.local` };
}

async function loggInnSomAdmin(basis, org) {
    const okt = lagOkt(basis);
    const r = await okt.post(org.B + '/logg-inn', { epost: org.adminEpost, passord: PASSORD });
    if (r.status !== 302) throw new Error(`innlogging som admin i ${org.slug} feilet`);
    okt.csrf = csrfFra((await okt.hent(org.B + '/admin-personer')).tekst);
    return okt;
}

const tokenFra = (tekst, org) => {
    const m = new RegExp(`${org.B}/invite/([a-f0-9]{64})`).exec(tekst || '');
    return m ? m[1] : null;
};
const feilboks = (tekst) => {
    const m = /<div class="melding feil">([^<]*)<\/div>/.exec(tekst || '');
    return m ? m[1].trim() : null;
};
const rad = async (org, epost) => usersRepo.finnVedEpost(org.T, epost);
const konto = async (epost) => usersRepo.finnKontoVedEpost(epost);

async function kjor(basis, port, stub, A, B, C, masterEpost) {
    const r = Math.random().toString(36).slice(2, 8);
    // De nye sidene, til tilgjengelighetssjekken til slutt (crawleren når dem ikke).
    const sider = [];
    const husk = (navn, svar) => { sider.push([navn, svar.tekst]); return svar; };
    const adminA = await loggInnSomAdmin(basis, A);
    const adminB = await loggInnSomAdmin(basis, B);
    const adminC = await loggInnSomAdmin(basis, C);
    const inviter = (okt, org, navn, epost, rolle = 'member') =>
        okt.post(org.B + '/admin-personer/inviter', { csrf: okt.csrf, navn, epost, rolle });

    // ---------------------------------------------------------------
    overskrift('En invitasjon på e-post bekrefter kontoen');
    // ---------------------------------------------------------------
    const perEpost = `per-${r}@${A.slug}.local`;
    const inv = await inviter(adminA, A, 'Per', perEpost);
    const sideA = await adminA.hent(inv.sted || '/');
    const perEposter = eposterTil(stub, perEpost);
    const perToken = tokenFra(perEposter[0], A);
    sjekk('sendt på e-post: lenken står i e-posten, ikke på siden til admin',
        [/epostSendt=1/.test(inv.sted || ''), perEposter.length, !!perToken, tokenFra(sideA.tekst, A), sideA.tekst.includes(nb['konto.invitasjonSendt'].replace('{navn}', 'Per'))],
        [true, 1, true, null, true]);
    const per = lagOkt(basis);
    const invSide = husk('invitasjon, ny person', await per.hent(`${A.B}/invite/${perToken}`));
    sjekk('ny person: siden ber om et nytt passord', [invSide.status, invSide.tekst.includes('name="passordGjenta"'), invSide.tekst.includes('value="eksisterende"')], [200, true, false]);
    const satt = await per.post(`${A.B}/invite/${perToken}`, { passord: PASSORD, passordGjenta: PASSORD });
    sjekk('passordet satt via e-postlenken: logget inn, og kontoen er bekreftet',
        [satt.status, satt.sted, !!(await konto(perEpost)).bekreftet], [302, `${A.B}/`, true]);

    // ---------------------------------------------------------------
    overskrift('En bekreftet konto legges til i en ny organisasjon med én gang');
    // ---------------------------------------------------------------
    const forLagtTil = stub.meldinger.length;
    const lagtTil = await inviter(adminB, B, 'Per i B', perEpost.toUpperCase());
    const perB = await rad(B, perEpost);
    const lagtTilEposter = eposterTil(stub, perEpost, forLagtTil);
    sjekk('aktiv med én gang, samme konto, ingen invitasjonslenke',
        [/lagtTilId=\d+/.test(lagtTil.sted || ''), perB && perB.status, perB && perB.konto_id === (await konto(perEpost)).id, perB && perB.invite_token],
        [true, 'active', true, null]);
    sjekk('personen får e-post om det, med lenke til innloggingen i den nye organisasjonen',
        [lagtTilEposter.length, lagtTilEposter.some((e) => e.includes(`${B.B}/logg-inn`) && !e.includes('/invite/'))], [1, true]);
    const sideB = husk('personsiden med en delt konto', await adminB.hent(lagtTil.sted)).tekst;
    sjekk('admin ser at personen hadde en konto, og at den brukes flere steder',
        [sideB.includes(nb['konto.lagtTil'].replace('{navn}', 'Per i B')), sideB.includes(nb['konto.flereOrg'])], [true, true]);
    const [[logg]] = await pool.query("SELECT COUNT(*) AS n FROM aktivitetslogg WHERE tenant_id = ? AND handling = 'person.lagtTil'", [B.T]);
    sjekk('aktivitetsloggen sier at personen ble lagt til', Number(logg.n), 1);
    const perOktB = lagOkt(basis);
    const perInnB = await perOktB.post(B.B + '/logg-inn', { epost: perEpost, passord: PASSORD });
    sjekk('logger inn i den nye organisasjonen med passordet de har, og kan bytte til den andre',
        [perInnB.status, perInnB.sted, (await perOktB.hent(B.B + '/')).tekst.includes('href="/logg-inn/velg"')], [302, `${B.B}/`, true]);
    sjekk('samme person to ganger i samme organisasjon avvises', (await inviter(adminB, B, 'Per igjen', perEpost)).sted, `${B.B}/admin-personer?feil=finnes`);

    // ---------------------------------------------------------------
    overskrift('Innloggingen på showflow.church: e-post og passord, så organisasjonen');
    // ---------------------------------------------------------------
    const global = lagOkt(basis);
    const skjema = husk('innloggingen på showflow.church', await global.hent('/logg-inn'));
    sjekk('skjemaet ber om e-post og passord', [skjema.status, skjema.tekst.includes('name="passord"')], [200, true]);
    const feilPassord = husk('innloggingen med feilmelding', await global.post('/logg-inn', { epost: perEpost, passord: 'feil-passord' }));
    const ukjent = await global.post('/logg-inn', { epost: `ingen-${r}@${A.slug}.local`, passord: 'feil-passord' });
    sjekk('feil passord og ukjent e-post gir samme svar, uten organisasjoner',
        [feilPassord.status, feilboks(feilPassord.tekst), feilboks(ukjent.tekst) === feilboks(feilPassord.tekst), feilPassord.tekst.includes(`/t/${A.slug}`)],
        [200, nb['innlogging.feilPassord'], true, false]);
    // Svartiden: en ukjent e-post skal ta like lang tid som et feil passord (bcrypt på begge).
    const tid = async (epost) => {
        const malt = [];
        for (let i = 0; i < 3; i++) {
            const t0 = process.hrtime.bigint();
            await lagOkt(basis).post('/logg-inn', { epost, passord: 'feil-passord' });
            malt.push(Number(process.hrtime.bigint() - t0) / 1e6);
        }
        return malt.sort((x, y) => x - y)[1];
    };
    const tidKjent = await tid(perEpost);
    const tidUkjent = await tid(`ingen-${r}@${A.slug}.local`);
    sjekk(`ukjent e-post bruker like lang tid som feil passord (${Math.round(tidUkjent)} mot ${Math.round(tidKjent)} ms)`, tidUkjent > tidKjent * 0.4, true);
    await pool.query('UPDATE kontoer SET feilede_innlogginger = 0 WHERE epost = ?', [perEpost]);
    await tenantsRepo.lagreVisningsnavn(B.T, { siteNavn: 'Bergen teknikk', siteUndertekst: '' });
    const riktig = await global.post('/logg-inn', { epost: perEpost, passord: PASSORD });
    const valg = husk('valg av organisasjon', await global.hent('/logg-inn/velg'));
    const ider = [...valg.tekst.matchAll(/name="id" value="(\d+)"/g)].map((m) => Number(m[1]));
    const perA = await rad(A, perEpost);
    sjekk('riktig passord: begge organisasjonene, og bare de — med navnet personen kjenner',
        [riktig.sted, ider.sort(), valg.tekst.includes(`>${A.navn}<`), valg.tekst.includes('>Bergen teknikk<'), valg.tekst.includes(`>${B.navn}<`), valg.tekst.includes(C.navn), valg.tekst.includes('class="mote-dato">Showflow<')],
        ['/logg-inn/velg', [perA.id, perB.id].sort(), true, true, true, false, false]);
    const valgCsrf = csrfFra(valg.tekst);
    const utenCsrf = await global.post('/logg-inn/velg', { id: perB.id });
    sjekk('uten CSRF: ingen innlogging', [utenCsrf.sted, (await global.hent(B.B + '/')).status], ['/logg-inn', 302]);
    const fremmed = await global.post('/logg-inn/velg', { csrf: valgCsrf, id: C.admin });
    sjekk('en annens rad (id fra et annet sted): ingen innlogging', [fremmed.sted, (await global.hent(C.B + '/admin')).status], ['/logg-inn/velg', 302]);
    const velgB = await global.post('/logg-inn/velg', { csrf: valgCsrf, id: perB.id });
    const iB = await global.hent(B.B + '/');
    sjekk('valgt organisasjon: inne, med «Bytt organisasjon» i menyen',
        [velgB.sted, iB.status, iB.tekst.includes('href="/logg-inn/velg"')], [`${B.B}/`, 200, true]);
    sjekk('økten gjelder bare den valgte organisasjonen', (await global.hent(A.B + '/')).status, 302);
    await global.post('/logg-inn/velg', { csrf: csrfFra((await global.hent('/logg-inn/velg')).tekst), id: perA.id });
    sjekk('byttet til den andre: inne der, ute av den første', [(await global.hent(A.B + '/')).status, (await global.hent(B.B + '/')).status], [200, 302]);
    await global.hent(A.B + '/logg-ut');
    sjekk('logget ut: valget er borte', (await global.hent('/logg-inn/velg')).sted, '/logg-inn');

    // Bare én organisasjon: rett inn.
    const kariEpost = `kari-${r}@${A.slug}.local`;
    const kari = await usersRepo.opprettInvitasjon(A.T, { navn: 'Kari', epost: kariEpost, rolle: 'member' });
    await usersRepo.settPassordOgAktiver(kari.id, bcrypt.hashSync(PASSORD, 4));
    const kariOkt = lagOkt(basis);
    sjekk('med i bare én organisasjon: rett inn, og ingen «Bytt organisasjon»',
        [(await kariOkt.post('/logg-inn', { epost: kariEpost, passord: PASSORD })).sted, (await kariOkt.hent(A.B + '/')).tekst.includes('href="/logg-inn/velg"')],
        [`${A.B}/`, false]);
    sjekk('en ingen-organisasjon-konto kommer ikke inn', (await lagOkt(basis).post('/logg-inn', { epost: `ingen-${r}@${A.slug}.local`, passord: PASSORD })).status, 200);

    // Tofaktor på kontoen.
    const hemmelighet = totp.lagHemmelighet();
    await usersRepo.settTotpHemmelighet(A.T, kari.id, tofaktor.krypterHemmelighet(hemmelighet));
    await usersRepo.aktiverTotp(A.T, kari.id, '');
    const tf = lagOkt(basis);
    const forsteSteg = await tf.post('/logg-inn', { epost: kariEpost, passord: PASSORD });
    const kodeSide = husk('tofaktor på showflow.church', await tf.hent('/logg-inn/kode'));
    sjekk('tofaktor: passordet alene gir ingen organisasjon',
        [forsteSteg.sted, kodeSide.status, kodeSide.tekst.includes('name="kode"'), (await tf.hent(A.B + '/')).status, (await tf.hent('/logg-inn/velg')).sted],
        ['/logg-inn/kode', 200, true, 302, '/logg-inn']);
    const feilKode = await tf.post('/logg-inn/kode', { kode: '000000' === totp.kodeFor(hemmelighet, Math.floor(Date.now() / 30000)) ? '111111' : '000000' });
    sjekk('feil kode avvises', [feilKode.status, feilboks(feilKode.tekst)], [200, nb['innlogging.feilKode']]);
    const riktigKode = await tf.post('/logg-inn/kode', { kode: totp.kodeFor(hemmelighet, Math.floor(Date.now() / 30000)) });
    sjekk('riktig kode: inne', [riktigKode.sted, (await tf.hent(A.B + '/')).status], [`${A.B}/`, 200]);
    await usersRepo.slaAvTotp(A.T, kari.id);

    // «Glemt passord» går bare på e-post: det nye passordet er bekreftet.
    sjekk('passord satt av admin er ikke bekreftet', !!(await konto(kariEpost)).bekreftet, false);
    const forGlemt = stub.meldinger.length;
    await lagOkt(basis).post(A.B + '/glemt-passord', { epost: kariEpost });
    const glemtToken = tokenFra(eposterTil(stub, kariEpost, forGlemt)[0], A);
    const glemt = lagOkt(basis);
    const glemtSatt = await glemt.post(`${A.B}/invite/${glemtToken}`, { passord: 'Karis-eget-1', passordGjenta: 'Karis-eget-1' });
    sjekk('«Glemt passord»: lenken på e-post, nytt passord satt, og kontoen er bekreftet',
        [!!glemtToken, glemtSatt.sted, !!(await konto(kariEpost)).bekreftet], [true, `${A.B}/`, true]);

    // ---------------------------------------------------------------
    overskrift('Et passord admin kan kjenne, åpner aldri en ny organisasjon');
    // ---------------------------------------------------------------
    // C har ikke e-post: lenken vises for admin, som kan bruke den selv.
    const veraEpost = `vera-${r}@${A.slug}.local`;
    const invC = await inviter(adminC, C, 'Vera', veraEpost);
    const veraTokenC = tokenFra((await adminC.hent(invC.sted)).tekst, C);
    sjekk('uten e-post: lenken vises for admin', [!!veraTokenC, /epostSendt/.test(invC.sted || '')], [true, false]);
    await lagOkt(basis).post(`${C.B}/invite/${veraTokenC}`, { passord: 'Kjent-av-admin-1', passordGjenta: 'Kjent-av-admin-1' });
    sjekk('passord satt via en lenke admin har sett: ikke bekreftet', !!(await konto(veraEpost)).bekreftet, false);
    const forVera = stub.meldinger.length;
    const invVeraA = await inviter(adminA, A, 'Vera i A', veraEpost);
    const veraEposter = eposterTil(stub, veraEpost, forVera);
    const veraTokenA = tokenFra(veraEposter[0], A);
    sjekk('ikke bekreftet: invitasjon på e-post, ikke lagt til med én gang',
        [/invitertId=\d+&epostSendt=1/.test(invVeraA.sted || ''), (await rad(A, veraEpost)).status, !!veraTokenA], [true, 'invited', true]);
    const vera = lagOkt(basis);
    const veraSide = husk('invitasjon, bekreft med nytt passord', await vera.hent(`${A.B}/invite/${veraTokenA}`));
    sjekk('siden ber om et NYTT passord, ikke det gamle',
        [veraSide.tekst.includes('value="eksisterende"'), veraSide.tekst.includes('name="passordGjenta"')], [false, true]);
    const medGammelt = await vera.post(`${A.B}/invite/${veraTokenA}`, { handling: 'eksisterende', passord: 'Kjent-av-admin-1' });
    sjekk('«bli med med passordet du har» med det admin kjenner: avvist', [medGammelt.status, (await rad(A, veraEpost)).status], [200, 'invited']);
    const veraNytt = await vera.post(`${A.B}/invite/${veraTokenA}`, { passord: 'Veras-eget-1', passordGjenta: 'Veras-eget-1' });
    const adminCPrøver = await lagOkt(basis).post(C.B + '/logg-inn', { epost: veraEpost, passord: 'Kjent-av-admin-1' });
    sjekk('nytt passord via e-postlenken: inne, bekreftet, og det gamle virker ikke lenger noe sted',
        [veraNytt.sted, !!(await konto(veraEpost)).bekreftet, adminCPrøver.status], [`${A.B}/`, true, 200]);

    // En lenke admin har sett, for en konto som er aktiv et annet sted: kan verken sette eller bruke.
    const olaEpost = `ola-${r}@${A.slug}.local`;
    const olaA = await usersRepo.opprettInvitasjon(A.T, { navn: 'Ola', epost: olaEpost, rolle: 'member' });
    await usersRepo.settPassordOgAktiver(olaA.id, bcrypt.hashSync('Olas-passord-1', 4));
    const invOlaC = await inviter(adminC, C, 'Ola i C', olaEpost);
    const olaTokenC = tokenFra((await adminC.hent(invOlaC.sted)).tekst, C);
    const kaprer = lagOkt(basis);
    const olaSide = husk('invitasjon som ikke kan brukes', await kaprer.hent(`${C.B}/invite/${olaTokenC}`));
    sjekk('lenken admin har sett: ingen skjema for passord, bare beskjeden',
        [olaSide.tekst.includes('name="passordGjenta"'), olaSide.tekst.includes('value="eksisterende"'), feilboks(olaSide.tekst)],
        [false, false, nb['inv.kanIkkeSetteNytt']]);
    const kapring = await kaprer.post(`${C.B}/invite/${olaTokenC}`, { passord: 'Admins-valg-1', passordGjenta: 'Admins-valg-1' });
    const kapringEks = await kaprer.post(`${C.B}/invite/${olaTokenC}`, { handling: 'eksisterende', passord: 'Olas-passord-1' });
    const olaKonto = (await rad(A, olaEpost)).konto_id;
    sjekk('...og et innsendt passord avvises: Olas passord står, og raden i C er ikke tatt i bruk',
        [kapring.status, kapringEks.status, await usersRepo.sjekkKontoPassord(olaKonto, 'Olas-passord-1'), await usersRepo.sjekkKontoPassord(olaKonto, 'Admins-valg-1'), (await rad(C, olaEpost)).status],
        [200, 200, true, false, 'invited']);

    // Bekreftet konto, invitert før den ble bekreftet: blir med med passordet de har.
    const liseEpost = `lise-${r}@${A.slug}.local`;
    const liseC = await usersRepo.opprettInvitasjon(C.T, { navn: 'Lise', epost: liseEpost, rolle: 'member' });
    const liseCToken = (await usersRepo.finn(C.T, liseC.id)).invite_token;
    const liseA = await usersRepo.opprettInvitasjon(A.T, { navn: 'Lise', epost: liseEpost, rolle: 'member' });
    await usersRepo.settPassordOgAktiver(liseA.id, bcrypt.hashSync('Lises-passord-1', 4), { bekreftet: true });
    const lise = lagOkt(basis);
    const liseSide = husk('invitasjon, bli med med passordet du har', await lise.hent(`${C.B}/invite/${liseCToken}`));
    sjekk('bekreftet konto: bli med med passordet du har (og ikke sett et nytt via en lenke admin har sett)',
        [liseSide.tekst.includes('value="eksisterende"'), liseSide.tekst.includes('name="passordGjenta"')], [true, false]);
    const liseFeil = await lise.post(`${C.B}/invite/${liseCToken}`, { handling: 'eksisterende', passord: 'feil' });
    sjekk('feil passord teller i gjettingssperren', [liseFeil.status, (await konto(liseEpost)).feilede_innlogginger], [200, 1]);
    await pool.query('UPDATE kontoer SET laast_ute_til = NOW() + INTERVAL 10 MINUTE WHERE epost = ?', [liseEpost]);
    const liseSperret = await lise.post(`${C.B}/invite/${liseCToken}`, { handling: 'eksisterende', passord: 'Lises-passord-1' });
    await pool.query('UPDATE kontoer SET laast_ute_til = NULL WHERE epost = ?', [liseEpost]);
    sjekk('mens sperren varer, hjelper ikke riktig passord heller', [liseSperret.status, (await rad(C, liseEpost)).status], [200, 'invited']);
    const liseInn = await lise.post(`${C.B}/invite/${liseCToken}`, { handling: 'eksisterende', passord: 'Lises-passord-1' });
    sjekk('riktig passord: med, inne og telleren nullstilt',
        [liseInn.sted, (await rad(C, liseEpost)).status, (await konto(liseEpost)).feilede_innlogginger, await usersRepo.sjekkKontoPassord((await konto(liseEpost)).id, 'Lises-passord-1')],
        [`${C.B}/`, 'active', 0, true]);

    // En adresse som bare ligner: en admin (kanskje med et eget domene) inviterer en variant av adressen
    // til en bekreftet konto. Den skal verken legges til med én gang eller kunne sette passordet.
    const monaEpost = `mona-${r}@${A.slug}.local`;
    const monaA = await usersRepo.opprettInvitasjon(A.T, { navn: 'Mona', epost: monaEpost, rolle: 'member' });
    await usersRepo.settPassordOgAktiver(monaA.id, bcrypt.hashSync('Monas-passord-1', 4), { bekreftet: true });
    const variantEpost = monaEpost.replace('mona', 'móna');
    const variantInv = await inviter(adminB, B, 'Móna', variantEpost);
    const variantId = Number((/invitertId=(\d+)/.exec(variantInv.sted || '') || [])[1]);
    const variant = await usersRepo.finn(B.T, variantId);
    sjekk('en adresse som bare ligner på en bekreftet konto: ikke lagt til, og en egen konto',
        [/lagtTilId/.test(variantInv.sted || ''), variant.status, variant.konto_id === (await konto(monaEpost)).id, !!variant.passord_hash, !!variant.konto_bekreftet],
        [false, 'invited', false, false, false]);
    const variantSatt = await lagOkt(basis).post(`${B.B}/invite/${variant.invite_token}`, { passord: 'Falskt-passord-1', passordGjenta: 'Falskt-passord-1' });
    const monaKonto = await konto(monaEpost);
    sjekk('passordet som settes via den lignende adressen, rører ikke den ekte kontoen',
        [variantSatt.status, await usersRepo.sjekkKontoPassord(monaKonto.id, 'Monas-passord-1'), await usersRepo.sjekkKontoPassord(monaKonto.id, 'Falskt-passord-1'), (await lagOkt(basis).post(A.B + '/logg-inn', { epost: monaEpost, passord: 'Falskt-passord-1' })).status],
        [302, true, false, 200]);

    // ---------------------------------------------------------------
    overskrift('En konto som brukes et annet sted: bare personen selv og master-admin');
    // ---------------------------------------------------------------
    const perIB = await rad(B, perEpost);
    const handling = (sti, felt = {}) => adminB.post(`${B.B}/admin-personer/${sti}`, { csrf: adminB.csrf, id: perIB.id, ...felt });
    const lagre = (felt) => handling('lagre', { navn: 'Per i B', epost: perEpost, rolle: 'member', ...felt });
    const stengt = [
        (await handling('nytt-passord')).sted, (await handling('las-opp')).sted, (await handling('tofaktor-av')).sted,
        (await lagre({ nyttPassord: 'Admin-velger-1' })).sted,
    ];
    sjekk('organisasjonens admin: passordlenke, opplåsing, tofaktor av og nytt passord avvises',
        stengt, [`${B.B}/admin-personer?feil=delt`, `${B.B}/admin-personer?feil=delt`, `${B.B}/admin-personer?feil=delt`, `${B.B}/admin-personer?rediger=${perIB.id}&feil=delt`]);
    sjekk('...passordet er urørt, og ingen lenke er laget',
        [await usersRepo.sjekkKontoPassord(perIB.konto_id, PASSORD), (await rad(B, perEpost)).invite_token], [true, null]);
    sjekk('e-posten kan ikke endres, heller ikke til en annens konto',
        [(await lagre({ epost: `ny-${r}@${B.slug}.local` })).sted, (await lagre({ epost: kariEpost })).sted, (await konto(perEpost)).id === perIB.konto_id],
        [`${B.B}/admin-personer?rediger=${perIB.id}&feil=epostDelt`, `${B.B}/admin-personer?rediger=${perIB.id}&feil=epostOpptatt`, true]);
    const navnEndret = await lagre({ navn: 'Per Bergen' });
    sjekk('navn og rolle i organisasjonen kan admin fortsatt endre', [navnEndret.sted, (await rad(B, perEpost)).navn], [`${B.B}/admin-personer`, 'Per Bergen']);
    const redigering = husk('redigering av en delt konto', await adminB.hent(`${B.B}/admin-personer?rediger=${perIB.id}`)).tekst;
    sjekk('redigeringen: e-posten låst, ikke noe passordfelt',
        [/id="epost"[^>]*readonly/.test(redigering), redigering.includes('name="nyttPassord"')], [true, false]);
    await handling('deaktiver');
    const perEtterDeaktivering = lagOkt(basis);
    sjekk('deaktivert i én organisasjon: fortsatt inne i den andre, og bare den vises',
        [(await lagOkt(basis).post(A.B + '/logg-inn', { epost: perEpost, passord: PASSORD })).sted, (await perEtterDeaktivering.post('/logg-inn', { epost: perEpost, passord: PASSORD })).sted],
        [`${A.B}/`, `${A.B}/`]);
    await handling('reaktiver');

    const master = lagOkt(basis);
    await master.post('/master/logg-inn', { epost: masterEpost, passord: PASSORD });
    const masterCsrf = csrfFra((await master.hent(`${A.B}/admin-personer`)).tekst);
    const veraA = await rad(A, veraEpost);
    const masterSatt = await master.post(`${A.B}/admin-personer/lagre`, { csrf: masterCsrf, id: veraA.id, navn: 'Vera i A', epost: veraEpost, rolle: 'member', nyttPassord: 'Satt-av-master-1' });
    sjekk('master-admin kan sette passordet på en delt konto (og det er da ikke bekreftet)',
        [masterSatt.sted, await usersRepo.sjekkKontoPassord(veraA.konto_id, 'Satt-av-master-1'), !!(await konto(veraEpost)).bekreftet],
        [`${A.B}/admin-personer?passordSatt=${veraA.id}`, true, false]);

    // ---------------------------------------------------------------
    overskrift('Gjettingssperren er kontoens');
    // ---------------------------------------------------------------
    const sperretEpost = `sperret-${r}@${A.slug}.local`;
    const sa = await usersRepo.opprettInvitasjon(A.T, { navn: 'Sperret', epost: sperretEpost, rolle: 'member' });
    await usersRepo.settPassordOgAktiver(sa.id, bcrypt.hashSync(PASSORD, 4));
    const sb = await usersRepo.opprettInvitasjon(B.T, { navn: 'Sperret', epost: sperretEpost, rolle: 'member' });
    await usersRepo.aktiverRad(sb.id);
    const gjetter = lagOkt(basis);
    for (let i = 0; i < 5; i++) await gjetter.post(A.B + '/logg-inn', { epost: sperretEpost, passord: 'feil' + i });
    const iB2 = await lagOkt(basis).post(B.B + '/logg-inn', { epost: sperretEpost, passord: PASSORD });
    const globalt = await lagOkt(basis).post('/logg-inn', { epost: sperretEpost, passord: PASSORD });
    sjekk('fem feil i A: riktig passord avvises også i B og på showflow.church',
        [iB2.status, globalt.status, /prøv igjen om/i.test(iB2.tekst), /prøv igjen om/i.test(globalt.tekst)], [200, 200, true, true]);
    await pool.query('UPDATE kontoer SET laast_ute_til = NULL, sperret = TRUE WHERE epost = ?', [sperretEpost]);
    sjekk('en sperret konto: avvist i organisasjonen og på showflow.church, også med riktig passord',
        [(await lagOkt(basis).post(B.B + '/logg-inn', { epost: sperretEpost, passord: PASSORD })).status, (await lagOkt(basis).post('/logg-inn', { epost: sperretEpost, passord: PASSORD })).status],
        [200, 200]);

    // ---------------------------------------------------------------
    overskrift('Eget domene: organisasjonen velges av adressen');
    // ---------------------------------------------------------------
    const domene = `kto-${r}.no`;
    await tenantsRepo.settCustomDomain(B.T, domene, new Set());
    const egenSide = await beMedVertsnavn(port, '/logg-inn', domene);
    const egenInn = await beMedVertsnavn(port, '/logg-inn', domene, { metode: 'POST', felter: { epost: perEpost, passord: PASSORD } });
    sjekk('på egendomenet: organisasjonens egen innlogging, og rett inn uten valg',
        [egenSide.status, egenSide.tekst.includes('glemt-passord'), egenSide.tekst.includes('action="/logg-inn/velg"'), egenInn.status, egenInn.sted],
        [200, true, false, 302, '/']);
    sjekk('ingen organisasjonsvalg på egendomenet', (await beMedVertsnavn(port, '/logg-inn/velg', domene)).status, 404);
    await tenantsRepo.settCustomDomain(B.T, '', new Set());

    // ---------------------------------------------------------------
    overskrift('Demoen kobler seg aldri til ekte kontoer');
    // ---------------------------------------------------------------
    const besok = lagOkt(basis);
    const csrfDemo = csrfFra((await besok.hent('/demo')).tekst);
    const demoStart = await besok.post('/demo', { csrf: csrfDemo, persona: 'admin', lang: 'nb' });
    const demoSlug = (/^\/t\/(demo-[0-9a-f]+)\//.exec(demoStart.sted || '') || [])[1];
    if (!demoSlug) throw new Error('demoen ble ikke laget');
    const demoTenant = await tenantsRepo.hentTenantVedSlug(demoSlug);
    demoer.push(demoTenant.id);
    const demoCsrf = csrfFra((await besok.hent(`/t/${demoSlug}/admin-personer`)).tekst);
    const demoInv = await besok.post(`/t/${demoSlug}/admin-personer/inviter`, { csrf: demoCsrf, navn: 'Per', epost: perEpost, rolle: 'member' });
    const demoRad = await usersRepo.finnVedEpost(demoTenant.id, perEpost);
    const demoSide = (await besok.hent(demoInv.sted || '/')).tekst;
    sjekk('en bekreftet konto lagt inn i en demo: vanlig invitasjon, ingen konto, ingenting røpes',
        [/invitertId=/.test(demoInv.sted || ''), demoRad && demoRad.status, demoRad && demoRad.konto_id, demoSide.includes(nb['konto.lagtTil'].replace('{navn}', 'Per'))],
        [true, 'invited', null, false]);
    sjekk('...og demoen står ikke i Pers liste', (await usersRepo.medlemskap((await konto(perEpost)).id)).some((m) => m.tenant_id === demoTenant.id), false);

    // ---------------------------------------------------------------
    overskrift('Sletting: kontoen går med den siste raden');
    // ---------------------------------------------------------------
    const kariKonto = (await konto(kariEpost)).id;
    await adminA.post(`${A.B}/admin-personer/slett`, { csrf: adminA.csrf, id: kari.id });
    await adminA.post(`${A.B}/admin-personer/slett`, { csrf: adminA.csrf, id: perA.id });
    sjekk('slettet i den eneste organisasjonen: kontoen er borte; slettet i én av to: den står',
        [await usersRepo.finnKonto(kariKonto), !!(await konto(perEpost)), (await lagOkt(basis).post('/logg-inn', { epost: perEpost, passord: PASSORD })).sted],
        [null, true, `${B.B}/`]);

    // ---------------------------------------------------------------
    overskrift('MSP-admin som også er person i en organisasjon (samme e-post)');
    // ---------------------------------------------------------------
    const msp = lagOkt(basis);
    await msp.post('/master/logg-inn', { epost: masterEpost, passord: PASSORD });
    const SUPPORT = '(support)';
    const designStatus = async (org) => (await msp.hent(org.B + '/design')).status;
    sjekk('uten egen rad: support-brukeren, uten design', [await designStatus(A), (await msp.hent(A.B + '/varsler')).tekst.includes(SUPPORT)], [403, true]);

    // Slik det skal virke: MSP-adminen legger til seg selv som designer, og kan motta bestillinger med én gang.
    const F = await lagOrganisasjon('f', { smtpPort: stub.port });
    const fCsrf = csrfFra((await msp.hent(F.B + '/admin-personer')).tekst);
    const forSelv = stub.meldinger.length;
    const selvInv = await msp.post(F.B + '/admin-personer/inviter', { csrf: fCsrf, navn: 'MSP Designer', epost: masterEpost, rolle: 'member', designSkjema: '1', erDesigner: '1' });
    const selvRad = await rad(F, masterEpost);
    sjekk('MSP-adminen legger til seg selv: aktiv med én gang, uten invitasjon og uten e-post',
        [selvInv.sted, selvRad.status, selvRad.invite_token, stub.meldinger.length - forSelv], [`${F.B}/admin-personer?lagtTilSelv=1`, 'active', null, 0]);
    const selvMelding = (await msp.hent(selvInv.sted)).tekst;
    sjekk('...med en melding som stemmer: ikke at personen «hadde en konto» fra før',
        [selvMelding.includes(nb['konto.lagtTilSelv']), selvMelding.includes(nb['konto.lagtTil'].split('{navn}')[1])], [true, false]);
    const selvDesign = await msp.hent(F.B + '/design');
    sjekk('...og er designer med en gang: siden, menypunktet og varsel om nye bestillinger',
        [selvDesign.status, selvDesign.tekst.includes(`href="${F.B}/design"`), (await usersRepo.hentDesignere(F.T)).includes(selvRad.id)], [200, true, true]);
    const forAnnen = stub.meldinger.length;
    const annenInv = await msp.post(F.B + '/admin-personer/inviter', { csrf: fCsrf, navn: 'Noen Andre', epost: `andre-${r}@${F.slug}.local`, rolle: 'member' });
    sjekk('MSP-adminen inviterer en annen: vanlig invitasjon på e-post',
        [/invitertId=\d+&epostSendt=1/.test(annenInv.sted || ''), stub.meldinger.length - forAnnen], [true, 1]);
    const adminFOkt = await loggInnSomAdmin(basis, F);
    sjekk('en vanlig admin kan ikke late som: samme regel gjelder ikke uten master-økten',
        /lagtTilId/.test((await adminFOkt.post(F.B + '/admin-personer/inviter', { csrf: adminFOkt.csrf, navn: 'Falsk', epost: `falsk-${r}@${F.slug}.local`, rolle: 'admin' })).sted || ''), false);
    // Rollen teller der den brukes: en «Bruker» kan ikke endre en admin, men MSP-adminen kan, også med egen rad.
    const endreAdmin = await msp.post(F.B + '/admin-personer/lagre', { csrf: fCsrf, id: F.admin, navn: 'Admin f', epost: F.adminEpost, rolle: 'admin' });
    sjekk('...og beholder full tilgang, selv om raden bare er «Bruker»: kan endre en admin', [selvRad.rolle, endreAdmin.sted], ['member', `${F.B}/admin-personer`]);

    // Varslene: en bestilling kommer inn, og MSP-adminen får vite det og kan ta den.
    await usersRepo.settDesignTilgang(F.T, F.admin, { kanBestille: true, erDesigner: false });
    const nySkjema = new FormData();
    nySkjema.append('csrf', csrfFra((await adminFOkt.hent(F.B + '/design/ny')).tekst));
    nySkjema.append('type', 'plakat');
    nySkjema.append('tittel', 'Plakat fra kunden');
    nySkjema.append('beskrivelse', 'Til søndag');
    const nyBestilling = await adminFOkt.post(F.B + '/design/ny', nySkjema);
    const bestillingId = Number((/\/design\/(\d+)/.exec(nyBestilling.sted || '') || [])[1]);
    const antallVarsler = async (id) => Number((await pool.query('SELECT COUNT(*) AS n FROM varsler WHERE tenant_id = ? AND user_id = ? AND lest = FALSE', [F.T, id]))[0][0].n);
    // Den skjulte raden ble laget da MSP-adminen åpnet organisasjonen, før raden fantes. Den skal ikke få noe.
    const [[skjultRad]] = await pool.query('SELECT id FROM users WHERE tenant_id = ? AND skjult = TRUE', [F.T]);
    const varselSide = await msp.hent(F.B + '/varsler');
    sjekk('en ny bestilling: varsel til MSP-adminens egen rad, synlig i bjella, og ingenting til den skjulte raden',
        [bestillingId > 0, await antallVarsler(selvRad.id), varselSide.tekst.includes('Plakat fra kunden'), await antallVarsler(skjultRad.id)], [true, 1, true, 0]);
    const egenBestilling = await msp.hent(`${F.B}/design/${bestillingId}`);
    const startet = await msp.post(`${F.B}/design/${bestillingId}/status`, { csrf: csrfFra(egenBestilling.tekst), handling: 'start' });
    const [[iArbeid]] = await pool.query('SELECT status FROM design_bestillinger WHERE id = ?', [bestillingId]);
    const adminFVarsel = (await adminFOkt.hent(F.B + '/varsler')).tekst;
    sjekk('...kan ta oppdraget, og bestilleren får beskjed fra personen, ikke fra «support»',
        [egenBestilling.status, startet.status, iArbeid.status, await antallVarsler(F.admin), adminFVarsel.includes(SUPPORT), adminFVarsel.includes('MSP Designer')], [200, 302, 'pagar', 1, false, true]);

    // Push slås på under «Min konto»: den må finnes for den som har en egen rad.
    const minKontoF = await msp.hent(F.B + '/min-konto');
    const profilF = (await msp.hent(F.B + '/design')).tekst;
    sjekk('med egen rad: «Min konto» virker, med push-oppsettet, og står i profilmenyen',
        [minKontoF.status, minKontoF.tekst.includes('data-push-kort'), profilF.includes(`href="${F.B}/min-konto"`)], [200, true, true]);
    sjekk('uten egen rad: «Min konto» er fortsatt stengt for MSP-økten',
        [(await msp.hent(B.B + '/min-konto')).status, (await msp.hent(B.B + '/admin')).tekst.includes(`href="${B.B}/min-konto"`)], [302, false]);
    const sprakCsrf = csrfFra(minKontoF.tekst);
    await msp.post(F.B + '/min-konto/sprak', { csrf: sprakCsrf, sprak: 'en', tilbake: F.B + '/' });
    sjekk('språket følger personens rad her, ikke andre organisasjoner',
        [(await usersRepo.finn(F.T, selvRad.id)).sprak, (await msp.hent(F.B + '/design')).tekst.includes('<html lang="en"'), (await msp.hent(B.B + '/admin')).tekst.includes('<html lang="en"')], ['en', true, false]);
    await msp.post(F.B + '/min-konto/sprak', { csrf: sprakCsrf, sprak: 'nb', tilbake: F.B + '/' });

    const forMsp = stub.meldinger.length;
    const mspInv = await adminA.post(A.B + '/admin-personer/inviter', { csrf: adminA.csrf, navn: 'MSP Selv', epost: masterEpost, rolle: 'member', designSkjema: '1', erDesigner: '1' });
    sjekk('admin krysser av MSP-adminens e-post som designer: invitert, ikke aktiv ennå, så ingen design', [/invitertId=/.test(mspInv.sted || ''), await designStatus(A)], [true, 403]);
    const mspToken = tokenFra(eposterTil(stub, masterEpost, forMsp)[0], A);
    await lagOkt(basis).post(`${A.B}/invite/${mspToken}`, { passord: 'Mitt-eget-passord-1', passordGjenta: 'Mitt-eget-passord-1' });
    const mspRad = await rad(A, masterEpost);
    const mspForside = await msp.hent(A.B + '/varsler');
    sjekk('aktiv rad med samme e-post: MSP-adminen ER den personen, og har design',
        [mspRad.status, await designStatus(A), mspForside.tekst.includes('MSP Selv'), mspForside.tekst.includes(SUPPORT)], ['active', 200, true, false]);
    sjekk('...med menypunktet, og varsel om nye bestillinger',
        [(await msp.hent(A.B + '/design')).tekst.includes(`href="${A.B}/design"`), (await usersRepo.hentDesignere(A.T)).includes(mspRad.id)], [true, true]);
    sjekk('...og beholder full tilgang, selv om raden bare er «Bruker»', [mspRad.rolle, (await msp.hent(A.B + '/admin-sso')).status], ['member', 200]);
    const adminARad = await rad(A, A.adminEpost);
    const bestilling = await designRepo.opprett(A.T, { bestiltAv: adminARad.id, meetingId: null, type: 'plakat', tittel: 'Plakat til designeren', beskrivelse: '', frist: '' });
    const bestillingSide = await msp.hent(`${A.B}/design/${bestilling}`);
    sjekk('ser bestillinger fra andre som designer', [bestillingSide.status, bestillingSide.tekst.includes('Plakat til designeren')], [200, true]);
    const mspVanlig = lagOkt(basis);
    await mspVanlig.post(A.B + '/logg-inn', { epost: masterEpost, passord: 'Mitt-eget-passord-1' });
    sjekk('logget inn som personen, uten master-økten: bare det personen har',
        [(await mspVanlig.hent(A.B + '/design')).status, (await mspVanlig.hent(A.B + '/admin-sso')).status], [200, 403]);

    sjekk('en annen organisasjon uten rad: fortsatt support-brukeren, uten design', [await designStatus(B), (await msp.hent(B.B + '/varsler')).tekst.includes(SUPPORT)], [403, true]);
    // Store og små bokstaver er samme person, men bare det: en admin skal ikke kunne gjøre MSP-adminen til en annen rad.
    const medStore = await usersRepo.opprettInvitasjon(C.T, { navn: 'MSP Store', epost: masterEpost.toUpperCase(), rolle: 'member' });
    await usersRepo.aktiverRad(medStore.id);
    await usersRepo.settDesignTilgang(C.T, medStore.id, { kanBestille: false, erDesigner: true });
    sjekk('samme e-post med store bokstaver er samme person', await designStatus(C), 200);
    const D = await lagOrganisasjon('d');
    const ligner = await usersRepo.opprettInvitasjon(D.T, { navn: 'Lignende', epost: masterEpost.replace('master', 'mäster'), rolle: 'member' });
    await usersRepo.aktiverRad(ligner.id);
    await usersRepo.settDesignTilgang(D.T, ligner.id, { kanBestille: true, erDesigner: true });
    sjekk('en adresse som bare ligner: ikke samme person', [await designStatus(D), (await msp.hent(D.B + '/varsler')).tekst.includes(SUPPORT)], [403, true]);
    const E = await lagOrganisasjon('e');
    await pool.query("INSERT INTO users (tenant_id, navn, epost, rolle, status, skjult, er_designer) VALUES (?, 'Skjult', ?, 'member', 'active', TRUE, TRUE)", [E.T, masterEpost]);
    sjekk('en skjult rad med samme e-post teller ikke', await designStatus(E), 403);

    await adminA.post(A.B + '/admin-personer/deaktiver', { csrf: adminA.csrf, id: mspRad.id });
    sjekk('deaktivert: tilbake til support-brukeren, med full tilgang, uten design',
        [await designStatus(A), (await msp.hent(A.B + '/varsler')).tekst.includes(SUPPORT), (await msp.hent(A.B + '/admin-sso')).status], [403, true, 200]);
    await adminA.post(A.B + '/admin-personer/reaktiver', { csrf: adminA.csrf, id: mspRad.id });
    sjekk('reaktivert: personen igjen, med en gang', await designStatus(A), 200);

    // ---------------------------------------------------------------
    overskrift('Tilgjengelighet på de nye sidene (samme regler som test-crawl)');
    // ---------------------------------------------------------------
    sjekk('alle sidene ble hentet', sider.map(([navn, html]) => [navn, !!html && html.includes('<main')]).filter(([, ok]) => !ok), []);
    sjekk('ingen funn', sider.map(([navn, html]) => [navn, tilgjengelighetsfunn(html || '')]).filter(([, funn]) => funn.length), []);
}

(async () => {
    let kode = 0;
    let server = null;
    let stub = null;
    try {
        const gamle = await ryddBort();
        if (gamle > 0) console.log(`(ryddet bort ${gamle} testorganisasjon(er) fra en tidligere kjøring)`);
        stub = await lagSmtpStub();
        server = await startServer({ SMTP_TILLAT_INTERNE: '1' });
        const A = await lagOrganisasjon('a', { smtpPort: stub.port });
        const B = await lagOrganisasjon('b', { smtpPort: stub.port });
        const C = await lagOrganisasjon('c');
        const masterEpost = `${PREFIKS}master-${Math.random().toString(36).slice(2, 8)}@test.local`;
        await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)', [masterEpost, bcrypt.hashSync(PASSORD, 4), 'Kontomaster']);
        await kjor(server.basis, server.port, stub, A, B, C, masterEpost);
    } catch (feil) {
        teller.feil('Uventet feil under kjøring: ' + feil.stack);
    } finally {
        if (server) await server.stopp();
        if (stub) stub.server.close();
        const ryddet = await ryddBort();
        console.log(`\n(ryddet bort ${ryddet} testorganisasjon(er))`);
    }
    kode = teller.oppsummer();
    await pool.end();
    process.exit(kode);
})();
