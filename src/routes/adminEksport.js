const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const { TYPER } = require('../eksport');
const { sikreCsrf } = require('../auth');
const { kreverAdmin } = require('../middleware/tenant');
const { visFeil } = require('../feilside');

// Kun admin: eksporten inneholder e-postadresser og telefonnumre til hele
// menigheten, og er dermed en langt større personopplysningsmengde samlet
// enn noen enkeltside i appen.
router.use(kreverAdmin);

router.get('/', (req, res) => {
    res.render('adminEksport', { typer: Object.keys(TYPER), csrf: sikreCsrf(req), aktivFane: 'eksport' });
});

router.get('/:type.csv', async (req, res) => {
    // hasOwn: ellers ga «constructor.csv» en arvet egenskap og en 500.
    const def = Object.hasOwn(TYPER, req.params.type) ? TYPER[req.params.type] : null;
    if (!def) return visFeil(res, 404, 'feilside.eksport');

    const csv = await def.lag(req.tenant.id);
    // Personopplysninger for hele menigheten: hvem som tok dem med seg, skal kunne ses.
    await aktivitet.logg(req, res, 'eksport.lastetNed', { hva: req.params.type });
    const dato = new Date().toISOString().slice(0, 10);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${req.tenant.slug}-${def.filnavn}-${dato}.csv"`);
    res.send(csv);
});

module.exports = router;
