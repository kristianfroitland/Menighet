const { passordMerke } = require('../oktSikkerhet');
const crypto = require('crypto');
const { lagRouter } = require('../ruter');
const router = lagRouter();

const { hentBruker, tilgangOk } = require('../oauth');
const usersRepo = require('../repos/users');
const tenantsRepo = require('../repos/tenants');

const LEVERANDORNAVN = { google: 'Google', microsoft: 'Microsoft' };

router.get('/callback', async (req, res) => {
    const leverandor = req.session.oauthLeverandor || '';
    const tilbakeTil = `${req.tenant.basePath}/logg-inn`;

    const state = req.query.state || '';
    const forventetState = req.session.oauthState || '';
    const stateOk =
        state &&
        forventetState &&
        state.length === forventetState.length &&
        crypto.timingSafeEqual(Buffer.from(state), Buffer.from(forventetState));

    if (!stateOk) {
        return visFeil(res, res.locals.t('innlogging.ssoUgyldig'), tilbakeTil);
    }
    req.session.oauthState = null;

    if (req.query.error) {
        return visFeil(res, res.locals.t('innlogging.ssoAvbrutt'), tilbakeTil);
    }

    const code = req.query.code || '';
    if (!code || !['google', 'microsoft'].includes(leverandor)) {
        return visFeil(res, res.locals.t('innlogging.ssoMangler'), tilbakeTil);
    }

    const bruker = await hentBruker(req, req.tenant, leverandor, code);
    if (!bruker) {
        return visFeil(res, res.locals.t('innlogging.ssoBekreft'), tilbakeTil);
    }

    if (bruker.feil === 'ubekreftet') {
        console.warn(`SSO avvist (org ${req.tenant.id}, ${leverandor}): leverandøren står ikke inne for e-postadressen`);
        return visFeil(res, res.locals.t('innlogging.ssoUbekreftet', { leverandor: LEVERANDORNAVN[leverandor] }), tilbakeTil);
    }

    const { eposter, domener } = await tenantsRepo.hentSsoAllowlist(req.tenant.id);
    if (!tilgangOk(bruker.epost, eposter, domener)) {
        return visFeil(
            res,
            res.locals.t('innlogging.ssoIkkeTillatt', { epost: bruker.epost }),
            tilbakeTil
        );
    }

    // Leverandørens faste id (v1.72): er den koblet til en rad, er det den raden, også om e-posten hos leverandøren
    // er endret. Ellers finner den bekreftede e-posten raden første gang, og raden kobles til id-en. Har raden alt en
    // annen id hos samme leverandør, har en annen konto der fått adressen: ikke slipp den inn.
    const koblet = await usersRepo.finnVedSso(req.tenant.id, leverandor, bruker.id);
    const eksisterendeBruker = koblet || await usersRepo.finnVedEpost(req.tenant.id, bruker.epost);
    if (!eksisterendeBruker || eksisterendeBruker.status === 'disabled') {
        return visFeil(
            res,
            res.locals.t('innlogging.ssoIkkeBruker', { epost: bruker.epost }),
            tilbakeTil
        );
    }
    // Koblingen lages bare når raden ikke har noen hos denne leverandøren (én per rad, primærnøkkelen), så har den
    // en annen, avvises den nye her.
    if (!koblet && !(await usersRepo.kobleSso(req.tenant.id, eksisterendeBruker.id, leverandor, bruker.id))) {
        console.warn(`SSO avvist (org ${req.tenant.id}, ${leverandor}): raden er koblet til en annen konto hos leverandøren`);
        return visFeil(res, res.locals.t('innlogging.ssoAnnenKonto', { epost: bruker.epost, leverandor: LEVERANDORNAVN[leverandor] }), tilbakeTil);
    }

    if (eksisterendeBruker.status === 'invited') {
        await usersRepo.aktiverViaSso(eksisterendeBruker.id);
    }
    await usersRepo.kontoForRad(eksisterendeBruker.id);
    await usersRepo.glemUbekreftetPassord(eksisterendeBruker.id);

    req.session.user = {
        passordMerke: passordMerke(await usersRepo.finn(req.tenant.id, eksisterendeBruker.id)),
        id: eksisterendeBruker.id,
        tenantId: req.tenant.id,
        rolle: eksisterendeBruker.rolle,
        navn: bruker.navn,
        epost: bruker.epost,
        sprak: eksisterendeBruker.sprak || null,
        tema: eksisterendeBruker.tema || null,
    };
    // SSO gjelder bare denne organisasjonen (v1.64): oppsettet hos leverandøren er organisasjonens
    // eget, og e-posten derfra er ikke alltid bekreftet. «Bytt organisasjon» krever kontoens passord.
    req.session.konto = null;

    res.redirect(eksisterendeBruker.rolle === 'admin' ? `${req.tenant.basePath}/admin` : `${req.tenant.basePath}/`);
});

function visFeil(res, melding, tilbakeTil) {
    res.render('oauthFeil', { melding, tilbakeTil });
}

module.exports = router;
