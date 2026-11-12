const { lagRouter } = require('../ruter');
const router = lagRouter();

const utilgjengelighetRepo = require('../repos/utilgjengelighet');
const meetingsRepo = require('../repos/meetings');
const { formaterDato, iDag } = require('../helpers');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverInnlogget } = require('../middleware/tenant');

router.use(kreverInnlogget);

router.post('/legg-til', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mine-datoer`;
    const bruker = res.locals.session.user;
    if (!bruker) return res.redirect(tilbake);
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    const datoFra = (req.body.datoFra || '').trim();
    const datoTil = (req.body.datoTil || datoFra).trim();
    const notat = (req.body.notat || '').trim();
    if (datoFra && datoTil && datoTil >= datoFra) {
        await utilgjengelighetRepo.leggTil(req.tenant.id, bruker.id, { datoFra, datoTil, notat });
    }
    res.redirect(tilbake);
});

router.post('/slett', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/mine-datoer`;
    const bruker = res.locals.session.user;
    if (!bruker) return res.redirect(tilbake);
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    await utilgjengelighetRepo.slett(req.tenant.id, bruker.id, req.body.id || '');
    res.redirect(tilbake);
});

router.get('/', async (req, res) => {
    const bruker = res.locals.session.user;
    const [perioder, vakter] = bruker ? await Promise.all([
        utilgjengelighetRepo.hentForBruker(req.tenant.id, bruker.id),
        meetingsRepo.hentKommendeVakter(req.tenant.id, bruker.id, iDag()),
    ]) : [[], []];
    res.render('mineDatoer', {
        perioder,
        vakter: vakter.slice(0, 5),
        flereVakter: vakter.length > 5,
        formaterDato,
        harPersonligKonto: !!bruker,
        csrf: sikreCsrf(req),
    });
});

module.exports = router;
