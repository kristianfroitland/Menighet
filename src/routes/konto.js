/**
 * Innlogging med kontoen på showflow.church (v1.64): e-post og passord først, tofaktor hvis
 * kontoen har det, og så hvilken organisasjon. Er personen med i bare én, går de rett inn.
 *
 * Bare på installasjonens egne adresser: på en menighets eget domene har egendomene-mellomvaren
 * satt `req.tenant`, og da er innloggingen organisasjonens egen (src/routes/tenantAuth.js) —
 * den riktige organisasjonen velges av adressen.
 *
 * Før spurte siden bare om e-posten og viste hvilke organisasjoner den var med i, til hvem som
 * helst. Nå vises lista først etter riktig passord, og svaret er det samme uansett om e-posten
 * finnes.
 */
const { passordMerke } = require('../oktSikkerhet');
const bcrypt = require('bcryptjs');
const { lagRouter } = require('../ruter');
const router = lagRouter();

const usersRepo = require('../repos/users');
const sperre = require('../innloggingssperre');
const masterInnlogging = require('../masterInnlogging');
const tofaktor = require('../tofaktor');
const tenantsRepo = require('../repos/tenants');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { sendPassordLenke, kanSende } = require('../mailer');
const { grunnUrlFraForesporsel } = require('../helpers');
const { innenfor } = require('../ratelimit');
const { lagOversetter } = require('../i18n');

// Som på organisasjonens egen innlogging: et kort vindu mellom passord og kode.
const TOFAKTOR_VINDU_MS = 5 * 60 * 1000;

// Et passord ingen har (samme kostnad som de ekte): en ukjent e-post bruker like lang tid som et feil
// passord, ellers kunne svartiden røpe hvilke adresser som har en konto.
const UKJENT_HASH = bcrypt.hashSync(require('crypto').randomBytes(16).toString('hex'), 10);

const kunHovedadressen = (req, res, next) => (req.tenant ? next('router') : next());
router.use(kunHovedadressen);

// Standardnavnet en ny organisasjon får (migrering 057) sier ingenting om hvem det er.
const STANDARD_VISNINGSNAVN = 'Showflow';

/** Lista til valget: navnet personen ser i appen, ellers organisasjonens navn, sortert. */
function tilValg(liste) {
    return liste
        .map((m) => {
            const navn = m.site_navn && m.site_navn !== STANDARD_VISNINGSNAVN ? m.site_navn : m.tenant_navn;
            return { ...m, navn, detaljer: [navn !== m.tenant_navn ? m.tenant_navn : null, m.custom_domain].filter(Boolean).join(' · ') };
        })
        .sort((a, b) => a.navn.localeCompare(b.navn, 'nb'));
}

function visInnlogging(res, feil = '', epost = '') {
    res.render('velgTenant', { feil, epostUtfylt: epost, medlemskap: null });
}

/** Personen inn i én organisasjon — samme økt som organisasjonens egen innlogging lager. */
function velg(req, res, m) {
    req.session.user = { passordMerke: req.session.konto.passordMerke, id: m.id, tenantId: m.tenant_id, rolle: m.rolle, navn: m.navn, epost: m.epost, sprak: m.sprak || null, tema: m.tema || null };
    res.redirect(m.rolle === 'admin' ? `/t/${m.slug}/admin` : `/t/${m.slug}/`);
}

/** Begge faktorene er godkjent: husk kontoen, og vis organisasjonene (eller gå rett inn i den ene). */
async function fullfor(req, res, konto) {
    if (konto.feilede_innlogginger > 0) await usersRepo.nullstillKonto(konto.id);
    const liste = await usersRepo.medlemskap(konto.id);
    if (liste.length === 0) return visInnlogging(res, res.locals.t('kontoinn.ingenOrg'));
    req.session.konto = { id: konto.id, passordMerke: passordMerke(konto) };
    // Innloggingen startet på godkjenningen av Lys (v1.99, routes/appInnlogging.js): tilbake dit.
    if (appKobleVenter(req)) return res.redirect('/app/koble');
    if (liste.length === 1) return velg(req, res, liste[0]);
    res.redirect('/logg-inn/velg');
}

/** Venter godkjenningen av Lys på at personen logger inn (høyst så lenge koden gjelder)? */
const appKobleVenter = (req) => !!(req.session.appKoble && Date.now() - Number(req.session.appKoble.tid || 0) < require('../repos/appEnheter').GYLDIG_MIN * 60000);

