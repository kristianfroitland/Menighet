/**
 * Aktivitetsloggen, den rene delen (v1.54): hvilke handlinger som finnes, og
 * teksten på leserens språk. Ingen database her — derfor kan test-oversettelser
 * sjekke at hver tekst finnes på alle språk.
 *
 * En rad lagres som `handling` + `verdier` (JSON), som varslene (se varseltekst.js).
 * Verdiene er det brukerne selv har skrevet (møtetitler, navn, roller) og
 * oversettes aldri; datoer, tilgangsnivå og eksporttyper gjøres om først her.
 *
 * **Ny handling:** legg den til i HANDLINGER med en `aktivitet.*`-nøkkel (alle åtte
 * språk), og kall `aktivitet.logg(req, res, '<handling>', verdier)` fra ruten.
 * `logg` godtar ingen handling som ikke står her.
 */
const { formaterDato } = require('./helpers');
const { moteNavn } = require('./varseltekst');

// kategori: filteret på siden.
const HANDLINGER = {
    'mote.opprettet': { nokkel: 'aktivitet.moteOpprettet', kategori: 'moter' },
    'mote.endret': { nokkel: 'aktivitet.moteEndret', kategori: 'moter' },
    'mote.flyttet': { nokkel: 'aktivitet.moteFlyttet', kategori: 'moter' },
    'mote.slettet': { nokkel: 'aktivitet.moteSlettet', kategori: 'moter' },
    'mote.bemanning': { nokkel: 'aktivitet.moteBemanning', kategori: 'moter' },
    'mote.planPublisert': { nokkel: 'aktivitet.planPublisert', kategori: 'kjoreplaner' },
    'mote.planUtkast': { nokkel: 'aktivitet.planUtkast', kategori: 'kjoreplaner' },
    // Lenken til gjestene (v1.109).
    'mote.gjestelenkeLaget': { nokkel: 'aktivitet.gjestelenkeLaget', kategori: 'kjoreplaner' },
    'mote.gjestelenkeByttet': { nokkel: 'aktivitet.gjestelenkeByttet', kategori: 'kjoreplaner' },
    'mote.gjestelenkeAv': { nokkel: 'aktivitet.gjestelenkeAv', kategori: 'kjoreplaner' },
    'plan.punktLagtTil': { nokkel: 'aktivitet.planPunktLagtTil', kategori: 'kjoreplaner' },
    'plan.punktEndret': { nokkel: 'aktivitet.planPunktEndret', kategori: 'kjoreplaner' },
    'plan.punktFlyttet': { nokkel: 'aktivitet.planPunktFlyttet', kategori: 'kjoreplaner' },
    'plan.punktSlettet': { nokkel: 'aktivitet.planPunktSlettet', kategori: 'kjoreplaner' },
    'plan.sortert': { nokkel: 'aktivitet.planSortert', kategori: 'kjoreplaner' },
    // Siden for en bolk (v1.106): én handling for alt Lovsang gjør i bolken.
    'plan.bolkFylt': { nokkel: 'aktivitet.planBolkFylt', kategori: 'kjoreplaner' },
    'plan.malImportert': { nokkel: 'aktivitet.planMalImportert', kategori: 'kjoreplaner' },
    'plan.kopiert': { nokkel: 'aktivitet.planKopiert', kategori: 'kjoreplaner' },
    'plan.ovelseFjernet': { nokkel: 'aktivitet.planOvelseFjernet', kategori: 'kjoreplaner' },
    'serie.opprettet': { nokkel: 'aktivitet.serieOpprettet', kategori: 'moter' },
    'serie.endret': { nokkel: 'aktivitet.serieEndret', kategori: 'moter' },
    'serie.stoppet': { nokkel: 'aktivitet.serieStoppet', kategori: 'moter' },
    'person.invitert': { nokkel: 'aktivitet.personInvitert', kategori: 'personer' },
    'person.lagtTil': { nokkel: 'aktivitet.personLagtTil', kategori: 'personer' },
    'person.endret': { nokkel: 'aktivitet.personEndret', kategori: 'personer' },
    'person.rolle': { nokkel: 'aktivitet.personRolle', kategori: 'personer' },
    'person.nyttPassord': { nokkel: 'aktivitet.personNyttPassord', kategori: 'personer' },
    'person.passordlenke': { nokkel: 'aktivitet.personPassordlenke', kategori: 'personer' },
    'person.laastOpp': { nokkel: 'aktivitet.personLaastOpp', kategori: 'personer' },
    'person.tofaktorAv': { nokkel: 'aktivitet.personTofaktorAv', kategori: 'personer' },
    'person.deaktivert': { nokkel: 'aktivitet.personDeaktivert', kategori: 'personer' },
    'person.reaktivert': { nokkel: 'aktivitet.personReaktivert', kategori: 'personer' },
    'person.slettet': { nokkel: 'aktivitet.personSlettet', kategori: 'personer' },
    // Gjester (v1.109): personer uten konto.
    'gjest.lagtTil': { nokkel: 'aktivitet.gjestLagtTil', kategori: 'personer' },
    'gjest.invitert': { nokkel: 'aktivitet.gjestInvitert', kategori: 'personer' },
    'gjest.slettet': { nokkel: 'aktivitet.gjestSlettet', kategori: 'personer' },
    'rolle.opprettet': { nokkel: 'aktivitet.rolleOpprettet', kategori: 'innhold' },
    'rolle.endret': { nokkel: 'aktivitet.rolleEndret', kategori: 'innhold' },
    'rolle.slettet': { nokkel: 'aktivitet.rolleSlettet', kategori: 'innhold' },
    'sang.arkivert': { nokkel: 'aktivitet.sangArkivert', kategori: 'innhold' },
    'sang.hentetFram': { nokkel: 'aktivitet.sangHentetFram', kategori: 'innhold' },
    'sang.slettet': { nokkel: 'aktivitet.sangSlettet', kategori: 'innhold' },
    // Sanger lagt inn eller endret gjennom skrive-API-et (v1.98): én linje per forespørsel, ikke per sang.
    'sang.api': { nokkel: 'aktivitet.sangApi', kategori: 'innhold' },
    // Sanger hentet fra et sangbibliotek som lovsang.no (v1.105): én linje per import.
    'sang.importert': { nokkel: 'aktivitet.sangImportert', kategori: 'innhold' },
    'mal.slettet': { nokkel: 'aktivitet.malSlettet', kategori: 'innhold' },
    'innstillinger.sso': { nokkel: 'aktivitet.innstSso', kategori: 'innstillinger' },
    'innstillinger.smtp': { nokkel: 'aktivitet.innstSmtp', kategori: 'innstillinger' },
    'innstillinger.paaminnelse': { nokkel: 'aktivitet.innstPaaminnelse', kategori: 'innstillinger' },
    'innstillinger.merkevare': { nokkel: 'aktivitet.innstMerkevare', kategori: 'innstillinger' },
    'innstillinger.url': { nokkel: 'aktivitet.innstUrl', kategori: 'innstillinger' },
    'innstillinger.urlFjernet': { nokkel: 'aktivitet.innstUrlFjernet', kategori: 'innstillinger' },
    'innstillinger.oppsett': { nokkel: 'aktivitet.innstOppsett', kategori: 'innstillinger' },
    'innstillinger.moduler': { nokkel: 'aktivitet.innstModuler', kategori: 'innstillinger' },
    'innstillinger.kalenderlenker': { nokkel: 'aktivitet.innstKalenderlenker', kategori: 'innstillinger' },
    'innstillinger.kalenderimport': { nokkel: 'aktivitet.innstKalenderimport', kategori: 'innstillinger' },
    'eksport.lastetNed': { nokkel: 'aktivitet.eksportLastetNed', kategori: 'innstillinger' },
    'integrasjon.nokkelLaget': { nokkel: 'aktivitet.integrasjonNokkelLaget', kategori: 'innstillinger' },
    'integrasjon.nokkelSlettet': { nokkel: 'aktivitet.integrasjonNokkelSlettet', kategori: 'innstillinger' },
    'integrasjon.webhookLaget': { nokkel: 'aktivitet.integrasjonWebhookLaget', kategori: 'innstillinger' },
    'integrasjon.webhookEndret': { nokkel: 'aktivitet.integrasjonWebhookEndret', kategori: 'innstillinger' },
    'integrasjon.webhookSlettet': { nokkel: 'aktivitet.integrasjonWebhookSlettet', kategori: 'innstillinger' },
    // Lys koblet til eller fra (v1.99): «Logg inn med Showflow» og Min konto.
    'lys.koblet': { nokkel: 'aktivitet.lysKoblet', kategori: 'innstillinger' },
    'lys.frakoblet': { nokkel: 'aktivitet.lysFrakoblet', kategori: 'innstillinger' },
};

