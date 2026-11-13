const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const malerRepo = require('../repos/kjoreplanMaler');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAnsattEllerHoyere } = require('../middleware/tenant');
const { kjoreplanTypeNavn, tilId } = require('../helpers');

router.use(kreverAnsattEllerHoyere);

router.post('/lagre', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-maler`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    // Så langt kolonnene er (255 og 500): lengre tekst ga feilsiden (v1.88).
    const navn = String(req.body.navn || '').trim().slice(0, 255);
    const id = tilId(req.body.id);
    if (!navn || !id) return res.redirect(tilbake);
    await malerRepo.giNyttNavn(req.tenant.id, id, navn, String(req.body.notat || '').trim().slice(0, 500));
    res.redirect(tilbake);
});

router.post('/slett', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/admin-maler`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const id = tilId(req.body.id);
    const mal = id ? await malerRepo.finn(req.tenant.id, id) : null;
    if (mal) {
        await malerRepo.slett(req.tenant.id, mal.id);
        await aktivitet.logg(req, res, 'mal.slettet', { navn: mal.navn });
    }
    res.redirect(tilbake);
});

router.get('/', async (req, res) => {
    const maler = await malerRepo.hentAlle(req.tenant.id);
    // Punktene hentes for den ene malen som er åpnet, ikke for alle — en
    // organisasjon kan fint ha tjue maler, og lista skal være rask å åpne.
    const apneId = tilId(req.query.vis);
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