router.get('/logg-inn', (req, res) => {
    if (req.session.masterAdmin && !req.session.konto) return res.redirect('/master');
    if (req.session.konto && appKobleVenter(req)) return res.redirect('/app/koble');
    if (req.session.konto) return res.redirect('/logg-inn/velg');
    visInnlogging(res, '', String(req.query.epost || '').slice(0, 255));
});

router.post('/logg-inn', async (req, res) => {
    const epost = String(req.body.epost || '').trim().slice(0, 255);
    const passord = req.body.passord || '';
    const konto = await usersRepo.finnKontoVedEpost(epost);

    // MSP-adminen bruker samme skjema, med sitt EGET passord (v1.70.1, src/masterInnlogging.js). Alle får like mange
    // sammenligninger, så svartiden ikke røper hvilken adresse som er MSP-adminens. Et gjett som verken er MSP-adminens
    // eller kontoens passord, teller på MSP-adminens sperre, ellers var dette en vei rundt den.
    const master = await masterInnlogging.finnMedNoyaktigEpost(epost);
    const kanProve = master && !sperre.erUtestengt(master);
    if (kanProve ? await bcrypt.compare(passord, master.passord_hash) : (await bcrypt.compare(passord, UKJENT_HASH)) && false) {
        return masterInnlogging.slippInn(req, res, master);
    }
    const feilMaster = async () => { if (kanProve) await masterInnlogging.registrerFeil(master); };

    // Sperret: avvist uten å sjekke passordet (se tenantAuth.js for hvorfor).
    if (sperre.erUtestengt(konto) || (konto && konto.sperret)) {
        await feilMaster();
        return visInnlogging(res, sperre.erUtestengt(konto) ? sperre.sperremelding(konto, res.locals.t) : sperre.deaktivertMelding(res.locals.t), epost);
    }

    const ok = konto && konto.passord_hash
        ? await bcrypt.compare(passord, konto.passord_hash)
        : (await bcrypt.compare(passord, UKJENT_HASH)) && false;
    if (!ok) {
        await feilMaster();
        if (konto) {
            const tilstand = sperre.nesteTilstandEtterFeil(konto);
            await usersRepo.registrerFeiletKonto(konto.id, tilstand);
            if (tilstand.deaktiver) return visInnlogging(res, sperre.deaktivertMelding(res.locals.t), epost);
            if (tilstand.laastUteTil) return visInnlogging(res, sperre.sperremelding({ laast_ute_til: tilstand.laastUteTil }, res.locals.t), epost);
        }
        // Samme melding uansett om e-posten finnes.
        return visInnlogging(res, res.locals.t('innlogging.feilPassord'), epost);
    }
    if (tofaktor.harTofaktor(konto)) {
        req.session.tofaktorKonto = { id: konto.id, startet: Date.now(), passordMerke: passordMerke(konto) };
        return res.redirect('/logg-inn/kode');
    }
    await fullfor(req, res, konto);
});

// ---------- Andre faktor ----------

function ventende(req) {
    const v = req.session.tofaktorKonto;
    return v && v.id && v.startet && Date.now() - v.startet < TOFAKTOR_VINDU_MS ? v : null;
}

function avbryt(req, res, melding) {
    req.session.tofaktorKonto = null;
    visInnlogging(res, melding || res.locals.t('innlogging.forSent'));
}

router.get('/logg-inn/kode', (req, res) => {
    if (!ventende(req)) return avbryt(req, res);
    res.render('kontoTofaktor', { feil: '' });
});

router.post('/logg-inn/kode', async (req, res) => {
    const v = ventende(req);
    if (!v) return avbryt(req, res);
    const konto = await usersRepo.finnKonto(v.id);
    if (!konto || konto.sperret || sperre.erUtestengt(konto)) return avbryt(req, res);
    const resultat = await tofaktor.sjekkKode(konto, req.body.kode);
    if (!resultat.ok) {
        const tilstand = sperre.nesteTilstandEtterFeil(konto);
        await usersRepo.registrerFeiletKonto(konto.id, tilstand);
        if (tilstand.deaktiver || tilstand.laastUteTil) {
            return avbryt(req, res, tilstand.deaktiver ? sperre.deaktivertMelding(res.locals.t) : sperre.sperremelding({ laast_ute_til: tilstand.laastUteTil }, res.locals.t));
        }
        return res.render('kontoTofaktor', { feil: res.locals.t('innlogging.feilKode') });
    }
    if (resultat.viaReservekode) await usersRepo.settReservekoderKonto(konto.id, resultat.nyeReservekoder);
    req.session.tofaktorKonto = null;
    await fullfor(req, res, konto);
});

