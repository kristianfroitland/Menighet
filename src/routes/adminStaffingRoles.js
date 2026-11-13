const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();
const { harModul } = require('../moduler');

const staffingRolesRepo = require('../repos/staffingRoles');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAnsattEllerHoyere } = require('../middleware/tenant');
const { tilId } = require('../helpers');

router.use(kreverAnsattEllerHoyere);

// Så langt kolonnen er: et lengre navn ga feilsiden (v1.88).
const MAKS_NAVN = 255;

/**
 * En av ORGANISASJONENS roller, eller null. En type som bare finnes på ett møte (v1.69), endres på møtet: siden viser
 * den ikke, og herfra kunne den fått en gruppe eller et navn som en annen rolle på møtet allerede har.
 */
async function organisasjonensRolle(req, id) {
    const rolleId = tilId(id);
    const rolle = rolleId ? await staffingRolesRepo.finn(req.tenant.id, rolleId) : null;
    return rolle && rolle.meeting_id === null ? rolle : null;
}

router.post('/lagre', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-roller`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    const navn = String(req.body.navn || '').trim().slice(0, MAKS_NAVN);
    const id = String(req.body.id || '').trim();
    if (!navn) return res.redirect(tilbake);

    // Avkryssingsboksen sender kun når den er PÅ. Skjemaet har alltid feltet
    // med (som skjult 'hovedmote'-verdi), så en tom verdi betyr «hovedmøte»,
    // ikke «ikke oppgitt».
    const gruppe = req.body.gruppe === 'sondagsskole' ? 'sondagsskole' : null;
    const erMatrolle = req.body.erMatrolle === 'on';
    // Musikerrolle (v1.84): bare når skjemaet viste valget (modulen Sanger), ellers blir den stående.
    const harSanger = harModul(req.tenant, 'sanger');
    const erMusiker = harSanger ? req.body.erMusiker === 'on' : undefined;
    const kanEksportereEasyWorship = harSanger ? req.body.kanEksportereEasyWorship === 'on' : undefined;

    if (id) {
        const rolle = await organisasjonensRolle(req, id);
        if (!rolle) return res.redirect(tilbake);
        await staffingRolesRepo.oppdaterNavn(req.tenant.id, rolle.id, navn, gruppe, erMatrolle, erMusiker, kanEksportereEasyWorship);
        await aktivitet.logg(req, res, 'rolle.endret', { navn });
    } else {
        await staffingRolesRepo.opprett(req.tenant.id, navn, gruppe, erMatrolle, erMusiker, kanEksportereEasyWorship);
        await aktivitet.logg(req, res, 'rolle.opprettet', { navn });
    }
    res.redirect(tilbake);
});

router.post('/slett', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-roller`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    // Tildelinger til denne rollen fjernes automatisk (ON DELETE CASCADE)
    const rolle = await organisasjonensRolle(req, req.body.id);
    if (rolle) {
        await staffingRolesRepo.slett(req.tenant.id, rolle.id);
        await aktivitet.logg(req, res, 'rolle.slettet', { navn: rolle.navn });
    }
    res.redirect(tilbake);
});

router.post('/flytt', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-roller`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    // Bare «opp» og «ned»: alt annet flyttet rollen ned.
    const rolle = ['opp', 'ned'].includes(req.body.retning) ? await organisasjonensRolle(req, req.body.id) : null;
    if (rolle) await staffingRolesRepo.flytt(req.tenant.id, rolle.id, req.body.retning);
    res.redirect(tilbake);
});

router.get('/', async (req, res) => {
    const roller = await staffingRolesRepo.hentAlle(req.tenant.id);
    const redigerRolle = await organisasjonensRolle(req, req.query.rediger);

    res.render('adminRoller', {
        roller,
        redigerRolle,
        csrf: sikreCsrf(req),
        aktivFane: 'roller',
    });
});

module.exports = router;
