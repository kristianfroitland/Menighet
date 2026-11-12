const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();
const { harModul } = require('../moduler');

const staffingRolesRepo = require('../repos/staffingRoles');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAnsattEllerHoyere } = require('../middleware/tenant');

router.use(kreverAnsattEllerHoyere);

router.post('/lagre', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-roller`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    const navn = (req.body.navn || '').trim();
    const id = (req.body.id || '').trim();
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
        const rolle = await staffingRolesRepo.finn(req.tenant.id, id);
        await staffingRolesRepo.oppdaterNavn(req.tenant.id, id, navn, gruppe, erMatrolle, erMusiker, kanEksportereEasyWorship);
        if (rolle) await aktivitet.logg(req, res, 'rolle.endret', { navn });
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
    const rolle = await staffingRolesRepo.finn(req.tenant.id, req.body.id || '');
    await staffingRolesRepo.slett(req.tenant.id, req.body.id || '');
    if (rolle) await aktivitet.logg(req, res, 'rolle.slettet', { navn: rolle.navn });
    res.redirect(tilbake);
});

router.post('/flytt', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-roller`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    await staffingRolesRepo.flytt(req.tenant.id, req.body.id || '', req.body.retning || '');
    res.redirect(tilbake);
});

router.get('/', async (req, res) => {
    const roller = await staffingRolesRepo.hentAlle(req.tenant.id);
    const redigerId = req.query.rediger || '';
    const redigerRolle = redigerId ? await staffingRolesRepo.finn(req.tenant.id, redigerId) : null;

    res.render('adminRoller', {
        roller,
        redigerRolle,
        csrf: sikreCsrf(req),
        aktivFane: 'roller',
    });
});

module.exports = router;
