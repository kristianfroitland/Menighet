/**
 * Skriptene i nettleseren, i en ekte nettleser (v1.72).
 *
 * Resten av testene leser HTML og databasen, så de ser aldri det skriptene på sidene gjør. Denne pakken
 * styrer Chrome (den som er installert på maskinen, gjennom playwright-core, som ikke laster ned noen
 * nettleser selv) og prøver det som før bare var prøvd for hånd:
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
const { iDag } = require('../src/helpers');
const nb = require('../locales/nb.json');
const { lagTeller, ventPaaServer, startServer } = require('./testhjelp');

const PREFIKS = 'zz-nett-';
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
    }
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
    for (const [nokkel, visNavn, rolle] of [['admin', 'Admin', 'admin'], ['moteleder', 'Møteleder', 'moteleder']]) {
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

async function loggInn(side, basis, o, nokkel) {
    await side.goto(`${basis}${o.B}/logg-inn`);
    await side.fill('input[name="epost"]', `${nokkel}@${o.slug}.local`);
    await side.fill('input[name="passord"]', PASSORD);
    await Promise.all([side.waitForNavigation(), side.click('button[type="submit"]')]);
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
    const nettleser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    try {
        const kontekst = await nettleser.newContext();
        const side = await kontekst.newPage();
        const konsollfeil = [];
        side.on('pageerror', (f) => konsollfeil.push(f.message));
        await loggInn(side, basis, o, 'admin');
        const KR = `${basis}${o.B}/kontrollrom/${o.mote}`;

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
