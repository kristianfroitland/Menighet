/**
 * Moduler over HTTP (v1.63): MSP-admin slår funksjoner av og på per organisasjon, og
 * organisasjonens admin kan skjule mer. Se src/moduler.js.
 *
 * Sjekker at
 *  - hver modul som er av, gir 404 på SINE sider og skjemaer — også med gyldig CSRF —
 *    og at de samme svarer igjen når modulen slås på;
 *  - sidene følger modulene (møtesiden, redigeringen, forsiden, menyen, søket);
 *  - organisasjonens admin kan skjule, men ikke slå på det master har slått av, og at bare
 *    master-admin får endre masters valg;
 *  - dataene blir liggende, og at et lagret skjema ikke stille endrer det som var skjult
 *    (visningsvalg, vanlige roller, designtilgang, egne visningsvalg).
 * Menyene for organisasjoner med bare noen moduler gjennomgås i tillegg av test-crawl.
 *
 * Kjøres med: npm run test-moduler. Egen server, egne organisasjoner `zz-mod-`.
 */
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const meetingsRepo = require('../src/repos/meetings');
const staffingRepo = require('../src/repos/staffingRoles');
const sangerRepo = require('../src/repos/sanger');
const samtalerRepo = require('../src/repos/moteChat');
const designRepo = require('../src/repos/design');
const { MODULER, MOTEMODULER } = require('../src/moduler');
const { lagTeller, lagOkt, folg, csrfFra, startServer } = require('./testhjelp');

const PREFIKS = 'zz-mod-';
const PASSORD = 'Testpassord123!';
const teller = lagTeller();
const sjekk = teller.sjekk.bind(teller);
const sjekkSant = teller.sjekkSant.bind(teller);
const overskrift = teller.overskrift;

async function ryddBort() {
    const [rader] = await pool.query('SELECT id FROM tenants WHERE slug LIKE ?', [PREFIKS + '%']);
    for (const r of rader) {
        await pool.query('DELETE FROM feillogg WHERE siste_tenant_id = ?', [r.id]);
        await pool.query('DELETE FROM tenants WHERE id = ?', [r.id]);
    }
    await pool.query('DELETE FROM master_admins WHERE epost LIKE ?', [PREFIKS + '%']);
    await pool.query('DELETE FROM feillogg WHERE sti LIKE ?', [`/t/${PREFIKS}%`]);
    // Testpersonenes kontoer (v1.64), nå uten rader: bare ved id, og bare de uten rader.
    const [kontoer] = await pool.query('SELECT id FROM kontoer WHERE epost LIKE ?', [`%${PREFIKS}%`]);
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
    return rader.length;
}

async function lagOrganisasjon() {
    const slug = PREFIKS + Math.random().toString(36).slice(2, 8);
    const T = await tenantsRepo.opprett({ slug, navn: 'Modultest', kalenderDomene: 'test.local', opprettetAv: null });
    const hash = bcrypt.hashSync(PASSORD, 4);
    const b = {};
    for (const [nokkel, rolle] of [['admin', 'admin'], ['ansatt', 'ansatt'], ['medlem', 'member'], ['annen', 'member']]) {
        const u = await usersRepo.opprettInvitasjon(T, { navn: `Mod ${nokkel}`, epost: `${nokkel}@${slug}.local`, rolle });
        await usersRepo.settPassordOgAktiver(u.id, hash);
        b[nokkel] = u.id;
    }
    await usersRepo.settDesignTilgang(T, b.admin, { kanBestille: true, erDesigner: true });
    await staffingRepo.opprett(T, 'Lyd');
    const lyd = (await staffingRepo.hentAlle(T))[0].id;
    await usersRepo.settVanligeRoller(T, b.medlem, [lyd]);
    const sang = await sangerRepo.opprett(T, { tittel: 'Modulsalme', standardToneart: 'G', chordproTekst: '[G]Hei' }, null);
    const M = await meetingsRepo.opprett(T, { dato: '2099-05-04', tid: '11:00', tittel: 'Modulmøtet', notat: '' });
    await meetingsRepo.leggTilPunkt(T, M, { tittel: 'Modulsalme', type: 'sang', sangId: sang });
    const P = (await meetingsRepo.finn(T, M)).kjoreplan[0].id;
    // En lovsangsbolk (v1.106): siden for den krever både Kjøreplan og Sanger.
    const BOLK = await meetingsRepo.leggTilPunkt(T, M, { tittel: 'Modulbolk', type: 'bolk', lovsangFyller: true });
    // Bare «annen» står på møtet: da skiller forsiden «mine» (tom for medlem) fra «alle».
    await meetingsRepo.settTildelinger(T, M, [{ roleId: lyd, userId: b.annen }]);
    await samtalerRepo.send(T, M, b.annen, 'Hemmelig modulmelding');
    await designRepo.opprett(T, { bestiltAv: b.admin, meetingId: M, type: 'plakat', tittel: 'Modulplakat', beskrivelse: '', frist: '' });
    return { T, slug, B: `/t/${slug}`, b, lyd, sang, M, P, BOLK };
}

