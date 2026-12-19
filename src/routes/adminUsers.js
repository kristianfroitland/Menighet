const bcrypt = require('bcryptjs');
const { lagRouter } = require('../ruter');
const { harModul } = require('../moduler');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const usersRepo = require('../repos/users');
const staffingRolesRepo = require('../repos/staffingRoles');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAnsattEllerHoyere } = require('../middleware/tenant');
const { grunnUrlFraForesporsel, tilId } = require('../helpers');
const { sendInvitasjon, sendPassordLenke, sendLagtTil, kanSende } = require('../mailer');


/** E-post på mottakerens eget språk, eller på språket til admin som sender når mottakeren ikke har valgt. */
function mottakersSprak(res, bruker) {
    return require('../i18n').lagOversetter((bruker && bruker.sprak) || res.locals.t.sprak);
}

router.use(kreverAnsattEllerHoyere);

// Samme minimumskrav som når brukeren setter passordet sitt selv via lenken.
const MIN_PASSORDLENGDE = 8;

// Rekkefølgen her er nedtrekkets rekkefølge, og den er SVAKEST FØRST med
// vilje: et <select> uten «selected» velger første valg, så med 'admin'
// øverst ble en invitert person full admin hvis den som inviterte ikke
// rørte nedtrekket. Malen setter i tillegg 'member' eksplisitt selected.
const { lesTilganger, alleTilganger } = require('../tilganger');

const GYLDIGE_ROLLER = ['member', 'moteleder', 'sondagsskoleleder', 'ansatt', 'admin', 'lovsang'];

// Hvor mye makt hver rolle har. Brukes til å hindre at man tildeler — eller
// endrer på — en rolle som er sterkere enn sin egen.
//
// Søndagsskolelederen ligger på samme nivå som møtelederen: de styrer hver sin
// del av søndagen, og ingen av dem skal kunne endre hverandres folk.
// Lovsang (v1.106) står utenfor kjeden (src/tilganger.js), men gis på møteledernivå: admin og ansatt kan krysse den av.
const ROLLE_NIVA = { member: 1, moteleder: 2, sondagsskoleleder: 2, lovsang: 2, ansatt: 3, admin: 4 };

// Lovsang vises på personsiden bare med modulene Kjøreplan og Sanger (v1.106).
const visLovsang = (tenant) => harModul(tenant, 'kjoreplan') && harModul(tenant, 'sanger');

/**
 * Tilgangene fra skjemaet, med Lovsang slik den var når skjemaet ikke viste den (modulen av): et skjema lagrer bare det
 * det viste. `mal` er raden som endres (null for en ny person).
 */
function tilgangerFraSkjema(req, mal) {
    const { rolle, ekstra } = lesTilganger(req.body.rolle);
    if (visLovsang(req.tenant)) return { rolle, ekstra };
    const uten = ekstra.filter((r) => r !== 'lovsang');
    return { rolle, ekstra: mal && alleTilganger(mal).includes('lovsang') ? [...uten, 'lovsang'] : uten };
}

function nivaFor(rolle) {
    return ROLLE_NIVA[rolle] || 0;
}

// Den EFFEKTIVE rollen til den innloggede: res.locals.session settes av
// tenant-middlewaren og dekker også master-admin som opptrer på vegne av
// en tenant (da som 'admin').
function egenRolle(res) {
    const bruker = res.locals.session && res.locals.session.user;
    return bruker ? bruker.rolle : 'member';
}

/**
 * Personer-sidene er åpne for både admin OG ansatt. Uten denne sjekken kunne
 * en ansatt sette rolle=admin på seg selv og dermed skaffe seg SSO-, merkevare-
 * og URL-tilgang som rollen eksplisitt skal nektes (verifisert som en reell
 * eskalering før fiksen). Regelen: du kan aldri tildele en rolle som er
 * sterkere enn din egen.
 */
function kanTildeleRolle(res, onsketRolle) {
    return nivaFor(onsketRolle) <= nivaFor(egenRolle(res));
}

/**
 * ...og du kan aldri redigere/deaktivere/slette en bruker som er sterkere enn
 * deg selv (ellers kunne en ansatt "degradere" en admin til member og deretter
 * overta kontoen).
 */
