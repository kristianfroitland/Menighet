const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const { lagRouter } = require('../ruter');
const { harModul } = require('../moduler');
const router = lagRouter();

const usersRepo = require('../repos/users');
const tofaktor = require('../tofaktor');
const { verifiser } = require('../totp');
const brukerVisning = require('../repos/brukerVisningsvalg');
const push = require('../push');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverInnlogget } = require('../middleware/tenant');
const { erGyldig } = require('../i18n');
const { trygLokalSti, grunnUrlFraForesporsel, formaterDato, datoISetning } = require('../helpers');
const { visFeil } = require('../feilside');
const juss = require('../juss');
const { config } = require('../config');

// Nøkkel for Stream Deck / Companion (v1.77): de som kan styre et møte, når organisasjonen har kjøreplan, og aldri i en demo.
const API_ROLLER = ['admin', 'ansatt', 'moteleder'];
const kanHaApiNokkel = (req, bruker) => !!bruker && API_ROLLER.includes(bruker.rolle) && harModul(req.tenant, 'kjoreplan') && !req.tenant.demo;
// Lys (v1.99): de samme rollene, med modulen Lys. Maskinene kobles til fra Lys («Logg inn med Showflow»), og fra her.
const appEnheterRepo = require('../repos/appEnheter');
const aktivitet = require('../aktivitet');
const kanBrukeLys = (req, bruker) => !!bruker && API_ROLLER.includes(bruker.rolle) && harModul(req.tenant, 'lys') && !req.tenant.demo;

/** Lenken til Stream Deck-delen av API-dokumentasjonen (v1.96), på språket som finnes. Null til dokumentet er publisert. */
function companionDokumentasjon(sprak) {
    const dok = juss.lenke('api', sprak);
    if (!dok) return null;
    const del = ((juss.les('api', dok.sprak) || {}).overskrifter || []).find((o) => o.tekst.startsWith('Stream Deck'));
    return del ? `${dok.href}#${del.id}` : dok.href;
}

router.use(kreverInnlogget);

/**
 * Master-admin ser på tenanten gjennom en skjult systembruker-rad (se
 * middleware/tenant.js). Den raden har verken passord eller egen innlogging,
 * så tofaktor på den ville vært meningsløst — master-admin styrer sin egen
 * tofaktor under /master. Har master-admin en EGEN rad i organisasjonen (samme e-post, v1.64.4),
 * gjelder siden den raden, som for alle andre: det er her push-varslene slås på.
 */
function egenBrukerId(res) {
    const bruker = res.locals.session && res.locals.session.user;
    if (!bruker || (bruker.erMasterAdmin && !bruker.egenRad)) return null;
    return bruker.id;
}

router.get('/', async (req, res) => {
    const brukerId = egenBrukerId(res);
    if (!brukerId) return res.redirect(`${req.tenant.basePath}/`);
    await visSide(req, res, brukerId);
});

/** `nyApiNokkel` vises bare i svaret på «Lag nøkkel», én gang: den lagres bare som en hash. */
async function visSide(req, res, brukerId, { nyApiNokkel = null } = {}) {
    const bruker = await usersRepo.finn(req.tenant.id, brukerId);
    const kanApi = kanHaApiNokkel(req, bruker);
    const lys = kanBrukeLys(req, bruker);
    res.render('minKonto', {
        kanBrukeLys: lys,
        datoISetning,
        // Nedlastingssiden (v1.100) finnes bare på installasjonens egen adresse, ikke på et egendomene.
        lysNedlasting: `${(config.baseUrlOverride || grunnUrlFraForesporsel(req)).replace(/\/$/, '')}${res.locals.t.sprak === 'nb' ? '/no/lys' : '/lys'}`,
        lysEnheter: lys ? await appEnheterRepo.hentForBruker(req.tenant.id, brukerId) : [],
        kanHaApiNokkel: kanApi,
        apiNokkel: kanApi ? await usersRepo.apiNokkelInfo(req.tenant.id, brukerId) : null,
        nyApiNokkel,
        apiAdresse: `${grunnUrlFraForesporsel(req)}${req.tenant.basePath}/api/v1`,
        companionDokumentasjon: kanApi ? companionDokumentasjon(res.locals.t.sprak) : null,
        formaterDato,
        bruker,
        harTofaktor: tofaktor.harTofaktor(bruker),
        // Kun SSO-brukere har ingen passord_hash. For dem gir tofaktor i vår
        // app ingen mening — Google/Microsoft håndterer det på sin side.
        kanBrukeTofaktor: Boolean(bruker && bruker.passord_hash),
        antallReservekoder: (bruker.totp_reservekoder || '').split('\n').filter(Boolean).length,
        etterReservekode: req.query.reservekode === '1',
        feil: req.query.feil || '',
        lagretVisning: req.query.visning === '1',
        pushNokkel: push.offentligNokkel(),
        csrf: sikreCsrf(req),
        aktivFane: 'min-konto',
    });
}

