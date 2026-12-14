/**
 * Demoene (v1.58): hver besøkende på /demo får sin egen kopi av en oppdiktet
 * menighet, ferdig utfylt, og blir logget inn som en av fire personer. Kopien
 * slettes når tiden er ute (ryddUtlopte, kjøres av timesjobben).
 *
 * Alt lages gjennom appens egne repos, ikke rå SQL — da er en demo helt lik en ekte
 * organisasjon, og en endring i datamodellen slår gjennom her også. Innholdet står
 * i src/demodata.js.
 *
 * En demo er sperret for det som når ut av sandkassen (middleware/tenant.js#
 * demoSperre), og holdes utenfor master-panelets liste (tenantsRepo.listAlle).
 */
const { passordMerke } = require('./oktSikkerhet');
const crypto = require('crypto');
const tenantsRepo = require('./repos/tenants');
const usersRepo = require('./repos/users');
const staffingRepo = require('./repos/staffingRoles');
const meetingsRepo = require('./repos/meetings');
const sangerRepo = require('./repos/sanger');
const malerRepo = require('./repos/kjoreplanMaler');
const besokRepo = require('./repos/besokstall');
const matRepo = require('./repos/mat');
const moteChatRepo = require('./repos/moteChat');
const intercomRepo = require('./repos/intercom');
const varsling = require('./varsling');
const vedlegg = require('./vedlegg');
const { PERSONAS, PERSONER, SANGER, TEKST, INTERCOM_MEDLEMMER, bemanning } = require('./demodata');

const VARIGHET_TIMER = 24;

const epostFor = (key) => `${key}@demo.invalid`;

function nySlug() {
    return 'demo-' + crypto.randomBytes(6).toString('hex');
}

const pad = (n) => String(n).padStart(2, '0');
const isoDato = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Søndagen `uke` uker fra førstkommende søndag (i dag teller, er det søndag). */
function sondag(uke, fra = new Date()) {
    const d = new Date(fra.getFullYear(), fra.getMonth(), fra.getDate());
    d.setDate(d.getDate() + ((7 - d.getDay()) % 7) + uke * 7);
    return isoDato(d);
}

function chordproFor(sang, tekst) {
    return sang.tekst.replace(/\{v\}/g, tekst.seksjon.v).replace(/\{r\}/g, tekst.seksjon.r);
}

/**
 * Lager en demo. `dataSprak` ('nb'|'en') = språket på innholdet; `uiSprak` = det
 * personene får som sitt språk i appen (ett av de åtte). → { tenantId, slug, brukerId }
 */