function kanEndreBruker(res, mal) {
    return nivaFor(mal.rolle) <= nivaFor(egenRolle(res));
}

/**
 * Vanlige roller — bare når skjemaet viste dem (markøren `rollerSkjema`, v1.63). Uten
 * modulen Bemanning er avkrysningene skjult, og «ingen avkrysning» skal da ikke tømme
 * personens roller (samme grunn som designSkjema under). null = ikke rør.
 */
/**
 * Kontoen er felles for personens organisasjoner (v1.64). Er den med i en annen organisasjon, kan
 * organisasjonens admin ikke røre passordet, tofaktor eller sperren — bare personen selv og
 * master-admin (valgt av brukeren). Ellers kunne én organisasjons admin ta over kontoen i en annen.
 */
function kontoErDelt(res, mal) {
    return Number(mal.andre_medlemskap) > 0 && !res.locals.session.masterAdmin;
}

function lesValgteRoller(req) {
    if (req.body.rollerSkjema !== '1') return null;
    let valgte = req.body.vanligeRoller || [];
    if (!Array.isArray(valgte)) valgte = [valgte];
    return valgte.map(Number).filter(Boolean);
}

/**
 * Design-avkrysningene (migrering 048). Leses bare hvis skjemaet faktisk hadde
 * dem — `designSkjema` er en skjult markør. Uten den ville et innsendt skjema
 * fra en gammel side, som ikke kjenner avkrysningene, tolket «ingen avkrysning»
 * som «fjern tilgangen» og stille tatt den fra folk.
 */
function lesDesignTilgang(req) {
    if (req.body.designSkjema !== '1' || !harModul(req.tenant, 'design')) return null;
    return {
        kanBestille: req.body.kanBestilleDesign === '1',
        erDesigner: req.body.erDesigner === '1',
    };
}

/**
 * Gruppen «Basestasjoner» (v1.81): kan sette opp intercomens basestasjon. Bare admin krysser av (en ansatt ser ikke
 * avkrysningen og kan ikke endre den), og bare når skjemaet hadde den (`intercomSkjema`, samme grunn som designSkjema).
 */
function lesIntercomBase(req, res) {
    if (req.body.intercomSkjema !== '1' || !harModul(req.tenant, 'intercom') || egenRolle(res) !== 'admin') return null;
    return req.body.intercomBase === '1';
}

/**
 * Feltene i personskjemaet, så lange som kolonnene er (v1.88): lengre tekst ga feilsiden.
 * En adresse over 254 tegn er ingen e-postadresse, og kortes ikke: da ville invitasjonen gått til en annen adresse.
 */
function lesPersonfelt(req) {
    const tekst = (verdi) => String(verdi || '').trim();
    const epost = tekst(req.body.epost);
    return {
        navn: tekst(req.body.navn).slice(0, 255),
        epost: epost.length > 254 ? '' : epost,
        telefon: tekst(req.body.telefon).slice(0, 64),
        notat: tekst(req.body.notat).slice(0, 5000),
    };
}

/**
 * Avgjørelsen for en invitasjon, felles for en ny person og en gjest som inviteres (v1.109). Gir adressen svaret skal sende til.
 * `gjestId`: raden finnes (en gjest), og den SAMME raden blir invitert eller aktiv, så møtene og historikken følger med. Er den ikke
 * lenger en gjest (to samtidige invitasjoner), skjer ingenting. `etterpa(id)` setter det skjemaet for en ny person har mer av.
 * Kallstedet har sjekket CSRF, tilgangen og at e-posten ikke finnes i organisasjonen.
 */