async function kjor(basis, o) {
    const okt = {};
    const csrf = {};
    for (const n of ['admin', 'ansatt', 'medlem']) {
        okt[n] = lagOkt(basis);
        const r = await okt[n].post(o.B + '/logg-inn', { epost: `${n}@${o.slug}.local`, passord: PASSORD });
        if (r.status !== 302) throw new Error(`innlogging som ${n} feilet`);
        csrf[n] = csrfFra((await okt[n].hent(o.B + '/min-konto')).tekst);
    }
    const admin = okt.admin;
    const sett = (av) => tenantsRepo.settModulerAv(o.T, 'master', av);
    const M = `${o.B}/mote/${o.M}`;

    // ---------------------------------------------------------------
    overskrift('Hver modul av: sidene og skjemaene dens gir 404, også med gyldig CSRF');
    // ---------------------------------------------------------------
    const RUTER = {
        bemanning: [['POST', `/mote/${o.M}/bemanningstype`], ['GET', '/admin/matrise'], ['GET', '/mine-datoer'], ['GET', '/feed.ics?k=x'], ['POST', '/bekreft-alle'],
            ['POST', '/kalender-lenke/ny'], ['POST', `/mote/${o.M}/oppdater-bemanning`], ['POST', `/mote/${o.M}/foresla-bemanning`],
            ['POST', `/mote/${o.M}/svar`], ['POST', `/mote/${o.M}/bytte`], ['POST', '/admin-oppsett/bytt-feed-nokkel'], ['POST', '/admin-oppsett/paaminnelse']],
        kjoreplan: [['GET', `/live/${o.M}/scene`], ['GET', `/live/${o.M}/scene/token`], ['GET', `/live/${o.M}/token`], ['GET', `/mote/${o.M}/styring`],
            ['GET', '/kontrollrom'], ['GET', `/kontrollrom/${o.M}`], ['GET', `/kontrollrom/${o.M}/scene`], ['GET', '/kontrollrom/manifest.webmanifest'],
            ['GET', `/mote/${o.M}/styring/data`], ['POST', `/mote/${o.M}/styring/synk`], ['GET', `/mote/${o.M}/program`], ['GET', `/mote/${o.M}/program.pdf`],
            ['GET', `/live/${o.M}`], ['GET', '/admin-maler'], ['POST', `/mote/${o.M}/legg-til-punkt`], ['GET', `/mote/${o.M}/kjoreplan`], ['GET', `/mote/${o.M}/ovelse`], ['POST', `/mote/${o.M}/notat`],
            ['POST', `/mote/${o.M}/styring/puls`], ['POST', `/mote/${o.M}/styring/svar`], ['POST', `/mote/${o.M}/styring/slipp`],
            ['POST', `/mote/${o.M}/styring/punkt`], ['POST', `/mote/${o.M}/styring/nytt-punkt`], ['POST', `/mote/${o.M}/ovelse`], ['POST', `/mote/${o.M}/ovelse/fjern`],
            ['POST', `/mote/${o.M}/planbilde/logo`], ['POST', `/mote/${o.M}/planbilde/logo/fjern`], ['POST', `/mote/${o.M}/planbilde-visning`], ['POST', `/mote/${o.M}/slutt-tekst`], ['POST', '/admin-merkevare/bilde-visning'],
            ['POST', '/admin-merkevare/bilde/logo'], ['POST', '/admin-merkevare/bilde/logo/fjern'],
            // Kjøreplanen som utkast (v1.82).
            ['POST', `/mote/${o.M}/publiser`], ['POST', '/admin-oppsett/plan-utkast'],
            // Beskjed til sceneklokka og tidsbruken (v1.97).
            ['POST', `/mote/${o.M}/styring/beskjed`], ['GET', `/mote/${o.M}/tidsbruk`],
            // API-et for Stream Deck/Companion (v1.77): uten nøkkel 401 når modulen er på, 404 når den er av.
            ['GET', '/api/v1/live'], ['POST', '/api/v1/live/neste'],
            // Siden for en bolk (v1.106): Kjøreplan og Sanger.
            ['GET', `/mote/${o.M}/bolk/${o.BOLK}`], ['POST', `/mote/${o.M}/bolk/${o.BOLK}/legg-til`],
            // Notater uten nett (v1.107): skallet og møtene til enheten.
            ['GET', '/uten-nett'], ['GET', '/uten-nett/data'],
            // Lenken til gjestene og gjestesiden (v1.109): med modulen på gir en ukjent nøkkel 410, ikke 404.
            ['GET', `/gjest/${'a'.repeat(64)}`], ['POST', `/mote/${o.M}/gjestelenke`]],
        sanger: [['GET', '/admin-sanger'], ['GET', '/admin-sanger/hent'], ['POST', '/admin-sanger/hent'], ['POST', '/admin-sanger/hent/fyll-ut'], ['GET', '/notestativ'], ['GET', `/mote/${o.M}/stand`], ['GET', `/mote/${o.M}/stand-presentasjon`],
            ['GET', `/mote/${o.M}/easyworship.ewsx`], ['POST', `/mote/${o.M}/punkt/${o.P}/min-toneart`],
            ['GET', `/mote/${o.M}/bolk/${o.BOLK}`], ['POST', `/mote/${o.M}/bolk/${o.BOLK}/legg-til`], ['POST', `/mote/${o.M}/bolk/${o.BOLK}/sorter`]],
        chat: [['GET', '/chat'], ['GET', '/chat/token'], ['GET', `/mote/${o.M}/chat/meldinger`]],
        sondagsskole: [['GET', '/sondagsskole'], ['POST', '/admin-oppsett/sondagsskole-etiketter']],
        besok: [['GET', '/admin-besok'], ['POST', `/mote/${o.M}/besokstall`], ['POST', '/admin-oppsett/besok-kategori']],
        mat: [['POST', `/mote/${o.M}/mat/detaljer`], ['POST', '/admin-oppsett/mat-oppgave']],
        design: [['GET', '/design'], ['GET', '/design/ny']],
        // Intercom (v1.81): sidene, tokenene og kanalene. WebSocket-en stenges av src/intercom.js (test-intercom).
        intercom: [['GET', '/intercom'], ['GET', '/intercom/token'], ['GET', '/intercom/base'], ['GET', '/intercom/base/token'],
            ['GET', '/intercom/kanaler'], ['GET', '/intercom/manifest.webmanifest'], ['POST', '/intercom/kanaler'],
            ['POST', '/intercom/base/oppsett'], ['POST', '/intercom/base/oppsett/1/slett'],
            // Kanalene på et møte (v1.93), på møtets redigeringsside.
            ['POST', `/mote/${o.M}/intercom`]],
        // Integrasjoner (v1.91): siden, skjemaene og lese-API-et (uten nøkkel 401 når modulen er på, 404 når den er av).
        integrasjoner: [['GET', '/admin-integrasjoner'], ['POST', '/admin-integrasjoner/nokkel'], ['POST', '/admin-integrasjoner/webhook'],
            ['GET', '/api/v1/organisasjon'], ['GET', '/api/v1/moter'],
            // Skrive-API-et (v1.98): uten nøkkel 401 når modulen er på, 404 når den er av.
            ['POST', '/api/v1/moter'], ['POST', '/api/v1/sanger/synk']],
        // Lys (v1.99): app-API-et (uten nøkkel 401 når modulen er på, 404 når den er av).
        lys: [['GET', '/api/app/v1/meg'], ['GET', '/api/app/v1/bibliotek'], ['POST', '/api/app/v1/moter']],
    };
    const kall = (metode, sti, medCsrf) => (metode === 'GET' ? admin.hent(o.B + sti)
        : admin.post(o.B + sti, medCsrf ? { csrf: csrf.admin } : {}));
    for (const modul of MODULER) {
        await sett([modul]);
        const apne = [];
        for (const [metode, sti] of RUTER[modul]) if ((await kall(metode, sti, true)).status !== 404) apne.push(`${metode} ${sti}`);
        await sett([]);
        const stengte = [];
        // Uten CSRF når modulen er på: kommer forbi modulsperren, men endrer ingenting.
        for (const [metode, sti] of RUTER[modul]) if ((await kall(metode, sti, false)).status === 404) stengte.push(`${metode} ${sti}`);
        sjekk(`${modul}: av gir 404 på alt, på igjen gir svar på alt`, [apne, stengte], [[], []]);
    }
    // «Legg til som gjest» (v1.109) står i velgerne til både Bemanning og Søndagsskole, så ruten er åpen
    // så lenge én av dem er på. Derfor står den ikke i RUTER (løkka slår av én modul om gangen).
    const gjesteRute = async () => (await admin.post(o.B + '/gjester', { csrf: csrf.admin, navn: '' })).status;
    const gjestStatus = [];
    for (const av of [['bemanning', 'sondagsskole'], ['bemanning'], ['sondagsskole'], []]) { await sett(av); gjestStatus.push(await gjesteRute()); }
    sjekk('/gjester: 404 bare når både Bemanning og Søndagsskole er av', gjestStatus.map((s) => s === 404), [true, false, false, false]);
    await sett(['bemanning']);
    const oppsettUten = (await kall('GET', '/admin-oppsett')).tekst;
    await sett([]);
    sjekk('påminnelsene i Oppsett følger Bemanning', [oppsettUten.includes('name="paaminnelseDager"'), (await kall('GET', '/admin-oppsett')).tekst.includes('name="paaminnelseDager"')], [false, true]);
    await sett(['kjoreplan']);
    sjekk('Kjøreplan av stenger også Sanger (som bygger på den)', (await kall('GET', '/admin-sanger')).status, 404);
    const moteliste = await kall('GET', '/admin');
    sjekk('med en møtemodul er /admin møtelista', [moteliste.status, moteliste.tekst.includes('Modulmøtet')], [200, true]);
    await sett(MOTEMODULER);
    const moteSider = [`/mote/${o.M}`, `/mote/${o.M}/rediger`, '/admin/matrise', '/admin/serie/1', '/admin-kalender', '/admin-roller'];
    sjekk('ingen møtemoduler: møtesiden, redigeringen, matrisen, serien, importen og rollene gir 404',
        await Promise.all(moteSider.map(async (s) => (await kall('GET', s)).status)), moteSider.map(() => 404));
    sjekk('...også skjemaet for nytt møte, med gyldig CSRF', (await kall('POST', '/admin/nytt-mote', true)).status, 404);
    // Adressen en admin sendes til etter innlogging, fra «Gå til admin» i /master og fra bokmerker.
    // Feilside her stengte admin ute fra hele organisasjonen (1.63–1.65.0).
    const tilAdmin = [];
    for (const s of ['/admin', '/admin/', '/admin?x=1']) { const r = await kall('GET', s); tilAdmin.push([r.status, r.sted]); }
    sjekk('...men /admin sender til forsiden i stedet for til en feilside', tilAdmin, tilAdmin.map(() => [302, o.B + '/']));
    const egenInn = lagOkt(basis);
    const etterEgen = await folg(egenInn, (await egenInn.post(o.B + '/logg-inn', { epost: `admin@${o.slug}.local`, passord: PASSORD })).sted);
    const kontoInn = lagOkt(basis);
    const etterKonto = await folg(kontoInn, (await kontoInn.post('/logg-inn', { epost: `admin@${o.slug}.local`, passord: PASSORD })).sted);
    sjekk('...admin havner på forsiden etter både organisasjonens innlogging og kontoinnloggingen',
        [etterEgen.status, etterEgen.endelig, etterKonto.status, etterKonto.endelig], [200, o.B + '/', 200, o.B + '/']);
    const gjest = await folg(lagOkt(basis), o.B + '/admin');
    sjekk('...og den som ikke er innlogget, på innloggingen', [gjest.status, gjest.endelig], [200, o.B + '/logg-inn']);
    sjekk('...men forsiden, personer, oppsett og søk svarer', await Promise.all(['/', '/admin-personer', '/admin-oppsett', '/sok?q=a'].map(async (s) => (await kall('GET', s)).status)),
        [200, 200, 200, 200]);
    await sett(['bemanning', 'kjoreplan', 'besok', 'mat']);
    sjekk('roller finnes så lenge noe bruker dem (her Søndagsskole)', (await kall('GET', '/admin-roller')).status, 200);

    // ---------------------------------------------------------------
    overskrift('Sidene følger modulene');
    // ---------------------------------------------------------------
    const lenkerTil = (html, ...stier) => stier.filter((s) => html.includes(`href="${o.B}${s}"`));
    await sett(MODULER.filter((m) => m !== 'bemanning'));
    let side = (await admin.hent(M)).tekst;
    let rediger = (await admin.hent(M + '/rediger')).tekst;
    const nb = require('../locales/nb.json');
    sjekk('bare Bemanning: møtesiden har bemanningen, ikke kjøreplan, chat eller design',
        [side.includes(`<h2>${nb['mote.bemanning']}</h2>`), side.includes(`<h2>${nb['mote.kjoreplan']}</h2>`), side.includes('id="chat"'), side.includes('Modulplakat')],
        [true, false, false, false]);
    sjekk('...redigeringen har bemanningsskjemaet, ikke kjøreplanen', [rediger.includes('/oppdater-bemanning'), rediger.includes(`/mote/${o.M}/kjoreplan"`), rediger.includes(`/mote/${o.M}/ovelse"`)], [true, false, false]);
    sjekk('...og menyen lenker ikke til chat, sanger, notestativ eller design',
        lenkerTil(side, '/chat', '/admin-sanger', '/notestativ', '/design'), []);
    await sett(['bemanning']);
    side = (await okt.medlem.hent(o.B + '/')).tekst;
    sjekk('uten Bemanning: forsiden viser alle møtene (ingen «mine»), og ingen kalenderlenke eller «ja på alle»',
        [side.includes('Modulmøtet'), side.includes('id="din-lenke"'), side.includes('/bekreft-alle')], [true, false, false]);
    side = (await admin.hent(M)).tekst;
    // Navnene står fortsatt i lista for @-omtaler (chatten); det er vaktene som skal bort.
    sjekk('...og møtesiden viser verken bemanningen eller vaktene', [side.includes(`<h2>${nb['mote.bemanning']}</h2>`), side.includes('bemanning-navn')], [false, false]);
    await sett(MODULER.filter((m) => m !== 'design'));
    side = (await admin.hent(o.B + '/')).tekst;
    const medlemSide = (await okt.medlem.hent(o.B + '/')).tekst;
    sjekk('bare Design: forsiden har designkortet og ingen møter; den uten designtilgang får en forklaring',
        [side.includes(`${o.B}/design`), side.includes('Modulmøtet'), medlemSide.includes(nb['forside.utenMoter'])], [true, false, true]);
    sjekk('...menyen lenker ikke til møtelista, og søket finner ingen møter eller sanger',
        [lenkerTil(side, '/admin', '/mine-datoer', '/chat'), (await admin.hent(o.B + '/sok?q=Modul')).tekst.includes(`/mote/${o.M}`),
            (await admin.hent(o.B + '/sok?q=Modulsalme')).tekst.includes('/admin-sanger')], [[], false, false]);
    const bestilling = (await pool.query('SELECT id FROM design_bestillinger WHERE tenant_id = ?', [o.T]))[0][0].id;
    const vis = (await admin.hent(`${o.B}/design/${bestilling}`)).tekst;
    sjekk('...og designbestillingen viser møtet som tekst, uten lenke til en møteside som er stengt',
        [vis.includes(`href="${M}"`), vis.includes('Modulmøtet')], [false, true]);
    // Oversikten (v1.110) er ikke bak en modul, men hvert kort er: bare Design gir en hel side med Design og Personer.
    const oversiktBareDesign = await admin.hent(o.B + '/oversikt');
    const kortPa = (html) => [...html.matchAll(/<section[^>]*\sid="oversikt-([a-z]+)"|data-stille="([a-z]+)"/g)].map((m) => m[1] || m[2]);
    sjekk('...og oversikten svarer med bare Design og Personer', [oversiktBareDesign.status, kortPa(oversiktBareDesign.tekst)], [200, ['design', 'personer']]);
    await sett(MODULER.filter((m) => m !== 'bemanning'));
    sjekk('bare Bemanning: oversikten har bemanningen og kalenderimporten (møtene finnes), ikke kjøreplanen eller design',
        kortPa((await admin.hent(o.B + '/oversikt')).tekst), ['bemanning', 'kalender', 'personer']);
    await sett([]);

    // ---------------------------------------------------------------
    overskrift('Organisasjonens egen admin (Innstillinger → Oppsett)');
    // ---------------------------------------------------------------
    const radAv = async () => (await pool.query('SELECT niva, modul FROM tenant_moduler_av WHERE tenant_id = ? ORDER BY niva, modul', [o.T]))[0]
        .map((r) => `${r.niva}:${r.modul}`);
    const alleUten = (...ut) => new URLSearchParams([['csrf', csrf.admin], ...MODULER.filter((m) => !ut.includes(m)).map((m) => ['modul', m])]);
    let r = await admin.post(o.B + '/admin-oppsett/moduler', alleUten('chat'));
    sjekk('admin skjuler Chat: lagret på nivå org, og /chat gir 404', [r.status, await radAv(), (await kall('GET', '/chat')).status], [302, ['org:chat'], 404]);
    const [[{ n: logget }]] = await pool.query("SELECT COUNT(*) AS n FROM aktivitetslogg WHERE tenant_id = ? AND handling = 'innstillinger.moduler'", [o.T]);
    sjekk('...og det står i aktivitetsloggen', Number(logget), 1);
    await okt.ansatt.post(o.B + '/admin-oppsett/moduler', new URLSearchParams([['csrf', csrf.ansatt], ...MODULER.map((m) => ['modul', m])]));
    await admin.post(o.B + '/admin-oppsett/moduler', new URLSearchParams(MODULER.map((m) => ['modul', m])));
    sjekk('en ansatt, og admin uten CSRF, endrer ingenting', await radAv(), ['org:chat']);
    await sett(['design']);
    await admin.post(o.B + '/admin-oppsett/moduler', alleUten());
    sjekk('admin kan ikke slå på det master har slått av (Design), bare skjule det de har',
        [await radAv(), (await kall('GET', '/design')).status], [['master:design'], 404]);
    const oppsett = (await admin.hent(o.B + '/admin-oppsett')).tekst;
    sjekk('...og på Oppsett står Design, men kan ikke krysses av', /name="modul" value="design"[^>]*disabled/.test(oppsett), true);
    await sett([]);

    // ---------------------------------------------------------------
    overskrift('Master-admin (/master/tenants/:id)');
    // ---------------------------------------------------------------
    await tenantsRepo.settModulerAv(o.T, 'org', ['chat']);
    const masterEpost = `${PREFIKS}master@system.test`;
    await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)', [masterEpost, bcrypt.hashSync(PASSORD, 4), 'Mod Master']);
    const master = lagOkt(basis);
    await master.post('/master/logg-inn', { epost: masterEpost, passord: PASSORD });
    await sett(MOTEMODULER);
    const gaaTilAdmin = `href="${o.B}/admin"`;
    const paaMaster = async () => [(await master.hent('/master')).tekst.includes(gaaTilAdmin), (await master.hent(`/master/tenants/${o.T}`)).tekst.includes(gaaTilAdmin)];
    const inne = await folg(master, o.B + '/admin');
    sjekk('«Gå til admin» uten møtemoduler: knappen står i panelet og åpner forsiden', [await paaMaster(), inne.status, inne.endelig], [[true, true], 200, o.B + '/']);
    await pool.query("UPDATE tenants SET status = 'suspended' WHERE id = ?", [o.T]);
    sjekk('...en suspendert organisasjon kan ikke åpnes, og har ingen slik knapp', await paaMaster(), [false, false]);
    await pool.query("UPDATE tenants SET status = 'active' WHERE id = ?", [o.T]);
    await sett([]);
    const masterSide = await master.hent(`/master/tenants/${o.T}`);
    const csrfMaster = csrfFra(masterSide.tekst);
    sjekk('master-siden viser bryterne', [masterSide.status, masterSide.tekst.includes('/moduler"'), (masterSide.tekst.match(/name="modul"/g) || []).length], [200, true, MODULER.length]);
    const masterSkjema = (...ut) => new URLSearchParams([['csrf', csrfMaster], ...MODULER.filter((m) => !ut.includes(m)).map((m) => ['modul', m])]);
    await master.post(`/master/tenants/${o.T}/moduler`, new URLSearchParams(MODULER.filter((m) => m !== 'mat').map((m) => ['modul', m])));
    await admin.post(`/master/tenants/${o.T}/moduler`, new URLSearchParams([['csrf', csrf.admin], ['modul', 'chat']]));
    sjekk('uten CSRF, eller som organisasjonens admin: ingenting endres', (await radAv()).filter((x) => x.startsWith('master:')), []);
    r = await master.post(`/master/tenants/${o.T}/moduler`, masterSkjema('mat', 'besok'));
    sjekk('master slår av Mat og Besøkstall', [r.status, (await radAv()).filter((x) => x.startsWith('master:'))], [302, ['master:besok', 'master:mat']]);
    const merket = (await master.hent(`/master/tenants/${o.T}`)).tekst;
    sjekk('...og ser at organisasjonen selv har skjult Chat', merket.includes(nb['modul.skjultAvOrg']), true);
    await sett([]);
    await tenantsRepo.settModulerAv(o.T, 'org', []);

    // ---------------------------------------------------------------
    overskrift('Dataene blir liggende, og skjulte felt endres ikke av en lagring');
    // ---------------------------------------------------------------
    await sett(['chat', 'kjoreplan', 'design']);
    const telle = async () => Promise.all([
        pool.query('SELECT COUNT(*) AS n FROM mote_meldinger WHERE meeting_id = ?', [o.M]),
        pool.query('SELECT COUNT(*) AS n FROM kjoreplan_items WHERE meeting_id = ?', [o.M]),
        pool.query('SELECT COUNT(*) AS n FROM design_bestillinger WHERE tenant_id = ?', [o.T]),
    ]).then((x) => x.map(([[rad]]) => Number(rad.n)));
    const mensAv = await telle();
    await sett([]);
    const meldinger = await admin.hent(`${M}/chat/meldinger`);
    side = (await admin.hent(M)).tekst;
    sjekk('av og på igjen: meldingen, punktet og bestillingen er der, og vises igjen',
        [mensAv, meldinger.tekst.includes('Hemmelig modulmelding'), side.includes('Modulsalme'), side.includes('Modulplakat')], [[1, 2, 1], true, true, true]);

    await pool.query('UPDATE tenant_settings SET vis_merknader = TRUE, vis_live_notater = TRUE WHERE tenant_id = ?', [o.T]);
    await sett(['sanger']);
    await admin.post(o.B + '/admin-oppsett/visning', { csrf: csrf.admin, krevSvar: '1' });
    const [[vs]] = await pool.query('SELECT vis_merknader, vis_live_notater FROM tenant_settings WHERE tenant_id = ?', [o.T]);
    sjekk('Oppsett lagret uten Sanger: notestativets valg står, live-valget som ble vist (og ikke krysset av) er lagret',
        [Number(vs.vis_merknader), Number(vs.vis_live_notater)], [1, 0]);
    // Uten Bemanning er ja/nei-valget skjult. Å lagre det som «av» ville ryddet bort alle ubesvarte.
    await pool.query('UPDATE tenant_settings SET krev_svar = TRUE WHERE tenant_id = ?', [o.T]);
    await sett(['bemanning']);
    await admin.post(o.B + '/admin-oppsett/visning', { csrf: csrf.admin });
    const [[ks]] = await pool.query('SELECT krev_svar FROM tenant_settings WHERE tenant_id = ?', [o.T]);
    sjekk('Oppsett lagret uten Bemanning: ja/nei står som det var', Number(ks.krev_svar), 1);
    await sett(['bemanning', 'design']);
    await admin.post(o.B + '/admin-personer/lagre', { csrf: csrf.admin, id: String(o.b.medlem), navn: 'Mod medlem', epost: `medlem@${o.slug}.local`, rolle: 'member' });
    const vanlige = (await usersRepo.hentVanligeRoller(o.T))[o.b.medlem] || [];
    await admin.post(o.B + '/admin-personer/lagre', { csrf: csrf.admin, id: String(o.b.admin), navn: 'Mod admin', epost: `admin@${o.slug}.local`, rolle: 'admin', designSkjema: '1' });
    const dt = await usersRepo.hentDesignTilgang(o.T, o.b.admin);
    sjekk('en person lagret uten Bemanning/Design: vanlige roller og designtilgang står (også med en gammel markør)',
        [vanlige, !!dt.kanBestille, !!dt.erDesigner], [[o.lyd], true, true]);
    await pool.query('DELETE FROM bruker_visningsvalg WHERE user_id = ?', [o.b.medlem]);
    await pool.query("INSERT INTO bruker_visningsvalg (user_id, nokkel) VALUES (?, 'vis_merknader')", [o.b.medlem]);
    await pool.query('UPDATE tenant_settings SET vis_live_notater = TRUE WHERE tenant_id = ?', [o.T]);
    await sett(['sanger']);
    await okt.medlem.post(o.B + '/min-konto/visning', { csrf: csrf.medlem, vis: 'vis_live_notater' });
    const egne = (await pool.query('SELECT nokkel FROM bruker_visningsvalg WHERE user_id = ? ORDER BY nokkel', [o.b.medlem]))[0].map((x) => x.nokkel);
    sjekk('egne visningsvalg lagret uten Sanger: det skjulte notestativvalget står, og ingen andre blir skjult av at de manglet',
        egne.filter((n) => !n.startsWith('vis_live_')), ['vis_merknader']);
    await sett([]);
}

(async () => {
    let server = null;
    try {
        const gamle = await ryddBort();
        if (gamle > 0) console.log(`(ryddet bort ${gamle} testorganisasjon(er) fra en tidligere kjøring)`);
        const o = await lagOrganisasjon();
        server = await startServer();
        console.log(`(starter egen server på ${server.basis})`);
        await kjor(server.basis, o);
    } catch (e) {
        teller.feil('Uventet feil under kjøring: ' + e.stack);
    } finally {
        if (server) await server.stopp();
        const ryddet = await ryddBort();
        console.log(`\n(ryddet bort ${ryddet} testorganisasjon(er))`);
    }
    const kode = teller.oppsummer();
    await pool.end();
    process.exit(kode);
})();
