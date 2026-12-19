const tenantsRepo = require('../repos/tenants');
const usersRepo = require('../repos/users');
const { config } = require('../config');
const masterAdminsRepo = require('../repos/masterAdmins');
const varslerRepo = require('../repos/varsler');
const samtalerRepo = require('../repos/samtaler');
const brukerVisning = require('../repos/brukerVisningsvalg');
const staffingRolesRepo = require('../repos/staffingRoles');
const designRepo = require('../repos/design');
const { sikreCsrf, loggUt } = require('../auth');
const { lagOversetter, tilgjengeligeSprak } = require('../i18n');
const { visFeil } = require('../feilside');
const { PERSONAS } = require('../demodata');
const { harModul } = require('../moduler');
const { harLovsang } = require('../tilganger');
const { datoISetning } = require('../helpers');
const { SLETT_ETTER_DAGER } = require('../proveperiode');

/** Slår opp tenanten fra URL-sluggen og henger den på req.tenant/res.locals.tenant. */
async function resolveTenant(req, res, next) {
    // Allerede satt av host-baserte egendomene-sjekken i server.js — ikke
    // gjør en ny (feil) oppslag basert på URL-sluggen i så fall.
    if (req.tenant) return next();

    const slug = req.params.tenantSlug;
    const tenant = await tenantsRepo.hentTenantVedSlug(slug);
    if (!tenant) {
        // En tidligere adresse (byttet av master-admin, v1.52) sendes videre til den
        // nye: kalenderabonnementer, appen på hjemskjermen og lenker i gamle varsler
        // og e-poster bruker fortsatt den gamle. 307, ikke 301: samme metode (også
        // POST), og nettleseren husker den ikke for alltid — adressen kan byttes
        // tilbake, og en husket 301 ville da gitt en evig løkke.
        const ny = await tenantsRepo.nySlugFor(slug);
        if (ny) return res.redirect(307, `/t/${ny}` + req.originalUrl.slice(req.baseUrl.length));
    }
    // En demo (v1.58) som er slettet eller gått ut på tid: tilbake til /demo med en
    // forklaring, ikke «fant ikke organisasjonen». «demo-» kan ingen ekte organisasjon
    // ha (tenantsRepo.gyldigSlug).
    if ((!tenant && /^demo-[a-z0-9]+$/.test(slug || '')) || (tenant && tenant.demo && tenant.demo.minutterIgjen <= 0)) {
        return res.redirect('/demo?utlopt=1');
    }
    if (!tenant || tenant.status !== 'active') {
        return visFeil(res, 404, 'feilside.organisasjon');
    }
    req.tenant = tenant;
    res.locals.tenant = tenant;
    next();
}

/**
 * Stenger en modul organisasjonen ikke har (v1.63, src/moduler.js): 404, som for en side
 * som ikke finnes — for denne organisasjonen gjør den ikke det. Flere moduler = minst én.
 * Menyene skjuler det samme (`harModul` i malene); dette gjelder uansett hvordan man kommer dit.
 */
function kreverModul(...moduler) {
    return function (req, res, next) {
        if (harModul(req.tenant, ...moduler)) return next();
        visFeil(res, 404);
    };
}

/**
 * Demoene (v1.58) er sandkasser for hvem som helst på nettet. Det som når UT av
 * sandkassen er derfor stengt: e-postoppsett (ellers en åpen e-postrelé), SSO,
 * egendomene (oppretter nettsteder på serveren via aaPanel), kalenderimport (henter
 * adresser utenfra), push, og alle filopplastinger (disk). Menyen skjuler sidene
 * (src/innstillinger.js); denne sperren gjelder uansett hvordan man kommer dit.
 */
// '/api' og nøkkelen til den (v1.77): en demo er åpen for alle, og en nøkkel derfra ville virket utenfor nettleseren.
// '/admin-integrasjoner' (v1.91): API-nøkler og webhooks når ut av sandkassen på samme måte.
// /admin-sanger/hent (v1.105): vernede sangtekster fra lovsang.no skal ikke inn i en demo.
const DEMO_SPERRET = ['/admin-sso', '/admin-url', '/admin-kalender', '/push', '/feilmelding', '/nettleserfeil', '/api', '/min-konto/api-nokkel', '/admin-integrasjoner', '/admin-sanger/hent', '/gjest'];

