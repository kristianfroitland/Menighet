/**
 * Skriptene i nettleseren, i en ekte nettleser (v1.72).
 *
 * Resten av testene leser HTML og databasen, så de ser aldri det skriptene på sidene gjør. Denne pakken
 * styrer Chrome (den som er installert på maskinen, gjennom playwright-core, som ikke laster ned noen
 * nettleser selv) og prøver det som før bare var prøvd for hånd:
 *  - dra og slipp i kjøreplanen, med ny innlasting for å sjekke at rekkefølgen ble lagret,
 *  - kontrollrommet: knapper og taster, uten nett (tilstanden på maskinen, sceneklokka i en annen fane over
 *    BroadcastChannel, og sendt med riktig tid etterpå), og åpnet på nytt mens serveren er nede (service workeren),
 *  - styringen som går over fra én person til en annen,
 *  - «Under møtet»-menyen og presentasjonsvisningens «Lukk».
 *
 * Kjøres med: npm run test-nettleser. Uten Chrome hoppes pakken over med en melding (ikke rødt).
 * Egen server og egne organisasjoner `zz-nett-`, som kaskaderer fra `tenants`.
 */
require('dotenv').config();
const path = require('path');
const { spawn } = require('child_process');
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const meetingsRepo = require('../src/repos/meetings');
const staffingRolesRepo = require('../src/repos/staffingRoles');
const sangerRepo = require('../src/repos/sanger');
const vedleggRepo = require('../src/repos/kjoreplanVedlegg');
const punktNotaterRepo = require('../src/repos/punktNotater');
const moteNotaterRepo = require('../src/repos/moteNotater');
const { iDag } = require('../src/helpers');
const nb = require('../locales/nb.json');
const { lagTeller, ventPaaServer, startServer } = require('./testhjelp');

const PREFIKS = 'zz-nett-';
const PASSORD = 'Testpassord123!';
// Henvendelsene og MSP-adminen innbokstesten lager, har adresser her: det er dem ryddingen sletter.
const TESTDOMENE = 'zz-nett.test';
const { sjekk, sjekkSant, overskrift, feil, oppsummer } = (() => {
    const t = lagTeller();
    return { sjekk: t.sjekk.bind(t), sjekkSant: t.sjekkSant.bind(t), overskrift: t.overskrift, feil: t.feil, oppsummer: t.oppsummer };
})();

async function ryddBort() {
    const [rader] = await pool.query('SELECT id FROM tenants WHERE slug LIKE ?', [PREFIKS + '%']);
    for (const r of rader) {
        await pool.query('DELETE FROM feillogg WHERE siste_tenant_id = ?', [r.id]);
        await pool.query('DELETE FROM tenants WHERE id = ?', [r.id]);
        // Notesidene notestativtesten lagrer: bare mappene til testens egne organisasjoner (id-en kommer fra spørringen over).
        if (Number.isInteger(r.id) && r.id > 0) {
            require('fs').rmSync(path.join(require('../src/vedlegg').LAGRINGSROT, String(r.id)), { recursive: true, force: true });
        }
    }
    await pool.query('DELETE FROM henvendelser WHERE epost LIKE ?', [`%@${TESTDOMENE}`]);
    await pool.query('DELETE FROM master_admins WHERE epost LIKE ?', [`%@${TESTDOMENE}`]);
    await pool.query('DELETE FROM feillogg WHERE sti LIKE ?', [`/t/${PREFIKS}%`]);
    const [kontoer] = await pool.query('SELECT id FROM kontoer WHERE epost LIKE ?', [`%${PREFIKS}%`]);
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
    return rader.length;
}

async function lagOrganisasjon() {
    const slug = PREFIKS + Math.random().toString(36).slice(2, 8);
    const tenantId = await tenantsRepo.opprett({ slug, navn: 'Nettlesertest', kalenderDomene: 'test.local', opprettetAv: null });
    const hash = bcrypt.hashSync(PASSORD, 4);
    const o = { tenantId, slug, B: `/t/${slug}` };
    // Medlemmet (v1.107) står bare på møtet i «Notater uten nett», så det rører ingen av de andre testene.
    for (const [nokkel, visNavn, rolle] of [['admin', 'Admin', 'admin'], ['moteleder', 'Møteleder', 'moteleder'], ['medlem', 'Mia Medlem', 'member']]) {
        const u = await usersRepo.opprettInvitasjon(tenantId, { navn: visNavn, epost: `${nokkel}@${slug}.local`, rolle });
        await usersRepo.settPassordOgAktiver(u.id, hash);
        o[nokkel] = u.id;
    }
    o.mote = await meetingsRepo.opprett(tenantId, { dato: iDag(), tid: '11:00', tittel: 'Nettlesermøte', notat: '' });
    for (const [tittel, varighetMin] of [['Første', 5], ['Andre', 10], ['Tredje', 30]]) {
        await meetingsRepo.leggTilPunkt(tenantId, o.mote, { tittel, type: 'annet', varighetMin });
    }
    o.punkter = (await meetingsRepo.finn(tenantId, o.mote)).kjoreplan.map((p) => p.id);
    // Et møte med øvelse, for bryteren mellom møtet og øvelsen (v1.75).
    o.ovMote = await meetingsRepo.opprett(tenantId, { dato: iDag(), tid: '11:00', tittel: 'Med øvelse', notat: '' });
    await meetingsRepo.leggTilPunkt(tenantId, o.ovMote, { tittel: 'Møtepunkt', type: 'annet', varighetMin: 10 });
    await meetingsRepo.settOvelse(tenantId, o.ovMote, { dato: iDag(), tid: '09:00' });
    for (const tittel of ['Lydsjekk', 'Gjennomgang']) await meetingsRepo.leggTilPunkt(tenantId, o.ovMote, { tittel, type: 'annet', varighetMin: 15, erOvelse: true });
    return o;
}

/** Serveren på en bestemt port, så den kan stoppes og startes igjen på samme adresse (som et nett som kommer tilbake). */
async function startPaPort(port) {
    const basis = `http://127.0.0.1:${port}`;
    const prosess = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
        env: Object.assign({}, process.env, { PORT: String(port), FEILLOGG_FLUSH_MS: '100', SMTP2GO_API_KEY: '' }),
        stdio: 'ignore',
    });
    if (!(await ventPaaServer(basis))) {
        prosess.kill();
        throw new Error('serveren startet ikke igjen');
    }
    return {
        basis,
        port,
        async stopp() {
            if (prosess.exitCode !== null) return;
            const ferdig = new Promise((r) => { prosess.once('exit', r); setTimeout(r, 3000); });
            prosess.kill();
            await ferdig;
        },
    };
}

const vent = (ms) => new Promise((r) => setTimeout(r, ms));
async function ventPa(fn, ms = 10000) {
    const slutt = Date.now() + ms;
    while (Date.now() < slutt) {
        const v = await fn();
        if (v) return v;
        await vent(150);
    }
    return null;
}

/** En tone på 440 Hz i to sekunder (WAV, 48 kHz mono) i en midlertidig fil, til testmikrofonen. Chrome spiller den om igjen. */
function lagToneFil() {
    const fs = require('fs');
    const os = require('os');
    const sr = 48000;
    const n = sr * 2;
    const b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32);
    b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * 440 * i) / sr)), 44 + i * 2);
    const fil = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'showflow-test-')), 'tone.wav');
    fs.writeFileSync(fil, b);
    return fil;
}

/** Med NETTLESER_BILDER=<mappe> lagres skjermbilder underveis, til å se på øyemål. Ellers gjør den ingenting. */
async function bilde(side, navn) {
    if (!process.env.NETTLESER_BILDER) return;
    await side.screenshot({ path: path.join(process.env.NETTLESER_BILDER, `${navn}.png`), fullPage: true });
}

async function loggInn(side, basis, o, nokkel) {
    await side.goto(`${basis}${o.B}/logg-inn`);
    await side.fill('input[name="epost"]', `${nokkel}@${o.slug}.local`);
    await side.fill('input[name="passord"]', PASSORD);
    await Promise.all([side.waitForNavigation(), side.click('button[type="submit"]')]);
}

/**
 * Gjester i bemanningen (v1.109): et navn som ikke er noen, kan legges til som gjest (uten konto) fra søket på møtets
 * redigering (med tastaturet) og fra velgeren i matrisen. `side` er logget inn som admin.
 */
async function kjorGjest(side, basis, o, nettleser, konsollfeil) {
    overskrift('Gjest i bemanningen (v1.109)');
    await staffingRolesRepo.opprett(o.tenantId, 'Gjestelyd');
    await staffingRolesRepo.opprett(o.tenantId, 'Gjestelys');
    const roller = await staffingRolesRepo.hentAlle(o.tenantId);
    const rolle = (navn) => roller.find((r) => r.navn === navn).id;
    const gMote = await meetingsRepo.opprett(o.tenantId, { dato: iDag(), tid: '20:00', tittel: 'Gjestemøte', notat: '' });
    const tildelt = async (rolleNavn) => (await pool.query(
        `SELECT u.navn, u.status, u.epost, t.svar FROM tildelinger t JOIN users u ON u.id = t.user_id
         WHERE t.meeting_id = ? AND t.role_id = ? ORDER BY u.navn`, [gMote, rolle(rolleNavn)]))[0]
        .map((r) => [r.navn, r.status, r.epost, r.svar]);
    const blokk = (navn) => side.locator('.rolle-blokk', { has: side.locator('.rolle-blokk-tittel', { hasText: navn }) });

    await side.goto(`${basis}${o.B}/mote/${gMote}/rediger`);
    const sok = blokk('Gjestelyd').locator('input[type="text"]');
    await sok.click();
    await sok.pressSequentially('Gjest Gjestesen');
    const knapp = blokk('Gjestelyd').locator('.bemanning-sok-gjest');
    const knappTekst = await knapp.textContent({ timeout: 5000 }).catch(() => null);
    sjekk('redigeringen: et navn som ikke er noen, gir «Legg til … som gjest» nederst i søket',
        knappTekst, nb['gjest.leggTil'].replace('{navn}', 'Gjest Gjestesen'));
    await sok.press('Enter');
    const tag = await blokk('Gjestelyd').locator('.tildeling-tag', { hasText: 'Gjest Gjestesen' }).waitFor({ timeout: 5000 }).then(() => true, () => false);
    sjekk('...Enter i søkefeltet legger til gjesten på rollen (uten å sende skjemaet), og feltet tømmes',
        [tag, side.url().endsWith('/rediger'), await sok.inputValue()], [true, true, '']);
    await Promise.all([side.waitForNavigation(), side.click('#bemanning-skjema button[type="submit"]')]);
    sjekk('...lagret: gjesten (uten e-post) står på rollen, bekreftet', await tildelt('Gjestelyd'), [['Gjest Gjestesen', 'gjest', null, 'bekreftet']]);

    // Samme navn med små bokstaver i en annen rolle: det er gjesten som finnes, merket «Gjest», ikke en ny.
    const sok2 = blokk('Gjestelys').locator('input[type="text"]');
    await sok2.click();
    await sok2.pressSequentially('gjest gjestesen');
    const rad = blokk('Gjestelys').locator('.bemanning-sok-rad', { hasText: 'Gjest Gjestesen' });
    const merke = await rad.locator('.gjest-merke').textContent({ timeout: 5000 }).catch(() => null);
    sjekk('...den samme gjesten (her med små bokstaver) står i søket, merket «Gjest», uten et nytt «Legg til som gjest»',
        [merke, await blokk('Gjestelys').locator('.bemanning-sok-gjest').count()], [nb['gjest.merke'], 0]);

    // Matrisen: feltet nederst i velgeren, Enter, krysset av, «Lagre».
    await side.goto(`${basis}${o.B}/admin/matrise`);
    await side.click(`td[data-celle][data-mote-id="${gMote}"][data-rolle-id="${rolle('Gjestelys')}"] [data-apne]`);
    await side.waitForSelector('[data-velger]:not([hidden])');
    await side.fill('[data-velger] [data-gjest-navn]', 'Matrisegjest');
    await side.press('[data-velger] [data-gjest-navn]', 'Enter');
    const kryss = side.locator('[data-velger-liste] label', { hasText: 'Matrisegjest' }).locator('input[type="checkbox"]');
    const krysset = await kryss.waitFor({ timeout: 5000 }).then(() => kryss.isChecked(), () => null);
    sjekk('matrisen: «Ny gjest» i velgeren legger gjesten i lista, krysset av', krysset, true);
    await side.click('[data-velger] [data-lagre]');
    const lagret = await ventPa(async () => (await tildelt('Gjestelys')).length > 0);
    sjekk('...og «Lagre» setter gjesten på rollen', [!!lagret, await tildelt('Gjestelys')], [true, [['Matrisegjest', 'gjest', null, 'bekreftet']]]);

    // Gjestesiden (v1.109): live uten innlogging, i en nettleser som ikke deler noe med de andre.
    const liveMote = await meetingsRepo.opprett(o.tenantId, { dato: iDag(), tid: '21:00', tittel: 'Gjestelive', notat: 'Velkommen, gjester' });
    for (const [tittel, varighetMin] of [['Åpning', 5], ['Hovedpunkt', 20]]) await meetingsRepo.leggTilPunkt(o.tenantId, liveMote, { tittel, type: 'annet', varighetMin });
    const [pa, pb] = (await meetingsRepo.finn(o.tenantId, liveMote)).kjoreplan.map((p) => p.id);
    const nokkel = require('../src/gjestelenke').lagNokkel();
    await meetingsRepo.settGjestNokkel(o.tenantId, liveMote, nokkel);
    const gjestKontekst = await nettleser.newContext();
    try {
        const gs = await gjestKontekst.newPage();
        gs.on('pageerror', (f) => konsollfeil.push(f.message));
        await gs.goto(`${basis}${o.B}/gjest/${nokkel}`);
        await bilde(gs, 'gjest-for');
        const apiNokkel = await usersRepo.lagApiNokkel(o.tenantId, o.admin);
        const neste = await fetch(`${basis}${o.B}/api/v1/live/neste?mote=${liveMote}`, { method: 'POST', headers: { Authorization: `Bearer ${apiNokkel}` } });
        const merket = await gs.waitForFunction((id) => {
            const li = document.querySelector(`[data-punkt="${id}"]`);
            return !!li && li.classList.contains('punkt-aktiv') && !document.getElementById('gjest-live').hidden;
        }, pa, { timeout: 8000 }).then(() => true, () => false);
        const vist = await gs.evaluate((id) => ({
            naa: document.getElementById('gjest-naa').textContent,
            neste: document.getElementById('gjest-neste').textContent,
            aktive: [...document.querySelectorAll('.punkt-aktiv')].map((li) => li.getAttribute('data-punkt')),
            current: document.querySelector(`[data-punkt="${id}"]`).getAttribute('aria-current'),
        }), pa);
        await bilde(gs, 'gjest-live');
        sjekk('gjestesiden uten innlogging: når styreren starter et punkt, merkes det, med «Nå» og «Neste»',
            [neste.status, merket, vist.naa, vist.neste, vist.aktive, vist.current], [200, true, 'Åpning', 'Hovedpunkt', [String(pa)], 'step']);
        await fetch(`${basis}${o.B}/api/v1/live/neste?mote=${liveMote}`, { method: 'POST', headers: { Authorization: `Bearer ${apiNokkel}` } });
        const videre = await gs.waitForFunction((id) => {
            const li = document.querySelector(`[data-punkt="${id}"]`);
            return !!li && li.classList.contains('punkt-aktiv');
        }, pb, { timeout: 8000 }).then(() => true, () => false);
        sjekk('...«Neste» igjen flytter merket', [videre, await gs.textContent('#gjest-naa'), await gs.isHidden('#gjest-neste-rad')], [true, 'Hovedpunkt', true]);
        await meetingsRepo.settGjestNokkel(o.tenantId, liveMote, null);
        const svar = await gs.reload();
        // Nettleseren her sender engelsk (en-US), og gjestesiden følger nettleserens språk.
        const en = require('../locales/en.json');
        sjekk('...lenken slått av: siden sier (på nettleserens språk) at lenken ikke virker lenger (410)',
            [svar && svar.status(), (await gs.textContent('main')).includes(en['gjest.virkerIkke']), (await gs.textContent('main')).includes('Åpning')], [410, true, false]);
    } finally {
        await gjestKontekst.close();
    }
}

/**
 * Notater i kjøreplanen uten nett (v1.107): møtet lagres på enheten når møtesiden åpnes med nett, og uten nett (serveren
 * stoppet og nettleseren uten nett) sender service workeren møtesiden til skallet, som tegner møtet fra lagringen.
 * Gir serveren som går etterpå (den stoppes og startes igjen på samme port).
 */
