const { lagRouter } = require('../ruter');
const router = lagRouter();

const { medTekst } = require('../varseltekst');
const varslerRepo = require('../repos/varsler');
const { kreverInnlogget } = require('../middleware/tenant');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { trygLokalSti } = require('../helpers');

router.use(kreverInnlogget);

function egenBrukerId(res) {
    const bruker = res.locals.session && res.locals.session.user;
    return bruker ? bruker.id : null;
}

/** Full liste — nedtrekket i bjella viser bare de nyeste. */
router.get('/', async (req, res) => {
    const brukerId = egenBrukerId(res);
    const varsler = medTekst(await varslerRepo.hentSiste(req.tenant.id, brukerId, 100), res.locals.t);
    res.render('varsler', { varsler, csrf: sikreCsrf(req), aktivFane: 'varsler' });
});

/**
 * Åpner ett varsel: markerer det lest og sender brukeren dit det peker.
 * Lenken kommer fra vår egen database og er alltid en relativ sti innenfor
 * appen, men vi sjekker likevel at den starter med «/» — en absolutt URL her
 * ville gjort dette til en åpen viderekobling.
 */
router.get('/:id', async (req, res) => {
    const brukerId = egenBrukerId(res);
    const lenke = await varslerRepo.markerLest(req.tenant.id, brukerId, req.params.id);
    const trygg = trygLokalSti(lenke, `${req.tenant.basePath}/varsler`);
    res.redirect(trygg);
});

router.post('/les-alle', async (req, res) => {
    const tilbake = `${req.tenant.basePath}/varsler`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    await varslerRepo.markerAlleLest(req.tenant.id, egenBrukerId(res));
    res.redirect(trygLokalSti(req.body.tilbake, tilbake));
});

module.exports = router;