function demoSperre(req, res, next) {
    if (!req.tenant || !req.tenant.demo) return next();
    // Til demolinja (partials/demoLinje.ejs): skjemaet for å bytte person, og hvem
    // man er nå (ut fra den oppdiktede adressen, se src/demodata.js).
    res.locals.demoCsrf = sikreCsrf(req);
    const epost = req.session.user && req.session.user.tenantId === req.tenant.id ? req.session.user.epost : '';
    res.locals.demoPersona = Object.keys(PERSONAS).find((p) => `${PERSONAS[p]}@demo.invalid` === epost) || null;
    if (DEMO_SPERRET.some((p) => req.path === p || req.path.startsWith(p + '/'))) {
        return visFeil(res, 403, 'feilside.demo');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.is('multipart/form-data')) {
        return visFeil(res, 403, 'feilside.demo');
    }
    next();
}

/**
 * Prøveperioden fra salgssiden (v1.73, src/proveperiode.js): når tiden er ute, er organisasjonen stengt for alle
 * unntatt master-admin, med en side som forklarer hvorfor og hvem de kan kontakte. Utlogging virker fortsatt. Eget
 * domene er ikke med i en prøveperiode (krever oppsett hos MSP-admin), så den siden er stengt og skjult i menyen.
 */
const PROVE_SPERRET = ['/admin-url'];

function proveSperre(req, res, next) {
    const prove = req.tenant && req.tenant.prove;
    if (!prove) return next();
    const t = res.locals.t;
    const dato = String(prove.utloper).slice(0, 10);
    // Til linja øverst (partials/proveLinje.ejs).
    res.locals.proveKontakt = config.kontakt.til;
    res.locals.proveDato = datoISetning(dato, t);
    if (req.session && req.session.masterAdmin) return next();
    if (prove.utlopt && req.path !== '/logg-ut') {
        const slettes = new Date(Date.parse(dato + 'T00:00:00Z') + SLETT_ETTER_DAGER * 86400000).toISOString().slice(0, 10);
        return res.status(403).render('proveUtlopt', {
            org: req.tenant.navn, dato: datoISetning(dato, t), slettes: datoISetning(slettes, t), kontakt: config.kontakt.til,
        });
    }
    if (PROVE_SPERRET.some((p) => req.path === p || req.path.startsWith(p + '/'))) return visFeil(res, 403, 'feilside.prove');
    next();
}

/**
 * En innlogget master-admin har full tilgang nedover i ALLE tenants (ingen
 * egen tenant-innlogging nødvendig). Dette påvirker kun `res.locals.session`
 * (det views og senere route-handlere leser) — den ekte `req.session.user`
 * forblir urørt/null, så ingen tenant-identitet skrives til den faktiske
 * sesjonen. `user.id` peker på en skjult systembruker-rad (opprettes lazily,
 * gjenbrukes deretter) slik at fravær/notater/live-visning har en ekte id å
 * knytte seg til — denne raden er filtrert bort fra Personer-lista og
 * bemanningssøket (se `skjult`-kolonnen/`hentAlle` i repos/users.js).
 */
