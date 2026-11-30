/**
 * Moduler (v1.63): hvilke funksjoner en organisasjon har.
 *
 * To nivåer, lagret i `tenant_moduler_av` som det som er SLÅTT AV (fravær = på):
 *  - `master`: MSP-admin bestemmer hva kunden har (/master/tenants/:id) — en kunde kan
 *    f.eks. ha bare Design, eller bare Bemanning;
 *  - `org`: kundens egen admin kan skjule moduler de har, men ikke bruker
 *    (Innstillinger → Oppsett). Aldri slå PÅ noe master har slått av: det effektive
 *    settet er alle moduler minus begge listene.
 *
 * En modul som er av, er BÅDE skjult (menyer, sider, søk) og stengt (404 fra
 * `kreverModul`). Dataene beholdes og kommer tilbake når modulen slås på igjen.
 *
 * «moter» er ingen bryter: møtelista, møtesiden og kalenderimporten finnes så lenge minst
 * én møtemodul er på. Med bare Design på finnes det ingen møter å vise.
 */

/** Rekkefølgen er visningsrekkefølgen i /master og under Oppsett. */
const MODULER = ['bemanning', 'kjoreplan', 'sanger', 'chat', 'sondagsskole', 'besok', 'mat', 'design', 'intercom', 'integrasjoner', 'lys'];

/**
 * Moduler som er AV for en ny organisasjon (v1.99): Lys er et tillegg som MSP-admin slår på (valgt av brukeren). Unntaket fra
 * regelen om at en ny modul er på for alle: tenantsRepo.opprett legger dem inn som slått av på master-nivå, og migrering 092
 * gjorde det samme for organisasjonene som fantes.
 */
const STANDARD_AV = ['lys'];

/** Moduler som hører til et møte — én av dem gir møtelista («moter»). */
const MOTEMODULER = ['bemanning', 'kjoreplan', 'sondagsskole', 'besok', 'mat'];

/** Sangbiblioteket og notestativet bygger på kjøreplanen (sangene står i møteplanen). */
// Lys (v1.99) åpner møtenes kjøreplaner, så uten Kjøreplan har den ingenting å vise.
const KREVER = { sanger: ['kjoreplan'], lys: ['kjoreplan'] };

const gyldig = (modul) => MODULER.includes(modul);

/**
 * Det effektive settet: alle moduler minus det master og organisasjonen har slått av,
 * minus det som mangler en modul det krever — pluss «moter» når en møtemodul er på.
 */
function aktive({ master = [], org = [] } = {}) {
    const av = new Set([...master, ...org]);
    const sett = new Set(MODULER.filter((m) => !av.has(m)));
    for (const [modul, krav] of Object.entries(KREVER)) {
        if (krav.some((k) => !sett.has(k))) sett.delete(modul);
    }
    if (MOTEMODULER.some((m) => sett.has(m))) sett.add('moter');
    return sett;
}

/**
 * `moduler_av` fra tenant-spørringen («master:chat,org:mat») til { master, org }.
 * Ukjente nivåer og moduler hoppes over — en gammel rad for en modul som er fjernet,
 * skal ikke slå noe av.
 */
function tolkAv(raa) {
    const av = { master: [], org: [] };
    for (const del of String(raa || '').split(',')) {
        const [niva, modul] = del.split(':');
        if (av[niva] && gyldig(modul)) av[niva].push(modul);
    }
    return av;
}

/** Har organisasjonen MINST ÉN av modulene? (`tenant.moduler` er et Set.) */
function harModul(tenant, ...moduler) {
    const sett = tenant && tenant.moduler;
    return !!sett && moduler.some((m) => sett.has(m));
}

/**
 * Navn og forklaring på leserens språk, i visningsrekkefølge — til skjemaene i /master og
 * under Oppsett. Nøklene står bokstavelig her (test-oversettelser leter etter dem).
 */
function tekster(t) {
    const T = {
        bemanning: [t('modul.bemanning'), t('modul.bemanningHjelp')],
        kjoreplan: [t('modul.kjoreplan'), t('modul.kjoreplanHjelp')],
        sanger: [t('modul.sanger'), t('modul.sangerHjelp')],
        chat: [t('modul.chat'), t('modul.chatHjelp')],
        sondagsskole: [t('modul.sondagsskole'), t('modul.sondagsskoleHjelp')],
        besok: [t('modul.besok'), t('modul.besokHjelp')],
        mat: [t('modul.mat'), t('modul.matHjelp')],
        design: [t('modul.design'), t('modul.designHjelp')],
        intercom: [t('modul.intercom'), t('modul.intercomHjelp')],
        integrasjoner: [t('modul.integrasjoner'), t('modul.integrasjonerHjelp')],
        lys: [t('modul.lys'), t('modul.lysHjelp')],
    };
    return MODULER.map((key) => ({ key, navn: T[key][0], hjelp: T[key][1] }));
}

module.exports = { MODULER, STANDARD_AV, MOTEMODULER, KREVER, gyldig, aktive, tolkAv, harModul, tekster };