async function lagDemo({ dataSprak, uiSprak, persona }) {
    const tekst = TEKST[dataSprak] || TEKST.en;
    const personaKey = PERSONAS[persona] || PERSONAS.admin;
    const slug = nySlug();
    const tenantId = await tenantsRepo.opprett({ slug, navn: tekst.kirke, kalenderDomene: 'demo.showflow.church', opprettetAv: null });
    try {
        await tenantsRepo.settDemo(tenantId, VARIGHET_TIMER);
        await tenantsRepo.lagreVisningsnavn(tenantId, { siteNavn: tekst.kirke, siteUndertekst: tekst.undertekst });

        for (const r of tekst.roller) await staffingRepo.opprett(tenantId, r.navn, r.gruppe || null, !!r.mat, !!r.musiker);
        const alleRoller = await staffingRepo.hentAlle(tenantId);
        const rolleId = Object.fromEntries(tekst.roller.map((r) => [r.key, alleRoller.find((x) => x.navn === r.navn).id]));

        const personId = {};
        for (const p of PERSONER) {
            const ny = await usersRepo.opprettInvitasjon(tenantId, { navn: p.navn, epost: epostFor(p.key), rolle: p.tilgang });
            // Aktiv uten passord: ingen kan logge inn på kontoene, bare bli satt inn
            // i dem fra /demo (loggInn under).
            await usersRepo.aktiverViaSso(ny.id);
            await usersRepo.settSprak(tenantId, ny.id, uiSprak);
            await usersRepo.settVanligeRoller(tenantId, ny.id, p.vanlige.map((k) => rolleId[k]));
            personId[p.key] = ny.id;
        }

        const sangId = {};
        for (const s of SANGER) {
            sangId[s.key] = await sangerRepo.opprett(tenantId, {
                tittel: s.tittel, artist: s.artist, standardToneart: s.toneart, standardTempoBpm: s.tempo,
                standardTaktart: s.takt, chordproTekst: chordproFor(s, tekst),
            }, personId.mari);
        }

        await malerRepo.opprettMedPunkter(tenantId, tekst.mal, [
            { tittel: tekst.velkommen, type: 'annonsering', varighetMin: 5, rolleIder: [] },
            { tittel: tekst.sang, type: 'sang', varighetMin: 4, rolleIder: [] },
            { tittel: tekst.sang, type: 'sang', varighetMin: 4, rolleIder: [] },
            { tittel: tekst.bonn, type: 'bonn', varighetMin: 5, rolleIder: [] },
            { tittel: tekst.tale, type: 'tale', varighetMin: 30, rolleIder: [] },
            { tittel: tekst.sang, type: 'sang', varighetMin: 5, rolleIder: [] },
            { tittel: tekst.velsignelse, type: 'annet', varighetMin: 2, rolleIder: [] },
        ]);

        const kategorier = [];
        for (const navn of tekst.besok) kategorier.push(await besokRepo.opprettKategori(tenantId, navn));
        for (const oppgave of tekst.kjokken) await matRepo.leggTilMal(tenantId, oppgave);

        const tenant = await tenantsRepo.hentTenantVedId(tenantId);
        const BESOK = { '-3': [84, 21], '-2': [92, 25], '-1': [78, 18] };
        const sangRekke = SANGER.map((s) => s.key);

        for (let uke = -3; uke <= 3; uke++) {
            const i = uke + 3;
            const moteId = await meetingsRepo.opprett(tenantId, {
                dato: sondag(uke), tid: '11:00', tittel: uke === 2 ? tekst.familie : tekst.gudstjeneste, notat: '',
            });
            const sanger = [0, 1, 2].map((n) => sangRekke[(i + n) % sangRekke.length]);
            const forsteSanger = [0, 1].map((n) => ({ tittel: SANGER.find((s) => s.key === sanger[n]).tittel, type: 'sang', sangId: sangId[sanger[n]], varighetMin: 4 }));
            const punkter = [
                { tittel: tekst.velkommen, type: 'annonsering', varighetMin: 5, notat: tekst.velkommenNotat },
                // Førstkommende søndag har lovsangen som en bolk (v1.106) som lovsangslederen kan fylle, med de to første sangene inni.
                ...(uke === 0
                    ? [{ tittel: tekst.lovsang, type: 'bolk', varighetMin: 10, lovsangFyller: true, notat: tekst.lovsangNotat },
                        ...forsteSanger.map((p) => ({ ...p, forelderIndeks: 1 }))]
                    : forsteSanger),
                { tittel: tekst.bonn, type: 'bonn', varighetMin: 5 },
                { tittel: `${tekst.tale}: ${tekst.taler[i]}`, type: 'tale', varighetMin: 30, notat: tekst.taleNotat },
            ];
            if (uke % 2 === 0) punkter.push({ tittel: tekst.nattverd, type: 'nadverd', varighetMin: 12, notat: tekst.nattverdNotat });
            punkter.push(
                { tittel: SANGER.find((s) => s.key === sanger[2]).tittel, type: 'sang', sangId: sangId[sanger[2]], varighetMin: 5 },
                { tittel: tekst.velsignelse, type: 'annet', varighetMin: 2 },
            );
            await meetingsRepo.leggTilPunkter(tenantId, moteId, punkter);

            const tildelinger = Object.entries(bemanning(uke))
                .flatMap(([rolle, folk]) => folk.map((p) => ({ roleId: rolleId[rolle], userId: personId[p] })));
            await meetingsRepo.settTildelinger(tenantId, moteId, tildelinger);

            if (uke < 0) {
                // Det som har vært: alle sa ja, og besøkstallene er talt.
                for (const t of tildelinger) await meetingsRepo.settSvar(tenantId, moteId, t.userId, t.roleId, 'bekreftet', null);
                const [voksne, barn] = BESOK[String(uke)];
                await besokRepo.settForMote(tenantId, moteId, { [kategorier[0]]: voksne, [kategorier[1]]: barn }, personId.mari);
            }
            // Den siste søndagen har kjøreplanen som utkast (v1.85): admin og møteleder ser den, de andre ser at den ikke er publisert ennå.
            if (uke === 3) await meetingsRepo.settPlanPublisert(tenantId, moteId, false);
            if (uke === 0) {
                // Førstkommende søndag: alle har svart, unntatt den du prøver som — så du
                // kan svare selv. Chat, kjøkken og varsler om bemanningen.
                for (const t of tildelinger) {
                    if (t.userId !== personId[personaKey]) {
                        await meetingsRepo.settSvar(tenantId, moteId, t.userId, t.roleId, 'bekreftet', null);
                    }
                }
                for (const [hvem, melding] of tekst.chat) await moteChatRepo.send(tenantId, moteId, personId[hvem], melding);
                await matRepo.kopierMalTilMote(tenantId, moteId);
                await matRepo.settMeny(tenantId, moteId, tekst.meny, personId.per);
                const mote = await meetingsRepo.finn(tenantId, moteId);
                await varsling.varsleOmBemanning(tenant, mote, personId.mari, [], tildelinger, alleRoller);
            }
        }

        // Intercom (v1.85): én kanal for alle, og to bare for dem som er lagt til.
        for (const [i, navn] of tekst.intercom.entries()) {
            const kanalId = await intercomRepo.opprettKanal(tenantId, navn);
            if (i > 0) await intercomRepo.settTilgang(tenantId, kanalId, { tilgang: 'medlemmer', userIder: INTERCOM_MEDLEMMER[i - 1].map((k) => personId[k]) });
        }

        return { tenantId, slug, brukerId: personId[personaKey] };
    } catch (feil) {
        await tenantsRepo.forkastNyDemo(tenantId).catch(() => {});
        throw feil;
    }
}