async function settEffektivMasterAdminBruker(req, res) {
    // Er master-adminen også en person her (samme e-post, v1.64.4), er det den raden som gjelder:
    // designtilgang, vakter og varsler ligger på den, og den skjulte raden ville aldri fått dem.
    // Tilgangen er fortsatt full (rolle admin), uansett hva raden selv har.
    const egenRad = await usersRepo.finnMasterAdminsEgenRad(req.tenant.id, req.session.masterAdmin.epost);
    if (egenRad) {
        res.locals.session = {
            ...req.session,
            user: {
                id: egenRad.id,
                tenantId: req.tenant.id,
                rolle: 'admin',
                navn: egenRad.navn,
                epost: egenRad.epost,
                sprak: egenRad.sprak || null,
                tema: egenRad.tema || null,
                erMasterAdmin: true,
                // Raden er personens egen: «Min konto» (push, språk, tofaktor) gjelder da også her.
                egenRad: true,
            },
        };
        return;
    }

    const epost = `master-admin-${req.session.masterAdmin.id}@system.local`;

    // Navnet er ikke kosmetikk: master-admin kan skrive i chatten, og en
    // frivillig som får en melding fra «Master-admin» aner ikke hvem det er.
    // Derfor brukes det ekte navnet, med et tillegg som forklarer rollen.
    // Sesjoner fra før navnet ble lagret der har det ikke — da slås det opp.
    let navn = req.session.masterAdmin.navn;
    if (!navn) {
        try {
            const konto = await masterAdminsRepo.finnVedId(req.session.masterAdmin.id);
            navn = konto && konto.navn;
            if (navn) req.session.masterAdmin.navn = navn;
        } catch { /* faller tilbake på standardnavnet under */ }
    }
    // «support» oversettes bevisst IKKE: navnet LAGRES på brukerraden og leses
    // av folk med hvert sitt språkvalg, så det kan ikke oversettes per
    // forespørsel. Ordet er dessuten det samme på norsk, engelsk, svensk og
    // dansk, og forstås bredt ellers.
    const visningsnavn = navn ? `${navn} (support)` : 'Master-admin';

    const bruker = await usersRepo.finnEllerOpprettMasterAdminBruker(
        req.tenant.id, epost, visningsnavn
    );
    // Raden kan være opprettet før navnet ble tatt i bruk, eller
    // master-admin kan ha byttet navn. Da rettes den her.
    if (bruker.navn !== visningsnavn) {
        try {
            await usersRepo.settNavnPaaSkjultBruker(req.tenant.id, bruker.id, visningsnavn);
            bruker.navn = visningsnavn;
        } catch (feil) {
            console.error('Klarte ikke oppdatere master-admin-navnet:', feil.message);
        }
    }

    res.locals.session = {
        ...req.session,
        user: {
            id: bruker.id,
            tenantId: req.tenant.id,
            rolle: 'admin',
            navn: visningsnavn,
            epost: req.session.masterAdmin.epost,
            erMasterAdmin: true,
        },
    };
}

/**
 * Henter det bjella trenger. Kalles fra hver tilgangssjekk under, slik at
 * ENHVER innlogget side har varslene tilgjengelig i malene — bjella står i
 * topplinja overalt, og en side som glemte å hente dem ville vist «0 uleste»
 * uten at noe så galt ut.
 *
 * Feiler oppslaget, vises bjella tom i stedet for at siden faller — varsler
 * er tilleggsinformasjon, ikke noe siden er avhengig av.
 */
/**
 * Setter oversetteren for denne forespørselen. Språket følger brukeren, ikke
 * organisasjonen — et team kan ha både norske og engelsktalende frivillige.
 */
function settSprak(req, res) {
    const bruker = res.locals.session && res.locals.session.user;
    res.locals.t = lagOversetter(bruker && bruker.sprak);
    res.locals.sprakValg = tilgjengeligeSprak();
    res.locals.valgtSprak = res.locals.t.sprak;
    // originalUrl, ikke req.path: middlewaren kjører inne i undersluttere
    // (f.eks. /mote), der req.path er relativ til monteringspunktet og ga
    // «/1» i stedet for «/t/kunde/mote/1». Språkbytte skal sende deg tilbake
    // dit du faktisk sto.
    res.locals.naavaerendeSti = (req.originalUrl || '/').split('?')[0];
}

