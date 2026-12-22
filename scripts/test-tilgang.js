/**
 * Tilgangskontroll-tester.
 *
 * Alt som skiller kunder fra hverandre, og folk fra hverandres samtaler, er
 * håndtestet med curl underveis i utviklingen — men håndtesting kjøres ikke
 * på nytt neste gang noen endrer en repo-funksjon. Det er nettopp der en
 * regresjon er både sannsynlig og alvorlig: en glemt `WHERE tenant_id = ?`
 * lekker én kundes data til en annen uten at noe ser galt ut i UI-et.
 *
 * Kjøres med: npm run test-tilgang
 *
 * Testene bruker den vanlige databasen fra .env, men lager sine egne
 * organisasjoner med prefikset `zz-test-`. ALT i appen henger på tenants med
 * ON DELETE CASCADE, så én sletting av testorganisasjonen fjerner hver rad
 * testene har laget. Ryddingen skjer i `finally`, og ved oppstart feies også
 * rester fra en tidligere avbrutt kjøring bort.
 */

require('dotenv').config();
const { pool } = require('../src/db');

const tenantsRepo = require('../src/repos/tenants');
const usersRepo = require('../src/repos/users');
const staffingRepo = require('../src/repos/staffingRoles');
const meetingsRepo = require('../src/repos/meetings');
const samtalerRepo = require('../src/repos/samtaler');
const bytteRepo = require('../src/repos/bytteforesporsler');
const brukerVisning = require('../src/repos/brukerVisningsvalg');
const besokRepo = require('../src/repos/besokstall');
const designRepo = require('../src/repos/design');
const designFiler = require('../src/designFiler');
const matRepo = require('../src/repos/mat');
const kalenderRepo = require('../src/repos/kalender');
const { revaliderBruker, revaliderMasterAdmin } = require('../src/middleware/tenant');
const { sjekkliste } = require('../src/oppsettsjekk');
const { innstillingssider } = require('../src/innstillinger');

const PREFIKS = 'zz-test-';
let bestått = 0;
const feilet = [];

function sjekk(beskrivelse, faktisk, forventet) {
    const a = JSON.stringify(faktisk);
    const b = JSON.stringify(forventet);
    if (a === b) {
        bestått++;
    } else {
        feilet.push(`${beskrivelse}\n      forventet: ${b}\n      fikk:      ${a}`);
    }
}

function sjekkSant(beskrivelse, verdi) {
    sjekk(beskrivelse, Boolean(verdi), true);
}

function overskrift(tekst) {
    console.log('\n' + tekst);
}

/** Oppretter en komplett testorganisasjon med roller, brukere og ett møte. */
async function lagOrganisasjon(navn) {
    const slug = PREFIKS + navn + '-' + Math.random().toString(36).slice(2, 8);
    const tenantId = await tenantsRepo.opprett({
        slug, navn: 'Test ' + navn, kalenderDomene: 'test.local', opprettetAv: null,
    });

    // staffingRoles.opprett returnerer ingen id — rollen må slås opp etterpå.
    await staffingRepo.opprett(tenantId, 'Lyd');
    const roller = await staffingRepo.hentAlle(tenantId);
    const rolleId = roller[0].id;

    const brukere = {};
    for (const [nokkel, rolleNavn] of [['admin', 'admin'], ['a', 'member'], ['b', 'member'], ['c', 'member']]) {
        const u = await usersRepo.opprettInvitasjon(tenantId, {
            navn: `${nokkel}-${navn}`,
            epost: `${nokkel}@${slug}.local`,
            rolle: rolleNavn,
        });
        brukere[nokkel] = u.id !== undefined ? u.id : u;
    }

    const moteId = await meetingsRepo.opprett(tenantId, {
        dato: '2099-01-01', tid: '11:00', tittel: 'Testmøte', notat: '',
    });

    return { tenantId, slug, rolleId, brukere, moteId };
}

// Demoer testene lager (v1.58) — «demo-»-adresser, så PREFIKS fanger dem ikke.
const testDemoer = [];

async function ryddBort() {
    for (const id of testDemoer.splice(0)) await pool.query("DELETE FROM tenants WHERE id = ? AND slug LIKE 'demo-%'", [id]);
    const [rader] = await pool.query('SELECT id FROM tenants WHERE slug LIKE ?', [PREFIKS + '%']);
    for (const r of rader) {
        await pool.query('DELETE FROM tenants WHERE id = ?', [r.id]);
    }
    // Master-admin-kontoer testene lager (se «Sesjon-revalidering: master-admin»).
    await pool.query('DELETE FROM master_admins WHERE epost LIKE ?', [PREFIKS + '%']);
    await pool.query("DELETE FROM feillogg WHERE melding LIKE '%zz-test-feil%'");
    // Kontoene testpersonene fikk (v1.64), nå uten rader. Slettes bare ved id, og bare uten rader.
    const [kontoer] = await pool.query("SELECT id FROM kontoer WHERE epost LIKE '%@zz-test-%'");
    await usersRepo.ryddKontoer({ bare: kontoer.map((k) => k.id) });
    return rader.length;
}

async function kjor() {
    // Rester fra en avbrutt kjøring skal ikke forstyrre denne.
    const gamle = await ryddBort();
    if (gamle > 0) console.log(`(ryddet bort ${gamle} testorganisasjon(er) fra en tidligere kjøring)`);

    const A = await lagOrganisasjon('a');
    const B = await lagOrganisasjon('b');

    // ---------------------------------------------------------------
    overskrift('Isolasjon mellom organisasjoner');
    // ---------------------------------------------------------------

    sjekk('møte i B finnes ikke via A sin tenant-id',
        await meetingsRepo.finn(A.tenantId, B.moteId), null);
    sjekk('møte i A finnes ikke via B sin tenant-id',
        await meetingsRepo.finn(B.tenantId, A.moteId), null);

    sjekk('bruker i B finnes ikke via A sin tenant-id',
        await usersRepo.finn(A.tenantId, B.brukere.a), null);
    sjekk('finnesITenant sier nei på tvers',
        await usersRepo.finnesITenant(A.tenantId, B.brukere.a), false);

    sjekk('rolle i B finnes ikke via A sin tenant-id',
        await staffingRepo.finn(A.tenantId, B.rolleId), null);

    const aMoter = await meetingsRepo.hentAlle(A.tenantId);
    sjekk('hentAlle i A returnerer kun A sine møter',
        aMoter.every((m) => m.id !== B.moteId), true);

    const aBrukere = await usersRepo.hentAlle(A.tenantId);
    sjekk('hentAlle brukere i A inneholder ingen fra B',
        aBrukere.some((u) => u.id === B.brukere.a), false);

    // Nøklene som beskytter feed og live-visning må være ulike per kunde.
    const tA = await tenantsRepo.hentTenantVedId(A.tenantId);
    const tB = await tenantsRepo.hentTenantVedId(B.tenantId);
    sjekkSant('feed-nøklene er ulike', tA.settings.feedNokkel !== tB.settings.feedNokkel);
    sjekkSant('live-nøklene er ulike', tA.settings.liveNokkel !== tB.settings.liveNokkel);

    // ---------------------------------------------------------------
    overskrift('Chat: deltakelse er tilgangen');
    // ---------------------------------------------------------------

    const samtaleId = await samtalerRepo.finnEllerOpprettDirekte(A.tenantId, A.brukere.a, A.brukere.b);
    await samtalerRepo.send(A.tenantId, samtaleId, A.brukere.a, 'hemmelig');

    sjekkSant('deltaker finner samtalen',
        await samtalerRepo.finn(A.tenantId, samtaleId, A.brukere.a));
    sjekk('utenforstående i SAMME organisasjon finner den ikke',
        await samtalerRepo.finn(A.tenantId, samtaleId, A.brukere.c), null);
    sjekk('bruker i ANNEN organisasjon finner den ikke',
        await samtalerRepo.finn(B.tenantId, samtaleId, B.brukere.a), null);
    sjekk('erDeltaker sier nei for utenforstående',
        await samtalerRepo.erDeltaker(samtaleId, A.brukere.c), false);

    const innboksC = await samtalerRepo.hentInnboks(A.tenantId, A.brukere.c);
    sjekk('samtalen dukker ikke opp i utenforståendes innboks',
        innboksC.some((s) => s.id === samtaleId), false);

    sjekk('utenforstående kan ikke reagere',
        await samtalerRepo.reager(A.tenantId, 1, A.brukere.c, '👍'), null);

    // Samme direktesamtale skal aldri bli to.
    const igjen = await samtalerRepo.finnEllerOpprettDirekte(A.tenantId, A.brukere.b, A.brukere.a);
    sjekk('direktesamtale er den samme uansett hvem som starter', igjen, samtaleId);
    sjekk('man kan ikke starte en samtale med seg selv',
        await samtalerRepo.finnEllerOpprettDirekte(A.tenantId, A.brukere.a, A.brukere.a), null);

    // En gruppe skal ikke kunne dra inn folk fra en annen organisasjon.
    const gruppeId = await samtalerRepo.opprettGruppe(
        A.tenantId, A.brukere.a, 'Testgruppe', [A.brukere.b, B.brukere.a], null
    );
    const deltakere = await samtalerRepo.hentDeltakere(gruppeId);
    sjekk('gruppe siler bort deltaker fra annen organisasjon',
        deltakere.some((d) => d.id === B.brukere.a), false);
    sjekk('gruppen har oppretter + den gyldige deltakeren', deltakere.length, 2);

    // Uleste skal aldri telle egne meldinger.
    sjekk('avsender har ingen uleste av egen melding',
        await samtalerRepo.antallUleste(A.tenantId, A.brukere.a), 0);
    sjekkSant('mottaker har uleste',
        (await samtalerRepo.antallUleste(A.tenantId, A.brukere.b)) > 0);

    // ---------------------------------------------------------------
    overskrift('Bytteforespørsler');
    // ---------------------------------------------------------------

    async function bemanning() {
        const m = await meetingsRepo.finn(A.tenantId, A.moteId);
        return m.tildelinger.filter((t) => t.roleId === A.rolleId).map((t) => t.userId).sort();
    }
    async function settPaa(userId) {
        await meetingsRepo.settTildelinger(A.tenantId, A.moteId, [{ roleId: A.rolleId, userId }]);
    }

    await settPaa(A.brukere.a);
    sjekk('man kan ikke be om bytte på en rolle man ikke har',
        await bytteRepo.opprett(A.tenantId, A.moteId, A.rolleId, A.brukere.c, null), null);

    let bytteId = await bytteRepo.opprett(A.tenantId, A.moteId, A.rolleId, A.brukere.a, 'syk');
    sjekkSant('forespørsel opprettet', bytteId);
    sjekk('samme person kan ikke ha to åpne på samme rolle',
        await bytteRepo.opprett(A.tenantId, A.moteId, A.rolleId, A.brukere.a, null), null);

    // To som trykker samtidig: nøyaktig én skal vinne.
    const [u1, u2] = await Promise.all([
        bytteRepo.taOver(A.tenantId, bytteId, A.brukere.b),
        bytteRepo.taOver(A.tenantId, bytteId, A.brukere.c),
    ]);
    sjekk('kun én av to samtidige overtakelser lykkes',
        [u1, u2].filter((u) => u === 'ok').length, 1);
    sjekk('rollen står med nøyaktig én person etter kappløpet',
        (await bemanning()).length, 1);

    // Vakten flyttet mens forespørselen lå ute.
    await settPaa(A.brukere.a);
    bytteId = await bytteRepo.opprett(A.tenantId, A.moteId, A.rolleId, A.brukere.a, null);
    await settPaa(A.brukere.b); // en ansvarlig setter inn en annen
    sjekk('overtakelse av en vakt som alt er besatt avvises',
        await bytteRepo.taOver(A.tenantId, bytteId, A.brukere.c), 'ikke_lenger_aktuell');
    sjekk('rollen står fortsatt med én person', await bemanning(), [A.brukere.b]);
    const etterpaa = await bytteRepo.finn(A.tenantId, bytteId);
    sjekk('forespørselen ble lukket', etterpaa.status, 'trukket');
    sjekk('ingen står oppført som mottaker', etterpaa.til_user_id, null);

    // Den som alt står på møtet i en ANNEN rolle får lov til å ta over, men
    // skal få vite det. Før fulgte denne stien en strengere regel enn
    // matrisen, så en ansvarlig kunne sette samme person på to roller mens
    // personen selv ble avvist — to regler for samme sak.
    {
        const B2 = await lagOrganisasjon('dobbelbytte');
        await staffingRepo.opprett(B2.tenantId, 'Lys');
        const roller = await staffingRepo.hentAlle(B2.tenantId);
        const lyd = roller[0].id;
        const lys = roller.find((r) => r.id !== lyd).id;

        // a har Lyd og ber om bytte. c har allerede Lys på samme møte.
        await meetingsRepo.settTildelinger(B2.tenantId, B2.moteId, [
            { roleId: lyd, userId: B2.brukere.a },
            { roleId: lys, userId: B2.brukere.c },
        ]);
        const id = await bytteRepo.opprett(B2.tenantId, B2.moteId, lyd, B2.brukere.a, null);

        sjekk('den som alt er på møtet får ta over, men varsles',
            await bytteRepo.taOver(B2.tenantId, id, B2.brukere.c), 'ok_dobbeltbooket');

        const etter = await meetingsRepo.finn(B2.tenantId, B2.moteId);
        const cSine = etter.tildelinger.filter((t) => t.userId === B2.brukere.c).map((t) => t.roleId).sort();
        sjekk('personen står nå på begge rollene', cSine, [lyd, lys].sort());
        sjekk('avsenderen er tatt av rollen',
            etter.tildelinger.some((t) => t.roleId === lyd && t.userId === B2.brukere.a), false);

        // En som IKKE står på møtet fra før skal fortsatt få det vanlige svaret.
        await meetingsRepo.settTildelinger(B2.tenantId, B2.moteId, [{ roleId: lyd, userId: B2.brukere.a }]);
        const id2 = await bytteRepo.opprett(B2.tenantId, B2.moteId, lyd, B2.brukere.a, null);
        sjekk('den som ikke er på møtet fra før får vanlig ok',
            await bytteRepo.taOver(B2.tenantId, id2, B2.brukere.b), 'ok');
    }

    // ---------------------------------------------------------------
    overskrift('Endringsloggen i appen (CHANGELOG.md)');
    // ---------------------------------------------------------------
    {
        const { hentUtgivelser, lesUtgivelser } = require('../src/endringslogg');
        const tomme = hentUtgivelser().filter((u) => !u.seksjoner.some((x) => x.avsnitt.length || x.punkter.length)).map((u) => u.versjon);
        // Før 1.81 ble avsnitt hoppet over, og 1.73–1.80 sto tomme i appen. Hver versjon skal ha noe å vise.
        sjekk('hver versjon i CHANGELOG.md har tekst som vises i appen', tomme, []);
        const [u] = lesUtgivelser([
            '## 9.9.9 – 1. januar 2030', '', '**Ny ting.** Første linje', 'fortsetter her <script>.', '', '- Et punkt', '  som går over to linjer',
            '- `kode`', '', 'Til slutt et avsnitt.', '', '**Overskrift**', '- Under',
        ].join('\n'));
        sjekk('avsnitt (med fet innledning, over flere linjer), lister, avsnitt etter lista og overskrifter; HTML escapes', u.seksjoner,
            [{ tittel: '', avsnitt: ['<strong>Ny ting.</strong> Første linje fortsetter her &lt;script&gt;.'], punkter: ['Et punkt som går over to linjer', '<code>kode</code>'] },
                { tittel: '', avsnitt: ['Til slutt et avsnitt.'], punkter: [] },
                { tittel: 'Overskrift', avsnitt: [], punkter: ['Under'] }]);
    }

    // ---------------------------------------------------------------
    overskrift('Innstillingssidene');
    // ---------------------------------------------------------------

    {
        const t2 = (n) => n;
        const antall = (rolle, master) => innstillingssider('/t/x', t2, rolle, master).length;
        sjekk('admin ser alle innstillingssidene', antall('admin'), 14); // 13 fra 1.81 (intercom-kanalene og basestasjonen), 14 fra 1.91 (integrasjoner)
        const nokler = (...a) => innstillingssider('/t/x', t2, ...a).map((p) => p.key);
        sjekk('Integrasjoner: bare admin, ikke i en demo, og bare med modulen (v1.91)', [
            nokler('admin').includes('integrasjoner'), nokler('ansatt').includes('integrasjoner'), nokler('admin', false, true).includes('integrasjoner'),
            nokler('admin', false, false, new Set(['moter', 'kjoreplan'])).includes('integrasjoner'), nokler('admin', false, false, new Set(['integrasjoner'])).includes('integrasjoner'),
        ], [true, false, false, false, true]);
        sjekk('et medlem i gruppen «Basestasjoner» ser bare basestasjonen',
            innstillingssider('/t/x', t2, 'member', false, false, null, false, true).map((p) => p.key), ['intercom-base']);
        sjekk('ansatt ser færre enn admin', antall('ansatt') < antall('admin'), true);
        sjekk('møteleder ser kun besøkstall',
            innstillingssider('/t/x', t2, 'moteleder').map((p) => p.key), ['besok']);
        // En vanlig bruker har ingenting her. Ville lista vært ikke-tom, hadde
        // menypunktet dukket opp for folk som uansett blir avvist på sidene.
        sjekk('vanlig bruker ser ingenting', antall('member'), 0);
        sjekk('søndagsskoleleder ser ingenting', antall('sondagsskoleleder'), 0);
        sjekk('master-admin regnes som admin', antall(null, true), antall('admin'));

        // Eksportsiden manglet i menyen helt fram til v1.38 — den var kun
        // nåbar ved å skrive adressen. Denne sjekken hindrer at en side blir
        // usynlig igjen uten at noen merker det.
        sjekkSant('eksportsiden er med i lista',
            innstillingssider('/t/x', t2, 'admin').some((p) => p.key === 'eksport'));
        sjekkSant('alle punkter har en forklaring',
            innstillingssider('/t/x', t2, 'admin').every((p) => p.beskrivelse && p.url && p.tekst));
    }

    // ---------------------------------------------------------------
    overskrift('Oppstart-sjekkliste');
    // ---------------------------------------------------------------

    {
        const t2 = (n) => n; // sjekklista bryr seg ikke om selve teksten
        const tom = sjekkliste('/t/x', t2, { roller: [], personer: [{}], settings: {} });
        sjekk('en fersk organisasjon får sjekklista', tom.ferdig, false);
        sjekk('to påkrevde punkter gjenstår', tom.gjenstaarPaakrevd, 2);

        // Én person er den som satte opp organisasjonen. Teller den som nok,
        // forsvinner lista før noen er invitert.
        const bareAdmin = sjekkliste('/t/x', t2, { roller: [{}], personer: [{}], settings: {} });
        sjekk('kun én person teller ikke som ferdig', bareAdmin.ferdig, false);

        const klar = sjekkliste('/t/x', t2, { roller: [{}], personer: [{}, {}], settings: {} });
        sjekk('roller + flere personer er nok', klar.ferdig, true);

        // De valgfrie punktene skal ALDRI holde kortet i live — ellers står
        // det der for alltid hos en menighet som ikke vil ha e-post.
        sjekk('valgfrie punkter holder ikke lista i live', klar.gjenstaarPaakrevd, 0);
        sjekk('men de vises fortsatt som ugjort',
            klar.punkter.filter((p) => !p.ferdig && !p.paakrevd).length, 2);

        const alt = sjekkliste('/t/x', t2, {
            roller: [{}], personer: [{}, {}], harKalenderfeed: true,
            settings: { logoUrl: 'x' },
        });
        sjekk('alt satt opp gir alle punkter ferdige', alt.antallFerdig, alt.antallTotalt);
    }

    // ---------------------------------------------------------------
    overskrift('Besøkstall');
    // ---------------------------------------------------------------

    {
        const X = await lagOrganisasjon('besok-a');
        const Y = await lagOrganisasjon('besok-b');
        const kX = await besokRepo.opprettKategori(X.tenantId, 'Voksne');
        const kY = await besokRepo.opprettKategori(Y.tenantId, 'Voksne');

        // Kjernen i isolasjonen: en kategori-id fra en ANNEN organisasjon
        // skal ikke kunne treffe, selv om den sendes inn i skjemaet.
        await besokRepo.settForMote(X.tenantId, X.moteId, { [kX]: 62, [kY]: 999 }, X.brukere.admin);
        const tall = await besokRepo.hentForMote(X.tenantId, X.moteId);
        sjekk('eget tall lagres', tall[kX], 62);
        sjekk('en annen organisasjons kategori treffer ikke', tall[kY], undefined);

        // Tomt felt betyr «ikke talt», ikke null. Lagres det som 0, ser en
        // glemt telling ut som at ingen kom, og trekker snittet ned.
        await besokRepo.settForMote(X.tenantId, X.moteId, { [kX]: '' }, X.brukere.admin);
        sjekk('tomt felt fjerner raden i stedet for å lagre 0',
            Object.keys(await besokRepo.hentForMote(X.tenantId, X.moteId)).length, 0);

        // Ugyldige verdier skal ignoreres, ikke lagres eller kaste.
        await besokRepo.settForMote(X.tenantId, X.moteId, { [kX]: '-5' }, X.brukere.admin);
        sjekk('negativt tall avvises',
            Object.keys(await besokRepo.hentForMote(X.tenantId, X.moteId)).length, 0);
        await besokRepo.settForMote(X.tenantId, X.moteId, { [kX]: 'tolv' }, X.brukere.admin);
        sjekk('tekst avvises',
            Object.keys(await besokRepo.hentForMote(X.tenantId, X.moteId)).length, 0);

        // En kategori med tall skal arkiveres, ikke slettes — ellers
        // forsvinner historikken sammen med den.
        await besokRepo.settForMote(X.tenantId, X.moteId, { [kX]: 40 }, X.brukere.admin);
        sjekk('kategori med tall arkiveres', await besokRepo.slettKategori(X.tenantId, kX), 'arkivert');
        sjekk('tallet står igjen etter arkivering',
            (await besokRepo.hentForMote(X.tenantId, X.moteId))[kX], 40);

        const ubrukt = await besokRepo.opprettKategori(X.tenantId, 'Ubrukt');
        sjekk('kategori uten tall slettes helt', await besokRepo.slettKategori(X.tenantId, ubrukt), 'slettet');

        // Historikken skal ta med arkiverte kategorier.
        const hist = await besokRepo.hentHistorikk(X.tenantId);
        sjekk('historikken tar med arkiverte kategorier', hist.length && hist[0].sum, 40);

        // Og aldri se inn i en annen organisasjon.
        sjekk('historikken er tom for den andre organisasjonen',
            (await besokRepo.hentHistorikk(Y.tenantId)).length, 0);
    }

    // ---------------------------------------------------------------
    overskrift('Visningsvalg: brukeren kan skjule, aldri slå på');
    // ---------------------------------------------------------------

    await brukerVisning.sett(A.brukere.a, ['vis_merknader']);
    const skjulte = await brukerVisning.hentSkjulte(A.brukere.a);
    sjekk('brukerens valg er lagret', skjulte.has('vis_merknader'), true);

    let settings = { visMerknader: true, visAutoscroll: true };
    brukerVisning.slaSammen(settings, skjulte);
    sjekk('skjult av brukeren slår gjennom', settings.visMerknader, false);
    sjekk('det brukeren ikke skjulte er urørt', settings.visAutoscroll, true);

    // Det viktige: organisasjonen har skrudd av, brukeren har IKKE skjult.
    settings = { visMerknader: false, visAutoscroll: true };
    brukerVisning.slaSammen(settings, new Set());
    sjekk('brukeren kan ikke slå på igjen det organisasjonen har skrudd av',
        settings.visMerknader, false);

    sjekk('oppdiktet feltnavn fra skjemaet lagres ikke',
        (await (async () => {
            await brukerVisning.sett(A.brukere.b, ['slett_alt', 'vis_autoscroll']);
            return [...(await brukerVisning.hentSkjulte(A.brukere.b))].sort();
        })()),
        ['vis_autoscroll']);

    // ---------------------------------------------------------------
    overskrift('Menigheter uten ja/nei på bemanning');

    {
        const o = await lagOrganisasjon('krevsvar');

        // Standard: uendret oppførsel — nye tildelinger venter på svar.
        await meetingsRepo.settTildelinger(o.tenantId, o.moteId,
            [{ roleId: o.rolleId, userId: o.brukere.a }]);
        sjekk('standard er at bemanning må bekreftes',
            await meetingsRepo.finn(o.tenantId, o.moteId).then((m) => m.tildelinger[0].svar),
            'venter');

        // Én takker nei før innstillingen slås av.
        await meetingsRepo.settTildelinger(o.tenantId, o.moteId,
            [{ roleId: o.rolleId, userId: o.brukere.a }, { roleId: o.rolleId, userId: o.brukere.b }]);
        await meetingsRepo.settSvar(o.tenantId, o.moteId, o.brukere.b, o.rolleId, 'avslatt', '');

        const { ryddet } = await tenantsRepo.settKrevSvar(o.tenantId, false);
        sjekk('de ubesvarte ryddes når ja/nei slås av', ryddet, 1);

        const etter = await meetingsRepo.finn(o.tenantId, o.moteId);
        const svarFor = (userId) => etter.tildelinger.find((t) => t.userId === userId).svar;
        sjekk('den ubesvarte ble bekreftet', svarFor(o.brukere.a), 'bekreftet');

        // Det viktigste: et nei skal ALDRI bli et ja. Å sette noen opp på en
        // vakt de uttrykkelig har takket nei til er verre enn et «?».
        sjekk('et avslag blir stående som avslag', svarFor(o.brukere.b), 'avslatt');

        // Nye tildelinger opprettes ferdig bekreftet, ellers ville de blitt
        // hengende som «venter» der ingen har noe sted å svare fra.
        await meetingsRepo.settTildelinger(o.tenantId, o.moteId,
            [{ roleId: o.rolleId, userId: o.brukere.c }]);
        sjekk('ny tildeling opprettes bekreftet når ja/nei er av',
            await meetingsRepo.finn(o.tenantId, o.moteId).then((m) => m.tildelinger[0].svar),
            'bekreftet');

        // Og tilbake igjen.
        await tenantsRepo.settKrevSvar(o.tenantId, true);
        await meetingsRepo.settTildelinger(o.tenantId, o.moteId,
            [{ roleId: o.rolleId, userId: o.brukere.a }]);
        sjekk('slås den på igjen, venter nye tildelinger på svar',
            await meetingsRepo.finn(o.tenantId, o.moteId).then((m) => m.tildelinger[0].svar),
            'venter');
    }

    // ---------------------------------------------------------------
    overskrift('Designbestillinger: hvem ser hva');
    // ---------------------------------------------------------------

    {
        const D = await lagOrganisasjon('design');
        const E = await lagOrganisasjon('designfremmed');
        const T = D.tenantId;
        const bestiller = D.brukere.a;
        const designer = D.brukere.b;
        const utenTilgang = D.brukere.c;
        const B = { id: bestiller, erDesigner: false };
        const Des = { id: designer, erDesigner: true };
        const Ingen = { id: utenTilgang, erDesigner: false };

        // Brukerne opprettes som «invitert». Tilgangen gjelder bare aktive
        // kontoer: en invitert har ingen innlogging, og en deaktivert skal ikke
        // beholde tilgang bare fordi avkryssingen står igjen.
        sjekk('ingen har design-tilgang som standard',
            await usersRepo.hentDesignTilgang(T, bestiller), { kanBestille: false, erDesigner: false });
        await usersRepo.settDesignTilgang(T, bestiller, { kanBestille: true, erDesigner: false });
        sjekk('en invitert konto får ikke tilgang selv om avkryssingen står',
            await usersRepo.hentDesignTilgang(T, bestiller), { kanBestille: false, erDesigner: false });

        for (const id of [bestiller, designer, utenTilgang]) await usersRepo.settStatus(T, id, 'active');
        await usersRepo.settDesignTilgang(T, designer, { kanBestille: false, erDesigner: true });
        sjekk('aktiv bestiller får tilgang',
            await usersRepo.hentDesignTilgang(T, bestiller), { kanBestille: true, erDesigner: false });
        sjekk('aktiv designer får tilgang',
            await usersRepo.hentDesignTilgang(T, designer), { kanBestille: false, erDesigner: true });
        sjekk('uten avkryssing: ingen tilgang',
            await usersRepo.hentDesignTilgang(T, utenTilgang), { kanBestille: false, erDesigner: false });
        sjekk('en annen organisasjon ser ikke avkryssingene',
            await usersRepo.hentDesignTilgang(E.tenantId, bestiller), { kanBestille: false, erDesigner: false });
        sjekk('bare aktive designere varsles',
            await usersRepo.hentDesignere(T), [designer]);

        // ---- Opprette ----
        const id = await designRepo.opprett(T, {
            bestiltAv: bestiller, meetingId: D.moteId, type: 'plakat',
            tittel: '  Høstfest  ', beskrivelse: 'Stor plakat', frist: '2099-01-01',
        });
        sjekkSant('bestilling opprettes', id);
        sjekk('tittelen trimmes', (await designRepo.finnForBruker(T, id, B)).tittel, 'Høstfest');
        sjekk('en bestilling uten tittel opprettes ikke',
            await designRepo.opprett(T, { bestiltAv: bestiller, tittel: '   ' }), null);

        const rar = await designRepo.opprett(T, {
            bestiltAv: bestiller, type: 'ikke-en-type', tittel: 'Rar', frist: '2026-02-31',
            meetingId: E.moteId, // et møte i EN ANNEN organisasjon
        });
        const rarRad = await designRepo.finnForBruker(T, rar, B);
        sjekk('ukjent type blir «annet»', rarRad.type, 'annet');
        sjekk('en dato som ikke finnes lagres ikke', rarRad.frist, null);
        sjekk('et møte i en annen organisasjon kobles ikke til', rarRad.meeting_id, null);

        // ---- Frist ----
        sjekk('uten egen frist brukes møtets dato',
            (await designRepo.finnForBruker(T, (await designRepo.opprett(T, {
                bestiltAv: bestiller, meetingId: D.moteId, tittel: 'Uten frist',
            })), B)).effektiv_frist, '2099-01-01');
        const egenFrist = await designRepo.opprett(T, {
            bestiltAv: bestiller, meetingId: D.moteId, tittel: 'Egen frist', frist: '2098-06-01',
        });
        sjekk('egen frist går foran møtets dato',
            (await designRepo.finnForBruker(T, egenFrist, B)).effektiv_frist, '2098-06-01');

        // ---- Synlighet ----
        sjekkSant('bestilleren ser sin egen bestilling', await designRepo.finnForBruker(T, id, B));
        sjekkSant('designeren ser bestillingen', await designRepo.finnForBruker(T, id, Des));
        sjekk('en annen i SAMME organisasjon ser den ikke',
            await designRepo.finnForBruker(T, id, Ingen), null);
        sjekk('en ANNEN bestiller ser den ikke',
            await designRepo.finnForBruker(T, id, { id: D.brukere.admin, erDesigner: false }), null);
        sjekk('en designer i en annen organisasjon ser den ikke',
            await designRepo.finnForBruker(E.tenantId, id, { id: E.brukere.b, erDesigner: true }), null);
        sjekk('en id fra en annen organisasjon gir ikke treff',
            await designRepo.finnForBruker(E.tenantId, id, Des), null);
        sjekk('ugyldig id gir null, ikke feil', await designRepo.finnForBruker(T, 'abc', Des), null);
        sjekk('uten bruker gir null, ikke tilgang', await designRepo.finnForBruker(T, id, null), null);

        const listeB = await designRepo.hentListe(T, B);
        const listeDes = await designRepo.hentListe(T, Des);
        const listeIngen = await designRepo.hentListe(T, Ingen);
        sjekkSant('bestillerens liste har bestillingen', listeB.apne.some((b) => b.id === id));
        sjekk('en uten tilgang ser en tom liste', [listeIngen.apne.length, listeIngen.ferdige.length], [0, 0]);
        sjekk('designeren ser alle bestillingene', listeDes.apne.length, 4);
        sjekk('mote-visningen respekterer synligheten',
            [(await designRepo.hentForMote(T, D.moteId, Ingen)).length,
                (await designRepo.hentForMote(T, D.moteId, Des)).length > 0], [0, true]);
        sjekk('en annen organisasjons møte gir ingen treff',
            (await designRepo.hentForMote(E.tenantId, D.moteId, { id: E.brukere.b, erDesigner: true })).length, 0);

        // ---- Statusflyt ----
        sjekk('«ny» kan startes', await designRepo.settStatus(T, id, ['ny'], 'pagar'), true);
        sjekk('den kan ikke startes to ganger', await designRepo.settStatus(T, id, ['ny'], 'pagar'), false);
        sjekk('en ukjent status avvises', await designRepo.settStatus(T, id, ['pagar'], 'hemmelig'), false);
        sjekk('en annen organisasjon kan ikke endre statusen',
            await designRepo.settStatus(E.tenantId, id, ['pagar'], 'levert'), false);
        sjekk('fortsatt «pagar» etter de avviste forsøkene',
            (await designRepo.finnForBruker(T, id, B)).status, 'pagar');

        // Kappløp: bestilleren avbryter i samme øyeblikk som designeren leverer.
        // Nøyaktig én skal vinne, og den andre skal få vite at den tapte.
        const [x, y] = await Promise.all([
            designRepo.settStatus(T, id, ['ny', 'pagar'], 'levert'),
            designRepo.settStatus(T, id, ['ny', 'pagar'], 'avbrutt'),
        ]);
        sjekk('nøyaktig én av to samtidige statusendringer vinner', [x, y].filter(Boolean).length, 1);

        // Fra her av vet vi ikke hvem som vant; sett en kjent tilstand.
        await pool.query("UPDATE design_bestillinger SET status = 'levert' WHERE id = ?", [id]);
        sjekk('en levert bestilling kan ikke avbrytes',
            await designRepo.settStatus(T, id, ['ny', 'pagar'], 'avbrutt'), false);
        sjekk('en levert bestilling kan ikke skrives om',
            await designRepo.oppdater(T, id, { tittel: 'Endret', type: 'plakat' }), false);
        sjekk('tittelen er uendret', (await designRepo.finnForBruker(T, id, B)).tittel, 'Høstfest');
        sjekk('bestilleren kan be om endring', await designRepo.settStatus(T, id, ['levert'], 'pagar'), true);
        sjekk('en åpen bestilling kan skrives om',
            await designRepo.oppdater(T, id, { tittel: 'Høstfest 2', type: 'video', frist: '2099-02-02' }), true);
        sjekk('endringen kom med',
            (await designRepo.finnForBruker(T, id, B)).tittel, 'Høstfest 2');
        sjekk('en tom tittel avvises ved redigering',
            await designRepo.oppdater(T, id, { tittel: ' ', type: 'plakat' }), false);

        // ---- Hva får hvem gjøre? ----
        const hvaFor = (status, bruker) => designRepo.hva({ bestilt_av: bestiller, status }, bruker);
        const pick = (r, ...navn) => navn.map((n) => r[n]);
        sjekk('bestiller på «ny»: redigere og avbryte, ikke starte eller levere',
            pick(hvaFor('ny', B), 'kanRedigere', 'kanAvbryte', 'kanStarte', 'kanLevere', 'kanSlette'),
            [true, true, false, false, false]);
        sjekk('designer på «ny»: starte, levere og slette, ikke redigere',
            pick(hvaFor('ny', Des), 'kanStarte', 'kanLevere', 'kanSlette', 'kanRedigere', 'kanBeOmEndring'),
            [true, true, true, false, false]);
        sjekk('designer kan ikke starte en bestilling som allerede pågår',
            hvaFor('pagar', Des).kanStarte, false);
        sjekk('bare bestilleren ber om endring, og bare på «levert»',
            [hvaFor('levert', B).kanBeOmEndring, hvaFor('levert', Des).kanBeOmEndring, hvaFor('pagar', B).kanBeOmEndring],
            [true, false, false]);
        sjekk('en levert bestilling kan få flere filer av designeren, men ikke redigeres',
            [hvaFor('levert', Des).kanLevere, hvaFor('levert', B).kanRedigere], [true, false]);
        sjekk('en avbrutt bestilling kan åpnes igjen, men ikke leveres',
            [hvaFor('avbrutt', B).kanApneIgjen, hvaFor('avbrutt', Des).kanLevere], [true, false]);
        sjekk('en som verken bestilte eller designer kan ingenting',
            Object.values(hvaFor('ny', Ingen)).filter((v) => v === true).length, 0);

        // ---- Filer ----
        const referanse = await designRepo.leggTilFil(T, {
            bestillingId: id, rolle: 'referanse', opprinneligNavn: 'logo.png', lagretFilnavn: 'a.png',
            mimetype: 'image/png', storrelseBytes: 10, lastetOppAv: bestiller,
        });
        const levert = await designRepo.leggTilFil(T, {
            bestillingId: id, rolle: 'levert', opprinneligNavn: 'plakat.pdf', lagretFilnavn: 'b.pdf',
            mimetype: 'application/pdf', storrelseBytes: 20, lastetOppAv: designer,
        });
        const annenBestilling = await designRepo.opprett(T, { bestiltAv: bestiller, tittel: 'Annen' });
        sjekkSant('filen finnes via sin egen bestilling', await designRepo.finnFil(T, id, referanse));
        sjekk('filen finnes ikke via en ANNEN bestilling',
            await designRepo.finnFil(T, annenBestilling, referanse), null);
        sjekk('filen finnes ikke via en annen organisasjon',
            await designRepo.finnFil(E.tenantId, id, referanse), null);
        sjekk('ugyldig fil-id gir null', await designRepo.finnFil(T, id, 'x'), null);

        const filRef = await designRepo.finnFil(T, id, referanse);
        const filLevert = await designRepo.finnFil(T, id, levert);
        const bestillingRad = await designRepo.finnForBruker(T, id, B);
        sjekk('bestilleren kan fjerne sitt eget referansemateriale mens det er åpent',
            designRepo.kanSletteFil(filRef, bestillingRad, B), true);
        sjekk('bestilleren kan ikke fjerne en levert fil',
            designRepo.kanSletteFil(filLevert, bestillingRad, B), false);
        // Reglene skal stå på egne bein: at bestilleren ikke kan fjerne en levert fil
        // skal gjelde også når det var bestilleren selv som lastet den opp.
        sjekk('bestilleren kan aldri fjerne en LEVERT fil, heller ikke sin egen opplasting',
            designRepo.kanSletteFil({ ...filLevert, lastet_opp_av: bestiller }, bestillingRad, B), false);
        sjekk('designeren kan fjerne begge deler',
            [designRepo.kanSletteFil(filRef, bestillingRad, Des), designRepo.kanSletteFil(filLevert, bestillingRad, Des)],
            [true, true]);
        sjekk('en som ikke er part kan ikke fjerne noe',
            designRepo.kanSletteFil(filRef, bestillingRad, Ingen), false);
        sjekk('bestilleren kan ikke fjerne referansemateriale etter levering',
            designRepo.kanSletteFil(filRef, { ...bestillingRad, status: 'levert' }, B), false);
        sjekk('bestilleren kan ikke fjerne en ANNENS referansefil',
            designRepo.kanSletteFil({ ...filRef, lastet_opp_av: designer }, bestillingRad, B), false);

        // ---- Tråd ----
        await designRepo.leggTilKommentar(T, id, bestiller, 'Første', null);
        await designRepo.leggTilKommentar(T, id, designer, '', 'start');
        await designRepo.leggTilKommentar(T, id, designer, 'Tredje', null);
        sjekk('en tom kommentar uten hendelse lagres ikke',
            await designRepo.leggTilKommentar(T, id, designer, '   ', null), null);
        const trad = await designRepo.hentTrad(T, id);
        sjekk('tråden kommer i rekkefølge, med hendelser', trad.map((k) => k.hendelse || k.tekst), ['Første', 'start', 'Tredje']);
        sjekk('tråden i en annen organisasjon er tom', (await designRepo.hentTrad(E.tenantId, id)).length, 0);

        // ---- Sletting og kaskade ----
        sjekk('antall nye teller bare «ny»',
            await designRepo.antallNye(T), (await designRepo.hentListe(T, Des)).apne.filter((b) => b.status === 'ny').length);
        const slettet = await designRepo.slett(T, id);
        sjekk('slett gir tilbake filene som lå på bestillingen', slettet.length, 2);
        const [[rester]] = await pool.query(
            `SELECT (SELECT COUNT(*) FROM design_filer WHERE bestilling_id = ?) AS filer,
                    (SELECT COUNT(*) FROM design_kommentarer WHERE bestilling_id = ?) AS trad`, [id, id]);
        sjekk('filer og tråd forsvinner med bestillingen', [rester.filer, rester.trad], [0, 0]);
        sjekk('en annen organisasjon kan ikke slette',
            (await designRepo.slett(E.tenantId, annenBestilling)).length, 0);
        sjekkSant('bestillingen overlevde forsøket fra en annen organisasjon',
            await designRepo.finnForBruker(T, annenBestilling, B));

        // ---- Møte og bruker forsvinner: bestillingen består ----
        await meetingsRepo.slett(T, D.moteId);
        sjekk('slettes møtet, står bestillingen igjen uten kobling',
            (await designRepo.finnForBruker(T, egenFrist, B)).meeting_id, null);
        await usersRepo.slett(T, bestiller);
        const foreldreløs = await designRepo.finnForBruker(T, egenFrist, Des);
        sjekkSant('slettes bestilleren, ser designeren fortsatt bestillingen', foreldreløs);
        sjekk('...uten en bestiller', foreldreløs.bestilt_av, null);
        sjekk('...og ingen andre får se den',
            await designRepo.finnForBruker(T, egenFrist, { id: utenTilgang, erDesigner: false }), null);
    }

    // ---------------------------------------------------------------
    overskrift('Designbestillinger: tallene på forsiden');
    // ---------------------------------------------------------------

    {
        const S = await lagOrganisasjon('sammendrag');
        const F = await lagOrganisasjon('sammendragfremmed');
        const T = S.tenantId;
        const B1 = { id: S.brukere.a, erDesigner: false };
        const B2 = { id: S.brukere.b, erDesigner: false };
        const Des = { id: S.brukere.c, erDesigner: true };
        const Ingen = { id: S.brukere.admin, erDesigner: false };
        const idag = '2026-09-20';

        const gammeltMote = await meetingsRepo.opprett(T, { dato: '2026-09-05', tid: '11:00', tittel: 'Passert', notat: '' });
        const lag = async (bestiltAv, felt, status) => {
            const id = await designRepo.opprett(T, { bestiltAv, type: 'annet', tittel: 'x', ...felt });
            if (status && status !== 'ny') await designRepo.settStatus(T, id, ['ny'], status);
            return id;
        };

        // Bestiller 1: to som venter (én forsinket), fire som pågår (framtid, i går, i dag,
        // og forsinket via MØTETS dato), to leverte (én for tre uker siden), én avbrutt.
        await lag(B1.id, {}, 'ny');
        await lag(B1.id, { frist: '2026-09-10' }, 'ny');
        await lag(B1.id, { frist: '2026-12-01' }, 'pagar');
        await lag(B1.id, { frist: '2026-09-19' }, 'pagar');
        await lag(B1.id, { frist: idag }, 'pagar');
        await lag(B1.id, { meetingId: gammeltMote }, 'pagar');
        await lag(B1.id, {}, 'levert');
        const gammelLevert = await lag(B1.id, {}, 'levert');
        await pool.query('UPDATE design_bestillinger SET endret = DATE_SUB(NOW(), INTERVAL 20 DAY) WHERE id = ?', [gammelLevert]);
        await lag(B1.id, { frist: '2026-09-01' }, 'avbrutt');
        // Bestiller 2: én som venter og én nylig levert.
        await lag(B2.id, {}, 'ny');
        await lag(B2.id, {}, 'levert');

        sjekk('bestilleren ser bare sine egne, med riktige tall',
            await designRepo.hentSammendrag(T, B1, idag), { ny: 2, pagar: 4, levertNylig: 1, forsinket: 3 });
        sjekk('en annen bestiller ser bare sine',
            await designRepo.hentSammendrag(T, B2, idag), { ny: 1, pagar: 0, levertNylig: 1, forsinket: 0 });
        sjekk('designeren ser alt',
            await designRepo.hentSammendrag(T, Des, idag), { ny: 3, pagar: 4, levertNylig: 2, forsinket: 3 });
        sjekk('en uten tilgang ser bare nuller',
            await designRepo.hentSammendrag(T, Ingen, idag), { ny: 0, pagar: 0, levertNylig: 0, forsinket: 0 });
        sjekk('uten bruker gir nuller, ikke feil',
            await designRepo.hentSammendrag(T, null, idag), { ny: 0, pagar: 0, levertNylig: 0, forsinket: 0 });

        // Forsinket: strengt før i dag (frist = i dag er ikke forsinket), og bare for åpne.
        sjekk('en frist som er i dag er ikke forsinket', (await designRepo.hentSammendrag(T, B1, '2026-09-19')).forsinket, 2);
        sjekk('dagen etter blir den det', (await designRepo.hentSammendrag(T, B1, '2026-09-21')).forsinket, 4);
        // Med 2099 som «i dag» er alle ÅPNE bestillinger med frist forsinket: fem. Den avbrutte
        // (frist 1. september) ville gjort det til seks hvis den tellet.
        sjekk('en avbrutt bestilling er aldri forsinket', (await designRepo.hentSammendrag(T, B1, '2099-01-01')).forsinket, 5);
        sjekk('en ugyldig dato gir ingen forsinkede, ikke feil',
            (await designRepo.hentSammendrag(T, B1, 'i går')).forsinket, 0);

        // Organisasjonene holdes fra hverandre.
        await designRepo.opprett(F.tenantId, { bestiltAv: F.brukere.a, type: 'annet', tittel: 'fremmed' });
        sjekk('en annen organisasjon påvirker ikke tallene',
            await designRepo.hentSammendrag(T, Des, idag), { ny: 3, pagar: 4, levertNylig: 2, forsinket: 3 });
        // I organisasjon F finnes bare bestillingen som ble lagt inn der (én som venter). Hadde
        // S sine tre nye lekket inn, ville det stått fire.
        sjekk('en designer ser bare sin egen organisasjons bestillinger',
            await designRepo.hentSammendrag(F.tenantId, Des, idag), { ny: 1, pagar: 0, levertNylig: 0, forsinket: 0 });
    }

    // ---------------------------------------------------------------
    overskrift('Designbestillinger: opprydding og filsjekk');
    // ---------------------------------------------------------------

    {
        // Å slette en organisasjon må ta ALT med seg. En fremmednøkkel med
        // RESTRICT ville sperret sletting av hele organisasjonen (som skjedde
        // med besøkstallene, migrering 047) — og det vises ikke før noen prøver.
        const O = await lagOrganisasjon('designkaskade');
        const bestillingId = await designRepo.opprett(O.tenantId, { bestiltAv: O.brukere.a, tittel: 'Kaskade' });
        await designRepo.leggTilKommentar(O.tenantId, bestillingId, O.brukere.a, 'hei', null);
        await designRepo.leggTilFil(O.tenantId, {
            bestillingId, rolle: 'levert', opprinneligNavn: 'x.png', lagretFilnavn: 'x.png',
            mimetype: 'image/png', storrelseBytes: 1, lastetOppAv: O.brukere.a,
        });
        let sletteFeil = null;
        try {
            await pool.query('DELETE FROM tenants WHERE id = ?', [O.tenantId]);
        } catch (feil) {
            sletteFeil = feil.message;
        }
        sjekk('en organisasjon med designbestillinger kan slettes', sletteFeil, null);
        const [[igjen]] = await pool.query(
            `SELECT (SELECT COUNT(*) FROM design_bestillinger WHERE id = ?) AS b,
                    (SELECT COUNT(*) FROM design_kommentarer WHERE bestilling_id = ?) AS k,
                    (SELECT COUNT(*) FROM design_filer WHERE bestilling_id = ?) AS f`,
            [bestillingId, bestillingId, bestillingId]);
        sjekk('ingenting blir igjen etter sletting av organisasjonen', [igjen.b, igjen.k, igjen.f], [0, 0, 0]);
    }

    {
        // Filnavn og filsjekk: rene funksjoner, men sikkerhetskritiske.
        sjekk('sti og linjeskift fjernes fra filnavn',
            designFiler.visningsnavn('../../etc/passwd\r\nX-Evil: 1.png'), 'passwdX-Evil: 1.png');
        sjekk('Windows-stier fjernes', designFiler.visningsnavn('C:\\Users\\a\\Plakat.PNG'), 'Plakat.PNG');
        sjekk('anførselstegn fjernes', designFiler.visningsnavn('a"b.png'), 'ab.png');
        sjekk('et tomt navn får et navn', designFiler.visningsnavn('   '), 'fil');
        sjekk('navnet kuttes ved 255 tegn', designFiler.visningsnavn('a'.repeat(400) + '.png').length, 255);

        const disp = designFiler.innholdsDisposisjon(false, "Kari's (ny) plakat*.png\r\nX: 1");
        sjekk('Content-Disposition har ingen linjeskift', /[\r\n]/.test(disp), false);
        sjekkSant('Content-Disposition har ingen ukodet apostrof i verdien', !/UTF-8''.*['()*]/.test(disp));
        sjekkSant('nedlasting merkes «attachment»', disp.startsWith('attachment;'));
        sjekkSant('bilder kan vises innebygd', designFiler.innholdsDisposisjon(true, 'a.png').startsWith('inline;'));

        // Innholdssjekken leser de første bytene av en fil på disk.
        const os = require('os');
        const fs = require('fs');
        const path = require('path');
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'design-test-'));
        const skriv = (navn, innhold) => { const p = path.join(tmp, navn); fs.writeFileSync(p, innhold); return p; };
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
        try {
            sjekk('ekte PNG godtas', await designFiler.sjekkFil({ originalname: 'a.png', path: skriv('a', png) }), null);
            sjekk('HTML kalt .png avvises',
                await designFiler.sjekkFil({ originalname: 'a.png', path: skriv('b', '<script>alert(1)</script>') }), 'innhold');
            sjekk('HTML kalt .pdf avvises',
                await designFiler.sjekkFil({ originalname: 'a.pdf', path: skriv('c', '<html>') }), 'innhold');
            sjekk('ekte PDF godtas',
                await designFiler.sjekkFil({ originalname: 'a.pdf', path: skriv('d', '%PDF-1.7\n...') }), null);
            sjekk('GIF godtas', await designFiler.sjekkFil({ originalname: 'a.gif', path: skriv('e', 'GIF89a....') }), null);
            sjekk('falsk WEBP avvises',
                await designFiler.sjekkFil({ originalname: 'a.webp', path: skriv('f', 'RIFF....NOPE') }), 'innhold');
            sjekk('.html er ikke en tillatt type',
                await designFiler.sjekkFil({ originalname: 'a.html', path: skriv('g', '<html>') }), 'type');
            sjekk('.exe er ikke en tillatt type',
                await designFiler.sjekkFil({ originalname: 'a.exe', path: skriv('h', 'MZ') }), 'type');
            sjekk('.js er ikke en tillatt type',
                await designFiler.sjekkFil({ originalname: 'a.js', path: skriv('i', 'x') }), 'type');
            sjekk('en fil uten endelse er ikke tillatt',
                await designFiler.sjekkFil({ originalname: 'README', path: skriv('j', 'x') }), 'type');
            sjekk('dobbel endelse går på den siste',
                await designFiler.sjekkFil({ originalname: 'a.png.html', path: skriv('k', png) }), 'type');
            sjekk('en zip godtas uten signatursjekk (lastes bare ned)',
                await designFiler.sjekkFil({ originalname: 'a.zip', path: skriv('l', 'PK') }), null);
            sjekk('kun bilder og PDF vises innebygd',
                ['.png', '.pdf', '.svg', '.zip', '.mp4', '.psd'].map((e) => designFiler.visesInnebygd(e)),
                [true, true, false, false, false, false]);
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    }

    // ---------------------------------------------------------------
    overskrift('Matplanlegging: kjøkkentjeneste, mal-kopiering og tilgang');
    // ---------------------------------------------------------------

    {
        const M = await lagOrganisasjon('mat');
        const N = await lagOrganisasjon('matfremmed');
        const T = M.tenantId;

        await staffingRepo.opprett(T, 'Kjøkken', null, true);
        await staffingRepo.opprett(T, 'Lys', null, false);
        const roller = await staffingRepo.hentAlle(T);
        const kjokkenRolle = roller.find((r) => r.navn === 'Kjøkken');
        const lysRolle = roller.find((r) => r.navn === 'Lys');
        const matRolleIder = new Set([kjokkenRolle.id]);

        const kokk = M.brukere.a;      // tildeles kjøkkenrollen under
        const vanlig = M.brukere.b;    // tildeles en ANNEN rolle
        const utenTildeling = M.brukere.c;
        await usersRepo.settStatus(T, M.brukere.admin, 'active');
        for (const id of [kokk, vanlig, utenTildeling]) await usersRepo.settStatus(T, id, 'active');

        const mote = await meetingsRepo.finn(T, M.moteId);
        await meetingsRepo.settTildelinger(T, M.moteId, [
            { roleId: kjokkenRolle.id, userId: kokk },
            { roleId: lysRolle.id, userId: vanlig },
        ]);
        const moteEtterTildeling = await meetingsRepo.finn(T, M.moteId);

        // ---------- hvemHarTilgang ----------
        sjekk('ingen bruker gir ingen tilgang',
            matRepo.hvemHarTilgang(null, moteEtterTildeling, matRolleIder), false);
        sjekk('admin har alltid tilgang, uten tildeling',
            matRepo.hvemHarTilgang({ id: M.brukere.admin, rolle: 'admin' }, moteEtterTildeling, matRolleIder), true);
        sjekk('ansatt har alltid tilgang, uten tildeling',
            matRepo.hvemHarTilgang({ id: 999999, rolle: 'ansatt' }, moteEtterTildeling, matRolleIder), true);
        sjekk('tildelt kjøkkenrollen på DETTE møtet gir tilgang',
            matRepo.hvemHarTilgang({ id: kokk, rolle: 'member' }, moteEtterTildeling, matRolleIder), true);
        sjekk('tildelt en ANNEN (ikke-mat) rolle gir ikke tilgang',
            matRepo.hvemHarTilgang({ id: vanlig, rolle: 'member' }, moteEtterTildeling, matRolleIder), false);
        sjekk('ingen tildeling i det hele tatt gir ikke tilgang',
            matRepo.hvemHarTilgang({ id: utenTildeling, rolle: 'member' }, moteEtterTildeling, matRolleIder), false);
        sjekk('tom matrolle-mengde gir ingen medlem tilgang (selv om tildelt kjøkken)',
            matRepo.hvemHarTilgang({ id: kokk, rolle: 'member' }, moteEtterTildeling, new Set()), false);

        // ---------- Mal-CRUD (Innstillinger → Oppsett) ----------
        sjekk('ny organisasjon har ingen mal-oppgaver', await matRepo.hentMaler(T), []);
        const m1 = await matRepo.leggTilMal(T, 'Handle inn kaffe');
        const m2 = await matRepo.leggTilMal(T, 'Rydde etter møtet');
        sjekk('malen returneres i rekkefølge', (await matRepo.hentMaler(T)).map((x) => x.tekst),
            ['Handle inn kaffe', 'Rydde etter møtet']);
        sjekk('tom tekst oppretter ingen mal-linje', await matRepo.leggTilMal(T, '   '), null);
        await matRepo.flyttMal(T, m2, 'opp');
        sjekk('flytt bytter rekkefølgen', (await matRepo.hentMaler(T)).map((x) => x.tekst),
            ['Rydde etter møtet', 'Handle inn kaffe']);
        await matRepo.flyttMal(T, m2, 'opp'); // tilbake — utenfor lista, skal ikke krasje eller endre noe
        sjekk('flytt utenfor lista er en no-op', (await matRepo.hentMaler(T)).map((x) => x.tekst),
            ['Rydde etter møtet', 'Handle inn kaffe']);
        await matRepo.endreMal(T, m1, 'Handle inn kaffe og kjeks');
        sjekk('endring av mal-tekst', (await matRepo.hentMaler(T)).find((x) => x.id === m1).tekst,
            'Handle inn kaffe og kjeks');
        sjekk('endreMal med tom tekst returnerer false', await matRepo.endreMal(T, m1, '   '), false);
        sjekk('...og teksten fra før står urørt', (await matRepo.hentMaler(T)).find((x) => x.id === m1).tekst,
            'Handle inn kaffe og kjeks');

        // ---------- Isolasjon: organisasjon N ser og rører ingenting i M ----------
        sjekk('en annen organisasjon har sin egen (tomme) mal', await matRepo.hentMaler(N.tenantId), []);
        sjekk('leggTilOppgave med FEIL organisasjons id treffer ikke møtet',
            await matRepo.leggTilOppgave(N.tenantId, M.moteId, 'Skal ikke lagres'), null);
        sjekk('den falske oppgaven ble aldri opprettet',
            (await matRepo.hentOppgaver(T, M.moteId)).some((o) => o.tekst === 'Skal ikke lagres'), false);
        await matRepo.settMeny(N.tenantId, M.moteId, 'Hacket meny', N.brukere.admin);
        sjekk('settMeny med feil organisasjons id endrer ikke møtets meny',
            (await matRepo.hentMeny(T, M.moteId)).meny, '');

        // ---------- Kopiering fra mal til møte ----------
        sjekk('møtet har ingen mat-oppgaver før kopiering', await matRepo.hentOppgaver(T, M.moteId), []);
        await matRepo.kopierMalTilMote(T, M.moteId);
        const kopiert = await matRepo.hentOppgaver(T, M.moteId);
        sjekk('malens rekkefølge og tekst kopieres inn i møtet',
            kopiert.map((o) => o.tekst), ['Rydde etter møtet', 'Handle inn kaffe og kjeks']);
        sjekk('kopierte oppgaver starter ikke fullført', kopiert.every((o) => !o.fullfort), true);

        // Møtets EGEN kopi er løsrevet fra malen — se filkommentaren i src/repos/mat.js.
        await matRepo.settFullfort(T, M.moteId, kopiert[0].id, true, kokk);
        await matRepo.endreMal(T, m2, 'Endret i malen etterpå');
        sjekk('å endre malen etterpå endrer IKKE møtets allerede kopierte tekst',
            (await matRepo.hentOppgaver(T, M.moteId)).find((o) => o.id === kopiert[0].id).tekst,
            'Rydde etter møtet');
        await matRepo.slettMal(T, m2);
        sjekk('å slette mal-linjen fjerner IKKE møtets allerede kopierte rad',
            (await matRepo.hentOppgaver(T, M.moteId)).length, 2);
        sjekk('avkrysning på møtets kopi ble stående', (await matRepo.hentOppgaver(T, M.moteId))
            .find((o) => o.id === kopiert[0].id).fullfort, true);

        // Legg til/fjern/flytt egne oppgaver på selve møtet, uten å røre malen
        const ekstra = await matRepo.leggTilOppgave(T, M.moteId, 'Sette fram stoler');
        await matRepo.slettOppgave(T, M.moteId, kopiert[1].id);
        sjekk('møtet har nå 2: den gjenværende kopien + den nye',
            (await matRepo.hentOppgaver(T, M.moteId)).map((o) => o.id).sort(),
            [kopiert[0].id, ekstra].sort());
        sjekk('malen (nå bare m1) er urørt av møtets egne endringer',
            (await matRepo.hentMaler(T)).map((x) => x.id), [m1]);

        // ---------- Forventet antall og forslag fra besøkstall ----------
        sjekk('ingen historikk gir ingen forslag', await matRepo.foreslattAntall(T, M.moteId), null);
        const kat = await besokRepo.opprettKategori(T, 'Voksne');
        const lagMote = async (dagerFor, tittel, antall) => {
            const d = new Date(); d.setDate(d.getDate() - dagerFor);
            const id = await meetingsRepo.opprett(T, { dato: d.toISOString().slice(0, 10), tid: '11:00', tittel, notat: '' });
            if (antall !== null) await besokRepo.settForMote(T, id, { [kat]: antall }, M.brukere.admin);
            return id;
        };
        await lagMote(30, 'Testmøte', 60);
        await lagMote(20, 'Testmøte', 80);
        await lagMote(10, 'Testmøte', 70);
        await lagMote(5, 'En helt annen tittel', 1000); // skal IKKE telle med
        sjekk('forslaget er snittet av SAMME tittel, som et heltall (regresjon: streng-sammenslåing ga et 6-sifret tall her)',
            await matRepo.foreslattAntall(T, M.moteId), 70);

        await matRepo.settForventetAntall(T, M.moteId, '55', kokk);
        sjekk('eksplisitt antall lagres', (await matRepo.hentMeny(T, M.moteId)).forventetAntall, 55);
        await matRepo.settForventetAntall(T, M.moteId, '-5', kokk);
        sjekk('negativt tall avvises stille (verdien fra før står urørt)',
            (await matRepo.hentMeny(T, M.moteId)).forventetAntall, 55);
        await matRepo.settForventetAntall(T, M.moteId, 'null', kokk);
        sjekk('ikke-tall avvises stille (verdien fra før står urørt)',
            (await matRepo.hentMeny(T, M.moteId)).forventetAntall, 55);
        await matRepo.settForventetAntall(T, M.moteId, '', kokk);
        sjekk('tomt felt sletter tallet (viser forslaget igjen, ikke 0)',
            (await matRepo.hentMeny(T, M.moteId)).forventetAntall, null);

        // ---------- Kalenderimport kopierer også malen inn ----------
        await matRepo.leggTilMal(T, 'Kaffe til det importerte møtet');
        await kalenderRepo.registrerForekomst(T, { nokkel: 'test-import-1', tittel: 'Importert møte', dato: '2099-06-01', tid: '11:00' });
        const forslag = (await kalenderRepo.hentForslag(T)).find((f) => f.ekstern_nokkel === 'test-import-1');
        const importertMoteId = await kalenderRepo.godta(T, forslag);
        sjekk('et møte godtatt fra kalenderimport får også mal-oppgavene kopiert inn',
            (await matRepo.hentOppgaver(T, importertMoteId)).map((o) => o.tekst),
            ['Handle inn kaffe og kjeks', 'Kaffe til det importerte møtet']);
        await meetingsRepo.settOvelse(T, importertMoteId, { dato: '2099-05-31', tid: '18:00' });
        await kalenderRepo.registrerForekomst(T, { nokkel: 'test-import-1', tittel: 'Importert møte', dato: '2099-06-08', tid: '11:00' });
        const flyttet = await meetingsRepo.finn(T, importertMoteId);
        sjekk('flyttes et importert møte i kalenderen, følger øvelsen med (v1.67)', [flyttet.dato, flyttet.ovelse.dato, flyttet.ovelse.tid], ['2099-06-08', '2099-06-07', '18:00']);

        // ---------- Det noen har endret her, skal stå (v1.69) ----------
        // Feilen: hver synk la kalenderens klokkeslett og tittel tilbake.
        const K = { nokkel: 'test-import-2', tittel: 'Fra kalenderen', dato: '2099-07-05', tid: '11:00' };
        await kalenderRepo.registrerForekomst(T, K);
        const kalMote = await kalenderRepo.godta(T, (await kalenderRepo.hentForslag(T)).find((f) => f.ekstern_nokkel === K.nokkel));
        const kal = () => meetingsRepo.finn(T, kalMote);
        const synk = (endring = {}) => kalenderRepo.registrerForekomst(T, { ...K, ...endring });
        sjekk('et godtatt møte har kalenderens verdier, og samme kalender gir ingen endring', [(await kal()).tid, (await kal()).tittel, await synk()], ['11:00', 'Fra kalenderen', 'uendret']);
        await meetingsRepo.oppdaterDetaljer(T, kalMote, { dato: K.dato, tid: '12:30', tittel: 'Endret her', notat: 'Vår tekst' });
        const etterEgen = [await synk(), await synk(), await synk()];
        sjekk('endret her: klokkeslett og tittel står, synk etter synk', [etterEgen, (await kal()).tid, (await kal()).tittel, (await kal()).notat], [['uendret', 'uendret', 'uendret'], '12:30', 'Endret her', 'Vår tekst']);
        await meetingsRepo.oppdaterDetaljer(T, kalMote, { dato: '2099-07-06', tid: '12:30', tittel: 'Endret her', notat: 'Vår tekst' });
        sjekk('...også datoen', [await synk(), (await kal()).dato], ['uendret', '2099-07-06']);
        await meetingsRepo.oppdaterDetaljer(T, kalMote, { dato: K.dato, tid: '12:30', tittel: 'Endret her', notat: 'Vår tekst' });
        K.tittel = 'Ny tittel i kalenderen';
        sjekk('tittelen endres i kalenderen: den kommer inn, klokkeslettet vi satte står', [await synk(), (await kal()).tittel, (await kal()).tid], ['oppdatert-mote', 'Ny tittel i kalenderen', '12:30']);
        K.tid = '14:00';
        sjekk('klokkeslettet endres i kalenderen: det kommer inn, og tittelen står', [await synk(), (await kal()).tid, (await kal()).tittel], ['oppdatert-mote', '14:00', 'Ny tittel i kalenderen']);
        await meetingsRepo.oppdaterDetaljer(T, kalMote, { dato: K.dato, tid: '15:00', tittel: 'Ny tittel i kalenderen', notat: '' });
        await pool.query('UPDATE meetings SET kalender_avlyst = TRUE WHERE id = ?', [kalMote]);
        sjekk('tilbake i kalenderen etter å ha vært borte: ikke lenger avlyst, og vår tid står', [await synk(), (await kal()).kalenderAvlyst, (await kal()).tid], ['oppdatert-mote', false, '15:00']);
        sjekk('en hendelse som ikke finnes her fra før, påvirker ikke andre møter', [await kalenderRepo.registrerForekomst(T, { ...K, nokkel: 'test-import-3' }), (await kal()).tid], ['nytt-forslag', '15:00']);
        // Møter fra før migrering 064: ingen vet hva kalenderen sa sist.
        await pool.query('UPDATE meetings SET kalender_dato = NULL, kalender_tid = NULL, kalender_tittel = NULL WHERE id = ?', [kalMote]);
        sjekk('møte uten «sist sett»: den første synken rører det ikke, selv om det er ulikt kalenderen', [await synk(), (await kal()).tid], ['uendret', '15:00']);
        const [[husket]] = await pool.query('SELECT kalender_dato, kalender_tid, kalender_tittel FROM meetings WHERE id = ?', [kalMote]);
        sjekk('...men husker hva kalenderen sa', [husket.kalender_dato, husket.kalender_tid, husket.kalender_tittel], ['2099-07-05', '14:00:00', 'Ny tittel i kalenderen']);
        K.tid = '16:00';
        sjekk('...og en endring i kalenderen etterpå kommer inn', [await synk(), (await kal()).tid], ['oppdatert-mote', '16:00']);
    }

    // ---------------------------------------------------------------
    overskrift('Egendomene: en organisasjon kan ikke registrere en annens vertsnavn');
    // ---------------------------------------------------------------
    // Funnet ved faktisk testing (se CHANGELOG): uten disse sjekkene kunne en
    // organisasjons admin registrere installasjonens EGET vertsnavn som «sitt»
    // egendomene, og fra da av gikk hele DEN organisasjonens ruter på det
    // navnet — master-panelet forsvant, og en helt annen organisasjon ble
    // kastet ut av sin egen innlogging på det domenet.
    {
        const { normaliserEgendomene } = tenantsRepo;
        sjekk('ekte domene, med https:// og en sti, normaliseres til bare domenet',
            normaliserEgendomene('HTTPS://Kirken-Din.NO/sti?x=1', new Set()), 'kirken-din.no');
        sjekk('en portspesifikasjon fjernes', normaliserEgendomene('kirken-din.no:8443', new Set()), 'kirken-din.no');
        sjekk('tomt felt betyr «fjern egendomenet», ikke en feil', normaliserEgendomene('', new Set()), '');
        sjekk('kun mellomrom er det samme som tomt', normaliserEgendomene('   ', new Set()), '');
        sjekk('to ord uten punktum er ikke et domene', normaliserEgendomene('to ord', new Set()), null);
        sjekk('en sti uten domene er ikke et domene', normaliserEgendomene('evil.com/sti', new Set()), 'evil.com');
        sjekk('en IPv4-adresse avvises alltid', normaliserEgendomene('127.0.0.1', new Set()), null);
        sjekk('en IPv6-adresse avvises alltid', normaliserEgendomene('::1', new Set()), null);
        sjekk('localhost avvises', normaliserEgendomene('localhost', new Set()), null);
        for (const suffiks of ['.local', '.localhost', '.test', '.invalid', '.example']) {
            sjekk(`RFC 2606-suffikset ${suffiks} avvises`, normaliserEgendomene('noe' + suffiks, new Set()), null);
        }
        sjekk('et altfor langt domene avvises', normaliserEgendomene('a'.repeat(300) + '.no', new Set()), null);
        sjekk('et gyldig domene som IKKE er i egneVerter, godtas',
            normaliserEgendomene('kirken-din.no', new Set(['teknikker.wlg.no'])), 'kirken-din.no');
        sjekk('DENNE INSTALLASJONENS eget vertsnavn avvises (selve hendelsen som skjedde)',
            normaliserEgendomene('teknikker.wlg.no', new Set(['teknikker.wlg.no'])), null);
        sjekk('samme sjekk er ikke store/små bokstaver-følsom',
            normaliserEgendomene('TEKNIKKER.WLG.NO', new Set(['teknikker.wlg.no'])), null);

        // ---------- settCustomDomain: samme vern på selve skrivingen ----------
        const O = await lagOrganisasjon('egendomene');
        sjekkSant('gyldig domene lagres', await tenantsRepo.settCustomDomain(O.tenantId, 'kirken-o.no', new Set()));
        sjekk('...og faktisk står lagret', (await tenantsRepo.hentTenantVedId(O.tenantId)).customDomain, 'kirken-o.no');
        sjekk('forsøk på installasjonens eget vertsnavn returnerer false (ikke en kastet feil)',
            await tenantsRepo.settCustomDomain(O.tenantId, 'teknikker.wlg.no', new Set(['teknikker.wlg.no'])), false);
        sjekk('...og det forrige, gyldige domenet står FORTSATT lagret (ikke overskrevet av forsøket)',
            (await tenantsRepo.hentTenantVedId(O.tenantId)).customDomain, 'kirken-o.no');
        sjekk('en IP-adresse avvises av settCustomDomain selv uten noen egneVerter oppgitt',
            await tenantsRepo.settCustomDomain(O.tenantId, '127.0.0.1', new Set()), false);

        // En annen organisasjon kan fortsatt hentes/logge inn på SITT eget
        // vertsnavn selv om A prøvde (og feilet) å ta et reservert navn.
        const P = await lagOrganisasjon('egendomeneandre');
        sjekkSant('en annen organisasjons egendomene kan fortsatt settes normalt',
            await tenantsRepo.settCustomDomain(P.tenantId, 'kirken-p.no', new Set()));
    }

    // ---------------------------------------------------------------
    overskrift('Sesjon-revalidering: rolle og status leses friskt, ikke fra kaken');
    // ---------------------------------------------------------------
    // `revaliderBruker` kalles av BÅDE kreverInnlogget og kreverRolle, FØR
    // resten av forespørselen behandles — se src/middleware/tenant.js. Uten
    // den ville en deaktivert, nedgradert eller slettet bruker beholdt den
    // gamle tilgangen i inntil 30 dager (sesjonskakens levetid), siden
    // `session.user.rolle` ellers bare er det som ble satt ved innlogging.
    {
        const R = await lagOrganisasjon('revalidering');
        const T = R.tenantId;
        await usersRepo.settStatus(T, R.brukere.a, 'active'); // opprettes «invited» — aktiver for testen

        const lagFalskReq = (userId, tenantId, rolle) => ({
            session: { user: { id: userId, tenantId: T, rolle, navn: 'Gammelt Navn', epost: 'gammel@e.no' } },
            tenant: { id: tenantId },
        });

        // ---------- Aktiv bruker: godkjennes, og sesjonen synkes mot databasen ----------
        const reqAktiv = lagFalskReq(R.brukere.a, T, 'member');
        sjekkSant('aktiv bruker revalideres til true', await revaliderBruker(reqAktiv));
        sjekk('...rollen synkes fra databasen (var «member» i kaken, er «member» i DB — uendret her)',
            reqAktiv.session.user.rolle, 'member');

        // ---------- Rollen endret i mellomtiden (admin nedgraderte/oppgraderte) ----------
        await usersRepo.oppdater(T, R.brukere.a, { navn: 'A A', epost: `a@${R.slug}.local`, telefon: '', notat: '', rolle: 'admin' });
        const reqGammelRolle = lagFalskReq(R.brukere.a, T, 'member'); // kaken sier fortsatt «member»
        sjekkSant('bruker som er FORFREMMET i DB revalideres fortsatt til true', await revaliderBruker(reqGammelRolle));
        sjekk('...og sesjonens rolle oppdateres til den NYE («admin»), ikke den kaken husket («member»)',
            reqGammelRolle.session.user.rolle, 'admin');
        sjekk('...navnet selvhelbreder også', reqGammelRolle.session.user.navn, 'A A');

        // ---------- Deaktivert ----------
        await usersRepo.settStatus(T, R.brukere.a, 'disabled');
        const reqDeaktivert = lagFalskReq(R.brukere.a, T, 'admin');
        sjekk('deaktivert bruker (fortsatt med gyldig, gammel kake) revalideres til false',
            await revaliderBruker(reqDeaktivert), false);

        // ---------- Reaktivert: fungerer igjen uten ny innlogging ----------
        await usersRepo.settStatus(T, R.brukere.a, 'active');
        sjekkSant('reaktivert bruker revalideres til true igjen', await revaliderBruker(lagFalskReq(R.brukere.a, T, 'admin')));

        // ---------- Slettet ----------
        await usersRepo.slett(T, R.brukere.a);
        const reqSlettet = lagFalskReq(R.brukere.a, T, 'admin');
        sjekk('slettet bruker (fortsatt med gyldig, gammel kake) revalideres til false',
            await revaliderBruker(reqSlettet), false);

        // ---------- Ingen bruker i sesjonen i det hele tatt ----------
        sjekk('ingen session.user gir false uten å kaste', await revaliderBruker({ session: {}, tenant: { id: T } }), false);

        // ---------- Isolasjon: en id som finnes, men i en ANNEN tenant ----------
        const S = await lagOrganisasjon('revalideringandre');
        await usersRepo.settStatus(S.tenantId, S.brukere.a, 'active');
        const reqFeilTenant = { session: { user: { id: S.brukere.a, tenantId: S.tenantId, rolle: 'admin', navn: 'X', epost: 'x@e.no' } }, tenant: { id: T } };
        sjekk('en aktiv bruker i EN ANNEN tenant revalideres til false når req.tenant peker på en tredje',
            await revaliderBruker(reqFeilTenant), false);
    }

    // ---------------------------------------------------------------
    overskrift('Varsler og e-post på mottakerens språk');
    // ---------------------------------------------------------------
    // Før 1.49 ble teksten lagret som ferdig norsk setning. Se src/varseltekst.js.
    {
        const { lagVarselTekst, medTekst } = require('../src/varseltekst');
        const { lagOversetter } = require('../src/i18n');
        const varsling = require('../src/varsling');
        const varslerRepo = require('../src/repos/varsler');
        const mailer = require('../src/mailer');
        const { paaminnelseFor } = require('../src/paaminnelser');
        const nb = lagOversetter('nb');
        const en = lagOversetter('en');
        const bemanning = { nokkel: 'varseltekst.bemanning', verdier: { rolle: 'Lyd', mote: { tittel: 'Gudstjeneste', dato: '2026-05-17' } } };

        sjekk('norsk tekst er nøyaktig den gamle setningen (gamle og nye varsler leses likt)',
            lagVarselTekst(bemanning, nb), 'Du er satt opp som Lyd på Gudstjeneste (Søndag 17. mai 2026).');
        sjekkSant('engelsk leser får engelsk — også datoen', /^You are scheduled as Lyd for Gudstjeneste \(Sunday, 17 May 2026\)\.$/.test(lagVarselTekst(bemanning, en)));
        sjekk('et gammelt varsel uten nøkkel vises med sin lagrede tekst', lagVarselTekst({ tekst: 'Gammel tekst' }, en), 'Gammel tekst');
        sjekk('en ukjent nøkkel (f.eks. etter nedgradering) viser lagret tekst, ikke nøkkelen',
            lagVarselTekst({ nokkel: 'varseltekst.finnesIkke', verdier: {}, tekst: 'Reserve' }, en), 'Reserve');
        sjekk('mangler rolle eller navn, står et ord på leserens språk',
            [lagVarselTekst({ nokkel: 'varseltekst.bemanning', verdier: { mote: { tittel: 'M', dato: '2026-05-17' } } }, en),
                lagVarselTekst({ nokkel: 'varseltekst.omtale', verdier: { mote: { tittel: 'M', dato: '2026-05-17' } } }, nb)].map((x) => x.split(' (')[0]),
            ['You are scheduled as participant for M', 'Noen nevnte deg i beskrivelsen på M']);
        sjekk('verdier brukerne har skrevet, fylles aldri inn på nytt ({mote} i et rollenavn står som det står)',
            lagVarselTekst({ nokkel: 'varseltekst.bemanning', verdier: { rolle: '{mote}', mote: { tittel: 'X', dato: '2026-05-17' } } }, nb),
            'Du er satt opp som {mote} på X (Søndag 17. mai 2026).');
        sjekk('verdier som JSON-tekst (slik de kommer fra databasen), og ødelagt JSON uten krasj',
            [lagVarselTekst({ nokkel: 'varseltekst.kalenderFlere', verdier: '{"n":3}' }, nb),
                lagVarselTekst({ nokkel: 'varseltekst.kalenderFlere', verdier: '{ødelagt', tekst: 'r' }, nb)],
            ['3 nye møter fra kalenderen venter på godkjenning.', '{n} nye møter fra kalenderen venter på godkjenning.']);

        // Hele veien: varsel opprettet → lagret som nøkkel → vist på hver sitt språk, push på mottakerens.
        const V = await lagOrganisasjon('varsel');
        await usersRepo.settSprak(V.tenantId, V.brukere.a, 'en');
        await varsling.varsleOmBemanning({ id: V.tenantId, basePath: '/t/x' }, { id: V.moteId, tittel: 'Gudstjeneste', dato: '2026-05-17' },
            V.brukere.admin, [], [{ roleId: V.rolleId, userId: V.brukere.a }, { roleId: V.rolleId, userId: V.brukere.b }],
            [{ id: V.rolleId, navn: 'Lyd' }]);
        const [[rad]] = await pool.query('SELECT * FROM varsler WHERE tenant_id = ? AND user_id = ?', [V.tenantId, V.brukere.a]);
        sjekk('varselet lagres som nøkkel og verdier, med norsk tekst som reserve',
            [rad.nokkel, JSON.parse(rad.verdier).rolle, rad.tekst], ['varseltekst.bemanning', 'Lyd', 'Du er satt opp som Lyd på Gudstjeneste (Søndag 17. mai 2026).']);
        sjekk('bjella viser det på leserens språk', medTekst([rad], en)[0].tekst.startsWith('You are scheduled as Lyd'), true);
        sjekk('push går på MOTTAKERENS språk (engelsk for a, norsk for b som ikke har valgt)',
            [(await varslerRepo.pushTekst(V.tenantId, V.brukere.a, rad)).split(' ')[0], (await varslerRepo.pushTekst(V.tenantId, V.brukere.b, rad)).split(' ')[0]],
            ['You', 'Du']);
        await varsling.varsleOmKalenderforslag({ id: V.tenantId, basePath: '/t/x' }, [V.brukere.c], 2);
        await varsling.varsleOmKalenderforslag({ id: V.tenantId, basePath: '/t/x' }, [V.brukere.c], 2);
        const [[{ n: kalender }]] = await pool.query("SELECT COUNT(*) AS n FROM varsler WHERE user_id = ? AND type = 'kalender-forslag'", [V.brukere.c]);
        sjekk('samme kalenderforslag to runder på rad gir fortsatt ett varsel', Number(kalender), 1);
        await pool.query("INSERT INTO varsler (tenant_id, user_id, type, tekst) VALUES (?, ?, 'kalender-forslag', ?)",
            [V.tenantId, V.brukere.b, '4 nye møter fra kalenderen venter på godkjenning.']);
        await varsling.varsleOmKalenderforslag({ id: V.tenantId, basePath: '/t/x' }, [V.brukere.b], 4);
        const [[{ n: gammelNy }]] = await pool.query("SELECT COUNT(*) AS n FROM varsler WHERE user_id = ? AND type = 'kalender-forslag'", [V.brukere.b]);
        sjekk('...også mot et varsel fra FØR oppgraderingen (samme norske tekst)', Number(gammelNy), 1);

        // Et trykk på push-varselet (v1.96.1) åpner /varsler/<id>, som merker det lest og sender videre til saken. Før
        // åpnet det saken direkte, og varselet ble stående ulest i bjella.
        sjekk('push-lenka går gjennom varselet, med organisasjonens del av adressen, også på et eget domene og uten lenke',
            [varslerRepo.pushLenke('/t/kirken/mote/4#chat', 12), varslerRepo.pushLenke('/mote/4', 12), varslerRepo.pushLenke(null, 12), varslerRepo.pushLenke('/t/kirken/mote/4', undefined)],
            ['/t/kirken/varsler/12', '/varsler/12', '/', '/t/kirken/mote/4']);
        {
            // Push er ikke satt opp i testene: erPaa og send byttes ut her og settes tilbake.
            const push = require('../src/push');
            const [ekteErPaa, ekteSend] = [push.erPaa, push.send];
            const sendt = [];
            push.erPaa = () => true;
            push.send = async (tenantId, ider, innhold) => {
                sendt.push({ tenantId, ider, ...innhold });
                return { sendt: 1, fjernet: 0 };
            };
            try {
                await varslerRepo.opprett(V.tenantId, { userId: V.brukere.admin, type: 'test', tekst: 'Prøve', lenke: '/t/x/mote/5#chat' });
                for (let i = 0; i < 100 && sendt.length === 0; i++) await new Promise((ok) => setTimeout(ok, 20));
                const [[ny]] = await pool.query('SELECT id FROM varsler WHERE tenant_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1', [V.tenantId, V.brukere.admin]);
                const p = sendt[0] || {};
                sjekk('push-varselet åpner /varsler/<id> for akkurat dette varselet, og saken følger med (telefonen samler på den)',
                    [p.lenke, p.sak, p.ider, p.merke >= 1], [`/t/x/varsler/${ny.id}`, '/t/x/mote/5#chat', [V.brukere.admin], true]);
            } finally {
                push.erPaa = ekteErPaa;
                push.send = ekteSend;
            }
        }

        // E-post
        const tenant = { settings: { siteNavn: 'Kirke <b>&</b> Co' } };
        const inv = mailer.lagEpost('invitasjon', tenant, { mottakerNavn: 'Kari', lenke: 'https://k.no/i/1', t: en });
        sjekk('invitasjonen på avsenderens språk, med «gyldig i 7 dager»',
            [inv.subject, /Hi Kari!/.test(inv.text), /valid for 7 days/.test(inv.html)], ['You are invited to Kirke <b>&</b> Co', true, true]);
        sjekk('...og organisasjonsnavnet escapes i HTML-en', [inv.html.includes('<b>&</b>'), inv.html.includes('<strong>Kirke &lt;b&gt;&amp;&lt;/b&gt; Co</strong>')], [false, true]);
        const selv = mailer.lagEpost('passord', tenant, { mottakerNavn: 'Kari', lenke: 'x', selv: true });
        const admin = mailer.lagEpost('passord', tenant, { mottakerNavn: 'Kari', lenke: 'x' });
        sjekk('«Glemt passord» sier ikke «en administrator» — det gjør bare den admin sender',
            [/administrator/.test(selv.text), /Du \(eller noen/.test(selv.text), /En administrator/.test(admin.text)], [false, true, true]);
        const p = paaminnelseFor({ epost: 'a@b', navn: 'Kari', tittel: '', dato: '2026-05-17', tid: '11:00:00', roller: ['Lyd', 'Vert'], meeting_id: 5, sprak: 'en' },
            { basePath: '/t/x' }, 'https://k.no');
        const pa = mailer.lagEpost('paaminnelse', tenant, p);
        sjekk('påminnelsen på mottakerens språk — også dato og klokkeslett',
            [pa.subject, pa.text.split('\n')[2]],
            ['Reminder: you are scheduled for Sunday, 17 May 2026', 'You are scheduled as Lyd, Vert for the service, Sunday, 17 May 2026 at 11:00.']);
        sjekk('...uten «gyldig i 7 dager» (lenken til møtet utløper ikke)', /7 days|7 dager/.test(pa.html + pa.text), false);
        sjekk('uten språk: norsk', mailer.lagEpost('test', tenant, {}).subject, 'Test-e-post fra Kirke <b>&</b> Co');
    }

    // ---------------------------------------------------------------
    overskrift('Søk: tolkning, treff og organisasjonsgrensen');
    // ---------------------------------------------------------------
    {
        const sok = require('../src/sok');
        const sokRepo = require('../src/repos/sok');
        const sangerRepo = require('../src/repos/sanger');

        // ---------- Tolkningen (ren logikk) ----------
        sjekk('ord og dato skilles: «dåp mai 2026», «17. mai», «17.05.26», «2026-05-17»',
            ['dåp mai 2026', '17. mai', '17.05.26', '2026-05-17'].map((q) => sok.tolkSok(q, 'nb')),
            [{ ord: ['dåp'], dato: { maaned: 5, aar: 2026 } }, { ord: [], dato: { dag: 17, maaned: 5 } },
                { ord: [], dato: { dag: 17, maaned: 5, aar: 2026 } }, { ord: [], dato: { aar: 2026, maaned: 5, dag: 17 } }]);
        sjekk('«jul» er et ord, ikke juli (bare fulle månedsnavn)', sok.tolkSok('jul', 'nb'), { ord: ['jul'], dato: null });
        sjekk('månedsnavn på brukerens språk, og alltid på norsk og engelsk',
            [sok.tolkSok('März', 'de').dato, sok.tolkSok('mars', 'de').dato, sok.tolkSok('march', 'de').dato], [{ maaned: 3 }, { maaned: 3 }, { maaned: 3 }]);
        sjekk('én bokstav er ikke et søk', sok.tolkSok('x', 'nb'), { ord: [], dato: null });
        sjekk('% og _ er vanlige tegn i LIKE, ikke jokertegn', sok.likeMonster('100% a_b'), '%100\\% a\\_b%');
        sjekk('treffene merkes, og teksten escapes bit for bit (ingen tag slipper gjennom)',
            sok.markerTreff('<script>x</script> Dåp', ['dåp']), '&lt;script&gt;x&lt;/script&gt; <mark>Dåp</mark>');
        sjekk('et ord kan ikke treffe midt i en HTML-entitet', sok.markerTreff('a & b', ['amp']), 'a &amp; b');
        const lang = 'x '.repeat(100) + 'her er dåp ' + 'y '.repeat(100);
        sjekkSant('utdrag av en lang tekst viser treffet', /….*dåp.*…/.test(sok.utdrag(lang, ['dåp'])));

        // ---------- Spørringene ----------
        const S = await lagOrganisasjon('sok');
        const U = await lagOrganisasjon('sok2');
        const T = S.tenantId;
        const IDAG = '2030-06-01';
        const moteMed = async (tenantId, dato, tittel, notat = '') => meetingsRepo.opprett(tenantId, { dato, tid: '11:00', tittel, notat });
        const daap = await moteMed(T, '2030-03-08', 'Gudstjeneste med dåp', 'To barn døpes');
        const mai25 = await moteMed(T, '2029-05-17', 'Nasjonaldag');
        const mai26 = await moteMed(T, '2030-05-17', 'Nasjonaldag');
        const kommende = await moteMed(T, '2030-12-24', 'Julaften', 'Barnekor');
        const juledag = await moteMed(T, '2030-12-25', 'Juledag');
        const mai1 = await moteMed(T, '2030-05-01', 'Dugnad');
        const prosent = await moteMed(T, '2030-01-10', 'Gi 100% i dag');
        const ikkeProsent = await moteMed(T, '2030-01-11', 'Gi 1000 i dag');
        const sang = await sangerRepo.opprett(T, { tittel: 'Amazing Grace', artist: 'John Newton', chordproTekst: '[G]Amazing grace, how [C]sweet the sound' }, null);
        const arkivert = await sangerRepo.opprett(T, { tittel: 'Gammel grace-sang' }, null);
        await sangerRepo.settArkivert(T, arkivert, true);
        await meetingsRepo.leggTilPunkter(T, daap, [{ tittel: 'Amazing Grace', type: 'sang', sangId: sang }, { tittel: 'Dåpshandling', type: 'annet' }]);
        await usersRepo.settStatus(T, S.brukere.a, 'active');
        await pool.query("UPDATE users SET navn = 'Kari Nordmann' WHERE id = ?", [S.brukere.a]);
        await meetingsRepo.settTildelinger(T, daap, [{ roleId: S.rolleId, userId: S.brukere.a }]);
        await meetingsRepo.settTildelinger(T, kommende, [{ roleId: S.rolleId, userId: S.brukere.a }]);
        await moteMed(U.tenantId, '2030-03-08', 'Hemmelig dåp i en annen menighet');
        await sangerRepo.opprett(U.tenantId, { tittel: 'Amazing Grace (annen menighet)' }, null);

        const ider = async (q, retning = 'tidligere') => (await sokRepo.moter(T, sok.tolkSok(q, 'nb'), { idag: IDAG, retning })).map((m) => m.id);
        sjekk('treff i tittel og beskrivelse — men aldri i en annen organisasjon', [await ider('dåp'), await ider('døpes')], [[daap], [daap]]);
        sjekk('treff i møteplanen, på sangens tittel og på den som er satt opp', [await ider('dåpshandling'), await ider('grace'), await ider('kari')], [[daap], [daap], [daap]]);
        sjekk('treff på rollen (bemanningsrollen «Lyd»)', await ider('lyd'), [daap]);
        sjekk('alle ordene må treffe (hvert ord i samme møte)', [await ider('dåp barnekor'), await ider('dåp finnesikke'), await ider('dåp barn')], [[], [], [daap]]);
        sjekk('...hvert sitt sted: «dåp» i tittelen og «kari» i bemanningen', await ider('dåp kari'), [daap]);
        sjekk('«dap» uten å finner «dåp» (databasens sammenligning)', await ider('dap'), [daap]);
        sjekk('100% betyr 100%, ikke «100 og hva som helst»', await ider('100%'), [prosent]);
        sjekk('datoer: «17. mai» alle år, «mai 2030» ett år, «2029» et helt år',
            [await ider('17. mai'), await ider('mai 2030'), await ider('2029')], [[mai26, mai25], [mai26, mai1], [mai25]]);
        sjekk('kommende nærmest først, tidligere nyest først', [await ider('jul', 'kommende'), await ider('gi', 'tidligere')], [[kommende, juledag], [ikkeProsent, prosent]]);
        const flere = await sokRepo.moter(T, sok.tolkSok('i', 'nb'), { idag: IDAG, retning: 'tidligere', grense: 1 });
        sjekk('en tom tolkning søker ikke', flere, []);
        const toGrense = await sokRepo.moter(T, sok.tolkSok('gi dag', 'nb'), { idag: IDAG, retning: 'tidligere', grense: 1 });
        sjekk('grensen + 1 rad hentes, så siden vet at det finnes flere', toGrense.length, 2);
        const m = (await sokRepo.moter(T, sok.tolkSok('dåp', 'nb'), { idag: IDAG, retning: 'tidligere' }))[0];
        sjekk('møtet kommer med møteplan og bemanning, til visning av hvor det traff', [m.punkter, m.bemanning], [['Amazing Grace', 'Dåpshandling'], ['Lyd: Kari Nordmann']]);

        const personer = async (q) => sokRepo.personer(T, sok.tolkSok(q, 'nb').ord, { idag: IDAG });
        const kari = await personer('kari nord');
        sjekk('personer på navn, med neste vakter (bare kommende)', [kari.map((p) => p.navn), kari[0].vakter.map((v) => v.mote_id)], [['Kari Nordmann'], [kommende]]);
        sjekk('aldri på e-post (et medlem skal ikke kunne sjekke om en adresse finnes)', (await personer(`a@${S.slug}.local`)).length, 0);
        // FØR deaktiveringen under — ellers er Kari borte uansett, og sjekken beviser ingenting.
        sjekk('personer i en annen organisasjon vises ikke', (await sokRepo.personer(U.tenantId, ['kari'], { idag: IDAG })).length, 0);
        await usersRepo.settStatus(T, S.brukere.a, 'disabled');
        sjekk('deaktiverte personer vises ikke', (await personer('kari')).length, 0);

        const sanger = async (q) => sokRepo.sanger(T, sok.tolkSok(q, 'nb').ord, { idag: IDAG });
        const grace = await sanger('grace');
        sjekk('sanger: tittel, men ikke arkiverte og ikke andre organisasjoners', grace.map((x) => x.tittel), ['Amazing Grace']);
        sjekk('...med når den sist ble brukt', [grace[0].sist_mote_id, grace[0].sist_brukt], [daap, '2030-03-08']);
        sjekk('treff i sangteksten', (await sanger('how sweet')).map((x) => x.tittel), ['Amazing Grace']);
    }

    // ---------------------------------------------------------------
    overskrift('Feillogg: vasket, gruppert, med sted, og aldri selv en feil');
    // ---------------------------------------------------------------
    // Før 1.47 havnet uventede feil bare i serverloggen. Se src/feillogg.js.
    {
        const path = require('path');
        const feillogg = require('../src/feillogg');
        const feilloggRepo = require('../src/repos/feillogg');
        const merke = `zz-test-feil-${Date.now()}`;
        const radFor = async (tekst) => (await pool.query('SELECT * FROM feillogg WHERE melding LIKE ?', [`%${tekst}%`]))[0];
        const original = console.error;
        const stille = () => {};

        sjekk('e-postadresser og nøkler vaskes bort',
            feillogg.vask('Duplicate entry kari.nordmann@kirken.no for SuXhui58Y8ybBqsK88_O7uVb2oT6VIbe og 0123456789abcdef0123456789abcdef'),
            'Duplicate entry <e-post> for <nøkkel> og <nøkkel>');
        sjekk('vanlige ord, stier og lange navn med tall står urørt',
            feillogg.vask('teknikerkalender-prosjekt/src/routes/mote.js:12:5 /t/familiegudstjeneste-2026-10/'),
            'teknikerkalender-prosjekt/src/routes/mote.js:12:5 /t/familiegudstjeneste-2026-10/');
        sjekk('stien lagres uten spørreparametre (kalenderlenkens ?k=)', feillogg.renSti('/t/kirke/feed.ics?k=hemmelig123&type=alle#x'), '/t/kirke/feed.ics');
        sjekk('samme feil med ulike tall er samme feil, ulik kilde er ulik',
            [feillogg.fingeravtrykk('logget', 'Vedlegg 12 mangler', null) === feillogg.fingeravtrykk('logget', 'Vedlegg 13 mangler', null),
                feillogg.fingeravtrykk('logget', 'X', null) === feillogg.fingeravtrykk('feilside', 'X', null)], [true, false]);

        const e1 = new Error(`${merke} A kari@kirken.no`);
        feillogg.registrer({ kilde: 'logget', feil: e1 });
        feillogg.registrer({ kilde: 'logget', feil: e1 });
        feillogg.registrer({ kilde: 'logget', tekst: `${merke} B` });
        await feillogg.tomNaa();
        const a = await radFor(`${merke} A`);
        sjekk('samme feil to ganger = én rad med antall 2', [a.length, a[0] && a[0].antall], [1, 2]);
        sjekk('meldingen er vasket før lagring, og stacken har ingen full sti',
            [a[0].melding.includes('kari@'), a[0].stack.includes(path.join(__dirname, '..'))], [false, false]);
        sjekk('en annen feil får sin egen rad', (await radFor(`${merke} B`)).length, 1);
        sjekk('en ny feil venter på ett varsel for begge forekomstene', a[0].antall - a[0].varsel_fra_antall, 2);
        await feilloggRepo.markerVarslet(a);
        feillogg.registrer({ kilde: 'logget', feil: e1 });
        await feillogg.tomNaa();
        const varslet = (await radFor(`${merke} A`))[0];
        sjekk('en ny forekomst av en åpen, varslet feil legges ikke i kø igjen', [varslet.antall, varslet.varsel_fra_antall], [3, null]);

        const falskReq = { method: 'POST', originalUrl: '/t/zz-test-x/mote/5/rediger?k=SuXhui58Y8ybBqsK88_O7uVb2oT6VIbe', tenant: { id: A.tenantId } };
        await new Promise((ferdig) => feillogg.mellomvare(falskReq, {}, () => setTimeout(() => { feillogg.registrer({ tekst: `${merke} D` }); ferdig(); }, 5)));
        feillogg.registrer({ tekst: `${merke} U` }); // utenfor enhver forespørsel
        await feillogg.tomNaa();
        const d = (await radFor(`${merke} D`))[0];
        sjekk('forespørselen feilen skjedde under huskes — også etter en venting',
            [d.metode, d.sti, d.siste_tenant_id], ['POST', '/t/zz-test-x/mote/5/rediger', A.tenantId]);
        sjekk('...og en feil utenfor en forespørsel har ingen', [(await radFor(`${merke} U`))[0].sti, (await radFor(`${merke} U`))[0].siste_tenant_id], [null, null]);

        await feilloggRepo.markerLost(a[0].id);
        sjekk('markert som løst', (await radFor(`${merke} A`))[0].lost_tid !== null, true);
        feillogg.registrer({ kilde: 'logget', feil: e1 });
        await feillogg.tomNaa();
        const a2 = (await radFor(`${merke} A`))[0];
        sjekk('skjer den igjen, er den tilbake på lista og bare den nye forekomsten telles i varselet',
            [a2.lost_tid, a2.antall, a2.varsel_fra_antall], [null, 4, 3]);
        await feilloggRepo.markerVarslet(a);
        sjekk('et varsel som ble sendt før gjenåpning, fjerner ikke den nye feilen fra køen',
            (await radFor(`${merke} A`))[0].varsel_fra_antall, 3);

        console.error = stille;
        try {
            feillogg.installer();
            console.error(`${merke} E`, new Error('indre feil'));
            feillogg.utenOpptak(() => console.error(`${merke} F`));
            await feillogg.utenOpptak(async () => {
                await Promise.resolve();
                console.error(`${merke} G`);
            });
            await feillogg.tomNaa();
        } finally {
            console.error = original;
        }
        const e = (await radFor(`${merke} E`))[0];
        sjekk('console.error hvor som helst havner i loggen, med feilens stack',
            [!!e, e && e.melding, e && /indre feil/.test(e.stack || '')], [true, `${merke} E indre feil`, true]);
        sjekk('...men ikke det som alt er registrert (utenOpptak)', (await radFor(`${merke} F`)).length, 0);
        sjekk('utenOpptak holder også etter await, så et mislykket e-postvarsel ikke utløser et nytt', (await radFor(`${merke} G`)).length, 0);

        let kastet = false;
        try { feillogg.registrer({ feil: { get message() { throw new Error('x'); } } }); } catch { kastet = true; }
        sjekk('registrer kaster aldri, uansett hva den får', kastet, false);

        // Databasen svarer ikke (1.109.1): feilene står igjen i minnet og skrives når den svarer, med tidene de skjedde. Før
        // ble de kastet, så et brudd på mer enn 5 s (en omstart av serveren) aldri kom med i feilloggen.
        {
            const ekteLagre = feilloggRepo.lagre;
            const ekteNaa = Date.now;
            const forSiden = (sek, fn) => {
                Date.now = () => ekteNaa() - sek * 1000;
                try { fn(); } finally { Date.now = ekteNaa; }
            };
            const sekSiden = async (tekst, kolonne) => {
                const [[rad]] = await pool.query(`SELECT TIMESTAMPDIFF(SECOND, ${kolonne}, NOW()) AS s FROM feillogg WHERE melding LIKE ?`, [`%${tekst}%`]);
                return rad ? Number(rad.s) : 'ingen rad';
            };
            const iMinnet = (tekst) => [...feillogg._ventende().values()].filter((r) => r.melding === tekst).map((r) => r.antall);
            const forsok = [];
            let underLagring = null;
            feilloggRepo.lagre = async (rad) => {
                forsok.push(rad.melding);
                if (underLagring) {
                    const fn = underLagring;
                    underLagring = null;
                    fn();
                }
                throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306'), { code: 'ECONNREFUSED' });
            };
            try {
                forSiden(120, () => feillogg.registrer({ tekst: `${merke} Venter-a` }));
                forSiden(90, () => feillogg.registrer({ tekst: `${merke} Venter-b` }));
                forSiden(60, () => feillogg.registrer({ tekst: `${merke} Venter-a` }));
                await feillogg.tomNaa();
                sjekk('databasen svarer ikke: ingenting lagres, og feilene står igjen i minnet',
                    [(await radFor(`${merke} Venter-a`)).length, iMinnet(`${merke} Venter-a`), iMinnet(`${merke} Venter-b`)], [0, [2], [1]]);
                feillogg.registrer({ tekst: `${merke} Venter-a` });
                feillogg.registrer({ tekst: `${merke} Venter-b` });
                // Feil som kommer mens feilloggen prøver å skrive, legges sammen med det som står igjen.
                underLagring = () => {
                    feillogg.registrer({ tekst: `${merke} Venter-a` });
                    feillogg.registrer({ tekst: `${merke} Venter-c` });
                };
                forsok.length = 0;
                await feillogg.tomNaa();
                sjekk('...en runde stopper ved første feil i stedet for å prøve hver feil mot en database som ikke svarer, og det som kom imens, er med',
                    [forsok.length, iMinnet(`${merke} Venter-a`), iMinnet(`${merke} Venter-b`), iMinnet(`${merke} Venter-c`)], [1, [4], [2], [1]]);
                // En runde der ingenting nytt kommer: feilloggen må selv sette opp neste forsøk (det over gjorde registrer).
                await feillogg.tomNaa();
            } finally {
                feilloggRepo.lagre = ekteLagre;
            }
            // Ingen tomNaa() her: feilloggen skal prøve igjen av seg selv. Venter-c skrives sist.
            const start = ekteNaa();
            while (ekteNaa() - start < 15000 && (await radFor(`${merke} Venter-c`)).length === 0) await new Promise((r) => setTimeout(r, 200));
            const h = (await radFor(`${merke} Venter-a`))[0];
            sjekk('databasen svarer igjen: feilloggen prøver på nytt av seg selv og skriver alt, med riktig antall',
                [h && h.antall, ((await radFor(`${merke} Venter-b`))[0] || {}).antall, (await radFor(`${merke} Venter-c`)).length], [4, 2, 1]);
            const forst = await sekSiden(`${merke} Venter-a`, 'forste_gang');
            const sist = await sekSiden(`${merke} Venter-a`, 'sist_sett');
            const sistB = await sekSiden(`${merke} Venter-b`, 'sist_sett');
            sjekk('...med tidene feilen skjedde (først for 2 min siden, sist nå), ikke tiden den ble skrevet',
                [forst >= 115 && forst <= 135 || forst, sist >= 0 && sist <= 10 || sist, sistB >= 0 && sistB <= 10 || sistB], [true, true, true]);
            forSiden(600, () => feillogg.registrer({ tekst: `${merke} Venter-a` }));
            await feillogg.tomNaa();
            const sist2 = await sekSiden(`${merke} Venter-a`, 'sist_sett');
            sjekk('...og en eldre forekomst som skrives senere (en annen prosess), flytter ikke «sist sett» bakover',
                [((await radFor(`${merke} Venter-a`))[0] || {}).antall, sist2 >= 0 && sist2 <= 15 || sist2], [5, true]);

            // En feil som gjelder én rad (ikke at databasen er borte), stenger ikke for de andre: den raden droppes som før.
            feilloggRepo.lagre = async (rad) => {
                if (rad.melding === `${merke} Rad-a`) throw Object.assign(new Error('Data too long'), { code: 'ER_DATA_TOO_LONG' });
                return ekteLagre(rad);
            };
            try {
                feillogg.registrer({ tekst: `${merke} Rad-a` });
                feillogg.registrer({ tekst: `${merke} Rad-b` });
                await feillogg.tomNaa();
            } finally {
                feilloggRepo.lagre = ekteLagre;
            }
            sjekk('en feil som gjelder én rad (ikke at databasen er borte), droppes, og de andre skrives',
                [(await radFor(`${merke} Rad-a`)).length, (await radFor(`${merke} Rad-b`)).length, iMinnet(`${merke} Rad-a`)], [0, 1, []]);
        }

        // Feilsiden (1.51): en ekte Express-app med de ekte malene og den ekte
        // feilbehandleren, så det som prøves er siden brukeren faktisk får. Ren
        // http (ikke fetch), så skriptet fortsatt kjører på Node 17.
        const express = require('express');
        const { lagOversetter } = require('../src/i18n');
        const { visFeil } = require('../src/feilside');
        const app = express();
        // Komprimering som i server.js: med den var en feil fra en async rute et brutt svar fra 1.73 til 1.87.
        app.use(require('compression')());
        app.set('view engine', 'ejs');
        app.set('views', path.join(__dirname, '..', 'views'));
        app.locals.appVersjon = 'test';
        app.locals.jsonForScript = require('../src/helpers').jsonForScript;
        app.locals.eiendel = require('../src/eiendeler').eiendel;
        app.use((req, res, next) => { res.locals.t = lagOversetter(req.query.sprak); res.locals.session = {}; next(); });
        app.get('/kast', () => { throw new Error(`${merke} G`); });
        // Slik rutene i appen er laget: lagRouter og async. Feilen kommer etter en await, som en SQL-feil gjør.
        const { lagRouter } = require('../src/ruter');
        const ruter = lagRouter();
        const etterVent = () => new Promise((r) => setImmediate(r));
        ruter.use('/mellom', async () => { await etterVent(); throw new Error(`${merke} I`); });
        ruter.get('/async', async () => { await etterVent(); throw new Error(`${merke} H`); });
        ruter.get('/synk', () => { throw new Error(`${merke} J`); });
        ruter.get('/ok', async (req, res) => { await etterVent(); res.send('fint'); });
        app.use('/r', ruter);
        // Teller hvor mange ganger en feil når helt fram til den siste feilbehandleren.
        let antallFeilkall = 0;
        app.use((feil, req, res, next) => { antallFeilkall++; next(feil); });
        app.post('/json', express.json(), (req, res) => res.json({}));
        app.get('/vedlegg', (req, res) => {
            res.set('Content-Disposition', 'attachment; filename="noter.pdf"');
            visFeil(res, 404, 'feilside.fil');
        });
        // En tenant uten settings får head-partialen til å kaste: feilsiden selv feiler.
        app.get('/odelagt', (req, res) => { res.locals.tenant = {}; visFeil(res, 403); });
        app.use(feillogg.feilbehandler);
        const tjener = app.listen(0, '127.0.0.1');
        await new Promise((r) => tjener.once('listening', r));
        const hent = (sti, valg = {}) => new Promise((ok, avvis) => {
            const foresporsel = require('http').request(`http://127.0.0.1:${tjener.address().port}${sti}`,
                { method: valg.method || 'GET', headers: valg.headers || {} }, (r) => {
                    let tekst = '';
                    const pakket = r.headers['content-encoding'] === 'gzip';
                    const strom = pakket ? r.pipe(require('zlib').createGunzip()) : r;
                    strom.setEncoding('utf8');
                    strom.on('data', (d) => { tekst += d; });
                    strom.on('error', avvis);
                    r.on('aborted', () => avvis(new Error('svaret ble brutt')));
                    strom.on('end', () => ok({ status: r.statusCode, type: r.headers['content-type'] || '', disp: r.headers['content-disposition'], tekst, pakket }));
                });
            foresporsel.on('error', avvis);
            // Et svar som aldri kommer (feilen ble ikke sendt videre), skal gi en rød sjekk, ikke en pakke som henger.
            foresporsel.setTimeout(8000, () => foresporsel.destroy(new Error('ikke noe svar innen 8 s')));
            foresporsel.end(valg.body);
        });
        let s500, s500en, s400, sVedlegg, sOdelagt;
        const sAsync = {};
        console.error = stille;
        try {
            // Som en nettleser: den ber alltid om komprimering. Et brutt svar gir status 0 her.
            const somNettleser = (sti) => hent(sti, { headers: { 'Accept-Encoding': 'gzip' } }).catch((f) => ({ status: 0, tekst: f.message, pakket: false }));
            for (const sti of ['/r/async', '/r/mellom/x', '/r/synk', '/r/ok']) sAsync[sti] = await somNettleser(sti);
            sAsync.kall = antallFeilkall;
            s500 = await hent('/kast');
            s500en = await hent('/kast?sprak=en');
            s400 = await hent('/json?sprak=en', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
            sVedlegg = await hent('/vedlegg?sprak=en');
            sOdelagt = await hent('/odelagt?sprak=en');
            await feillogg.tomNaa();
        } finally {
            console.error = original;
            tjener.close();
        }
        const en = lagOversetter('en');
        sjekk('en feil i appen gir 500 og en feilside på brukerens språk, med <html lang>',
            [s500.status, /text\/html/.test(s500.type), s500.tekst.includes('<h1>Noe gikk galt</h1>'),
                s500en.tekst.includes('<h1>Something went wrong</h1>'), s500en.tekst.includes('<html lang="en">')],
            [500, true, true, true, true]);
        sjekk('...uten at brukeren ser feilens tekst, og registreres som feilside',
            [s500.tekst.includes(merke) || s500en.tekst.includes(merke), ((await radFor(`${merke} G`))[0] || {}).kilde, ((await radFor(`${merke} G`))[0] || {}).antall],
            [false, 'feilside', 2]);
        sjekk('en feil fra en async rute (slik rutene i appen er laget) gir hele feilsiden til en nettleser som ber om komprimering',
            [sAsync['/r/async'].status, sAsync['/r/async'].pakket, sAsync['/r/async'].tekst.includes('<h1>Noe gikk galt</h1>'), sAsync['/r/async'].tekst.includes('</html>')],
            [500, true, true, true]);
        sjekk('...også fra en async mellomvare og fra en rute som kaster med én gang, og en rute som virker, er urørt',
            [sAsync['/r/mellom/x'].status, sAsync['/r/mellom/x'].tekst.includes('<h1>Noe gikk galt</h1>'), sAsync['/r/synk'].status, sAsync['/r/ok'].status, sAsync['/r/ok'].tekst],
            [500, true, 500, 200, 'fint']);
        sjekk('...hver feil går til feilbehandleren én gang og står én gang i feilloggen (to ganger rev ned forbindelsen)',
            [sAsync.kall, ((await radFor(`${merke} H`))[0] || {}).antall, ((await radFor(`${merke} I`))[0] || {}).antall, (await radFor(`${merke} H`)).length],
            [3, 1, 1, 1]);
        sjekk('ugyldig JSON fra klienten gir 400 (ikke 500) på brukerens språk, og er ingen feil i appen',
            [s400.status, s400.tekst.includes(en('feilside.ugyldigTittel'))], [400, true]);
        sjekk('en manglende vedleggsfil gir en feilside, ikke en nedlasting med vedleggets navn',
            [sVedlegg.status, sVedlegg.disp, /text\/html/.test(sVedlegg.type), sVedlegg.tekst.includes(en('feilside.fil'))],
            [404, undefined, true, true]);
        sjekk('feiler selve feilsiden, kommer teksten fram likevel (ren tekst, samme status, ingen ny 500)',
            [sOdelagt.status, /text\/plain/.test(sOdelagt.type), sOdelagt.tekst], [403, true, en('feilside.ingenTilgang')]);
        const sperre = require('../src/innloggingssperre');
        sjekk('sperremeldingene ved innlogging følger språket (før 1.51 alltid norsk)',
            [sperre.sperremelding({ laast_ute_til: new Date(Date.now() + 5 * 60000) }, en), sperre.deaktivertMelding(en)],
            ['Too many failed attempts. Try again in 5 min.', en('innlogging.laast')]);

        // Stoppes prosessen, skrives det som venter først. En ekte prosess, som
        // logger en feil og får SIGTERM før 60-sekunders-timeren rekker å gå.
        {
            const { spawn } = require('child_process');
            const barn = spawn(process.execPath, ['-e', `
                const f = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'feillogg.js'))});
                console.error = () => {};
                f.installer();
                console.error(${JSON.stringify(merke + ' S')});
                process.send('klar');
                setInterval(() => {}, 1000);`], {
                env: Object.assign({}, process.env, { FEILLOGG_FLUSH_MS: '60000' }), stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
            });
            await new Promise((r) => barn.once('message', r));
            const kode = await new Promise((r) => { barn.once('exit', r); barn.kill('SIGTERM'); });
            sjekk('stoppes prosessen (SIGTERM), skrives ventende feil før den avslutter', [kode, (await radFor(`${merke} S`)).length], [0, 1]);
        }

        await pool.query('UPDATE feillogg SET sist_sett = NOW() - INTERVAL 100 DAY WHERE melding LIKE ?', [`%${merke} B%`]);
        await feilloggRepo.rydd({ dager: 90, maksRader: 1e9 });
        sjekk('en feil som ikke er sett på 90 dager, slettes', [(await radFor(`${merke} B`)).length, (await radFor(`${merke} A`)).length], [0, 1]);
    }

    // ---------------------------------------------------------------
    overskrift('Sesjon-revalidering: master-admin');
    // ---------------------------------------------------------------
    // Samme hull som 1.43.2 tettet for vanlige brukere: en fjernet master-admin
    // beholdt tilgangen (til ALLE organisasjoner) så lenge kaken levde.
    {
        const [res] = await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)',
            [`${PREFIKS}master-${Date.now()}@system.local`, 'x', 'Testmaster']);
        const req = { session: { masterAdmin: { id: res.insertId, epost: 'gammel@e.no', navn: 'Gammelt navn' } } };
        sjekk('en eksisterende master-admin godtas', await revaliderMasterAdmin(req), true);
        sjekk('...og navnet i økten friskes opp fra databasen', req.session.masterAdmin.navn, 'Testmaster');
        await pool.query('DELETE FROM master_admins WHERE id = ?', [res.insertId]);
        sjekk('en fjernet master-admin avvises', await revaliderMasterAdmin(req), false);
        sjekk('...og master-admin-delen av økten fjernes', req.session.masterAdmin, null);
        sjekk('ingen id / ingen økt avvises', [await revaliderMasterAdmin({ session: { masterAdmin: {} } }), await revaliderMasterAdmin({ session: {} })], [false, false]);
    }

    // ---------------------------------------------------------------
    overskrift('Kalenderlenker: én per tjeneste, alltid https for en ekte vert');
    // ---------------------------------------------------------------
    // Forsiden hadde én webcal://-knapp som bare Apple Kalender forstår — på
    // Android, i Chrome og i appen skjedde det ingenting. Og på egendomener uten
    // X-Forwarded-Proto i nginx ble den kopierbare lenken http://. Se
    // kalenderLenker() i src/helpers.js.
    {
        const { kalenderLenker, erLokalVert, grunnUrlFraForesporsel } = require('../src/helpers');
        const sti = '/feed.ics?type=person&person=5&nokkel=a-b_c';
        const l = kalenderLenker('http://kirken-min.no', sti, 'Kirken min');
        sjekk('ekte vert over http oppgraderes til https (manglende X-Forwarded-Proto)',
            l.https, 'https://kirken-min.no' + sti);
        sjekk('ekte vert som allerede er https står urørt',
            kalenderLenker('https://kirken-min.no', sti, 'K').https, 'https://kirken-min.no' + sti);
        sjekk('Apple får webcal:// (det eneste den forstår som «abonner»)',
            l.apple, 'webcal://kirken-min.no' + sti);
        sjekk('Google får hele webcal-adressen kodet i cid — også & i nøkkelspørringen',
            l.google, 'https://calendar.google.com/calendar/render?cid=' + encodeURIComponent('webcal://kirken-min.no' + sti));
        sjekkSant('...så cid ikke deles opp ved &', !/cid=[^&]*&person/.test(l.google));
        sjekk('Outlook (jobb/skole) får https-adressen kodet i url',
            new URL(l.outlook365).searchParams.get('url'), 'https://kirken-min.no' + sti);
        sjekk('Outlook.com får samme https-adresse',
            new URL(l.outlookCom).searchParams.get('url'), 'https://kirken-min.no' + sti);
        sjekk('Outlook får kalendernavnet', new URL(l.outlookCom).searchParams.get('name'), 'Kirken min');
        sjekk('Outlook-lenkene går til riktige Microsoft-verter',
            [new URL(l.outlook365).host, new URL(l.outlookCom).host], ['outlook.office.com', 'outlook.live.com']);
        sjekk('lokal utvikling beholder http (localhost med port)',
            kalenderLenker('http://localhost:3000', '/t/x/feed.ics', 'K').https, 'http://localhost:3000/t/x/feed.ics');
        sjekk('lokale verter gjenkjennes', ['localhost', '127.0.0.1', '[::1]', 'noe.local', 'noe.test'].map(erLokalVert),
            [true, true, true, true, true]);
        sjekk('ekte verter gjenkjennes som offentlige', ['kirken-min.no', 'teknikker.wlg.no'].map(erLokalVert), [false, false]);

        const falskReq = (headere) => ({ headers: headere, protocol: 'http', get: (h) => (h === 'host' ? 'intern:3000' : undefined) });
        sjekk('X-Forwarded-Proto som liste (flere proxyer) — den første er klientens',
            grunnUrlFraForesporsel(falskReq({ 'x-forwarded-proto': 'https, http', 'x-forwarded-host': 'kirken-min.no' })), 'https://kirken-min.no');
        sjekk('uten X-Forwarded-* brukes Host og req.protocol som før',
            grunnUrlFraForesporsel(falskReq({})), 'http://intern:3000');
        // 1.46: egendomener fra aaPanel sender ikke X-Forwarded-Proto.
        const medVert = (headere, vert) => ({ headers: headere, protocol: 'http', get: (h) => (h === 'host' ? vert : undefined) });
        sjekk('ekte domene uten X-Forwarded-Proto og uten port → https (invitasjoner, passordlenker, SSO)',
            grunnUrlFraForesporsel(medVert({}, 'kirken-min.no')), 'https://kirken-min.no');
        sjekk('...men står det uttrykkelig http, respekteres det',
            grunnUrlFraForesporsel(medVert({ 'x-forwarded-proto': 'http' }, 'kirken-min.no')), 'http://kirken-min.no');
        sjekk('localhost, IP og vert:port (direkte mot Node) beholder http',
            ['localhost:3000', '127.0.0.1', 'server:3000', 'noe.test'].map((v) => grunnUrlFraForesporsel(medVert({}, v))),
            ['http://localhost:3000', 'http://127.0.0.1', 'http://server:3000', 'http://noe.test']);
    }

    // ---------------------------------------------------------------
    overskrift('E-post gjennom smtp2go: formatet, feilsvarene, demoene og grensene');
    // ---------------------------------------------------------------
    {
        const { config: appConfig } = require('../src/config');
        const smtp2go = require('../src/smtp2go');
        const mailer = require('../src/mailer');
        const kontaktskjema = require('../src/kontaktskjema');
        const paaminnelser = require('../src/paaminnelser');
        const NOKKEL = 'api-zz-hemmelig-nokkel';
        const OK = { status: 200, json: { data: { succeeded: 1, failed: 0, failures: [], email_id: 'x' } } };
        const opprinnelig = { ...appConfig.epost, baseUrl: appConfig.baseUrlOverride, til: appConfig.kontakt.til };
        const ekteFetch = global.fetch;
        const ekteFeil = console.error;
        const ekteVarsel = console.warn;
        const logget = [];
        let kall = [];
        let svar = OK;
        global.fetch = async (url, valg) => {
            kall.push({ url: String(url), valg, kropp: JSON.parse(valg.body) });
            if (svar instanceof Error) throw svar;
            return { ok: svar.status < 400, status: svar.status, json: async () => { if (svar.json === undefined) throw new Error('ikke JSON'); return svar.json; } };
        };
        console.error = (...a) => logget.push(a.join(' '));
        console.warn = () => {};
        const paa = () => Object.assign(appConfig.epost, { apiNokkel: NOKKEL, fra: 'post@showflow.test', apiUrl: 'https://stub.test/v3/email/send', perTime: 500 });
        const med = async (s, felter = { til: 'kari@x.no', emne: 'E', tekst: 'T' }) => { svar = s; kall = []; return smtp2go.send(felter); };
        try {
            Object.assign(appConfig.epost, { apiNokkel: '', fra: '' });
            sjekk('uten nøkkel: ingenting sendes', [await med(OK), kall.length, smtp2go.erPaa()], [{ sendt: false, grunn: 'av' }, 0, false]);
            Object.assign(appConfig.epost, { apiNokkel: NOKKEL, fra: '' });
            sjekk('uten avsender: ingenting sendes', [await med(OK), kall.length], [{ sendt: false, grunn: 'av' }, 0]);
            paa();

            svar = OK; kall = [];
            const sendt = await smtp2go.send({ fraNavn: 'Filadelfia Ålesund', til: 'kari@x.no', emne: 'Hei', tekst: 'Tekst', html: '<b>Hei</b>', svarTil: 'ola@y.no' });
            const k = kall[0];
            sjekk('riktig kall: adressen, metoden og nøkkelen i et hode, ikke i innholdet',
                [sendt, k.url, k.valg.method, k.valg.headers['X-Smtp2go-Api-Key'], k.valg.headers['Content-Type'], k.valg.body.includes(NOKKEL)],
                [{ sendt: true }, 'https://stub.test/v3/email/send', 'POST', NOKKEL, 'application/json', false]);
            sjekk('riktig innhold: navn og adresse, én mottaker, emne, begge deler av teksten og svar-til',
                k.kropp, { sender: '"Filadelfia Ålesund" <post@showflow.test>', to: ['kari@x.no'], subject: 'Hei', text_body: 'Tekst', html_body: '<b>Hei</b>', custom_headers: [{ header: 'Reply-To', value: 'ola@y.no' }] });
            await med(OK);
            sjekk('uten html og svar-til: feltene er ikke med', Object.keys(kall[0].kropp).sort(), ['sender', 'subject', 'text_body', 'to']);
            sjekk('kallet har en tidsfrist', kall[0].valg.signal instanceof AbortSignal, true);

            // Nøkkelen: API-et svarer 200 også når e-posten feiler.
            sjekk('svarer 200, men e-posten feilet: ikke sendt', await med({ status: 200, json: { data: { succeeded: 0, failed: 1, failures: ['bad'] } } }), { sendt: false, grunn: 'avvist' });
            sjekk('svarer 200 uten tall: ikke sendt', await med({ status: 200, json: { data: {} } }), { sendt: false, grunn: 'avvist' });
            sjekk('blandet svar (noe gikk, noe feilet): ikke sendt', await med({ status: 200, json: { data: { succeeded: 1, failed: 1 } } }), { sendt: false, grunn: 'avvist' });
            logget.length = 0;
            sjekk('400 med feilkode under data', await med({ status: 400, json: { data: { error_code: 'E_ApiResponseCodes.ENDPOINT_PERMISSION_DENIED', error: 'Nei' } } }), { sendt: false, grunn: 'avvist' });
            sjekk('...og koden står i feilloggen', logget.some((l) => l.includes('smtp2go 400') && l.includes('ENDPOINT_PERMISSION_DENIED')), true);
            sjekk('401 med feilkode på toppnivå', await med({ status: 401, json: { error_code: 'UNAUTHORIZED', error: 'Nei' } }), { sendt: false, grunn: 'avvist' });
            sjekk('429, for mange', await med({ status: 429, json: {} }), { sendt: false, grunn: 'avvist' });
            sjekk('500 uten JSON', await med({ status: 500 }), { sendt: false, grunn: 'avvist' });
            sjekk('får ikke kontakt: kaster ikke', await med(new Error('ECONNREFUSED')), { sendt: false, grunn: 'kontakt' });
            sjekk('nøkkelen står aldri i loggen', logget.some((l) => l.includes(NOKKEL)), false);

            // Det brukerne skriver inn.
            sjekk('avsendernavnet kan ikke endre formatet', [
                smtp2go.medNavn('Ond"\r\nBcc: x@y.no', 'f@x.no'), smtp2go.medNavn('A <b@c.no>', 'f@x.no'),
                smtp2go.medNavn('Kirken, Bergen', 'f@x.no'), smtp2go.medNavn('Æ Ø Å', 'f@x.no'), smtp2go.medNavn('  ', 'f@x.no'), smtp2go.medNavn(null, 'f@x.no'),
            ], ['"Ond Bcc: x@y.no" <f@x.no>', '"A b@c.no" <f@x.no>', '"Kirken, Bergen" <f@x.no>', '"Æ Ø Å" <f@x.no>', 'f@x.no', 'f@x.no']);
            sjekk('bare én enkelt adresse godtas', [
                'a@b.no', 'kåri@blåbær.no', 'a+b@c.no',
            ].map(smtp2go.gyldigMottaker), [true, true, true]);
            sjekk('...ikke lister, navn, linjeskift eller tull', [
                'a@b.no, c@d.no', 'a@b.no;c@d.no', 'Navn <a@b.no>', 'a@b.no\r\nBcc: c@d.no', 'a b@c.no', 'ingen-krøllalfa', '', null, undefined, 'a@b@c.no', `${'x'.repeat(250)}@b.no`,
            ].filter(smtp2go.gyldigMottaker), []);
            sjekk('en ugyldig adresse sendes ikke', [await med(OK, { til: 'a@b.no, c@d.no', emne: 'E', tekst: 'T' }), kall.length], [{ sendt: false, grunn: 'mottaker' }, 0]);
            svar = OK; kall = [];
            await smtp2go.send({ til: 'a@b.no', emne: 'E', tekst: 'T', svarTil: 'x@y.no\r\nBcc: z@y.no' });
            sjekk('et ugyldig svar-til droppes', kall[0].kropp.custom_headers, undefined);

            // Organisasjonens e-post.
            const org = (id, ekstra = {}) => ({ id, navn: 'Kirken AS', settings: { siteNavn: 'Kirken' }, ...ekstra });
            const felt = { til: 'kari@x.no', mottakerNavn: 'Kari', lenke: 'https://x/y' };
            kall = []; svar = OK;
            await mailer.sendInvitasjon(org('zz-a'), felt);
            sjekk('organisasjonens visningsnavn er avsendernavnet, og lenken står i e-posten',
                [kall[0].kropp.sender, kall[0].kropp.to, kall[0].kropp.text_body.includes('https://x/y'), kall[0].kropp.html_body.includes('https://x/y')],
                ['"Kirken" <post@showflow.test>', ['kari@x.no'], true, true]);
            kall = [];
            await mailer.sendInvitasjon(org('zz-b', { settings: { siteNavn: 'Showflow' } }), felt);
            sjekk('har den ikke eget visningsnavn: organisasjonens navn', kall[0].kropp.sender, '"Kirken AS" <post@showflow.test>');
            kall = [];
            const fraDemo = [
                await mailer.sendInvitasjon(org('zz-c', { demo: { minutterIgjen: 5 } }), felt),
                await mailer.sendPassordLenke(org('zz-c', { demo: { minutterIgjen: 5 } }), felt),
                await mailer.sendLagtTil(org('zz-c', { demo: { minutterIgjen: 5 } }), felt),
                await mailer.sendPaaminnelse(org('zz-c', { demo: { minutterIgjen: 5 } }), { ...felt, moteNavn: 'M', tidspunkt: 'T', roller: [] }),
                await mailer.sendHenvendelseSvar(org('zz-c', { demo: { minutterIgjen: 5 } }), { ...felt, svar: 'Hei' }),
            ];
            sjekk('en demo sender aldri, uansett type', [fraDemo.every((r) => r.grunn === 'demo' && !r.sendt), kall.length, mailer.kanSende(org('zz-c', { demo: {} })), mailer.kanSende(org('zz-a'))], [true, 0, false, true]);
            appConfig.epost.perTime = 2;
            const svarene = [];
            for (let i = 0; i < 3; i++) svarene.push((await mailer.sendInvitasjon(org('zz-grense'), felt)).grunn || 'sendt');
            sjekk('grensen per organisasjon stopper den tredje', svarene, ['sendt', 'sendt', 'grense']);
            sjekk('...men ikke en annen organisasjon', (await mailer.sendInvitasjon(org('zz-annen'), felt)).sendt, true);
            appConfig.epost.perTime = 500;
            kall = [];
            await mailer.sendTest('master@x.no', null);
            sjekk('testen fra master-panelet', [kall[0].kropp.sender, kall[0].kropp.to, !!kall[0].kropp.subject], ['"Showflow" <post@showflow.test>', ['master@x.no'], true]);

            // Påminnelsene merkes som sendt FØR utsending, så uten e-post skal jobben stå stille.
            svar = OK;
            appConfig.baseUrlOverride = 'https://test.local';
            const P = await lagOrganisasjon('paaminnelse');
            await usersRepo.settPassordOgAktiver(P.brukere.a, 'x');
            const iMorgen = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
            const mote = await meetingsRepo.opprett(P.tenantId, { dato: iMorgen, tid: '11:00', tittel: 'Møte i morgen', notat: '' });
            await meetingsRepo.settTildelinger(P.tenantId, mote, [{ roleId: P.rolleId, userId: P.brukere.a }]);
            const merket = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM sendte_paaminnelser WHERE meeting_id = ?', [mote]))[0][0].n);
            Object.assign(appConfig.epost, { apiNokkel: '' });
            kall = [];
            sjekk('påminnelser uten e-post: ingenting sendt, og INGEN er merket som sendt',
                [await paaminnelser.kjorForTenant(P.tenantId), kall.length, await merket()], [0, 0, 0]);
            paa();
            kall = [];
            sjekk('når e-posten er tilbake, går påminnelsen ut, én gang',
                [await paaminnelser.kjorForTenant(P.tenantId), kall.length, kall[0] && kall[0].kropp.subject.includes('Møte i morgen'), await merket(), await paaminnelser.kjorForTenant(P.tenantId)], [1, 1, true, 1, 0]);
        } finally {
            global.fetch = ekteFetch;
            console.error = ekteFeil;
            console.warn = ekteVarsel;
            Object.assign(appConfig.epost, { apiNokkel: opprinnelig.apiNokkel, fra: opprinnelig.fra, apiUrl: opprinnelig.apiUrl, perTime: opprinnelig.perTime });
            appConfig.baseUrlOverride = opprinnelig.baseUrl;
            appConfig.kontakt.til = opprinnelig.til;
        }
    }

    // ---------------------------------------------------------------
    overskrift('Kalenderfila: møtets tittel og DIN rolle i navnet, rene linjeskift');
    // ---------------------------------------------------------------
    // Før 1.45.1 het alle oppføringer «Møte – <alle bemannede roller>». Og
    // linjeskift fra et tekstfelt (\r\n) etterlot en løs \r midt i linja.
    {
        const { bygIcs } = require('../src/ics');
        const felles = {
            roller: [{ id: 1, navn: 'Lyd' }, { id: 2, navn: 'Lys' }, { id: 3, navn: 'Vert' }],
            personer: [{ id: 5, navn: 'Per' }, { id: 6, navn: 'Kari' }],
            kalendernavn: 'K', tenantSlug: 'x', kalenderDomene: 'd', moteVarighetMin: 90, baseUrl: 'https://a', tenantBasePath: '/t/x',
        };
        const moter = [
            { id: 1, dato: '2026-10-04', tid: '11:00', tittel: 'Gudstjeneste', notat: 'Linje 1\r\nLinje 2\rLinje 3', kjoreplan: [],
                tildelinger: [{ roleId: 1, userId: 5 }, { roleId: 3, userId: 5 }, { roleId: 2, userId: 6 }] },
            { id: 2, dato: '2026-10-11', tid: '11:00', tittel: '', notat: '', kjoreplan: [], tildelinger: [{ roleId: 2, userId: 5 }] },
            { id: 3, dato: '2026-10-18', tid: '11:00', tittel: 'Bønn; lovsang, og fest', notat: '', kjoreplan: [], tildelinger: [{ roleId: 1, userId: 5 }] },
        ];
        const ics = bygIcs({ ...felles, moter, personId: 5 });
        const navn = ics.split('\r\n').filter((l) => l.startsWith('SUMMARY:'));
        sjekk('møtets tittel og bare DINE roller (Per har Lyd og Vert, Kari har Lys)', navn[0], 'SUMMARY:Gudstjeneste – Lyd\\, Vert');
        sjekk('uten tittel: «Møte – rolle» som før', navn[1], 'SUMMARY:Møte – Lys');
        sjekk('semikolon og komma i tittelen escapes', navn[2], 'SUMMARY:Bønn\\; lovsang\\, og fest – Lyd');
        sjekk('ingen løs \\r igjen (\\r\\n og \\r fra tekstfeltet blir \\n)', (ics.match(/\r(?!\n)/g) || []).length, 0);
        sjekkSant('...og beskrivelsen har alle tre linjene', ics.includes('Linje 1\\nLinje 2\\nLinje 3'));
        sjekkSant('hele bemanningen står fortsatt i beskrivelsen', ics.includes('Lyd: Per · Lys: Kari · Vert: Per'));

        // Lengden i kalenderen (v1.89): så lenge kjøreplanen sier («Ferdig ca.»), ellers menighetens faste lengde (90 her).
        const tid = (verdi) => Date.UTC(Number(verdi.slice(0, 4)), Number(verdi.slice(4, 6)) - 1, Number(verdi.slice(6, 8)), Number(verdi.slice(9, 11)), Number(verdi.slice(11, 13)));
        const lengder = (mote) => {
            const linjer = bygIcs({ ...felles, moter: [mote], personId: 5, ovelseTittel: (n) => `Øvelse – ${n}` }).split('\r\n');
            const start = linjer.filter((l) => l.startsWith('DTSTART:')).map((l) => tid(l.slice(8)));
            const slutt = linjer.filter((l) => l.startsWith('DTEND:')).map((l) => tid(l.slice(6)));
            return start.map((s, i) => (slutt[i] - s) / 60000);
        };
        const mote = (felter) => ({ id: 9, dato: '2026-10-04', tid: '11:00', tittel: 'Gudstjeneste', notat: '', tildelinger: [{ roleId: 1, userId: 5 }], kjoreplan: [], ...felter });
        const punkt = (varighetMin) => ({ tittel: 'Punkt', type: 'annet', varighetMin, rolleIder: [], rolleNavn: [] });
        sjekk('kalenderoppføringen varer så lenge kjøreplanen sier: summen av varighetene',
            [lengder(mote({ kjoreplan: [punkt(5), punkt(30), punkt(10)] })), lengder(mote({ kjoreplan: [punkt(120), punkt(80)] }))], [[45], [200]]);
        sjekk('...punkter uten varighet teller ikke, som i «Ferdig ca.»', lengder(mote({ kjoreplan: [punkt(5), punkt(null), punkt(20), punkt(0)] })), [25]);
        sjekk('...uten kjøreplan, eller uten en eneste varighet: menighetens faste lengde',
            [lengder(mote({})), lengder(mote({ kjoreplan: [punkt(null), punkt(null)] }))], [[90], [90]]);
        sjekk('...og mens kjøreplanen er et utkast: den faste lengden, også for den som ser utkastet',
            [lengder(mote({ planPublisert: false, kjoreplan: [punkt(5), punkt(30)] })), lengder(mote({ planSkjult: true, planPublisert: false, kjoreplan: [] }))], [[90], [90]]);
        sjekk('...øvelsens egen oppføring har sin egen lengde, som før (her 40 min, og møtet 45)',
            lengder(mote({ kjoreplan: [punkt(45)], ovelse: { dato: '2026-10-03', tid: '18:00', punkter: [punkt(25), punkt(15)] } })), [45, 40]);
    }

    // ---------------------------------------------------------------
    overskrift('Møteserier: datoene, utfylling, endre hele serien, stopp');
    // ---------------------------------------------------------------
    // «Hver søndag kl. 11». Serien er en oppskrift — møtene er vanlige rader.
    // Se src/repos/moteserier.js for de tre reglene som testes her.
    {
        const m = require('../src/moteserie');
        const serierRepo = require('../src/repos/moteserier');
        const malerRepo = require('../src/repos/kjoreplanMaler');
        const monster = (gjentas, startDato, sluttDato) => m.lesMonster({ gjentas, startDato, sluttDato }).serie;

        // ---------- Datoene (ren logikk) ----------
        sjekk('hver søndag over sommertidens slutt (25. okt 2026, 25-timersdøgn) hopper ingen dag',
            m.datoerForSerie(monster('uke1', '2026-10-18'), '2026-10-18', '2026-11-01'), ['2026-10-18', '2026-10-25', '2026-11-01']);
        sjekk('annenhver uke holder takten fra startdatoen selv når «fra» ligger mellom',
            m.datoerForSerie(monster('uke2', '2026-10-04'), '2026-10-12', '2026-11-01'), ['2026-10-18', '2026-11-01']);
        sjekk('første søndag i måneden over nyttår',
            m.datoerForSerie(monster('maaned', '2026-11-01'), '2026-11-01', '2027-01-31'), ['2026-11-01', '2026-12-06', '2027-01-03']);
        sjekk('siste søndag i måneden (ulike månedslengder)',
            m.datoerForSerie(monster('maanedSiste', '2026-10-25'), '2026-10-01', '2027-02-28'),
            ['2026-10-25', '2026-11-29', '2026-12-27', '2027-01-31', '2027-02-28']);
        sjekk('en 5. søndag blir «siste» (finnes ikke hver måned)', monster('maaned', '2026-11-29').ukeIMaaned, -1);
        sjekkSant('skuddår: siste tirsdag i februar 2028 er den 29.',
            m.datoerForSerie(monster('maanedSiste', '2028-01-25'), '2028-01-01', '2028-03-31').includes('2028-02-29'));
        sjekk('sluttdatoen er med', m.datoerForSerie(monster('uke1', '2026-10-04', '2026-10-18'), '2026-10-01', '2027-01-01'),
            ['2026-10-04', '2026-10-11', '2026-10-18']);
        sjekk('ugyldige skjemaverdier avvises',
            [m.lesMonster({ gjentas: 'uke1', startDato: '2026-10-04', sluttDato: '2026-10-01' }).feil,
                m.lesMonster({ gjentas: 'uke1', startDato: '2026-02-30' }).feil,
                m.lesMonster({ gjentas: 'uke5', startDato: '2026-10-04' }).feil,
                m.lesMonster({ gjentas: 'maanedSiste', startDato: '2026-10-18' }).feil,
                m.lesMonster({ gjentas: "uke1' OR 1=1", startDato: '2026-10-04' }).feil],
            ['slutt', 'dato', 'monster', 'monster', 'monster']);
        const tNb = (k) => ({ 'serie.hverUke': 'hver {dag}', 'serie.maanedlig': '{nr} {dag} i måneden', 'serie.nr1': 'første' })[k];
        tNb.sprak = 'nb';
        sjekk('beskrivelsen leses som norsk', [m.beskrivMonster(monster('uke1', '2026-10-04'), tNb), m.beskrivMonster(monster('maaned', '2026-10-04'), tNb)],
            ['Hver søndag', 'Første søndag i måneden']);

        // ---------- Utfylling ----------
        const S = await lagOrganisasjon('serie');
        const U = await lagOrganisasjon('serie2');
        const T = S.tenantId;
        const IDAG = '2030-01-06'; // en søndag; horisonten blir 2030-07-07
        await matRepo.leggTilMal(T, 'Sett på kaffe');
        const malId = await malerRepo.opprettMedPunkter(T, { navn: 'Søndag' }, [{ tittel: 'Velkommen', type: 'annet' }, { tittel: 'Tale', type: 'tale' }]);
        const lagSerie = async (tenantId, gjentas, start, ekstra = {}) =>
            serierRepo.opprett(tenantId, { ...monster(gjentas, start, ekstra.sluttDato), tittel: 'Gudstjeneste', tid: '11:00', notat: '', ...ekstra }, null);
        const moterI = async (serieId) => (await pool.query(
            'SELECT id, dato, tid, tittel, serie_id FROM meetings WHERE serie_id = ? ORDER BY dato', [serieId]))[0];

        const s1 = await lagSerie(T, 'uke1', IDAG, { kjoreplanMalId: malId });
        const nye = await serierRepo.fyllFram(T, s1, { idag: IDAG });
        const rader = await moterI(s1);
        sjekk('et halvår fram: 27 søndager fra 6. jan til 7. juli', [nye.length, rader.length, rader[0].dato, rader[26].dato], [27, 27, '2030-01-06', '2030-07-07']);
        sjekkSant('alle med seriens tittel og tid', rader.every((r) => r.tittel === 'Gudstjeneste' && r.tid === '11:00:00'));
        const forsteMote = await meetingsRepo.finn(T, rader[0].id);
        sjekk('møtet får møteplanen fra malen', forsteMote.kjoreplan.map((p) => p.tittel), ['Velkommen', 'Tale']);
        sjekk('...og matoppgavene fra matmalen', (await matRepo.hentOppgaver(T, rader[0].id)).map((o) => o.tekst), ['Sett på kaffe']);
        sjekk('møtet vet at det hører til serien', forsteMote.serieId, s1);
        sjekk('utfylling to ganger gir ingen nye', (await serierRepo.fyllFram(T, s1, { idag: IDAG })).length, 0);

        const sParallell = await lagSerie(T, 'uke1', IDAG);
        await Promise.all([serierRepo.fyllFram(T, sParallell, { idag: IDAG }), serierRepo.fyllFram(T, sParallell, { idag: IDAG }),
            serierRepo.fyllFram(T, sParallell, { idag: IDAG })]);
        sjekk('tre samtidige utfyllinger (timesjobb + admin) gir ingen duplikater', (await moterI(sParallell)).length, 27);

        await meetingsRepo.slett(T, rader[5].id); // en avlyst søndag
        const etterTo = await serierRepo.fyllFram(T, s1, { idag: '2030-01-20' });
        const naa = (await moterI(s1)).map((r) => r.dato);
        sjekk('to uker senere kommer nøyaktig to nye søndager', etterTo.length, 2);
        sjekk('...og den slettede søndagen kommer ikke tilbake', naa.includes(rader[5].dato), false);

        // ---------- Endre hele serien ----------
        const s2 = await lagSerie(T, 'uke1', '2029-12-02');
        await serierRepo.fyllFram(T, s2, { idag: '2029-12-01' });
        const r2 = await moterI(s2);
        const tidligere = r2.filter((r) => r.dato < IDAG);
        const egen = r2.find((r) => r.dato === '2030-02-03');
        await pool.query("UPDATE meetings SET tittel = 'Familiegudstjeneste' WHERE id = ?", [egen.id]);
        await serierRepo.oppdater(T, s2, { tittel: 'Søndagsmøte', tid: '11:30', notat: '', sluttDato: '' }, { idag: IDAG });
        const r2b = await moterI(s2);
        const kommende2 = r2b.filter((r) => r.dato >= IDAG && r.id !== egen.id);
        sjekkSant('kommende møter får ny tittel og tid', kommende2.length > 0 && kommende2.every((r) => r.tittel === 'Søndagsmøte' && r.tid === '11:30:00'));
        sjekk('et møte endret for seg beholder sin tittel (men får ny tid, den var fortsatt seriens)',
            [r2b.find((r) => r.id === egen.id).tittel, r2b.find((r) => r.id === egen.id).tid], ['Familiegudstjeneste', '11:30:00']);
        sjekkSant('tidligere møter røres ikke', tidligere.length > 0
            && r2b.filter((r) => r.dato < IDAG).every((r) => r.tittel === 'Gudstjeneste' && r.tid === '11:00:00'));

        // Kortet ned: urørte etter ny slutt forsvinner, bemannede blir.
        const bemannet = r2b.find((r) => r.dato === '2030-03-03');
        await meetingsRepo.settTildelinger(T, bemannet.id, [{ roleId: S.rolleId, userId: S.brukere.a }]);
        const kort = await serierRepo.oppdater(T, s2, { tittel: 'Søndagsmøte', tid: '11:30', notat: '', sluttDato: '2030-02-17' }, { idag: IDAG });
        const r2c = (await moterI(s2)).map((r) => r.dato);
        sjekk('ny slutt: urørte møter etter den slettes, det bemannede blir', [r2c.filter((d) => d > '2030-02-17'), kort.beholdt], [['2030-03-03'], 1]);
        await serierRepo.oppdater(T, s2, { tittel: 'Søndagsmøte', tid: '11:30', notat: '', sluttDato: '' }, { idag: IDAG });
        await serierRepo.fyllFram(T, s2, { idag: IDAG });
        const r2d = (await moterI(s2)).map((r) => r.dato);
        sjekk('slutten fjernet igjen: fylles på fra der den var, uten tvilling for det bemannede',
            [r2d.includes('2030-02-24'), r2d.filter((d) => d === '2030-03-03').length, r2d[r2d.length - 1]], [true, 1, '2030-07-07']);

        // Slutt satt til en dato som har vært, en søndag slettet, slutten fjernet:
        // påfyllingen skal ikke lage søndagen på nytt i fortiden.
        const s6 = await lagSerie(T, 'uke1', '2029-12-02');
        await serierRepo.fyllFram(T, s6, { idag: '2029-12-01' });
        const r6 = await moterI(s6);
        await serierRepo.oppdater(T, s6, { tittel: 'Gudstjeneste', tid: '11:00', notat: '', sluttDato: '2029-12-09' }, { idag: IDAG });
        await meetingsRepo.slett(T, r6.find((r) => r.dato === '2029-12-30').id);
        await serierRepo.oppdater(T, s6, { tittel: 'Gudstjeneste', tid: '11:00', notat: '', sluttDato: '' }, { idag: IDAG });
        await serierRepo.fyllFram(T, s6, { idag: IDAG });
        const r6b = (await moterI(s6)).map((r) => r.dato);
        sjekk('påfylling går aldri bakover: en slettet søndag i fortiden kommer ikke tilbake',
            [r6b.includes('2029-12-30'), r6b.includes(IDAG), r6b[r6b.length - 1]], [false, true, '2030-07-07']);

        // ---------- Stopp ----------
        const s3 = await lagSerie(T, 'uke1', '2029-12-02');
        await serierRepo.fyllFram(T, s3, { idag: '2029-12-01' });
        const r3 = await moterI(s3);
        const holdt = r3.find((r) => r.dato === '2030-02-10');
        await meetingsRepo.settTildelinger(T, holdt.id, [{ roleId: S.rolleId, userId: S.brukere.b }]);
        const medChat = r3.find((r) => r.dato === '2030-02-17');
        await pool.query('INSERT INTO mote_meldinger (tenant_id, meeting_id, user_id, tekst) VALUES (?, ?, ?, ?)', [T, medChat.id, S.brukere.b, 'hei']);
        // Øvelse eller eget bilde (v1.67): noen har gjort noe med møtet, så det er ikke urørt.
        const sOvelse = await lagSerie(T, 'uke1', IDAG);
        await serierRepo.fyllFram(T, sOvelse, { idag: IDAG });
        const [, medOvelse, medToppbilde, medLogo, medEgenType] = await moterI(sOvelse);
        await staffingRepo.opprettForMote(T, medEgenType.id, 'Kamera');
        const medFjernetRolle = (await moterI(sOvelse))[5];
        await staffingRepo.fjernFraMote(T, medFjernetRolle.id, S.rolleId);
        const medValgUnderBildet = (await moterI(sOvelse))[6];
        await meetingsRepo.settPlanSkjul(T, medValgUnderBildet.id, []);
        const medSluttTekst = (await moterI(sOvelse))[7];
        await meetingsRepo.settSluttTekst(T, medSluttTekst.id, 'mote', 'Kirkekaffe');
        const medIntercom = (await moterI(sOvelse))[8];
        await require('../src/repos/intercom').opprettMoteKanal(T, medIntercom.id, 'Kamera/TV');
        await meetingsRepo.settOvelse(T, medOvelse.id, { dato: medOvelse.dato, tid: '09:00' });
        await meetingsRepo.settPlanbilde(T, medToppbilde.id, 'toppbilde', 'zz-test.png');
        await meetingsRepo.settPlanbilde(T, medLogo.id, 'logo', 'zz-test.png');
        await serierRepo.stopp(T, sOvelse, { idag: IDAG });
        const [igjenOvelse] = await pool.query('SELECT id FROM meetings WHERE id IN (?) ORDER BY dato', [[medOvelse.id, medToppbilde.id, medLogo.id, medEgenType.id, medFjernetRolle.id, medValgUnderBildet.id, medSluttTekst.id, medIntercom.id]]);
        sjekk('stopp: et møte med øvelse, toppbilde, logo, egen rolle, fjernet rolle, valg under bildet, egen sluttekst eller en intercomkanal er ikke urørt, og blir', igjenOvelse.map((r) => r.id), [medOvelse.id, medToppbilde.id, medLogo.id, medEgenType.id, medFjernetRolle.id, medValgUnderBildet.id, medSluttTekst.id, medIntercom.id]);
        const stopp = await serierRepo.stopp(T, s3, { idag: IDAG });
        const [igjen] = await pool.query('SELECT id, dato, serie_id FROM meetings WHERE id IN (?)', [r3.map((r) => r.id)]);
        sjekk('stopp: bemannet og chattet kommende møte blir, resten av de kommende slettes',
            igjen.filter((r) => r.dato > IDAG).map((r) => r.dato).sort(), ['2030-02-10', '2030-02-17']);
        sjekkSant('...tidligere møter blir', igjen.filter((r) => r.dato < IDAG).length === r3.filter((r) => r.dato < IDAG).length);
        sjekk('...de som blir er vanlige møter nå, og serien er borte',
            [igjen.every((r) => r.serie_id === null), await serierRepo.finn(T, s3), stopp.beholdt], [true, null, 2]);

        // ---------- Organisasjonsgrensen ----------
        const s4 = await lagSerie(T, 'uke1', IDAG);
        sjekk('serien finnes ikke via en annen organisasjon', await serierRepo.finn(U.tenantId, s4), null);
        sjekk('...kan ikke fylles fram derfra', [(await serierRepo.fyllFram(U.tenantId, s4, { idag: IDAG })).length, (await moterI(s4)).length], [0, 0]);
        sjekk('...kan ikke endres derfra', await serierRepo.oppdater(U.tenantId, s4, { tittel: 'Kapret', tid: '03:00', notat: '', sluttDato: '' }), null);
        sjekk('...kan ikke stoppes derfra', await serierRepo.stopp(U.tenantId, s4), null);
        sjekk('...og er urørt', [(await serierRepo.finn(T, s4)).tittel, (await serierRepo.finn(T, s4)).tid], ['Gudstjeneste', '11:00']);
        const fremmedMal = await malerRepo.opprettMedPunkter(U.tenantId, { navn: 'Fremmed' }, [{ tittel: 'Hemmelig', type: 'annet' }]);
        const s5 = await lagSerie(T, 'uke1', IDAG, { kjoreplanMalId: fremmedMal });
        sjekk('en mal fra en annen organisasjon blir ikke brukt', (await serierRepo.finn(T, s5)).kjoreplanMalId, null);
        await malerRepo.slett(T, malId);
        sjekk('en slettet mal fjernes fra serien (utfyllingen virker videre)',
            [(await serierRepo.finn(T, s1)).kjoreplanMalId, (await serierRepo.fyllFram(T, s1, { idag: '2030-02-03' })).length], [null, 2]);

        // ---------- Timesjobben ----------
        const V = await lagOrganisasjon('serie3');
        const sJobb = await lagSerie(T, 'uke1', require('../src/helpers').iDag());
        const sSuspendert = await lagSerie(V.tenantId, 'uke1', require('../src/helpers').iDag());
        await tenantsRepo.settStatus(V.tenantId, 'suspended');
        await serierRepo.fyllFramAlle();
        sjekk('timesjobben fyller fram en ny serie, men ikke i en suspendert organisasjon',
            [(await moterI(sJobb)).length > 20, (await moterI(sSuspendert)).length], [true, 0]);
    }

    // ---------------------------------------------------------------
    overskrift('Personlige kalendernøkler: egen per person, kan byttes, stopper ved deaktivering');
    // ---------------------------------------------------------------
    // Før 1.44 delte hele organisasjonen én feed-nøkkel, og person=<id> i lenken
    // kunne byttes av hvem som helst som hadde én. Se migrering 050.
    {
        const K = await lagOrganisasjon('kal');
        const L = await lagOrganisasjon('kal2');
        const T = K.tenantId;
        for (const id of [K.brukere.a, K.brukere.b]) await usersRepo.settStatus(T, id, 'active');
        await usersRepo.settStatus(L.tenantId, L.brukere.a, 'active');

        const nA = await usersRepo.hentEllerLagKalenderNokkel(T, K.brukere.a);
        sjekkSant('en nøkkel lages første gang (32 tegn base64url)', /^[A-Za-z0-9_-]{32}$/.test(nA || ''));
        sjekk('...og er den samme neste gang (lenken i kalenderen skal ikke slutte å virke av seg selv)',
            await usersRepo.hentEllerLagKalenderNokkel(T, K.brukere.a), nA);
        const nB = await usersRepo.hentEllerLagKalenderNokkel(T, K.brukere.b);
        sjekkSant('to personer får ulike nøkler', nB && nB !== nA);
        sjekk('nøkkelen gir riktig person', (await usersRepo.finnVedKalenderNokkel(T, nA) || {}).id, K.brukere.a);
        sjekk('en annen persons nøkkel gir den andre personen', (await usersRepo.finnVedKalenderNokkel(T, nB) || {}).id, K.brukere.b);

        // Samtidige førstegangsvisninger (to faner, eller forsiden + appen).
        const [p1, p2] = await Promise.all([
            usersRepo.hentEllerLagKalenderNokkel(L.tenantId, L.brukere.a),
            usersRepo.hentEllerLagKalenderNokkel(L.tenantId, L.brukere.a),
        ]);
        sjekkSant('to samtidige førstegangsvisninger gir SAMME nøkkel (ingen lenke som dør med én gang)', p1 && p1 === p2);

        // Promise.all over treffer sjelden selve vinduet (begge leser ofte etter at
        // begge har skrevet). Her tvinges den verste rekkefølgen fram: en annen fane
        // lagrer sin nøkkel MELLOM vår lesing (NULL) og vår skriving.
        {
            const fane = await usersRepo.opprettInvitasjon(L.tenantId, { navn: 'Fane', epost: `fane@${L.slug}.local`, rolle: 'member' });
            const fanensNokkel = 'annenfane' + Math.random().toString(36).slice(2, 12);
            const ektePool = pool.query;
            let forstyrret = false;
            pool.query = async function (sql, ...resten) {
                const svar = await ektePool.call(this, sql, ...resten);
                if (!forstyrret && /^SELECT kalender_nokkel FROM users/.test(sql)) {
                    forstyrret = true;
                    await ektePool.call(this, 'UPDATE users SET kalender_nokkel = ? WHERE id = ?', [fanensNokkel, fane.id]);
                }
                return svar;
            };
            let vist;
            try { vist = await usersRepo.hentEllerLagKalenderNokkel(L.tenantId, fane.id); } finally { pool.query = ektePool; }
            sjekk('en nøkkel en annen fane rakk å lagre, overskrives ikke — begge viser den samme', vist, fanensNokkel);
        }

        sjekk('nøkkelen virker ikke i en annen organisasjon', await usersRepo.finnVedKalenderNokkel(L.tenantId, nA), null);
        sjekk('nøkkel fra en annen organisasjon kan ikke lages via feil tenant-id',
            await usersRepo.hentEllerLagKalenderNokkel(L.tenantId, K.brukere.a), null);
        sjekk('nøkkel kan ikke byttes via feil tenant-id', await usersRepo.byttKalenderNokkel(L.tenantId, K.brukere.a), null);
        sjekk('...og den opprinnelige virker fortsatt etter forsøket', (await usersRepo.finnVedKalenderNokkel(T, nA) || {}).id, K.brukere.a);
        sjekk('tom, manglende og for lang nøkkel gir ingen',
            [await usersRepo.finnVedKalenderNokkel(T, ''), await usersRepo.finnVedKalenderNokkel(T, undefined),
                await usersRepo.finnVedKalenderNokkel(T, ['x']), await usersRepo.finnVedKalenderNokkel(T, 'a'.repeat(65))],
            [null, null, null, null]);

        const nA2 = await usersRepo.byttKalenderNokkel(T, K.brukere.a);
        sjekkSant('«Lag ny lenke» gir en ny nøkkel', nA2 && nA2 !== nA);
        sjekk('...den gamle virker ikke lenger', await usersRepo.finnVedKalenderNokkel(T, nA), null);
        sjekk('...den nye gjør det', (await usersRepo.finnVedKalenderNokkel(T, nA2) || {}).id, K.brukere.a);
        sjekk('...og forsiden viser den nye', await usersRepo.hentEllerLagKalenderNokkel(T, K.brukere.a), nA2);
        sjekk('...uten å røre noen andres', (await usersRepo.finnVedKalenderNokkel(T, nB) || {}).id, K.brukere.b);

        await usersRepo.settStatus(T, K.brukere.b, 'disabled');
        sjekk('en deaktivert persons lenke slutter å virke', await usersRepo.finnVedKalenderNokkel(T, nB), null);
        await usersRepo.settStatus(T, K.brukere.b, 'active');
        sjekk('...og virker igjen hvis kontoen aktiveres (samme lenke)', (await usersRepo.finnVedKalenderNokkel(T, nB) || {}).id, K.brukere.b);
        await usersRepo.settStatus(T, K.brukere.c, 'invited');
        const nC = await usersRepo.hentEllerLagKalenderNokkel(T, K.brukere.c);
        sjekk('en invitert (ikke aktivert) persons lenke virker ikke ennå', await usersRepo.finnVedKalenderNokkel(T, nC), null);

        // Organisasjonens felles nøkkel — bare for lenker fra før 1.44.
        const forK = (await tenantsRepo.hentTenantVedId(T)).settings.feedNokkel;
        const forL = (await tenantsRepo.hentTenantVedId(L.tenantId)).settings.feedNokkel;
        await tenantsRepo.byttFeedNokkel(T);
        const etterK = (await tenantsRepo.hentTenantVedId(T)).settings.feedNokkel;
        sjekkSant('admin kan bytte organisasjonens felles nøkkel', etterK && etterK !== forK);
        sjekk('...uten å røre andre organisasjoners', (await tenantsRepo.hentTenantVedId(L.tenantId)).settings.feedNokkel, forL);
        sjekk('...eller noens personlige lenke', (await usersRepo.finnVedKalenderNokkel(T, nA2) || {}).id, K.brukere.a);
    }

    // ---------------------------------------------------------------
    overskrift('Kalenderimport: ingen interne adresser, maks størrelse, maks tid');
    // ---------------------------------------------------------------
    // Funnet 21. sept med en sonde: 127.0.0.1 ble godtatt, 120 MB løftet hele
    // prosessen til 709 MB, og en tjeneste som aldri svarer holdt synken i
    // minutter. Se src/tryggHenting.js.
    {
        const http = require('http');
        const net = require('net');
        const { hentTrygt, erPrivatAdresse } = require('../src/tryggHenting');
        const kalenderimport = require('../src/kalenderimport');

        const privateSaker = { '127.0.0.1': true, '10.1.2.3': true, '172.20.0.1': true, '172.32.0.1': false, '192.168.0.5': true,
            '169.254.169.254': true, '100.64.0.1': true, '8.8.8.8': false, '::1': true, '::ffff:7f00:1': true, '::ffff:127.0.0.1': true,
            '::7f00:1': true, '64:ff9b::7f00:1': true, '2002:7f00:1::': true, 'fc00::1': true, 'fe80::1': true, 'ff02::1': true,
            '2001:4860:4860::8888': false, '::ffff:808:808': false };
        sjekk('private/interne adresser gjenkjennes — også IPv4 pakket inn i IPv6 på heksform',
            Object.entries(privateSaker).filter(([ip, forventet]) => erPrivatAdresse(ip) !== forventet).map(([ip]) => ip), []);

        const lytt = (h) => new Promise((r) => { const srv = h instanceof net.Server ? h : http.createServer(h); srv.listen(0, '127.0.0.1', () => r(srv)); });
        const tjenere = [];
        const ny = async (h) => { const srv = await lytt(h); tjenere.push(srv); return srv; };
        const adr = (srv, sti = '/') => `http://127.0.0.1:${srv.address().port}${sti}`;
        const kodeFra = async (p) => { try { await p; return 'ok'; } catch (e) { return e.kode || e.message; } };
        try {
            const gyldig = await ny((q, r) => { r.writeHead(200); r.end('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n'); });
            const gp = gyldig.address().port;

            sjekk('127.0.0.1 skrevet rett inn avvises', await kodeFra(hentTrygt(adr(gyldig))), 'privat');
            sjekk('localhost (vertsnavn som peker internt) avvises i DNS-oppslaget', await kodeFra(hentTrygt(`http://localhost:${gp}/`)), 'privat');
            sjekk('[::ffff:127.0.0.1] avvises (URL-parseren skriver den om til heksform)', await kodeFra(hentTrygt(`http://[::ffff:127.0.0.1]:${gp}/`)), 'privat');
            sjekk('skyens metadata-adresse avvises', await kodeFra(hentTrygt('http://169.254.169.254/')), 'privat');
            sjekk('ftp:// og file:// avvises', [await kodeFra(hentTrygt('ftp://x/')), await kodeFra(hentTrygt('file:///etc/passwd'))], ['adresse', 'adresse']);
            sjekk('webcal:// til en intern adresse avvises også via hentFeed', await kodeFra(kalenderimport.hentFeed(`webcal://127.0.0.1:${gp}/`)), 'privat');

            // Grensene — testmodus slipper til 127.0.0.1 så de kan måles.
            sjekkSant('en gyldig liten kalender hentes og parses', typeof (await kalenderimport.hentFeed(adr(gyldig), { tillatPrivat: true })) === 'object');
            // Påstår 50 MB og sender så INGENTING: skal avvises på headeren alene,
            // ikke få holde forbindelsen åpen til tidsfristen går ut.
            const paastaarMye = await ny((q, r) => { r.writeHead(200, { 'Content-Length': 50 * 1024 * 1024 }); r.flushHeaders(); });
            sjekk('en server som PÅSTÅR for stor størrelse avvises på headeren, uten å vente',
                await kodeFra(hentTrygt(adr(paastaarMye), { tillatPrivat: true, maksBytes: 1000, tidsavbruddMs: 3000 })), 'storrelse');
            const utenLengde = await ny((q, r) => { r.writeHead(200); for (let i = 0; i < 50; i++) r.write('x'.repeat(100)); r.end(); });
            sjekk('for stor UTEN Content-Length (strømmet) stoppes underveis', await kodeFra(hentTrygt(adr(utenLengde), { tillatPrivat: true, maksBytes: 1000 })), 'storrelse');
            const hengende = await ny(net.createServer((so) => so.on('error', () => {})));
            const t0 = Date.now();
            sjekk('en tjeneste som aldri svarer gir opp ved fristen', await kodeFra(hentTrygt(adr(hengende), { tillatPrivat: true, tidsavbruddMs: 400 })), 'tid');
            sjekkSant('...og ikke lenge etter', Date.now() - t0 < 2000);
            const lokke = await ny((q, r) => { r.writeHead(302, { Location: '/igjen' + Math.random() }); r.end(); });
            sjekk('en omdirigeringsløkke stoppes', await kodeFra(hentTrygt(adr(lokke), { tillatPrivat: true })), 'omdirigering');
            const videre = await ny((q, r) => { r.writeHead(302, { Location: adr(gyldig) }); r.end(); });
            sjekk('en TILLATT adresse som omdirigerer til en ANNEN intern adresse stoppes ved omdirigeringen',
                await kodeFra(hentTrygt(adr(videre), { tillatPrivat: [`127.0.0.1:${videre.address().port}`] })), 'privat');
            sjekk('...mens samme omdirigering følges når begge er tillatt', await kodeFra(hentTrygt(adr(videre), { tillatPrivat: true })), 'ok');

            // Synk-låsen: en MISLYKKET synk må frigjøre organisasjonen igjen.
            const K = await lagOrganisasjon('kalenderimport');
            await kalenderRepo.lagreFeed(K.tenantId, { url: adr(gyldig), aktivert: true });
            const r1 = await kalenderimport.synkroniserTenant(K.tenantId);
            sjekkSant('synk mot en intern adresse feiler med en forståelig melding', /internt nettverk/.test(r1.feil || ''));
            sjekkSant('...som også lagres på feeden (vises for admin)', /internt nettverk/.test((await kalenderRepo.hentFeed(K.tenantId)).siste_feil || ''));
            sjekk('...og ingen forslag ble laget', (await kalenderRepo.hentForslag(K.tenantId)).length, 0);
            sjekk('en mislykket synk frigjør låsen (ellers låst for alltid)', kalenderimport._synkPagar.has(K.tenantId), false);
            kalenderimport._synkPagar.add(K.tenantId);
            sjekk('en synk som allerede pågår startes ikke én gang til', await kalenderimport.synkroniserTenant(K.tenantId), { pagar: true });
            kalenderimport._synkPagar.delete(K.tenantId);
        } finally {
            for (const srv of tjenere) srv.close();
        }
    }

    // ---------------------------------------------------------------
    overskrift('Møtelista i biter: nærmest først, nyeste gamle først, riktige antall');
    // ---------------------------------------------------------------
    // Før 1.51 hentet «Planlegg møte» alle møtene med kjøreplan og bemanning.
    {
        const L = await lagOrganisasjon('liste');
        const Annen = await lagOrganisasjon('liste-annen');
        const iDag = '2030-06-15';
        const dag = (n) => new Date(Date.UTC(2030, 5, 15 + n)).toISOString().slice(0, 10);
        for (let n = -25; n <= 34; n++) {
            if (n === 0) continue;
            await meetingsRepo.opprett(L.tenantId, { dato: dag(n), tid: '11:00', tittel: `Liste ${n}`, notat: '' });
        }
        // I dag, to klokkeslett: begge er kommende, og det tidligste står først.
        await meetingsRepo.opprett(L.tenantId, { dato: iDag, tid: '18:00', tittel: 'Liste 0 kveld', notat: '' });
        await meetingsRepo.opprett(L.tenantId, { dato: iDag, tid: '09:00', tittel: 'Liste 0 morgen', notat: '' });
        await meetingsRepo.opprett(Annen.tenantId, { dato: dag(1), tid: '10:00', tittel: 'Annen organisasjon', notat: '' });
        await meetingsRepo.opprett(Annen.tenantId, { dato: dag(-1), tid: '10:00', tittel: 'Annen organisasjon gammel', notat: '' });

        const side = await meetingsRepo.hentForListe(L.tenantId, iDag, { kommende: 5, tidligere: 3 });
        sjekk('kommende: nærmest først, dagens møter med (tidligste klokkeslett først)',
            side.kommende.map((m) => m.tittel), ['Liste 0 morgen', 'Liste 0 kveld', 'Liste 1', 'Liste 2', 'Liste 3']);
        sjekk('tidligere: nyeste først', side.tidligere.map((m) => m.tittel), ['Liste -1', 'Liste -2', 'Liste -3']);
        // 34 + 2 i dag + «Testmøte» 2099 fra lagOrganisasjon = 37 kommende.
        sjekk('antallene er for hele organisasjonen (og tall, ikke strenger)',
            [side.antallKommende, side.antallTidligere], [37, 25]);
        sjekkSant('møtene har kjøreplan og bemanning som før', side.kommende.every((m) => Array.isArray(m.kjoreplan) && Array.isArray(m.tildelinger)));
        const alt = await meetingsRepo.hentForListe(L.tenantId, iDag, { kommende: 1000, tidligere: 1000 });
        sjekk('ber man om mer enn det finnes, får man alt — og ingenting fra en annen organisasjon',
            [alt.kommende.length, alt.tidligere.length, [...alt.kommende, ...alt.tidligere].some((m) => /Annen/.test(m.tittel))], [37, 25, false]);
        const tom = await meetingsRepo.hentForListe(L.tenantId, '2000-01-01');
        sjekk('ingen tidligere møter gir 0, ikke NaN/null', [tom.antallTidligere, tom.tidligere.length, tom.kommende.length], [0, 0, 30]);

        // v1.72: forsiden, søndagsskolen, matrisen, kalenderfeeden og «Kopier fra» henter bare det de trenger.
        const kommende = await meetingsRepo.hentKommende(L.tenantId, iDag);
        sjekk('hentKommende: bare fra og med datoen, nærmest først, med kjøreplan og bemanning, ingen annen organisasjon',
            [kommende.length, kommende[0].tittel, kommende.every((m) => m.dato >= iDag), kommende.some((m) => /Annen/.test(m.tittel)), Array.isArray(kommende[0].tildelinger)],
            [37, 'Liste 0 morgen', true, false, true]);
        sjekk('...med tak', (await meetingsRepo.hentKommende(L.tenantId, iDag, 3)).map((m) => m.tittel), ['Liste 0 morgen', 'Liste 0 kveld', 'Liste 1']);
        const alleL = await meetingsRepo.hentAlle(L.tenantId);
        const medId = (tittel) => alleL.find((m) => m.tittel === tittel).id;
        await meetingsRepo.settTildelinger(L.tenantId, medId('Liste -20'), [{ roleId: L.rolleId, userId: L.brukere.a }]);
        await meetingsRepo.settTildelinger(L.tenantId, medId('Liste 5'), [{ roleId: L.rolleId, userId: L.brukere.a }, { roleId: L.rolleId, userId: L.brukere.b }]);
        await meetingsRepo.settTildelinger(L.tenantId, medId('Liste 6'), [{ roleId: L.rolleId, userId: L.brukere.b }]);
        const annenMote = (await meetingsRepo.hentAlle(Annen.tenantId)).find((m) => m.tittel === 'Annen organisasjon');
        await meetingsRepo.settTildelinger(Annen.tenantId, annenMote.id, [{ roleId: Annen.rolleId, userId: Annen.brukere.a }]);
        const forA = await meetingsRepo.hentForPerson(L.tenantId, L.brukere.a);
        sjekk('hentForPerson: bare personens møter, også de som har vært, med hele bemanningen', [forA.map((m) => m.tittel), forA[1].tildelinger.length], [['Liste -20', 'Liste 5'], 2]);
        sjekk('...og ingenting med en annen organisasjons person', (await meetingsRepo.hentForPerson(L.tenantId, Annen.brukere.a)).length, 0);
        await meetingsRepo.leggTilPunkt(L.tenantId, medId('Liste -2'), { tittel: 'Sang', type: 'sang' });
        await meetingsRepo.leggTilPunkt(L.tenantId, medId('Liste -2'), { tittel: 'Tale', type: 'tale' });
        await meetingsRepo.leggTilPunkt(L.tenantId, medId('Liste 3'), { tittel: 'Velkommen', type: 'annet' });
        await meetingsRepo.settOvelse(L.tenantId, medId('Liste 4'), { dato: dag(4), tid: '09:00' });
        await meetingsRepo.leggTilPunkt(L.tenantId, medId('Liste 4'), { tittel: 'Lydsjekk', type: 'annet', erOvelse: true });
        await meetingsRepo.leggTilPunkt(Annen.tenantId, annenMote.id, { tittel: 'Annen', type: 'annet' });
        const kopierbare = await meetingsRepo.hentKopierbare(L.tenantId, medId('Liste 3'));
        sjekk('hentKopierbare: bare møter med punkter i selve møtet (ikke bare øvelse), aldri det samme møtet, nyeste først, med antallet',
            kopierbare.map((m) => [m.tittel, m.antallPunkter]), [['Liste -2', 2]]);
        sjekk('...det samme møtet er med når det er et annet som redigeres', (await meetingsRepo.hentKopierbare(L.tenantId, medId('Liste -2'))).map((m) => m.tittel), ['Liste 3']);
        sjekk('...med tak, og aldri en annen organisasjons møte', [(await meetingsRepo.hentKopierbare(L.tenantId, 0, 1)).map((m) => m.tittel), (await meetingsRepo.hentKopierbare(L.tenantId, 0)).some((m) => /Annen/.test(m.tittel))], [['Liste 3'], false]);
    }

    // ---------------------------------------------------------------
    overskrift('Master-admin: redigere en organisasjon, bytte adresse, gamle adresser');
    // ---------------------------------------------------------------
    // Før 1.52 kunne navn, adresse og innstillinger bare endres i databasen.
    {
        const tolk = tenantsRepo.tolkOrganisasjon;
        const lag = (o, felt = {}) => Object.assign({ navn: 'Kirke', slug: o.slug, siteNavn: 'Kirke', siteUndertekst: '',
            kalenderDomene: 'kirke.no', moteVarighetMin: 120 }, felt);
        sjekk('skjemaet: trimmet, små bokstaver i adresse og domene, møtelengden som tall',
            tolk({ navn: ' Ny Kirke ', slug: ' ZZ-Ny ', siteNavn: ' Ny kirke ', siteUndertekst: ' Under ', kalenderDomene: ' Kirken.NO ', moteVarighetMin: '90' }),
            { verdier: { navn: 'Ny Kirke', slug: 'zz-ny', siteNavn: 'Ny kirke', siteUndertekst: 'Under', kalenderDomene: 'kirken.no', moteVarighetMin: 90 }, feil: [] });
        sjekk('hvert ugyldig felt gir sin egen kode',
            tolk({ navn: '', slug: 'å b', siteNavn: '', siteUndertekst: 'x'.repeat(256), kalenderDomene: 'kirke no', moteVarighetMin: '10' }).feil,
            ['navn', 'slug', 'siteNavn', 'siteUndertekst', 'kalenderDomene', 'varighet']);
        sjekk('grensene: møtelengde 15 og 1440 er lov, 1441/90.5/tom ikke; adresse maks 64, uten bindestrek først/sist',
            [['15', '1440', '1441', '90.5', ''].map((v) => tolk(lag({ slug: 'a' }, { moteVarighetMin: v })).feil.includes('varighet')),
                ['a'.repeat(64), 'a'.repeat(65), '-a', 'a-', 'a--b', 'a_b'].map((v) => tolk(lag({ slug: v })).feil.includes('slug')),
                ['kirke.no', 'localhost', 'kirke.no.', 'kirke@no', '<b>.no'].map((v) => tolk(lag({ slug: 'a' }, { kalenderDomene: v })).feil.includes('kalenderDomene'))],
            [[false, false, true, true, true], [false, true, true, true, true, true], [false, false, true, true, true]]);

        const O = await lagOrganisasjon('org-a');
        const P = await lagOrganisasjon('org-b');
        const nySlug = O.slug + '-ny';
        const r = await tenantsRepo.oppdaterOrganisasjon(O.tenantId, lag(O, { navn: 'Ny', slug: nySlug, siteNavn: 'Vis', siteUndertekst: 'Under', kalenderDomene: 'ny.no', moteVarighetMin: 90 }));
        const etter = await tenantsRepo.hentTenantVedId(O.tenantId);
        sjekk('alt lagres, og den gamle adressen peker til den nye',
            [r, etter.navn, etter.slug, etter.settings.siteNavn, etter.settings.siteUndertekst, etter.settings.kalenderDomene, etter.settings.moteVarighetMin, await tenantsRepo.nySlugFor(O.slug)],
            [{ ok: true, gammelSlug: O.slug }, 'Ny', nySlug, 'Vis', 'Under', 'ny.no', 90, nySlug]);
        const pFor = await tenantsRepo.hentTenantVedId(P.tenantId);
        sjekk('en annen organisasjon er urørt', [pFor.navn, pFor.slug, pFor.settings.kalenderDomene], ['Test org-b', P.slug, 'test.local']);
        sjekk('en annen organisasjon kan ikke ta den GAMLE adressen, heller ikke den nåværende',
            [(await tenantsRepo.oppdaterOrganisasjon(P.tenantId, lag(P, { slug: O.slug }))).feil,
                (await tenantsRepo.oppdaterOrganisasjon(P.tenantId, lag(P, { slug: nySlug }))).feil], ['slug-opptatt', 'slug-opptatt']);
        const pEtter = await tenantsRepo.hentTenantVedId(P.tenantId);
        sjekk('...og et avslag endrer ingenting hos den (heller ikke navnet i samme skjema)', [pEtter.slug, pEtter.navn], [P.slug, 'Test org-b']);
        let kode = null;
        try { await tenantsRepo.opprett({ slug: O.slug, navn: 'Snylter', kalenderDomene: 'x.no', opprettetAv: null }); } catch (e) { kode = e.code; }
        sjekk('en NY organisasjon kan heller ikke ta en gammel adresse (de gamle lenkene ville ført dit)',
            [kode, (await pool.query('SELECT COUNT(*) AS n FROM tenants WHERE navn = ?', ['Snylter']))[0][0].n], ['ER_DUP_ENTRY', 0]);

        const tilbake = await tenantsRepo.oppdaterOrganisasjon(O.tenantId, lag(O, { slug: O.slug }));
        sjekk('tilbake til sin EGEN gamle adresse er lov — og da er den ikke lenger «gammel»',
            [tilbake.ok, await tenantsRepo.nySlugFor(O.slug), await tenantsRepo.nySlugFor(nySlug), (await tenantsRepo.hentSlugHistorikk(O.tenantId)).map((h) => h.slug)],
            [true, null, O.slug, [nySlug]]);
        const uendret = await tenantsRepo.oppdaterOrganisasjon(O.tenantId, lag(O, { navn: 'Igjen' }));
        sjekk('lagring uten adressebytte rører ikke historikken', [uendret, (await tenantsRepo.hentSlugHistorikk(O.tenantId)).length], [{ ok: true, gammelSlug: null }, 1]);
        sjekk('en organisasjon som ikke finnes', (await tenantsRepo.oppdaterOrganisasjon(999999999, lag(O, { slug: 'zz-test-finnes-ikke' }))).feil, 'finnes-ikke');

        const Q = await lagOrganisasjon('org-c');
        const felles = P.slug + '-felles';
        const [a, b] = await Promise.all([
            tenantsRepo.oppdaterOrganisasjon(P.tenantId, lag(P, { slug: felles })),
            tenantsRepo.oppdaterOrganisasjon(Q.tenantId, lag(Q, { slug: felles })),
        ]);
        sjekk('to samtidige bytter til samme adresse: nøyaktig én vinner, den andre får «opptatt»',
            [[a.ok, b.ok].filter(Boolean).length, [a.feil, b.feil].filter(Boolean)], [1, ['slug-opptatt']]);

        const qUndertekstFor = (await tenantsRepo.hentTenantVedId(Q.tenantId)).settings.siteUndertekst;
        sjekk('visningsnavn (Merkevare): tomt avvises og lagrer ingenting, ellers trimmet',
            [await tenantsRepo.lagreVisningsnavn(Q.tenantId, { siteNavn: '  ', siteUndertekst: 'x' }),
                (await tenantsRepo.hentTenantVedId(Q.tenantId)).settings.siteUndertekst,
                await tenantsRepo.lagreVisningsnavn(Q.tenantId, { siteNavn: ' Qkirka ', siteUndertekst: ' Møteplan ' }),
                (await tenantsRepo.hentTenantVedId(Q.tenantId)).settings.siteNavn,
                (await tenantsRepo.hentTenantVedId(Q.tenantId)).settings.siteUndertekst],
            [false, qUndertekstFor, true, 'Qkirka', 'Møteplan']);

        await pool.query('DELETE FROM tenants WHERE id = ?', [O.tenantId]);
        sjekk('slettes organisasjonen, forsvinner også de gamle adressene (og kan tas av andre)', await tenantsRepo.nySlugFor(nySlug), null);
    }

    // ---------------------------------------------------------------
    overskrift('Utlevering: alle organisasjonens data som zip — uten hemmeligheter og private ting');
    // ---------------------------------------------------------------
    // Når en menighet sier opp (v1.53). Se src/utlevering.js. Pakkes ut med
    // `unzip`, så det er det et vanlig verktøy leser som sjekkes, ikke vår egen tolkning.
    {
        const fs = require('fs');
        const os = require('os');
        const path = require('path');
        const { execFileSync } = require('child_process');
        const { skrivUtlevering, DATASETT } = require('../src/utlevering');
        const vedleggMod = require('../src/vedlegg');
        const { lagOversetter } = require('../src/i18n');

        sjekk('hvitelisten: ingen SELECT *, og nøyaktig én «?» (organisasjonen) i hver spørring',
            DATASETT.filter(([, sql]) => /SELECT\s+\*|\.\*/i.test(sql) || (sql.match(/\?/g) || []).length !== 1).map(([navn]) => navn), []);

        const U = await lagOrganisasjon('utlevering');
        const Annen = await lagOrganisasjon('utlevering-annen');
        const merke = `zzmerke${Date.now()}`;
        const hemmelig = { hash: `$2a$04$${merke}HASH`, totp: `${merke}TOTP`, reserve: `${merke}RESERVE`, kal: `${merke}KAL`, inv: `${merke}INV` };
        await pool.query('UPDATE users SET passord_hash = ?, totp_hemmelighet = ?, totp_reservekoder = ?, kalender_nokkel = ?, invite_token = ?, telefon = ? WHERE id = ?',
            [hemmelig.hash, hemmelig.totp, hemmelig.reserve, hemmelig.kal, hemmelig.inv, '40000000', U.brukere.a]);
        await pool.query("INSERT INTO users (tenant_id, navn, epost, rolle, status, skjult) VALUES (?, ?, ?, 'admin', 'active', TRUE)",
            [U.tenantId, `${merke} systembruker`, `${merke}-master@system.local`]);
        const [[settings]] = await pool.query('SELECT feed_nokkel, live_nokkel FROM tenant_settings WHERE tenant_id = ?', [U.tenantId]);

        await pool.query('INSERT INTO mote_meldinger (tenant_id, meeting_id, user_id, tekst) VALUES (?, ?, ?, ?)', [U.tenantId, U.moteId, U.brukere.a, `${merke} MØTECHAT`]);
        await pool.query("INSERT INTO design_bestillinger (tenant_id, bestilt_av, type, tittel, status) VALUES (?, ?, 'plakat', ?, 'ny')", [U.tenantId, U.brukere.a, `${merke} DESIGN`]);
        const [sam] = await pool.query("INSERT INTO samtaler (tenant_id, type, opprettet_av) VALUES (?, 'gruppe', ?)", [U.tenantId, U.brukere.a]);
        await pool.query('INSERT INTO samtale_meldinger (tenant_id, samtale_id, user_id, tekst) VALUES (?, ?, ?, ?)', [U.tenantId, sam.insertId, U.brukere.a, `${merke} PRIVATCHAT`]);
        await pool.query('INSERT INTO mote_notater (tenant_id, user_id, meeting_id, notat) VALUES (?, ?, ?, ?)', [U.tenantId, U.brukere.a, U.moteId, `${merke} PRIVATNOTAT`]);
        await meetingsRepo.opprett(Annen.tenantId, { dato: '2099-02-02', tid: '10:00', tittel: `${merke} ANNEN`, notat: '' });

        await meetingsRepo.leggTilPunkter(U.tenantId, U.moteId, [{ tittel: 'Sang med noter', type: 'sang' }]);
        const punktId = (await meetingsRepo.finn(U.tenantId, U.moteId)).kjoreplan[0].id;
        const innhold = Buffer.from(`%PDF-1.4 ${merke} noter`);
        const lagret = 'a'.repeat(32) + '.pdf';
        fs.mkdirSync(path.dirname(vedleggMod.stiTil(U.tenantId, punktId, lagret)), { recursive: true });
        fs.writeFileSync(vedleggMod.stiTil(U.tenantId, punktId, lagret), innhold);
        const vedleggRad = async (navn, fil) => (await pool.query(
            `INSERT INTO kjoreplan_vedlegg (tenant_id, kjoreplan_item_id, type, etikett, rekkefolge, opprinnelig_navn, lagret_filnavn, mimetype, storrelse_bytes)
             VALUES (?, ?, 'node', '', 0, ?, ?, 'application/pdf', ?)`, [U.tenantId, punktId, navn, fil, innhold.length]))[0].insertId;
        const medFil = await vedleggRad('Blåbær/noter:1.pdf', lagret);
        const utenFil = await vedleggRad('Borte.pdf', 'b'.repeat(32) + '.pdf');
        // En rad som (mot formodning) peker ut av mappa, inn i en ANNEN organisasjons filer.
        const fremmed = path.join(vedleggMod.LAGRINGSROT, String(Annen.tenantId), 'sang', '1', 'hemmelig.pdf');
        fs.mkdirSync(path.dirname(fremmed), { recursive: true });
        fs.writeFileSync(fremmed, `${merke} FREMMED FIL`);
        const utAvMappa = await vedleggRad('Lur.pdf', `../../${Annen.tenantId}/sang/1/hemmelig.pdf`);
        // Toppbilde på møtet (v1.67): fila skal med, og navnet stå i moter.json.
        const planbildeFil = 'c'.repeat(32) + '.png';
        fs.mkdirSync(path.dirname(vedleggMod.stiTilPlanbilde(U.tenantId, planbildeFil)), { recursive: true });
        fs.writeFileSync(vedleggMod.stiTilPlanbilde(U.tenantId, planbildeFil), `${merke} PLANBILDE`);
        await meetingsRepo.settPlanbilde(U.tenantId, U.moteId, 'toppbilde', planbildeFil);
        await meetingsRepo.settOvelse(U.tenantId, U.moteId, { dato: '2099-01-31', tid: '18:00' });
        await meetingsRepo.leggTilPunkter(U.tenantId, U.moteId, [{ tittel: `${merke} øvelsespunkt`, type: 'annet', erOvelse: true }]);

        const zipSti = path.join(os.tmpdir(), `${merke}.zip`);
        try {
            const resultat = await skrivUtlevering(U.tenantId, fs.createWriteStream(zipSti), lagOversetter('nb'));
            const unzip = (...a) => execFileSync('unzip', a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
            let hel = true;
            try { unzip('-tq', zipSti); } catch { hel = false; }
            // Navnene leses rett fra innholdsfortegnelsen: unzip på macOS er bygd uten
            // UTF-8 og viser «Blåbær» som «Bl+?b+?r» (Windows og macOS' Arkivverktøy leser bit 11).
            const utf8Merket = [];
            const navn = ((buf) => {
                const slutt = buf.length - 22;
                const ut = [];
                for (let i = 0, p = buf.readUInt32LE(slutt + 16); i < buf.readUInt16LE(slutt + 10); i++) {
                    const l = buf.readUInt16LE(p + 28);
                    ut.push(buf.toString('utf8', p + 46, p + 46 + l));
                    utf8Merket.push((buf.readUInt16LE(p + 8) & 0x0800) !== 0);
                    p += 46 + l + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
                }
                return ut;
            })(fs.readFileSync(zipSti));
            const json = (n) => JSON.parse(unzip('-p', zipSti, `data/${n}.json`));
            const alleData = navn.filter((n) => n.startsWith('data/')).map((n) => unzip('-p', zipSti, n)).join('\n');
            sjekk('zip-fila er hel (unzip -t) og har LESMEG, data, csv og fila',
                [hel, ['LESMEG.txt', 'data/personer.json', 'data/moter.json', 'data/aktivitetslogg.json', 'csv/personer.csv', 'csv/bemanning.csv'].every((n) => navn.includes(n)),
                    navn.filter((n) => n.startsWith('filer/')).length], [true, true, 2]);
            const moteUt = json('moter').find((m) => m.id === U.moteId);
            sjekk('...med toppbildet, øvelsen og hvilke punkter som hører til den (v1.67)',
                [navn.includes(`filer/planbilder/${planbildeFil}`), moteUt.plan_toppbilde, moteUt.ovelse_tid, json('moteplan').find((p) => String(p.tittel).includes('øvelsespunkt')).er_ovelse],
                [true, planbildeFil, '18:00:00', 1]);
            sjekk('ingen hemmeligheter: passord, tofaktor, reservekoder, kalender-, invitasjons-, feed- og live-nøkler',
                [hemmelig.hash, hemmelig.totp, hemmelig.reserve, hemmelig.kal, hemmelig.inv, settings.feed_nokkel, settings.live_nokkel,
                    'passord_hash', 'totp', 'kalender_nokkel', 'invite_token'].filter((h) => alleData.includes(h)), []);
            const personer = json('personer');
            sjekk('personene er med (e-post og telefon), men ikke master-admins systembruker',
                [personer.some((p) => p.id === U.brukere.a && p.telefon === '40000000'), personer.some((p) => /systembruker/.test(p.navn))], [true, false]);
            sjekk('møtechatten er med — private samtaler, notater og designbestillinger er ikke',
                [`${merke} MØTECHAT`, `${merke} PRIVATCHAT`, `${merke} PRIVATNOTAT`, `${merke} DESIGN`].map((m) => alleData.includes(m)), [true, false, false, false]);
            sjekk('ingenting fra en annen organisasjon', alleData.includes(`${merke} ANNEN`), false);
            const vedlegg = json('vedlegg');
            const v1 = vedlegg.find((v) => v.id === medFil);
            const v2 = vedlegg.find((v) => v.id === utenFil);
            sjekk('vedlegget peker på fila i arkivet, med trygt og lesbart navn; det lagrede navnet er ikke med',
                [v1.fil, navn.includes(v1.fil), 'lagret_filnavn' in v1, unzip('-p', zipSti, `filer/${medFil}-*`) === innhold.toString()],
                [`filer/${medFil}-Blåbær_noter_1.pdf`, true, false, true]);
            sjekk('alle navn er merket som UTF-8 (bit 11), ellers blir «Blåbær» rot i Windows', utf8Merket.every(Boolean), true);
            const v3 = vedlegg.find((v) => v.id === utAvMappa);
            sjekk('en lagret sti som peker ut av mappa (inn til en annen organisasjon) blir ALDRI lest',
                [v3.fil, v3.mangler, navn.some((n) => n.includes('Lur')), alleData.includes('FREMMED')], [null, true, false, false]);
            sjekk('en fil som mangler på disk stopper ikke utleveringen, men merkes og telles',
                [v2.fil, v2.mangler, resultat.manglerFiler, /: 2 /.test(unzip('-p', zipSti, 'LESMEG.txt'))], [null, true, 2, true]);
        } finally {
            fs.rmSync(zipSti, { force: true });
            fs.rmSync(path.join(vedleggMod.LAGRINGSROT, String(U.tenantId)), { recursive: true, force: true });
            fs.rmSync(path.join(vedleggMod.LAGRINGSROT, String(Annen.tenantId)), { recursive: true, force: true });
        }

        // fs.promises.rm byttes ut med en opptaker mens dette prøves: går vernet i
        // stykker, skal testen feile — ikke slette hele uploads-mappa.
        const ekteRm = fs.promises.rm;
        const slettet = [];
        const kastet = [];
        fs.promises.rm = async (sti) => { slettet.push(sti); };
        try {
            for (const ugyldig of ['', 0, -1, 'abc', null, '1/..']) {
                try { await vedleggMod.fjernOrganisasjonensFiler(ugyldig); } catch { kastet.push(ugyldig); }
            }
            await vedleggMod.fjernOrganisasjonensFiler(U.tenantId);
        } finally {
            fs.promises.rm = ekteRm;
        }
        sjekk('fjerning av filer nekter en tom eller ugyldig id (ville ellers tatt ALLE organisasjoners filer), og tar bare egen mappe',
            [kastet.length, slettet], [6, [path.join(vedleggMod.LAGRINGSROT, String(U.tenantId))]]);
        sjekk('en AKTIV organisasjon slettes ikke, selv om den spørres om', [await tenantsRepo.slettOrganisasjon(U.tenantId), !!(await tenantsRepo.hentTenantVedId(U.tenantId))], [false, true]);
        await tenantsRepo.settStatus(U.tenantId, 'suspended');
        sjekk('en suspendert slettes — med alt som hører til',
            [await tenantsRepo.slettOrganisasjon(U.tenantId), await tenantsRepo.hentTenantVedId(U.tenantId),
                (await pool.query('SELECT COUNT(*) AS n FROM meetings WHERE tenant_id = ?', [U.tenantId]))[0][0].n,
                (await pool.query('SELECT COUNT(*) AS n FROM users WHERE tenant_id = ?', [U.tenantId]))[0][0].n,
                !!(await tenantsRepo.hentTenantVedId(Annen.tenantId))], [true, null, 0, 0, true]);
    }

    // ---------------------------------------------------------------
    overskrift('Aktivitetslogg: tekst på leserens språk, filter, organisasjonsgrensen, rydding');
    // ---------------------------------------------------------------
    // v1.54. Se src/aktivitet.js, src/aktivitetstekst.js og src/repos/aktivitet.js.
    {
        const aktivitetRepo = require('../src/repos/aktivitet');
        const aktivitet = require('../src/aktivitet');
        const { lagAktivitetTekst, bemanningsendring, handlingerI } = require('../src/aktivitetstekst');
        const { lagOversetter } = require('../src/i18n');
        const nb = lagOversetter('nb');
        const en = lagOversetter('en');
        const rad = (handling, verdier) => ({ handling, verdier: JSON.stringify(verdier) });

        sjekk('teksten lages på leserens språk, med datoen formatert der og da',
            [lagAktivitetTekst(rad('mote.slettet', { mote: { tittel: 'Gudstjeneste', dato: '2030-06-16' } }), nb),
                lagAktivitetTekst(rad('mote.slettet', { mote: { tittel: 'Gudstjeneste', dato: '2030-06-16' } }), en)],
            ['Slettet møtet Gudstjeneste (Søndag 16. juni 2030)', 'Deleted the service Gudstjeneste (Sunday, 16 June 2030)']);
        sjekk('tilgangsnivå og eksporttype oversettes; hvem som ble lagt til og fjernet, kommer etter',
            [lagAktivitetTekst(rad('person.rolle', { navn: 'Kari', fra: 'member', til: 'admin' }), en),
                lagAktivitetTekst(rad('eksport.lastetNed', { hva: 'personer' }), nb),
                lagAktivitetTekst(rad('mote.bemanning', { mote: { tittel: 'M', dato: '2030-06-16' }, lagtTil: ['Kari (Lyd)'], fjernet: ['Ola (Lys)', 'Per (Lys)'] }), nb)],
            ['Changed the access of Kari from User to Admin', 'Lastet ned Personer (CSV)',
                'Endret bemanningen på M (Søndag 16. juni 2030). La til: Kari (Lyd). Fjernet: Ola (Lys), Per (Lys).']);
        sjekk('en ukjent handling (etter en nedgradering) vises som koden, ikke som ingenting', lagAktivitetTekst(rad('noe.nytt', {}), nb), 'noe.nytt');
        const roller = [{ id: 1, navn: 'Lyd' }, { id: 2, navn: 'Lys' }];
        const personer = [{ id: 10, navn: 'Kari' }, { id: 11, navn: 'Ola' }];
        sjekk('bemanningsendring: hvem ble satt på og tatt av (flyttet til en annen rolle = begge deler)',
            bemanningsendring([{ roleId: 1, userId: 10 }, { roleId: 2, userId: 11 }], [{ roleId: 2, userId: 10 }, { roleId: 2, userId: 11 }], roller, personer),
            { lagtTil: ['Kari (Lys)'], fjernet: ['Kari (Lyd)'] });

        const A1 = await lagOrganisasjon('aktivitet');
        const A2 = await lagOrganisasjon('aktivitet-annen');
        const reqFor = (o) => ({ tenant: { id: o.tenantId } });
        const resFor = (id, navn) => ({ locals: { session: { user: { id, navn } } } });
        await aktivitet.logg(reqFor(A1), resFor(A1.brukere.admin, 'Admin Aktiv'), 'mote.slettet', { mote: { tittel: 'Borte', dato: '2030-06-16' } });
        await aktivitet.logg(reqFor(A1), resFor(A1.brukere.a, 'Person A'), 'person.invitert', { navn: 'Ny' });
        await aktivitet.logg(reqFor(A2), resFor(A2.brukere.admin, 'Annen admin'), 'mote.slettet', { mote: { tittel: 'Annens', dato: '2030-06-16' } });
        const ekteFeil = console.error;
        let loggetFeil = '';
        console.error = (...a) => { loggetFeil += a.join(' '); };
        let kastet = false;
        try {
            await aktivitet.logg(reqFor(A1), resFor(A1.brukere.admin, 'X'), 'mote.skrivefeil', {});
            await aktivitet.logg({}, resFor(1, 'X'), 'mote.slettet', {}); // uten organisasjon
        } catch { kastet = true; } finally { console.error = ekteFeil; }
        sjekk('en ukjent handling eller en feil kaster ALDRI (handlingen skal ikke stoppe) — men logges som feil',
            [kastet, /Ukjent handling/.test(loggetFeil)], [false, true]);

        const alle = await aktivitetRepo.hent(A1.tenantId);
        sjekk('bare egen organisasjon, nyeste først, med navnet slik det var',
            [alle.antall, alle.rader.map((r) => r.bruker_navn), alle.rader.some((r) => /Annens/.test(r.verdier))], [2, ['Person A', 'Admin Aktiv'], false]);
        const moter = await aktivitetRepo.hent(A1.tenantId, { handlinger: handlingerI('moter') });
        sjekk('filteret: bare møter', [moter.antall, moter.rader.map((r) => r.handling)], [1, ['mote.slettet']]);
        sjekk('en ukjent kategori betyr «alt» (ikke en tom liste)', handlingerI('tull'), null);

        await usersRepo.slett(A1.tenantId, A1.brukere.a);
        const etterSletting = (await aktivitetRepo.hent(A1.tenantId)).rader.find((r) => r.handling === 'person.invitert');
        sjekk('en slettet person står fortsatt i loggen, med navn', [etterSletting.bruker_navn, etterSletting.user_id], ['Person A', null]);

        await pool.query('UPDATE aktivitetslogg SET opprettet = NOW() - INTERVAL 366 DAY WHERE tenant_id = ? AND handling = ?', [A1.tenantId, 'mote.slettet']);
        await aktivitetRepo.rydd();
        sjekk('ryddingen tar det som er eldre enn ett år, ikke resten', (await aktivitetRepo.hent(A1.tenantId)).rader.map((r) => r.handling), ['person.invitert']);
        await pool.query('DELETE FROM tenants WHERE id = ?', [A1.tenantId]);
        sjekk('slettes organisasjonen, forsvinner loggen dens', (await pool.query('SELECT COUNT(*) AS n FROM aktivitetslogg WHERE tenant_id = ?', [A1.tenantId]))[0][0].n, 0);
    }

    // ---------------------------------------------------------------
    overskrift('Migreringer: bruker aldri navn databasen har valgt selv');
    // ---------------------------------------------------------------
    // 047 slettet fremmednøkkelen «2» — navnet MariaDB 12 ga en nøkkel uten navn. I
    // produksjonen (eldre MariaDB) het den «besokstall_ibfk_2», og migreringen stoppet
    // (v1.55.1). En DROP skal derfor bare treffe et navn en tidligere migrering ga selv.
    {
        const fs = require('fs');
        const path = require('path');
        const mappe = path.join(__dirname, '..', 'migrations');
        const egne = new Set();
        const brudd = [];
        for (const f of fs.readdirSync(mappe).filter((x) => x.endsWith('.sql')).sort()) {
            const sql = fs.readFileSync(path.join(mappe, f), 'utf8').replace(/--[^\n]*/g, '');
            for (const m of sql.matchAll(/\bDROP\s+(?:FOREIGN\s+KEY|INDEX|KEY|CONSTRAINT|CHECK)\s+(?:IF\s+EXISTS\s+)?`?(\w+)`?/gi)) {
                if (!egne.has(m[1])) brudd.push(`${f}: ${m[1]}`);
            }
            for (const m of sql.matchAll(/\b(?:CONSTRAINT\s+IF\s+NOT\s+EXISTS|CONSTRAINT|FOREIGN\s+KEY\s+IF\s+NOT\s+EXISTS|INDEX\s+IF\s+NOT\s+EXISTS|INDEX|KEY)\s+`?(\w+)`?/gi)) {
                egne.add(m[1]);
            }
        }
        sjekk('hver DROP av en nøkkel/indeks gjelder et navn en tidligere migrering ga selv', brudd, []);
    }

    // ---------------------------------------------------------------
    overskrift('Demoer: innholdet, organisasjonsgrensen, oppryddingen');
    // ---------------------------------------------------------------
    {
        const demo = require('../src/demo');
        const { PERSONER, SANGER } = require('../src/demodata');
        const vedlegg = require('../src/vedlegg');
        const fs = require('fs');
        const path = require('path');

        const nb = await demo.lagDemo({ dataSprak: 'nb', uiSprak: 'nb', persona: 'musiker' });
        testDemoer.push(nb.tenantId);
        const en = await demo.lagDemo({ dataSprak: 'en', uiSprak: 'sv', persona: 'frivillig' });
        testDemoer.push(en.tenantId);
        const tenant = await tenantsRepo.hentTenantVedId(nb.tenantId);
        sjekk('en demo: «demo-»-adresse, merket som demo, utløper om et døgn',
            [/^demo-[0-9a-f]{12}$/.test(nb.slug), !!tenant.demo, tenant.demo.minutterIgjen > 23 * 60 && tenant.demo.minutterIgjen <= 24 * 60], [true, true, true]);
        const brukere = await usersRepo.hentAlle(nb.tenantId);
        sjekk(`${PERSONER.length} personer, alle aktive, uten passord, med adresser som aldri kan leveres`,
            [brukere.length, brukere.every((b) => b.status === 'active' && !b.passord_hash && b.epost.endsWith('@demo.invalid'))], [PERSONER.length, true]);
        const amalie = brukere.find((b) => b.epost === 'amalie@demo.invalid');
        sjekk('du blir den personen du valgte (musiker = Amalie), med språket ditt', [nb.brukerId, amalie.sprak], [amalie.id, 'nb']);
        sjekk('...og en engelsk demo får besøkerens språk i appen (svensk), men engelsk innhold',
            [(await usersRepo.finn(en.tenantId, en.brukerId)).sprak, (await tenantsRepo.hentTenantVedId(en.tenantId)).settings.siteNavn], ['sv', 'Nordbyen Church']);
        const roller = await staffingRepo.hentAlle(nb.tenantId);
        sjekk('roller med søndagsskole og kjøkken', [roller.length, roller.some((r) => r.gruppe === 'sondagsskole'), roller.some((r) => r.er_matrolle)], [12, true, true]);
        const [sanger] = await pool.query('SELECT tittel, chordpro_tekst FROM sanger WHERE tenant_id = ? ORDER BY id', [nb.tenantId]);
        const [sangerEn] = await pool.query('SELECT chordpro_tekst FROM sanger WHERE tenant_id = ? ORDER BY id', [en.tenantId]);
        sjekk('sangene (fri for opphavsrett) har seksjonsnavn på demoens språk',
            [sanger.length, sanger[0].chordpro_tekst.startsWith('{comment: Vers 1}'), sangerEn[0].chordpro_tekst.startsWith('{comment: Verse 1}'), sanger.map((s) => s.tittel)],
            [SANGER.length, true, true, SANGER.map((s) => s.tittel)]);

        const moter = await meetingsRepo.hentAlle(nb.tenantId);
        const neste = moter.find((m) => m.dato === demo.sondag(0));
        const tidligere = moter.filter((m) => m.dato < demo.sondag(0));
        sjekk('sju søndager: tre som har vært, fire framover, med kjøreplan og sanger fra biblioteket',
            [moter.length, tidligere.length, neste.kjoreplan.filter((p) => p.sangId).length, neste.kjoreplan.length > 5], [7, 3, 3, true]);
        const egne = neste.tildelinger.filter((x) => x.userId === amalie.id);
        sjekk('førstkommende søndag: du har ikke svart ennå, alle andre har sagt ja',
            [egne.length > 0 && egne.every((x) => x.svar === 'venter'), neste.tildelinger.filter((x) => x.userId !== amalie.id).every((x) => x.svar === 'bekreftet')], [true, true]);
        const [[chat]] = await pool.query('SELECT COUNT(*) AS n FROM mote_meldinger WHERE meeting_id = ?', [neste.id]);
        const [[varsel]] = await pool.query("SELECT COUNT(*) AS n FROM varsler WHERE user_id = ? AND nokkel = 'varseltekst.bemanning'", [amalie.id]);
        const besok = await besokRepo.hentForMote(nb.tenantId, tidligere[0].id);
        sjekk('chat, kjøkkenoppgaver og varsel om bemanningen; besøkstall på det som har vært',
            [Number(chat.n), (await matRepo.hentOppgaver(nb.tenantId, neste.id)).length, Number(varsel.n), Object.values(besok).map(Number).sort((x, y) => y - x)],
            [5, 3, 1, [84, 21]]);

        sjekk('demoene står ikke i master-panelets liste, men telles', [
            (await tenantsRepo.listAlle()).some((x) => x.id === nb.tenantId),
            (await tenantsRepo.antallAktiveDemoer()) >= 2,
        ], [false, true]);
        sjekk('demoene har ingen kontoer (innloggingen på showflow.church finner dem aldri)', [
            await usersRepo.finnKontoVedEpost('amalie@demo.invalid'),
            brukere.every((b) => b.konto_id === null),
        ], [null, true]);
        sjekk('«demo-» er reservert: en ekte organisasjon kan ikke få en slik adresse',
            [tenantsRepo.gyldigSlug('demo-abc'), tenantsRepo.gyldigSlug('demokirken'), tenantsRepo.tolkOrganisasjon({ navn: 'X', slug: 'demo-x', siteNavn: 'X', kalenderDomene: 'x.no', moteVarighetMin: '90' }).feil],
            [false, true, ['slug']]);
        sjekk('personbyttet finner bare de fire personene, og bare i sin egen demo', [
            (await demo.personaBruker(nb.tenantId, 'admin')).epost,
            await demo.personaBruker(nb.tenantId, 'kari'),
            (await demo.personaBruker(en.tenantId, 'musiker')).tenant_id,
        ], ['mari@demo.invalid', null, en.tenantId]);
        sjekk('innstillingene skjuler det som er sperret i en demo',
            innstillingssider('/t/x', (k) => k, 'admin', false, true).map((s) => s.key).filter((k) => ['sso', 'url', 'kalender'].includes(k)), []);

        // Oppryddingen: bare utløpte demoer, med filene — aldri en ekte organisasjon.
        // ALLTID med `bare`: testen kjører mot den delte utviklingsdatabasen, og en
        // sabotasje av vilkårene skal bare kunne slette testens egne organisasjoner.
        const ekte = await lagOrganisasjon('demo-rydd');
        const filer = path.join(vedlegg.LAGRINGSROT, String(nb.tenantId));
        fs.mkdirSync(filer, { recursive: true });
        fs.writeFileSync(path.join(filer, 'x.txt'), 'x');
        sjekk('en demo som ikke er utløpt, røres ikke', [await demo.ryddUtlopte({ bare: [nb.tenantId, en.tenantId, ekte.tenantId] }) >= 0, !!(await tenantsRepo.hentTenantVedId(nb.tenantId))], [true, true]);
        await pool.query('UPDATE tenants SET demo_utloper = NOW() - INTERVAL 1 MINUTE WHERE id = ?', [nb.tenantId]);
        sjekk('utløpt: stengt med én gang (minutterIgjen ≤ 0), før oppryddingen har kjørt',
            (await tenantsRepo.hentTenantVedId(nb.tenantId)).demo.minutterIgjen <= 0, true);
        await demo.ryddUtlopte({ bare: [nb.tenantId, en.tenantId, ekte.tenantId] });
        sjekk('oppryddingen sletter den utløpte demoen og filene, men verken den andre demoen eller den ekte organisasjonen',
            [!!(await tenantsRepo.hentTenantVedId(nb.tenantId)), fs.existsSync(filer), !!(await tenantsRepo.hentTenantVedId(en.tenantId)), !!(await tenantsRepo.hentTenantVedId(ekte.tenantId))],
            [false, false, true, true]);
        sjekk('vilkårene står i spørringene: en ekte organisasjon kan verken slettes som utløpt demo eller forkastes', [
            await tenantsRepo.slettUtloptDemo(ekte.tenantId),
            (await tenantsRepo.forkastNyDemo(ekte.tenantId), !!(await tenantsRepo.hentTenantVedId(ekte.tenantId))),
        ], [false, true]);
    }

    // ---------------------------------------------------------------
    overskrift('Ressursbruk: samtidig bruk, lagring, oversikten');
    // ---------------------------------------------------------------
    {
        const samtidig = require('../src/samtidig');
        const lagring = require('../src/lagring');
        const ressursRepo = require('../src/repos/ressursbruk');
        const vedlegg = require('../src/vedlegg');
        const fs = require('fs');
        const os = require('os');
        const path = require('path');

        // --- samtidig (i minnet) ---
        const A = await lagOrganisasjon('ressurs-a');
        const B2 = await lagOrganisasjon('ressurs-b');
        const tid = new Date('2026-07-01T22:30:00Z'); // 00:30 neste dag i Norge
        sjekk('dagen er norsk tid, ikke UTC', samtidig.dagen(tid), '2026-07-02');
        const lukk1 = samtidig.koble(A.tenantId, tid);
        const lukk2 = samtidig.koble(A.tenantId, tid);
        const lukk3 = samtidig.koble(B2.tenantId, tid);
        lukk2(); lukk2(); // to ganger (error + close): teller bare én gang
        sjekk('tilkoblinger telles per organisasjon, og en lukking teller én gang',
            [samtidig.antallNaa(A.tenantId), samtidig.antallNaa(B2.tenantId), samtidig.koble(0)(), samtidig.antallNaa(0)], [1, 1, undefined, 0]);
        const lagret = [];
        await samtidig.skrivTopper(async (id, dato, maks) => { if ([A.tenantId, B2.tenantId].includes(id)) lagret.push([id, dato, maks]); }, tid);
        sjekk('toppen er det høyeste (2), ikke antallet nå (1), per organisasjon og dag',
            lagret.sort((x, y) => x[0] - y[0]), [[A.tenantId, '2026-07-02', 2], [B2.tenantId, '2026-07-02', 1]]);
        const nesteDag = new Date('2026-07-02T09:00:00Z');
        const lagret2 = [];
        await samtidig.skrivTopper(async (id, dato, maks) => { if (id === A.tenantId) lagret2.push([dato, maks]); }, nesteDag);
        sjekk('den som fortsatt er koblet til, teller med for en ny dag', lagret2, [['2026-07-02', 1]]);
        // Alle lukket først: ellers legger en åpen tilkobling toppen inn igjen av seg selv,
        // og testen kunne ikke skilt «prøvd igjen» fra «talt på nytt».
        lukk1(); lukk3();
        await samtidig.skrivTopper(async () => {}, tid);
        let feilet1 = false;
        samtidig.koble(A.tenantId, tid)();
        try { await samtidig.skrivTopper(async () => { throw new Error('nede'); }, tid); } catch { feilet1 = true; }
        const igjen = [];
        await samtidig.skrivTopper(async (id, dato, maks) => { if (id === A.tenantId) igjen.push([dato, maks]); }, tid);
        sjekk('feiler lagringen, prøves toppen igjen neste gang (ingen er koblet til lenger)',
            [feilet1, samtidig.antallNaa(A.tenantId), igjen], [true, 0, [['2026-07-02', 1]]]);

        // --- repoet ---
        await ressursRepo.registrerTopp(A.tenantId, '2026-10-04', 12);
        await ressursRepo.registrerTopp(A.tenantId, '2026-10-04', 7);
        await ressursRepo.registrerTopp(A.tenantId, '2026-09-20', 40);
        await ressursRepo.registrerTopp(B2.tenantId, '2026-10-04', 3);
        const dag = async (id, d) => (await pool.query('SELECT maks_samtidige AS m FROM ressursbruk_dag WHERE tenant_id = ? AND dato = ?', [id, d]))[0][0];
        sjekk('en dags topp går aldri ned, og hver organisasjon har sin', [(await dag(A.tenantId, '2026-10-04')).m, (await dag(B2.tenantId, '2026-10-04')).m], [12, 3]);
        sjekk('en organisasjon som er borte, hoppes over uten feil', await ressursRepo.registrerTopp(999999999, '2026-10-04', 5), false);

        // --- lagring (bare lesing; filene ligger i testens egne mapper og ryddes bare der) ---
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zz-test-lagring-'));
        fs.mkdirSync(path.join(tmp, 'a', 'b'), { recursive: true });
        fs.writeFileSync(path.join(tmp, 'a', 'x.bin'), Buffer.alloc(1500));
        fs.writeFileSync(path.join(tmp, 'a', 'b', 'y.bin'), Buffer.alloc(500));
        const utenfor = fs.mkdtempSync(path.join(os.tmpdir(), 'zz-test-utenfor-'));
        fs.writeFileSync(path.join(utenfor, 'stor.bin'), Buffer.alloc(100000));
        fs.symlinkSync(utenfor, path.join(tmp, 'lenke'));
        sjekk('mapper telles rekursivt, en symlenke følges ikke, en mappe som ikke finnes er tom',
            [await lagring.malMappe(tmp), await lagring.malMappe(path.join(tmp, 'finnes-ikke'))], [{ bytes: 2000, filer: 2 }, { bytes: 0, filer: 0 }]);
        const ugyldige = [];
        for (const id of [0, '', 'abc', -3, null]) { try { lagring.mappeFor(id); } catch { ugyldige.push(id); } }
        sjekk('aldri hele uploads-mappa: en ugyldig id avvises', ugyldige.length, 5);
        const mappeA = path.join(vedlegg.LAGRINGSROT, String(A.tenantId));
        fs.mkdirSync(path.join(mappeA, 'sang', '1'), { recursive: true });
        fs.writeFileSync(path.join(mappeA, 'sang', '1', 'noter.pdf'), Buffer.alloc(3 * 1048576));
        await ressursRepo.lagreLagring(A.tenantId, await lagring.malOrganisasjon(A.tenantId));

        // --- oversikten ---
        await pool.query('UPDATE tenants SET custom_domain = ? WHERE id = ?', [`ressurs-${A.slug}.no`, A.tenantId]);
        await pool.query('UPDATE tenant_sso_config SET microsoft_aktivert = TRUE WHERE tenant_id = ?', [A.tenantId]);
        await pool.query("UPDATE users SET status = 'active' WHERE id IN (?)", [[A.brukere.admin, A.brukere.a]]);
        await pool.query('UPDATE users SET skjult = TRUE WHERE id = ?', [A.brukere.a]);
        const oversikt = await ressursRepo.oversikt({ fra: '2026-10-01', til: '2026-10-31' });
        const radA = oversikt.find((r) => r.id === A.tenantId);
        const radB = oversikt.find((r) => r.id === B2.tenantId);
        sjekk('oversikten: lagring, toppen i måneden (ikke september), tillegg, aktive (ikke inviterte eller skjulte)', [
            radA.bytes, radA.filer, radA.maksPeriode, radA.egetDomene, radA.sso, radA.aktive,
        ], [3 * 1048576, 1, 12, `ressurs-${A.slug}.no`, true, 1]);
        sjekk('...og den andre organisasjonen har sine egne tall', [radB.bytes, radB.maksPeriode, radB.sso, radB.egetDomene], [null, 3, false, null]);
        sjekk('demoene er ikke med i oversikten', oversikt.some((r) => r.slug.startsWith('demo-')), false);

        await pool.query('INSERT INTO ressursbruk_dag (tenant_id, dato, maks_samtidige) VALUES (?, CURDATE() - INTERVAL 3 YEAR, 9)', [A.tenantId]);
        await ressursRepo.rydd({ bare: [A.tenantId, B2.tenantId] });
        const [[{ gamle }]] = await pool.query('SELECT COUNT(*) AS gamle FROM ressursbruk_dag WHERE tenant_id = ? AND dato < CURDATE() - INTERVAL 2 YEAR', [A.tenantId]);
        sjekk('dagstopper eldre enn to år ryddes, nyere står', [Number(gamle), (await dag(A.tenantId, '2026-10-04')).m], [0, 12]);

        fs.rmSync(tmp, { recursive: true, force: true });
        fs.rmSync(utenfor, { recursive: true, force: true });
        fs.rmSync(mappeA, { recursive: true, force: true });
    }

    // ---------------------------------------------------------------
    overskrift('Utseende (mørk modus): hviteliste og organisasjonsgrensen');
    // ---------------------------------------------------------------
    {
        sjekk('bare «lys» og «mork» — alt annet er automatisk (NULL)',
            ['lys', 'mork', 'auto', '', 'MORK', '"><x>', undefined].map((v) => usersRepo.gyldigTema(v)), ['lys', 'mork', null, null, null, null, null]);
        const T1 = await lagOrganisasjon('tema');
        const T2 = await lagOrganisasjon('tema-annen');
        const tema = async (id) => (await pool.query('SELECT tema FROM users WHERE id = ?', [id]))[0][0].tema;
        await usersRepo.settTema(T1.tenantId, T1.brukere.a, 'mork');
        await usersRepo.settTema(T1.tenantId, T2.brukere.a, 'mork'); // en annen organisasjons person
        sjekk('lagres på personen — og aldri på en person i en annen organisasjon',
            [await tema(T1.brukere.a), await tema(T2.brukere.a), await tema(T1.brukere.b)], ['mork', null, null]);
        await usersRepo.settTema(T1.tenantId, T1.brukere.a, 'tull');
        sjekk('en ukjent verdi nullstiller til automatisk', await tema(T1.brukere.a), null);
    }

    // ---------------------------------------------------------------
    overskrift('Moduler: reglene, lagringen og bakgrunnsjobbene');
    // ---------------------------------------------------------------
    {
        const moduler = require('../src/moduler');
        const { sjekkliste: sjekklisteFor } = require('../src/oppsettsjekk');
        const sorter = (sett) => [...sett].sort();
        sjekk('alt på som standard, pluss «moter»', sorter(moduler.aktive()), [...moduler.MODULER, 'moter'].sort());
        sjekk('bare Design: ingen møter', sorter(moduler.aktive({ master: moduler.MODULER.filter((m) => m !== 'design') })), ['design']);
        sjekk('bare Bemanning: møter og bemanning', sorter(moduler.aktive({ master: moduler.MODULER.filter((m) => m !== 'bemanning') })), ['bemanning', 'moter']);
        const begge = moduler.aktive({ master: ['design', 'chat'], org: ['mat'] });
        sjekk('organisasjonens egne (org) kommer i tillegg til masters', [begge.has('design'), begge.has('chat'), begge.has('mat'), begge.has('bemanning')], [false, false, false, true]);
        sjekk('Sanger krever Kjøreplan: av når Kjøreplan er av, på ellers',
            [moduler.aktive({ org: ['kjoreplan'] }).has('sanger'), moduler.aktive({ master: ['bemanning'] }).has('sanger')], [false, true]);
        sjekk('én møtemodul (Søndagsskole) gir møter; bare Chat gir ikke',
            [moduler.aktive({ master: ['bemanning', 'kjoreplan', 'besok', 'mat'] }).has('moter'),
                moduler.aktive({ master: ['bemanning', 'kjoreplan', 'sondagsskole', 'besok', 'mat'] }).has('moter')], [true, false]);
        sjekk('tolkAv hopper over ukjente nivåer og moduler', moduler.tolkAv('master:chat,org:mat,master:tull,admin:design,,org:'),
            { master: ['chat'], org: ['mat'] });
        sjekk('harModul: minst én av', [moduler.harModul({ moduler: new Set(['chat']) }, 'design', 'chat'), moduler.harModul({ moduler: new Set(['chat']) }, 'design'), moduler.harModul(null, 'chat')],
            [true, false, false]);

        const M1 = await lagOrganisasjon('modul-a');
        const M2 = await lagOrganisasjon('modul-b');
        const lagret = await tenantsRepo.settModulerAv(M1.tenantId, 'master', ['chat', 'design', 'tull', 'chat']);
        let t1 = await tenantsRepo.hentTenantVedId(M1.tenantId);
        sjekk('master: ukjente siles, dobbelt blir én, og organisasjonen har resten',
            [lagret.sort(), t1.modulerAv, t1.moduler.has('chat'), t1.moduler.has('design'), t1.moduler.has('moter')],
            [['chat', 'design'], { master: ['chat', 'design'], org: [] }, false, false, true]);
        const orgLagret = await tenantsRepo.settModulerAv(M1.tenantId, 'org', ['chat', 'mat']);
        t1 = await tenantsRepo.hentTenantVedId(M1.tenantId);
        sjekk('org: kan skjule det den har (mat), men det master har slått av (chat) lagres ikke på org',
            [orgLagret, t1.modulerAv.org, t1.moduler.has('mat'), t1.moduler.has('chat')], [['mat'], ['mat'], false, false]);
        await tenantsRepo.settModulerAv(M1.tenantId, 'master', []);
        t1 = await tenantsRepo.hentTenantVedId(M1.tenantId);
        sjekk('master slår på igjen: chat er tilbake, org sitt skjulte (mat) står', [t1.moduler.has('chat'), t1.moduler.has('mat')], [true, false]);
        const t2 = await tenantsRepo.hentTenantVedId(M2.tenantId);
        // En ny organisasjon har alt unntatt tilleggene som er av til MSP-admin slår dem på (Lys, v1.99).
        sjekk('en annen organisasjon påvirkes ikke (og har tilleggene av)', [t2.modulerAv, t2.moduler.size, moduler.STANDARD_AV],
            [{ master: moduler.STANDARD_AV, org: [] }, moduler.MODULER.length + 1 - moduler.STANDARD_AV.length, ['lys']]);
        let kastet = false;
        try { await tenantsRepo.settModulerAv(M1.tenantId, 'tull', []); } catch { kastet = true; }
        sjekkSant('et ukjent nivå avvises', kastet);
        await tenantsRepo.settModulerAv(M2.tenantId, 'master', moduler.MOTEMODULER);
        const kart = await tenantsRepo.hentModulerForAlle();
        sjekk('kartet til bakgrunnsjobbene: den uten møter, den med alt, og en som ikke står der',
            [tenantsRepo.harModulIKart(kart, M2.tenantId, 'moter'), tenantsRepo.harModulIKart(kart, M1.tenantId, 'chat'), tenantsRepo.harModulIKart(kart, 999999999, 'moter')],
            [false, true, true]);

        // Innstillingslista og kom-i-gang-sjekklista viser ikke sider som er stengt.
        const t2b = await tenantsRepo.hentTenantVedId(M2.tenantId);
        const sider = innstillingssider('/t/x', (k) => k, 'admin', false, false, t2b.moduler).map((s) => s.key);
        sjekk('innstillingene uten møtemoduler: verken roller, maler, import eller besøk',
            ['roller', 'maler', 'kalender', 'besok'].filter((k) => sider.includes(k)), []);
        sjekk('...men personer og oppsett står', ['personer', 'oppsett'].every((k) => sider.includes(k)), true);
        const bareKjoreplan = moduler.aktive({ master: ['bemanning', 'sondagsskole', 'mat'] });
        sjekk('sjekklista uten noe som bruker roller: ingen rollepunkt',
            sjekklisteFor('/t/x', (k) => k, { moduler: bareKjoreplan }).punkter.map((p) => p.key).includes('roller'), false);

        // Faste møter: uten møtemoduler lages ingen nye (timesjobben hopper over organisasjonen).
        // Som testen av timesjobben over: serien starter i dag, ikke langt fram — jobben går
        // over alle organisasjoner, og en dato i 2099 ville fylt fram alle andre testserier dit.
        const serierRepo = require('../src/repos/moteserier');
        const idagM = require('../src/helpers').iDag();
        const serieId = await serierRepo.opprett(M2.tenantId, {
            tittel: 'Modulserie', tid: '11:00', notat: '',
            ...require('../src/moteserie').lesMonster({ gjentas: 'uke1', startDato: idagM, sluttDato: '' }).serie,
        }, null);
        await pool.query('DELETE FROM meetings WHERE serie_id = ?', [serieId]);
        await pool.query('UPDATE moteserier SET generert_til = NULL WHERE id = ?', [serieId]);
        await serierRepo.fyllFramAlle();
        const [[{ n: utenModul }]] = await pool.query('SELECT COUNT(*) AS n FROM meetings WHERE serie_id = ?', [serieId]);
        await tenantsRepo.settModulerAv(M2.tenantId, 'master', []);
        await serierRepo.fyllFramAlle();
        const [[{ n: medModul }]] = await pool.query('SELECT COUNT(*) AS n FROM meetings WHERE serie_id = ?', [serieId]);
        sjekk('timesjobben for faste møter hopper over en organisasjon uten møter, og fyller fram når de slås på',
            [Number(utenModul), Number(medModul) > 0], [0, true]);

        // Kalenderimporten: timesjobben hopper over en organisasjon uten møter.
        const kalenderRepoM = require('../src/repos/kalender');
        await kalenderRepoM.lagreFeed(M1.tenantId, { url: 'https://kalender.invalid/a.ics', aktivert: true });
        await kalenderRepoM.lagreFeed(M2.tenantId, { url: 'https://kalender.invalid/b.ics', aktivert: true });
        await tenantsRepo.settModulerAv(M2.tenantId, 'master', moduler.MOTEMODULER);
        const skalSynkes = await require('../src/kalenderimport').hvemSkalSynkes();
        sjekk('kalenderimporten synkroniserer den med møter, ikke den uten', [skalSynkes.includes(M1.tenantId), skalSynkes.includes(M2.tenantId)], [true, false]);

        await pool.query('DELETE FROM tenants WHERE id = ?', [M1.tenantId]);
        const [[{ n: rester }]] = await pool.query('SELECT COUNT(*) AS n FROM tenant_moduler_av WHERE tenant_id = ?', [M1.tenantId]);
        sjekk('modulvalgene forsvinner med organisasjonen (CASCADE)', Number(rester), 0);
    }

    // ---------------------------------------------------------------
    overskrift('Kontoer: én per e-post, delt mellom organisasjonene');
    // ---------------------------------------------------------------
    {
        const bcrypt = require('bcryptjs');
        const sperre = require('../src/innloggingssperre');
        const tofaktor = require('../src/tofaktor');
        const r = Math.random().toString(36).slice(2, 8);
        const epost = `delt-${r}@${A.slug}.local`;
        const ia = await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'Delt A', epost, rolle: 'member' });
        const ib = await usersRepo.opprettInvitasjon(B.tenantId, { navn: 'Delt B', epost: epost.toUpperCase(), rolle: 'admin' });
        const rad = (org, id) => usersRepo.finn(org.tenantId, id);
        let ra = await rad(A, ia.id);
        let rb = await rad(B, ib.id);
        sjekk('samme e-post (også med store bokstaver) i to organisasjoner gir én konto, og radene vet om hverandre',
            [!!ra.konto_id, ra.konto_id === rb.konto_id, Number(ra.andre_medlemskap), Number(rb.andre_medlemskap), Number(ra.andre_aktive)],
            [true, true, 1, 1, 0]);
        const kontoId = ra.konto_id;

        await usersRepo.settPassordOgAktiver(ia.id, bcrypt.hashSync('passord-en', 4));
        rb = await rad(B, ib.id);
        sjekk('passordet ligger på kontoen: satt i A, sett fra B — og ikke bekreftet, siden admin kan ha sett lenken',
            [await usersRepo.sjekkKontoPassord(kontoId, 'passord-en'), await usersRepo.sjekkKontoPassord(kontoId, 'feil'), !!rb.passord_hash, !!rb.konto_bekreftet, Number(rb.andre_aktive), rb.status],
            [true, false, true, false, 1, 'invited']);
        sjekk('medlemskap: bare aktive rader', (await usersRepo.medlemskap(kontoId)).map((m) => m.tenant_id), [A.tenantId]);
        await usersRepo.aktiverRad(ib.id);
        sjekk('...begge når B er godtatt, med adressen og rollen i hver',
            (await usersRepo.medlemskap(kontoId)).map((m) => [m.tenant_id, m.slug, m.rolle]).sort((x, y) => x[0] - y[0]),
            [[A.tenantId, A.slug, 'member'], [B.tenantId, B.slug, 'admin']].sort((x, y) => x[0] - y[0]));
        await usersRepo.settStatus(B.tenantId, ib.id, 'disabled');
        sjekk('deaktivert i B: bare A igjen, og raden i A er urørt',
            [(await usersRepo.medlemskap(kontoId)).map((m) => m.tenant_id), (await rad(A, ia.id)).status], [[A.tenantId], 'active']);
        await usersRepo.settStatus(B.tenantId, ib.id, 'active');
        await pool.query("UPDATE tenants SET status = 'suspended' WHERE id = ?", [B.tenantId]);
        const utenSuspendert = (await usersRepo.medlemskap(kontoId)).map((m) => m.tenant_id);
        await pool.query("UPDATE tenants SET status = 'active' WHERE id = ?", [B.tenantId]);
        sjekk('en suspendert organisasjon står ikke i lista', utenSuspendert, [A.tenantId]);

        // Gjettingssperren er kontoens: feil i A sperrer også B.
        await usersRepo.registrerFeiletInnlogging(ia.id, { antall: 5, laastUteTil: new Date(Date.now() + 10 * 60000), deaktiver: false });
        rb = await rad(B, ib.id);
        sjekk('gjettingssperren er kontoens: fem feil i A sperrer også B', [rb.feilede_innlogginger, sperre.erUtestengt(rb)], [5, true]);
        await usersRepo.registrerFeiletInnlogging(ib.id, sperre.nesteTilstandEtterFeil({ feilede_innlogginger: 99 }));
        ra = await rad(A, ia.id);
        sjekk('for mange feil: kontoen sperres, men radenes status røres ikke', [!!ra.konto_sperret, ra.status, (await rad(B, ib.id)).status], [true, 'active', 'active']);
        const token = await usersRepo.lagPassordLenke(A.tenantId, ia.id);
        sjekk('en sperret konto kan ikke vekkes med en lenke', await usersRepo.finnVedInviteToken(token), null);
        await usersRepo.lasOpp(A.tenantId, ib.id);
        sjekk('en annen organisasjons id låser ikke opp', !!(await rad(A, ia.id)).konto_sperret, true);
        await usersRepo.lasOpp(A.tenantId, ia.id);
        rb = await rad(B, ib.id);
        sjekk('opplåst: gjelder kontoen, altså også B', [!!rb.konto_sperret, rb.feilede_innlogginger, sperre.erUtestengt(rb)], [false, 0, false]);

        // Tofaktor er kontoens.
        await usersRepo.settTotpHemmelighet(B.tenantId, ib.id, 'kryptert-hemmelighet');
        await usersRepo.aktiverTotp(B.tenantId, ib.id, '[]');
        sjekk('tofaktor slått på i B gjelder også innloggingen i A', tofaktor.harTofaktor(await rad(A, ia.id)), true);
        await usersRepo.slaAvTotp(A.tenantId, ib.id);
        sjekk('en annen organisasjons id slår ikke av tofaktor', tofaktor.harTofaktor(await rad(A, ia.id)), true);
        await usersRepo.slaAvTotp(B.tenantId, ib.id);
        sjekk('...riktig organisasjon gjør det', tofaktor.harTofaktor(await rad(A, ia.id)), false);

        // E-posten er kontoens nøkkel.
        const annenEpost = `annen-${r}@${B.slug}.local`;
        const ic = await usersRepo.opprettInvitasjon(B.tenantId, { navn: 'Annen', epost: annenEpost, rolle: 'member' });
        const kontoC = (await rad(B, ic.id)).konto_id;
        sjekk('e-posten kan ikke endres til en annen kontos adresse (raden hadde fått den andres passord)',
            await usersRepo.oppdater(A.tenantId, ia.id, { navn: 'Delt A', epost: annenEpost, rolle: 'member' }), { feil: 'epostOpptatt' });
        sjekk('en delt konto beholder adressen sin',
            await usersRepo.oppdater(A.tenantId, ia.id, { navn: 'Delt A', epost: `ny-${r}@${A.slug}.local`, rolle: 'member' }), { feil: 'epostDelt' });
        sjekk('navn og rolle endres som før når adressen er den samme (store/små bokstaver teller ikke)',
            [await usersRepo.oppdater(A.tenantId, ia.id, { navn: 'Delt A2', epost: epost.toUpperCase(), rolle: 'member' }), (await rad(A, ia.id)).navn, (await rad(A, ia.id)).konto_id],
            [{ ok: true }, 'Delt A2', kontoId]);
        await pool.query('UPDATE kontoer SET bekreftet = TRUE WHERE id = ?', [kontoC]);
        const flyttet = `flyttet-${r}@${B.slug}.local`;
        const flyttSvar = await usersRepo.oppdater(B.tenantId, ic.id, { navn: 'Annen', epost: flyttet, rolle: 'member' });
        const etterFlytt = await usersRepo.finnKontoVedEpost(flyttet);
        sjekk('alene i én organisasjon: adressen flyttes med kontoen, som må bekreftes på nytt',
            [flyttSvar, etterFlytt && etterFlytt.id === kontoC, etterFlytt && !!etterFlytt.bekreftet, await usersRepo.finnKontoVedEpost(annenEpost)],
            [{ ok: true }, true, false, null]);

        // Bare nøyaktig samme adresse er samme konto. Ellers kunne den som eier kåri@x.no, få en
        // passordlenke som setter passordet på kontoen til kari@x.no.
        const likEpost = `kari-${r}@${A.slug}.local`;
        const lik = await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'Kari', epost: likEpost, rolle: 'member' });
        await usersRepo.settPassordOgAktiver(lik.id, bcrypt.hashSync('karis-passord', 4), { bekreftet: true });
        const likKonto = (await rad(A, lik.id)).konto_id;
        const medAksent = likEpost.replace('kari', 'kåri');
        const medKelvin = likEpost.replace('kari', '\u212Aari');
        sjekk('store og små bokstaver er samme konto', (await usersRepo.finnKontoVedEpost(likEpost.toUpperCase())).id, likKonto);
        sjekk('en adresse med aksent eller et lignende tegn er IKKE samme konto',
            [await usersRepo.finnKontoVedEpost(medAksent), await usersRepo.finnKontoVedEpost(medKelvin)], [null, null]);
        const aksentRad = await usersRepo.opprettInvitasjon(B.tenantId, { navn: 'Kåri', epost: medAksent, rolle: 'member' });
        const kelvinRad = await usersRepo.opprettInvitasjon((await lagOrganisasjon('kelvin')).tenantId, { navn: 'Kelvin', epost: medKelvin, rolle: 'member' });
        await usersRepo.settPassordOgAktiver(aksentRad.id, bcrypt.hashSync('annet-passord', 4), { bekreftet: true });
        sjekk('...og et passord satt via den andre adressen rører ikke kontoen',
            [(await rad(B, aksentRad.id)).konto_id !== likKonto, (await usersRepo.finnVedId(kelvinRad.id)).konto_id !== likKonto, await usersRepo.sjekkKontoPassord(likKonto, 'karis-passord'), await usersRepo.sjekkKontoPassord(likKonto, 'annet-passord')],
            [true, true, true, false]);

        // SSO beviser adressen: et ubekreftet passord følger ikke med inn i flere organisasjoner.
        const ssoEpost = `sso-${r}@${A.slug}.local`;
        const sa = await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'SSO A', epost: ssoEpost });
        await usersRepo.settPassordOgAktiver(sa.id, bcrypt.hashSync('satt-av-admin', 4));
        const ssoKonto = (await rad(A, sa.id)).konto_id;
        sjekk('SSO i bare én organisasjon: passordet står',
            [await usersRepo.glemUbekreftetPassord(sa.id), await usersRepo.sjekkKontoPassord(ssoKonto, 'satt-av-admin')], [false, true]);
        const sb = await usersRepo.opprettInvitasjon(B.tenantId, { navn: 'SSO B', epost: ssoEpost });
        await usersRepo.aktiverViaSso(sb.id);
        sjekk('SSO i en ny organisasjon: et ubekreftet passord fra den første fjernes',
            [await usersRepo.glemUbekreftetPassord(sb.id), (await usersRepo.finnKonto(ssoKonto)).passord_hash], [true, null]);
        await usersRepo.settPassordOgAktiver(sa.id, bcrypt.hashSync('eget-passord', 4), { bekreftet: true });
        sjekk('...men et bekreftet passord står',
            [await usersRepo.glemUbekreftetPassord(sb.id), await usersRepo.sjekkKontoPassord(ssoKonto, 'eget-passord')], [false, true]);

        // Lagt til med kontoen man har.
        const C = await lagOrganisasjon('konto');
        const idC = await usersRepo.leggTilEksisterende(C.tenantId, kontoId, { navn: 'Delt C', epost, rolle: 'member' });
        const rc = await rad(C, idC);
        sjekk('lagt til med en eksisterende konto: aktiv med én gang, samme konto og passord',
            [rc.status, rc.konto_id === kontoId, rc.invite_token, Number(rc.andre_aktive)], ['active', true, null, 2]);

        // Sletting: kontoen forsvinner først med den siste raden.
        await usersRepo.slett(C.tenantId, idC);
        sjekk('slettet i én organisasjon: kontoen står, den brukes andre steder', !!(await usersRepo.finnKonto(kontoId)), true);
        await usersRepo.slett(A.tenantId, ib.id);
        sjekk('en annen organisasjons id sletter ingenting', !!(await rad(B, ib.id)), true);
        await usersRepo.slett(A.tenantId, ia.id);
        await usersRepo.slett(B.tenantId, ib.id);
        sjekk('slettet overalt: kontoen er borte', await usersRepo.finnKonto(kontoId), null);

        // En konto som står igjen etter at organisasjonen er slettet, starter på nytt når den gjenbrukes.
        const glemtEpost = `glemt-${r}@${C.slug}.local`;
        const ig = await usersRepo.opprettInvitasjon(C.tenantId, { navn: 'Glemt', epost: glemtEpost });
        await usersRepo.settPassordOgAktiver(ig.id, bcrypt.hashSync('gammelt-passord', 4), { bekreftet: true });
        await usersRepo.settTotpHemmelighet(C.tenantId, ig.id, 'gammel-hemmelighet');
        await usersRepo.aktiverTotp(C.tenantId, ig.id, '[]');
        await pool.query('DELETE FROM tenants WHERE id = ?', [C.tenantId]);
        const gammel = await usersRepo.finnKontoVedEpost(glemtEpost);
        sjekk('organisasjonen slettet: kontoen står igjen til timesjobben', [!!gammel, !!(gammel && gammel.passord_hash)], [true, true]);
        await usersRepo.opprettInvitasjon(A.tenantId, { navn: 'Glemt', epost: glemtEpost });
        const gjenbrukt = await usersRepo.finnKontoVedEpost(glemtEpost);
        sjekk('gjenbrukt: ingen arver passordet, bekreftelsen eller tofaktor',
            [gjenbrukt.id === gammel.id, gjenbrukt.passord_hash, !!gjenbrukt.bekreftet, !!gjenbrukt.totp_aktivert, gjenbrukt.totp_hemmelighet],
            [true, null, false, false, null]);

        // Ryddingen er avgrenset til id-ene den får (lærdommen fra 13. okt 2026).
        const [kanariRes] = await pool.query('INSERT INTO kontoer (epost) VALUES (?)', [`kanari-${r}@zz-test-kanari.local`]);
        const [forlattRes] = await pool.query('INSERT INTO kontoer (epost) VALUES (?)', [`forlatt-${r}@zz-test-kanari.local`]);
        const finnesKonto = async (id) => !!(await usersRepo.finnKonto(id));
        sjekk('ryddKontoer({ bare }) sletter bare de oppgitte, og bare de uten rader',
            [await usersRepo.ryddKontoer({ bare: [forlattRes.insertId, gjenbrukt.id] }), await finnesKonto(kanariRes.insertId), await finnesKonto(forlattRes.insertId), await finnesKonto(gjenbrukt.id)],
            [1, true, false, true]);
        sjekk('en tom liste sletter ingenting', [await usersRepo.ryddKontoer({ bare: [] }), await finnesKonto(kanariRes.insertId)], [0, true]);
        await usersRepo.ryddKontoer({ bare: [kanariRes.insertId] });

        // Master-adminens skjulte rader og rader uten e-post får ingen konto.
        const [skjult] = await pool.query("INSERT INTO users (tenant_id, navn, epost, rolle, status, skjult) VALUES (?, 'Skjult', ?, 'admin', 'active', TRUE)", [A.tenantId, `skjult-${r}@${A.slug}.local`]);
        sjekk('en skjult rad får ingen konto', [await usersRepo.kontoForRad(skjult.insertId), await usersRepo.finnKontoVedEpost(`skjult-${r}@${A.slug}.local`)], [null, null]);
        sjekk('uten e-post: ingen konto', await usersRepo.sikreKonto(A.tenantId, '  '), null);
    }

    // ---------------------------------------------------------------
    overskrift('Migrering 061: passordene flyttes til én konto per e-post');
    // ---------------------------------------------------------------
    {
        // En egen database med et navn testen lager selv, og som bare slettes ved det navnet.
        const fs = require('fs');
        const path = require('path');
        const crypto = require('crypto');
        const mysql = require('mysql2/promise');
        const { spawnSync } = require('child_process');
        const navn = `test_zzkonto_${crypto.randomBytes(3).toString('hex')}`;
        const tilkobling = {
            host: process.env.DB_HOST || '127.0.0.1',
            port: parseInt(process.env.DB_PORT || '3306', 10),
            user: process.env.DB_BRUKER,
            password: process.env.DB_PASSORD,
        };
        const tjener = await mysql.createConnection(tilkobling);
        let db = null;
        try {
            await tjener.query(`CREATE DATABASE \`${navn}\``);
            const migrert = spawnSync(process.execPath, [path.join(__dirname, 'migrate.js')], {
                env: { ...process.env, DB_NAVN: navn }, encoding: 'utf8', timeout: 120000,
            });
            sjekk('alle migreringene kjører på en tom database', [migrert.status, (migrert.stderr || '').trim()], [0, '']);
            db = await mysql.createConnection({ ...tilkobling, database: navn, multipleStatements: true });
            const harSmtpTabell = async () => {
                const [tabeller] = await db.query("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tenant_smtp_config'");
                return tabeller.length > 0;
            };
            sjekk('082: en ny database har ingen gammel SMTP-tabell', await harSmtpTabell(), false);
            // Gjenskap tabellen før testorganisasjonene legges inn, for testen av 062 under.
            await db.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', '012_tenant_smtp.sql'), 'utf8'));

            // Slik produksjonen faktisk så ut da 061 stoppet første gang: personradene med sorteringen
            // fra den gamle serveren, og en halvferdig kontotabell med databasens standard. Lokalt er
            // begge like, så feilen («Illegal mix of collations») viste seg ikke før utrullingen.
            await db.query('ALTER TABLE users MODIFY epost VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL');
            await db.query('ALTER TABLE kontoer MODIFY epost VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_ai_ci NOT NULL');
            await db.query("INSERT INTO kontoer (epost, passord_hash, totp_hemmelighet, totp_aktivert) VALUES ('per@eksempel.no', 'h-eldst', 'hemmelig', TRUE)");

            // Slik lå dataene før 061: passord og sperre på hver rad, ingen konto.
            const [t1] = await db.query("INSERT INTO tenants (slug, navn) VALUES ('en', 'En')");
            const [t2] = await db.query("INSERT INTO tenants (slug, navn) VALUES ('to', 'To')");
            const [t3] = await db.query("INSERT INTO tenants (slug, navn) VALUES ('tre', 'Tre')");
            const [td] = await db.query("INSERT INTO tenants (slug, navn, demo_utloper) VALUES ('demo-abc', 'Demo', NOW() + INTERVAL 1 DAY)");
            const person = (tenant, epost, felt = {}) => db.query(
                `INSERT INTO users (tenant_id, navn, epost, rolle, status, passord_hash, opprettet, feilede_innlogginger, totp_hemmelighet, totp_aktivert, skjult)
                 VALUES (?, 'P', ?, 'member', 'active', ?, ?, ?, ?, ?, ?)`,
                [tenant.insertId, epost, felt.hash || null, felt.opprettet || '2025-01-01', felt.feil || 0, felt.totp || null, !!felt.totp, !!felt.skjult]);
            const [nyest] = await person(t1, 'Per@Eksempel.no', { hash: 'h-nyest', opprettet: '2025-06-01', feil: 3 });
            const [eldst] = await person(t2, ' per@eksempel.no', { hash: 'h-eldst', opprettet: '2024-01-01', totp: 'hemmelig' });
            await person(t3, 'per@eksempel.no', { opprettet: '2023-01-01' });
            const [ola] = await person(t1, 'ola@eksempel.no');
            // En annen adresse, selv om en vanlig sortering regner den som lik.
            const [perAksent] = await person(t2, 'pér@eksempel.no', { hash: 'h-aksent', opprettet: '2022-01-01' });
            const [demo] = await person(td, 'per@eksempel.no', { hash: 'h-demo', opprettet: '2020-01-01' });
            const [skjult] = await person(t1, 'master@eksempel.no', { hash: 'h-master', skjult: true });
            await db.query("UPDATE users SET konto_id = NULL");

            const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '061_kontoer.sql'), 'utf8');
            await db.query(sql);
            const [kontoer] = await db.query('SELECT * FROM kontoer ORDER BY epost');
            const per = kontoer.find((k) => k.epost === 'per@eksempel.no');
            const [rader] = await db.query('SELECT id, tenant_id, konto_id, passord_hash, totp_hemmelighet, feilede_innlogginger FROM users ORDER BY id');
            const radFor = (res) => rader.find((x) => x.id === res.insertId);
            sjekk('én konto per e-post (små bokstaver, uten mellomrom), ikke for demoer og skjulte rader',
                kontoer.map((k) => k.epost).sort(), ['ola@eksempel.no', 'per@eksempel.no', 'pér@eksempel.no']);
            const [[kolonne]] = await db.query("SELECT COLLATION_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'kontoer' AND COLUMN_NAME = 'epost'");
            sjekk('kontoens e-post er utf8mb4_bin, også når tabellen fantes fra før', kolonne.c, 'utf8mb4_bin');
            const aksent = kontoer.find((k) => k.epost === 'pér@eksempel.no');
            const aksentRad = rader.find((x) => x.id === perAksent.insertId);
            sjekk('en adresse som bare er lik i en vanlig sortering, får sin egen konto og sitt eget passord',
                [aksent && aksent.passord_hash, aksentRad.konto_id === (aksent && aksent.id), aksentRad.konto_id === per.id], ['h-aksent', true, false]);
            sjekk('den ELDSTE raden med passord vinner — med sin tofaktor og sperreteller, og ingen er bekreftet',
                [per.passord_hash, per.totp_hemmelighet, !!per.totp_aktivert, per.feilede_innlogginger, kontoer.some((k) => k.bekreftet)],
                ['h-eldst', 'hemmelig', true, 0, false]);
            sjekk('alle tre radene til Per peker på kontoen; Ola har en konto uten passord',
                [rader.filter((x) => x.konto_id === per.id).length, kontoer.find((k) => k.epost === 'ola@eksempel.no').passord_hash, radFor(ola).konto_id !== null],
                [3, null, true]);
            sjekk('kopiene på radene er fjernet, demoen og den skjulte raden er urørt',
                [radFor(nyest).passord_hash, radFor(eldst).totp_hemmelighet, radFor(nyest).feilede_innlogginger, radFor(demo).passord_hash, radFor(demo).konto_id, radFor(skjult).passord_hash, radFor(skjult).konto_id],
                [null, null, 0, 'h-demo', null, 'h-master', null]);
            // 062: all e-post er felles fra 1.65. Bare den som hadde egen e-post på, sendte påminnelser, og slik skal det fortsette.
            await db.query("INSERT INTO tenant_settings (tenant_id, paaminnelse_dager, feed_nokkel, live_nokkel, kalender_domene) VALUES (?, 3, ?, ?, 'x'), (?, 3, ?, ?, 'x'), (?, 3, ?, ?, 'x'), (?, 3, ?, ?, 'x')",
                [t1.insertId, 'f1', 'l1', t2.insertId, 'f2', 'l2', t3.insertId, 'f3', 'l3', td.insertId, 'f4', 'l4']);
            await db.query("INSERT INTO tenant_smtp_config (tenant_id, aktivert, host) VALUES (?, TRUE, 'mail.x.no'), (?, FALSE, 'mail.y.no'), (?, TRUE, NULL)", [t1.insertId, t2.insertId, td.insertId]);
            await db.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', '062_paaminnelser_uten_egen_epost.sql'), 'utf8'));
            const fjernSmtp = fs.readFileSync(path.join(__dirname, '..', 'migrations', '082_fjern_tenant_smtp_config.sql'), 'utf8');
            await db.query(fjernSmtp);
            await db.query(fjernSmtp);
            sjekk('082: den gamle SMTP-tabellen fjernes og migreringen tåler å kjøres på nytt', await harSmtpTabell(), false);
            const [dager] = await db.query('SELECT tenant_id, paaminnelse_dager AS d FROM tenant_settings WHERE tenant_id IN (?) ORDER BY tenant_id', [[t1.insertId, t2.insertId, t3.insertId, td.insertId]]);
            sjekk('062–082: påminnelsesvalgene fra overgangen til smtp2go beholdes etter at tabellen er fjernet', dager.map((r) => r.d), [3, 0, 0, 0]);

            await db.query(sql);
            const [[{ n }]] = await db.query('SELECT COUNT(*) AS n FROM kontoer');
            const [[igjen]] = await db.query('SELECT passord_hash FROM kontoer WHERE epost = ?', ['per@eksempel.no']);
            sjekk('kjørt på nytt: ingenting endres', [Number(n), igjen.passord_hash], [3, 'h-eldst']);
        } finally {
            if (db) await db.end();
            await tjener.query(`DROP DATABASE IF EXISTS \`${navn}\``);
            await tjener.end();
        }
    }

    // ---------------------------------------------------------------
    overskrift('SSO: bare e-postadresser leverandøren står inne for');
    // ---------------------------------------------------------------
    {
        const oauth = require('../src/oauth');
        const path = require('path');
        const http = require('http');
        const express = require('express');
        const bcrypt = require('bcryptjs');
        const { lagOversetter } = require('../src/i18n');
        const nb = require('../locales/nb.json');
        const r = Math.random().toString(36).slice(2, 8);
        const b64 = (tekst) => Buffer.from(tekst).toString('base64url');
        const tokenAv = (krav) => `hode.${b64(JSON.stringify(krav))}.signatur`;

        sjekk('ID-tokenet leses, også med æøå', oauth.lesIdToken(tokenAv({ name: 'Åse Blåbær' })), { name: 'Åse Blåbær' });
        sjekk('et ødelagt ID-token gir null',
            ['', null, undefined, `x.${b64('{"a":1}')}`, `x.${b64('{"a":1}')}.y.z`, 'x.@@@.y', `x.${b64('"tekst"')}.y`, `x.${b64('[1]')}.y`, `x.${b64('null')}.y`].map((t) => oauth.lesIdToken(t)),
            Array(9).fill(null));

        const UBEKREFTET = { feil: 'ubekreftet' };
        // Med leverandørens faste id (v1.72): Googles `sub`, Microsofts katalog og bruker (`tid:oid`, små bokstaver).
        const KARI_G = { id: 'g-123', epost: 'kari@eksempel.no', navn: 'Kari' };

        // Google
        const google = (ekstra) => oauth.googleBruker({ sub: 'g-123', email: 'kari@eksempel.no', name: 'Kari', ...ekstra });
        sjekk('Google: bekreftet adresse godtas (boolsk og som tekst, begge er dokumentert), med kontoens faste id',
            [google({ email_verified: true }), google({ email_verified: 'true' })], [KARI_G, KARI_G]);
        sjekk('Google: uten fast id (sub): null', google({ email_verified: true, sub: undefined }), null);
        sjekk('Google: ikke bekreftet, eller uten svar, avvises',
            [google({ email_verified: false }), google({ email_verified: 'false' }), google({}), google({ email_verified: null })], Array(4).fill(UBEKREFTET));
        sjekk('Google: uten e-post eller uten svar: null', [oauth.googleBruker({ email_verified: true }), oauth.googleBruker(null)], [null, null]);

        // Microsoft
        const KLIENT = 'klient-id';
        const KATALOG = '11111111-2222-3333-4444-555555555555';
        const krav = (ekstra = {}) => ({ aud: KLIENT, exp: Math.floor(Date.now() / 1000) + 600, tid: KATALOG, oid: 'OID-1', email: 'kari@eksempel.no', name: 'Kari', ...ekstra });
        const KARI = { id: `${KATALOG}:oid-1`, epost: 'kari@eksempel.no', navn: 'Kari' };
        const ms = (k, tenant = 'common') => oauth.microsoftBruker(k, { clientId: KLIENT, tenant });
        sjekk('Microsoft felles inngang: xms_edov sant godtas',
            [true, 'true', 1, '1'].map((v) => ms(krav({ xms_edov: v }))), Array(4).fill(KARI));
        sjekk('Microsoft felles inngang: xms_edov usant avvises',
            [false, 'false', 0, '0', ''].map((v) => ms(krav({ xms_edov: v }))), Array(5).fill(UBEKREFTET));
        sjekk('Microsoft: uten xms_edov avvises alle de felles inngangene (uansett skrivemåte), også uten valg',
            ['common', 'organizations', 'consumers', ' COMMON ', '', null, undefined].map((t) => oauth.microsoftBruker(krav(), { clientId: KLIENT, tenant: t })),
            Array(7).fill(UBEKREFTET));
        sjekk('Microsoft egen katalog: uten xms_edov godtas (Directory ID og domenenavn)',
            [ms(krav(), KATALOG), ms(krav(), KATALOG.toUpperCase()), ms(krav(), 'menigheten.onmicrosoft.com')], [KARI, KARI, KARI]);
        sjekk('Microsoft egen katalog: xms_edov usant gjelder fortsatt',
            [ms(krav({ xms_edov: false }), KATALOG), ms(krav({ xms_edov: false }), 'menigheten.onmicrosoft.com')], [UBEKREFTET, UBEKREFTET]);
        sjekk('Microsoft: en annen katalog enn den valgte avvises, også med xms_edov',
            [ms(krav({ tid: '99999999-2222-3333-4444-555555555555' }), KATALOG), ms(krav({ tid: '99999999-2222-3333-4444-555555555555', xms_edov: true }), KATALOG), ms(krav({ tid: undefined }), KATALOG)],
            Array(3).fill(UBEKREFTET));
        sjekk('Microsoft: uten e-post avvises, og preferred_username brukes aldri i stedet',
            [ms(krav({ email: undefined, xms_edov: true })), ms(krav({ email: '  ', xms_edov: true })), ms(krav({ email: undefined, preferred_username: 'kari@eksempel.no', xms_edov: true }), KATALOG)],
            Array(3).fill(UBEKREFTET));
        sjekk('Microsoft: uten bruker-id (oid): null; uten katalog på en felles inngang: null', [ms(krav({ oid: undefined, xms_edov: true })), ms(krav({ tid: undefined, xms_edov: true }))], [null, null]);
        sjekk('Microsoft: samme oid i en annen katalog er en annen person', ms(krav({ tid: '99999999-2222-3333-4444-555555555555', xms_edov: true })).id, '99999999-2222-3333-4444-555555555555:oid-1');
        sjekk('Microsoft: feil mottaker, utløpt eller uten utløpstid: null',
            [ms(krav({ aud: 'annen-app', xms_edov: true })), ms(krav({ exp: Math.floor(Date.now() / 1000) - 1, xms_edov: true })), ms(krav({ exp: undefined, xms_edov: true })), ms(null),
                oauth.microsoftBruker(krav({ xms_edov: true, aud: undefined }), { clientId: undefined, tenant: 'common' })],
            Array(5).fill(null));

        // Hele veien gjennom den ekte ruten og de ekte malene, med leverandørene byttet ut. Alt annet
        // enn de kjente adressene kaster, så testen aldri kan nå en ekte leverandør.
        const S = await lagOrganisasjon('sso');
        const Annen = await lagOrganisasjon('ssoannen');
        const ssoOppsett = (microsoftTenant) => tenantsRepo.lagreSsoConfig(S.tenantId, {
            googleAktivert: true, googleClientId: 'g-klient', googleClientSecret: 'g-hemmelig',
            microsoftAktivert: true, microsoftClientId: KLIENT, microsoftClientSecret: 'm-hemmelig', microsoftTenant,
        });
        await ssoOppsett('common');
        const lagPerson = async (navn) => {
            const epost = `${navn}-${r}@${S.slug}.local`;
            await tenantsRepo.leggTilSsoEpost(S.tenantId, epost);
            const her = await usersRepo.opprettInvitasjon(S.tenantId, { navn, epost, rolle: 'member' });
            // Et passord en admin kan kjenne, på en konto som er i bruk i en annen organisasjon.
            const der = await usersRepo.opprettInvitasjon(Annen.tenantId, { navn, epost, rolle: 'member' });
            await usersRepo.settPassordOgAktiver(der.id, bcrypt.hashSync('kjent-av-admin', 4));
            return { epost, id: her.id };
        };
        const ms1 = await lagPerson('ms-en');
        const ms2 = await lagPerson('ms-to');
        const go = await lagPerson('go');
        const harPassord = async (p) => !!(await usersRepo.finn(S.tenantId, p.id)).passord_hash;
        const statusHer = async (p) => (await usersRepo.finn(S.tenantId, p.id)).status;

        let okt = {};
        const app = express();
        app.set('view engine', 'ejs');
        app.set('views', path.join(__dirname, '..', 'views'));
        app.locals.appVersjon = 'test';
        app.locals.jsonForScript = require('../src/helpers').jsonForScript;
        app.locals.eiendel = require('../src/eiendeler').eiendel;
        app.use(async (req, res, next) => {
            req.tenant = await tenantsRepo.hentTenantVedId(S.tenantId);
            req.session = okt;
            Object.assign(res.locals, { tenant: req.tenant, session: okt, t: lagOversetter('nb') });
            next();
        });
        app.use('/oauth', require('../src/routes/oauthCallback'));
        const tjener = app.listen(0, '127.0.0.1');
        await new Promise((ok) => tjener.once('listening', ok));

        const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
        const GOOGLE_INFO = 'https://openidconnect.googleapis.com/v1/userinfo';
        const msToken = (t) => `https://login.microsoftonline.com/${t}/oauth2/v2.0/token`;
        let svar = {};
        let kall = [];
        const ekteFetch = global.fetch;
        const ekteVarsel = console.warn;
        global.fetch = async (adresse) => {
            kall.push(String(adresse));
            if (!(adresse in svar)) throw new Error('uventet adresse');
            return { json: async () => svar[adresse] };
        };
        console.warn = () => {};
        const logg = (leverandor, svarene, state = 'tilstand') => new Promise((ok, avvis) => {
            okt = { oauthState: 'tilstand', oauthLeverandor: leverandor };
            svar = svarene;
            kall = [];
            http.get(`http://127.0.0.1:${tjener.address().port}/oauth/callback?state=${state}&code=kode`, (s) => {
                let tekst = '';
                s.setEncoding('utf8');
                s.on('data', (d) => { tekst += d; });
                s.on('end', () => ok({ status: s.statusCode, sted: s.headers.location, tekst }));
            }).on('error', avvis);
        });
        const feilTekst = (leverandor) => nb['innlogging.ssoUbekreftet'].replace('{leverandor}', leverandor);
        const msKrav = (p, ekstra = {}) => krav({ email: p.epost, name: 'Fra Microsoft', oid: `oid-${p.id}`, ...ekstra });
        const googleSvar = (epost, sub = `sub-${epost}`) => ({ [GOOGLE_TOKEN]: { access_token: 'a' }, [GOOGLE_INFO]: { sub, email: epost, name: 'Fra Google', email_verified: true } });
        try {
            const feilState = await logg('google', googleSvar(go.epost), 'noe-annet');
            sjekk('feil state: avvist før leverandøren i det hele tatt spørres',
                [feilState.tekst.includes(nb['innlogging.ssoUgyldig']), kall, !!okt.user], [true, [], false]);
            // En person med en ekte rad: uten listen ville hen kommet rett inn.
            const utenforEpost = `utenfor-${r}@${S.slug}.local`;
            const utenfor = await usersRepo.opprettInvitasjon(S.tenantId, { navn: 'Utenfor', epost: utenforEpost, rolle: 'member' });
            const ikkeTillatt = await logg('google', googleSvar(utenforEpost));
            sjekk('bekreftet adresse og en rad, men ikke på tillatelseslisten: avvist, og raden er urørt',
                [ikkeTillatt.tekst.includes(nb['innlogging.ssoIkkeTillatt'].replace('{epost}', utenforEpost)), !!okt.user, await statusHer(utenfor)], [true, false, 'invited']);
            const utenRadEpost = `uten-rad-${r}@${S.slug}.local`;
            await tenantsRepo.leggTilSsoEpost(S.tenantId, utenRadEpost);
            const utenRad = await logg('google', googleSvar(utenRadEpost));
            const deaktivert = await lagPerson('deaktivert');
            await usersRepo.settStatus(S.tenantId, deaktivert.id, 'disabled');
            const stengt = await logg('google', googleSvar(deaktivert.epost));
            sjekk('på listen, men ingen rad eller deaktivert rad: avvist',
                [utenRad.tekst.includes(nb['innlogging.ssoIkkeBruker'].replace('{epost}', utenRadEpost)), stengt.tekst.includes(nb['innlogging.ssoIkkeBruker'].replace('{epost}', deaktivert.epost)), !!okt.user, await statusHer(deaktivert)],
                [true, true, false, 'disabled']);
            sjekk('domenesjekken er grense-trygg',
                [oauth.tilgangOk('kari@wlg.no', [], ['wlg.no']), oauth.tilgangOk('kari@evilwlg.no', [], ['wlg.no']), oauth.tilgangOk('KARI@Wlg.No ', [], ['wlg.no']), oauth.tilgangOk('', ['a@b.no'], ['b.no'])],
                [true, false, true, false]);

            const gUbekreftet = await logg('google', { [GOOGLE_TOKEN]: { access_token: 'a' }, [GOOGLE_INFO]: { sub: 'sub-go', email: go.epost, email_verified: false } });
            sjekk('Google uten bekreftet adresse: feilsiden, ingen innlogging, raden og passordet urørt',
                [gUbekreftet.status, gUbekreftet.tekst.includes(feilTekst('Google')), !!okt.user, await statusHer(go), await harPassord(go)], [200, true, false, 'invited', true]);
            const gUtenToken = await logg('google', { [GOOGLE_TOKEN]: { error: 'invalid_grant' } });
            sjekk('Google uten token: «klarte ikke å bekrefte», ingen innlogging', [gUtenToken.tekst.includes(nb['innlogging.ssoBekreft']), !!okt.user], [true, false]);
            const gNede = await logg('google', {});
            sjekk('leverandøren svarer ikke: «klarte ikke å bekrefte», ingen innlogging', [gNede.tekst.includes(nb['innlogging.ssoBekreft']), !!okt.user], [true, false]);

            const mFelles = await logg('microsoft', { [msToken('common')]: { access_token: 'a', id_token: tokenAv(msKrav(ms1)) } });
            sjekk('Microsoft felles inngang uten xms_edov: feilsiden, ingen innlogging, raden og passordet urørt',
                [mFelles.tekst.includes(feilTekst('Microsoft')), !!okt.user, await statusHer(ms1), await harPassord(ms1)], [true, false, 'invited', true]);
            sjekk('Microsoft spør bare token-adressen: e-posten kommer fra samme token som xms_edov', kall, [msToken('common')]);
            const mUtenEpost = await logg('microsoft', { [msToken('common')]: { id_token: tokenAv(krav({ email: undefined, preferred_username: ms1.epost, xms_edov: true })) } });
            sjekk('Microsoft utelater e-posten: feilsiden, ikke brukernavnet i stedet', [mUtenEpost.tekst.includes(feilTekst('Microsoft')), !!okt.user], [true, false]);
            const mFeilApp = await logg('microsoft', { [msToken('common')]: { id_token: tokenAv(msKrav(ms1, { aud: 'annen-app', xms_edov: true })) } });
            const mUtenTok = await logg('microsoft', { [msToken('common')]: { access_token: 'a' } });
            sjekk('Microsoft med token til en annen app, eller uten ID-token: «klarte ikke å bekrefte»',
                [mFeilApp.tekst.includes(nb['innlogging.ssoBekreft']), mUtenTok.tekst.includes(nb['innlogging.ssoBekreft']), !!okt.user], [true, true, false]);

            const mInn = await logg('microsoft', { [msToken('common')]: { id_token: tokenAv(msKrav(ms1, { xms_edov: true })) } });
            sjekk('Microsoft med xms_edov: logget inn i denne organisasjonen, og raden er aktiv',
                [mInn.status, mInn.sted, okt.user && okt.user.id, okt.user && okt.user.tenantId, okt.user && okt.user.navn, await statusHer(ms1)],
                [302, `/t/${S.slug}/`, ms1.id, S.tenantId, 'Fra Microsoft', 'active']);
            sjekk('SSO gjelder bare denne organisasjonen, og et ubekreftet passord på kontoen er fjernet', [okt.konto, await harPassord(ms1)], [null, false]);

            await ssoOppsett(KATALOG);
            const mEgen = await logg('microsoft', { [msToken(KATALOG)]: { id_token: tokenAv(msKrav(ms2)) } });
            sjekk('egen katalog uten xms_edov: logget inn, via katalogens egen adresse',
                [mEgen.status, okt.user && okt.user.id, kall], [302, ms2.id, [msToken(KATALOG)]]);
            const mAnnen = await logg('microsoft', { [msToken(KATALOG)]: { id_token: tokenAv(msKrav(ms2, { tid: '99999999-2222-3333-4444-555555555555' })) } });
            sjekk('...men ikke fra en annen katalog', [mAnnen.tekst.includes(feilTekst('Microsoft')), !!okt.user], [true, false]);

            const gInn = await logg('google', googleSvar(go.epost, 'sub-go'));
            sjekk('Google med bekreftet adresse: logget inn i denne organisasjonen, uten å huske kontoen',
                [gInn.status, okt.user && okt.user.id, okt.konto, await statusHer(go)], [302, go.id, null, 'active']);

            // Leverandørens faste id (v1.72).
            sjekk('første innlogging kobler raden til leverandørens faste id',
                [await usersRepo.ssoKobling(S.tenantId, go.id, 'google'), await usersRepo.ssoKobling(S.tenantId, ms1.id, 'microsoft'), await usersRepo.ssoKobling(S.tenantId, ms2.id, 'microsoft')],
                ['sub-go', `${KATALOG}:oid-${ms1.id}`, `${KATALOG}:oid-${ms2.id}`]);
            const nyAdresse = `go-ny-${r}@${S.slug}.local`;
            await tenantsRepo.leggTilSsoEpost(S.tenantId, nyAdresse);
            const gEndret = await logg('google', googleSvar(nyAdresse, 'sub-go'));
            sjekk('samme konto hos Google med en ny e-post (på listen): fortsatt den samme raden', [gEndret.status, okt.user && okt.user.id], [302, go.id]);
            const gKapret = await logg('google', googleSvar(go.epost, 'sub-en-annen'));
            sjekk('en annen Google-konto som har fått den samme e-posten: avvist, ingen innlogging, koblingen står',
                [gKapret.tekst.includes(nb['innlogging.ssoAnnenKonto'].replace('{epost}', go.epost).replace('{leverandor}', 'Google')), !!okt.user, await usersRepo.ssoKobling(S.tenantId, go.id, 'google')],
                [true, false, 'sub-go']);
            await ssoOppsett('common');
            const mAnnenKatalog = await logg('microsoft', { [msToken('common')]: { id_token: tokenAv(msKrav(ms1, { xms_edov: true, tid: '99999999-2222-3333-4444-555555555555' })) } });
            sjekk('Microsoft: samme oid fra en annen katalog med den samme e-posten: avvist', [mAnnenKatalog.tekst.includes(nb['innlogging.ssoAnnenKonto'].replace('{epost}', ms1.epost).replace('{leverandor}', 'Microsoft')), !!okt.user], [true, false]);
            const mIgjen = await logg('microsoft', { [msToken('common')]: { id_token: tokenAv(msKrav(ms1, { xms_edov: true })) } });
            sjekk('...den riktige kommer inn som før', [mIgjen.status, okt.user && okt.user.id], [302, ms1.id]);
            // En person som bare er her (en delt konto kan ikke få ny e-post av admin, se «Kontoer»).
            const ene = await usersRepo.opprettInvitasjon(S.tenantId, { navn: 'Ene', epost: `ene-${r}@${S.slug}.local`, rolle: 'member' });
            await usersRepo.kobleSso(S.tenantId, ene.id, 'google', 'sub-ene');
            await usersRepo.oppdater(S.tenantId, ene.id, { navn: 'Ene', epost: `ene-ny-${r}@${S.slug}.local`, telefon: '', notat: '', rolle: 'member' });
            const utfallDelt = await usersRepo.oppdater(S.tenantId, go.id, { navn: 'Go', epost: `go-bytte-${r}@${S.slug}.local`, telefon: '', notat: '', rolle: 'member' });
            sjekk('ny e-post på raden: koblingen følger ikke med (og en delt konto beholder både e-post og kobling)',
                [await usersRepo.ssoKobling(S.tenantId, ene.id, 'google'), utfallDelt.feil, await usersRepo.ssoKobling(S.tenantId, go.id, 'google')], [null, 'epostDelt', 'sub-go']);
            await usersRepo.kobleSso(S.tenantId, ms2.id, 'google', 'sub-ms2');
            await usersRepo.fjernSsoKoblinger(S.tenantId, ms2.id);
            sjekk('fjern koblingene: alle leverandørene', [await usersRepo.ssoKobling(S.tenantId, ms2.id, 'google'), await usersRepo.ssoKobling(S.tenantId, ms2.id, 'microsoft')], [null, null]);
            sjekk('en kobling kan ikke lages til en rad i en annen organisasjon, og en id er ikke to rader',
                [await usersRepo.kobleSso(S.tenantId, (await usersRepo.hentAlle(Annen.tenantId))[0].id, 'google', 'sub-annen'), await usersRepo.kobleSso(S.tenantId, ms1.id, 'google', 'sub-go-tatt'), await usersRepo.kobleSso(S.tenantId, ms2.id, 'google', 'sub-go-tatt')],
                [false, true, false]);
        } finally {
            global.fetch = ekteFetch;
            console.warn = ekteVarsel;
            tjener.close();
        }
    }

    // ---------------------------------------------------------------
    overskrift('Bak Cloudflare: den ekte adressen, også med forfalskninger i kjeden');
    // ---------------------------------------------------------------
    {
        const express = require('express');
        const http = require('http');
        const { config: appConfig } = require('../src/config');
        const app = express();
        app.set('trust proxy', appConfig.trustProxy);
        app.get('/ip', (req, res) => res.json({ ip: req.ip, protokoll: req.protocol }));
        const tjener = app.listen(0, '127.0.0.1');
        await new Promise((ok) => tjener.once('listening', ok));
        const spor = (xff, proto) => new Promise((ok, avvis) => {
            http.get({ host: '127.0.0.1', port: tjener.address().port, path: '/ip', headers: { 'X-Forwarded-For': xff, 'X-Forwarded-Proto': proto || 'https' } }, (s) => {
                let tekst = '';
                s.on('data', (d) => { tekst += d; });
                s.on('end', () => ok(JSON.parse(tekst)));
            }).on('error', avvis);
        });
        try {
            sjekk('uten Cloudflare: den nginx så', (await spor('6.6.6.6')).ip, '6.6.6.6');
            sjekk('via Cloudflare (IPv4): den besøkende, ikke Cloudflare', (await spor('5.5.5.5, 173.245.48.7')).ip, '5.5.5.5');
            sjekk('via Cloudflare (IPv6)', (await spor('2001:db8::1, 2606:4700::1')).ip, '2001:db8::1');
            sjekk('alle områdene virker: siste IPv4 og siste IPv6', [(await spor('5.5.5.5, 131.0.72.9')).ip, (await spor('5.5.5.5, 2c0f:f248::9')).ip], ['5.5.5.5', '5.5.5.5']);
            sjekk('den besøkende forfalsker en adresse, via Cloudflare: forfalskningen hjelper ikke', (await spor('9.9.9.9, 5.5.5.5, 162.158.1.1')).ip, '5.5.5.5');
            sjekk('forfalsker en Cloudflare-adresse og går rett på serveren: den ekte adressen', (await spor('5.5.5.5, 173.245.48.7, 6.6.6.6')).ip, '6.6.6.6');
            sjekk('en adresse like utenfor Cloudflare teller ikke som Cloudflare', (await spor('5.5.5.5, 173.245.64.1')).ip, '173.245.64.1');
            sjekk('protokollen kommer fra proxyen', (await spor('6.6.6.6', 'https')).protokoll, 'https');
        } finally {
            tjener.close();
        }
    }

    // ---------------------------------------------------------------
    overskrift('Helsesjekken: 503 når databasen ikke svarer');
    // ---------------------------------------------------------------
    {
        const { lagHelsesjekk } = require('../src/helsesjekk');
        const kall = async (hs) => {
            const svar = { status: null, tekst: null, hoder: {} };
            const res = {
                set(k, v) { svar.hoder[k] = v; return res; },
                status(s) { svar.status = s; return res; },
                type() { return res; },
                send(t) { svar.tekst = t; return res; },
            };
            await hs({}, res);
            return svar;
        };
        let klokke = 0;
        let antall = 0;
        let oppfor = 'ok';
        const hs = lagHelsesjekk({
            tidsgrenseMs: 50,
            hurtigbufferMs: 1000,
            naa: () => klokke,
            sporring: () => {
                antall++;
                if (oppfor === 'feil') return Promise.reject(new Error('nede'));
                if (oppfor === 'henger') return new Promise((ok) => setTimeout(ok, 500));
                return Promise.resolve();
            },
        });
        const forste = await kall(hs);
        sjekk('databasen svarer → 200 «ok», aldri hurtigbufret hos nettleseren',
            [forste.status, forste.tekst, forste.hoder['Cache-Control']], [200, 'ok', 'no-store']);
        await Promise.all([kall(hs), kall(hs), kall(hs)]);
        sjekk('innenfor hurtigbufferet: ingen nye spørringer', antall, 1);
        const stille = console.error;
        console.error = () => {};
        try {
            oppfor = 'feil';
            klokke += 1000;
            const nede = await kall(hs);
            sjekk('databasen feiler → 503', [nede.status, nede.tekst, antall], [503, 'db', 2]);
            oppfor = 'henger';
            klokke += 1000;
            const t0 = Date.now();
            const henger = await kall(hs);
            sjekk('databasen henger → 503 etter tidsgrensen, ikke når den svarer til slutt',
                [henger.status, Date.now() - t0 < 400], [503, true]);
            klokke += 1000;
            oppfor = 'henger';
            const samtidige = await Promise.all([kall(hs), kall(hs)]);
            sjekk('samtidige forespørsler deler én spørring', [samtidige.map((s) => s.status), antall], [[503, 503], 4]);
        } finally {
            console.error = stille;
        }
        oppfor = 'ok';
        klokke += 1000;
        sjekk('databasen tilbake → 200 igjen', (await kall(hs)).status, 200);
    }

    // ---------------------------------------------------------------
    overskrift('Statiske filer: avtrykk i adressen, langt hurtigbuffer bare med riktig avtrykk');
    // ---------------------------------------------------------------
    {
        const fs = require('fs');
        const path = require('path');
        const crypto = require('crypto');
        const { eiendel, settHurtigbuffer, ETT_AAR } = require('../src/eiendeler');
        const PUBLIC = path.join(__dirname, '..', 'public');
        const sha = (fil) => crypto.createHash('sha256').update(fs.readFileSync(fil)).digest('hex').slice(0, 10);
        sjekk('avtrykket er innholdets SHA-256', eiendel('/style.css'), `/style.css?v=${sha(path.join(PUBLIC, 'style.css'))}`);
        sjekk('en fil som ikke finnes, og en sti ut av public/, står urørt',
            [eiendel('/finnes-ikke.js'), eiendel('/../server.js'), eiendel('style.css')], ['/finnes-ikke.js', '/../server.js', 'style.css']);
        // En egen fil i public/ med et navn bare testen bruker, slettet i finally.
        const navn = `zz-test-eiendel-${crypto.randomBytes(3).toString('hex')}.txt`;
        const fil = path.join(PUBLIC, navn);
        try {
            fs.writeFileSync(fil, 'første');
            const for1 = eiendel('/' + navn);
            fs.writeFileSync(fil, 'andre innhold');
            const etter = eiendel('/' + navn);
            sjekk('avtrykket følger innholdet når fila endres (uten omstart)', [for1 !== etter, etter], [true, `/${navn}?v=${sha(fil)}`]);
            const hode = (v) => {
                const hoder = {};
                settHurtigbuffer({ req: { query: v === undefined ? {} : { v } }, setHeader: (k, x) => { hoder[k] = x; } }, fil);
                return hoder['Cache-Control'] || null;
            };
            sjekk('et år bare når ?v= er avtrykket fila har nå', [
                hode(sha(fil)), hode(for1.split('=')[1]), hode('tull'), hode(undefined), hode([sha(fil), 'x']),
            ], [ETT_AAR, null, null, null, null]);
            // Skriftfilene (v1.90) har versjonen i navnet, så de får et år uten avtrykk. Bare .woff2 i public/fonter.
            const utenAvtrykk = (sti) => {
                const hoder = {};
                settHurtigbuffer({ req: { query: {} }, setHeader: (k, x) => { hoder[k] = x; } }, path.join(PUBLIC, sti));
                return hoder['Cache-Control'] || null;
            };
            sjekk('skriftfilene får et år ut fra navnet; ikke lisensen, og ikke en fil utenfor public/fonter',
                [utenAvtrykk('fonter/fraunces-latin-v38.woff2'), utenAvtrykk('fonter/OFL-fraunces.txt'), utenAvtrykk('fonterx/a-v1.woff2'), utenAvtrykk('a-v1.woff2')],
                [ETT_AAR, null, null, null]);
        } finally {
            fs.rmSync(fil, { force: true });
        }
    }

    // ---------------------------------------------------------------
    overskrift('Personvernerklæringen, vilkårene og databehandleravtalen (src/juss.js)');
    // ---------------------------------------------------------------
    {
        const fs = require('fs');
        const path = require('path');
        const juss = require('../src/juss');
        const { config: appConfig } = require('../src/config');
        const dok = (linjer, tekst) => juss.lesTekst(`---\n${linjer.join('\n')}\n---\n\n${tekst}`);
        const HODE = ['tittel: Test', 'versjon: 1.0', 'gjelder-fra: 2026-12-01', 'status: publisert'];
        const uten = (felt) => HODE.filter((l) => !l.startsWith(felt + ':'));

        // Publisert bare når alt er på plass. Ellers er dokumentet et utkast, uten side og uten lenker.
        sjekk('publisert: status, tittel, versjon, en ekte dato og ingenting igjen i klammer', dok(HODE, 'Tekst.').publisert, true);
        sjekk('...ikke uten status, med en annen status, uten tittel, uten versjon eller uten dato', [
            dok(uten('status'), 'x').publisert, dok([...uten('status'), 'status: klar'], 'x').publisert, dok(uten('tittel'), 'x').publisert,
            dok(uten('versjon'), 'x').publisert, dok(uten('gjelder-fra'), 'x').publisert,
        ], [false, false, false, false, false]);
        sjekk('...ikke med en dato som ikke finnes (30. februar) eller som er skrevet på en annen måte', [
            dok([...uten('gjelder-fra'), 'gjelder-fra: 2026-02-30'], 'x').publisert, dok([...uten('gjelder-fra'), 'gjelder-fra: 1.12.2026'], 'x').publisert,
            dok([...uten('gjelder-fra'), 'gjelder-fra: 2026-02-30'], 'x').gjelderFra,
        ], [false, false, '']);
        const apent = dok(HODE, 'Beholdes i [AVKLARES: antall dager]. Sted: [FYLL INN]. Fra [DATO]. In English [TO BE DECIDED: x].');
        sjekk('...og ikke med noe igjen i klammer, som alle listes', [apent.publisert, apent.apne.length, apent.apne[0]], [false, 4, '[AVKLARES: antall dager]']);
        sjekk('vanlige klammer i teksten teller ikke: [1], [se over] og en lenke', dok(HODE, 'Se [1] og [se over] og [lenke](/vilkar).').apne, []);
        sjekk('en fil uten linjene øverst er et utkast', [juss.lesTekst('Bare tekst.').publisert, juss.lesTekst('Bare tekst.').status], [false, 'utkast']);

        // Markdown-leseren: alt escapes, og bare trygge lenker blir lenker.
        const h = (md) => juss.tilHtml(md).html;
        sjekk('avsnitt, overskrifter, lister, tabell, fet, kode og skillelinje',
            h('Første\nlinje.\n\n## Del én\n\n### Under\n\n- a\n- **b**\n\n1. en\n2. to\n\n| A | B |\n|---|---|\n| `x` | y |\n\n---\n'),
            '<p>Første linje.</p>\n<h2 id="del-1">Del én</h2>\n<h3>Under</h3>\n<ul><li>a</li><li><strong>b</strong></li></ul>\n<ol><li>en</li><li>to</li></ol>\n'
            + '<div class="juss-tabell"><table><thead><tr><th scope="col">A</th><th scope="col">B</th></tr></thead><tbody><tr><td><code>x</code></td><td>y</td></tr></tbody></table></div>\n<hr>');
        sjekk('kodeblokker (v1.91) står som de er og escapes, også med # og | inni, og stenges ved slutten av teksten',
            [h('```\n# x\n<b>a</b> | b |\n```'), h('Før\n```\nåpen')], ['<pre><code># x\n&lt;b&gt;a&lt;/b&gt; | b |</code></pre>', '<p>Før</p>\n<pre><code>åpen</code></pre>']);
        sjekk('overskriftene får hver sin id, til innholdslista', juss.tilHtml('## A\n\n## B\n\n### C\n\n## D').overskrifter, [{ id: 'del-1', tekst: 'A' }, { id: 'del-2', tekst: 'B' }, { id: 'del-3', tekst: 'D' }]);
        const farlig = h('<script>alert(1)</script>\n\n## <img src=x onerror=alert(1)>\n\n- <b>x</b>\n\n| <i>a</i> |\n|---|\n| "<u>b</u>" |\n\n[<s>x</s>](/vilkar)');
        sjekk('HTML i teksten escapes: i avsnitt, overskrift, punkt, celle og lenketekst', [
            /<(script|img|b|i|u|s)\b/.test(farlig), farlig.includes('&lt;script&gt;alert(1)&lt;/script&gt;'),
            farlig.includes('<a href="/vilkar">&lt;s&gt;x&lt;/s&gt;</a>'), farlig.includes('&quot;&lt;u&gt;b&lt;/u&gt;&quot;'),
        ], [false, true, true, true]);
        const lenker = (md) => [...h(md).matchAll(/<a href="([^"]*)">/g)].map((m) => m[1]);
        sjekk('lenker: bare til egne sider, https og e-post',
            lenker('[a](/vilkar) [b](https://www.datatilsynet.no) [c](mailto:post@wlg.no) [d](/personvern#del-2)'),
            ['/vilkar', 'https://www.datatilsynet.no', 'mailto:post@wlg.no', '/personvern#del-2']);
        sjekk('...ikke javascript:, data:, http:, en annen vert uten protokoll, eller en adresse uten skråstrek først',
            lenker('[a](javascript:alert(1)) [b](data:text/html,x) [c](http://x.no) [d](//x.no) [e](//2130706433) [f](vilkar) [g](JAVASCRIPT:alert(1))'), []);
        const anforsel = h('[x](/x"onclick="y) [z](https://x.no/"onmouseover="y)');
        sjekk('...og et anførselstegn i adressen kommer aldri ut av attributtet', [/on(click|mouseover)="/.test(anforsel), (anforsel.match(/"/g) || []).length % 2], [false, 0]);

        // Lenkene og godkjenningen, med testens egne dokumenter i stedet for dem i juss/.
        const { lagJussMappe } = require('./testhjelp');
        const m = lagJussMappe();
        const forrigeMappe = process.env.JUSS_MAPPE;
        const forrigeBase = appConfig.baseUrlOverride;
        process.env.JUSS_MAPPE = m.mappe;
        appConfig.baseUrlOverride = '';
        try {
            sjekk('alt publisert: lenkene på norsk og engelsk, i fast rekkefølge',
                [juss.publiserte('nb').map((l) => l.href), juss.publiserte('en').map((l) => l.href)], [['/personvern', '/vilkar', '/databehandleravtale'], ['/privacy', '/terms', '/dpa']]);
            sjekk('appens åtte språk: norsk for norsk, engelsk for alle andre', ['nb', 'en', 'de', 'uk'].map((s) => juss.lenke('personvern', s).href), ['/personvern', '/privacy', '/privacy', '/privacy']);
            appConfig.baseUrlOverride = 'https://showflow.test/';
            sjekk('med BASE_URL er adressen hel, så lenken virker fra en menighets eget domene', juss.lenke('personvern', 'nb').href, 'https://showflow.test/personvern');
            appConfig.baseUrlOverride = '';
            m.sett('personvern', 'en', { status: 'utkast' });
            sjekk('finnes dokumentet bare på norsk, får de andre språkene den norske',
                [juss.lenke('personvern', 'de').href, juss.publiserte('en').map((l) => l.nokkel)], ['/personvern', ['vilkar', 'databehandleravtale']]);
            m.sett('personvern', 'nb', { status: 'utkast' });
            sjekk('et utkast har ingen lenke', [juss.lenke('personvern', 'nb'), juss.lenke('personvern', 'en'), juss.publiserte('nb').map((l) => l.nokkel)], [null, null, ['vilkar', 'databehandleravtale']]);
            sjekk('godkjenningen: vilkårene og databehandleravtalen, med versjonene',
                [juss.forAksept('nb').tekst, juss.forAksept('nb').vilkar.href, juss.forAksept('en').databehandleravtale.href], ['vilkår 1.0, databehandleravtale 1.0', '/vilkar', '/dpa']);
            m.sett('vilkar', 'nb', { versjon: '2.1' });
            sjekk('...versjonen følger dokumentet', juss.forAksept('nb').tekst, 'vilkår 2.1, databehandleravtale 1.0');
            m.sett('databehandleravtale', 'nb', { status: 'utkast' });
            m.sett('databehandleravtale', 'en', { status: 'utkast' });
            sjekk('...og mangler ett av de to, er det ingenting å godta', [juss.forAksept('nb'), juss.forAksept('en')], [null, null]);
            m.alle();
            m.sett('vilkar', 'nb', { tekst: 'Prisen er [AVKLARES: pris].' });
            sjekk('et dokument merket publisert med noe igjen i klammer er likevel et utkast',
                [juss.les('vilkar', 'nb').status, juss.les('vilkar', 'nb').publisert, juss.lenke('vilkar', 'nb').sprak, juss.publiserte('nb').map((l) => l.nokkel)],
                ['publisert', false, 'en', ['personvern', 'databehandleravtale']]);
            // To filer ved siden av språkmappene, så en manglende sjekk av dokument eller språk faktisk ville funnet noe.
            const utenfor = '---\ntittel: Utenfor\nversjon: 1\ngjelder-fra: 2026-01-01\nstatus: publisert\n---\n\nUtenfor.\n';
            fs.writeFileSync(path.join(m.mappe, 'hemmelig.md'), utenfor);
            fs.writeFileSync(path.join(m.mappe, 'vilkar.md'), utenfor);
            sjekk('ukjent dokument eller språk: ingenting, heller ikke en fil utenfor språkmappene',
                [juss.les('finnes-ikke', 'nb'), juss.les('vilkar', 'de'), juss.les('../hemmelig', 'nb'), juss.les('vilkar', '.')], [null, null, null, null]);
            sjekk('datoen på sidens språk', [juss.datoTekst('2026-12-01', 'nb'), juss.datoTekst('2026-12-01', 'en'), juss.datoTekst('tull', 'nb')], ['1. desember 2026', '1 December 2026', '']);
        } finally {
            if (forrigeMappe === undefined) delete process.env.JUSS_MAPPE;
            else process.env.JUSS_MAPPE = forrigeMappe;
            appConfig.baseUrlOverride = forrigeBase;
            m.fjern();
        }
        sjekk('testens mappe er borte, og de ekte dokumentene leses igjen', [fs.existsSync(m.mappe), !!juss.les('vilkar', 'nb')], [false, true]);

        // De ekte dokumentene i juss/: begge språk, samme oppbygning, og tallene i teksten er kodens egne.
        const ekte = (nokkel, sprak) => juss.les(nokkel, sprak);
        const alle = juss.DOKUMENTER.flatMap((d) => juss.SPRAK.map((s) => ekte(d.nokkel, s)));
        sjekk('hvert dokument finnes på norsk og engelsk', alle.map((d) => !!d), alle.map(() => true));
        const form = (d) => [d.overskrifter.length, ...['<table>', '<tr>', '<li>', '<h3>', '<a href'].map((kode) => d.html.split(kode).length - 1)];
        sjekk('...med samme oppbygning på begge språk (overskrifter, tabeller, rader, punkter, lenker)',
            juss.DOKUMENTER.map((d) => form(ekte(d.nokkel, 'en'))), juss.DOKUMENTER.map((d) => form(ekte(d.nokkel, 'nb'))));
        sjekk('...samme status, versjon, dato og antall åpne punkter på begge språk',
            juss.DOKUMENTER.map((d) => { const x = ekte(d.nokkel, 'en'); return [x.status, x.versjon, x.gjelderFra, x.apne.length]; }),
            juss.DOKUMENTER.map((d) => { const x = ekte(d.nokkel, 'nb'); return [x.status, x.versjon, x.gjelderFra, x.apne.length]; }));
        sjekk('et dokument som er merket publisert, ER publisert: ingenting står igjen i klammer, og datoen er satt',
            alle.filter((d) => d.status === 'publisert' && !d.publisert).map((d) => `${d.sprak}/${d.nokkel}: ${d.apne.join(' ') || 'tittel, versjon eller dato mangler'}`), []);
        // Kodeblokkene (API-dokumentasjonen) står som de er, så de tas ut først.
        sjekk('ingen rå Markdown igjen i sidene', alle.filter((d) => /\*\*|\]\(|(^|\n)#|(^|\n)\|/.test(d.html.replace(/<pre>[\s\S]*?<\/pre>/g, ''))).map((d) => `${d.sprak}/${d.nokkel}`), []);
        sjekk('lenkene mellom dokumentene går til sider som finnes på samme språk',
            alle.flatMap((d) => [...d.html.matchAll(/<a href="(\/[^"#]*)/g)].map((treff) => treff[1])
                .filter((sti) => !juss.DOKUMENTER.some((x) => x.sti[d.sprak] === sti)).map((sti) => `${d.sprak}/${d.nokkel}: ${sti}`)), []);
        const ren = (nokkel, sprak) => ekte(nokkel, sprak).html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        const proveperiode = require('../src/proveperiode');
        const demoModul = require('../src/demo');
        const henvendelserRepo = require('../src/repos/henvendelser');
        const serverKode = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
        sjekk('tallene i dokumentene er kodens egne: prøveperioden, slettingen etter den, demoen, henvendelsene, besøksstatistikken og innloggingen', [
            ren('vilkar', 'nb').includes(`varer i ${proveperiode.PROVE_DAGER} dager`), ren('vilkar', 'en').includes(`lasts ${proveperiode.PROVE_DAGER} days`),
            ren('vilkar', 'nb').includes(`slettes innholdet ${proveperiode.SLETT_ETTER_DAGER} dager etter`), ren('vilkar', 'en').includes(`deleted ${proveperiode.SLETT_ETTER_DAGER} days after`),
            ren('personvern', 'nb').includes(`slettes etter ${demoModul.VARIGHET_TIMER} timer`), ren('personvern', 'en').includes(`deleted after ${demoModul.VARIGHET_TIMER} hours`),
            henvendelserRepo.LAGRES_DAGER === 730 && ren('personvern', 'nb').includes('To år etter siste melding') && ren('personvern', 'en').includes('Two years after the last message'),
            // Besøksstatistikken (v1.102): radene i to år, koden og nøkkelen til dagen etter (src/repos/besok.js#rydd).
            require('../src/repos/besok').LAGRES_DAGER === 730 && ren('personvern', 'nb').includes('Koden og nøkkelen slettes dagen etter')
                && ren('personvern', 'nb').includes('Resten, uten noe som peker på deg, i to år') && ren('personvern', 'en').includes('The code and the key are deleted the day after')
                && ren('personvern', 'en').includes('The rest, with nothing that points to you, for two years'),
            /name: 'tk_sesjon'/.test(serverKode) && /maxAge: 30 \* 24 \* 60 \* 60 \* 1000/.test(serverKode)
                && ren('personvern', 'nb').includes('tk_sesjon holder deg innlogget i inntil 30 dager') && ren('personvern', 'en').includes('tk_sesjon keeps you signed in for up to 30 days'),
        ], [true, true, true, true, true, true, true, true, true]);
        const W = require('../src/webhooks');
        const I = require('../src/repos/integrasjoner');
        const styringRepoForDok = require('../src/repos/styring');
        const G = require('../src/routes/apiData').GRENSER;
        const [apiNb, apiEn] = [ren('api', 'nb'), ren('api', 'en')];
        sjekk('API-dokumentasjonen sier det koden gjør: forsøkene, stopp, rydding, grensene og hendelsene (v1.91)', [
            W.VENT_MIN.join(',') === '1,5,30,120,360,1440' && apiNb.includes('etter 1 minutt, 5 minutter, 30 minutter, 2 timer, 6 timer og 24 timer')
                && apiEn.includes('after 1 minute, 5 minutes, 30 minutes, 2 hours, 6 hours and 24 hours'),
            apiNb.includes(`Feiler ${W.STOPP_ETTER} meldinger på rad`) && apiEn.includes(`If ${W.STOPP_ETTER} messages in a row fail`),
            apiNb.includes(`slettes etter ${W.LAGRES_DAGER} dager`) && apiEn.includes(`deleted after ${W.LAGRES_DAGER} days`),
            apiNb.includes(`${G.MAKS_PER_MINUTT} forespørsler i minuttet per nøkkel`) && apiEn.includes(`${G.MAKS_PER_MINUTT} requests per minute per key`),
            apiNb.includes(`${G.MAKS_FEIL_PER_MINUTT} feil i minuttet`) && apiEn.includes(`${G.MAKS_FEIL_PER_MINUTT} errors per minute`),
            apiNb.includes(`Høyst ${I.MAKS_NOKLER} nøkler og ${I.MAKS_WEBHOOKS} webhooks`) && apiEn.includes(`At most ${I.MAKS_NOKLER} keys and ${I.MAKS_WEBHOOKS} webhooks`),
            apiNb.includes(`høyst ${G.MAKS_DAGER} dager og ${G.MAKS_MOTER} møter`) && apiEn.includes(`at most ${G.MAKS_DAGER} days and ${G.MAKS_MOTER} services`),
            W.HENDELSER.every((x) => apiNb.includes(x) && apiEn.includes(x)) && I.OMFANG.every((x) => apiNb.includes(x) && apiEn.includes(x)),
        ], [true, true, true, true, true, true, true, true]);
        // Tabellene skal være NØYAKTIG det koden har: et navn som står et annet sted i teksten, er ikke nok.
        // Dokumentet har to API-er (v1.96): lese-API-et og, under den siste overskriften «Stream Deck …», live-API-et.
        // Hver tabell sjekkes bare mot sin egen del, ellers ville en kode i den ene tabellen dekket over at den manglet i den andre.
        const deler = (sprak) => {
            const biter = ekte('api', sprak).html.split(/(?=<h2 )/);
            const live = biter.filter((b) => /^<h2 id="del-\d+">Stream Deck/.test(b));
            return { live: live.join(''), resten: biter.filter((b) => !live.includes(b)).join(''), antallLive: live.length };
        };
        const tabell = (sprak, re, del = 'resten') => [...deler(sprak)[del].matchAll(re)].map((x) => x.slice(1).join(':'));
        const HENDELSE_RAD = /<tr><td><code>([a-z]+\.[a-z]+)<\/code><\/td>/g;
        const FEIL_RAD = /<tr><td><code>([a-z-]+)<\/code><\/td><td>(\d{3})<\/td>/g;
        // Lese- og skrive-API-et (v1.98) har én feiltabell, så kodene fra begge filene.
        const koderI = (...filer) => {
            const kilde = filer.map((fil) => fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', fil), 'utf8')).join('\n');
            return [...new Set([...kilde.matchAll(/feil\(res, (\d{3}), '([a-z-]+)'/g)].map((x) => `${x[2]}:${x[1]}`))].sort();
        };
        const koderIKoden = koderI('apiData.js', 'apiSkriv.js');
        sjekk('API-dokumentasjonen: hendelsestabellen er hendelsene koden har, og feiltabellen feilkodene med status, på begge språk', [
            tabell('nb', HENDELSE_RAD), tabell('en', HENDELSE_RAD), tabell('nb', FEIL_RAD).sort(), tabell('en', FEIL_RAD).sort(), koderIKoden.length >= 7,
        ], [W.HENDELSER, W.HENDELSER, koderIKoden, koderIKoden, true]);
        const SG = require('../src/routes/apiSkriv').GRENSER;
        const tusen = (n, skille) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, skille);
        sjekk('...og skrive-API-et (v1.98): feilkodene fra begge filene, og grensene er kodens egne', [
            koderI('apiSkriv.js').length >= 8 && koderI('apiSkriv.js').every((k) => koderIKoden.includes(k)),
            SG.MAKS_KROPP === '1mb' && apiNb.includes('høyst 1 MB') && apiEn.includes('at most 1 MB'),
            apiNb.includes(`høyst ${tusen(SG.MAKS_TEKST, ' ')} tegn`) && apiEn.includes(`at most ${tusen(SG.MAKS_TEKST, ',')} characters`),
            apiNb.includes(`høyst ${tusen(SG.MAKS_INFORMASJON, ' ')} tegn`) && apiEn.includes(`at most ${tusen(SG.MAKS_INFORMASJON, ',')} characters`),
            apiNb.includes(`Høyst ${SG.MAKS_SANGER_PER_SYNK} sanger per synkronisering`) && apiEn.includes(`At most ${SG.MAKS_SANGER_PER_SYNK} songs per sync`),
            ['moter-skriv', 'sanger-skriv'].every((o) => I.OMFANG.includes(o)),
        ], [true, true, true, true, true, true]);
        const liveKoder = koderI('api.js');
        sjekk('...og Stream Deck-delen (v1.96): én del på hvert språk, og feiltabellen er nøyaktig kodene i src/routes/api.js med status', [
            deler('nb').antallLive, deler('en').antallLive, tabell('nb', FEIL_RAD, 'live').sort(), tabell('en', FEIL_RAD, 'live').sort(), liveKoder.length >= 9,
        ], [1, 1, liveKoder, liveKoder, true]);
        const LG = require('../src/routes/api').GRENSER;
        const [liveNb, liveEn] = ['nb', 'en'].map((sprak) => deler(sprak).live.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
        sjekk('...grensene der er kodens egne, og 90 og 60 sekunder er styringens', [
            liveNb.includes(`${LG.MAKS_PER_MINUTT} forespørsler i minuttet per person`) && liveEn.includes(`${LG.MAKS_PER_MINUTT} requests per minute per person`),
            liveNb.includes(`${LG.MAKS_PER_IP} forespørsler i minuttet fra samme adresse`) && liveEn.includes(`${LG.MAKS_PER_IP} requests per minute from the same address`),
            liveNb.includes(`${LG.MAKS_FEIL_PER_MINUTT} forsøk med feil nøkkel i minuttet`) && liveEn.includes(`${LG.MAKS_FEIL_PER_MINUTT} attempts with a wrong key per minute`),
            liveNb.includes(`vært borte i ${styringRepoForDok.BORTE_SEK} sekunder`) && liveEn.includes(`away for ${styringRepoForDok.BORTE_SEK} seconds`),
            liveNb.includes(`får de den etter ${styringRepoForDok.TIDSFRIST_SEK} sekunder`) && liveEn.includes(`they get it after ${styringRepoForDok.TIDSFRIST_SEK} seconds`),
        ], [true, true, true, true, true]);
    }

    // ---------------------------------------------------------------
    overskrift('Tidsbruk og beskjed til sceneklokka (v1.97): reglene');
    // ---------------------------------------------------------------
    {
        const tidsbruk = require('../src/tidsbruk');
        const sceneBeskjed = require('../src/sceneBeskjed');
        const liveTider = require('../src/repos/liveTider');
        const utc = liveTider.utc;
        // Et møte kl. 11:00 norsk tid 1. juni (sommertid: 09:00 UTC), med fire punkter.
        const T0 = Date.UTC(2099, 5, 1, 9, 0, 0);
        const min = (m) => T0 + m * 60000;
        const mote = {
            dato: '2099-06-01', tid: '11:00', aktivtPunktId: null, aktivtPunktStartetAt: null,
            // Lovsang har 18 minutter i planen NÅ, men hadde 15 da den startet: det er 15 den måles mot.
            kjoreplan: [{ id: 1, tittel: 'Velkommen', varighetMin: 5 }, { id: 2, tittel: 'Lovsang', varighetMin: 18 }, { id: 3, tittel: 'Tale', varighetMin: 20 }, { id: 4, tittel: 'Bønn', varighetMin: null }],
            ovelse: null,
        };
        const rad = (punktId, tittel, planlagtMin, fra, til, erOvelse = false) => ({ id: Math.random(), punktId, tittel, planlagtMin, startetAt: utc(min(fra)), sluttetAt: til === null ? null : utc(min(til)), erOvelse });
        let r = tidsbruk.lagRapport([
            rad(1, 'Velkommen', 5, 3, 10), rad(2, 'Lovsang', 15, 10, 11), rad(1, 'Velkommen', 5, 11, 12), rad(2, 'Lovsang', 12, 12, 23),
            rad(9, 'Slettet', 4, 23, 26), rad(4, 'Bønn', null, 26, 30),
        ], mote, min(60));
        const p = Object.fromEntries(r.deler[0].punkter.map((x) => [x.tittel, x]));
        sjekk('hvert punkt måles mot planen da det startet FØRSTE gang, og flere ganger legges sammen',
            [p.Velkommen.faktiskSek, p.Velkommen.avvikSek, p.Velkommen.ganger, p.Lovsang.planMin, p.Lovsang.faktiskSek, p.Lovsang.avvikSek],
            [480, 180, 2, 15, 720, -180]);
        sjekk('et punkt som ikke er kjørt, et som er slettet etterpå, og et uten varighet',
            [p.Tale.status, p.Tale.planMin, p.Slettet.slettet, p.Slettet.avvikSek, p['Bønn'].avvikSek, p['Bønn'].faktiskSek], ['ikkeKjort', 20, true, -60, null, 240]);
        sjekk('start og slutt mot planen (norsk tid, sommertid), og hva som sprakk og tok mest inn',
            [r.deler[0].start.plan, r.deler[0].start.faktisk, r.deler[0].start.avvikSek, r.deler[0].slutt.plan, r.deler[0].slutt.faktisk, r.deler[0].storst.tittel, r.deler[0].mestInn.tittel],
            // Planlagt slutt: 5 + 15 + 20 + 4 (det slettede punktet var i planen da møtet gikk) = 44 minutter.
            ['11:00', '11:03', 180, '11:44', '11:30', 'Velkommen', 'Lovsang']);
        // Det som går nå: bare når det er punktet og starttiden på møtet. En gammel åpen rad slutter når den neste startet.
        r = tidsbruk.lagRapport([rad(1, 'Velkommen', 5, 0, null), rad(2, 'Lovsang', 15, 6, null)], { ...mote, aktivtPunktId: 2, aktivtPunktStartetAt: utc(min(6)) }, min(10));
        const q = r.deler[0].punkter;
        sjekk('en åpen rad slutter når den neste startet, og den siste går ennå når den er punktet som går nå',
            [q[0].faktiskSek, q[1].status, q[1].faktiskSek, r.deler[0].pagar, r.deler[0].slutt.faktisk], [360, 'pagar', 240, true, null]);
        r = tidsbruk.lagRapport([rad(1, 'Velkommen', 5, 0, null)], mote, min(10));
        sjekk('...ellers vet vi ikke når den sluttet, og den telles ikke', [r.deler[0].punkter[0].status, r.deler[0].punkter[0].faktiskSek, r.deler[0].pagar], ['ukjent', null, false]);
        r = tidsbruk.lagRapport([rad(7, 'Lydsjekk', 10, -60, -45, true), rad(1, 'Velkommen', 5, 0, 5)], { ...mote, ovelse: { dato: '2099-06-01', tid: '10:00', punkter: [{ id: 7, tittel: 'Lydsjekk', varighetMin: 10 }] } }, min(60));
        sjekk('øvelsen er en egen del, først, med sin egen starttid', [r.deler.map((d) => d.del), r.deler[0].start.plan, r.deler[0].punkter[0].avvikSek], [['ovelse', 'mote'], '10:00', 300]);
        sjekk('uten tider: ingenting å vise', tidsbruk.lagRapport([], mote).harTider, false);
        sjekk('tidene skrives som i appen', [tidsbruk.varighet(65), tidsbruk.varighet(3723), tidsbruk.avvik(-30), tidsbruk.avvik(125), tidsbruk.avvik(0)], ['1:05', '1:02:03', '−0:30', '+2:05', '0:00']);

        // Beskjeden: bare navnene i lista, og aldri noe som ikke er renset.
        sjekk('beskjeden: navnene i lista, ellers standarden; tom tekst er ingen beskjed',
            [sceneBeskjed.les({ tekst: 'Hei', farge: 'rod', storrelse: 'liten', plassering: 'oppe' }).farge, sceneBeskjed.les({ tekst: 'Hei', farge: '</style>' }).farge,
                sceneBeskjed.les({ tekst: 'Hei', storrelse: 'x' }).storrelse, sceneBeskjed.les({ tekst: '  ' }), sceneBeskjed.les(null)],
            ['rod', 'gul', 'stor', null, null]);
        sjekk('...lest fra databasen: ødelagt JSON er ingen beskjed, og en endret farge blir standarden',
            [sceneBeskjed.fraDb('{ikke json'), sceneBeskjed.fraDb(JSON.stringify({ tekst: 'X', farge: 'url(x)', id: 'a1' })).farge, sceneBeskjed.fraDb(null)], [null, 'gul', null]);

        // Registreringen i databasen: der det aktive punktet settes.
        const O = await lagOrganisasjon('tider');
        const A2 = await lagOrganisasjon('tider-annen');
        for (const [t, v] of [['En', 5], ['To', 10], ['Tre', 15]]) await meetingsRepo.leggTilPunkt(O.tenantId, O.moteId, { tittel: t, type: 'annet', varighetMin: v });
        const [e1, e2, e3] = (await meetingsRepo.finn(O.tenantId, O.moteId)).kjoreplan.map((x) => x.id);
        const rader = async () => (await pool.query('SELECT kjoreplan_item_id AS p, tittel, planlagt_min AS plan, sluttet_at AS e FROM live_tider WHERE meeting_id = ? ORDER BY id', [O.moteId]))[0];
        const nu = Date.now();
        await meetingsRepo.settAktivtPunkt(O.tenantId, O.moteId, e1, nu - 600000);
        await meetingsRepo.settAktivtPunkt(O.tenantId, O.moteId, e1, nu - 600000);
        await meetingsRepo.oppdaterPunkt(O.tenantId, O.moteId, e2, { tittel: 'To', type: 'annet', varighetMin: 12 }).catch(() => {});
        await meetingsRepo.settAktivtPunkt(O.tenantId, O.moteId, e2, nu - 300000);
        // Minutter lagt til mens punktet går, endrer ikke planen det måles mot (valgt av brukeren).
        await meetingsRepo.oppdaterPunkt(O.tenantId, O.moteId, e2, { tittel: 'To', type: 'annet', varighetMin: 20 }).catch(() => {});
        let rr = await rader();
        sjekk('samme punkt og starttid to ganger er én rad; det neste lukker det forrige; planen er den da punktet startet',
            [rr.length, rr[0].e !== null, rr[1].e, rr[1].plan], [2, true, null, 12]);
        // To trykk samtidig: aldri to åpne rader (låsen på møteraden kommer først).
        await Promise.all([meetingsRepo.settAktivtPunkt(O.tenantId, O.moteId, e3, nu - 60000), meetingsRepo.settAktivtPunkt(O.tenantId, O.moteId, e1, nu - 50000)]);
        rr = await rader();
        sjekk('to trykk samtidig: én åpen rad, ikke to', rr.filter((x) => x.e === null).length, 1);
        await meetingsRepo.settLiveDel(O.tenantId, O.moteId, false);
        rr = await rader();
        sjekk('bytte mellom møtet og øvelsen lukker det som gikk', rr.filter((x) => x.e === null).length, 0);
        await meetingsRepo.settAktivtPunkt(O.tenantId, O.moteId, e3, nu - 10000);
        await pool.query('DELETE FROM kjoreplan_items WHERE id = ?', [e3]);
        rr = await rader();
        sjekk('et punkt som slettes, står igjen i tidene med tittelen', [rr[rr.length - 1].p, rr[rr.length - 1].tittel], [null, 'Tre']);
        sjekk('en annen organisasjon får ingenting, og et punkt fra et annet møte gir ingen rad',
            [(await liveTider.hentForMote(A2.tenantId, O.moteId)).length, await (async () => {
                const for0 = (await rader()).length;
                await meetingsRepo.settAktivtPunkt(A2.tenantId, O.moteId, e1, nu);
                return (await rader()).length - for0;
            })()], [0, 0]);
    }

    // ---------------------------------------------------------------
    overskrift('Bolker i datalaget (v1.106): rekkefølgen, nivåene, det som kjøres og tiden');
    {
        const { punktTider, ovelseOverlapp } = require('../src/helpers');
        const ics = require('../src/ics');
        const O = await lagOrganisasjon('bolk');
        const T = O.tenantId;
        const M = O.moteId;
        const M2 = await meetingsRepo.opprett(T, { dato: '2099-01-08', tid: '11:00', tittel: 'Andre møte', notat: '' });
        const ider = (l) => l.map((p) => p.id);
        const rad = async (id) => (await pool.query('SELECT forelder_id, lovsang_fyller, type FROM kjoreplan_items WHERE id = ?', [id]))[0][0] || null;
        const antallRader = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM kjoreplan_items WHERE meeting_id IN (?, ?)', [M, M2]))[0][0].n);
        const plan = async (id = M) => (await meetingsRepo.finn(T, id)).kjoreplan;
        const leggTil = (moteId, felter) => meetingsRepo.leggTilPunkt(T, moteId, felter);

        const velkommen = await leggTil(M, { tittel: 'Velkommen', type: 'tale', varighetMin: 3 });
        const bolk = await leggTil(M, { tittel: 'Lovsang', type: 'bolk', varighetMin: 15, lovsangFyller: true });
        const tale = await leggTil(M, { tittel: 'Tale', type: 'tale', varighetMin: 20 });
        const s1 = await leggTil(M, { tittel: 'Store Gud', type: 'sang', varighetMin: 5, bolkId: bolk });
        const s2 = await leggTil(M, { tittel: 'Hosianna', type: 'sang', varighetMin: 7, bolkId: bolk });
        let p = await plan();
        sjekk('punktene lagt inn etter talen står likevel rett etter bolken, i den rekkefølgen de kom', ider(p), [velkommen, bolk, s1, s2, tale]);
        sjekk('punktet vet hvilken bolk det står i, bolken står øverst og er merket for Lovsang',
            [p[2].bolkId, p[3].bolkId, p[1].bolkId, p[1].lovsangFyller, p[0].lovsangFyller], [bolk, bolk, null, true, false]);
        sjekk('bolken har antall og minutter', p[1].innhold, { antall: 2, minutter: 12 });

        // Ugyldige bolker: ingen rad.
        await meetingsRepo.settOvelse(T, M, { dato: '2099-01-01', tid: '09:00' });
        const ovBolk = await leggTil(M, { tittel: 'Øvelse', type: 'bolk', varighetMin: 15, erOvelse: true });
        const for0 = await antallRader();
        sjekk('en bolk fra et annet møte, fra øvelsen, fra møtet inn i øvelsen, eller et punkt som ikke er en bolk, gir null og ingen rad', [
            await leggTil(M2, { tittel: 'Fra et annet møte', type: 'sang', bolkId: bolk }),
            await leggTil(M, { tittel: 'Fra øvelsen', type: 'sang', bolkId: ovBolk }),
            await leggTil(M, { tittel: 'Inn i øvelsen', type: 'sang', bolkId: bolk, erOvelse: true }),
            await leggTil(M, { tittel: 'I en tale', type: 'sang', bolkId: tale }),
            await leggTil(M, { tittel: 'I et punkt i bolken', type: 'sang', bolkId: s1 }),
            await antallRader() - for0,
        ], [null, null, null, null, null, 0]);
        const bolkM2 = await leggTil(M2, { tittel: 'Bolk', type: 'bolk', varighetMin: 10 });
        const nestet = await leggTil(M2, { tittel: 'Bolk i bolk', type: 'bolk', bolkId: bolkM2 });
        const merket = await leggTil(M2, { tittel: 'Kunngjøring', type: 'annonsering', lovsangFyller: true });
        sjekk('en bolk lagt inn i en bolk står øverst, og «Lovsang kan fylle» lagres bare på en bolk',
            [(await rad(nestet)).forelder_id, Number((await rad(merket)).lovsang_fyller)], [null, 0]);

        // Ut og inn av bolken.
        sjekk('ut av bolken: punktet står etter bolken', [
            !!(await meetingsRepo.oppdaterPunkt(T, M, s1, { tittel: 'Store Gud', type: 'sang', varighetMin: 5, bolkId: null })),
            ider(await plan()), (await plan())[3].bolkId,
        ], [true, [velkommen, bolk, s2, s1, tale], null]);
        await meetingsRepo.oppdaterPunkt(T, M, s1, { tittel: 'Store Gud', type: 'sang', varighetMin: 5, bolkId: bolk });
        await meetingsRepo.oppdaterPunkt(T, M, s2, { tittel: 'Hosianna', type: 'sang', varighetMin: 7 });
        sjekk('inn igjen havner bakerst i bolken, og uten bolkId står punktet der det står', [ider(await plan()), (await plan())[2].bolkId],
            [[velkommen, bolk, s2, s1, tale], bolk]);
        sjekk('oppdaterPunkt med en ugyldig bolk gir null og endrer ingenting', [
            await meetingsRepo.oppdaterPunkt(T, M, s1, { tittel: 'Endret', type: 'sang', varighetMin: 5, bolkId: tale }),
            await meetingsRepo.oppdaterPunkt(T, M, s1, { tittel: 'Endret', type: 'sang', varighetMin: 5, bolkId: ovBolk }),
            (await plan())[3].tittel,
        ], [null, null, 'Store Gud']);

        // Dra og slipp, og opp/ned.
        sjekk('dra innen bolken', [await meetingsRepo.settRekkefolge(T, M, [s1, s2]), ider(await plan())],
            [{ erOvelse: false }, [velkommen, bolk, s1, s2, tale]]);
        sjekk('dra med id-er fra to nivåer endrer ingenting, og er avvist (false)', [await meetingsRepo.settRekkefolge(T, M, [tale, s2, velkommen]), ider(await plan())],
            [false, [velkommen, bolk, s1, s2, tale]]);
        sjekk('flytt bolken ned: innholdet følger med', [!!(await meetingsRepo.flyttPunkt(T, M, bolk, 'ned')), ider(await plan())],
            [true, [velkommen, tale, bolk, s1, s2]]);
        sjekk('første punkt i bolken kan ikke flyttes opp ut av den', [await meetingsRepo.flyttPunkt(T, M, s1, 'opp'), ider(await plan())],
            [undefined, [velkommen, tale, bolk, s1, s2]]);
        sjekk('dra øverste nivå: bolken tar med seg innholdet', [!!(await meetingsRepo.settRekkefolge(T, M, [bolk, velkommen, tale])), ider(await plan())],
            [true, [bolk, s1, s2, velkommen, tale]]);

        // Det som kjøres live, og øvelsen.
        const ovSang = await leggTil(M, { tittel: 'Lang øvelse', type: 'sang', varighetMin: 150, bolkId: ovBolk, erOvelse: true });
        let mote = await meetingsRepo.finn(T, M);
        const live = meetingsRepo.livePunkter(mote);
        sjekk('livePunkter: bolken med innhold er tatt ut, punktene inni vet hvor de står',
            [ider(live), live[0].bolk, live[2].bolk], [[s1, s2, velkommen, tale], { id: bolk, tittel: 'Lovsang', nr: 1, antall: 2 }, undefined]);
        let ws = await meetingsRepo.hentForWs(M);
        sjekk('hentForWs: det samme, med bolken', [ider(ws.kjoreplan), ws.kjoreplan[1].bolk], [[s1, s2, velkommen, tale], { id: bolk, tittel: 'Lovsang', nr: 2, antall: 2 }]);
        await meetingsRepo.settLiveDel(T, M, true);
        ws = await meetingsRepo.hentForWs(M);
        sjekk('under øvelsen: øvelsens punkt i bolken, og «først i møtet» er det første som kjøres (ikke bolken)',
            [ws.del, ider(ws.kjoreplan), ws.forsteIMotet && ws.forsteIMotet.tittel], ['ovelse', [ovSang], 'Store Gud']);
        await meetingsRepo.settLiveDel(T, M, false);
        sjekk('øvelsen går 30 min inn i møtet: 150 min fra 09:00, bolkens egne 15 teller ikke', ovelseOverlapp(mote), 30);
        sjekk('kalenderen: summen av det som kjøres (3 + 5 + 7 + 20), ikke bolkens egne 15', ics.moteMinutter(mote, 90), 35);

        // Tiden i programmet.
        const B = { id: 1, type: 'bolk', bolkId: null, varighetMin: 15 };
        const sang5 = { id: 2, type: 'sang', bolkId: 1, varighetMin: 5 };
        const sang7 = { id: 3, type: 'sang', bolkId: 1, varighetMin: 7 };
        const taleP = { id: 4, type: 'tale', bolkId: null, varighetMin: 20 };
        sjekk('punktTider: bolken har tiden til sitt første punkt, talen 10:12, ferdig 10:32',
            punktTider('10:00', [B, sang5, sang7, taleP]), { starter: ['10:00', '10:00', '10:05', '10:12'], slutt: '10:32' });
        sjekk('punktTider: en tom bolk teller sin egen tid', punktTider('10:00', [B, taleP]), { starter: ['10:00', '10:15'], slutt: '10:35' });
        sjekk('punktTider: en bolk med innhold uten varigheter gir ingen tider', punktTider('10:00', [B, { ...sang5, varighetMin: null }]), null);

        // Bytte type, to bolker, sletting.
        const iBolk = await leggTil(M2, { tittel: 'I bolken', type: 'sang', varighetMin: 4, bolkId: bolkM2 });
        const bolk2 = await leggTil(M2, { tittel: 'Bønn', type: 'bolk', varighetMin: 10, lovsangFyller: true });
        const iBolk2 = await leggTil(M2, { tittel: 'Forbønn', type: 'bonn', varighetMin: 5, bolkId: bolk2 });
        const forM2 = ider(await plan(M2));
        sjekk('M2 står som ventet', forM2, [bolkM2, iBolk, nestet, merket, bolk2, iBolk2]);
        sjekk('dra med id-er fra to bolker endrer ingenting, og er avvist (false)', [await meetingsRepo.settRekkefolge(T, M2, [iBolk2, iBolk]), ider(await plan(M2))],
            [false, forM2]);
        await meetingsRepo.oppdaterPunkt(T, M2, bolk2, { tittel: 'Bønn', type: 'sang', varighetMin: 10 });
        sjekk('en bolk som blir en sang: innholdet blir vanlige punkter på samme plass, og merket for Lovsang er borte',
            [ider(await plan(M2)), (await rad(iBolk2)).forelder_id, Number((await rad(bolk2)).lovsang_fyller)], [forM2, null, 0]);
        await meetingsRepo.slettPunkt(T, M2, bolkM2);
        sjekk('sletting av bolken sletter punktene inni', [await rad(iBolk), ider(await plan(M2))], [null, [nestet, merket, bolk2, iBolk2]]);
    }

    // ---------------------------------------------------------------
    overskrift('Prøvegjenoppretting: bare kopien røres, bare vår database leses inn');
    // ---------------------------------------------------------------
    {
        // Alle databasene her har navn testen lager selv (test_zz…_<tilfeldig>), og ryddes bare
        // ved de navnene — se lærdommen fra 13. okt 2026 i CLAUDE.md.
        const fs = require('fs');
        const os = require('os');
        const path = require('path');
        const zlib = require('zlib');
        const crypto = require('crypto');
        const mysql = require('mysql2/promise');
        const pg = require('./prov-gjenoppretting');
        const r = crypto.randomBytes(3).toString('hex');
        const kilde = `test_zzkilde_${r}`;
        const annen = `test_zzannen_${r}`;
        const kanari = `test_zzkanari_${r}`;
        const opptatt = `test_gjenoppretting_20000101_000000_${r}`;
        const mine = [kilde, annen, kanari, opptatt];
        const tjener = await mysql.createConnection({
            host: process.env.DB_HOST || '127.0.0.1',
            port: parseInt(process.env.DB_PORT || '3306', 10),
            user: process.env.DB_BRUKER,
            password: process.env.DB_PASSORD,
        });
        const finnes = async (navn) => (await tjener.query('SHOW DATABASES LIKE ?', [navn.replace(/_/g, '\\_')]))[0].length === 1;
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zz-test-dump-'));
        const skriv = (navn, tekst, gz = true) => {
            const fil = path.join(tmp, navn);
            fs.writeFileSync(fil, gz ? zlib.gzipSync(tekst) : tekst);
            return fil;
        };
        const kopierLaget = [];
        try {
            // Kanarien: en database testen kjenner, som dumpen prøver å nå.
            await tjener.query(`CREATE DATABASE \`${kanari}\``);
            await tjener.query(`CREATE TABLE \`${kanari}\`.vakt (id INT PRIMARY KEY)`);
            await tjener.query(`INSERT INTO \`${kanari}\`.vakt VALUES (1)`);
            await tjener.query(`CREATE DATABASE \`${opptatt}\``);
            await tjener.query(`CREATE TABLE \`${opptatt}\`.vakt (id INT PRIMARY KEY)`);
            const kanariHel = async () => {
                try {
                    return Number((await tjener.query(`SELECT COUNT(*) AS n FROM \`${kanari}\`.vakt`))[0][0].n) === 1;
                } catch {
                    return false;
                }
            };

            const hode = '/*M!999999\\- enable the sandbox mode */ \n-- MariaDB dump 10.19\n' +
                '/*!40101 SET NAMES utf8mb4 */;\n' +
                '/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;\n' +
                "/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;\n" +
                '/*M!100616 SET @OLD_NOTE_VERBOSITY=@@NOTE_VERBOSITY, NOTE_VERBOSITY=0 */;\n';
            const seksjon = (db, kropp) => `\n--\n-- Current Database: \`${db}\`\n--\n\n` +
                `CREATE DATABASE /*!32312 IF NOT EXISTS*/ \`${db}\` /*!40100 DEFAULT CHARACTER SET utf8mb4 */;\n\nUSE \`${db}\`;\n` + kropp;
            const vaar = (ekstra = '') => seksjon(kilde,
                'DROP TABLE IF EXISTS `_migrations`;\n' +
                '/*!40101 SET @saved_cs_client     = @@character_set_client */;\n' +
                'CREATE TABLE `_migrations` (\n  `filename` varchar(255) NOT NULL,\n  `applied_at` datetime NOT NULL,\n  PRIMARY KEY (`filename`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n' +
                '/*!40101 SET character_set_client = @saved_cs_client */;\n' +
                'LOCK TABLES `_migrations` WRITE;\n/*!40000 ALTER TABLE `_migrations` DISABLE KEYS */;\n' +
                "INSERT INTO `_migrations` VALUES ('001_init.sql','2026-08-19 10:00:00'),('999_fra_framtiden.sql','2026-12-01 10:00:00');\n" +
                '/*!40000 ALTER TABLE `_migrations` ENABLE KEYS */;\nUNLOCK TABLES;\n' +
                ekstra +
                'CREATE TABLE `users` (\n  `id` int(11) NOT NULL,\n  `navn` varchar(255) NOT NULL,\n  `status` varchar(16) NOT NULL,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n' +
                "INSERT INTO `users` VALUES (1,'Bjørn Ærlig','active'),(2,'Kari; `annen`.`tabell`','active'),(3,'To\\nlinjer','disabled'),(4,'Åse','active');\n");
            const fot = '/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;\n\n-- Dump completed on 2026-10-26 12:00:00\n';
            const alle = hode +
                seksjon('mysql', 'CREATE TABLE `skal_ikke_med` (`id` int(11) NOT NULL) ENGINE=InnoDB;\nGRANT ALL ON *.* TO \'x\'@\'%\';\n') +
                vaar() +
                seksjon(annen, 'CREATE TABLE `skal_ikke_med` (`id` int(11) NOT NULL) ENGINE=InnoDB;\n') + fot;
            const filAlle = skriv('mariadb.sql.gz', alle);

            sjekk('databasene i dumpen, uten systemdatabasene', await pg.finnDatabaser(filAlle), [kilde, annen]);
            let melding = null;
            try { await pg.provGjenoppretting({ fil: filAlle }); } catch (e) { melding = e instanceof pg.GjenopprettingsFeil ? e.message : 'feil type'; }
            sjekkSant('flere databaser uten --database: stopper og nevner dem', melding && melding.includes(kilde) && melding.includes(annen));
            melding = null;
            try { await pg.provGjenoppretting({ fil: filAlle, database: 'finnes_ikke' }); } catch (e) { melding = e.message; }
            sjekkSant('en database som ikke er i dumpen: stopper', melding && melding.includes('finnes ikke'));
            melding = null;
            try { await pg.provGjenoppretting({ fil: filAlle, database: kilde, kopinavn: 'teknikerkalender' }); } catch (e) { melding = e.message; }
            sjekkSant('kopien må ha skriptets eget navnemønster', melding && melding.includes('Ugyldig navn'));

            // Selve innlesingen, med kopien undersøkt mens den finnes.
            let inni = null;
            const svar = await pg.provGjenoppretting({
                fil: filAlle,
                database: kilde,
                etterInnlesing: async (kopi) => {
                    kopierLaget.push(kopi);
                    const [t] = await tjener.query('SELECT table_name AS n FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name', [kopi]);
                    const [u] = await tjener.query(`SELECT navn FROM \`${kopi}\`.users ORDER BY id`);
                    inni = { tabeller: t.map((x) => x.n).sort(), navn: u.map((x) => x.navn) };
                },
            });
            kopierLaget.push(svar.kopi);
            sjekk('bare vår databases tabeller, med teksten uendret (æøå, semikolon, linjeskift)', inni, {
                tabeller: ['_migrations', 'users'],
                navn: ['Bjørn Ærlig', 'Kari; `annen`.`tabell`', 'To\nlinjer', 'Åse'],
            });
            sjekk('USE og CREATE DATABASE er ikke kjørt: verken kildens eller den andres navn ble laget',
                [await finnes(kilde), await finnes(annen)], [false, false]);
            sjekk('rapporten: migreringer (også én fra framtiden), æøå, ingen dobbeltkoding, aktive personer', [
                svar.ok, svar.rapport.migreringer.kjort, svar.rapport.migreringer.ukjente, svar.rapport.migreringer.mangler.includes('059_ressursbruk.sql'),
                svar.rapport.norskeNavn, svar.rapport.dobbeltkodet, svar.rapport.aktivePersoner,
            ], [true, 2, ['999_fra_framtiden.sql'], true, 2, 0, 3]);
            sjekk('kopien er slettet etterpå', [svar.slettet, await finnes(svar.kopi)], [true, false]);

            // --lagre: bare vår database, uten USE, og den kan leses inn igjen for seg.
            const ut = path.join(tmp, 'teknikker.sql.gz');
            const lagret = await pg.provGjenoppretting({ fil: filAlle, database: kilde, lagre: ut });
            kopierLaget.push(lagret.kopi);
            const innhold = zlib.gunzipSync(fs.readFileSync(ut)).toString('utf8');
            sjekk('lagret fil: vår database, uten USE/CREATE DATABASE og uten de andre', [
                lagret.lagret === ut, innhold.includes('CREATE TABLE `users`'), innhold.includes('Bjørn Ærlig'),
                /^USE |CREATE DATABASE|skal_ikke_med|GRANT/m.test(innhold),
            ], [true, true, true, false]);
            const rundtur = await pg.provGjenoppretting({ fil: ut });
            kopierLaget.push(rundtur.kopi);
            sjekk('...og leses inn igjen hel, for seg', [rundtur.ok, rundtur.database, rundtur.rapport.tabeller.map((t) => t.navn).sort()],
                [true, null, ['_migrations', 'users']]);
            melding = null;
            try { await pg.provGjenoppretting({ fil: filAlle, database: kilde, lagre: ut }); } catch (e) { melding = e.message; }
            sjekk('skriver aldri over en fil som finnes', [Boolean(melding && melding.includes('finnes fra før')), zlib.gunzipSync(fs.readFileSync(ut)).toString('utf8') === innhold], [true, true]);
            // Skrivingen selv (om fila skulle dukke opp etter sjekken over): verken over eller slettet.
            const finnesFraFor = path.join(tmp, 'finnes.sql.gz');
            fs.writeFileSync(finnesFraFor, 'urørt');
            melding = null;
            try { await pg.skrivSeksjon(filAlle, kilde, finnesFraFor); } catch (e) { melding = e.code || e.message; }
            sjekk('...heller ikke når fila dukker opp etter sjekken: den står urørt', [melding, fs.readFileSync(finnesFraFor, 'utf8')], ['EEXIST', 'urørt']);
            const halv = path.join(tmp, 'halv.sql.gz');
            melding = null;
            try { await pg.skrivSeksjon(skriv('farlig-midt.sql.gz', hode + vaar("GRANT ALL ON *.* TO 'x'@'%';\n") + fot), kilde, halv); } catch (e) { melding = e.message; }
            sjekk('stopper skrivingen midt i, slettes den halve fila den selv laget', [Boolean(melding && melding.includes('Stoppet')), fs.existsSync(halv)], [true, false]);

            // Dobbeltkodet tekst (feil tegnsett ved en tidligere innlesing) gir feil i rapporten.
            const filDobbel = skriv('dobbel.sql.gz', hode + vaar("CREATE TABLE `sanger` (`id` int(11) NOT NULL, `tittel` varchar(255) NOT NULL) ENGINE=InnoDB;\nINSERT INTO `sanger` VALUES (1,'BjÃ¸rn sin sang');\n") + fot);
            const utDobbel = path.join(tmp, 'dobbel-ut.sql.gz');
            const dobbel = await pg.provGjenoppretting({ fil: filDobbel, database: kilde, lagre: utDobbel });
            kopierLaget.push(dobbel.kopi);
            sjekk('dobbeltkodet tekst oppdages, og da skrives ingen fil', [dobbel.ok, dobbel.rapport.dobbeltkodet, fs.existsSync(utDobbel)], [false, 1, false]);

            // Farlige setninger i vår seksjon: stopper FØR noe er laget, og kanarien står.
            for (const [hva, linje] of [
                ['en tabell i en annen database', `DROP TABLE IF EXISTS \`${kanari}\`.\`vakt\`;\n`],
                ['DROP DATABASE i en kjørbar kommentar', `/*!40000 DROP DATABASE IF EXISTS \`${kanari}\`*/;\n`],
                ['rettigheter', "GRANT ALL ON *.* TO 'x'@'%';\n"],
                ['INSERT i en annen database', `INSERT INTO \`${kanari}\`.\`vakt\` VALUES (2);\n`],
            ]) {
                const kopinavn = pg.lagKopinavn();
                const fil = skriv('farlig.sql.gz', hode + vaar(linje) + fot);
                melding = null;
                try { await pg.provGjenoppretting({ fil, database: kilde, kopinavn, behold: true }); } catch (e) { melding = e.message; }
                const laget = await finnes(kopinavn);
                if (laget) kopierLaget.push(kopinavn);
                sjekk(`${hva}: stoppet før innlesing, ingen kopi laget, kanarien står`,
                    [Boolean(melding && melding.includes('Stoppet før innlesing')), laget, await kanariHel()], [true, false, true]);
            }

            melding = null;
            try { await pg.provGjenoppretting({ fil: filAlle, database: kilde, kopinavn: opptatt }); } catch (e) { melding = e.message; }
            const [[{ n: vaktIgjen }]] = await tjener.query('SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?', [opptatt]);
            sjekk('finnes kopiens navn fra før, stopper det — og den databasen røres ikke',
                [Boolean(melding), await finnes(opptatt), Number(vaktIgjen)], [true, true, 1]);

            const avkuttet = skriv('avkuttet.sql.gz', hode + seksjon(kilde, 'CREATE TABLE `users` (\n  `id` int(11) NOT NULL,\n'));
            melding = null;
            try { await pg.provGjenoppretting({ fil: avkuttet, database: kilde }); } catch (e) { melding = e.message; }
            sjekkSant('en avkuttet dump stopper', melding && melding.includes('avkuttet'));

            const odelagt = path.join(tmp, 'odelagt.sql.gz');
            fs.writeFileSync(odelagt, Buffer.concat([Buffer.from([0x1f, 0x8b]), crypto.randomBytes(200)]));
            melding = null;
            try { await pg.provGjenoppretting({ fil: odelagt }); } catch (e) { melding = e.message || 'feil'; }
            sjekkSant('en ødelagt gzip-fil gir feil (henger ikke)', melding);

            // En dump av én database uten --databases (ingen USE): hele fila leses inn.
            const utenUse = skriv('en.sql', hode +
                'CREATE TABLE `_migrations` (\n  `filename` varchar(255) NOT NULL,\n  PRIMARY KEY (`filename`)\n) ENGINE=InnoDB;\n' +
                "INSERT INTO `_migrations` VALUES ('001_init.sql');\n" + fot, false);
            const en = await pg.provGjenoppretting({ fil: utenUse });
            kopierLaget.push(en.kopi);
            sjekk('en dump uten USE (og uten gzip) leses inn hel', [en.database, en.rapport.tabeller.map((t) => t.navn), en.slettet], [null, ['_migrations'], true]);

            const tillatt = [
                '/*!40101 SET NAMES utf8mb4 */;', 'DROP TABLE IF EXISTS `x`;', 'CREATE TABLE `x` (\n  `id` int\n);',
                "INSERT INTO `x` VALUES (1,'`a`.`b`');", 'LOCK TABLES `x` WRITE;', 'UNLOCK TABLES;',
                '/*!40000 ALTER TABLE `x` DISABLE KEYS */;', '/*M!100616 SET @OLD_NOTE_VERBOSITY=@@NOTE_VERBOSITY, NOTE_VERBOSITY=0 */;',
            ];
            const avvist = [
                'USE `annen`;', 'CREATE DATABASE `x`\n;', 'GRANT ALL ON *.* TO \'a\'@\'%\';', "SET PASSWORD FOR root = PASSWORD('x');",
                'SET GLOBAL general_log = 1;', 'CREATE TABLE `annen`.`x` (id int);', 'LOCK TABLES `annen`.`x` WRITE;',
                'DELIMITER ;;', 'CREATE TRIGGER t BEFORE INSERT ON x FOR EACH ROW SET @a = 1;',
                '/*!50001 CREATE ALGORITHM=UNDEFINED */ /*!50001 VIEW `v` AS select 1 */;',
                "SELECT * FROM x INTO OUTFILE '/tmp/x';", 'ALTER TABLE `x` DROP COLUMN `y`;',
            ];
            sjekk('hvitelisten slipper gjennom det mariadb-dump lager for tabeller', tillatt.filter((s) => pg.avvisning(s) !== null), []);
            sjekk('...og avviser alt annet', avvist.filter((s) => pg.avvisning(s) === null), []);
        } finally {
            for (const kopi of kopierLaget) {
                if (pg.KOPINAVN.test(kopi) && await finnes(kopi)) await tjener.query(`DROP DATABASE \`${kopi}\``);
            }
            for (const navn of mine) await tjener.query(`DROP DATABASE IF EXISTS \`${navn}\``);
            await tjener.end();
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    }
}

(async () => {
    let kode = 0;
    try {
        await kjor();
    } catch (feil) {
        feilet.push('Uventet feil under kjøring: ' + feil.stack);
    } finally {
        const ryddet = await ryddBort();
        console.log(`\n(ryddet bort ${ryddet} testorganisasjon(er))`);
    }

    if (feilet.length === 0) {
        console.log(`\nAlle ${bestått} sjekker gikk gjennom.`);
    } else {
        console.log(`\n${bestått} gikk gjennom, ${feilet.length} FEILET:\n`);
        for (const f of feilet) console.log('  ✗ ' + f + '\n');
        kode = 1;
    }
    await pool.end();
    process.exit(kode);
})();