const KATEGORIER = {
    moter: 'aktivitet.katMoter',
    kjoreplaner: 'mote.kjoreplan',
    personer: 'aktivitet.katPersoner',
    innhold: 'aktivitet.katInnhold',
    innstillinger: 'aktivitet.katInnstillinger',
};

const NIVA = {
    admin: 'niva.admin', ansatt: 'niva.ansatt', moteleder: 'niva.moteleder',
    sondagsskoleleder: 'niva.sondagsskoleleder', lovsang: 'niva.lovsang', member: 'niva.member',
};

const EKSPORTNAVN = {
    personer: 'nav.personer', moter: 'moter.tittel', bemanning: 'mote.bemanning',
    kjoreplaner: 'mote.kjoreplan', besokstall: 'besok.tittel',
};

function lesVerdier(verdier) {
    if (!verdier) return {};
    if (typeof verdier === 'object') return verdier;
    try {
        return JSON.parse(verdier) || {};
    } catch {
        return {};
    }
}

/** Handlingene i én kategori (til filteret), eller null for alle. */
function handlingerI(kategori) {
    if (!KATEGORIER[kategori]) return null;
    return Object.keys(HANDLINGER).filter((h) => HANDLINGER[h].kategori === kategori);
}

/** Teksten til én rad (fra `aktivitetslogg`) med leserens oversetter. */
function lagAktivitetTekst(rad, t) {
    const def = HANDLINGER[rad.handling];
    // En handling denne versjonen ikke kjenner (etter en nedgradering): heller
    // den rå koden enn ingenting.
    if (!def) return rad.handling;
    const v = lesVerdier(rad.verdier);
    const vars = { ...v };
    if (v.mote) {
        const navn = moteNavn(v.mote, t);
        vars.mote = v.erOvelse ? t('ovelse.iKalender', { mote: navn }) : navn;
    }
    if (v.kildeMote) vars.kilde = moteNavn(v.kildeMote, t);
    if (rad.handling === 'mote.flyttet' && v.fra) vars.fra = formaterDato(String(v.fra).slice(0, 10), t);
    if (rad.handling === 'person.rolle') {
        // Flere tilganger (v1.67) står kommaskilt: «moteleder,sondagsskoleleder».
        const niva = (verdi) => String(verdi || '').split(',').map((n) => t(NIVA[n] || 'niva.member')).join(' + ');
        vars.fra = niva(v.fra);
        vars.til = niva(v.til);
    }
    if (rad.handling === 'eksport.lastetNed') vars.hva = EKSPORTNAVN[v.hva] ? t(EKSPORTNAVN[v.hva]) : String(v.hva || '');
    let tekst = t(def.nokkel, vars);
    if (Array.isArray(v.lagtTil) && v.lagtTil.length) tekst += ' ' + t('aktivitet.lagtTil', { navn: v.lagtTil.join(', ') });
    if (Array.isArray(v.fjernet) && v.fjernet.length) tekst += ' ' + t('aktivitet.fjernet', { navn: v.fjernet.join(', ') });
    return tekst;
}

/**
 * Hvem som ble satt på og tatt av, som «Navn (Rolle)» — navnene slik de er NÅ,
 * så loggen står seg selv om personen eller rollen senere slettes.
 */
function bemanningsendring(gamle, nye, roller, personer) {
    const nokkel = (x) => `${x.roleId}:${x.userId}`;
    const forSett = new Set((gamle || []).map(nokkel));
    const etterSett = new Set((nye || []).map(nokkel));
    const navn = (x) => {
        const p = personer.find((q) => q.id === x.userId);
        const r = roller.find((q) => q.id === x.roleId);
        return `${p ? p.navn : '?'} (${r ? r.navn : '?'})`;
    };
    return {
        lagtTil: (nye || []).filter((x) => !forSett.has(nokkel(x))).map(navn),
        fjernet: (gamle || []).filter((x) => !etterSett.has(nokkel(x))).map(navn),
    };
}

module.exports = { HANDLINGER, KATEGORIER, handlingerI, lagAktivitetTekst, bemanningsendring };