async function inviter(req, res, { navn, epost, telefon, notat, rolle, gjestId = null, etterpa = async () => {} }) {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    // Handlingene står som tekst i hvert kall: test-oversettelser sjekker dem.
    const loggLagtTil = () => (gjestId ? aktivitet.logg(req, res, 'gjest.invitert', { navn }) : aktivitet.logg(req, res, 'person.lagtTil', { navn }));
    const loggInvitert = () => (gjestId ? aktivitet.logg(req, res, 'gjest.invitert', { navn }) : aktivitet.logg(req, res, 'person.invitert', { navn }));
    const leggTil = async (kontoId) => {
        if (!gjestId) return usersRepo.leggTilEksisterende(req.tenant.id, kontoId, { navn, epost, telefon, notat, rolle });
        return (await usersRepo.gjestTilAktiv(req.tenant.id, gjestId, kontoId, epost)) ? gjestId : null;
    };

    // Master-adminen legger til seg selv (v1.64.4), for eksempel som designer hos en kunde: innloggingen
    // beviser hvem det er, så det trengs ingen invitasjon. Raden gjelder med én gang (se
    // settEffektivMasterAdminBruker). Inviterer en ANNEN den samme adressen, går det som vanlig under.
    const master = res.locals.session.masterAdmin;
    if (master && usersRepo.sammeEpost(epost, master.epost)) {
        const kontoId = await usersRepo.sikreKonto(req.tenant.id, epost);
        const id = await leggTil(kontoId);
        if (!id) return tilbake;
        await loggLagtTil();
        await etterpa(id);
        return `${tilbake}?lagtTilSelv=1`;
    }

    // Har personen allerede en BEKREFTET konto (v1.64), legges de til med én gang og logger inn
    // med passordet de har — ingen invitasjon, intet nytt passord (valgt av brukeren). En konto
    // som ikke er bekreftet, kan en admin ha laget selv; da går det som en vanlig invitasjon.
    // Ikke i en demo: den er åpen for hvem som helst, og skal verken koble seg til ekte kontoer
    // eller røpe hvem som har en.
    const konto = req.tenant.demo ? null : await usersRepo.finnKontoVedEpost(epost);
    if (konto && konto.bekreftet && konto.passord_hash && !konto.sperret) {
        const id = await leggTil(konto.id);
        if (!id) return tilbake;
        await loggLagtTil();
        await etterpa(id);
        await sendLagtTil(req.tenant, { til: epost, mottakerNavn: navn, lenke: `${grunnUrlFraForesporsel(req)}${req.tenant.basePath}/logg-inn`, t: res.locals.t });
        return `${tilbake}?lagtTilId=${id}`;
    }

    let id;
    let inviteToken;
    if (gjestId) {
        inviteToken = await usersRepo.gjestTilInvitert(req.tenant.id, gjestId, epost);
        if (!inviteToken) return tilbake;
        id = gjestId;
    } else {
        ({ id, inviteToken } = await usersRepo.opprettInvitasjon(req.tenant.id, { navn, epost, telefon, notat, rolle }));
    }
    await loggInvitert();
    await etterpa(id);

    const lenke = `${grunnUrlFraForesporsel(req)}${req.tenant.basePath}/invite/${inviteToken}`;
    // En ny person har ikke valgt språk ennå — invitasjonen går på språket til den som inviterer.
    const { sendt } = await sendInvitasjon(req.tenant, { til: epost, mottakerNavn: navn, lenke, t: res.locals.t });
    // Gikk den på e-post, vises den ikke for admin (v1.64): da beviser den at personen eier adressen.
    await usersRepo.merkLenke(req.tenant.id, id, sendt);
    return `${tilbake}?invitertId=${id}${sendt ? '&epostSendt=1' : ''}`;
}

router.post('/inviter', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    const { navn, epost, telefon, notat } = lesPersonfelt(req);
    const { rolle, ekstra } = tilgangerFraSkjema(req, null);
    if (!navn || !epost) return res.redirect(tilbake);
    if (![rolle, ...ekstra].every((r) => kanTildeleRolle(res, r))) return res.redirect(`${tilbake}?feil=rolle`);
    // Samme person to ganger i samme organisasjon ville gitt to rader for samme konto.
    if (await usersRepo.finnVedEpost(req.tenant.id, epost)) return res.redirect(`${tilbake}?feil=finnes`);

    const etterpa = async (id) => {
        await usersRepo.settEkstraTilganger(req.tenant.id, id, ekstra);
        const vanlige = lesValgteRoller(req);
        if (vanlige) await usersRepo.settVanligeRoller(req.tenant.id, id, vanlige);
        const designTilgang = lesDesignTilgang(req);
        if (designTilgang) await usersRepo.settDesignTilgang(req.tenant.id, id, designTilgang);
        const base = lesIntercomBase(req, res);
        if (base !== null) await usersRepo.settIntercomBase(req.tenant.id, id, base);
    };
    res.redirect(await inviter(req, res, { navn, epost, telefon, notat, rolle, etterpa }));
});