async function kjorUtenNett(nettleser, basis, port, o, server, konsollfeil) {
    // Stopper testen her med en feil, må serveren den har startet på nytt, også stoppes: kjor() kjenner bare den gamle.
    try {
        const { tilgjengelighetsfunn } = require('./test-crawl');
        const P = `showflow-uten-nett:${o.B}:`;
        const forTekst = (nokkel) => nb[nokkel].split('{tid}')[0];
        await staffingRolesRepo.opprett(o.tenantId, 'Uten nett-lyd');
        const lyd = (await staffingRolesRepo.hentAlle(o.tenantId)).find((r) => r.navn === 'Uten nett-lyd').id;
        const unMote = await meetingsRepo.opprett(o.tenantId, { dato: iDag(), tid: '18:00', tittel: 'Uten nett-møte', notat: 'Kom tidlig' });
        for (const [tittel, varighetMin] of [['Første', 5], ['Andre', 10], ['Tredje', 30], ['Slettes', 5]]) {
            await meetingsRepo.leggTilPunkt(o.tenantId, unMote, { tittel, type: 'annet', varighetMin });
        }
        await meetingsRepo.settTildelinger(o.tenantId, unMote, [{ roleId: lyd, userId: o.medlem }]);
        await pool.query('UPDATE meetings SET plan_publisert = 1 WHERE id = ?', [unMote]);
        const MOTE = `${basis}${o.B}/mote/${unMote}`;

        const k = await nettleser.newContext();
        const side = await k.newPage();
        side.on('pageerror', (f) => konsollfeil.push(`uten nett: ${f.message}`));
        await loggInn(side, basis, o, 'medlem');
        /** Det som er lagret på enheten for organisasjonen: { nøkkel: verdi }. */
        const lagret = () => side.evaluate((p) => Object.fromEntries(Object.keys(localStorage).filter((n) => n.startsWith(p)).map((n) => [n.slice(p.length), localStorage.getItem(n)])), P);
        const lagretMote = async () => {
            const alt = await lagret();
            const data = alt[`${o.medlem}:moter`] ? JSON.parse(alt[`${o.medlem}:moter`]) : null;
            return data ? data.moter.find((m) => m.id === unMote) || null : null;
        };

        // ---------------------------------------------------------------
        overskrift('Notater uten nett (v1.107): lagret på enheten, og skallet');
        // ---------------------------------------------------------------
        await side.goto(MOTE);
        const klar = await side.waitForFunction((t) => { const e = document.getElementById('uten-nett-status'); return e && !e.hidden && e.textContent.startsWith(t); },
            forTekst('utenNett.klar'), { timeout: 15000 }).then(() => true, () => false);
        sjekk('møtesiden sier «Klar uten nett» når møtet er lagret på enheten', klar, true);
        await bilde(side, 'uten-nett-klar');
        const m = await lagretMote();
        sjekk('...møtet med punktene ligger i nettleseren', m && m.punkter.map((p) => p.tittel), ['Første', 'Andre', 'Tredje', 'Slettes']);
        const skall = await side.evaluate(async (base) => (await caches.has('uten-nett-1')) && !!(await (await caches.open('uten-nett-1')).match(base + '/uten-nett')), o.B);
        sjekk('...og skallet ligger i service workerens lager', skall, true);
        sjekk('...og service workeren er aktiv (neste side går gjennom den)', await side.evaluate(async () => !!((await navigator.serviceWorker.getRegistration()) || {}).active), true);

        await server.stopp();
        await k.setOffline(true);
        await side.goto(MOTE).catch(() => null);
        const tegnet = await side.waitForFunction(() => /Andre/.test(document.getElementById('un-innhold') ? document.getElementById('un-innhold').textContent : ''), null, { timeout: 10000 }).then(() => true, () => false);
        sjekk('uten nett: møtesiden blir skallet, med punktene fra enheten', [tegnet, await side.evaluate(() => [...document.querySelectorAll('#un-innhold .mote-dato')].map((e) => e.textContent))],
            [true, ['Første', 'Andre', 'Tredje', 'Slettes']]);
        sjekk('...og banneret sier hvor gammel kjøreplanen er', await side.evaluate((t) => { const b = document.getElementById('un-banner'); return !!b && !b.hidden && b.textContent.startsWith(t); }, forTekst('utenNett.banner')), true);
        sjekk('...med landemerker, ledetekster og en vei tilbake', tilgjengelighetsfunn(await side.content()), []);
        await bilde(side, 'uten-nett-mote');
        await side.goto(`${basis}${o.B}/`).catch(() => null);
        const liste = await side.waitForSelector(`#un-innhold a[href$="/mote/${unMote}"]`, { timeout: 10000 }).then(() => true, () => false);
        sjekk('forsiden uten nett: lista over lagrede møter', liste, true);
        await bilde(side, 'uten-nett-liste');
        if (liste) {
            await side.click(`#un-innhold a[href$="/mote/${unMote}"]`);
            const apnet = await side.waitForFunction(() => /Tredje/.test(document.getElementById('un-innhold').textContent), null, { timeout: 10000 }).then(() => true, () => false);
            sjekk('...et trykk på møtet åpner det', apnet, true);
        }
        server = await startPaPort(port);
        await k.setOffline(false);
        const tilbake = await side.waitForSelector('#uten-nett-status', { state: 'attached', timeout: 20000 }).then(() => true, () => false);
        sjekk('nettet tilbake: skallet laster den ekte møtesiden', [tilbake, new URL(side.url()).pathname], [true, `${o.B}/mote/${unMote}`]);

        await pool.query('UPDATE meetings SET plan_publisert = 0 WHERE id = ?', [unMote]);
        await side.goto(MOTE);
        const skjultLagret = await ventPa(async () => { const mm = await lagretMote(); return mm && mm.planSkjult ? mm : null; }, 10000);
        sjekk('kjøreplanen blir et utkast: neste henting tar punktene bort fra enheten',
            [!!skjultLagret, skjultLagret && skjultLagret.punkter.length, JSON.stringify(await lagret()).includes('Tredje')], [true, 0, false]);
        const klarForUtkast = await side.waitForFunction(() => { const e = document.getElementById('uten-nett-status'); return !!e && !e.hidden; }, null, { timeout: 3000 }).then(() => true, () => false);
        sjekk('...og møtesiden sier ikke «Klar uten nett» om en kjøreplan medlemmet ikke får se', klarForUtkast, false);
        await pool.query('UPDATE meetings SET plan_publisert = 1 WHERE id = ?', [unMote]);

        await side.goto(`${basis}${o.B}/logg-ut`);
        await side.waitForLoadState('load');
        sjekk('utlogging: ingenting lagret for uten nett igjen', await ventPa(async () => Object.keys(await lagret()).length === 0, 5000), true);

        // ---------------------------------------------------------------
        overskrift('Notater uten nett (v1.107): skrive og sende');
        // ---------------------------------------------------------------
        const feilFor = konsollfeil.length;
        const punkt = Object.fromEntries((await meetingsRepo.finn(o.tenantId, unMote)).kjoreplan.map((p) => [p.tittel, p.id]));
        const notatIDb = async (pid) => ((await pool.query('SELECT notat FROM punkt_notater WHERE user_id = ? AND kjoreplan_item_id = ?', [o.medlem, pid]))[0][0] || {}).notat || null;
        const ko = async () => JSON.parse((await lagret())[`${o.medlem}:ko`] || '[]');
        const felt = (tittel) => `#punkt-${punkt[tittel]} textarea`;
        await loggInn(side, basis, o, 'medlem');
        await side.goto(MOTE);
        await side.waitForFunction(() => { const e = document.getElementById('uten-nett-status'); return e && !e.hidden; }, null, { timeout: 15000 }).catch(() => null);
        await server.stopp();
        await k.setOffline(true);
        await side.goto(MOTE).catch(() => null);
        const harFelt = await side.waitForSelector(felt('Andre'), { timeout: 10000 }).then(() => true, () => false);
        sjekk('uten nett: «Mitt notat» er et tekstfelt på hvert punkt', harFelt, true);
        if (!harFelt) {
            server = await startPaPort(port);
            await k.close();
            return server;
        }
        await side.fill(felt('Andre'), 'Ipad-notat');
        const lokalt = await side.waitForFunction(([sel, t]) => { const e = document.querySelector(sel); return e && e.textContent === t; },
            [`#punkt-${punkt.Andre} .un-status`, nb['utenNett.lagretLokalt']], { timeout: 3000 }).then(() => true, () => false);
        sjekk('...skrevet på «Andre»: «Lagret på enheten – sendes når nettet er tilbake»', lokalt, true);
        await side.reload().catch(() => null);
        await side.waitForSelector(felt('Andre'), { timeout: 10000 }).catch(() => null);
        sjekk('...siden lastet på nytt uten nett: teksten står', await side.inputValue(felt('Andre')).catch(() => null), 'Ipad-notat');
        await side.fill(felt('Andre'), 'x');
        await vent(600);
        await side.fill(felt('Andre'), 'Ipad-notat 2');
        await vent(600);
        sjekk('...endret to ganger: ett notat i køen for punktet, med teksten det startet fra',
            (await ko()).filter((e) => e.punktId === punkt.Andre).map((e) => [e.moteId, e.fra, e.tekst]), [[unMote, '', 'Ipad-notat 2']]);
        // Samtidig, på telefonen (rett i databasen, serveren er nede): det samme notatet endres der.
        await punktNotaterRepo.settNotat(o.tenantId, o.medlem, punkt['Første'], 'Fra telefonen', { meetingId: unMote });
        await side.fill(felt('Første'), 'Fra ipaden');
        await side.fill(felt('Slettes'), 'Til et punkt som slettes');
        await side.fill('#un-mote-notat', 'Batterier uten nett');
        await vent(600);
        await bilde(side, 'uten-nett-skriver');
        await meetingsRepo.slettPunkt(o.tenantId, unMote, punkt.Slettes);
        server = await startPaPort(port);
        await k.setOffline(false);
        const fram = await ventPa(async () => (await notatIDb(punkt.Andre)) === 'Ipad-notat 2', 20000);
        sjekk('nettet tilbake: notatet på «Andre» kommer i databasen (innen 20 s), uten «Skrevet uten nett»', [!!fram, await notatIDb(punkt.Andre)], [true, 'Ipad-notat 2']);
        const forste = (await ventPa(async () => { const n = await notatIDb(punkt['Første']); return n && n.endsWith('Fra ipaden') ? n : null; }, 10000)) || '';
        sjekk('...«Første» var endret på telefonen: begge tekstene, med «Skrevet uten nett» mellom',
            [forste.startsWith('Fra telefonen'), forste.includes(nb['utenNett.skrevetUtenNett'].split('{tid}')[0]), forste.endsWith('Fra ipaden')], [true, true, true]);
        sjekk('...notatet for hele møtet også', await ventPa(async () => (await moteNotaterRepo.hent(o.medlem, unMote)) === 'Batterier uten nett', 5000), true);
        const ekte = await side.waitForSelector('#uten-nett-status', { state: 'attached', timeout: 15000 }).then(() => true, () => false);
        sjekk('...og skallet laster den ekte møtesiden', [ekte, new URL(side.url()).pathname], [true, `${o.B}/mote/${unMote}`]);
        const ikke = await side.waitForFunction(() => {
            const b = document.getElementById('uten-nett-ikke-lagret');
            return b && !b.hidden ? [...b.querySelectorAll('textarea')].map((f) => f.value) : null;
        }, null, { timeout: 10000 }).then((h) => h.jsonValue(), () => null);
        sjekk('notatet på punktet som ble slettet: under «Kunne ikke lagres» på møtesiden, med teksten', ikke, ['Til et punkt som slettes']);
        sjekk('...med tilgjengelige felt og knapper', tilgjengelighetsfunn(await side.content()), []);
        await bilde(side, 'uten-nett-ikke-lagret');
        if (ikke) await side.click('#uten-nett-ikke-lagret button');
        sjekk('...«Fjern» tar det bort', [await side.evaluate(() => (document.getElementById('uten-nett-ikke-lagret') || {}).hidden),
            JSON.parse((await lagret())[`${o.medlem}:ikkeLagret`] || '[]').length], [true, 0]);
        sjekk('...og køen er tom', (await ko()).length, 0);

        // Innloggingen går ut mens notater venter: køen står gjennom «Logg ut», og sendes når samme person logger inn igjen.
        await side.route('**/notat/synk', (r) => r.abort());
        await server.stopp();
        await k.setOffline(true);
        await side.goto(MOTE).catch(() => null);
        await side.waitForSelector(felt('Tredje'), { timeout: 10000 }).catch(() => null);
        await side.fill(felt('Tredje'), 'Sendes etter ny innlogging').catch(() => null);
        await vent(600);
        server = await startPaPort(port);
        await k.setOffline(false);
        await vent(2000);
        sjekk('sendingen feiler i nettet: notatet står i køen', (await ko()).map((e) => e.tekst), ['Sendes etter ny innlogging']);
        await side.goto(`${basis}${o.B}/logg-ut`);
        await side.waitForLoadState('load');
        await vent(500);
        const etterUt = await lagret();
        sjekk('...«Logg ut»: møtene er borte fra enheten, men køen står',
            [Object.keys(etterUt).some((n) => n.endsWith(':moter')), JSON.parse(etterUt[`${o.medlem}:ko`] || '[]').map((e) => e.tekst)], [false, ['Sendes etter ny innlogging']]);
        await side.unroute('**/notat/synk');
        await loggInn(side, basis, o, 'medlem');
        sjekk('...logget inn igjen: notatet sendes (med et nytt token)', !!(await ventPa(async () => (await notatIDb(punkt.Tredje)) === 'Sendes etter ny innlogging', 10000)), true);
        sjekk('...og køen er tom', !!(await ventPa(async () => (await ko()).length === 0, 5000)), true);

        // CSRF-tokenet i lagringen er byttet (en ny økt): 403, nytt token fra /uten-nett/data, og notatet sendes likevel.
        // Forsiden henter ikke møtene på nytt når de er ferske, så det er sendingen selv som må hente tokenet.
        const leggInn = (ko, csrf) => side.evaluate(([p, id, liste, nytt]) => {
            const d = JSON.parse(localStorage.getItem(p + id + ':moter'));
            if (nytt) d.csrf = nytt;
            localStorage.setItem(p + id + ':moter', JSON.stringify(d));
            localStorage.setItem(p + id + ':ko', JSON.stringify(liste));
        }, [P, String(o.medlem), ko, csrf]);
        await leggInn([{ moteId: unMote, punktId: punkt.Tredje, fra: 'Sendes etter ny innlogging', tekst: 'Etter nytt token', skrevet: Date.now() }], 'utdatert');
        await side.goto(`${basis}${o.B}/`);
        sjekk('utdatert CSRF-token: nytt token hentes, og notatet sendes', !!(await ventPa(async () => (await notatIDb(punkt.Tredje)) === 'Etter nytt token', 10000)), true);
        // En sammenslått tekst lengre enn 5000 tegn: serveren tar ikke imot den, og notatet legges under «Kunne ikke lagres».
        await leggInn([{ moteId: unMote, punktId: punkt.Tredje, fra: 'Noe annet', tekst: 'x'.repeat(4990), skrevet: Date.now() }]);
        await side.goto(`${basis}${o.B}/`);
        const forLang = await ventPa(async () => { const l = JSON.parse((await lagret())[`${o.medlem}:ikkeLagret`] || '[]'); return l.length ? l.map((e) => e.tekst.length) : null; }, 10000);
        sjekk('for lang sammen med serverens tekst: under «Kunne ikke lagres», serverens tekst står', [forLang, (await ko()).length, await notatIDb(punkt.Tredje)], [[4990], 0, 'Etter nytt token']);

        // ---------------------------------------------------------------
        overskrift('Notater uten nett (v1.107): funnene fra gjennomgangen');
        // ---------------------------------------------------------------
        const ikkeLagret = async () => JSON.parse((await lagret())[`${o.medlem}:ikkeLagret`] || '[]').map((e) => e.tekst);
        const tomIkkeLagret = () => side.evaluate(([p, id]) => localStorage.removeItem(p + id + ':ikkeLagret'), [P, String(o.medlem)]);
        await tomIkkeLagret();
        const unMote2 = await meetingsRepo.opprett(o.tenantId, { dato: iDag(), tid: '20:00', tittel: 'Uten nett-møte 2', notat: '' });
        await meetingsRepo.leggTilPunkt(o.tenantId, unMote2, { tittel: 'Det andre', type: 'annet', varighetMin: 5 });
        const annet = (await meetingsRepo.finn(o.tenantId, unMote2)).kjoreplan[0].id;
        await meetingsRepo.settTildelinger(o.tenantId, unMote2, [{ roleId: lyd, userId: o.medlem }]);
        await pool.query('UPDATE meetings SET plan_publisert = 1 WHERE id = ?', [unMote2]);

        // Kjøreplanen ble et utkast mens notatet ventet: serveren tar ikke imot det. Det legges under «Kunne ikke lagres», og
        // notatet etter det i køen (et annet møte) sendes likevel.
        await pool.query('UPDATE meetings SET plan_publisert = 0 WHERE id = ?', [unMote]);
        await leggInn([
            { moteId: unMote, punktId: punkt.Tredje, fra: 'Etter nytt token', tekst: 'På et utkast', skrevet: Date.now() },
            { moteId: unMote2, punktId: annet, fra: '', tekst: 'Til det andre møtet', skrevet: Date.now() },
        ]);
        await side.goto(`${basis}${o.B}/`);
        const andreFram = await ventPa(async () => (await notatIDb(annet)) === 'Til det andre møtet', 10000);
        sjekk('kjøreplanen ble et utkast mens notatet ventet: under «Kunne ikke lagres», og resten av køen sendes',
            [await ikkeLagret(), !!andreFram, (await ko()).length], [['På et utkast'], true, 0]);
        await pool.query('UPDATE meetings SET plan_publisert = 1 WHERE id = ?', [unMote]);

        // En feilside (HTML) i stedet for et svar, som når modulen er slått av: samme vei, og køen står ikke stille.
        await tomIkkeLagret();
        await side.route('**/notat/synk', (r) => r.fulfill({ status: 404, contentType: 'text/html; charset=utf-8', body: '<!DOCTYPE html><p>Fant ikke siden</p>' }), { times: 1 });
        await leggInn([
            { moteId: unMote, punktId: punkt.Tredje, fra: 'Etter nytt token', tekst: 'Modulen er slått av', skrevet: Date.now() },
            { moteId: unMote2, punktId: annet, fra: 'Til det andre møtet', tekst: 'Etter en feilside', skrevet: Date.now() },
        ]);
        await side.goto(`${basis}${o.B}/`);
        const etterFeilside = await ventPa(async () => (await notatIDb(annet)) === 'Etter en feilside', 10000);
        sjekk('en feilside (HTML) i stedet for svar: under «Kunne ikke lagres», og resten av køen sendes',
            [await ikkeLagret(), !!etterFeilside, await side.evaluate(() => !!document.getElementById('un-logg-inn'))], [['Modulen er slått av'], true, false]);
        await side.unroute('**/notat/synk');
        await tomIkkeLagret();
        await leggInn([]);

        // Delingen: det skallet viser under feltet, er det møtesiden viser (et nytt notat får det huskede valget).
        await punktNotaterRepo.settNotat(o.tenantId, o.medlem, punkt['Første'], '', { meetingId: unMote });
        await punktNotaterRepo.settNotat(o.tenantId, o.medlem, punkt.Tredje, 'Delt med lyd', { meetingId: unMote, deling: { alle: false, rolleIder: [lyd] } });
        await side.goto(MOTE);
        await side.waitForFunction(() => { const e = document.getElementById('uten-nett-status'); return e && !e.hidden; }, null, { timeout: 15000 }).catch(() => null);
        await server.stopp();
        await k.setOffline(true);
        await side.goto(MOTE).catch(() => null);
        await side.waitForSelector(felt('Andre'), { timeout: 10000 }).catch(() => null);
        const deling = (tittel) => side.evaluate((sel) => { const e = document.querySelector(sel); return e ? e.textContent : null; }, `#punkt-${punkt[tittel]} .un-deling`);
        const delesMedLyd = nb['notat.delesMed'].replace('{hvem}', 'Uten nett-lyd');
        sjekk('uten nett: under feltet står hvem notatet deles med, som på møtesiden',
            [await deling('Tredje'), await deling('Andre'), await deling('Første')], [delesMedLyd, nb['notat.bareDu'], delesMedLyd]);
        sjekk('...og feltene tar høyst 5000 tegn, som på møtesiden',
            await side.evaluate((sel) => [document.querySelector(sel).maxLength, document.getElementById('un-mote-notat').maxLength], felt('Andre')), [5000, 5000]);
        await bilde(side, 'uten-nett-deling');

        // Skriver videre mens et notat som slås sammen, er på vei: telefonens tekst skal aldri bli overskrevet.
        await side.fill(felt('Andre'), 'Ipad 3').catch(() => null);
        await vent(600);
        await punktNotaterRepo.settNotat(o.tenantId, o.medlem, punkt.Andre, 'Telefon igjen', { meetingId: unMote });
        // Skallet blir stående når serveren svarer (sperren mot løkke), så det kan skrives videre etter svaret.
        await side.evaluate((p) => sessionStorage.setItem(p + 'lastet', String(Date.now() + 600000)), P);
        // Testen skriver videre når NETTOPP dette notatet er på vei (ikke et annet som lå i køen).
        let iFlukt;
        const paVei = new Promise((r) => { iFlukt = r; });
        await side.route('**/notat/synk', async (r) => {
            if ((r.request().postData() || '').includes('"tekst":"Ipad 3"')) iFlukt();
            await vent(1500);
            await r.continue().catch(() => {});
        });
        await side.focus(felt('Andre')).catch(() => null);
        await side.press(felt('Andre'), 'End').catch(() => null);
        server = await startPaPort(port);
        await k.setOffline(false);
        await side.evaluate(() => window.dispatchEvent(new Event('online')));
        await Promise.race([paVei, vent(20000)]);
        await side.keyboard.type(' og 4');
        const underSending = await ventPa(async () => { const n = await notatIDb(punkt.Andre); return n && n.endsWith('Ipad 3 og 4') ? n : null; }, 15000);
        sjekk('skrevet videre mens et sammenslått notat ble sendt: telefonens tekst står, og den nye kommer etter',
            [!!underSending, (underSending || '').startsWith('Telefon igjen')], [true, true]);
        // Svaret kom mens feltet hadde fokus: feltet viser fortsatt bare ipadens tekst. Det som skrives nå, slås sammen igjen.
        await vent(500);
        await side.keyboard.type(' og 5');
        await vent(600);
        await side.evaluate(() => window.dispatchEvent(new Event('online')));
        const etterSvar = await ventPa(async () => { const n = await notatIDb(punkt.Andre); return n && n.endsWith('Ipad 3 og 4 og 5') ? n : null; }, 15000);
        sjekk('...og det som skrives etter svaret (feltet har fortsatt fokus), overskriver heller ikke telefonens tekst',
            // Databasen er skrevet før nettleseren får svaret: vent på at køen er tom, ikke les den i mellomtiden.
            [!!etterSvar, (etterSvar || '').startsWith('Telefon igjen'), !!(await ventPa(async () => (await ko()).length === 0, 5000))], [true, true, true]);
        // Uten konflikt: skriver videre i feltet etter at notatet er sendt. Feltet bygger nå på det som ble sendt, så det
        // neste lagres som det er, uten «Skrevet uten nett».
        await side.fill(felt('Tredje'), 'Uten konflikt');
        await vent(600);
        await side.evaluate(() => window.dispatchEvent(new Event('online')));
        const forsteUten = await ventPa(async () => (await notatIDb(punkt.Tredje)) === 'Uten konflikt', 15000);
        await ventPa(async () => (await ko()).length === 0, 5000);
        await side.press(felt('Tredje'), 'End');
        await side.keyboard.type(' 2');
        await vent(600);
        await side.evaluate(() => window.dispatchEvent(new Event('online')));
        const andreUten = await ventPa(async () => { const n = await notatIDb(punkt.Tredje); return n && n.includes(' 2') ? n : null; }, 15000);
        sjekk('skrevet videre etter en sending uten konflikt (feltet har fokus): lagres som det er, uten «Skrevet uten nett»',
            [!!forsteUten, andreUten], [true, 'Uten konflikt 2']);
        await side.unroute('**/notat/synk');
        await side.evaluate((p) => sessionStorage.removeItem(p + 'lastet'), P);

        // Et annet skall i lageret (en annen organisasjon på samme enhet) blir stående når dette lagres på nytt, og et
        // skall som mangler i lageret, lagres på nytt før møtesiden sier «Klar uten nett».
        const ANNET = '/t/en-annen-menighet/uten-nett';
        // Skallet kan selv laste den ekte siden akkurat nå (sperren er tatt bort): vent på at den ekte siden står.
        await side.goto(MOTE).catch(() => null);
        await side.waitForSelector('#uten-nett-status', { state: 'attached', timeout: 15000 }).catch(() => null);
        await side.evaluate(async (a) => (await caches.open('uten-nett-1')).put(a, new Response('<!DOCTYPE html><p>annet skall</p>', { headers: { 'Content-Type': 'text/html' } })), ANNET);
        await side.evaluate(([p, id]) => localStorage.removeItem(p + id + ':skall'), [P, String(o.medlem)]);
        const klarIgjen = () => side.waitForFunction(() => { const e = document.getElementById('uten-nett-status'); return e && !e.hidden; }, null, { timeout: 15000 }).then(() => true, () => false);
        const iLageret = (a) => side.evaluate(async (x) => !!(await (await caches.open('uten-nett-1')).match(x)), a);
        await side.goto(MOTE);
        sjekk('en annen organisasjons skall i lageret blir stående når dette lagres på nytt', [await klarIgjen(), await iLageret(ANNET)], [true, true]);
        await side.evaluate(async (a) => (await caches.open('uten-nett-1')).delete(a), `${o.B}/uten-nett`);
        await side.goto(MOTE);
        sjekk('...og et skall som mangler i lageret, lagres på nytt før «Klar uten nett»', [await klarIgjen(), await iLageret(`${o.B}/uten-nett`)], [true, true]);
        await side.evaluate(async (a) => (await caches.open('uten-nett-1')).delete(a), ANNET);

        // «Logg ut» gjelder alle organisasjonene: det som er lagret for en annen, ryddes også (notater som venter, står).
        const ANNEN = 'showflow-uten-nett:/t/en-annen-menighet:';
        await side.evaluate((n) => {
            localStorage.setItem(n + '9:moter', '{"moter":[]}');
            localStorage.setItem(n + '9:ko', JSON.stringify([{ moteId: 1, punktId: null, fra: '', tekst: 'venter', skrevet: 1 }]));
        }, ANNEN);
        await side.goto(`${basis}${o.B}/logg-ut`);
        await side.waitForLoadState('load');
        const annenEtterUt = await ventPa(async () => {
            const n = await side.evaluate((x) => Object.keys(localStorage).filter((y) => y.startsWith(x)), ANNEN);
            return n.includes(ANNEN + '9:moter') ? null : n;
        }, 5000);
        sjekk('«Logg ut» rydder også en annen organisasjons møter på enheten, men ikke notatene som venter', annenEtterUt, [ANNEN + '9:ko']);
        await side.evaluate((n) => localStorage.removeItem(n + '9:ko'), ANNEN);

        sjekk('ingen feil i skriptene mens det skrives og sendes', konsollfeil.slice(feilFor), []);
        await k.close();
        return server;
    } catch (feil) {
        await server.stopp().catch(() => {});
        throw feil;
    }
}

