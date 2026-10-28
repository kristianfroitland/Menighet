const bcrypt = require('bcryptjs');
const { lagRouter } = require('../ruter');
const { harModul } = require('../moduler');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const usersRepo = require('../repos/users');
const staffingRolesRepo = require('../repos/staffingRoles');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAnsattEllerHoyere } = require('../middleware/tenant');
const { grunnUrlFraForesporsel } = require('../helpers');
const { sendInvitasjon, sendPassordLenke } = require('../mailer');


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
const GYLDIGE_ROLLER = ['member', 'moteleder', 'sondagsskoleleder', 'ansatt', 'admin'];

// Hvor mye makt hver rolle har. Brukes til å hindre at man tildeler — eller
// endrer på — en rolle som er sterkere enn sin egen.
//
// Søndagsskolelederen ligger på samme nivå som møtelederen: de styrer hver sin
// del av søndagen, og ingen av dem skal kunne endre hverandres folk.
const ROLLE_NIVA = { member: 1, moteleder: 2, sondagsskoleleder: 2, ansatt: 3, admin: 4 };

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

router.post('/inviter', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    const navn = (req.body.navn || '').trim();
    const epost = (req.body.epost || '').trim();
    const telefon = (req.body.telefon || '').trim();
    const notat = (req.body.notat || '').trim();
    const rolle = GYLDIGE_ROLLER.includes(req.body.rolle) ? req.body.rolle : 'member';
    if (!navn || !epost) return res.redirect(tilbake);
    if (!kanTildeleRolle(res, rolle)) return res.redirect(`${tilbake}?feil=rolle`);

    const { id, inviteToken } = await usersRepo.opprettInvitasjon(req.tenant.id, { navn, epost, telefon, notat, rolle });
    await aktivitet.logg(req, res, 'person.invitert', { navn });
    const vanlige = lesValgteRoller(req);
    if (vanlige) await usersRepo.settVanligeRoller(req.tenant.id, id, vanlige);
    const designTilgang = lesDesignTilgang(req);
    if (designTilgang) await usersRepo.settDesignTilgang(req.tenant.id, id, designTilgang);

    const lenke = `${grunnUrlFraForesporsel(req)}${req.tenant.basePath}/invite/${inviteToken}`;
    // En ny person har ikke valgt språk ennå — invitasjonen går på språket til den som inviterer.
    const { sendt } = await sendInvitasjon(req.tenant, { til: epost, mottakerNavn: navn, lenke, t: res.locals.t });
    res.redirect(`${tilbake}?invitertId=${id}${sendt ? '&epostSendt=1' : ''}`);
});

router.post('/inviter-pa-nytt', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const id = req.body.id || '';
    const bruker = await usersRepo.finn(req.tenant.id, id);
    if (!bruker) return res.redirect(tilbake);
    // En ny invitasjonslenke gir tilgang til kontoen — må derfor være like
    // beskyttet som å redigere den.
    if (!kanEndreBruker(res, bruker)) return res.redirect(`${tilbake}?feil=rolle`);
    const inviteToken = await usersRepo.regenererInvitasjon(req.tenant.id, id);

    const lenke = `${grunnUrlFraForesporsel(req)}${req.tenant.basePath}/invite/${inviteToken}`;
    const { sendt } = await sendInvitasjon(req.tenant, { til: bruker.epost, mottakerNavn: bruker.navn, lenke, t: mottakersSprak(res, bruker) });
    res.redirect(`${tilbake}?invitertId=${id}${sendt ? '&epostSendt=1' : ''}`);
});