/** Setter økten til en av demoens personer. Samme form som en vanlig innlogging. */
async function loggInn(req, tenantId, brukerId) {
    const bruker = await usersRepo.finn(tenantId, brukerId);
    if (!bruker) return false;
    req.session.user = {
        passordMerke: passordMerke(bruker),
        id: bruker.id,
        tenantId: bruker.tenant_id,
        rolle: bruker.rolle,
        navn: bruker.navn,
        epost: bruker.epost,
        sprak: bruker.sprak || null,
        tema: bruker.tema || null,
    };
    // En demo hører ikke til noen konto (v1.64) — en innlogget konto fra før skal ikke følge med inn.
    req.session.konto = null;
    return true;
}

/** Personen bak en av de fire rollene i DENNE demoen. */
async function personaBruker(tenantId, persona) {
    const key = PERSONAS[persona];
    if (!key) return null;
    return usersRepo.finnVedEpost(tenantId, epostFor(key));
}

/**
 * Sletter demoene som er gått ut på tid, med filene. → antall slettet
 *
 * `bare` (en liste med id-er) er for testene: da slettes ALDRI noe utenfor den
 * lista, selv om spørringene skulle være feil. En test mot den delte databasen må
 * ikke kunne slette ekte data når koden den prøver går i stykker — en sabotasje av
 * vilkårene i 1.58-utviklingen slettet hele utviklingsdatabasen før dette kom på plass.
 */
async function ryddUtlopte({ bare = null } = {}) {
    const tillatt = bare ? new Set(bare.map(Number)) : null;
    let antall = 0;
    for (const id of await tenantsRepo.hentUtlopteDemoer()) {
        if (tillatt && !tillatt.has(Number(id))) continue;
        if (await tenantsRepo.slettUtloptDemo(id)) {
            antall++;
            await vedlegg.fjernOrganisasjonensFiler(id).catch((feil) => console.error(`Demo ${id}: filene ble ikke slettet:`, feil.message));
        }
    }
    return antall;
}

module.exports = { lagDemo, loggInn, personaBruker, ryddUtlopte, sondag, VARIGHET_TIMER, PERSONA_NAVN: Object.keys(PERSONAS) };