async function lastVarsler(req, res) {
    settSprak(req, res);
    // Til malene og planUtkast.leser (v1.106). Satt av revaliderBruker fra databasen; master-adminen ser alt uansett.
    res.locals.harLovsang = !!req.harLovsang;
    const bruker = res.locals.session && res.locals.session.user;
    if (!bruker || !bruker.id) return;
    try {
        const [antall, siste, chatUleste, skjulte] = await Promise.all([
            varslerRepo.antallUleste(req.tenant.id, bruker.id),
            // Bjella viser bare de uleste (v1.96.1, valgt av brukeren): et lest varsel går bort derfra, og står under «Se alle».
            varslerRepo.hentSiste(req.tenant.id, bruker.id, undefined, { bareUleste: true }),
            // Tallet på chat-ikonet i menyen. Hentes her sammen med bjella
            // fordi menyen står på hver eneste innloggede side uansett.
            samtalerRepo.antallUleste(req.tenant.id, bruker.id),
            brukerVisning.hentSkjulte(bruker.id),
        ]);
        res.locals.varselAntall = antall;
        // «Bytt organisasjon» (v1.64): bare på installasjonens egen adresse (ikke et eget domene,
        // der velges organisasjonen av adressen), og bare når kontoen har flere.
        res.locals.kanByttOrganisasjon = false;
        if (req.session.konto && req.tenant.basePath) {
            try {
                res.locals.kanByttOrganisasjon = (await usersRepo.medlemskap(req.session.konto.id)).length > 1;
            } catch { /* menyen klarer seg uten */ }
        }
        // Personen er også MSP-admin (samme e-post, v1.70.1): en vei dit fra menyen. Den spør etter MSP-passordet,
        // kontoen gir ikke tilgang i seg selv. På et egendomene står innloggingen på vår egen adresse.
        res.locals.mspLenke = null;
        if (!req.session.masterAdmin && bruker.epost) {
            try {
                if (await require('../masterInnlogging').finnMedNoyaktigEpost(bruker.epost)) {
                    res.locals.mspLenke = req.tenant.basePath ? '/master' : (config.baseUrlOverride ? `${config.baseUrlOverride.replace(/\/$/, '')}/master` : null);
                }
            } catch { /* menyen klarer seg uten */ }
        }
        // Teksten lages her, på brukerens språk (settSprak over) — se src/varseltekst.js.
        res.locals.varselListe = require('../varseltekst').medTekst(siste, res.locals.t);
        res.locals.chatUleste = chatUleste;

        // Menypunktet for søndagsskolen vises bare når menigheten faktisk har
        // slike roller. Ett lite oppslag her framfor at hver mal må hente det.
        try {
            const ssRoller = await staffingRolesRepo.hentIGruppe(req.tenant.id, 'sondagsskole');
            res.locals.harSondagsskoleroller = ssRoller.length > 0;
        } catch {
            res.locals.harSondagsskoleroller = false;
        }

        // Design (migrering 048): kan denne personen bestille, eller levere?
        // Hentes fra databasen hver gang og står IKKE i sesjonskaken — en admin
        // som tar tilgangen fra noen skal virke med én gang, ikke først når
        // personen logger inn på nytt. Feiler oppslaget, står `designTilgang`
        // urørt (undefined), og kreverDesignTilgang under avviser da: tilgang
        // som ikke kunne bekreftes gis ikke.
        try {
            const designTilgang = await usersRepo.hentDesignTilgang(req.tenant.id, bruker.id);
            res.locals.designTilgang = designTilgang;
            // Tallet på menypunktet: uåpnede bestillinger, bare for dem som
            // kan gjøre noe med dem.
            res.locals.designNye = designTilgang.erDesigner
                ? await designRepo.antallNye(req.tenant.id)
                : 0;
        } catch (feil) {
            console.error('Klarte ikke hente designtilgang:', feil.message);
        }

        // Intercom (v1.81): kan personen sette opp basestasjonen? Admin alltid, ellers den som er med i gruppen
        // «Basestasjoner». Fra databasen hver gang, som designtilgangen; feiler oppslaget, er svaret nei.
        try {
            res.locals.kanIntercomBase = bruker.rolle === 'admin' || !!req.session.masterAdmin
                || await usersRepo.hentIntercomBase(req.tenant.id, bruker.id);
        } catch (feil) {
            res.locals.kanIntercomBase = false;
            console.error('Klarte ikke hente basestasjonstilgang:', feil.message);
        }

        // Organisasjonens egne verdier tas vare på FØR sammenslåingen.
        // «Min konto» må kunne vise nøyaktig de valgene organisasjonen
        // faktisk tilbyr — leste den det sammenslåtte objektet, ville et valg
        // brukeren selv har skjult sett ut som om admin hadde skrudd det av,
        // og da forsvant muligheten til å slå det på igjen.
        res.locals.orgVisning = {};
        for (const felt of Object.values(brukerVisning.VALG)) {
            res.locals.orgVisning[felt] = req.tenant.settings[felt];
        }

        // Det den enkelte har skjult, legges oppå det organisasjonen har
        // skrudd av. Gjøres HER, ikke i hver enkelt mal, slik at Notestativet
        // og live-visningen leser `tenant.settings.visX` nøyaktig som før og
        // ikke trenger å vite at det finnes to lag.
        brukerVisning.slaSammen(req.tenant.settings, skjulte);
        res.locals.mineSkjulte = skjulte;
        // Bjella står i topplinja på ALLE innloggede sider, også de som ikke
        // selv har noe skjema og derfor ikke sender inn en csrf-token.
        res.locals.varselCsrf = sikreCsrf(req);
    } catch (feil) {
        console.error('Klarte ikke hente varsler:', feil.message);
    }
}

