const { passordMerke } = require('../oktSikkerhet');
const bcrypt = require('bcryptjs');
const { lagRouter } = require('../ruter');
const router = lagRouter();

const usersRepo = require('../repos/users');
const sperre = require('../innloggingssperre');
const tofaktor = require('../tofaktor');
const { loggUt } = require('../auth');
const { innloggingsUrl } = require('../oauth');
const { sendPassordLenke, kanSende } = require('../mailer');
const { grunnUrlFraForesporsel } = require('../helpers');
const { innenfor } = require('../ratelimit');

// Hvor lenge en halvferdig innlogging (passord godkjent, venter på kode) er
// gyldig. Kort, fordi den tilstanden er et åpent vindu: mister brukeren
// telefonen fra hånda på en delt maskin, skal ikke koden kunne tastes inn en
// time senere av noen andre.
const TOFAKTOR_VINDU_MS = 5 * 60 * 1000;

router.get('/logg-inn', (req, res) => {
    visInnlogging(req, res, '', req.query.epost || '');
});

router.post('/logg-inn', async (req, res) => {
    const epost = (req.body.epost || '').trim();
    const passord = req.body.passord || '';

    const bruker = await usersRepo.finnVedEpost(req.tenant.id, epost);

    // Er kontoen midlertidig utestengt, avvises forsøket UTEN å sjekke
    // passordet — ellers ville en angriper fortsatt kunne teste passord
    // (og lese svaret av responstiden) mens sperren er aktiv.
    if (sperre.erUtestengt(bruker)) {
        return visInnlogging(req, res, sperre.sperremelding(bruker, res.locals.t), epost);
    }
    // Sperret konto (v1.64): for mange feil, i hvilken som helst av personens organisasjoner.
    if (bruker && (bruker.status === 'disabled' || bruker.konto_sperret)) {
        return visInnlogging(req, res, sperre.deaktivertMelding(res.locals.t), epost);
    }

    const ok =
        bruker &&
        bruker.status === 'active' &&
        bruker.passord_hash &&
        (await bcrypt.compare(passord, bruker.passord_hash));

    if (ok) {
        // Riktig passord er bare FØRSTE faktor. Har brukeren slått på
        // autentiseringsapp, opprettes ingen innlogget sesjon her — kun en
        // kortlivet «venter på kode»-tilstand.
        //
        // Merk at telleren for feilede forsøk IKKE nullstilles her: gjorde vi
        // det, kunne en angriper som allerede har passordet nullstille sperren
        // etter hvert fjerde kodeforsøk ved å sende passordet på nytt, og
        // dermed gjette de seks sifrene i ubegrenset tempo. Telleren nullstilles
        // først når BEGGE faktorene er bekreftet.
        if (tofaktor.harTofaktor(bruker)) {
            req.session.tofaktor = { userId: bruker.id, tenantId: req.tenant.id, startet: Date.now(), passordMerke: passordMerke(bruker) };
            return res.redirect(`${req.tenant.basePath}/logg-inn/kode`);
        }
        if (bruker.feilede_innlogginger > 0) {
            await usersRepo.nullstillFeiledeInnlogginger(bruker.id);
        }
        loggInn(req, bruker);
        return res.redirect(bruker.rolle === 'admin' ? `${req.tenant.basePath}/admin` : `${req.tenant.basePath}/`);
    }

    if (bruker) {
        const tilstand = sperre.nesteTilstandEtterFeil(bruker);
        await usersRepo.registrerFeiletInnlogging(bruker.id, tilstand);
        if (tilstand.deaktiver) {
            return visInnlogging(req, res, sperre.deaktivertMelding(res.locals.t), epost);
        }
        if (tilstand.laastUteTil) {
            return visInnlogging(req, res, sperre.sperremelding({ laast_ute_til: tilstand.laastUteTil }, res.locals.t), epost);
        }
    }

    // Samme melding uansett om e-posten finnes eller ikke — ellers røper
    // skjemaet hvilke e-postadresser som er registrert i organisasjonen.
    return visInnlogging(req, res, res.locals.t('innlogging.feilPassord'), epost);
});

// ---------- Andre faktor ----------

router.get('/logg-inn/kode', (req, res) => {
    if (!ventendeErGyldig(req)) return avbrytTofaktor(req, res);
    res.render('tenantTofaktor', { feil: '' });
});

router.post('/logg-inn/kode', async (req, res) => {
    if (!ventendeErGyldig(req)) return avbrytTofaktor(req, res);

    const bruker = await usersRepo.finn(req.tenant.id, req.session.tofaktor.userId);
    // Kontoen kan ha blitt deaktivert eller sperret i mellomtiden — den
    // ventende tilstanden skal ikke være en bakvei rundt det.
    if (!bruker || bruker.status !== 'active' || bruker.konto_sperret || sperre.erUtestengt(bruker)) {
        return avbrytTofaktor(req, res);
    }

    const resultat = await tofaktor.sjekkKode(bruker, req.body.kode);
    if (!resultat.ok) {
        // Feil kode teller på samme sperre som feil passord — ellers ville
        // andrefaktoren stå ubeskyttet mot gjetting av de seks sifrene.
        const tilstand = sperre.nesteTilstandEtterFeil(bruker);
        await usersRepo.registrerFeiletInnlogging(bruker.id, tilstand);
        if (tilstand.deaktiver || tilstand.laastUteTil) {
            return avbrytTofaktor(req, res, tilstand.deaktiver ? sperre.deaktivertMelding(res.locals.t) : sperre.sperremelding({ laast_ute_til: tilstand.laastUteTil }, res.locals.t));
        }
        return res.render('tenantTofaktor', { feil: res.locals.t('innlogging.feilKode') });
    }

    if (resultat.viaReservekode) {
        await usersRepo.settReservekoder(bruker.id, resultat.nyeReservekoder);
    }
    if (bruker.feilede_innlogginger > 0) {
        await usersRepo.nullstillFeiledeInnlogginger(bruker.id);
    }

    req.session.tofaktor = null;
    loggInn(req, bruker);

    // Kom brukeren inn med en reservekode, er de trolig uten telefonen sin.
    // Send dem rett til Min konto, som er stedet der de både ser hvor mange
    // koder som er igjen og kan koble opp en ny autentiseringsapp.
    if (resultat.viaReservekode) {
        return res.redirect(`${req.tenant.basePath}/min-konto?reservekode=1`);
    }
    res.redirect(bruker.rolle === 'admin' ? `${req.tenant.basePath}/admin` : `${req.tenant.basePath}/`);
});