/** En gjest (v1.109), eller null: bare raden som finnes i organisasjonen og fortsatt er en gjest. */
async function finnGjest(req) {
    const id = tilId(req.body.id);
    const rad = id ? await usersRepo.finn(req.tenant.id, id) : null;
    return rad && rad.status === 'gjest' ? rad : null;
}

/** Nytt navn på en gjest (v1.109). Samme tilgang som resten av siden: en gjest er alltid et medlem. */
router.post('/gjest-navn', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const gjest = await finnGjest(req);
    if (gjest && typeof req.body.navn === 'string') await usersRepo.endreGjestNavn(req.tenant.id, gjest.id, req.body.navn);
    res.redirect(`${tilbake}#gjester`);
});

/**
 * Inviter en gjest med e-post (v1.109): samme avgjørelse som for en ny person (`inviter`), men på raden som finnes, så
 * møtene og historikken følger med. Gjesten blir et medlem; tilgangen endres etterpå som for alle andre.
 */
router.post('/gjest-inviter', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const gjest = await finnGjest(req);
    const { epost } = lesPersonfelt(req);
    if (!gjest || !epost) return res.redirect(`${tilbake}#gjester`);
    if (await usersRepo.finnVedEpost(req.tenant.id, epost)) return res.redirect(`${tilbake}?feil=finnes#gjester`);
    res.redirect(await inviter(req, res, { navn: gjest.navn, epost, rolle: 'member', gjestId: gjest.id }));
});

router.post('/inviter-pa-nytt', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const id = req.body.id || '';
    const bruker = await usersRepo.finn(req.tenant.id, id);
    // En gjest (v1.109) har ingen e-post og inviteres under «Gjester».
    if (!bruker || bruker.status === 'gjest') return res.redirect(tilbake);
    // En ny invitasjonslenke gir tilgang til kontoen — må derfor være like
    // beskyttet som å redigere den.
    if (!kanEndreBruker(res, bruker)) return res.redirect(`${tilbake}?feil=rolle`);
    const inviteToken = await usersRepo.regenererInvitasjon(req.tenant.id, id);

    const lenke = `${grunnUrlFraForesporsel(req)}${req.tenant.basePath}/invite/${inviteToken}`;
    const { sendt } = await sendInvitasjon(req.tenant, { til: bruker.epost, mottakerNavn: bruker.navn, lenke, t: mottakersSprak(res, bruker) });
    await usersRepo.merkLenke(req.tenant.id, id, sendt);
    res.redirect(`${tilbake}?invitertId=${id}${sendt ? '&epostSendt=1' : ''}`);
});