/** Krever at noen er logget inn for DENNE tenanten (ikke bare en gyldig sesjon fra en annen) — eller er master-admin. */
/**
 * Henter brukerens NÅVÆRENDE rolle og status fra databasen og oppdaterer
 * sesjonen til å reflektere dem — leser aldri kun det sesjonskaken sier.
 *
 * Uten dette beholder en deaktivert, nedgradert eller slettet bruker den
 * gamle tilgangen i inntil 30 dager (sesjonskakens levetid): `kreverRolle`
 * sjekker bare `session.user.rolle`, som ble satt ved INNLOGGING og aldri
 * oppdatert siden — nøyaktig samme svakhet som designtilgangen bevisst
 * unngår ved å alltid lese fra databasen (se `hentDesignTilgang` og
 * filkommentaren i `src/repos/design.js`). Denne funksjonen gir kjernen i
 * auth samme egenskap.
 *
 * Returnerer `true` og oppdaterer `req.session.user` hvis kontoen fortsatt
 * er aktiv i DENNE tenanten, `false` hvis den er deaktivert, slettet, eller
 * ikke lenger finnes her — kallstedet MÅ da logge ut og avvise.
 *
 * Ett ekstra oppslag per innlogget forespørsel, på primærnøkkel — samme
 * kostnadsklasse som de andre oppslagene `lastVarsler` allerede gjør på
 * hver eneste innloggede side.
 */
async function revaliderBruker(req) {
    const bruker = req.session.user;
    if (!bruker) return false;
    const rad = await usersRepo.finn(req.tenant.id, bruker.id);
    if (!rad || rad.status !== 'active') return false;
    // Selvhelbredende: en rolle (eller navn/e-post) admin nettopp endret
    // slår gjennom med én gang, uten at brukeren må logge ut og inn igjen.
    req.session.user.rolle = rad.rolle;
    req.session.user.navn = rad.navn;
    req.session.user.epost = rad.epost;
    // Lovsang (v1.106, src/tilganger.js) ligger utenfor kjeden og aldri i økta: fra raden, ved hver forespørsel.
    req.harLovsang = harLovsang(rad, req.tenant);
    return true;
}

/**
 * Samme prinsipp for master-admin som revaliderBruker for alle andre: finnes
 * kontoen FORTSATT? Uten dette beholdt en fjernet master-admin tilgang til
 * /master og til ALLE organisasjoner i inntil 30 dager (sesjonskakens
 * levetid). Avvises den, fjernes master-admin-delen av sesjonen med én gang.
 */
async function revaliderMasterAdmin(req) {
    const okt = req.session && req.session.masterAdmin;
    if (!okt || !okt.id) return false;
    const konto = await masterAdminsRepo.finnVedId(okt.id);
    if (!konto) {
        req.session.masterAdmin = null;
        return false;
    }
    okt.navn = konto.navn;
    okt.epost = konto.epost;
    return true;
}

async function kreverInnlogget(req, res, next) {
    if (req.session.masterAdmin && await revaliderMasterAdmin(req)) {
        await settEffektivMasterAdminBruker(req, res);
        await lastVarsler(req, res);
        return next();
    }
    if (!req.session.user || req.session.user.tenantId !== req.tenant.id) {
        return res.redirect(`${req.tenant.basePath}/logg-inn`);
    }
    if (!(await revaliderBruker(req))) {
        loggUt(req);
        return res.redirect(`${req.tenant.basePath}/logg-inn`);
    }
    await lastVarsler(req, res);
    next();
}

/**
 * Fabrikk for rolle-baserte tilgangssjekker — bygger en middleware som
 * krever at innlogget bruker har én av de oppgitte rollene (eller er
 * master-admin, som alltid slipper gjennom som "admin").
 */
