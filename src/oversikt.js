/**
 * Oversikten for admin, ansatt og møteleder (v1.110): det som venter de neste fire ukene, ett kort per del av appen.
 *
 * `KORT` er hele lista, og rekkefølgen er rekkefølgen på siden. En ny modul (medlemmer, nyheter, regnskap) legger til ETT kort
 * her med sin egen `vis` og `hent`; ruta og malen endres ikke. Hvert kort:
 *   - `vis(k)`: om kortet finnes for personen. Bruk `k.sider` (innstillingssidene personen har, src/innstillinger.js) der siden
 *     kortet lenker til står der: da følger kortet de samme reglene som menyen (rolle, modul, demo, prøve), og en lenke som gir
 *     403 eller 404 kan ikke oppstå uten at menyen også er feil. Ellers `k.har(modul)`; rollen er sikret av ruta.
 *   - `hent(k)`: linjene, `[{ tekst, url?, tall?, under? }]`. Tom liste = ingenting venter, og kortet står bare som navn nederst.
 *     All tekst lages her med `k.t('…', { n })` og nøkkelen skrevet ut (test-oversettelser leter etter den).
 * Spørringene står i repos/oversikt.js: bare tellinger og korte lister.
 */
const oversiktRepo = require('./repos/oversikt');
const designRepo = require('./repos/design');
const { harModul } = require('./moduler');
const { innstillingssider } = require('./innstillinger');
const { iDag, lagKortDato } = require('./helpers');

/** «De neste fire ukene»: fra i dag til og med i dag + 27, som lovsangsbolkene på forsiden. */
const DAGER = 28;
/** «Uten kjøreplan» gjelder bare de neste to ukene: et møte om tre uker skal ikke ha en plan ennå. */
const UTEN_PLAN_DAGER = 14;

