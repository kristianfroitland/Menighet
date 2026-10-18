const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const malerRepo = require('../repos/kjoreplanMaler');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAnsattEllerHoyere } = require('../middleware/tenant');
const { kjoreplanTypeNavn } = require('../helpers');

router.use(kreverAnsattEllerHoyere);

router.post('/lagre', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-maler`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const navn = (req.body.navn || '').trim();
    if (!navn) return res.redirect(tilbake);
    await malerRepo.giNyttNavn(req.tenant.id, req.body.id || '', navn, (req.body.notat || '').trim());
    res.redirect(tilbake);
});

router.post('/slett', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-maler`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const mal = await malerRepo.finn(req.tenant.id, req.body.id || '');
    await malerRepo.slett(req.tenant.id, req.body.id || '');
    if (mal) await aktivitet.logg(req, res, 'mal.slettet', { navn: mal.navn });
    res.redirect(tilbake);
});

router.get('/', async (req, res) => {
    const maler = await malerRepo.hentAlle(req.tenant.id);
    // Punktene hentes for den ene malen som er åpnet, ikke for alle — en
    // organisasjon kan fint ha tjue maler, og lista skal være rask å åpne.
    const apneId = req.query.vis || '';
    const apen = apneId ? await malerRepo.finn(req.tenant.id, apneId) : null;

    res.render('adminMaler', {
        maler,
        apen,
        kjoreplanTypeNavn,
        csrf: sikreCsrf(req),
        aktivFane: 'maler',
    });
});

module.exports = router;