async function kjor(chromium, o) {
    const tilstand = async () => (await pool.query('SELECT aktivt_punkt_id AS punkt, aktivt_punkt_startet_at AS startet FROM meetings WHERE id = ?', [o.mote]))[0][0];
    const aktivt = async () => (await tilstand()).punkt;
    const fraUtc = (s) => Date.parse(s.replace(' ', 'T') + 'Z');
    const [p1, p2, p3] = o.punkter;

    let server = await startServer({ SMTP2GO_API_KEY: '' });
    const port = server.port;
    const basis = server.basis;
    console.log(`(starter egen server på ${basis})`);
    // Chromes eget testkamera, uten spørsmål om lov: sceneklokkas video fra capture card (v1.78) prøves med det.
    // Testmikrofonen spiller en tone fra en fil (intercomen, v1.81): Chromes innebygde testmikrofon brukte over fire
    // sekunder på å starte første gang på en Mac, og en fast tone gjør målingene sikre.
    const toneFil = lagToneFil();
    const nettleser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${toneFil}`] });
    try {
        const kontekst = await nettleser.newContext();
        const side = await kontekst.newPage();
        const konsollfeil = [];
        side.on('pageerror', (f) => konsollfeil.push(f.message));
        await loggInn(side, basis, o, 'admin');
        const KR = `${basis}${o.B}/kontrollrom/${o.mote}`;
        // NETTLESER_BARE=uten-nett kjører bare «Notater uten nett» (rundt 20 s i stedet for nesten tre minutter), til arbeidet med den.
        if (process.env.NETTLESER_BARE === 'uten-nett') {
            server = await kjorUtenNett(nettleser, basis, port, o, server, konsollfeil);
            sjekk('ingen feil i skriptene på sidene', konsollfeil, []);
            return;
        }
        // NETTLESER_BARE=gjest kjører bare «Gjest i bemanningen» (v1.109).
        if (process.env.NETTLESER_BARE === 'gjest') {
            await kjorGjest(side, basis, o, nettleser, konsollfeil);
            sjekk('ingen feil i skriptene på sidene', konsollfeil, []);
            return;
        }
        /** En egen nettleser (uten noe felles med de andre), logget inn som personen. */
        const kontekstFor = async (nokkel) => {
            const k = await nettleser.newContext();
            const fane = await k.newPage();
            fane.on('pageerror', (f) => konsollfeil.push(f.message));
            await loggInn(fane, basis, o, nokkel);
            return { k, side: fane };
        };

        overskrift('Nettleserfeil i chatten og notestativet');
        // Feilen legges inn med route(), og den ser ikke forespørsler som service workeren tar (alle innloggede har den fra
        // 1.107, «Notater uten nett»). Derfor en egen nettleser der service workere er sperret.
        const feilKontekst = await nettleser.newContext({ serviceWorkers: 'block' });
        const feilSide = await feilKontekst.newPage();
        await loggInn(feilSide, basis, o, 'admin');
        try {
            for (const [sti, sideNavn, kode, hendelse, type] of [
                ['/chat', 'chatInnboks', 'throw new TypeError("privat feilmelding")', 'feil', 'TypeError'],
                [`/mote/${o.mote}/stand`, 'moteStand', 'Promise.reject(new ReferenceError("privat avvisning"))', 'promise', 'ReferenceError'],
            ]) {
                const adresse = `${basis}${o.B}${sti}?q=privat`;
                // Kjør feilen som del av HTML-siden, med nettleserens vanlige kildeposisjon.
                await feilSide.route(adresse, async (rute) => {
                    const svar = await rute.fetch();
                    const html = await svar.text();
                    const nonce = html.match(/<script nonce="([^"]+)"/)?.[1];
                    const kropp = html.replace('</body>', `<script nonce="${nonce}">${kode}</script></body>`);
                    await rute.fulfill({ response: svar, body: kropp });
                }, { times: 1 });
                const rapport = feilSide.waitForResponse((svar) =>
                    svar.request().method() === 'POST' && svar.url() === `${basis}${o.B}/nettleserfeil`,
                { timeout: 5000 }).catch(() => null);
                await feilSide.goto(adresse);
                const svar = await rapport;
                const data = svar?.request().postDataJSON();
                sjekk(`${sideNavn}: en ekte nettleserfeil rapporteres med bare kodeplassering`,
                    [svar?.status(), data?.side, data?.hendelse, data?.type, data?.fil, Number.isInteger(data?.linje),
                        JSON.stringify(data || {}).includes('privat'), !!svar?.request().headers().referer],
                    [204, sideNavn, hendelse, type, '', true, false, false]);
            }
        } finally {
            await feilKontekst.close();
        }

        // Et eget møte, så resten av testene fortsatt har sin faste kjøreplan.
        overskrift('Kjøreplan: dra et punkt og last siden på nytt');
        const draMote = await meetingsRepo.opprett(o.tenantId, { dato: iDag(), tid: '11:00', tittel: 'Dra og slipp', notat: '' });
        for (const tittel of ['Åpning', 'Sang', 'Avslutning']) {
            await meetingsRepo.leggTilPunkt(o.tenantId, draMote, { tittel, type: 'annet', varighetMin: 5 });
        }
        // Kjøreplanen har sin egen side fra 1.94: redigeringen har en boks som fører dit.
        await side.goto(`${basis}${o.B}/mote/${draMote}/rediger`);
        await bilde(side, 'rediger-bokser');
        await Promise.all([side.waitForNavigation(), side.click(`a.plan-boks[href$="/mote/${draMote}/kjoreplan"]`)]);
        sjekk('trykk på kjøreplanens boks på redigeringen: kjøreplanens side', new URL(side.url()).pathname, `${o.B}/mote/${draMote}/kjoreplan`);
        await bilde(side, 'kjoreplan-side');
        const draRader = side.locator('.kjoreplan-sorterbar .kjoreplan-rad');
        const radTitler = () => draRader.locator('.mote-dato').allTextContents();
        sjekk('kjøreplanen har utgangsrekkefølgen', await radTitler(), ['Åpning', 'Sang', 'Avslutning']);
        const handtak = draRader.nth(1).locator('.dra-handtak');
        await handtak.scrollIntoViewIfNeeded();
        const start = await handtak.boundingBox();
        const maal = await draRader.first().boundingBox();
        const x = start.x + start.width / 2;
        await side.mouse.move(x, start.y + start.height / 2);
        await side.mouse.down();
        await side.mouse.move(x, maal.y + maal.height / 4);
        const lagretRekkefolge = side.waitForResponse((svar) =>
            svar.request().method() === 'POST' && svar.url() === `${basis}${o.B}/mote/${draMote}/sorter-punkter`,
        { timeout: 8000 }).catch(() => null);
        await side.mouse.up();
        const sorteringsSvar = await lagretRekkefolge;
        sjekk('slipp lagrer rekkefølgen og viser punktet på ny plass',
            [sorteringsSvar?.status(), await radTitler()], [200, ['Sang', 'Åpning', 'Avslutning']]);
        await side.reload();
        sjekk('ny rekkefølge er synlig etter ny innlasting', await radTitler(), ['Sang', 'Åpning', 'Avslutning']);

        // Bolker (v1.106): en bolk flyttes med innholdet, og punktene i den sorteres for seg.
        overskrift('Kjøreplan: dra en bolk, og et punkt inni bolken');
        const bolkMote = await meetingsRepo.opprett(o.tenantId, { dato: iDag(), tid: '11:00', tittel: 'Bolker', notat: '' });
        await meetingsRepo.leggTilPunkt(o.tenantId, bolkMote, { tittel: 'Velkommen', type: 'annet', varighetMin: 5 });
        const lovsangBolk = await meetingsRepo.leggTilPunkt(o.tenantId, bolkMote, { tittel: 'Lovsang', type: 'bolk', varighetMin: 15 });
        for (const tittel of ['Store Gud', 'Hosianna']) {
            await meetingsRepo.leggTilPunkt(o.tenantId, bolkMote, { tittel, type: 'sang', varighetMin: 5, bolkId: lovsangBolk });
        }
        await meetingsRepo.leggTilPunkt(o.tenantId, bolkMote, { tittel: 'Tale', type: 'tale', varighetMin: 10 });
        await side.goto(`${basis}${o.B}/mote/${bolkMote}/kjoreplan`);
        const toppRader = side.locator('#kjoreplan-liste > .kjoreplan-rad');
        const bolkRader = side.locator('.kjoreplan-bolk-innhold > .kjoreplan-rad');
        const titlerI = (rader) => rader.locator(':scope > .punkt-innhold > .mote-dato').allTextContents();
        const klokker = () => side.locator('#kjoreplan-liste .kjoreplan-rad > .punkt-innhold > .punkt-klokke').allTextContents();
        const lagretBolk = () => meetingsRepo.finn(o.tenantId, bolkMote).then((m) => m.kjoreplan.map((p) => p.tittel));
        sjekk('bolken med innholdet inni', [await titlerI(toppRader), await titlerI(bolkRader)],
            [['Velkommen', 'Lovsang', 'Tale'], ['Store Gud', 'Hosianna']]);
        async function draTil(handtak, maalRad, del) {
            await handtak.scrollIntoViewIfNeeded();
            const fra = await handtak.boundingBox();
            const til = await maalRad.boundingBox();
            const hx = fra.x + fra.width / 2;
            await side.mouse.move(hx, fra.y + fra.height / 2);
            await side.mouse.down();
            await side.mouse.move(hx, til.y + til.height * del);
            const svar = side.waitForResponse((r) =>
                r.request().method() === 'POST' && r.url() === `${basis}${o.B}/mote/${bolkMote}/sorter-punkter`,
            { timeout: 8000 }).catch(() => null);
            await side.mouse.up();
            const s = await svar;
            await s?.finished();
            return s?.status();
        }
        const bolkStatus = await draTil(toppRader.nth(1).locator(':scope > .dra-handtak'), toppRader.nth(2), 0.75);
        await side.waitForFunction(() => [...document.querySelectorAll('#kjoreplan-liste .kjoreplan-rad > .punkt-innhold > .punkt-klokke')]
            .map((k) => k.textContent).join(',') === '11:00,11:05,11:15,11:15,11:20', null, { timeout: 5000 }).catch(() => null);
        sjekk('dra bolken under talen: innholdet følger med, og klokkeslettene settes på riktig rad',
            [bolkStatus, await titlerI(toppRader), await titlerI(bolkRader), await klokker(), await lagretBolk()],
            [200, ['Velkommen', 'Tale', 'Lovsang'], ['Store Gud', 'Hosianna'], ['11:00', '11:05', '11:15', '11:15', '11:20'],
                ['Velkommen', 'Tale', 'Lovsang', 'Store Gud', 'Hosianna']]);
        const innStatus = await draTil(bolkRader.nth(1).locator(':scope > .dra-handtak'), bolkRader.nth(0), 0.25);
        await side.waitForFunction(() => [...document.querySelectorAll('.kjoreplan-bolk-innhold .punkt-klokke')]
            .map((k) => k.textContent).join(',') === '11:15,11:20', null, { timeout: 5000 }).catch(() => null);
        sjekk('dra et punkt innenfor bolken: bare bolken endres',
            [innStatus, await titlerI(toppRader), await titlerI(bolkRader), await klokker(), await lagretBolk()],
            [200, ['Velkommen', 'Tale', 'Lovsang'], ['Hosianna', 'Store Gud'], ['11:00', '11:05', '11:15', '11:15', '11:20'],
                ['Velkommen', 'Tale', 'Lovsang', 'Hosianna', 'Store Gud']]);
        await bilde(side, 'kjoreplan-bolk');

        overskrift('Siden for en bolk (v1.106): Lovsang velger sanger');
        {
            const u = await usersRepo.opprettInvitasjon(o.tenantId, { navn: 'Lars Lovsang', epost: `lovsang@${o.slug}.local`, rolle: 'member' });
            await usersRepo.settPassordOgAktiver(u.id, bcrypt.hashSync(PASSORD, 4));
            await usersRepo.settEkstraTilganger(o.tenantId, u.id, ['lovsang']);
            const salme = await sangerRepo.opprett(o.tenantId, { tittel: 'Bolksalmen', artist: 'Ola', standardToneart: 'D' }, o.admin);
            const bm = await meetingsRepo.opprett(o.tenantId, { dato: iDag(), tid: '11:00', tittel: 'Bolkside', notat: '' });
            await meetingsRepo.leggTilPunkt(o.tenantId, bm, { tittel: 'Velkommen', type: 'annet', varighetMin: 5 });
            const lb = await meetingsRepo.leggTilPunkt(o.tenantId, bm, { tittel: 'Lovsang', type: 'bolk', varighetMin: 15, lovsangFyller: true });
            await meetingsRepo.leggTilPunkt(o.tenantId, bm, { tittel: 'Første', type: 'annet', varighetMin: 3, bolkId: lb });
            await meetingsRepo.leggTilPunkt(o.tenantId, bm, { tittel: 'Andre', type: 'annet', varighetMin: 4, bolkId: lb });
            const { k, side: ls } = await kontekstFor('lovsang');
            await ls.goto(`${basis}${o.B}/mote/${bm}`);
            await Promise.all([ls.waitForNavigation(), ls.click(`a[href$="/mote/${bm}/bolk/${lb}"]`)]);
            const rader = ls.locator('.kjoreplan-bolk-innhold > .kjoreplan-rad');
            const titler = () => rader.locator(':scope > .punkt-innhold > .mote-dato').allTextContents();
            const klokker = () => rader.locator(':scope > .punkt-innhold > .punkt-klokke').allTextContents();
            const lagret = async () => (await meetingsRepo.finn(o.tenantId, bm)).kjoreplan.map((p) => p.tittel);
            sjekk('møtesiden → «Velg sanger» → siden for bolken, med punktene og klokkeslettene',
                [new URL(ls.url()).pathname, await titler(), await klokker()], [`${o.B}/mote/${bm}/bolk/${lb}`, ['Første', 'Andre'], ['11:05', '11:08']]);
            const skjema = ls.locator('details.bolk-nytt').first();
            await skjema.locator('summary').click();
            await skjema.locator('[data-sang-input]').fill('Bolksal');
            const treff = skjema.locator('.sangvelger-treff-knapp');
            await treff.first().waitFor({ timeout: 5000 }).catch(() => null);
            const fantTreff = (await treff.count()) > 0;
            if (fantTreff) await treff.first().click();
            sjekk('sangsøket finner sangen i biblioteket og fyller inn tittelen', [fantTreff, await skjema.locator('input[name="tittel"]').inputValue()], [true, 'Bolksalmen']);
            await Promise.all([ls.waitForNavigation(), skjema.locator('button[type="submit"]').click()]);
            const etter = (await meetingsRepo.finn(o.tenantId, bm)).kjoreplan.find((p) => p.tittel === 'Bolksalmen');
            sjekk('lagt til: sist i bolken, på siden og i databasen, koblet til sangen',
                [await titler(), await lagret(), etter && etter.sangId === salme, etter && etter.bolkId === lb],
                [['Første', 'Andre', 'Bolksalmen'], ['Velkommen', 'Lovsang', 'Første', 'Andre', 'Bolksalmen'], true, true]);
            // Dra den nye sangen øverst i bolken.
            const handtak = rader.nth(2).locator(':scope > .dra-handtak');
            await handtak.scrollIntoViewIfNeeded();
            const fra = await handtak.boundingBox();
            const til = await rader.nth(0).boundingBox();
            await ls.mouse.move(fra.x + fra.width / 2, fra.y + fra.height / 2);
            await ls.mouse.down();
            await ls.mouse.move(fra.x + fra.width / 2, til.y + til.height * 0.25);
            const svar = ls.waitForResponse((r) => r.request().method() === 'POST' && r.url() === `${basis}${o.B}/mote/${bm}/bolk/${lb}/sorter`, { timeout: 8000 }).catch(() => null);
            await ls.mouse.up();
            const s = await svar;
            await s?.finished();
            await ls.waitForFunction(() => [...document.querySelectorAll('.kjoreplan-bolk-innhold .punkt-klokke')].map((x) => x.textContent).join(',') === '11:05,11:05,11:08', null, { timeout: 5000 }).catch(() => null);
            sjekk('dra sangen øverst: lagret, og klokkeslettene følger med',
                [s?.status(), await titler(), await klokker(), await lagret()],
                [200, ['Bolksalmen', 'Første', 'Andre'], ['11:05', '11:05', '11:08'], ['Velkommen', 'Lovsang', 'Bolksalmen', 'Første', 'Andre']]);
            await bilde(ls, 'bolkside');
            await k.close();
        }

        // Tilbake til det første møtet: notearkene under bruker siden slik den sto.
        await side.goto(`${basis}${o.B}/mote/${draMote}/kjoreplan`);

        overskrift('Noteark: flytt sider med berøring, tastatur og dra-og-slipp');
        const noterPunkt = (await meetingsRepo.finn(o.tenantId, draMote)).kjoreplan[0].id;
        const noterSang = await sangerRepo.opprett(o.tenantId, { tittel: 'Noteark' }, o.admin);
        const notenavn = ['Vers.pdf', 'Refreng.pdf', 'Avslutning.pdf'];
        for (const navn of notenavn) {
            const fil = { type: 'node', opprinneligNavn: navn, lagretFilnavn: navn, mimetype: 'application/pdf', storrelseBytes: 1 };
            await vedleggRepo.opprett(o.tenantId, noterPunkt, fil);
            await vedleggRepo.opprettForSang(o.tenantId, noterSang, fil);
        }
        const noterader = (fane) => fane.locator('.vedlegg-sider > .vedlegg-rad');
        const filnavn = (fane) => noterader(fane).locator('.vedlegg-side-info a').allTextContents();
        const statusMed = (fane, tekst) => fane.locator('[data-vedlegg-status]').filter({ hasText: tekst }).waitFor();
        async function draSisteNotearkForst(fane) {
            const noteHandtak = noterader(fane).last().locator('.dra-handtak');
            await noteHandtak.scrollIntoViewIfNeeded();
            const noteStart = await noteHandtak.boundingBox();
            const noteMaal = await noterader(fane).first().boundingBox();
            const noteX = noteStart.x + noteStart.width / 2;
            await fane.mouse.move(noteX, noteStart.y + noteStart.height / 2);
            await fane.mouse.down();
            await fane.mouse.move(noteX, noteMaal.y + noteMaal.height / 4);
            await fane.mouse.up();
            await statusMed(fane, nb['stand.lagret']);
        }
        const mobilKontekst = await nettleser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true });
        try {
            const mobil = await mobilKontekst.newPage();
            await loggInn(mobil, basis, o, 'admin');
            await mobil.goto(`${basis}${o.B}/mote/${draMote}/kjoreplan`);
            const noterDetaljer = mobil.locator('details.punkt-rediger').filter({ has: mobil.locator('.vedlegg-sider') });
            await noterDetaljer.locator('summary').tap();
            const flyttOpp = noterader(mobil).nth(1).getByRole('button', { name: nb['intercom.flyttOpp'] });
            const trykkflate = await flyttOpp.boundingBox();
            sjekkSant('pilene har minst 44 × 44 px trykkflate på mobil', trykkflate.width >= 44 && trykkflate.height >= 44);
            await flyttOpp.tap();
            await statusMed(mobil, nb['stand.lagret']);
            const flyttet = ['Refreng.pdf', 'Vers.pdf', 'Avslutning.pdf'];
            sjekk('trykk på pilen flytter fila og oppdaterer sidetallet', [await filnavn(mobil), await noterader(mobil).first().locator('[data-vedlegg-side]').textContent()],
                [flyttet, nb['stand.side'].replace('{i}', '1').replace('{n}', '3')]);
            if (process.env.NETTLESER_BILDER) {
                await noterDetaljer.locator('.vedlegg-seksjon').screenshot({ path: path.join(process.env.NETTLESER_BILDER, 'noteark-mobil.png') });
            }
            await mobil.reload();
            sjekk('rekkefølgen på møtepunktet overlever ny innlasting', await filnavn(mobil), flyttet);
        } finally {
            await mobilKontekst.close();
        }

        await side.reload();
        await draRader.first().locator('summary').click();
        await draSisteNotearkForst(side);
        sjekk('dra-og-slipp på et noteark flytter fila og lar kjøreplanpunktene stå',
            [await filnavn(side), await radTitler()], [['Avslutning.pdf', 'Refreng.pdf', 'Vers.pdf'], ['Sang', 'Åpning', 'Avslutning']]);

        await side.goto(`${basis}${o.B}/admin-sanger?vis=${noterSang}`);
        await side.locator('#tittel').fill('Ulagret tittel');
        const noterSorterUrl = `${basis}${o.B}/admin-sanger/${noterSang}/vedlegg/sorter`;
        await side.route(noterSorterUrl, (rute) => rute.fulfill({ status: 503 }), { times: 1 });
        const bibliotekPil = noterader(side).filter({ hasText: 'Refreng.pdf' }).getByRole('button', { name: nb['intercom.flyttOpp'] });
        await bibliotekPil.press('Enter');
        await statusMed(side, nb['matrise.lagringFeilet']);
        sjekk('lagringsfeil legger fila tilbake og bevarer endringer i skjemaet og tastaturfokus',
            [await filnavn(side), await side.locator('#tittel').inputValue(), await bibliotekPil.evaluate((knapp) => knapp === document.activeElement)],
            [notenavn, 'Ulagret tittel', true]);

        await draSisteNotearkForst(side);
        sjekk('dra-og-slipp i sangbiblioteket lagrer uten å laste inn skjemaet på nytt',
            [await filnavn(side), await side.locator('#tittel').inputValue()],
            [['Avslutning.pdf', 'Vers.pdf', 'Refreng.pdf'], 'Ulagret tittel']);
        await side.reload();
        sjekk('rekkefølgen i sangbiblioteket overlever ny innlasting', await filnavn(side), ['Avslutning.pdf', 'Vers.pdf', 'Refreng.pdf']);

        // ---------------------------------------------------------------
        overskrift('Kontrollrommet: knapper og taster');
        // ---------------------------------------------------------------
        await side.goto(KR);
        const klar = await side.waitForFunction(() => {
            const k = document.getElementById('kr-kontroll');
            return k && !k.hidden && !k.disabled;
        }, null, { timeout: 10000 }).then(() => true, () => false);
        sjekk('møtet er hentet, og den første som åpner, kan styre', [klar, await side.textContent('#kr-naa-tittel'), (await side.$$('#kr-liste li')).length], [true, nb['styring.trykkNeste'], 3]);
        await side.click('#kr-neste');
        sjekk('«Neste» starter det første punktet', await ventPa(async () => (await aktivt()) === p1), true);
        await side.keyboard.press('ArrowRight');
        sjekk('pil høyre: neste', await ventPa(async () => (await aktivt()) === p2), true);
        await side.keyboard.press('PageUp');
        sjekk('Page Up (fjernkontrollen): forrige', await ventPa(async () => (await aktivt()) === p1), true);
        await side.click('#kr-liste li:nth-child(3) button');
        sjekk('et trykk på et punkt i lista', await ventPa(async () => (await aktivt()) === p3), true);
        await side.click('#kr-forrige');
        await side.click('#kr-forrige');
        sjekk('...og tilbake', await ventPa(async () => (await aktivt()) === p1), true);
        sjekkSant('møtet er lagret på maskinen', await side.evaluate((n) => !!localStorage.getItem(n), `showflow-kontrollrom:${o.B}:${o.mote}`));
        const sw = await side.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 }).then(() => true, () => false);
        sjekk('service workeren styrer siden', sw, true);
        // Én gang til med nett, så skallet og filene ligger i lageret.
        await side.reload();
        await side.waitForFunction(() => !document.getElementById('kr-kontroll').disabled, null, { timeout: 10000 });

        // ---------------------------------------------------------------
        overskrift('Kontrollrommet uten nett, og sceneklokka i en annen fane');
        // ---------------------------------------------------------------
        const scene = await kontekst.newPage();
        scene.on('pageerror', (f) => konsollfeil.push(f.message));
        await scene.goto(`${KR}/scene`);
        const punktPaScenen = (tittel) => scene.waitForFunction((t) => document.getElementById('scene-punkt').textContent === t, tittel, { timeout: 8000 }).then(() => true, () => false);
        sjekk('sceneklokka viser punktet som går', await punktPaScenen('Første'), true);
        await kontekst.setOffline(true);
        const banner = await side.waitForFunction((t) => {
            const el = document.getElementById('kr-nett');
            return !el.hidden && el.textContent.startsWith(t);
        }, nb['kontrollrom.utenNett'], { timeout: 10000 }).then(() => true, () => false);
        sjekk('uten nett: meldingen kommer, og knappene virker fortsatt', [banner, await side.$eval('#kr-kontroll', (k) => k.disabled)], [true, false]);
        const trykket = Date.now();
        await side.keyboard.press('ArrowRight');
        sjekk('...trykket gjelder her med én gang', await side.textContent('#kr-naa-tittel'), 'Andre');
        sjekk('...sceneklokka i den andre fanen følger med uten nett', await punktPaScenen('Andre'), true);
        // Lenge nok til at tiden trykket ble gjort og tiden det sendes, er klart forskjellige (sjekken under).
        await vent(4000);
        sjekk('...men serveren har det ikke ennå', await aktivt(), p1);
        await kontekst.setOffline(false);
        sjekk('nettet tilbake: sendt', await ventPa(async () => (await aktivt()) === p2, 15000), true);
        sjekk('...med tiden trykket ble gjort, ikke da det ble sendt', Math.abs(fraUtc((await tilstand()).startet) - trykket) < 2500, true);
        const sendtMelding = await side.waitForFunction((t) => document.getElementById('kr-nett').textContent === t, nb['kontrollrom.sendt'], { timeout: 8000 }).then(() => true, () => false);
        sjekk('...og meldingen sier det', sendtMelding, true);

        // ---------------------------------------------------------------
        overskrift('Beskjed til sceneklokka (v1.97): med og uten nett');
        // ---------------------------------------------------------------
        {
            const beskjedPaScenen = (tekst) => scene.waitForFunction((t) => {
                const el = document.getElementById('scene-beskjed');
                return el && !el.hidden && el.textContent === t;
            }, tekst, { timeout: 8000 }).then(() => true, () => false);
            const sendBeskjed = async (tekst, stil) => {
                await side.evaluate(() => { document.getElementById('kr-beskjed').open = true; });
                // Panelet fyller inn den huskede stilen når det åpnes; valgene gjøres etterpå, som en person ville gjort.
                await vent(200);
                await side.fill('#kr-beskjed-tekst', tekst);
                for (const [navn, verdi] of Object.entries(stil)) await side.check(`#kr-beskjed-skjema input[name="${navn}"][value="${verdi}"]`);
                await side.click('#kr-beskjed-skjema button[type="submit"]');
            };
            const lagretBeskjed = async () => {
                const [[r]] = await pool.query('SELECT scene_beskjed AS b FROM meetings WHERE id = ?', [o.mote]);
                return r.b ? JSON.parse(r.b) : null;
            };
            await sendBeskjed('Kutt 2 min', { storrelse: 'storst', farge: 'rod', plassering: 'oppe' });
            const vist = await beskjedPaScenen('Kutt 2 min');
            // Sceneklokka på maskinen får den over kanalen med én gang; serveren litt etter. Derfor ventes det på lagringen.
            sjekk('med nett: beskjeden kommer på sceneklokka i den andre fanen med stilen som ble valgt, og er lagret på møtet',
                [vist, await scene.$eval('#scene-beskjed', (el) => el.className.replace(' ny', '')), await ventPa(async () => ((await lagretBeskjed()) || {}).farge === 'rod')],
                [true, 'scene-beskjed storrelse-storst farge-rod plassering-oppe', true]);
            // En sceneklokke i en annen økt (en annen maskin): den kan bare få beskjeden fra serveren, i live-statusen.
            const annenK = await nettleser.newContext();
            const annen = await annenK.newPage();
            annen.on('pageerror', (f) => konsollfeil.push(f.message));
            await loggInn(annen, basis, o, 'admin');
            await annen.goto(`${basis}${o.B}/live/${o.mote}/scene`);
            const fraServeren = await annen.waitForFunction(() => {
                const el = document.getElementById('scene-beskjed');
                return el && !el.hidden && el.textContent === 'Kutt 2 min';
            }, null, { timeout: 8000 }).then(() => true, () => false);
            sjekk('...og en sceneklokke på en annen maskin får den fra serveren, i live-statusen', fraServeren, true);
            await annenK.close();
            await kontekst.setOffline(true);
            await side.waitForFunction((t) => { const el = document.getElementById('kr-nett'); return !el.hidden && el.textContent.startsWith(t); }, nb['kontrollrom.utenNett'], { timeout: 10000 });
            await sendBeskjed('Gå til scenen', { storrelse: 'middels', farge: 'gronn', plassering: 'midt' });
            const lokalt = await beskjedPaScenen('Gå til scenen');
            sjekk('uten nett: sceneklokka på maskinen får den over kanalen, kontrollrommet sier fra, og serveren har den gamle',
                [lokalt, await side.textContent('#kr-beskjed-status'), (await lagretBeskjed() || {}).tekst], [true, nb['beskjed.lokal'], 'Kutt 2 min']);
            await kontekst.setOffline(false);
            sjekk('nettet tilbake: beskjeden sendes av seg selv', await ventPa(async () => ((await lagretBeskjed()) || {}).tekst === 'Gå til scenen', 15000), true);
            await side.click('#kr-beskjed-fjern');
            const borte = await scene.waitForFunction(() => document.getElementById('scene-beskjed').hidden, null, { timeout: 8000 }).then(() => true, () => false);
            sjekk('«Fjern beskjeden»: borte fra sceneklokka og fra møtet', [borte, await ventPa(async () => (await lagretBeskjed()) === null)], [true, true]);
        }

        // ---------------------------------------------------------------
        overskrift('Kontrollrommet: møtet eller øvelsen');
        // ---------------------------------------------------------------
        const ovTilstand = async () => (await pool.query('SELECT live_ovelse AS ovelse, aktivt_punkt_id AS punkt FROM meetings WHERE id = ?', [o.ovMote]))[0][0];
        const listeTitler = () => side.$$eval('#kr-liste .styring-punkt-tittel', (el) => el.map((e) => e.textContent));
        const delTrykket = async (del) => side.$eval(`#kr-del button[data-del="${del}"]`, (b) => b.getAttribute('aria-pressed'));
        await side.goto(`${basis}${o.B}/kontrollrom/${o.ovMote}`);
        await side.waitForFunction(() => { const k = document.getElementById('kr-kontroll'); return k && !k.hidden && !k.disabled; }, null, { timeout: 10000 });
        sjekk('bryteren vises når møtet har en øvelse, og møtet er valgt',
            [await side.$eval('#kr-del', (el) => el.hidden), await delTrykket('mote'), await listeTitler()], [false, 'true', ['Møtepunkt']]);
        const ovScene = await kontekst.newPage();
        ovScene.on('pageerror', (f) => konsollfeil.push(f.message));
        await ovScene.goto(`${basis}${o.B}/kontrollrom/${o.ovMote}/scene`);
        await side.click('#kr-del button[data-del="ovelse"]');
        const delByttet = await ventPa(async () => (await ovTilstand()).ovelse === 1);
        await side.waitForFunction(() => document.querySelector('#kr-del button[data-del="ovelse"]').getAttribute('aria-pressed') === 'true', null, { timeout: 8000 }).catch(() => {});
        sjekk('«Øvelsen»: serveren kjører øvelsen, og lista er øvelsens', [delByttet, await delTrykket('ovelse'), await listeTitler()], [true, 'true', ['Lydsjekk', 'Gjennomgang']]);
        const ovelsesPunkter = (await meetingsRepo.finn(o.tenantId, o.ovMote)).ovelse.punkter.map((p) => p.id);
        await side.click('#kr-neste');
        sjekk('«Neste» starter det første punktet i øvelsen', await ventPa(async () => (await ovTilstand()).punkt === ovelsesPunkter[0]), true);
        const sceneMerket = await ovScene.waitForFunction(() => !document.getElementById('scene-del').hidden && document.getElementById('scene-punkt').textContent === 'Lydsjekk', null, { timeout: 8000 }).then(() => true, () => false);
        sjekk('sceneklokka på samme maskin viser øvelsen og punktet', sceneMerket, true);
        await kontekst.setOffline(true);
        await side.waitForFunction((t) => { const el = document.getElementById('kr-nett'); return !el.hidden && el.textContent.startsWith(t); }, nb['kontrollrom.utenNett'], { timeout: 10000 });
        await side.keyboard.press('ArrowRight');
        const sceneUtenNett = await ovScene.waitForFunction((neste) => !document.getElementById('scene-del').hidden && document.getElementById('scene-punkt').textContent === 'Gjennomgang'
            && document.getElementById('scene-neste').textContent === neste, nb['styring.neste'].replace('{tittel}', 'Møtepunkt'), { timeout: 8000 }).then(() => true, () => false);
        sjekk('uten nett: «Neste» virker i øvelsen, og sceneklokka får øvelsen over kanalen', [await side.textContent('#kr-naa-tittel'), sceneUtenNett], ['Gjennomgang', true]);
        sjekk('...på det siste punktet står det at møtet kommer etter, og knappen heter «Start <møtet> →»',
            [await side.textContent('#kr-naa-neste'), await side.textContent('#kr-neste')],
            [nb['styring.nesteMotet'].replace('{tittel}', 'Møtepunkt'), nb['styring.startMote'].replace('{tittel}', 'Med øvelse')]);
        sjekk('...men du kan ikke bytte med bryteren (den andre lista må hentes), mens knappene ellers virker',
            [await side.$eval('#kr-del button[data-del="mote"]', (b) => b.disabled), await side.$eval('#kr-kontroll', (k) => k.disabled)], [true, false]);
        await side.keyboard.press('ArrowRight');
        const sceneShow = await ovScene.waitForFunction(() => document.getElementById('scene-del').hidden && document.getElementById('scene-punkt').textContent === 'Møtepunkt', null, { timeout: 8000 }).then(() => true, () => false);
        sjekk('«Neste» etter øvelsen går rett over til møtet, også uten nett, og sceneklokka følger med',
            [await side.textContent('#kr-naa-tittel'), await listeTitler(), await delTrykket('mote'), sceneShow, await side.textContent('#kr-neste')],
            ['Møtepunkt', ['Møtepunkt'], 'true', true, nb['styring.nesteKnapp']]);
        const motepunkt = (await meetingsRepo.finn(o.tenantId, o.ovMote)).kjoreplan[0].id;
        await kontekst.setOffline(false);
        sjekk('nettet tilbake: serveren kjører møtet, med det første punktet i gang', await ventPa(async () => {
            const t = await ovTilstand();
            return t.ovelse === 0 && t.punkt === motepunkt;
        }, 15000), true);
        await side.waitForFunction(() => !document.querySelector('#kr-del button[data-del="ovelse"]').disabled, null, { timeout: 15000 });
        let delSpurt = '';
        side.once('dialog', (d) => { delSpurt = d.message(); d.accept(); });
        await side.click('#kr-del button[data-del="ovelse"]');
        const delTilbake = await ventPa(async () => (await ovTilstand()).ovelse === 1);
        await side.waitForFunction(() => document.querySelector('#kr-del button[data-del="ovelse"]').getAttribute('aria-pressed') === 'true', null, { timeout: 8000 }).catch(() => {});
        sjekk('bryteren: spør først når noe går, stopper det, og viser den andre lista',
            [delSpurt, delTilbake, (await ovTilstand()).punkt, await listeTitler()], [nb['styring.delBekreft'], true, null, ['Lydsjekk', 'Gjennomgang']]);
        await ovScene.close();
        await side.goto(KR);
        await side.waitForFunction(() => !document.getElementById('kr-kontroll').disabled, null, { timeout: 10000 });
        sjekk('et møte uten øvelse har ingen bryter', await side.$eval('#kr-del', (el) => el.hidden), true);

        // ---------------------------------------------------------------
        overskrift('Kontrollrommet: endre og legge til punkter (styringen er kontrollrommet fra 1.79)');
        // ---------------------------------------------------------------
        const punktIDb = async (id) => (await pool.query('SELECT tittel, varighet_min AS v, notat FROM kjoreplan_items WHERE id = ?', [id]))[0][0];
        const aktivtForEndring = await aktivt();
        await side.click('#kr-liste li:nth-child(2) .kontrollrom-endre-knapp');
        const endreApen = await side.waitForFunction(() => document.getElementById('kr-endre').open, null, { timeout: 5000 }).then(() => true, () => false);
        sjekk('«Endre» åpner skjemaet med punktets verdier', [endreApen, await side.inputValue('#kr-endre-navn'), await side.inputValue('#kr-endre-min')], [true, 'Andre', '10']);
        await side.focus('#kr-endre-avbryt');
        await side.keyboard.press('ArrowRight');
        sjekk('...tastene for neste og forrige virker ikke mens skjemaet er åpent', await aktivt(), aktivtForEndring);
        await side.fill('#kr-endre-navn', 'Andre <b>x</b>');
        await side.fill('#kr-endre-min', '12');
        await side.fill('#kr-endre-notat', 'Husk kabel');
        await side.click('#kr-endre button[type=submit]');
        const endreLagret = await ventPa(async () => (await punktIDb(p2)).v === 12);
        await side.waitForFunction(() => !document.getElementById('kr-endre').open, null, { timeout: 5000 }).catch(() => {});
        sjekk('endreLagret: til serveren, skjemaet lukkes, og lista viser tittelen som ren tekst',
            [endreLagret, await punktIDb(p2), await side.textContent('#kr-liste li:nth-child(2) .styring-punkt-tittel'), await side.$('#kr-liste li:nth-child(2) .styring-punkt-tittel b')],
            [true, { tittel: 'Andre <b>x</b>', v: 12, notat: 'Husk kabel' }, 'Andre <b>x</b>', null]);
        await side.click('#kr-nytt summary');
        await side.fill('#kr-nytt-tittel', 'Ekstra');
        await side.fill('#kr-nytt-min', '3');
        await side.click('#kr-nytt-skjema button[type=submit]');
        const nyttVist = await side.waitForFunction(() => [...document.querySelectorAll('#kr-liste .styring-punkt-tittel')].some((e) => e.textContent === 'Ekstra'), null, { timeout: 8000 }).then(() => true, () => false);
        const rekkeIDb = (await meetingsRepo.finn(o.tenantId, o.mote)).kjoreplan;
        const ekstraPlass = rekkeIDb.findIndex((p) => p.tittel === 'Ekstra');
        sjekk('«Nytt punkt» legges rett etter det som går, og vises i lista',
            [nyttVist, aktivtForEndring !== null && ekstraPlass === rekkeIDb.findIndex((p) => p.id === aktivtForEndring) + 1, await side.inputValue('#kr-nytt-tittel')], [true, true, '']);
        await kontekst.setOffline(true);
        await side.waitForFunction((t) => { const el = document.getElementById('kr-nett'); return !el.hidden && el.textContent.startsWith(t); }, nb['kontrollrom.utenNett'], { timeout: 10000 });
        sjekk('uten nett kan punktene ikke endres, men knappene virker',
            [await side.$eval('#kr-liste li:nth-child(2) .kontrollrom-endre-knapp', (b) => b.disabled), await side.$eval('#kr-nytt-skjema button[type=submit]', (b) => b.disabled), await side.$eval('#kr-kontroll', (k) => k.disabled)],
            [true, true, false]);
        await kontekst.setOffline(false);
        await side.waitForFunction(() => !document.querySelector('#kr-liste li:nth-child(2) .kontrollrom-endre-knapp').disabled, null, { timeout: 15000 });
        const ekstraPunktId = (await meetingsRepo.finn(o.tenantId, o.mote)).kjoreplan.find((p) => p.tittel === 'Ekstra').id;
        await meetingsRepo.slettPunkt(o.tenantId, o.mote, ekstraPunktId);
        await pool.query("UPDATE kjoreplan_items SET tittel = 'Andre', varighet_min = 10, notat = NULL WHERE id = ?", [p2]);
        await side.reload();
        await side.waitForFunction(() => !document.getElementById('kr-kontroll').disabled, null, { timeout: 10000 });

        // ---------------------------------------------------------------
        overskrift('Kontrollrommet åpnet på nytt mens serveren er nede');
        // ---------------------------------------------------------------
        await server.stopp();
        await side.reload();
        const fraLageret = await side.waitForFunction(() => document.getElementById('kr-naa-tittel').textContent === 'Andre', null, { timeout: 10000 }).then(() => true, () => false);
        sjekk('siden kommer fra service workeren, og møtet fra maskinen', fraLageret, true);
        const nedeBanner = await side.waitForFunction((t) => document.getElementById('kr-nett').textContent.startsWith(t), nb['kontrollrom.utenNett'], { timeout: 10000 }).then(() => true, () => false);
        sjekk('...med meldingen om at nettet er borte', nedeBanner, true);
        const stilarket = await side.evaluate(() => [...document.styleSheets].some((s) => (s.href || '').includes('/style.css') && s.cssRules.length > 0));
        sjekk('...og stilarket (fra lageret)', stilarket, true);
        await side.keyboard.press('ArrowRight');
        sjekk('...trykket virker', await side.textContent('#kr-naa-tittel'), 'Tredje');
        server = await startPaPort(port);
        sjekk('serveren tilbake: sendt', await ventPa(async () => (await aktivt()) === p3, 15000), true);

        // ---------------------------------------------------------------
        overskrift('Bolker under møtet (v1.106): live, sceneklokka og kontrollrommet, også uten nett');
        // ---------------------------------------------------------------
        {
            const bl = await meetingsRepo.opprett(o.tenantId, { dato: iDag(), tid: '11:00', tittel: 'Bolk live', notat: '' });
            await meetingsRepo.leggTilPunkt(o.tenantId, bl, { tittel: 'Velkommen', type: 'annet', varighetMin: 5 });
            const bolk = await meetingsRepo.leggTilPunkt(o.tenantId, bl, { tittel: 'Lovsang', type: 'bolk', varighetMin: 20 });
            const sanger = [];
            for (const tittel of ['Sang 1', 'Sang 2', 'Sang 3', 'Sang 4']) sanger.push(await meetingsRepo.leggTilPunkt(o.tenantId, bl, { tittel, type: 'sang', varighetMin: 5, bolkId: bolk }));
            const taleBl = await meetingsRepo.leggTilPunkt(o.tenantId, bl, { tittel: 'Tale', type: 'tale', varighetMin: 10 });
            const aktivBl = async () => (await pool.query('SELECT aktivt_punkt_id AS a FROM meetings WHERE id = ?', [bl]))[0][0].a;
            const plass = (nr) => nb['bolk.plass'].replace('{bolk}', 'Lovsang').replace('{nr}', nr).replace('{antall}', 4);
            const kr = await kontekst.newPage();
            kr.on('pageerror', (f) => konsollfeil.push(f.message));
            await kr.goto(`${basis}${o.B}/kontrollrom/${bl}`);
            await kr.waitForFunction(() => { const k = document.getElementById('kr-kontroll'); return k && !k.hidden && !k.disabled; }, null, { timeout: 10000 }).catch(() => null);
            sjekk('kontrollrommet: bolken står som overskrift over sangene, og bolken selv er ingen knapp',
                [await kr.locator('#kr-liste .styring-bolk').allTextContents(), await kr.locator('#kr-liste .styring-punkt-tittel').allTextContents()],
                [['Lovsang'], ['Velkommen', 'Sang 1', 'Sang 2', 'Sang 3', 'Sang 4', 'Tale']]);
            for (let n = 0; n < 3; n++) await kr.click('#kr-neste');
            const iBolken = await ventPa(async () => (await aktivBl()) === sanger[1]);
            sjekk('«Neste» tre ganger: den andre sangen, med bolken over', [iBolken, await kr.textContent('#kr-naa-tittel'), await kr.textContent('#kr-naa-bolk')], [true, 'Sang 2', plass(2)]);
            const live = await kontekst.newPage();
            live.on('pageerror', (f) => konsollfeil.push(f.message));
            await live.goto(`${basis}${o.B}/live/${bl}`);
            const liveBolk = await live.waitForFunction((t) => { const e = document.querySelector('#live-innhold .live-bolk'); return !!e && e.textContent === t; }, plass(2), { timeout: 8000 }).then(() => true, () => false);
            sjekk('live viser «Lovsang · 2 av 4» over sangen, og bolken som overskrift i lista',
                [liveBolk, await live.textContent('#live-innhold .live-tittel').catch(() => null), await live.locator('#live-liste-ul .live-liste-bolk').allTextContents()],
                [true, 'Sang 2', ['Lovsang']]);
            const sc = await kontekst.newPage();
            sc.on('pageerror', (f) => konsollfeil.push(f.message));
            await sc.goto(`${basis}${o.B}/live/${bl}/scene`);
            const bolkPaScenen = (t) => sc.waitForFunction((x) => { const e = document.getElementById('scene-bolk'); return !!e && !e.hidden && e.textContent === x; }, t, { timeout: 8000 }).then(() => true, () => false);
            sjekk('sceneklokka viser bolken over sangen', await bolkPaScenen(plass(2)), true);

            await kontekst.setOffline(true);
            await kr.waitForFunction((t) => { const el = document.getElementById('kr-nett'); return !el.hidden && el.textContent.startsWith(t); }, nb['kontrollrom.utenNett'], { timeout: 10000 }).catch(() => null);
            await kr.click('#kr-neste');
            await kr.click('#kr-neste');
            sjekk('uten nett: kontrollrommet går videre i bolken', [await kr.textContent('#kr-naa-tittel'), await kr.textContent('#kr-naa-bolk')], ['Sang 4', plass(4)]);
            sjekk('...og sceneklokka på maskinen følger med, med bolken', await bolkPaScenen(plass(4)), true);
            await kr.click('#kr-neste');
            sjekk('...og ut av den: talen, uten bolk over', [await kr.textContent('#kr-naa-tittel'), await kr.$eval('#kr-naa-bolk', (e) => e.hidden)], ['Tale', true]);
            await kontekst.setOffline(false);
            sjekk('nettet tilbake: talen er sendt', await ventPa(async () => (await aktivBl()) === taleBl, 15000), true);
            await kr.close();
            await live.close();
            await sc.close();
        }

        // ---------------------------------------------------------------
        overskrift('Styringen går over til en annen');
        // ---------------------------------------------------------------
        const leder = await nettleser.newContext();
        const lederSide = await leder.newPage();
        lederSide.on('pageerror', (f) => konsollfeil.push(f.message));
        await loggInn(lederSide, basis, o, 'moteleder');
        await lederSide.goto(KR);
        const laast = await lederSide.waitForFunction(() => {
            const s = document.getElementById('styring-status');
            return !s.hidden && document.getElementById('kr-kontroll').disabled;
        }, null, { timeout: 10000 }).then(() => true, () => false);
        sjekk('en annen som åpner: knappene er døde, og den ser hvem som styrer', [laast, (await lederSide.textContent('#styring-status-tekst')).includes('Admin')], [true, true]);
        const spurt = await side.waitForFunction(() => !document.getElementById('styring-varsel').hidden, null, { timeout: 10000 }).then(() => true, () => false);
        sjekk('...den som styrer, blir spurt', spurt, true);
        await side.click('#styring-varsel-ja');
        const overtatt = await lederSide.waitForFunction(() => !document.getElementById('kr-kontroll').disabled, null, { timeout: 10000 }).then(() => true, () => false);
        sjekk('«Gi fra deg»: den andre kan styre', overtatt, true);
        await lederSide.click('#kr-forrige');
        sjekk('...og styrer', await ventPa(async () => (await aktivt()) === p2), true);
        const adminLaast = await side.waitForFunction(() => document.getElementById('kr-kontroll').disabled, null, { timeout: 10000 }).then(() => true, () => false);
        sjekk('...og den første kan ikke lenger', adminLaast, true);
        await leder.close();

        // ---------------------------------------------------------------
        overskrift('Menyen og presentasjonsvisningen');
        // ---------------------------------------------------------------
        await side.goto(`${basis}${o.B}/mote/${o.mote}`);
        await side.click('.mote-nav-meny > summary');
        const apen = await side.$eval('.mote-nav-meny', (d) => d.open);
        await side.keyboard.press('Escape');
        const lukketEsc = !(await side.$eval('.mote-nav-meny', (d) => d.open));
        await side.click('.mote-nav-meny > summary');
        await side.mouse.click(5, 400);
        const lukketUtenfor = !(await side.$eval('.mote-nav-meny', (d) => d.open));
        sjekk('«Under møtet» åpnes, og lukkes med Esc og et trykk utenfor', [apen, lukketEsc, lukketUtenfor], [true, true, true]);
        await side.goto(`${basis}${o.B}/mote/${o.mote}/stand-presentasjon`);
        const synligForst = await side.$eval('#presentasjon-verktoy', (v) => !v.classList.contains('skjult'));
        await vent(4600);
        const skjultEtterpa = await side.$eval('#presentasjon-verktoy', (v) => v.classList.contains('skjult') && getComputedStyle(v).pointerEvents === 'none');
        await side.mouse.move(200, 200);
        await side.mouse.move(220, 220);
        const tilbake = await side.$eval('#presentasjon-verktoy', (v) => !v.classList.contains('skjult'));
        sjekk('presentasjonen: «Lukk» synlig, skjult etter fire sekunder (og kan ikke trykkes da), tilbake når musa rører seg', [synligForst, skjultEtterpa, tilbake], [true, true, true]);

        // ---------------------------------------------------------------
        overskrift('Sceneklokka med video fra capture card');
        // ---------------------------------------------------------------
        const sceneAdresse = `${basis}${o.B}/live/${o.mote}/scene`;
        const sceneSvar = await side.goto(sceneAdresse);
        const vanligSvar = await (await kontekst.newPage()).goto(`${basis}${o.B}/min-konto`);
        sjekk('bare sceneklokka får bruke kamera (Permissions-Policy)',
            [/camera=\(self\)/.test(sceneSvar.headers()['permissions-policy'] || ''), /camera=\(\)/.test(vanligSvar.headers()['permissions-policy'] || '')], [true, true]);
        await side.waitForFunction(() => !document.getElementById('scene-videokilde').hidden, null, { timeout: 8000 });
        // Med testkameraet har nettleseren alltid gitt lov, så lista har kilden med navn i stedet for «Video fra capture card …».
        const kildeVerdier = await side.$$eval('#scene-videokilde option', (o) => o.map((x) => x.value));
        sjekk('valget er der: «Uten video» først, og en kilde å velge', [kildeVerdier[0], kildeVerdier.length >= 2], ['', true]);
        const videoGar = () => side.waitForFunction(() => document.body.classList.contains('scene-med-video')
            && document.getElementById('scene-video').videoWidth > 0, null, { timeout: 10000 }).then(() => true, () => false);
        await side.selectOption('#scene-videokilde', kildeVerdier[1]);
        const videoKilder = async () => side.$$eval('#scene-videokilde option', (o) => o.map((x) => x.textContent));
        sjekk('«Video fra …»: bildet vises ved siden av klokka, og kildene står med navn', [await videoGar(), (await videoKilder()).some((t) => /fake/i.test(t))], [true, true]);
        sjekk('...valget huskes på maskinen, og klokka går fortsatt',
            [!!(await side.evaluate(() => localStorage.getItem('showflow-scene-video'))), /^\d\d:\d\d/.test(await side.textContent('#scene-klokke'))], [true, true]);
        await side.reload();
        sjekk('åpnet på nytt: videoen starter av seg selv', await videoGar(), true);
        await side.selectOption('#scene-videokilde', '');
        sjekk('«Uten video»: bildet er borte, kameraet er sluppet, og valget er glemt',
            [await side.evaluate(() => document.body.classList.contains('scene-med-video')), await side.$eval('#scene-video', (v) => v.hidden && v.srcObject === null),
                await side.evaluate(() => localStorage.getItem('showflow-scene-video'))], [false, true, null]);

        // ---------------------------------------------------------------
        overskrift('OBS-kilden');
        // ---------------------------------------------------------------
        const obsNokkel = await usersRepo.lagApiNokkel(o.tenantId, o.admin);
        await meetingsRepo.settLiveDel(o.tenantId, o.mote, false);
        await meetingsRepo.settAktivtPunkt(o.tenantId, o.mote, p1);
        const obsSide = await kontekst.newPage();
        obsSide.on('pageerror', (f) => konsollfeil.push(f.message));
        await obsSide.goto(`${basis}${o.B}/api/v1/obs?nokkel=${obsNokkel}&mote=${o.mote}&vis=punkt,tid,neste`);
        const obsVist = await obsSide.waitForFunction(() => !document.getElementById('obs').classList.contains('borte') && document.getElementById('obs-punkt').textContent === 'Første', null, { timeout: 8000 }).then(() => true, () => false);
        sjekk('OBS-kilden viser punktet, neste og tiden igjen, på gjennomsiktig bakgrunn',
            [obsVist, await obsSide.textContent('#obs-neste'), /^\d+:\d\d$/.test(await obsSide.textContent('#obs-tid')), await obsSide.evaluate(() => getComputedStyle(document.body).backgroundColor)],
            [true, nb['styring.neste'].replace('{tittel}', 'Andre'), true, 'rgba(0, 0, 0, 0)']);
        await meetingsRepo.settAktivtPunkt(o.tenantId, o.mote, null);
        const obsBorte = await obsSide.waitForFunction(() => document.getElementById('obs').classList.contains('borte'), null, { timeout: 5000 }).then(() => true, () => false);
        sjekk('...og feltet forsvinner når ingenting går', obsBorte, true);
        await obsSide.close();

        // ---------------------------------------------------------------
        overskrift('Intercom (v1.81): snakke, lytte, kall og basestasjonen, med Chromes testmikrofon');
        // ---------------------------------------------------------------
        // Testmikrofonen piper omtrent én gang i sekundet. Det som spilles av, måles med måleren på siden (toppnivået,
        // omtrent ti ganger i sekundet); høyeste verdi over et tidsrom leses av et lite skript på siden.
        const intercomRepo = require('../src/repos/intercom');
        const prod = await intercomRepo.opprettKanal(o.tenantId, 'Produksjon');
        const lyd = await intercomRepo.opprettKanal(o.tenantId, 'Lyd');
        const IC = `${basis}${o.B}/intercom`;
        const kobleTil = async (s) => {
            await s.goto(IC);
            await s.click('#ic-koble');
            return s.waitForFunction(() => document.getElementById('ic-tilstand').dataset.tilstand === 'tilkoblet', null, { timeout: 8000 }).then(() => true, () => false);
        };
        const hoyesteNiva = (s, ms, sel = '#ic-ut-niva') => s.evaluate(([ms, sel]) => new Promise((ferdig) => {
            let maks = 0;
            const t = setInterval(() => { maks = Math.max(maks, Number(document.querySelector(sel).value) || 0); }, 20);
            setTimeout(() => { clearInterval(t); ferdig(maks); }, ms);
        }), [ms, sel]);
        const snakkerPa = (s, kanal) => s.$eval(`.intercom-kanal[data-kanal="${kanal}"] [data-snakker]`, (e) => e.textContent);
        const icA = await kontekst.newPage();
        icA.on('pageerror', (f) => konsollfeil.push(f.message));
        const lytterKontekst = await nettleser.newContext();
        const icB = await lytterKontekst.newPage();
        icB.on('pageerror', (f) => konsollfeil.push(f.message));
        await loggInn(icB, basis, o, 'moteleder');
        sjekk('to personer kobler til', [await kobleTil(icA), await kobleTil(icB)], [true, true]);
        sjekk('første gang: lytt på alle kanalene, snakk på den første',
            [await icB.$$eval('[data-lytt]', (b) => b.map((x) => x.checked)), await icB.$$eval('[data-snakk]', (b) => b.map((x) => x.checked))], [[true, true], [true, false]]);
        // Knappen kan flytte seg (et kall vises over lista), så musa flyttes dit før hvert trykk.
        const tilKnappen = async () => {
            const boks = await (await icA.$('#ic-ptt')).boundingBox();
            await icA.mouse.move(boks.x + boks.width / 2, boks.y + boks.height / 2);
        };
        await tilKnappen();
        await icA.mouse.down();
        const hort = await hoyesteNiva(icB, 2500);
        const vist = await snakkerPa(icB, prod);
        const egen = await hoyesteNiva(icA, 300, '#ic-mik-niva');
        sjekk('holdt inne: den andre hører det, og ser hvem som snakker på hvilken kanal',
            [hort > 0.02, vist.includes('Admin'), await snakkerPa(icB, lyd), await icA.getAttribute('#ic-ptt', 'aria-pressed'), egen > 0], [true, true, '', 'true', true]);
        await icA.mouse.up();
        const slapp = await icB.waitForFunction((k) => !document.querySelector(`.intercom-kanal[data-kanal="${k}"]`).classList.contains('noen-snakker'), prod, { timeout: 5000 }).then(() => true, () => false);
        await vent(400);
        sjekk('sluppet: stille, og «snakker» er borte', [slapp, await hoyesteNiva(icB, 1500) < 0.01, await icA.getAttribute('#ic-ptt', 'aria-pressed')], [true, true, 'false']);
        await icA.mouse.down();
        await vent(80);
        await icA.mouse.up();
        await vent(300);
        sjekk('et kort trykk låser knappen (den snakker videre)', [await icA.getAttribute('#ic-ptt', 'aria-pressed'), (await icA.getAttribute('#ic-ptt', 'class')).includes('laast'), await hoyesteNiva(icB, 2000) > 0.02], ['true', true, true]);
        await icA.mouse.down();
        await icA.mouse.up();
        sjekk('...og et nytt trykk slipper', await icA.getAttribute('#ic-ptt', 'aria-pressed'), 'false');
        await icA.focus('body');
        await icA.keyboard.down(' ');
        const medTast = await icA.getAttribute('#ic-ptt', 'aria-pressed');
        await icA.keyboard.up(' ');
        sjekk('mellomrom: snakker mens den holdes', [medTast, await icA.getAttribute('#ic-ptt', 'aria-pressed')], ['true', 'false']);
        await icB.click(`.intercom-kanal[data-kanal="${prod}"] [data-lytt]`);
        await vent(300);
        await tilKnappen();
        await icA.mouse.down();
        const ikkeLytt = await hoyesteNiva(icB, 2000);
        await icA.mouse.up();
        // Også hos serveren (siden filtrerer lyden selv, så lyden alene kunne ikke vist at beskjeden ikke gikk fram). «Inne» er
        // dem som lytter ELLER snakker, så «Snakk» slås av en liten stund for sjekken.
        await icB.click(`.intercom-kanal[data-kanal="${prod}"] [data-snakk]`);
        await vent(400);
        const inneProd = await icA.$eval(`.intercom-kanal[data-kanal="${prod}"] [data-inne]`, (e) => e.textContent);
        await icB.click(`.intercom-kanal[data-kanal="${prod}"] [data-snakk]`);
        sjekk('den som slår av «Lytt», hører ikke kanalen, og står ikke lenger som inne på den', [ikkeLytt < 0.01, inneProd.includes('Møteleder')], [true, false]);
        await icB.click(`.intercom-kanal[data-kanal="${prod}"] [data-kall]`);
        const kalt = await icA.waitForFunction(() => !document.getElementById('ic-kall').hidden, null, { timeout: 5000 }).then(() => true, () => false);
        sjekk('«Kall» blinker hos de andre, med navnet', [kalt, (await icA.textContent('#ic-kall')).includes('Møteleder'), (await icA.getAttribute(`.intercom-kanal[data-kanal="${prod}"]`, 'class')).includes('kalt')], [true, true, true]);
        await icB.reload();
        await icB.click('#ic-koble');
        await icB.waitForSelector('[data-lytt]');
        sjekk('valgene huskes på maskinen', await icB.$$eval('[data-lytt]', (b) => b.map((x) => x.checked)), [false, true]);

        // Direkte til én person (v1.83): ● foran den som er inne, og bare den ene hører.
        const bInne = await icA.waitForFunction((id) => {
            const o = document.querySelector(`#ic-direkte-velg option[value="${id}"]`);
            return o && o.textContent.startsWith('● ');
        }, String(o.moteleder), { timeout: 5000 }).then(() => true, () => false);
        await icA.selectOption('#ic-direkte-velg', String(o.moteleder));
        const direkteKnapp = await icA.textContent('#ic-ptt');
        await tilKnappen();
        await icA.mouse.down();
        const hortDirekte = await hoyesteNiva(icB, 2000);
        const tilDeg = await icB.$eval('#ic-hvem', (e) => (e.hidden ? '' : e.textContent));
        await icA.mouse.up();
        await icA.selectOption('#ic-direkte-velg', '');
        sjekk('direkte: den andre står som inne, knappen sier hvem du snakker til, og den ene hører det og ser «snakker til deg»',
            [bInne, direkteKnapp.includes('Møteleder'), hortDirekte > 0.02, tilDeg.includes(nb['intercom.snakkerTilDeg'].replace('{navn}', 'Admin'))], [true, true, true, true]);

        // Basestasjonen er for admin og gruppen «Basestasjoner» (v1.81); møtelederen her er med i gruppen.
        await usersRepo.settIntercomBase(o.tenantId, o.moteleder, true);
        const baseSide = await lytterKontekst.newPage();
        baseSide.on('pageerror', (f) => konsollfeil.push(f.message));
        await baseSide.goto(`${IC}/base`);
        await baseSide.click('#bs-tilgang');
        await baseSide.waitForSelector('.intercom-port');
        await baseSide.selectOption('.intercom-port select', String(lyd));
        // Terskelen helt ned: porten sender alt (testmikrofonen piper, men er stille mellom).
        await baseSide.$eval('.intercom-port input[type="range"]', (g) => { g.value = '-80'; g.dispatchEvent(new Event('input', { bubbles: true })); });
        await baseSide.click('#bs-start');
        const baseKoblet = await baseSide.waitForFunction(() => document.getElementById('bs-tilstand').dataset.tilstand === 'tilkoblet', null, { timeout: 8000 }).then(() => true, () => false);
        const fraBase = await hoyesteNiva(icA, 2500);
        await vent(200);
        sjekk('basestasjonen: lyden fra lydkortet når appen på portens kanal, merket som kablet',
            [baseKoblet, fraBase > 0.02, (await snakkerPa(icA, lyd)).includes(nb['intercom.kablet']), await snakkerPa(icA, prod)], [true, true, true, '']);
        await icA.click(`.intercom-kanal[data-kanal="${lyd}"] [data-snakk]`);
        await tilKnappen();
        await icA.mouse.down();
        const [tilBase, sett] = await baseSide.evaluate(() => new Promise((ferdig) => {
            let maks = 0;
            const tilstander = new Set();
            const t = setInterval(() => {
                maks = Math.max(maks, Number(document.querySelector('[data-ut]').value) || 0);
                tilstander.add(document.querySelector('.intercom-port-tilstand').dataset.tilstand);
            }, 20);
            setTimeout(() => { clearInterval(t); ferdig([maks, [...tilstander]]); }, 2500);
        }));
        await icA.mouse.up();
        sjekk('...lyd fra appen spilles ut på porten, og porten demper seg selv mens den gjør det', [tilBase > 0.02, sett.includes('dempet')], [true, true]);
        await baseSide.click('#bs-stopp');
        sjekk('stopp: basestasjonen kobler fra', await baseSide.$eval('#bs-tilstand', (e) => e.dataset.tilstand), 'ikkeTilkoblet');

        // Oppsettet lagret på organisasjonen (v1.86): lagre, hente på en «ny maskin» (nettleserens lager tømt), og
        // lydkortet funnet igjen på navnet når nettleserens id for det er en annen.
        {
            const baseNokkel = `showflow-intercom-base-${o.tenantId}`;
            const baseRader = async () => (await pool.query('SELECT id, navn, oppsett FROM intercom_basestasjoner WHERE tenant_id = ? ORDER BY id', [o.tenantId]))[0];
            const settPort = async (navn, endring) => {
                const rad = (await baseRader()).find((x) => x.navn === navn);
                const porter = JSON.parse(rad.oppsett);
                Object.assign(porter[0], endring);
                await pool.query('UPDATE intercom_basestasjoner SET oppsett = ? WHERE id = ?', [JSON.stringify(porter), rad.id]);
            };
            const melding = (tekst) => baseSide.waitForFunction((t) => document.getElementById('bs-lagre-melding').textContent === t, tekst, { timeout: 5000 }).then(() => true, () => false);
            const nyMaskin = async () => {
                await baseSide.evaluate((n) => localStorage.removeItem(n), baseNokkel);
                await baseSide.reload();
                await baseSide.click('#bs-tilgang');
                await baseSide.waitForSelector('.intercom-port');
            };
            const INN = '.intercom-port[data-port="0"] [data-enhet="inn"]';
            const KANAL = '.intercom-port[data-port="0"] select';
            const valgt = (sel) => baseSide.$eval(sel, (e) => [e.value, e.options[e.selectedIndex].textContent]);
            const advarsel = () => baseSide.$eval('#bs-melding', (e) => (e.hidden ? null : e.textContent));
            const iLista = () => baseSide.$$eval('#bs-lagrede-liste li', (l) => l.map((li) => li.querySelector('.intercom-lagrede-navn').textContent));

            const kort = await baseSide.$eval(INN, (e) => [...e.options].filter((x) => x.value).map((x) => [x.value, x.textContent]));
            await baseSide.selectOption(INN, kort[0][0]);
            sjekk('før noe er lagret: ingen liste, og «Lagre» uten navn ber om et navn',
                [await baseSide.$eval('#bs-lagrede', (e) => e.hidden), (await baseSide.click('#bs-lagre'), await melding(nb['intercom.baseNavnMangler'])), (await baseRader()).length], [true, true, 0]);
            await baseSide.fill('#bs-navn', 'Hovedsal');
            await baseSide.click('#bs-lagre');
            const lagretOk = await melding(nb['intercom.baseLagret'].replace('{navn}', 'Hovedsal'));
            let port0 = JSON.parse((await baseRader())[0].oppsett)[0];
            sjekk('«Lagre oppsettet»: porten lagres på organisasjonen med kanal, terskel og lydkortets id OG navn, og står i lista',
                [lagretOk, kort.length > 0, port0.kanal, port0.terskel, port0.inn, port0.innNavn, await iLista(), await baseSide.$eval('#bs-lagrede', (e) => e.hidden)],
                [true, true, lyd, -80, kort[0][0], kort[0][1], ['Hovedsal'], false]);

            await nyMaskin();
            sjekk('en maskin uten eget oppsett henter organisasjonens ene av seg selv: kanal, lydkort og navn er på plass',
                [await melding(nb['intercom.baseHentet'].replace('{navn}', 'Hovedsal')), (await valgt(KANAL))[0], await valgt(INN), await baseSide.inputValue('#bs-navn'), await advarsel(),
                    await baseSide.evaluate((n) => JSON.parse(localStorage.getItem(n)).navn, baseNokkel)],
                [true, String(lyd), kort[0], 'Hovedsal', null, 'Hovedsal']);

            await settPort('Hovedsal', { inn: 'id-fra-en-annen-maskin' });
            await nyMaskin();
            sjekk('...en annen id for lydkortet (en annen nettleser): kortet finnes igjen på navnet', [await valgt(INN), await advarsel()], [kort[0], null]);

            await settPort('Hovedsal', { inn: 'id-fra-en-annen-maskin', innNavn: 'Scarlett 18i20' });
            await nyMaskin();
            const manglerTekst = nb['intercom.baseEnhetMangler'].replace('{porter}', '1');
            await baseSide.click('#bs-start');
            await vent(600);
            await bilde(baseSide, 'base-lydkort-mangler');
            sjekk('...et lydkort som ikke finnes på maskinen, står som «ikke funnet» med navnet, og basestasjonen starter ikke på et annet kort',
                [await valgt(INN), await advarsel(), await baseSide.$eval('#bs-stopp', (e) => e.hidden), await baseSide.$eval('#bs-tilstand', (e) => e.dataset.tilstand || '')],
                [['?', `Scarlett 18i20 – ${nb['intercom.ikkeFunnet']}`], manglerTekst, true, '']);
            await baseSide.selectOption(INN, '');
            const etterValg = [await valgt(INN), await advarsel(), await baseSide.$eval(INN, (e) => [...e.options].some((x) => x.value === '?'))];
            await baseSide.click('#bs-start');
            const starter = await baseSide.waitForFunction(() => document.getElementById('bs-tilstand').dataset.tilstand === 'tilkoblet', null, { timeout: 8000 }).then(() => true, () => false);
            sjekk('...når et kort er valgt, er beskjeden borte og basestasjonen starter; «Hent» er låst mens den kjører',
                [etterValg, starter, await baseSide.$eval('[data-hent]', (e) => e.disabled)], [[['', nb['intercom.standard']], null, false], true, true]);
            await baseSide.click('#bs-stopp');
            const hentApen = await baseSide.$eval('[data-hent]', (e) => e.disabled);

            // Maskinen har nå sitt eget oppsett (standardkortet). Det går foran organisasjonens når siden åpnes igjen.
            await baseSide.reload();
            await baseSide.click('#bs-tilgang');
            await baseSide.waitForSelector('.intercom-port');
            sjekk('maskinens eget oppsett går foran organisasjonens når siden åpnes igjen', [hentApen, await valgt(INN), await advarsel(), await baseSide.textContent('#bs-lagre-melding')], [false, ['', nb['intercom.standard']], null, '']);

            await baseSide.selectOption(KANAL, String(prod));
            await baseSide.fill('#bs-navn', 'Ungdomssal');
            await baseSide.click('#bs-lagre');
            await melding(nb['intercom.baseLagret'].replace('{navn}', 'Ungdomssal'));
            await nyMaskin();
            const flere = [await melding(nb['intercom.baseVelgLagret']), await iLista(), await baseSide.inputValue('#bs-navn')];
            await baseSide.click('#bs-lagrede-liste li:nth-child(2) [data-hent]');
            await bilde(baseSide, 'base-to-oppsett');
            sjekk('to lagrede oppsett: ingen hentes av seg selv, og «Hent» tar i bruk det du velger',
                [flere, await melding(nb['intercom.baseHentet'].replace('{navn}', 'Ungdomssal')), (await valgt(KANAL))[0], await baseSide.inputValue('#bs-navn')],
                [[true, ['Hovedsal', 'Ungdomssal'], ''], true, String(prod), 'Ungdomssal']);

            let spurt = '';
            baseSide.once('dialog', (d) => { spurt = d.message(); d.dismiss(); });
            await baseSide.click('#bs-lagrede-liste li:nth-child(1) [data-slett]');
            await vent(300);
            const avbrutt = (await baseRader()).length;
            baseSide.once('dialog', (d) => d.accept());
            await baseSide.click('#bs-lagrede-liste li:nth-child(1) [data-slett]');
            const slettet = await melding(nb['intercom.baseSlettet'].replace('{navn}', 'Hovedsal'));
            sjekk('«Slett» spør først (avbryt lar det stå), og fjerner det så fra organisasjonen og lista',
                [spurt, avbrutt, slettet, (await baseRader()).map((x) => x.navn), await iLista()],
                [nb['intercom.baseSlettBekreft'].replace('{navn}', 'Hovedsal'), 2, true, ['Ungdomssal'], ['Ungdomssal']]);
        }
        // Live-visningen (v1.81): den som følger møtet, skal kunne snakke uten å gå fra siden.
        const liveSide = await kontekst.newPage();
        liveSide.on('pageerror', (f) => konsollfeil.push(f.message));
        await liveSide.goto(`${basis}${o.B}/live/${o.mote}`);
        await liveSide.click('#live-intercom-meny > summary');
        await liveSide.click('#ic-koble');
        const liveKoblet = await liveSide.waitForFunction(() => document.getElementById('ic-tilstand').dataset.tilstand === 'tilkoblet', null, { timeout: 8000 }).then(() => true, () => false);
        await liveSide.click('#live-intercom-meny > summary');
        const pttSynlig = await liveSide.isVisible('#ic-ptt');
        const panelSkjult = !(await liveSide.isVisible('#ic-kanaler'));
        const bKnapp = await (await icB.$('#ic-ptt')).boundingBox();
        await icB.mouse.move(bKnapp.x + bKnapp.width / 2, bKnapp.y + bKnapp.height / 2);
        await icB.mouse.down();
        const hvemVist = await liveSide.waitForFunction(() => {
            const el = document.getElementById('ic-hvem');
            return !el.hidden && el.textContent.includes('Møteleder') && el.textContent.includes('Produksjon');
        }, null, { timeout: 5000 }).then(() => true, () => false);
        const hortLive = await hoyesteNiva(liveSide, 2000);
        await icB.mouse.up();
        sjekk('live-visningen: koblet til fra panelet, snakkeknappen står igjen når kanallista lukkes, og den ser og hører hvem som snakker',
            [liveKoblet, pttSynlig, panelSkjult, hvemVist, hortLive > 0.02], [true, true, true, true, true]);
        const lKnapp = await (await liveSide.$('#ic-ptt')).boundingBox();
        await liveSide.mouse.move(lKnapp.x + lKnapp.width / 2, lKnapp.y + lKnapp.height / 2);
        await liveSide.mouse.down();
        const hortFraLive = await hoyesteNiva(icB, 2000);
        await liveSide.mouse.up();
        sjekk('...og kan snakke derfra, uten å gå fra siden', [hortFraLive > 0.02, liveSide.url().endsWith(`/live/${o.mote}`)], [true, true]);
        await liveSide.close();

        // Kontrollrommet (v1.81): den samme linja nederst, men mellomrom er fortsatt «Neste» og aldri snakkeknappen.
        const krSide = await kontekst.newPage();
        krSide.on('pageerror', (f) => konsollfeil.push(f.message));
        await krSide.goto(`${basis}${o.B}/kontrollrom/${o.mote}`);
        await krSide.click('#live-intercom-meny > summary');
        await krSide.click('#ic-koble');
        const krKoblet = await krSide.waitForFunction(() => document.getElementById('ic-tilstand').dataset.tilstand === 'tilkoblet', null, { timeout: 8000 }).then(() => true, () => false);
        await krSide.click('#live-intercom-meny > summary');
        // Fokus bort fra knappen som lukket panelet, så tasten går til siden (der intercomen ellers ville tatt den).
        await krSide.evaluate(() => document.activeElement && document.activeElement.blur());
        await krSide.keyboard.down(' ');
        const mellomromSnakker = await krSide.getAttribute('#ic-ptt', 'aria-pressed');
        await krSide.keyboard.up(' ');
        const kKnapp = await (await krSide.$('#ic-ptt')).boundingBox();
        await krSide.mouse.move(kKnapp.x + kKnapp.width / 2, kKnapp.y + kKnapp.height / 2);
        await krSide.mouse.down();
        const hortFraKr = await hoyesteNiva(icB, 2000);
        await krSide.mouse.up();
        sjekk('kontrollrommet: intercomen nederst, snakkeknappen virker, og mellomrom gjør den ikke til snakkeknapp', [krKoblet, mellomromSnakker, hortFraKr > 0.02], [true, 'false', true]);
        await krSide.close();
        // iPhone (v1.84.1): lydtråden i opptaket (AudioWorklet) gir ingenting, slik den har gjort på iPhone som app på
        // hjemskjermen. Etterlignet ved at opptakets meldinger aldri kommer fram. Vakten skal bytte til opptak uten lydtråd
        // (ScriptProcessor), og den andre hører det likevel. Gir heller ikke reserven noe, skal personen få beskjed.
        const medBruttOpptak = async (ogReserven) => {
            const k = await nettleser.newContext();
            // Snakk på «Lyd»: lytteren har slått av Produksjon over.
            await k.addInitScript(([nokkel, valg]) => {
                try { localStorage.setItem(nokkel, valg); } catch (e) { /* ingen lagring */ }
            }, [`showflow-intercom-${o.tenantId}`, JSON.stringify({ lytt: [prod, lyd], snakk: [lyd], volum: {}, mik: '', utgang: '' })]);
            await k.addInitScript((ogReserven) => {
                const Ekte = window.AudioWorkletNode;
                window.AudioWorkletNode = function (c, navn, valg) {
                    const node = new Ekte(c, navn, valg);
                    if (navn === 'intercom-opptak') Object.defineProperty(node.port, 'onmessage', { configurable: true, set() {}, get() { return null; } });
                    return node;
                };
                window.AudioWorkletNode.prototype = Ekte.prototype;
                if (ogReserven) AudioContext.prototype.createScriptProcessor = function () { return this.createGain(); };
            }, ogReserven);
            const s = await k.newPage();
            s.on('pageerror', (f) => konsollfeil.push(f.message));
            await loggInn(s, basis, o, 'admin');
            return { k, s };
        };
        const holdInne = async (s) => {
            const boks = await (await s.$('#ic-ptt')).boundingBox();
            await s.mouse.move(boks.x + boks.width / 2, boks.y + boks.height / 2);
            await s.mouse.down();
        };
        const reserve = await medBruttOpptak(false);
        const reserveKoblet = await kobleTil(reserve.s);
        await holdInne(reserve.s);
        const byttet = await reserve.s.waitForFunction(() => / sp( |$)/.test(document.getElementById('ic-lydstatus').textContent), null, { timeout: 8000 }).then(() => true, () => false);
        const hortReserve = await hoyesteNiva(icB, 2500);
        const egenReserve = await hoyesteNiva(reserve.s, 300, '#ic-mik-niva');
        await reserve.s.mouse.up();
        sjekk('opptaket uten lydtråd når lydtråden ikke gir noe (iPhone): den andre hører det, og måleren viser mikrofonen',
            [reserveKoblet, byttet, hortReserve > 0.02, egenReserve > 0], [true, true, true, true]);
        await reserve.k.close();

        const stille = await medBruttOpptak(true);
        await kobleTil(stille.s);
        await holdInne(stille.s);
        const meldingKom = await stille.s.waitForFunction((tekst) => document.getElementById('ic-ptt-hjelp').textContent === tekst, nb['intercom.mikrofonStille'], { timeout: 8000 }).then(() => true, () => false);
        await stille.s.mouse.up();
        await vent(300);
        sjekk('...gir heller ikke den noe: beskjed under knappen, som står også etter at knappen er sluppet',
            [meldingKom, await stille.s.textContent('#ic-ptt-hjelp'), await stille.s.getAttribute('#ic-ptt', 'aria-pressed')], [true, nb['intercom.mikrofonStille'], 'false']);
        await stille.k.close();

        // Mikrofonen døde mens siden sto åpen (v1.97.0): telefonen sov, eller en annen app tok mikrofonen. Sporet var
        // avsluttet, men opptaket fantes ennå, så snakkeknappen sendte ingenting før siden ble lastet på nytt.
        {
            const k = await nettleser.newContext();
            await k.addInitScript(([nokkel, valg]) => {
                try { localStorage.setItem(nokkel, valg); } catch (e) { /* ingen lagring */ }
            }, [`showflow-intercom-${o.tenantId}`, JSON.stringify({ lytt: [prod, lyd], snakk: [lyd], volum: {}, mik: '', utgang: '' })]);
            await k.addInitScript(() => {
                window.__strommer = [];
                const ekte = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
                navigator.mediaDevices.getUserMedia = async (c) => {
                    const strom = await ekte(c);
                    window.__strommer.push(strom);
                    return strom;
                };
            });
            const s = await k.newPage();
            s.on('pageerror', (f) => konsollfeil.push(f.message));
            await loggInn(s, basis, o, 'admin');
            const koblet = await kobleTil(s);
            await holdInne(s);
            const forst = await hoyesteNiva(icB, 2500);
            await s.mouse.up();
            await vent(400);
            // Som når telefonen har sovet: sporet er avsluttet, uten at siden er lastet på nytt.
            await s.evaluate(() => window.__strommer.forEach((strom) => strom.getTracks().forEach((spor) => spor.stop())));
            await holdInne(s);
            const etter = await hoyesteNiva(icB, 2500);
            await s.mouse.up();
            const apnet = await s.evaluate(() => window.__strommer.length);
            sjekk('en mikrofon som døde mens siden sto åpen, åpnes på nytt neste gang noen snakker, og den andre hører det (v1.97.0)',
                [koblet, forst > 0.02, apnet, etter > 0.02], [true, true, 2, true]);
            await k.close();
        }

        // Skjermen på telefon (v1.86): lyden stopper når skjermen låses, så siden holder skjermen på der den får lov,
        // og sier hva som gjelder. Etter at siden har vært skjult og lydmotoren sto stille, sier den at lyden var av.
        // Testen styrer klokkene (veggklokka og lydmotorens) og om siden er synlig, så ingenting må ventes på.
        {
            const telefon = async (holderSkjermen) => {
                const k = await nettleser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
                await k.addInitScript((virker) => {
                    Object.defineProperty(Navigator.prototype, 'wakeLock', { configurable: true, get: () => ({
                        request: () => (virker ? Promise.resolve({ released: false, release: () => Promise.resolve() }) : Promise.reject(new Error('ikke tillatt'))),
                    }) });
                    const ekteNaa = Date.now.bind(Date);
                    window.__vegg = 0;
                    window.__lyd = 0;
                    Date.now = () => ekteNaa() + window.__vegg;
                    const klokke = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'currentTime');
                    Object.defineProperty(BaseAudioContext.prototype, 'currentTime', { configurable: true, get() { return klokke.get.call(this) + window.__lyd; } });
                    let synlig = 'visible';
                    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => synlig });
                    window.__synlig = (v) => { synlig = v; document.dispatchEvent(new Event('visibilitychange')); };
                    // Tilkoblingene, så testen kan bryte den siste (som når nettet faller ut).
                    const EkteWs = window.WebSocket;
                    window.__ws = [];
                    window.WebSocket = function (adresse, protokoller) {
                        const ws = protokoller === undefined ? new EkteWs(adresse) : new EkteWs(adresse, protokoller);
                        window.__ws.push(ws);
                        return ws;
                    };
                    window.WebSocket.prototype = EkteWs.prototype;
                }, holderSkjermen);
                const s = await k.newPage();
                s.on('pageerror', (f) => konsollfeil.push(f.message));
                await loggInn(s, basis, o, 'moteleder');
                return { k, s, koblet: await kobleTil(s) };
            };
            const skjerm = (s) => s.$eval('#ic-skjerm', (e) => (e.hidden ? null : e.textContent));
            const borte = (s) => s.$eval('#ic-borte', (e) => (e.hidden ? null : e.textContent));
            // Skjult i `ms` millisekunder på veggklokka, mens lydmotorens klokke går `lydS` sekunder.
            const skjultI = async (s, ms, lydS) => {
                await s.evaluate(([ms, lydS]) => {
                    window.__synlig('hidden');
                    window.__vegg += ms;
                    window.__lyd += lydS;
                    window.__synlig('visible');
                }, [ms, lydS]);
                await vent(200);
            };

            const med = await telefon(true);
            sjekk('på telefon, når siden får holde skjermen på: «Skjermen holdes på ... lyden stopper hvis du låser»',
                [med.koblet, await med.s.evaluate(() => matchMedia('(pointer: coarse)').matches), await skjerm(med.s)], [true, true, nb['intercom.skjermPa']]);
            sjekk('...på en PC står det ingenting om skjermen', await skjerm(icA), null);
            await skjultI(med.s, 1000, 0);
            const kort = await borte(med.s);
            await skjultI(med.s, 60000, 60);
            const lydenGikk = await borte(med.s);
            await skjultI(med.s, 60000, 0.2);
            await bilde(med.s, 'telefon-skjerm');
            sjekk('skjult et øyeblikk, eller lenge mens lyden gikk (en fane i bakgrunnen): ingen beskjed. Skjult lenge mens lydmotoren sto: «Lyden var av ...»',
                [kort, lydenGikk, await borte(med.s)], [null, null, nb['intercom.varBorte']]);
            await med.s.click('#ic-oppsett > summary');
            await med.s.click('#ic-koble-fra');
            sjekk('...og koblet fra: begge beskjedene er borte', [await skjerm(med.s), await borte(med.s)], [null, null]);
            await med.k.close();

            const uten = await telefon(false);
            sjekk('når telefonen ikke lar siden holde skjermen på: «Hold skjermen på ...»', [uten.koblet, await skjerm(uten.s)], [true, nb['intercom.skjermAv']]);
            // Logget ut i mellomtiden, og tilkoblingen faller: neste forsøk får ikke noe token, og siden står som utlogget.
            await uten.k.clearCookies();
            await uten.s.evaluate(() => window.__ws[window.__ws.length - 1].close());
            const utlogget = await uten.s.waitForFunction(() => document.getElementById('ic-tilstand').dataset.tilstand === 'utlogget', null, { timeout: 8000 }).then(() => true, () => false);
            sjekk('...og koblet fra av serveren (utlogget): beskjeden om skjermen er borte, og «Koble til» står der igjen',
                [utlogget, await skjerm(uten.s), await uten.s.$eval('#ic-start', (e) => e.hidden)], [true, null, false]);
            await uten.k.close();
        }

        await lytterKontekst.close();
        await icA.close();

        // ---------------------------------------------------------------
        overskrift('Intercom uten internett (v1.89): serveren stoppes midt i samtalen');
        // ---------------------------------------------------------------
        {
            const nokkelIc = `showflow-intercom-${o.tenantId}`;
            // Hver side kan «miste» serveren uten at tilkoblingen lukkes (window.__stille): ingenting går ut, og ingenting
            // kommer inn. Slik ser det ut når ruteren mister internett.
            const medStilleNett = async (k) => k.addInitScript(() => {
                const Ekte = window.WebSocket;
                window.WebSocket = function (adresse, protokoller) {
                    const ws = protokoller === undefined ? new Ekte(adresse) : new Ekte(adresse, protokoller);
                    const send = ws.send.bind(ws);
                    ws.send = (d) => { if (!window.__stille) send(d); };
                    // Før sidens egne lyttere (de settes etterpå), så en melding stoppes helt.
                    ws.addEventListener('message', (e) => { if (window.__stille) e.stopImmediatePropagation(); });
                    return ws;
                };
                window.WebSocket.prototype = Ekte.prototype;
                Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
            });
            const kA = await nettleser.newContext();
            const kB = await nettleser.newContext();
            await medStilleNett(kB);
            const la = await kA.newPage();
            const lb = await kB.newPage();
            for (const s of [la, lb]) s.on('pageerror', (f) => konsollfeil.push(f.message));
            await loggInn(la, basis, o, 'admin');
            await loggInn(lb, basis, o, 'moteleder');
            const frisk = async (s) => {
                await s.goto(IC);
                await s.evaluate((n) => localStorage.removeItem(n), nokkelIc);
                return kobleTil(s);
            };
            const tilstand = (s, hva, ms = 15000) => s.waitForFunction((h) => document.getElementById('ic-tilstand').dataset.tilstand === h, hva, { timeout: ms }).then(() => true, () => false);
            const klar = (s) => s.waitForFunction(() => {
                const e = document.getElementById('ic-lokal');
                return e && !e.hidden && e.dataset.klar === '1';
            }, null, { timeout: 15000 }).then(() => true, () => false);
            const holdInne = async (s) => {
                const b = await (await s.$('#ic-ptt')).boundingBox();
                await s.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
                await s.mouse.down();
            };
            // Rammer per sekund hos mottakeren, lest av lydstatusen («↓N»).
            const rate = (s) => s.evaluate(() => new Promise((ferdig) => setTimeout(() => {
                const m = /↓(\d+)/.exec(document.getElementById('ic-lydstatus').textContent);
                ferdig(m ? Number(m[1]) : -1);
            }, 1200)));

            sjekk('to personer kobler til', [await frisk(la), await frisk(lb)], [true, true]);
            sjekk('reserven kommer opp av seg selv: begge når den andre direkte, og siden sier det',
                [await klar(la), await klar(lb), await la.textContent('#ic-lokal')], [true, true, nb['intercom.lokalKlar'].replace('{n}', '1')]);
            await holdInne(la);
            const viaServer = await hoyesteNiva(lb, 2000);
            const rateServer = await rate(lb);
            await la.mouse.up();
            sjekk('med serveren: lyden går som før, én gang (rundt femti rammer i sekundet)', [viaServer > 0.02, rateServer > 30 && rateServer < 70], [true, true]);

            await server.stopp();
            sjekk('serveren borte: begge sier at lyden går direkte på lokalnettet',
                [await tilstand(la, 'lokal'), await tilstand(lb, 'lokal'), await la.textContent('#ic-tilstand')], [true, true, nb['intercom.lokal']]);
            await holdInne(la);
            const direkte = await hoyesteNiva(lb, 2500);
            const hvem = await snakkerPa(lb, prod);
            const knapp = await la.getAttribute('#ic-ptt', 'aria-pressed');
            await la.mouse.up();
            sjekk('...den andre hører fortsatt, og ser hvem som snakker på kanalen', [direkte > 0.02, hvem.includes('Admin'), knapp], [true, true, 'true']);
            // Uten serveren vet de andre det av at rammene slutter å komme (regnet ut noen ganger i sekundet).
            const stille = await lb.waitForFunction((k) => document.querySelector(`.intercom-kanal[data-kanal="${k}"] [data-snakker]`).textContent === '', prod, { timeout: 4000 }).then(() => true, () => false);
            sjekk('...og «snakker» blir borte når knappen slippes', stille, true);
            await lb.click(`.intercom-kanal[data-kanal="${prod}"] [data-lytt]`);
            await holdInne(la);
            const utenLytt = await hoyesteNiva(lb, 1500);
            await la.mouse.up();
            await lb.click(`.intercom-kanal[data-kanal="${prod}"] [data-lytt]`);
            sjekk('...«Lytt» av gjelder også uten serveren', utenLytt < 0.01, true);
            await lb.click(`.intercom-kanal[data-kanal="${prod}"] [data-kall]`);
            const kalt = await la.waitForFunction(() => !document.getElementById('ic-kall').hidden, null, { timeout: 5000 }).then(() => true, () => false);
            sjekk('...og «Kall» går direkte, med navnet fra serverens liste', [kalt, (await la.textContent('#ic-kall')).includes('Møteleder')], [true, true]);
            await bilde(la, 'intercom-uten-server');

            server = await startPaPort(port);
            sjekk('serveren tilbake: begge kobler til igjen av seg selv, og reserven står klar som før',
                [await tilstand(la, 'tilkoblet', 40000), await tilstand(lb, 'tilkoblet', 40000), await klar(la), await la.textContent('#ic-lokal')],
                [true, true, true, nb['intercom.lokalKlar'].replace('{n}', '1')]);
            await vent(1200);
            await holdInne(la);
            const tilbake = await hoyesteNiva(lb, 2000);
            const rateTilbake = await rate(lb);
            await la.mouse.up();
            sjekk('...lyden går gjennom serveren igjen, og ingen ramme spilles to ganger', [tilbake > 0.02, rateTilbake > 30 && rateTilbake < 70], [true, true]);

            // Bare den ene mister serveren, uten at tilkoblingen lukkes: den merker det selv etter to pulser uten svar.
            await lb.evaluate(() => { window.__stille = true; });
            const merket = await tilstand(lb, 'lokal', 20000);
            await vent(1500);
            sjekk('den ene mister serveren uten at tilkoblingen lukkes: den merker det selv, og den andre står som tilkoblet',
                [merket, await la.getAttribute('#ic-tilstand', 'data-tilstand')], [true, 'tilkoblet']);
            await holdInne(la);
            const tilDenUten = await hoyesteNiva(lb, 2500);
            const rateUten = await rate(lb);
            await la.mouse.up();
            sjekk('...den som har serveren, når den andre direkte, én gang', [tilDenUten > 0.02, rateUten > 30 && rateUten < 70], [true, true]);
            await holdInne(lb);
            const fraDenUten = await hoyesteNiva(la, 2500);
            const inne = await la.$eval(`.intercom-kanal[data-kanal="${prod}"] [data-inne]`, (e) => e.textContent);
            const snakkerHosA = await snakkerPa(la, prod);
            await lb.mouse.up();
            sjekk('...den uten serveren høres av den andre, som fortsatt ser den som inne og som den som snakker',
                [fraDenUten > 0.02, inne.includes('Møteleder'), snakkerHosA.includes('Møteleder')], [true, true, true]);
            await lb.evaluate(() => { window.__stille = false; });
            sjekk('...og når nettet er tilbake, kobler den til igjen', await tilstand(lb, 'tilkoblet', 40000), true);

            // Samme ramme to veier: den andre kastes.
            const dobbel = await la.evaluate(() => {
                const levert = [];
                const f = new window.IntercomForbindelse({ tokenUrl: '', vedApen() {}, vedMelding() {}, vedLyd(l) { levert.push(l.kilde); }, vedTilstand() {} });
                const forste = [f.erNy(7, 100), f.erNy(7, 100), f.erNy(8, 100), f.erNy(7, 101), f.erNy(7, 100)];
                for (let i = 0; i < 200; i++) f.erNy(7, 200 + i);
                // Slik lyden faktisk leveres: samme ramme gjennom serveren og direkte.
                for (const kilde of [3, 3, 4]) f.lever({ kilde, kanaler: [1], ramme: new Uint8Array(164), seq: 55 });
                return [forste, f.erNy(7, 100), f.erNy(7, 399), levert];
            });
            sjekk('samme ramme (kilde og sekvensnummer) leveres én gang, per kilde, og et nummer kan brukes igjen etter en runde',
                dobbel, [[true, false, true, true, false], true, false, [3, 4]]);

            // Basestasjonen (det kablede anlegget) er med i reserven: begge veier uten serveren.
            await pool.query('DELETE FROM intercom_basestasjoner WHERE tenant_id = ?', [o.tenantId]);
            const bs = await kB.newPage();
            bs.on('pageerror', (f) => konsollfeil.push(f.message));
            await bs.goto(`${IC}/base`);
            await bs.click('#bs-tilgang');
            await bs.waitForSelector('.intercom-port');
            await bs.selectOption('.intercom-port select', String(lyd));
            await bs.$eval('.intercom-port input[type="range"]', (g) => { g.value = '-80'; g.dispatchEvent(new Event('input', { bubbles: true })); });
            await bs.click('#bs-start');
            const bsTilstand = (hva, ms = 15000) => bs.waitForFunction((h) => document.getElementById('bs-tilstand').dataset.tilstand === h, hva, { timeout: ms }).then(() => true, () => false);
            const bsKoblet = await bsTilstand('tilkoblet');
            // Admin når nå to direkte: møtelederens side og basestasjonen.
            const toKlare = await la.waitForFunction((t) => document.getElementById('ic-lokal').textContent === t, nb['intercom.lokalKlar'].replace('{n}', '2'), { timeout: 15000 }).then(() => true, () => false);
            await la.click(`.intercom-kanal[data-kanal="${lyd}"] [data-snakk]`);
            await server.stopp();
            const bsLokal = await bsTilstand('lokal');
            await tilstand(la, 'lokal');
            const fraAnlegget = await hoyesteNiva(la, 2500);
            const merketKablet = await snakkerPa(la, lyd);
            await holdInne(la);
            const tilAnlegget = await bs.evaluate(() => new Promise((ferdig) => {
                let maks = 0;
                const t = setInterval(() => { maks = Math.max(maks, Number(document.querySelector('[data-ut]').value) || 0); }, 20);
                setTimeout(() => { clearInterval(t); ferdig(maks); }, 2500);
            }));
            await la.mouse.up();
            sjekk('basestasjonen er med i reserven: den lenkes opp, og sier selv at lyden går direkte',
                [bsKoblet, toKlare, bsLokal, await bs.textContent('#bs-tilstand')], [true, true, true, nb['intercom.lokal']]);
            sjekk('...uten serveren går lyden fra det kablede anlegget til appen (merket som kablet), og fra appen ut på porten',
                [fraAnlegget > 0.02, merketKablet.includes(nb['intercom.kablet']), tilAnlegget > 0.02], [true, true, true]);
            server = await startPaPort(port);
            sjekk('...og begge kobler til igjen når serveren er tilbake', [await tilstand(la, 'tilkoblet', 40000), await bsTilstand('tilkoblet', 40000)], [true, true]);
            await bs.click('#bs-stopp');
            await bs.close();

            // Koblet fra av en selv: lenkene legges ned, og den andre mister reserven.
            await lb.click('#ic-oppsett > summary');
            await lb.click('#ic-koble-fra');
            const uten = await la.waitForFunction(() => document.getElementById('ic-lokal').dataset.klar !== '1' || document.getElementById('ic-lokal').hidden, null, { timeout: 10000 }).then(() => true, () => false);
            sjekk('«Koble fra» legger ned de direkte forbindelsene', [uten, await lb.$eval('#ic-lokal', (e) => e.hidden)], [true, true]);
            await kA.close();
            await kB.close();
        }

        // ---------------------------------------------------------------
        overskrift('Intercom (v1.92): en kanal du får, lyttes på, og siden uten kanaler laster seg selv');
        // ---------------------------------------------------------------
        {
            const ny = await intercomRepo.opprettKanal(o.tenantId, 'Ny kanal');
            const csrfK = ((await (await kontekst.request.get(`${IC}/kanaler`)).text()).match(/name="csrf" value="([a-f0-9]+)"/) || [])[1];
            const settTilgang = (kanal, felter) => kontekst.request.post(`${IC}/kanaler/${kanal}/tilgang`, { form: { csrf: csrfK, ...felter }, maxRedirects: 0 });
            await settTilgang(ny, { tilgang: 'medlemmer' });
            const mtKontekst = await nettleser.newContext();
            const mt = await mtKontekst.newPage();
            mt.on('pageerror', (f) => konsollfeil.push(f.message));
            await loggInn(mt, basis, o, 'moteleder');
            const lyttPa = (s, k) => s.$eval(`.intercom-kanal[data-kanal="${k}"] [data-lytt]`, (b) => b.checked);
            sjekk('møteleder kobler til, uten den nye kanalen', [await kobleTil(mt), await mt.$(`.intercom-kanal[data-kanal="${ny}"]`)], [true, null]);
            if (await lyttPa(mt, lyd)) await mt.click(`.intercom-kanal[data-kanal="${lyd}"] [data-lytt]`);
            await settTilgang(ny, { tilgang: 'medlemmer', medlem: String(o.moteleder) });
            const dukketOpp = await mt.waitForSelector(`.intercom-kanal[data-kanal="${ny}"]`, { timeout: 5000 }).then(() => true, () => false);
            const lagret = await mt.evaluate((n) => JSON.parse(localStorage.getItem(n) || 'null'), `showflow-intercom-${o.tenantId}`);
            sjekk('lagt til mens siden er åpen: kanalen dukker opp med lytting på, og huskes', [dukketOpp, dukketOpp && await lyttPa(mt, ny), !!lagret && Array.isArray(lagret.lytt) && lagret.lytt.includes(ny), !!lagret && Array.isArray(lagret.kjente) && lagret.kjente.includes(ny)],
                [true, true, true, true]);
            await mt.click(`.intercom-kanal[data-kanal="${ny}"] [data-lytt]`);
            await kobleTil(mt);
            sjekk('etter at siden er åpnet igjen: en kanal du har slått av lytting på, står av (også den nye)', [await lyttPa(mt, lyd), await lyttPa(mt, ny)], [false, false]);
            await mt.goto('about:blank');
            const ny2 = await intercomRepo.opprettKanal(o.tenantId, 'Kanal mens siden var lukket');
            await settTilgang(ny2, { tilgang: 'medlemmer', medlem: String(o.moteleder) });
            await kobleTil(mt);
            sjekk('en kanal du fikk mens siden var lukket: lytting på når den åpnes, og det du slo av, står av',
                [await lyttPa(mt, ny2), await lyttPa(mt, lyd), await lyttPa(mt, ny)], [true, false, false]);

            // En som ikke har noen kanaler, får en mens siden står åpen.
            const tom = await usersRepo.opprettInvitasjon(o.tenantId, { navn: 'Tom', epost: `tom@${o.slug}.local`, rolle: 'member' });
            await usersRepo.settPassordOgAktiver(tom.id, bcrypt.hashSync(PASSORD, 4));
            for (const k of [prod, lyd]) await settTilgang(k, { tilgang: 'medlemmer', medlem: String(o.moteleder) });
            const tomKontekst = await nettleser.newContext();
            const tp = await tomKontekst.newPage();
            tp.on('pageerror', (f) => konsollfeil.push(f.message));
            await loggInn(tp, basis, o, 'tom');
            await tp.goto(IC);
            sjekk('uten kanaler: siden sier det, og at den oppdaterer seg selv', [(await tp.textContent('main')).includes(nb['intercom.ingenKanaler']),
                (await tp.textContent('main')).includes(nb['intercom.oppdaterSeg']), await tp.$('#ic-koble')], [true, true, null]);
            await settTilgang(ny, { tilgang: 'medlemmer', medlem: String(tom.id) });
            // Hvert 15. sekund, og når siden vises igjen: her det siste, så testen slipper å vente.
            const lastet = await Promise.all([tp.waitForNavigation({ timeout: 8000 }), tp.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))])
                .then(() => true, () => false);
            sjekk('...lagt til: siden laster seg selv på nytt, med kanalen og knappen for å koble til',
                [lastet, !!(await tp.$('#ic-koble')), !!(await tp.$(`.intercom-kanal[data-kanal="${ny}"]`)) || (await tp.content()).includes('Ny kanal')], [true, true, true]);
            for (const k of [prod, lyd]) await settTilgang(k, { tilgang: 'alle' });
            await mtKontekst.close();
            await tomKontekst.close();
        }

        // ---------------------------------------------------------------
        overskrift('Intercomkanaler på et møte (v1.93): kortet under Rediger');
        // ---------------------------------------------------------------
        {
            const { iDag } = require('../src/helpers');
            const mId = await meetingsRepo.opprett(o.tenantId, { dato: iDag(), tid: '19:00', tittel: 'Konsert med kamera', notat: '' });
            const kamera = await staffingRolesRepo.opprettForMote(o.tenantId, mId, 'Konsertkamera');
            await meetingsRepo.settTildelinger(o.tenantId, mId, [{ roleId: kamera, userId: o.moteleder }]);
            const RED = `${basis}${o.B}/mote/${mId}/rediger`;
            await side.goto(`${RED}#intercom`);
            sjekk('kortet står på redigeringssiden, uten kanaler', [await side.isVisible('#intercom'), (await side.textContent('#intercom')).includes(nb['motekanal.ingen'])], [true, true]);
            await side.fill('#ny-motekanal', 'Kamera/TV');
            await Promise.all([side.waitForNavigation(), side.click('#intercom form[action$="/intercom"] button[type="submit"]')]);
            const [kanal] = await intercomRepo.hentMoteKanaler(o.tenantId, mId);
            sjekk('«Legg til»: kanalen står i kortet, og siden er tilbake ved kortet',
                [kanal && kanal.navn, kanal && await side.inputValue(`#motekanal-${kanal.id}`), new URL(side.url()).hash], ['Kamera/TV', 'Kamera/TV', '#intercom']);
            const rad = side.locator('.intercom-motekanal');
            await rad.getByLabel('Konsertkamera').check();
            await Promise.all([side.waitForNavigation(), rad.locator('form[action$="/lagre"] button[type="submit"]').click()]);
            sjekk('krysser av rollen og lagrer: lagret, og avkrysset når siden kommer tilbake',
                [(await intercomRepo.hentMoteKanaler(o.tenantId, mId))[0].roller, await side.locator('.intercom-motekanal').getByLabel('Konsertkamera').isChecked()], [[kamera], true]);
            await side.setViewportSize({ width: 375, height: 800 });
            await side.goto(`${RED}#intercom`);
            sjekk('på telefon: siden må ikke rulles sidelengs', await side.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
            await bilde(side, 'motekanal-mobil');
            await side.setViewportSize({ width: 1280, height: 720 });
            await side.goto(`${RED}#intercom`);
            await bilde(side, 'motekanal');
            const ml = await kontekstFor('moteleder');
            const koblet = await kobleTil(ml.side);
            const rekkefolge = await ml.side.$$eval('.intercom-kanal', (k) => k.map((el) => Number(el.dataset.kanal)));
            sjekk('møtelederen står i rollen: kanalen står øverst i intercomen', [koblet, rekkefolge[0]], [true, kanal.id]);
            await ml.k.close();
            side.once('dialog', (d) => d.accept());
            await Promise.all([side.waitForNavigation(), side.click('.intercom-motekanal form[action$="/slett"] button')]);
            sjekk('«Slett» med bekreftelse: kanalen er borte, og kortet sier det', [(await intercomRepo.hentMoteKanaler(o.tenantId, mId)).length,
                (await side.textContent('#intercom')).includes(nb['motekanal.ingen'])], [0, true]);
            await meetingsRepo.slett(o.tenantId, mId);
        }

        // ---------------------------------------------------------------
        overskrift('Notestativet under øvelsen (v1.87): følger lista styreren kjører');
        // ---------------------------------------------------------------
        {
            const nsId = await meetingsRepo.opprett(o.tenantId, { dato: '2099-08-02', tid: '11:00', tittel: 'Notestativ og øvelse', notat: '' });
            await meetingsRepo.settOvelse(o.tenantId, nsId, { dato: '2099-08-01', tid: '18:00' });
            await meetingsRepo.leggTilPunkt(o.tenantId, nsId, { tittel: 'Øvesang', type: 'sang', erOvelse: true });
            await meetingsRepo.leggTilPunkt(o.tenantId, nsId, { tittel: 'Møtesang', type: 'sang' });
            const stativ = await kontekst.newPage();
            stativ.on('pageerror', (f) => konsollfeil.push(f.message));
            await stativ.goto(`${basis}${o.B}/mote/${nsId}/stand`);
            const kortene = () => stativ.$$eval('.stand-kort', (k) => k.map((el) => [el.querySelector('.stand-kort-tittel').textContent, el.classList.contains('naa-spilles')]));
            const hint = () => stativ.$eval('#stand-del-hint', (el) => (el.hidden ? null : [el.querySelector('#stand-del-hint-tekst').textContent, el.querySelector('a').textContent.trim()]));
            const hintBlir = (tekst) => stativ.waitForFunction((t) => {
                const el = document.getElementById('stand-del-hint');
                return t === null ? el.hidden : !el.hidden && document.getElementById('stand-del-hint-tekst').textContent === t;
            }, tekst, { timeout: 8000 }).then(() => true, () => false);
            sjekk('før øvelsen kjøres: møtets sang, faner for å bytte, og ingen beskjed', [await kortene(), (await stativ.$$('.stand-del')).length, await hint()], [[['Møtesang', false]], 2, null]);

            const krOv = await kontekst.newPage();
            krOv.on('pageerror', (f) => konsollfeil.push(f.message));
            await krOv.goto(`${basis}${o.B}/kontrollrom/${nsId}`);
            await krOv.waitForFunction(() => { const k = document.getElementById('kr-kontroll'); return k && !k.hidden && !k.disabled; }, null, { timeout: 10000 });
            await krOv.click('#kr-del button[data-del="ovelse"]');
            const sierFra = await hintBlir(nb['stand.kjorerOvelsen']);
            sjekk('styreren bytter til øvelsen: notestativet sier fra med en lenke, og bytter ikke liste av seg selv',
                [sierFra, await hint(), await kortene()], [true, [nb['stand.kjorerOvelsen'], nb['stand.visOvelsen']], [['Møtesang', false]]]);
            await Promise.all([stativ.waitForNavigation(), stativ.click('#stand-del-hint a')]);
            const borte = await hintBlir(null);
            await krOv.click('#kr-neste');
            const spilles = await stativ.waitForFunction(() => { const k = document.querySelector('.stand-kort'); return k && k.classList.contains('naa-spilles'); }, null, { timeout: 8000 }).then(() => true, () => false);
            sjekk('lenken viser øvelsens sanger, beskjeden er borte, og «spilles nå» følger punktet styreren starter i øvelsen',
                [stativ.url().endsWith('/stand?del=ovelse'), borte, spilles, await kortene()], [true, true, true, [['Øvesang', true]]]);
            krOv.once('dialog', (d) => d.accept());
            await krOv.click('#kr-del button[data-del="mote"]');
            sjekk('...og når styreren går over til møtet, sier siden fra om det', [await hintBlir(nb['stand.kjorerMotet']), await hint()], [true, [nb['stand.kjorerMotet'], nb['stand.visMotet']]]);
            await stativ.close();
            await krOv.close();
        }

        // ---------------------------------------------------------------
        overskrift('Delte notater (v1.88): brikkene på møtesiden, og live-visningen som får notatet med én gang');
        // ---------------------------------------------------------------
        {
            await staffingRolesRepo.opprett(o.tenantId, 'Kamera');
            const kamera = (await staffingRolesRepo.hentAlle(o.tenantId)).find((r) => r.navn === 'Kamera').id;
            const dn = await meetingsRepo.opprett(o.tenantId, { dato: iDag(), tid: '11:00', tittel: 'Delte notater', notat: '' });
            await pool.query('UPDATE meetings SET plan_publisert = 1 WHERE id = ?', [dn]);
            for (const tittel of ['Åpning', 'Tale']) await meetingsRepo.leggTilPunkt(o.tenantId, dn, { tittel, type: 'annet', varighetMin: 5 });
            const [dp1, dp2] = (await meetingsRepo.finn(o.tenantId, dn)).kjoreplan.map((p) => p.id);
            await meetingsRepo.settTildelinger(o.tenantId, dn, [{ roleId: kamera, userId: o.admin }, { roleId: kamera, userId: o.moteleder }]);
            await meetingsRepo.settAktivtPunkt(o.tenantId, dn, dp1);

            // Leseren (møtelederen, som også står i Kamera) følger møtet live og skriver sitt eget notat.
            const leserKontekst = await nettleser.newContext();
            const leser = await leserKontekst.newPage();
            leser.on('pageerror', (f) => konsollfeil.push(f.message));
            await loggInn(leser, basis, o, 'moteleder');
            await leser.goto(`${basis}${o.B}/live/${dn}`);
            await leser.waitForSelector('#live-notat-felt', { timeout: 10000 });
            const egenDeling = await leser.$eval('#live-notat-deling', (el) => el.textContent);
            await leser.click('#live-notat-felt');
            await leser.keyboard.type('Min egen huskelapp');

            // Den som skriver (admin), åpner «Mitt notat» på møtesiden og velger rollen.
            const skriver = await kontekst.newPage();
            skriver.on('pageerror', (f) => konsollfeil.push(f.message));
            await skriver.goto(`${basis}${o.B}/mote/${dn}`);
            await skriver.click(`#punkt-${dp1} .punkt-notat > summary`);
            await skriver.fill(`#punkt-${dp1} textarea[name="notat"]`, 'Nærbilde på taleren\nKamera 2');
            const brikke = `#punkt-${dp1} .del-valg:has(input[name="delRolle"][value="${kamera}"])`;
            // «Del notatet» (v1.96.1): rollene er skjult til bryteren er krysset av.
            const synlig = (sel) => skriver.$eval(sel, (el) => el.checkVisibility());
            const forBryter = [await synlig(`#punkt-${dp1} .del-med`), await synlig(`#punkt-${dp1} .del-hint`)];
            await skriver.click(`#punkt-${dp1} label[for="del-notat-${dp1}"]`);
            sjekk('«Del notatet»: rollene er skjult og forklaringen vises til bryteren krysses av, og omvendt når den er det',
                [forBryter, await skriver.$eval(`#del-notat-${dp1}`, (el) => el.checked), await synlig(`#punkt-${dp1} .del-med`), await synlig(`#punkt-${dp1} .del-hint`)],
                [[false, true], true, true, false]);
            const brikkeFor = await skriver.$eval(`${brikke} span`, (el) => getComputedStyle(el).backgroundColor);
            await skriver.click(brikke);
            const valgt = await skriver.$eval(brikke, (el) => ({
                krysset: el.querySelector('input').checked,
                farge: getComputedStyle(el.querySelector('span')).backgroundColor,
                hake: getComputedStyle(el.querySelector('span'), '::before').content,
            }));
            sjekk('brikka for rollen: et trykk krysser av, og den skifter farge og får en hake',
                [valgt.krysset, valgt.farge !== brikkeFor, /✓/.test(valgt.hake)], [true, true, true]);
            await Promise.all([skriver.waitForNavigation(), skriver.click(`#punkt-${dp1} .punkt-notat-skjema button[type="submit"]`)]);
            const etter = await skriver.evaluate(([a, b]) => {
                const tekst = document.querySelector(`#punkt-${a} .mitt-notat-tekst`);
                const felt = document.querySelector(`#punkt-${a} textarea[name="notat"]`);
                return {
                    anker: location.hash,
                    status: document.querySelector(`#punkt-${a} .mitt-notat .del-status`).textContent.trim(),
                    merke: !!document.querySelector(`#punkt-${a} .delt-merke`),
                    tekst: tekst && tekst.innerText,
                    linjer: tekst ? Math.round(tekst.getBoundingClientRect().height / parseFloat(getComputedStyle(tekst).lineHeight)) : 0,
                    // checkVisibility: et felt i en lukket <details> har en boks i Chrome, men vises ikke.
                    skjemaSynlig: felt.checkVisibility(),
                    endreApen: document.querySelector(`#punkt-${a} .punkt-notat-endre`).open,
                    nesteKrysset: [...document.querySelectorAll(`#punkt-${b} input[name="delRolle"]:checked`)].length,
                    nesteBryter: document.querySelector(`#del-notat-${b}`).checked,
                };
            }, [dp1, dp2]);
            sjekk('etter lagring (v1.96.1): tilbake på punktet, hele teksten står i punktet over to linjer, skjemaet er borte bak «Endre notatet», «Delt» og hvem det deles med, og valget er husket på neste punkt',
                etter, { anker: `#punkt-${dp1}`, status: nb['notat.delesMed'].replace('{hvem}', 'Kamera'), merke: true, tekst: 'Nærbilde på taleren\nKamera 2', linjer: 2,
                    skjemaSynlig: false, endreApen: false, nesteKrysset: 1, nesteBryter: true });
            await skriver.click(`#punkt-${dp1} .punkt-notat-endre > summary`);
            sjekk('...«Endre notatet» åpner skjemaet med teksten i', await skriver.$eval(`#punkt-${dp1} textarea[name="notat"]`, (el) => el.checkVisibility() && el.value), 'Nærbilde på taleren\nKamera 2');
            await bilde(skriver, 'mitt-notat-lagret');

            const kom = await leser.waitForFunction(() => {
                const el = document.querySelector('#live-delte .live-delt-notat');
                return el && el.textContent;
            }, null, { timeout: 8000 }).then((h) => h.jsonValue(), () => null);
            const hosLeser = await leser.evaluate(() => ({
                felt: document.getElementById('live-notat-felt').value,
                fokus: document.activeElement && document.activeElement.id,
                iLista: [...document.querySelectorAll('.live-liste-delt')].map((el) => el.textContent),
            }));
            sjekk('live: notatet kommer under punktet uten ny innlasting, med navnet, og står i lista',
                [kom, hosLeser.iLista], ['Admin: Nærbilde på taleren\nKamera 2', ['Admin: Nærbilde på taleren\nKamera 2']]);
            sjekk('...og det leseren selv holdt på å skrive, står urørt med markøren i feltet', [hosLeser.felt, hosLeser.fokus], ['Min egen huskelapp', 'live-notat-felt']);
            sjekk('...under leserens eget notatfelt står det at bare hen ser det', egenDeling, nb['notat.bareDu']);

            // Den som delte, ser i live hvem notatet deles med.
            await skriver.goto(`${basis}${o.B}/live/${dn}`);
            await skriver.waitForSelector('#live-notat-felt', { timeout: 10000 });
            sjekk('live for den som delte: notatet står i feltet, og under står hvem det deles med',
                [await skriver.$eval('#live-notat-felt', (el) => el.value), await skriver.$eval('#live-notat-deling', (el) => el.textContent), await skriver.$$eval('#live-delte .live-delt-notat', (l) => l.length)],
                ['Nærbilde på taleren\nKamera 2', nb['notat.delesMed'].replace('{hvem}', 'Kamera'), 0]);
            await bilde(leser, 'delte-notater-live');
            await skriver.close();
            await leserKontekst.close();
        }

        // ---------------------------------------------------------------
        overskrift('Personvelgeren (v1.88): de som har rollen som vanlig rolle, står først');
        // ---------------------------------------------------------------
        {
            await staffingRolesRepo.opprett(o.tenantId, 'Bildemiks');
            await staffingRolesRepo.opprett(o.tenantId, 'Barnepass', 'sondagsskole');
            const roller = await staffingRolesRepo.hentAlle(o.tenantId);
            const rolle = (navn) => roller.find((r) => r.navn === navn).id;
            // Møtelederen har Kamera og Barnepass som vanlige roller, ingen har Bildemiks.
            await usersRepo.settVanligeRoller(o.tenantId, o.moteleder, [rolle('Kamera'), rolle('Barnepass')]);
            const navn = (await usersRepo.hentAlle(o.tenantId)).map((p) => p.navn);
            const uten = (hvem) => navn.filter((n) => n !== hvem);

            const velger = await kontekst.newPage();
            velger.on('pageerror', (f) => konsollfeil.push(f.message));
            // Lista i velgeren slik den står: «# tekst» for en overskrift, ellers personens navn.
            const listeFor = async (rolleId) => {
                await velger.click(`td[data-celle][data-rolle-id="${rolleId}"] [data-apne]`);
                await velger.waitForSelector('[data-velger]:not([hidden])');
                const liste = await velger.$$eval('[data-velger-liste] > *', (els) => els.map((el) =>
                    (el.classList.contains('matrise-velg-gruppe') ? '# ' + el.textContent : el.querySelector('span').textContent)));
                const fokus = await velger.evaluate(() => { const a = document.activeElement; return a && a.closest('label') ? a.closest('label').querySelector('span').textContent : null; });
                await bilde(velger, 'personvelger-' + rolleId);
                await velger.keyboard.press('Escape');
                return { liste, fokus };
            };

            await velger.goto(`${basis}${o.B}/admin/matrise`);
            const kamera = await listeFor(rolle('Kamera'));
            sjekk('matrisen: i cella for rollen står den som har den som vanlig rolle, først, under en overskrift, og resten under «Andre»',
                kamera.liste, ['# ' + nb['matrise.vanligRolle'], 'Møteleder', '# ' + nb['matrise.andre'], ...uten('Møteleder')]);
            sjekk('...og markøren står på den første', kamera.fokus, 'Møteleder');
            const miks = await listeFor(rolle('Bildemiks'));
            sjekk('...en rolle ingen har som vanlig rolle, viser lista som før, uten overskrifter', miks.liste, navn);

            await velger.goto(`${basis}${o.B}/sondagsskole`);
            const barnepass = await listeFor(rolle('Barnepass'));
            sjekk('søndagsskolen: samme velger, samme rekkefølge',
                barnepass.liste, ['# ' + nb['matrise.vanligRolle'], 'Møteleder', '# ' + nb['matrise.andre'], ...uten('Møteleder')]);
            await velger.close();
        }

        // ---------------------------------------------------------------
        overskrift('Innboksen (v1.89): samtalen henter nye meldinger av seg selv, begge veier');
        // ---------------------------------------------------------------
        {
            const henvendelserRepo = require('../src/repos/henvendelser');
            const sakId = await henvendelserRepo.opprettKontakt({ navn: 'Kari Kunde', kirke: 'Testkirken', epost: `kari@${TESTDOMENE}`, storrelse: 'Under 25', melding: 'Vi vil se en demo.' }, 'nb');
            const { token } = await henvendelserRepo.finn(sakId);
            // [klasser, navn, tekst] for hver melding i samtalen.
            const samtale = (s) => s.$$eval('[data-samtale] [data-melding]', (els) => els.map((el) =>
                [el.className, el.querySelector('.chat-meta').textContent.split(' · ')[0], el.querySelector('.chat-tekst').textContent]));
            const antallBlir = (s, n) => s.waitForFunction((n) => document.querySelectorAll('[data-samtale] [data-melding]').length === n, n, { timeout: 8000 }).then(() => true, () => false);
            // Meldingen slik den står i siden, uten luft mellom taggene: skriptets og malens skal være like.
            const bygd = (s, id) => s.$eval(`[data-melding="${id}"]`, (el) => el.outerHTML.replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim());

            // Kunden (ingen innlogging, bare lenken). Klokka på siden styres herfra: samtalen spør hvert tiende sekund.
            const kundeKontekst = await nettleser.newContext();
            const kunde = await kundeKontekst.newPage();
            kunde.on('pageerror', (f) => konsollfeil.push(f.message));
            await kunde.clock.install();
            await kunde.goto(`${basis}/henvendelse/${token}`);
            sjekk('kundens lenke viser det kunden skrev, som sin egen melding', await samtale(kunde), [['chat-melding egen', 'Kari Kunde', 'Vi vil se en demo.']]);
            const svarId = await henvendelserRepo.fraMsp(sakId, 'Hei Kari! <b>Når passer det?</b>');
            await kunde.clock.fastForward(10500);
            const kom = await antallBlir(kunde, 2);
            const hentet = await bygd(kunde, svarId);
            await kunde.reload();
            sjekk('et svar fra oss kommer av seg selv, bygd likt med det siden tegner ved innlasting, og teksten er tekst (ikke HTML)',
                [kom, hentet === await bygd(kunde, svarId), hentet.includes('&lt;b&gt;'), (await samtale(kunde))[1]],
                [true, true, true, ['chat-melding', 'Showflow', 'Hei Kari! <b>Når passer det?</b>']]);
            await kunde.fill('#svar-tekst', 'Torsdag passer fint.');
            await Promise.all([kunde.waitForNavigation(), kunde.click('#svar > form button[type="submit"]')]);
            sjekk('kunden svarer i skjemaet: svaret står sist, som kundens eget', (await samtale(kunde)).slice(-1), [['chat-melding egen', 'Kari Kunde', 'Torsdag passer fint.']]);

            // MSP-admin: ser samtalen, og kundens neste melding kommer av seg selv.
            const masterEpost = `master-${Math.random().toString(36).slice(2, 8)}@${TESTDOMENE}`;
            await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)', [masterEpost, bcrypt.hashSync(PASSORD, 4), 'Nettlesermaster']);
            const masterKontekst = await nettleser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
            const mp = await masterKontekst.newPage();
            mp.on('pageerror', (f) => konsollfeil.push(f.message));
            await mp.clock.install();
            await mp.goto(`${basis}/master`);
            await mp.fill('#epost', masterEpost);
            await mp.fill('#passord', PASSORD);
            await Promise.all([mp.waitForNavigation(), mp.click('button[type="submit"]')]);
            await mp.goto(`${basis}/master/innboks/${sakId}`);
            sjekk('MSP-admin ser hele samtalen, med sine egne svar som «Du»',
                (await samtale(mp)).map((m) => [m[0], m[1]]), [['chat-melding', 'Kari Kunde'], ['chat-melding egen', nb['innboks.du']], ['chat-melding', 'Kari Kunde']]);
            await henvendelserRepo.fraKunde(sakId, 'En ting til: kan vi være fem?');
            await mp.clock.fastForward(10500);
            sjekk('...og kundens neste melding kommer av seg selv', [await antallBlir(mp, 4), (await samtale(mp)).slice(-1)], [true, [['chat-melding', 'Kari Kunde', 'En ting til: kan vi være fem?']]]);
            await mp.fill('#svar-tekst', 'Ja, det går fint.');
            await Promise.all([mp.waitForNavigation(), mp.click('#svar > form button[type="submit"]')]);
            await kunde.clock.fastForward(10500);
            sjekk('...og svaret derfra kommer hos kunden uten ny innlasting', [await antallBlir(kunde, 5), (await samtale(kunde)).slice(-1)], [true, [['chat-melding', 'Showflow', 'Ja, det går fint.']]]);

            // En feilmelding fra en person i en organisasjon: «Kopier til Claude» hos MSP-admin, og svaret hos personen.
            const feilId = await henvendelserRepo.opprettFeil(o.tenantId, { id: o.moteleder, navn: 'Møteleder', epost: `moteleder@${o.slug}.local`, rolle: 'moteleder' },
                { tekst: 'Knappen virker ikke.', side: '/mote/1', nettleser: 'Testleser', versjon: '1.89.0', sprak: 'nb' });
            await mp.goto(`${basis}/master/innboks/${feilId}`);
            await mp.click('[data-kopier]');
            const kopiert = await mp.waitForFunction((t) => document.querySelector('[data-kopier]').textContent === t, nb['innboks.kopiert'], { timeout: 5000 }).then(() => true, () => false);
            const utklipp = await mp.evaluate(() => navigator.clipboard.readText());
            sjekk('«Kopier til Claude» legger teksten på utklippstavla og sier fra',
                [kopiert, utklipp === await mp.$eval('#til-claude', (e) => e.value), utklipp.includes('Knappen virker ikke.')], [true, true, true]);
            const melder = await kontekstFor('moteleder');
            await melder.side.clock.install();
            await melder.side.goto(`${basis}${o.B}/feilmelding/${feilId}`);
            await henvendelserRepo.fraMsp(feilId, 'Takk, vi ser på det.');
            await melder.side.clock.fastForward(10500);
            sjekk('personen som meldte feilen, får svaret i samtalen av seg selv, fra «Support»',
                [await antallBlir(melder.side, 2), (await samtale(melder.side)).map((m) => [m[0], m[1]])], [true, [['chat-melding egen', nb['innboks.du']], ['chat-melding', nb['feilmelding.support']]]]);
            await melder.k.close();
            await masterKontekst.close();
            await kundeKontekst.close();
        }

        // ---------------------------------------------------------------
        overskrift('Notestativet (v1.89): toneart, capo, «bla for alle» og merknader');
        // ---------------------------------------------------------------
        {
            const vedlegg = require('../src/vedlegg');
            const { lagPng } = require('./testhjelp');
            const sang = await sangerRepo.opprett(o.tenantId, {
                tittel: 'Stor er din trofasthet', standardToneart: 'G',
                chordproTekst: '[G]Stor er din [C]trofast[G]het\n[D]Morgen for [G]morgen',
            }, o.admin);
            // To notesider på sangen i biblioteket (ekte bildefiler, så sidene kan tegnes på).
            const noteIder = [];
            for (const navn of ['side1.png', 'side2.png']) {
                const buffer = lagPng({ bredde: 320, hoyde: 200 });
                const lagret = await vedlegg.lagreForSang(o.tenantId, sang, { originalname: navn, buffer });
                await vedleggRepo.opprettForSang(o.tenantId, sang, { type: 'node', opprinneligNavn: navn, lagretFilnavn: lagret, mimetype: 'image/png', storrelseBytes: buffer.length });
                noteIder.push((await pool.query('SELECT id FROM kjoreplan_vedlegg WHERE lagret_filnavn = ?', [lagret]))[0][0].id);
            }
            const sm = await meetingsRepo.opprett(o.tenantId, { dato: '2099-09-06', tid: '11:00', tittel: 'Notestativprøve', notat: '' });
            await pool.query('UPDATE meetings SET plan_publisert = 1 WHERE id = ?', [sm]);
            // Møtet spiller sangen i A (sangen står i G i biblioteket).
            await meetingsRepo.leggTilPunkt(o.tenantId, sm, { tittel: 'Stor er din trofasthet', type: 'sang', sangId: sang, toneart: 'A' });
            const punkt = (await meetingsRepo.finn(o.tenantId, sm)).kjoreplan[0].id;
            const STAND = `${basis}${o.B}/mote/${sm}/stand`;

            const a = await kontekst.newPage();
            a.on('pageerror', (f) => konsollfeil.push(f.message));
            await a.goto(STAND);
            // Akkordene i arket: enkeltstående A–G (med # eller b), eller tall i Nashville-visningen.
            const akkorder = (s) => s.$eval('[data-akkordark-ut]', (el) => [...new Set((el.textContent.match(/(^|\s)([A-G][#b]?|[1-7])(?=\s|$)/g) || []).map((x) => x.trim()))].sort());
            const hint = (s) => s.$eval('[data-capo-hint]', (el) => (el.hidden ? null : el.textContent));
            sjekk('arket åpnes i tonearten møtet spiller i (A), ikke den det står i i biblioteket (G), og uten capo-hint',
                [await akkorder(a), await a.$eval('[data-toneart-velger]', (v) => v.value), await hint(a)], [['A', 'D', 'E'], 'A', null]);
            await a.selectOption('[data-toneart-velger]', 'G');
            sjekk('en annen toneart: akkordene flyttes, og hintet sier hvor capoen skal og hva bandet spiller',
                [await akkorder(a), (await hint(a) || '').endsWith(`${nb['stand.capo'].replace('{n}', '2')} · ${nb['stand.bandetSpiller'].replace('{toneart}', 'A')}`)], [['C', 'D', 'G'], true]);
            await a.click('.stand-akkordark-verktoy details > summary');
            await a.click('[data-modus="nashville"]');
            const tall = await akkorder(a);
            await a.click('[data-modus="tekst"]');
            const bareTekst = await akkorder(a);
            await a.click('[data-modus="akkorder"]');
            sjekk('Nashville-tall og «skjul akkorder»', [tall, bareTekst, await akkorder(a)], [['1', '4', '5'], [], ['C', 'D', 'G']]);
            await a.click('[data-min-toneart]');
            const husket = await a.waitForFunction((t) => document.querySelector('[data-min-toneart]').textContent === t, nb['stand.minToneartFjern'], { timeout: 5000 }).then(() => true, () => false);
            await a.reload();
            sjekk('«Husk for meg»: tonearten er lagret på personen, og arket åpnes i den neste gang, med capo-hintet',
                [husket, (await pool.query('SELECT toneart FROM bruker_sang_toneart WHERE user_id = ? AND sang_id = ?', [o.admin, sang]))[0].map((r) => r.toneart),
                    await akkorder(a), (await hint(a) || '').includes(nb['stand.capo'].replace('{n}', '2'))], [true, ['G'], ['C', 'D', 'G'], true]);

            // «Bla for alle»: den som tar styringen, blar for dem som følger.
            const folger = await kontekstFor('moteleder');
            const b = folger.side;
            await b.goto(STAND);
            const sideHos = (s) => s.$eval('[data-pager-status]', (el) => el.textContent);
            const sideTekst = (i) => nb['stand.side'].replace('{i}', i).replace('{n}', '2');
            const knappMed = (s, tekst) => s.locator('[data-leder-rad] button', { hasText: tekst });
            await knappMed(a, nb['stand.taLederskap']).click();
            const folgerNa = await b.waitForFunction((t) => document.querySelector('[data-leder-rad]').textContent.includes(t), nb['stand.folgerNavn'].replace('{navn}', 'Admin'), { timeout: 8000 }).then(() => true, () => false);
            await a.click('[data-pager-neste]');
            const bladd = await b.waitForFunction((t) => document.querySelector('[data-pager-status]').textContent === t, sideTekst(2), { timeout: 8000 }).then(() => true, () => false);
            sjekk('den som tar styringen, blar for de andre: de ser hvem de følger, og siden bytter hos dem',
                [folgerNa, bladd, await b.$$eval('.stand-bilde-wrap', (w) => w.map((x) => x.hidden))], [true, true, [true, false]]);
            await knappMed(b, nb['stand.blaSelv']).click();
            await a.click('[data-pager-forrige]');
            await a.waitForFunction((t) => document.querySelector('[data-pager-status]').textContent === t, sideTekst(1), { timeout: 5000 });
            await vent(600);
            sjekk('«Bla selv»: den som har løsnet seg, blir stående når lederen blar', [await sideHos(a), await sideHos(b)], [sideTekst(1), sideTekst(2)]);
            await knappMed(a, nb['stand.slippLederskap']).click();
            const sluppet = await b.waitForFunction((t) => !document.querySelector('[data-leder-rad]').textContent.includes(t), nb['stand.folgerNavn'].replace('{navn}', 'Admin'), { timeout: 8000 }).then(() => true, () => false);
            sjekk('...og når lederen slipper styringen, følger ingen lenger', sluppet, true);

            // Merknader: en strek på en noteside fra biblioteket lagres (feilen fra før 1.87), og er bare ens egen.
            const lerret = a.locator('.stand-bilde-wrap:not([hidden]) canvas.stand-merknad-lag');
            await lerret.scrollIntoViewIfNeeded();
            const flate = await lerret.boundingBox();
            await a.mouse.move(flate.x + flate.width * 0.2, flate.y + flate.height * 0.3);
            await a.mouse.down();
            await a.mouse.move(flate.x + flate.width * 0.5, flate.y + flate.height * 0.5, { steps: 6 });
            await a.mouse.move(flate.x + flate.width * 0.7, flate.y + flate.height * 0.4, { steps: 6 });
            await a.mouse.up();
            const lagret = await a.waitForFunction((t) => document.querySelector('[data-lagre-status]').textContent === t, nb['stand.lagret'], { timeout: 8000 }).then(() => true, () => false);
            const iBasen = (await pool.query('SELECT data FROM vedlegg_merknader WHERE vedlegg_id = ? AND user_id = ?', [noteIder[0], o.admin]))[0];
            const streker = iBasen[0] ? JSON.parse(iBasen[0].data).streker : [];
            await a.reload();
            const etter = await a.$eval(`canvas.stand-merknad-lag[data-vedlegg-id="${noteIder[0]}"]`, (c) => { const d = JSON.parse(c.dataset.initial || 'null'); return d ? JSON.parse(d).streker.length : 0; });
            await b.reload();
            const hosDenAndre = await b.$eval(`canvas.stand-merknad-lag[data-vedlegg-id="${noteIder[0]}"]`, (c) => c.dataset.initial);
            sjekk('en strek på notesiden lagres (med punktene som andeler av siden), er der neste gang, og er bare ens egen',
                [lagret, streker.length, streker[0] && streker[0].punkter.length > 3 && streker[0].punkter.every((p) => p[0] > 0 && p[0] < 1 && p[1] > 0 && p[1] < 1), etter, hosDenAndre],
                [true, 1, true, 1, 'null']);
            await bilde(a, 'notestativ-merknad');
            await a.close();
            await folger.k.close();
        }

        // ---------------------------------------------------------------
        overskrift('Live før start (v1.85): starttiden, nedtellingen og det første punktet');
        // ---------------------------------------------------------------
        {
            const lokal = (d) => ({
                dato: [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'),
                tid: String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'),
            });
            const snart = lokal(new Date(Date.now() + 90 * 60000));
            const forbi = lokal(new Date(Date.now() - 2 * 3600000));
            const snartId = await meetingsRepo.opprett(o.tenantId, { ...snart, tittel: 'Snart', notat: '' });
            await meetingsRepo.leggTilPunkt(o.tenantId, snartId, { tittel: 'Lovsang', type: 'annet', varighetMin: 10 });
            const forbiId = await meetingsRepo.opprett(o.tenantId, { ...forbi, tittel: 'Forbi', notat: '' });
            const liveFor = await kontekst.newPage();
            liveFor.on('pageerror', (f) => konsollfeil.push(f.message));
            await liveFor.goto(`${basis}${o.B}/live/${snartId}`);
            const ned = await liveFor.waitForFunction(() => /^1:[23]\d:\d\d$/.test((document.getElementById('live-forstart') || {}).textContent || ''), null, { timeout: 8000 }).then(() => true, () => false);
            const forst = await liveFor.$eval('.live-neste', (e) => e.textContent).catch(() => '');
            const etikett = await liveFor.$eval('.live-na-etikett', (e) => e.textContent).catch(() => '');
            sjekk('møtet starter om halvannen time: «Starter kl. …», nedtelling og det første punktet',
                [ned, etikett.includes(snart.tid), forst], [true, true, `${nb['live.forst']}: Lovsang`]);
            await liveFor.goto(`${basis}${o.B}/live/${forbiId}`);
            const venter = await liveFor.waitForFunction((t) => (document.getElementById('live-forstart') || {}).textContent === t, nb['live.venter'], { timeout: 8000 }).then(() => true, () => false);
            sjekk('...og når starttiden er passert uten at møtet er startet: «Venter på at møtet skal starte»', venter, true);
            await liveFor.close();
            await pool.query('DELETE FROM meetings WHERE id IN (?, ?) AND tenant_id = ?', [snartId, forbiId, o.tenantId]);
        }

        // ---------------------------------------------------------------
        overskrift('Live, presentasjonen og chatten (v1.102.1): et nytt token før hvert nytt forsøk på å koble til');
        // ---------------------------------------------------------------
        {
            // Nettleseren ser ikke statuskoden når serveren avviser et utgått token, bare at tilkoblingen lukket seg.
            // Den første tilkoblingen lukkes her (uten å nå serveren); den neste skal ha en ny adresse fra tokenadressen.
            const fikk = [];
            for (const [navn, sti, wsSti, tokenSti] of [
                ['live', `/live/${o.mote}`, '/ws/live', `/live/${o.mote}/token`],
                ['presentasjonen', `/mote/${o.mote}/stand-presentasjon`, '/ws/live', `/live/${o.mote}/token`],
                ['chatten', '/chat', '/ws/chat', '/chat/token'],
            ]) {
                const fane = await kontekst.newPage();
                fane.on('pageerror', (f) => konsollfeil.push(f.message));
                const adresser = [];
                const hentet = [];
                fane.on('request', (r) => { if (new URL(r.url()).pathname === `${o.B}${tokenSti}`) hentet.push(adresser.length); });
                await fane.routeWebSocket((u) => u.pathname === wsSti, (ws) => {
                    adresser.push(ws.url());
                    if (adresser.length === 1) ws.close({ code: 4000 });
                    else ws.connectToServer();
                });
                await fane.goto(`${basis}${o.B}${sti}`);
                const andre = await ventPa(() => adresser.length >= 2, 8000);
                const token = (a) => new URL(a).searchParams.get('token');
                fikk.push([navn, !!andre, hentet[0], !!adresser[1] && token(adresser[1]) !== token(adresser[0])]);
                await fane.close();
            }
            sjekk('lukket: hver side henter et nytt token først, og kobler til igjen med det (ikke det gamle)', fikk, [
                ['live', true, 1, true], ['presentasjonen', true, 1, true], ['chatten', true, 1, true]]);
        }

        // ---------------------------------------------------------------
        overskrift('Det felles skriptet (det som før sto i onclick, onsubmit, onchange og onerror)');
        // ---------------------------------------------------------------
        const feedNokkel = async () => (await pool.query('SELECT feed_nokkel FROM tenant_settings WHERE tenant_id = ?', [o.tenantId]))[0][0].feed_nokkel;
        await side.goto(`${basis}${o.B}/admin-oppsett`);
        const sendFeedSkjema = () => side.evaluate(() => document.querySelector('form[action$="/bytt-feed-nokkel"]').requestSubmit());
        const nokkelFor = await feedNokkel();
        side.once('dialog', (d) => d.dismiss());
        await sendFeedSkjema();
        await vent(1000);
        const etterNei = await feedNokkel();
        side.once('dialog', (d) => d.accept());
        await Promise.all([side.waitForNavigation(), sendFeedSkjema()]);
        sjekk('data-bekreft: «Avbryt» sender ikke skjemaet, «OK» gjør det', [etterNei === nokkelFor, (await feedNokkel()) !== nokkelFor], [true, true]);
        await Promise.all([side.waitForNavigation(), side.evaluate(() => {
            const velger = document.getElementById('tema-velger');
            velger.value = 'mork';
            velger.dispatchEvent(new Event('change', { bubbles: true }));
        })]);
        sjekk('data-send-ved-endring: utseendet lagres når valget endres', (await pool.query('SELECT tema FROM users WHERE id = ?', [o.admin]))[0][0].tema, 'mork');
        await pool.query("UPDATE tenant_settings SET logo_url = '/finnes-ikke.png' WHERE tenant_id = ?", [o.tenantId]);
        await side.goto(`${basis}${o.B}/admin`);
        const logo = await side.waitForFunction(() => {
            const bilde = document.querySelector('img.tenant-logo');
            const reserve = bilde && document.getElementById(bilde.dataset.reserve);
            return bilde && reserve && getComputedStyle(bilde).display === 'none' && getComputedStyle(reserve).display !== 'none';
        }, null, { timeout: 8000 }).then(() => true, () => false);
        sjekk('data-reserve: en logo som ikke kan vises, byttes med reservemerket', logo, true);
        await pool.query('UPDATE tenant_settings SET logo_url = NULL WHERE tenant_id = ?', [o.tenantId]);

        // Forsiden (v1.84): data-bekreft på én knapp i skjemaet («Kan ikke» spør, «Ja» gjør det ikke), og «Ikke nå» som huskes.
        await staffingRolesRepo.opprett(o.tenantId, 'Lyd', null, false);
        const lydRolle = (await staffingRolesRepo.hentAlle(o.tenantId)).find((r) => r.navn === 'Lyd').id;
        await meetingsRepo.settTildelinger(o.tenantId, o.mote, [{ roleId: lydRolle, userId: o.admin }]);
        const svaret = async () => (await pool.query('SELECT svar FROM tildelinger WHERE meeting_id = ? AND user_id = ?', [o.mote, o.admin]))[0][0].svar;
        await side.goto(`${basis}${o.B}/`);
        let sporsmal = 0;
        const avvis = (d) => { sporsmal++; d.dismiss(); };
        side.on('dialog', avvis);
        await side.click('.svar-rad button[value="avslatt"]');
        await vent(800);
        const etterAvbrutt = await svaret();
        await Promise.all([side.waitForNavigation(), side.click('.svar-rad button[value="bekreftet"]')]);
        side.off('dialog', avvis);
        sjekk('forsiden: «Kan ikke» spør først (og «Avbryt» sender ikke), «Ja» sender uten å spørre',
            [sporsmal, etterAvbrutt, await svaret(), side.url().endsWith('/?svart=ja')], [1, 'venter', 'bekreftet', true]);
        const synligKort = () => side.evaluate(() => { const k = document.querySelector('[data-skjulbar="kalenderkort"]'); return !!k && !k.hidden && k.offsetHeight > 0; });
        const forKlikk = await synligKort();
        await side.click('[data-skjul-husk="kalenderkort"]');
        const etterKlikk = await synligKort();
        await side.goto(`${basis}${o.B}/`);
        sjekk('«Ikke nå» skjuler kalenderkortet, og det holder seg borte når siden lastes på nytt', [forKlikk, etterKlikk, await synligKort()], [true, false, false]);

        // Tallet på app-ikonet (v1.96.1): push setter det, og hver side med bjella setter det til antallet uleste. Når
        // alt er lest, fjernes det. Før ble det stående for alltid. Nettleserens merke-API byttes ut med et opptak.
        {
            const varslerRepo = require('../src/repos/varsler');
            for (const tekst of ['Lest fra før', 'Første', 'Andre']) await varslerRepo.opprett(o.tenantId, { userId: o.admin, type: 'test', tekst, lenke: `${o.B}/` });
            await pool.query("UPDATE varsler SET lest = TRUE WHERE tenant_id = ? AND user_id = ? AND tekst = 'Lest fra før'", [o.tenantId, o.admin]);
            const uleste = Number((await pool.query('SELECT COUNT(*) AS n FROM varsler WHERE tenant_id = ? AND user_id = ? AND lest = FALSE', [o.tenantId, o.admin]))[0][0].n);
            await side.addInitScript(() => {
                window.__merke = [];
                navigator.setAppBadge = (n) => { window.__merke.push(['satt', n]); return Promise.resolve(); };
                navigator.clearAppBadge = () => { window.__merke.push(['fjernet']); return Promise.resolve(); };
            });
            // På telefonbredde: der er bjella et panel med fast plass, og knappen må være innenfor skjermen.
            const vindu = side.viewportSize();
            await side.setViewportSize({ width: 375, height: 667 });
            await side.goto(`${basis}${o.B}/`);
            const medUleste = await side.evaluate(() => window.__merke);
            await side.click('.varsel-meny > summary');
            // Bjella (v1.96.1): bare de uleste, og «Merk alle som lest» som en knapp nederst, synlig på skjermen.
            const iBjella = await side.evaluate(() => ({
                tekster: [...document.querySelectorAll('.varsel-nedtrekk .varsel-tekst')].map((e) => e.textContent),
                knapp: (() => {
                    const b = document.querySelector('.varsel-nedtrekk-bunn form[action$="/varsler/les-alle"] button.knapp');
                    if (!b || !b.checkVisibility()) return false;
                    const r = b.getBoundingClientRect();
                    return r.top >= 0 && r.bottom <= window.innerHeight;
                })(),
            }));
            sjekk('bjella viser bare de uleste (et lest varsel er borte derfra), med «Merk alle som lest» som en synlig knapp nederst',
                [iBjella.tekster.includes('Lest fra før'), iBjella.tekster.includes('Første') && iBjella.tekster.includes('Andre'), iBjella.knapp], [false, true, true]);
            await Promise.all([side.waitForNavigation(), side.click('.varsel-nedtrekk form[action$="/varsler/les-alle"] button')]);
            const etterLest = await side.evaluate(() => window.__merke);
            const tomBjelle = await side.evaluate(() => ({
                tom: (document.querySelector('.varsel-nedtrekk .varsel-tom') || {}).textContent,
                knapp: !!document.querySelector('.varsel-nedtrekk form[action$="/varsler/les-alle"]'),
                alle: [...document.querySelectorAll('main .varsel-tekst')].map((e) => e.textContent).filter((x) => ['Lest fra før', 'Første', 'Andre'].includes(x)).sort(),
            }));
            sjekk('...etter «Merk alle som lest»: «Ingen nye varsler» og ingen knapp i bjella, og alle står fortsatt under «Se alle varsler»',
                [tomBjelle.tom, tomBjelle.knapp, tomBjelle.alle], [nb['varsel.ingenNye'], false, ['Andre', 'Første', 'Lest fra før']]);
            if (vindu) await side.setViewportSize(vindu);
            sjekk('app-ikonet: tallet settes til antallet uleste, og fjernes når «Merk alle som lest» er trykket',
                [uleste >= 2, medUleste, etterLest], [true, [['satt', uleste]], [['fjernet']]]);
        }

        await kjorGjest(side, basis, o, nettleser, konsollfeil);

        server = await kjorUtenNett(nettleser, basis, port, o, server, konsollfeil);

        // ---------------------------------------------------------------
        overskrift('Filer på iPhone som app på hjemskjermen');
        // ---------------------------------------------------------------
        // Der åpner iOS en fil på appens egen adresse inni app-vinduet, også med target="_blank", uten vei tilbake.
        // Her etterlignes iPhone (navigator.standalone) og delingsarket (et opptak i stedet for iOS sitt).
        const iphone = await nettleser.newContext({ viewport: { width: 390, height: 844 } });
        await iphone.addInitScript(() => {
            Object.defineProperty(navigator, 'standalone', { get: () => true });
            window.delt = [];
            navigator.canShare = (d) => !!(d && d.files && d.files.length);
            navigator.share = (d) => { window.delt.push({ navn: d.files[0].name, type: d.files[0].type, storrelse: d.files[0].size }); return Promise.resolve(); };
        });
        const ipSide = await iphone.newPage();
        ipSide.on('pageerror', (f) => konsollfeil.push(f.message));
        await loggInn(ipSide, basis, o, 'admin');
        const programUrl = `${basis}${o.B}/mote/${o.mote}/program`;
        await ipSide.goto(programUrl);
        await ipSide.click('a[href$="/program.pdf"]');
        const arket = await ipSide.waitForSelector('dialog.fil-ark[open]', { timeout: 5000 }).then(() => true, () => false);
        const klart = await ipSide.waitForFunction(() => !document.querySelector('.fil-ark .lampe').disabled, null, { timeout: 10000 }).then(() => true, () => false);
        sjekk('PDF-knappen åpner et ark i appen, og siden blir stående', [arket, klart, ipSide.url()], [true, true, programUrl]);
        await ipSide.click('.fil-ark .lampe');
        const delt = await ipSide.evaluate(() => window.delt);
        sjekk('«Lagre eller del» gir den ekte PDF-en til delingsarket, med filnavnet', [delt.length, /\.pdf$/.test(delt[0] && delt[0].navn), delt[0] && delt[0].type, (delt[0] && delt[0].storrelse) > 1000], [1, true, 'application/pdf', true]);
        await ipSide.click('.fil-ark .sekundar');
        const lukket = await ipSide.waitForFunction(() => !document.querySelector('dialog.fil-ark'), null, { timeout: 3000 }).then(() => true, () => false);
        sjekk('«Lukk»: tilbake på programsiden', [lukket, ipSide.url()], [true, programUrl]);
        await iphone.close();
        await side.goto(programUrl);
        const [nyFane] = await Promise.all([kontekst.waitForEvent('page', { timeout: 5000 }).catch(() => null), side.click('a[href$="/program.pdf"]')]);
        sjekk('...på PC og Android er det som før: fila i et eget vindu, og ikke noe ark', [!!nyFane, await side.$('dialog.fil-ark')], [true, null]);
        if (nyFane) await nyFane.close();

        sjekk('ingen feil i skriptene på sidene', konsollfeil, []);
    } finally {
        await nettleser.close();
        require('fs').rmSync(path.dirname(toneFil), { recursive: true, force: true });
        await server.stopp();
    }
}

(async () => {
    let kode = 0;
    let chromium;
    try {
        ({ chromium } = require('playwright-core'));
    } catch (e) {
        console.log('(playwright-core er ikke installert: kjør npm install. Hopper over nettlesertestene.)');
        await pool.end();
        process.exit(0);
    }
    try {
        const prove = await chromium.launch({ channel: 'chrome', headless: true });
        await prove.close();
    } catch (e) {
        console.log('(fant ikke Chrome på maskinen. Hopper over nettlesertestene.)');
        await pool.end();
        process.exit(0);
    }
    try {
        const gamle = await ryddBort();
        if (gamle > 0) console.log(`(ryddet bort ${gamle} testorganisasjon(er) fra en tidligere kjøring)`);
        const o = await lagOrganisasjon();
        await kjor(chromium, o);
    } catch (e) {
        feil('Uventet feil under kjøring: ' + e.stack);
    } finally {
        const ryddet = await ryddBort();
        console.log(`\n(ryddet bort ${ryddet} testorganisasjon(er))`);
    }
    kode = oppsummer();
    await pool.end();
    process.exit(kode);
})();