function leggTilDager(dato, n) {
    return new Date(Date.parse(`${dato}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

/** Høyst så mange møter listes under et tall; resten blir «og {n} møter til». */
const MAKS_MOTER = 3;

/**
 * Møtene under et tall: de første `MAKS_MOTER` med lenke, og «og {n} møter til».
 * `moter` er `[{ id, dato, tid, tittel, detalj? }]`; `sti(id)` gir adressen inne i organisasjonen.
 */
function moteLinjer(k, moter, sti) {
    const linjer = moter.slice(0, MAKS_MOTER).map((m) => ({
        tekst: m.detalj ? k.t('oversikt.moteMedRoller', { mote: k.moteTekst(m), roller: m.detalj }) : k.moteTekst(m),
        url: k.basePath + sti(m.id),
        under: true,
    }));
    if (moter.length > MAKS_MOTER) linjer.push({ tekst: k.t('oversikt.flereMoter', { n: moter.length - MAKS_MOTER }), under: true });
    return linjer;
}

const KORT = [
    {
        key: 'bemanning',
        navn: (k) => k.t('mote.bemanning'),
        lenke: (k) => ({ url: `${k.basePath}/admin/matrise`, tekst: k.t('nav.matrise') }),
        vis: (k) => k.har('bemanning'),
        async hent(k) {
            const [hull, venter] = await Promise.all([
                oversiktRepo.hullIBemanning(k.tenant.id, k.idag, k.til),
                k.tenant.settings.krevSvar ? oversiktRepo.ventendeSvar(k.tenant.id, k.idag, k.til) : 0,
            ]);
            const linjer = [];
            if (hull.length > 0) {
                linjer.push({ tekst: k.t('oversikt.bemanning.hull', { n: hull.length }) });
                const avbud = hull.filter((h) => h.avbud).length;
                if (avbud > 0) linjer.push({ tekst: k.t('oversikt.bemanning.avbud', { n: avbud }), under: true });
                // Ett møte per linje, med rollene som mangler (møtets egne roller står bare på redigeringen, ikke i matrisen).
                const moter = [];
                for (const h of hull) {
                    const forrige = moter[moter.length - 1];
                    if (forrige && forrige.id === h.id) forrige.roller.push(h.navn);
                    else moter.push({ ...h, roller: [h.navn] });
                }
                linjer.push(...moteLinjer(k, moter.map((m) => ({ ...m, detalj: m.roller.join(', ') })), (id) => `/mote/${id}/rediger`));
            }
            if (venter > 0) linjer.push({ tekst: k.t('oversikt.bemanning.venter', { n: venter }) });
            return linjer;
        },
    },
    {
        key: 'kjoreplan',
        navn: (k) => k.t('mote.kjoreplan'),
        lenke: (k) => ({ url: `${k.basePath}/admin`, tekst: k.t('nav.planleggMote') }),
        vis: (k) => k.har('kjoreplan'),
        async hent(k) {
            const [utkast, utenPlan] = await Promise.all([
                oversiktRepo.planUtkast(k.tenant.id, k.idag, k.til),
                oversiktRepo.utenKjoreplan(k.tenant.id, k.idag, leggTilDager(k.idag, UTEN_PLAN_DAGER - 1)),
            ]);
            const linjer = [];
            const tilPlanen = (id) => `/mote/${id}/kjoreplan`;
            if (utkast.length > 0) linjer.push({ tekst: k.t('oversikt.kjoreplan.utkast', { n: utkast.length }) }, ...moteLinjer(k, utkast, tilPlanen));
            if (utenPlan.length > 0) linjer.push({ tekst: k.t('oversikt.kjoreplan.utenPlan', { n: utenPlan.length }) }, ...moteLinjer(k, utenPlan, tilPlanen));
            return linjer;
        },
    },
    {
        key: 'kalender',
        navn: (k) => k.t('oversikt.kalender.tittel'),
        lenke: (k) => ({ url: `${k.basePath}/admin-kalender`, tekst: k.t('nav.import') }),
        vis: (k) => k.sider.has('kalender'),
        async hent(k) {
            const { forslag, feil } = await oversiktRepo.kalenderStatus(k.tenant.id);
            const linjer = [];
            if (forslag > 0) linjer.push({ tekst: k.t('oversikt.kalender.forslag', { n: forslag }) });
            if (feil) linjer.push({ tekst: k.t('oversikt.kalender.feil') });
            return linjer;
        },
    },
    {
        key: 'design',
        navn: (k) => k.t('design.tittel'),
        lenke: (k) => ({ url: `${k.basePath}/design`, tekst: k.t('design.forside.seBestillinger') }),
        // Som ellers i appen: bare den som er bestiller eller designer (lest fra databasen av lastVarsler), også for admin.
        vis: (k) => k.har('design') && !!k.designTilgang && (k.designTilgang.kanBestille || k.designTilgang.erDesigner),
        async hent(k) {
            // Den samme som forsiden: synligheten står i spørringen, så tallene er bare for bestillinger personen ser.
            const erDesigner = !!k.designTilgang.erDesigner;
            const s = await designRepo.hentSammendrag(k.tenant.id, { id: k.bruker.id, erDesigner }, k.idag);
            // Etikett med tallet bak, som forsidekortet (partials/designForside.ejs): «Nye 2» bøyes riktig på alle språk.
            return [
                { tekst: erDesigner ? k.t('design.forside.nye') : k.t('design.forside.venter'), tall: s.ny },
                { tekst: k.t('design.status.pagar'), tall: s.pagar },
                { tekst: k.t('design.forsinket'), tall: s.forsinket },
            ].filter((l) => l.tall > 0);
        },
    },
    {
        key: 'besok',
        navn: (k) => k.t('nav.besok'),
        lenke: (k) => ({ url: `${k.basePath}/admin-besok`, tekst: k.t('nav.besok') }),
        vis: (k) => k.sider.has('besok'),
        async hent(k) {
            // De siste fire ukene, til og med i går. Tallene registreres på møtesiden.
            const moter = await oversiktRepo.besokMangler(k.tenant.id, leggTilDager(k.idag, -DAGER), leggTilDager(k.idag, -1));
            if (!moter || moter.length === 0) return [];
            return [{ tekst: k.t('oversikt.besok.mangler', { n: moter.length }) }, ...moteLinjer(k, moter, (id) => `/mote/${id}`)];
        },
    },
    {
        key: 'personer',
        navn: (k) => k.t('nav.personer'),
        lenke: (k) => ({ url: `${k.basePath}/admin-personer`, tekst: k.t('nav.personer') }),
        vis: (k) => k.sider.has('personer'),
        async hent(k) {
            const { invitert, utlopt } = await oversiktRepo.invitasjoner(k.tenant.id);
            if (invitert === 0) return [];
            const linjer = [{ tekst: k.t('oversikt.personer.invitert', { n: invitert }) }];
            if (utlopt > 0) linjer.push({ tekst: k.t('oversikt.personer.utlopt', { n: utlopt }), under: true });
            return linjer;
        },
    },
    {
        key: 'integrasjoner',
        navn: (k) => k.t('nav.integrasjoner'),
        lenke: (k) => ({ url: `${k.basePath}/admin-integrasjoner`, tekst: k.t('nav.integrasjoner') }),
        vis: (k) => k.sider.has('integrasjoner'),
        async hent(k) {
            const n = await oversiktRepo.stoppedeWebhooks(k.tenant.id);
            return n > 0 ? [{ tekst: k.t('oversikt.integrasjoner.stoppet', { n }) }] : [];
        },
    },
];

/**
 * Konteksten kortene får. Rollen og designtilgangen er lest fra databasen av middlewaren (revaliderBruker, lastVarsler);
 * innstillingssidene med de samme argumentene som menyen (partials/nav.ejs).
 */
function lagKontekst(req, res) {
    const tenant = req.tenant;
    const t = res.locals.t;
    const bruker = res.locals.session.user;
    const erMaster = !!req.session.masterAdmin;
    const idag = iDag();
    const sider = innstillingssider(tenant.basePath, t, bruker.rolle, erMaster, !!tenant.demo, tenant.moduler, !!tenant.prove,
        res.locals.kanIntercomBase === true);
    const kortDato = lagKortDato(t);
    return {
        tenant,
        basePath: tenant.basePath,
        t,
        bruker,
        rolle: bruker.rolle,
        erMaster,
        idag,
        til: leggTilDager(idag, DAGER - 1),
        sider: new Set(sider.map((s) => s.key)),
        designTilgang: res.locals.designTilgang || null,
        har: (...m) => harModul(tenant, ...m),
        leggTilDager,
        /** Et møte i en linje: «27. des. kl. 11:00: Gudstjeneste», eller uten tittel bare dato og tid. */
        moteTekst(m) {
            const dato = kortDato(m.dato);
            return m.tittel ? t('oversikt.mote', { dato, tid: m.tid, tittel: m.tittel }) : t('oversikt.moteUtenTittel', { dato, tid: m.tid });
        },
    };
}

/**
 * Kjører kortene personen skal se, samtidig. Et kort som feiler, tar ikke ned siden: feilen går til feilloggen
 * (console.error), og kortet sier at tallene ikke kunne hentes.
 * @returns {Promise<{ aktive: object[], stille: object[] }>} `aktive` har noe som venter, `stille` ikke.
 */
async function byggOversikt(k, kort = KORT) {
    const synlige = kort.filter((c) => c.vis(k));
    const ferdige = await Promise.all(synlige.map(async (c) => {
        let linjer;
        try {
            linjer = await c.hent(k);
        } catch (feil) {
            console.error(`Oversikten: kortet «${c.key}» feilet`, feil);
            linjer = [{ tekst: k.t('oversikt.kunneIkkeHente') }];
        }
        return { key: c.key, navn: c.navn(k), lenke: c.lenke(k), linjer };
    }));
    return { aktive: ferdige.filter((c) => c.linjer.length > 0), stille: ferdige.filter((c) => c.linjer.length === 0) };
}

module.exports = { KORT, DAGER, byggOversikt, lagKontekst, leggTilDager };
