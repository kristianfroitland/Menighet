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

        overskrift('Nettleserfeil i chatten og notestativet');
        const feilSide = await kontekst.newPage();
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
            await feilSide.close();
        }

        // Et eget møte, så resten av testene fortsatt har sin faste kjøreplan.
        overskrift('Kjøreplan: dra et punkt og last siden på nytt');
        const draMote = await meetingsRepo.opprett(o.tenantId, { dato: iDag(), tid: '11:00', tittel: 'Dra og slipp', notat: '' });
        for (const tittel of ['Åpning', 'Sang', 'Avslutning']) {
            await meetingsRepo.leggTilPunkt(o.tenantId, draMote, { tittel, type: 'annet', varighetMin: 5 });
        }
        await side.goto(`${basis}${o.B}/mote/${draMote}/rediger`);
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
            await mobil.goto(`${basis}${o.B}/mote/${draMote}/rediger`);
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
            await skriver.fill(`#punkt-${dp1} input[name="notat"]`, 'Nærbilde på taleren');
            const brikke = `#punkt-${dp1} .del-valg:has(input[name="delRolle"][value="${kamera}"])`;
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
            const etter = await skriver.evaluate(([a, b]) => ({
                anker: location.hash,
                status: document.querySelector(`#punkt-${a} .del-status`).textContent.trim(),
                merke: !!document.querySelector(`#punkt-${a} .delt-merke`),
                apen: document.querySelector(`#punkt-${a} .punkt-notat`).open,
                nesteKrysset: [...document.querySelectorAll(`#punkt-${b} input[name="delRolle"]:checked`)].length,
            }), [dp1, dp2]);
            sjekk('etter lagring: tilbake på punktet, «Delt» og hvem det deles med, og valget er husket på neste punkt',
                etter, { anker: `#punkt-${dp1}`, status: nb['notat.delesMed'].replace('{hvem}', 'Kamera'), merke: true, apen: true, nesteKrysset: 1 });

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
                [kom, hosLeser.iLista], ['Admin: Nærbilde på taleren', ['Admin: Nærbilde på taleren']]);
            sjekk('...og det leseren selv holdt på å skrive, står urørt med markøren i feltet', [hosLeser.felt, hosLeser.fokus], ['Min egen huskelapp', 'live-notat-felt']);
            sjekk('...under leserens eget notatfelt står det at bare hen ser det', egenDeling, nb['notat.bareDu']);

            // Den som delte, ser i live hvem notatet deles med.
            await skriver.goto(`${basis}${o.B}/live/${dn}`);
            await skriver.waitForSelector('#live-notat-felt', { timeout: 10000 });
            sjekk('live for den som delte: notatet står i feltet, og under står hvem det deles med',
                [await skriver.$eval('#live-notat-felt', (el) => el.value), await skriver.$eval('#live-notat-deling', (el) => el.textContent), await skriver.$$eval('#live-delte .live-delt-notat', (l) => l.length)],
                ['Nærbilde på taleren', nb['notat.delesMed'].replace('{hvem}', 'Kamera'), 0]);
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