router.post('/lagre', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    const id = String(req.body.id || '').trim();
    const { navn, epost, telefon, notat } = lesPersonfelt(req);
    if (!id || !navn || !epost) return res.redirect(tilbake);

    const mal = await usersRepo.finn(req.tenant.id, id);
    // En gjest (v1.109) endres under «Gjester»: dette skjemaet ville gitt den en e-post uten en invitasjon.
    if (!mal || mal.status === 'gjest') return res.redirect(tilbake);
    const { rolle, ekstra } = tilgangerFraSkjema(req, mal);
    // Både den EKSISTERENDE rollen (kan du røre denne brukeren i det hele
    // tatt?) og den ØNSKEDE (har du lov å gi bort dette nivået?) må sjekkes.
    if (!kanEndreBruker(res, mal) || ![rolle, ...ekstra].every((r) => kanTildeleRolle(res, r))) {
        return res.redirect(`${tilbake}?feil=rolle`);
    }
    // Et passord satt her gjelder kontoen i alle organisasjonene — se kontoErDelt.
    if (req.body.nyttPassord && kontoErDelt(res, mal)) return res.redirect(`${tilbake}?rediger=${id}&feil=delt`);

    // E-posten er kontoens nøkkel: repoet avviser en adresse som tilhører en annen konto, og å
    // endre adressen på en konto som er i bruk et annet sted (v1.64).
    const utfall = await usersRepo.oppdater(req.tenant.id, id, { navn, epost, telefon, notat, rolle });
    if (utfall.feil) return res.redirect(`${tilbake}?rediger=${id}&feil=${utfall.feil}`);
    await usersRepo.settEkstraTilganger(req.tenant.id, id, ekstra);
    // Tilgangsnivå er det som oftest trenger en forklaring senere; resten samles i «endret».
    const tilgangerFor = alleTilganger(mal).join(',');
    const tilgangerEtter = [rolle, ...ekstra].join(',');
    if (tilgangerFor !== tilgangerEtter) {
        await aktivitet.logg(req, res, 'person.rolle', { navn, fra: tilgangerFor, til: tilgangerEtter });
    } else if (mal.navn !== navn || mal.epost !== epost || (mal.telefon || '') !== telefon) {
        await aktivitet.logg(req, res, 'person.endret', { navn });
    }
    const vanlige = lesValgteRoller(req);
    if (vanlige) await usersRepo.settVanligeRoller(req.tenant.id, id, vanlige);
    const designTilgang = lesDesignTilgang(req);
    if (designTilgang) await usersRepo.settDesignTilgang(req.tenant.id, id, designTilgang);
    const base = lesIntercomBase(req, res);
    if (base !== null) await usersRepo.settIntercomBase(req.tenant.id, id, base);

    // Valgfritt: sett et passord direkte. Tomt felt betyr «ikke rør passordet»,
    // slik at vanlig redigering av navn/rolle ikke nullstiller innloggingen.
    const nyttPassord = req.body.nyttPassord || '';
    if (nyttPassord) {
        if (nyttPassord.length < MIN_PASSORDLENGDE) {
            return res.redirect(`${tilbake}?rediger=${id}&feil=passordlengde`);
        }
        await usersRepo.settPassordSomAdmin(req.tenant.id, id, bcrypt.hashSync(nyttPassord, 10));
        await aktivitet.logg(req, res, 'person.nyttPassord', { navn });
        return res.redirect(`${tilbake}?passordSatt=${id}`);
    }
    res.redirect(tilbake);
});

/**
 * Felles sjekk for handlingene som rammer én eksisterende bruker. En gjest (v1.109) har ingen konto, e-post eller
 * innlogging å endre: bare slettingen gjelder den (`medGjest`).
 */
async function hentMalOmTillatt(req, res, { medGjest = false } = {}) {
    const mal = await usersRepo.finn(req.tenant.id, req.body.id || '');
    if (!mal) return null;
    if (mal.status === 'gjest' && !medGjest) return null;
    if (!kanEndreBruker(res, mal)) return null;
    return mal;
}

/**
 * Sender en engangslenke for å sette nytt passord. I motsetning til
 * «Inviter på nytt» endrer dette IKKE status — brukeren forblir aktiv og
 * kan logge inn med det gamle passordet fram til lenken faktisk brukes.
 * Admin får aldri se eller velge passordet selv; brukeren setter det.
 */