/** `lovsang: true` (v1.106): slipper også inn den som har Lovsang (src/tilganger.js), som ikke står i `rolle`. */
function kreverRolle(tillatteRoller, { lovsang = false } = {}) {
    return async function (req, res, next) {
        if (req.session.masterAdmin && await revaliderMasterAdmin(req)) {
            await settEffektivMasterAdminBruker(req, res);
            await lastVarsler(req, res);
            return next();
        }
        if (!req.session.user || req.session.user.tenantId !== req.tenant.id) {
            return res.redirect(`${req.tenant.basePath}/logg-inn`);
        }
        if (!(await revaliderBruker(req))) {
            loggUt(req);
            return res.redirect(`${req.tenant.basePath}/logg-inn`);
        }
        // Sjekkes ETTER revalidering — mot den nåværende rollen, ikke en
        // rolle sesjonskaken husker fra innloggingsøyeblikket.
        if (!tillatteRoller.includes(req.session.user.rolle) && !(lovsang && req.harLovsang)) {
            return visFeil(res, 403);
        }
        await lastVarsler(req, res);
        next();
    };
}

// Full tilgang — møter, roller, personer, SSO, merkevare, alt.
const kreverAdmin = kreverRolle(['admin']);

// Som admin, men uten SSO/Merkevare — møter (inkl. opprett/slett), roller, personer.
const kreverAnsattEllerHoyere = kreverRolle(['admin', 'ansatt']);

// Kun møteinnhold: se møteliste, redigere program/bemanning/styring på et
// eksisterende møte — IKKE opprette/slette møter, roller, personer, SSO, merkevare.
const kreverMoteRedigering = kreverRolle(['admin', 'ansatt', 'moteleder']);

// Sangbiblioteket (v1.106): admin og ansatt, og den som har Lovsang. Det Lovsang ikke får der (arkiver, slett, rapporten),
// stenger adminSanger.js selv.
const kreverSangbibliotek = kreverRolle(['admin', 'ansatt'], { lovsang: true });

/**
 * Søndagsskolesiden.
 *
 * Egen liste, ikke gjenbruk av kreverMoteRedigering: en søndagsskoleleder skal
 * kunne bemanne barneopplegget og fylle ut tema og mat, men IKKE redigere
 * hovedmøtets kjøreplan. Motsatt vei slipper møtelederen inn her, siden de
 * uansett ser og styrer hele møtet.
 */
const kreverSondagsskole = kreverRolle(['admin', 'ansatt', 'moteleder', 'sondagsskoleleder']);

/**
 * Designbestillinger: krever at personen er merket som bestiller eller
 * designer (to avkrysninger på personen, ikke en tilgangsrolle).
 *
 * MÅ stå ETTER kreverInnlogget, som er den som fyller `designTilgang`. Å være
 * admin gir ingen tilgang her — det er valgt at «utvalgte personer» skal
 * bestemme, uavhengig av tilgangsnivå.
 */
function kreverDesignTilgang(req, res, next) {
    const tilgang = res.locals.designTilgang;
    if (!tilgang || (!tilgang.kanBestille && !tilgang.erDesigner)) {
        return visFeil(res, 403);
    }
    next();
}

/** Basestasjonen (v1.81): admin, eller med i gruppen «Basestasjoner». MÅ stå ETTER kreverInnlogget (som fyller verdien). */
function kreverIntercomBase(req, res, next) {
    if (res.locals.kanIntercomBase !== true) return visFeil(res, 403);
    next();
}

// Til /master, som viser innloggingen når man ikke er logget inn. Det sto
// /master/logg-inn her — en side som bare finnes for POST, så en utløpt økt
// endte på en 404 i stedet for innloggingen.
async function kreverMasterAdmin(req, res, next) {
    if (!req.session.masterAdmin || !(await revaliderMasterAdmin(req))) {
        return res.redirect('/master');
    }
    next();
}

module.exports = {
    resolveTenant,
    revaliderBruker,
    revaliderMasterAdmin,
    kreverInnlogget,
    kreverAdmin,
    kreverAnsattEllerHoyere,
    kreverMoteRedigering,
    kreverSangbibliotek,
    kreverSondagsskole,
    kreverRolle,
    kreverDesignTilgang,
    kreverIntercomBase,
    kreverMasterAdmin,
    demoSperre,
    DEMO_SPERRET,
    proveSperre,
    PROVE_SPERRET,
    kreverModul,
};