router.post('/api-nokkel', async (req, res) => {
    const brukerId = egenBrukerId(res);
    if (!brukerId || !sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/min-konto#companion`);
    if (!kanHaApiNokkel(req, await usersRepo.finn(req.tenant.id, brukerId))) return visFeil(res, 403);
    const nokkel = await usersRepo.lagApiNokkel(req.tenant.id, brukerId);
    res.set('Cache-Control', 'no-store');
    await visSide(req, res, brukerId, { nyApiNokkel: nokkel });
});

// Kobler fra en av personens egne Lys-maskiner: nøkkelen virker ikke lenger, og Lys må logge inn på nytt.
router.post('/lys/:id/fjern', async (req, res) => {
    const brukerId = egenBrukerId(res);
    if (brukerId && sjekkCsrf(req)) {
        const navn = await appEnheterRepo.slett(req.tenant.id, brukerId, Number(req.params.id));
        if (navn !== null) await aktivitet.logg(req, res, 'lys.frakoblet', { navn });
    }
    res.redirect(`${req.tenant.basePath}/min-konto#lys`);
});

router.post('/api-nokkel/slett', async (req, res) => {
    const brukerId = egenBrukerId(res);
    if (brukerId && sjekkCsrf(req)) await usersRepo.slettApiNokkel(req.tenant.id, brukerId);
    res.redirect(`${req.tenant.basePath}/min-konto#companion`);
});

/**
 * Den enkeltes egne visningsvalg. Skjemaet sender de PÅSLÅTTE, mens tabellen
 * lagrer de SKJULTE — derfor snus settet her. Uten det ville en tom
 * avkrysningsliste (alt skrudd av) blitt lagret som «ingenting er skjult».
 */
router.post('/visning', async (req, res) => {
    const brukerId = egenBrukerId(res);
    const tilbake = `${req.tenant.basePath}/min-konto`;
    if (!brukerId || !sjekkCsrf(req)) return res.redirect(tilbake);

    let pa = req.body.vis || [];
    if (!Array.isArray(pa)) pa = [pa];
    // Bare gruppene siden viste (v1.63): notestativet med Sanger, live med Kjøreplan. Valgene
    // i en skjult gruppe beholder det personen hadde, i stedet for å bli «skjult» av at de manglet.
    const live = require('../repos/tenants').VISNINGSVALG_LIVE;
    const vist = (n) => (live.includes(n) ? harModul(req.tenant, 'kjoreplan') : harModul(req.tenant, 'sanger'));
    const fra = await brukerVisning.hentSkjulte(brukerId);
    const skjulte = Object.keys(brukerVisning.VALG).filter((n) => (vist(n) ? !pa.includes(n) : fra.has(n)));
    await brukerVisning.sett(brukerId, skjulte);
    res.redirect(`${tilbake}?visning=1`);
});

/**
 * Bytter språk. Lagres på brukeren OG oppdateres i sesjonen med en gang —
 * uten det siste ville valget først slått inn ved neste innlogging.
 */
router.post('/sprak', async (req, res) => {
    const tilbake = trygLokalSti(req.body.tilbake, `${req.tenant.basePath}/`);
    const brukerId = egenBrukerId(res);
    if (!brukerId || !sjekkCsrf(req)) return res.redirect(tilbake);

    const valgt = req.body.sprak || '';
    if (!erGyldig(valgt)) return res.redirect(tilbake);

    await usersRepo.settSprak(req.tenant.id, brukerId, valgt);
    if (req.session.user) req.session.user.sprak = valgt;
    res.redirect(tilbake);
});

// Utseende (v1.55): automatisk, lys eller mørk. Som språket: lagres på personen og
// i økten, så det følger med på alle enheter man logger inn på.
router.post('/tema', async (req, res) => {
    const tilbake = trygLokalSti(req.body.tilbake, `${req.tenant.basePath}/`);
    const brukerId = egenBrukerId(res);
    if (!brukerId || !sjekkCsrf(req)) return res.redirect(tilbake);
    const tema = usersRepo.gyldigTema(req.body.tema);
    await usersRepo.settTema(req.tenant.id, brukerId, tema);
    if (req.session.user) req.session.user.tema = tema;
    res.redirect(tilbake);
});

/** Steg 1: lag en hemmelighet og vis QR-koden. Tofaktor slås IKKE på ennå. */
router.post('/tofaktor/start', async (req, res) => {
    const brukerId = egenBrukerId(res);
    if (!brukerId || !sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/min-konto`);

    const bruker = await usersRepo.finn(req.tenant.id, brukerId);
    if (!bruker || !bruker.passord_hash) return res.redirect(`${req.tenant.basePath}/min-konto`);

    const hemmelighet = tofaktor.lagHemmelighet();
    if (!(await usersRepo.settTotpHemmelighet(req.tenant.id, brukerId, tofaktor.krypterHemmelighet(hemmelighet)))) return res.redirect(`${req.tenant.basePath}/min-konto`);

    const url = tofaktor.otpauthUrl(hemmelighet, bruker.epost, req.tenant.settings.siteNavn || 'Showflow');
    // SVG rett i HTML-en: ingen bildefil å lagre, og hemmeligheten sendes
    // aldri innom en tredjeparts QR-tjeneste.
    const qrSvg = await QRCode.toString(url, { type: 'svg', margin: 1, width: 200 });

    res.render('minKontoTofaktor', {
        hemmelighet,
        qrSvg,
        feil: '',
        csrf: sikreCsrf(req),
        aktivFane: 'min-konto',
    });
});

/** Steg 2: brukeren beviser at appen virker, så først da slås tofaktor på. */
router.post('/tofaktor/aktiver', async (req, res) => {
    const brukerId = egenBrukerId(res);
    if (!brukerId || !sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/min-konto`);

    const bruker = await usersRepo.finn(req.tenant.id, brukerId);
    const hemmelighet = tofaktor.hemmelighetFor(bruker);
    if (!hemmelighet) return res.redirect(`${req.tenant.basePath}/min-konto`);

    if (!verifiser(hemmelighet, req.body.kode)) {
        const url = tofaktor.otpauthUrl(hemmelighet, bruker.epost, req.tenant.settings.siteNavn || 'Showflow');
        return res.render('minKontoTofaktor', {
            hemmelighet,
            qrSvg: await QRCode.toString(url, { type: 'svg', margin: 1, width: 200 }),
            feil: res.locals.t('innlogging.kodeStemteIkke'),
            csrf: sikreCsrf(req),
            aktivFane: 'min-konto',
        });
    }

    const koder = tofaktor.lagReservekoder();
    await usersRepo.aktiverTotp(req.tenant.id, brukerId, tofaktor.hashReservekoder(koder));
    res.render('minKontoReservekoder', { koder, csrf: sikreCsrf(req), aktivFane: 'min-konto' });
});

/** Nye reservekoder — de gamle slutter å virke i samme øyeblikk. */
router.post('/tofaktor/nye-reservekoder', async (req, res) => {
    const brukerId = egenBrukerId(res);
    if (!brukerId || !sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/min-konto`);

    const bruker = await usersRepo.finn(req.tenant.id, brukerId);
    if (!tofaktor.harTofaktor(bruker)) return res.redirect(`${req.tenant.basePath}/min-konto`);

    // Krever en gyldig kode fra appen: ellers kunne en som overtar en åpen
    // maskin lage seg et sett varige koder å komme tilbake med senere.
    if (!verifiser(tofaktor.hemmelighetFor(bruker), req.body.kode)) {
        return res.redirect(`${req.tenant.basePath}/min-konto?feil=` + encodeURIComponent('Feil kode fra autentiseringsappen.'));
    }

    const koder = tofaktor.lagReservekoder();
    await usersRepo.aktiverTotp(req.tenant.id, brukerId, tofaktor.hashReservekoder(koder));
    res.render('minKontoReservekoder', { koder, csrf: sikreCsrf(req), aktivFane: 'min-konto' });
});

/** Slå av — krever passordet, ikke bare en åpen sesjon. */
router.post('/tofaktor/av', async (req, res) => {
    const brukerId = egenBrukerId(res);
    if (!brukerId || !sjekkCsrf(req)) return res.redirect(`${req.tenant.basePath}/min-konto`);

    const bruker = await usersRepo.finn(req.tenant.id, brukerId);
    if (!bruker || !bruker.passord_hash || !(await bcrypt.compare(req.body.passord || '', bruker.passord_hash))) {
        return res.redirect(`${req.tenant.basePath}/min-konto?feil=` + encodeURIComponent('Feil passord — tofaktor ble ikke slått av.'));
    }

    await usersRepo.slaAvTotp(req.tenant.id, brukerId);
    res.redirect(`${req.tenant.basePath}/min-konto`);
});

module.exports = router;