router.post('/nytt-passord', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mal = await hentMalOmTillatt(req, res);
    if (!mal) return res.redirect(`${tilbake}?feil=rolle`);

    // En delt konto (1.103): lenken går BARE på e-post og vises aldri for admin. Da er det personen selv som velger
    // passordet, med samme bevis som «Glemt passord» (kontoen blir bekreftet), og admin kan ikke kjenne det. Før 1.103
    // kunne admin ikke hjelpe en som er med flere steder i det hele tatt: bare MSP-adminen kunne. En sperret konto får
    // ingen lenke (den slipper ikke inn), og en invitasjon er ikke dette: den går gjennom invitasjonen.
    const delt = kontoErDelt(res, mal);
    if (delt && (mal.status !== 'active' || mal.konto_sperret)) return res.redirect(`${tilbake}?feil=delt`);
    if (delt && !kanSende(req.tenant)) return res.redirect(`${tilbake}?feil=epostFeilet`);

    const token = await usersRepo.lagPassordLenke(req.tenant.id, mal.id);
    const lenke = `${grunnUrlFraForesporsel(req)}${req.tenant.basePath}/invite/${token}`;
    const { sendt } = await sendPassordLenke(req.tenant, { til: mal.epost, mottakerNavn: mal.navn, lenke, t: mottakersSprak(res, mal) });
    if (delt && !sendt) {
        // Ingen lenke skal finnes som ikke gikk på e-post.
        await usersRepo.fjernPassordLenke(req.tenant.id, mal.id);
        return res.redirect(`${tilbake}?feil=epostFeilet`);
    }
    await usersRepo.merkLenke(req.tenant.id, mal.id, sendt);
    await aktivitet.logg(req, res, 'person.passordlenke', { navn: mal.navn });
    res.redirect(`${tilbake}?invitertId=${mal.id}${sendt ? '&epostSendt=1' : ''}`);
});

/** Låser opp en konto som gjettingssperren har deaktivert. */
router.post('/las-opp', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mal = await hentMalOmTillatt(req, res);
    if (!mal) return res.redirect(`${tilbake}?feil=rolle`);
    if (kontoErDelt(res, mal)) return res.redirect(`${tilbake}?feil=delt`);
    await usersRepo.lasOpp(req.tenant.id, mal.id);
    await aktivitet.logg(req, res, 'person.laastOpp', { navn: mal.navn });
    res.redirect(tilbake);
});

/**
 * Slår av tofaktor for en bruker som har mistet telefonen OG brukt opp
 * reservekodene sine. Uten denne utveien ville kontoen vært permanent låst.
 *
 * Merk at dette er en reell nedgradering av sikkerheten for kontoen, og at
 * det derfor er gated av det samme rollehierarkiet som resten: en admin kan
 * ikke røre en annen admin over seg. Brukeren må selv sette opp tofaktor på
 * nytt etterpå.
 */
router.post('/tofaktor-av', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mal = await hentMalOmTillatt(req, res);
    if (!mal) return res.redirect(`${tilbake}?feil=rolle`);
    if (kontoErDelt(res, mal)) return res.redirect(`${tilbake}?feil=delt`);
    await usersRepo.slaAvTotp(req.tenant.id, mal.id);
    await aktivitet.logg(req, res, 'person.tofaktorAv', { navn: mal.navn });
    res.redirect(tilbake);
});

/**
 * Fjerner koblingen til personens Google- eller Microsoft-konto (v1.72). Neste SSO-innlogging finner raden på
 * e-posten igjen og kobler den til kontoen som logger inn. Trengs når personen har fått en ny konto hos leverandøren.
 */
router.post('/fjern-sso', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mal = await hentMalOmTillatt(req, res);
    if (!mal) return res.redirect(`${tilbake}?feil=rolle`);
    await usersRepo.fjernSsoKoblinger(req.tenant.id, mal.id);
    res.redirect(tilbake);
});

router.post('/deaktiver', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mal = await hentMalOmTillatt(req, res);
    if (!mal) return res.redirect(`${tilbake}?feil=rolle`);
    await usersRepo.settStatus(req.tenant.id, mal.id, 'disabled');
    await aktivitet.logg(req, res, 'person.deaktivert', { navn: mal.navn });
    res.redirect(tilbake);
});

router.post('/reaktiver', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mal = await hentMalOmTillatt(req, res);
    if (!mal) return res.redirect(`${tilbake}?feil=rolle`);
    await usersRepo.settStatus(req.tenant.id, mal.id, 'active');
    await aktivitet.logg(req, res, 'person.reaktivert', { navn: mal.navn });
    res.redirect(tilbake);
});

router.post('/slett', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mal = await hentMalOmTillatt(req, res, { medGjest: true });
    if (!mal) return res.redirect(`${tilbake}?feil=rolle`);
    // Tildelinger for denne brukeren fjernes automatisk (ON DELETE CASCADE)
    await usersRepo.slett(req.tenant.id, mal.id);
    if (mal.status === 'gjest') await aktivitet.logg(req, res, 'gjest.slettet', { navn: mal.navn });
    else await aktivitet.logg(req, res, 'person.slettet', { navn: mal.navn });
    res.redirect(tilbake);
});