// ---------- Glemt passord (1.103) ----------

// Som organisasjonens egen «Glemt passord»: nok til å prøve igjen etter en skrivefeil, for lite til å spamme noen.
const GLEMT_PER_TIME = 5;

function visGlemt(res, valg) {
    res.render('glemtPassord', { sendt: false, feil: '', smtpMangler: false, epostUtfylt: '', handling: '/logg-inn/glemt', tilbake: '/logg-inn', ...valg });
}

router.get('/logg-inn/glemt', (req, res) => visGlemt(res, { smtpMangler: !kanSende(null) }));

/**
 * Før 1.103 hadde hovedinnloggingen ingen vei tilbake: den som hadde glemt passordet, måtte finne organisasjonens egen
 * adresse, og en som er med flere steder, kunne bare få hjelp av MSP-adminen. Lenken går til én av personens aktive
 * rader (passordet ligger på kontoen, så den gjelder alle), bare på e-post, og gjør kontoen bekreftet (`merkLenke`).
 *
 * Svaret er det samme uansett om adressen har en konto. En sperret konto får ingen lenke: den slipper ikke inn
 * (`finnVedInviteToken`), og sperren skal ikke kunne løses ved å be om et nytt passord.
 */
router.post('/logg-inn/glemt', async (req, res) => {
    const epost = String(req.body.epost || '').trim().slice(0, 255);
    if (!kanSende(null)) return visGlemt(res, { smtpMangler: true, epostUtfylt: epost });
    if (!epost || !await innenfor(`glemt:konto:${epost.toLowerCase()}`, GLEMT_PER_TIME, 3600000)) return visGlemt(res, { sendt: true });

    const konto = await usersRepo.finnKontoVedEpost(epost);
    const rader = konto && konto.passord_hash && !konto.sperret ? await usersRepo.medlemskap(konto.id) : [];
    // Ikke en menighet der prøveperioden er ute: den er stengt, også lenken (proveSperre i middleware/tenant.js).
    const stengt = await tenantsRepo.utlopteProver(rader.map((m) => m.tenant_id));
    const rad = rader.find((m) => !stengt.has(m.tenant_id));
    if (rad) {
        try {
            const tenant = await tenantsRepo.hentTenantVedId(rad.tenant_id);
            const token = await usersRepo.lagPassordLenke(rad.tenant_id, rad.id);
            const { sendt } = await sendPassordLenke(tenant, {
                til: rad.epost, mottakerNavn: rad.navn, lenke: `${grunnUrlFraForesporsel(req)}/t/${rad.slug}/invite/${token}`, selv: true,
                t: lagOversetter(rad.sprak || res.locals.t.sprak),
            });
            if (sendt) await usersRepo.merkLenke(rad.tenant_id, rad.id, true);
        } catch (feil) {
            // Vises ikke: en feil her ville røpe at adressen har en konto.
            console.error('Klarte ikke sende passordlenke fra showflow.church:', feil.message);
        }
    }
    visGlemt(res, { sendt: true });
});

// ---------- Velg organisasjon ----------

router.get('/logg-inn/velg', async (req, res) => {
    if (!req.session.konto) return res.redirect('/logg-inn');
    const liste = await usersRepo.medlemskap(req.session.konto.id);
    if (liste.length === 0) {
        req.session.konto = null;
        return res.redirect('/logg-inn');
    }
    res.render('velgTenant', { feil: '', epostUtfylt: '', medlemskap: tilValg(liste), csrf: sikreCsrf(req) });
});

router.post('/logg-inn/velg', async (req, res) => {
    if (!req.session.konto || !sjekkCsrf(req)) return res.redirect('/logg-inn');
    // Bare en organisasjon kontoen faktisk er aktiv i — id-en fra skjemaet bestemmer ingenting alene.
    const m = (await usersRepo.medlemskap(req.session.konto.id)).find((x) => x.id === Number(req.body.id));
    if (!m) return res.redirect('/logg-inn/velg');
    velg(req, res, m);
});

module.exports = router;