router.post('/lagre', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    const id = (req.body.id || '').trim();
    const navn = (req.body.navn || '').trim();
    const epost = (req.body.epost || '').trim();
    const telefon = (req.body.telefon || '').trim();
    const notat = (req.body.notat || '').trim();
    const rolle = GYLDIGE_ROLLER.includes(req.body.rolle) ? req.body.rolle : 'member';
    if (!id || !navn || !epost) return res.redirect(tilbake);

    const mal = await usersRepo.finn(req.tenant.id, id);
    if (!mal) return res.redirect(tilbake);
    // Både den EKSISTERENDE rollen (kan du røre denne brukeren i det hele
    // tatt?) og den ØNSKEDE (har du lov å gi bort dette nivået?) må sjekkes.
    if (!kanEndreBruker(res, mal) || !kanTildeleRolle(res, rolle)) {
        return res.redirect(`${tilbake}?feil=rolle`);
    }

    await usersRepo.oppdater(req.tenant.id, id, { navn, epost, telefon, notat, rolle });
    // Tilgangsnivå er det som oftest trenger en forklaring senere; resten samles i «endret».
    if (mal.rolle !== rolle) {
        await aktivitet.logg(req, res, 'person.rolle', { navn, fra: mal.rolle, til: rolle });
    } else if (mal.navn !== navn || mal.epost !== epost || (mal.telefon || '') !== telefon) {
        await aktivitet.logg(req, res, 'person.endret', { navn });
    }
    const vanlige = lesValgteRoller(req);
    if (vanlige) await usersRepo.settVanligeRoller(req.tenant.id, id, vanlige);
    const designTilgang = lesDesignTilgang(req);
    if (designTilgang) await usersRepo.settDesignTilgang(req.tenant.id, id, designTilgang);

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

/** Felles sjekk for handlingene som rammer én eksisterende bruker. */
async function hentMalOmTillatt(req, res) {
    const mal = await usersRepo.finn(req.tenant.id, req.body.id || '');
    if (!mal) return null;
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

    const token = await usersRepo.lagPassordLenke(req.tenant.id, mal.id);
    await aktivitet.logg(req, res, 'person.passordlenke', { navn: mal.navn });
    const lenke = `${grunnUrlFraForesporsel(req)}${req.tenant.basePath}/invite/${token}`;
    const { sendt } = await sendPassordLenke(req.tenant, { til: mal.epost, mottakerNavn: mal.navn, lenke, t: mottakersSprak(res, mal) });
    res.redirect(`${tilbake}?invitertId=${mal.id}${sendt ? '&epostSendt=1' : ''}`);
});

/** Låser opp en konto som gjettingssperren har deaktivert. */
router.post('/las-opp', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-personer`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mal = await hentMalOmTillatt(req, res);
    if (!mal) return res.redirect(`${tilbake}?feil=rolle`);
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
    await usersRepo.slaAvTotp(req.tenant.id, mal.id);
    await aktivitet.logg(req, res, 'person.tofaktorAv', { navn: mal.navn });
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
    const mal = await hentMalOmTillatt(req, res);
    if (!mal) return res.redirect(`${tilbake}?feil=rolle`);
    // Tildelinger for denne brukeren fjernes automatisk (ON DELETE CASCADE)
    await usersRepo.slett(req.tenant.id, mal.id);
    await aktivitet.logg(req, res, 'person.slettet', { navn: mal.navn });
    res.redirect(tilbake);
});

router.get('/', async (req, res) => {
    const [personer, roller, vanligeRoller] = await Promise.all([
        usersRepo.hentAlle(req.tenant.id),
        staffingRolesRepo.hentAlle(req.tenant.id),
        usersRepo.hentVanligeRoller(req.tenant.id),
    ]);
    const redigerId = req.query.rediger || '';
    const redigerPerson = redigerId ? await usersRepo.finn(req.tenant.id, redigerId) : null;
    const redigerVanligeRoller = redigerPerson ? vanligeRoller[redigerPerson.id] || [] : [];

    let invitasjonsLenke = null;
    const invitertId = req.query.invitertId || '';
    if (invitertId) {
        const invitert = await usersRepo.finn(req.tenant.id, invitertId);
        if (invitert && invitert.status === 'invited' && invitert.invite_token) {
            const baseUrl = grunnUrlFraForesporsel(req);
            invitasjonsLenke = {
                navn: invitert.navn,
                url: `${baseUrl}${req.tenant.basePath}/invite/${invitert.invite_token}`,
            };
        }
    }

    // Bekreftelse etter at admin satte et passord direkte.
    let passordSattNavn = null;
    if (req.query.passordSatt) {
        const satt = await usersRepo.finn(req.tenant.id, req.query.passordSatt);
        if (satt) passordSattNavn = satt.navn;
    }

    res.render('adminPersoner', {
        personer,
        roller,
        vanligeRoller,
        redigerPerson,
        redigerVanligeRoller,
        invitasjonsLenke,
        epostSendt: req.query.epostSendt === '1',
        rolleFeil: req.query.feil === 'rolle',
        passordFeil: req.query.feil === 'passordlengde',
        passordSattNavn: passordSattNavn,
        minPassordlengde: MIN_PASSORDLENGDE,
        // Skjemaet skal ikke tilby roller brukeren uansett ikke får lov å
        // tildele — serveren avviser dem, men det er dårlig UI å vise dem.
        tildelbareRoller: GYLDIGE_ROLLER.filter((r) => kanTildeleRolle(res, r)),
        csrf: sikreCsrf(req),
        aktivFane: 'personer',
    });
});

module.exports = router;