router.get('/', async (req, res) => {
    const [alle, roller, vanligeRoller, ssoKoblinger] = await Promise.all([
        usersRepo.hentAlle(req.tenant.id),
        staffingRolesRepo.hentAlle(req.tenant.id),
        usersRepo.hentVanligeRoller(req.tenant.id),
        usersRepo.hentSsoKoblinger(req.tenant.id),
    ]);
    // Gjestene (v1.109) står i en egen del, ikke i lista over personer, og har ikke personskjemaet.
    const personer = alle.filter((p) => p.status !== 'gjest');
    const gjester = alle.filter((p) => p.status === 'gjest');
    const redigerId = req.query.rediger || '';
    const redigerRad = redigerId ? await usersRepo.finn(req.tenant.id, redigerId) : null;
    const redigerPerson = redigerRad && redigerRad.status !== 'gjest' ? redigerRad : null;
    const redigerVanligeRoller = redigerPerson ? vanligeRoller[redigerPerson.id] || [] : [];

    let invitasjonsLenke = null;
    let sendtTilNavn = null;
    let sendtPassordlenke = false;
    const invitertId = req.query.invitertId || '';
    if (invitertId) {
        const invitert = await usersRepo.finn(req.tenant.id, invitertId);
        if (invitert && invitert.invite_token && invitert.lenke_kun_epost) {
            sendtTilNavn = invitert.navn;
            // En aktiv person fikk en lenke for nytt passord, ikke en invitasjon (1.103).
            sendtPassordlenke = invitert.status === 'active';
        }
        // En lenke som gikk på e-post, vises ikke (v1.64): den skal bevise at personen eier adressen.
        if (invitert && invitert.status === 'invited' && invitert.invite_token && !invitert.lenke_kun_epost) {
            const baseUrl = grunnUrlFraForesporsel(req);
            invitasjonsLenke = {
                navn: invitert.navn,
                url: `${baseUrl}${req.tenant.basePath}/invite/${invitert.invite_token}`,
            };
        }
    }

    // Lagt til med kontoen de har (v1.64), uten invitasjon.
    const lagtTil = req.query.lagtTilId ? await usersRepo.finn(req.tenant.id, req.query.lagtTilId) : null;

    // Bekreftelse etter at admin satte et passord direkte.
    let passordSattNavn = null;
    if (req.query.passordSatt) {
        const satt = await usersRepo.finn(req.tenant.id, req.query.passordSatt);
        if (satt) passordSattNavn = satt.navn;
    }

    res.render('adminPersoner', {
        personer,
        gjester,
        ssoKoblinger,
        roller,
        vanligeRoller,
        redigerPerson,
        redigerVanligeRoller,
        invitasjonsLenke,
        epostSendt: req.query.epostSendt === '1',
        rolleFeil: req.query.feil === 'rolle',
        passordFeil: req.query.feil === 'passordlengde',
        // Faste koder, aldri tekst fra adressen.
        kontoFeil: ['finnes', 'epostOpptatt', 'epostDelt', 'delt', 'epostFeilet'].includes(req.query.feil) ? req.query.feil : null,
        sendtTilNavn,
        sendtPassordlenke,
        kanSendeEpost: kanSende(req.tenant),
        lagtTilNavn: lagtTil ? lagtTil.navn : null,
        lagtTilSelv: req.query.lagtTilSelv === '1',
        erMaster: !!res.locals.session.masterAdmin,
        passordSattNavn: passordSattNavn,
        minPassordlengde: MIN_PASSORDLENGDE,
        // Skjemaet skal ikke tilby roller brukeren uansett ikke får lov å
        // tildele — serveren avviser dem, men det er dårlig UI å vise dem.
        tildelbareRoller: GYLDIGE_ROLLER.filter((r) => kanTildeleRolle(res, r) && (r !== 'lovsang' || visLovsang(req.tenant))),
        alleTilganger,
        csrf: sikreCsrf(req),
        aktivFane: 'personer',
    });
});

module.exports = router;
