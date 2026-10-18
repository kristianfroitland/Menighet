const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const kalenderRepo = require('../repos/kalender');
const { synkroniserTenant } = require('../kalenderimport');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAnsattEllerHoyere } = require('../middleware/tenant');
const { formaterDato } = require('../helpers');

router.use(kreverAnsattEllerHoyere);

router.post('/lagre', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-kalender`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    await kalenderRepo.lagreFeed(req.tenant.id, {
        url: (req.body.url || '').trim(),
        aktivert: req.body.aktivert === 'on',
    });
    await aktivitet.logg(req, res, 'innstillinger.kalenderimport');
    res.redirect(tilbake);
});

router.post('/synkroniser', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-kalender`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    const resultat = await synkroniserTenant(req.tenant.id);
    if (resultat.feil) return res.redirect(`${tilbake}?synk=feil`);
    // En synk for denne organisasjonen går allerede (timesjobben, eller et
    // tidligere trykk) — se synkPagar i src/kalenderimport.js.
    if (resultat.pagar) return res.redirect(`${tilbake}?synk=pagar`);
    if (resultat.hoppetOver) return res.redirect(`${tilbake}?synk=av`);
    return res.redirect(`${tilbake}?synk=ok&nye=${resultat.nyeForslag}&endret=${resultat.oppdaterteMoter}`);
});

router.post('/godta', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-kalender`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const forslag = await kalenderRepo.finnForslag(req.tenant.id, req.body.id || '');
    if (forslag) await kalenderRepo.godta(req.tenant.id, forslag);
    res.redirect(tilbake);
});

router.post('/godta-alle', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-kalender`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    await kalenderRepo.godtaAlle(req.tenant.id);
    res.redirect(tilbake);
});

/**
 * Godtar eller avviser flere forslag på én gang.
 *
 * En kalenderfeed gir gjerne et halvår med ukentlige gudstjenester i slengen,
 * og «Godta alle» er for grovt når noen av dem ikke skal inn — da måtte man
 * avvise dem én etter én etterpå.
 */
router.post('/valgte', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-kalender`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    let ider = req.body.ider || [];
    if (!Array.isArray(ider)) ider = [ider];

    if (req.body.handling === 'avvis') {
        const n = await kalenderRepo.avvisFlere(req.tenant.id, ider);
        return res.redirect(`${tilbake}?avvist=${n}`);
    }
    const n = await kalenderRepo.godtaFlere(req.tenant.id, ider);
    res.redirect(`${tilbake}?godtatt=${n}`);
});

router.post('/avvis', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-kalender`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    await kalenderRepo.avvis(req.tenant.id, req.body.id || '');
    res.redirect(tilbake);
});

router.get('/', async (req, res) => {
    const [feed, forslag] = await Promise.all([
        kalenderRepo.hentFeed(req.tenant.id),
        kalenderRepo.hentForslag(req.tenant.id),
    ]);

    res.render('adminKalender', {
        feed: feed || { url: '', aktivert: false, sist_synkronisert: null, siste_feil: null },
        forslag,
        antallGodtatt: Number(req.query.godtatt) || 0,
        antallAvvist: Number(req.query.avvist) || 0,
        synk: req.query.synk || null,
        nye: req.query.nye || '0',
        endret: req.query.endret || '0',
        formaterDato,
        csrf: sikreCsrf(req),
        aktivFane: 'kalender',
    });
});

module.exports = router;
