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
const { harModul } = require('./moduler');
const { innstillingssider } = require('./innstillinger');
const { iDag, lagKortDato } = require('./helpers');

/** «De neste fire ukene»: fra i dag til og med i dag + 27, som lovsangsbolkene på forsiden. */
const DAGER = 28;

function leggTilDager(dato, n) {
    return new Date(Date.parse(`${dato}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

const KORT = [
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