// ---------- Glemt passord ----------

// Nok til at man kan prøve på nytt om man skrev feil e-post, lavt nok til at
// skjemaet ikke kan brukes til å spamme noen med e-post.
const RESET_PER_TIME = 5;

router.get('/glemt-passord', (req, res) => {
    res.render('glemtPassord', { sendt: false, feil: '', smtpMangler: !kanSende(req.tenant), epostUtfylt: '' });
});

/**
 * Sender en engangslenke for å sette nytt passord.
 *
 * Svaret er BEVISST det samme uansett om e-posten finnes, om kontoen er
 * aktiv, eller om brukeren bare har SSO: ellers blir skjemaet et verktøy for
 * å finne ut hvem som har konto i menigheten.
 *
 * Unntaket er når organisasjonen ikke har satt opp e-postsending i det hele
 * tatt. Det sier ingenting om noen enkeltperson, og det er bedre å si det
 * rett ut enn å love en e-post som aldri kommer.
 */
router.post('/glemt-passord', async (req, res) => {
    const epost = (req.body.epost || '').trim();

    if (!kanSende(req.tenant)) {
        return res.render('glemtPassord', { sendt: false, feil: '', smtpMangler: true, epostUtfylt: epost });
    }

    const nokkel = `glemt:${req.tenant.id}:${epost.toLowerCase()}`;
    if (!epost || !await innenfor(nokkel, RESET_PER_TIME, 3600000)) {
        return res.render('glemtPassord', { sendt: true, feil: '', smtpMangler: false, epostUtfylt: '' });
    }

    const bruker = await usersRepo.finnVedEpost(req.tenant.id, epost);
    // Kun aktive kontoer som faktisk HAR et passord. En ren SSO-bruker skal
    // ikke få et passord i posten, og en deaktivert konto skal ikke kunne
    // vekkes til live av seg selv.
    if (bruker && bruker.status === 'active' && bruker.passord_hash && !bruker.konto_sperret) {
        try {
            const token = await usersRepo.lagPassordLenke(req.tenant.id, bruker.id);
            const lenke = `${grunnUrlFraForesporsel(req)}${req.tenant.basePath}/invite/${token}`;
            // selv: brukeren ba om den — e-posten skal ikke si «en administrator».
            const { sendt } = await sendPassordLenke(req.tenant, {
                til: bruker.epost, mottakerNavn: bruker.navn, lenke, selv: true,
                t: require('../i18n').lagOversetter(bruker.sprak || res.locals.t.sprak),
            });
            // Lenken gikk bare til personens e-post: den beviser adressen (konto bekreftet, v1.64).
            if (sendt) await usersRepo.merkLenke(req.tenant.id, bruker.id, true);
        } catch (feil) {
            // Logges, men vises ikke: en feil her ville ellers avslørt at
            // e-posten finnes, mens en ukjent e-post gir stille suksess.
            console.error('Klarte ikke sende passordlenke:', feil.message);
        }
    }
    res.render('glemtPassord', { sendt: true, feil: '', smtpMangler: false, epostUtfylt: '' });
});

router.get('/logg-ut', (req, res) => {
    loggUt(req);
    res.redirect(`${req.tenant.basePath}/logg-inn`);
});

function loggInn(req, bruker) {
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
    // Kontoen (v1.64): den som er logget inn, kan bytte til sine andre organisasjoner på
    // showflow.church uten nytt passord (src/routes/konto.js).
    req.session.konto = bruker.konto_id ? { id: bruker.konto_id, passordMerke: passordMerke(bruker) } : null;
}

function ventendeErGyldig(req) {
    const ventende = req.session.tofaktor;
    return Boolean(
        ventende &&
            ventende.tenantId === req.tenant.id &&
            ventende.startet &&
            Date.now() - ventende.startet < TOFAKTOR_VINDU_MS
    );
}

function avbrytTofaktor(req, res, melding) {
    req.session.tofaktor = null;
    return visInnlogging(req, res, melding || res.locals.t('innlogging.forSent'), '');
}

function visInnlogging(req, res, feilmelding, epostUtfylt) {
    res.render('tenantLogin', {
        feil: feilmelding,
        epostUtfylt: epostUtfylt || '',
        googleUrl: req.tenant.sso.google.aktivert ? innloggingsUrl(req, req.tenant, 'google') : null,
        msUrl: req.tenant.sso.microsoft.aktivert ? innloggingsUrl(req, req.tenant, 'microsoft') : null,
    });
}

module.exports = router;
module.exports.loggInn = loggInn;
