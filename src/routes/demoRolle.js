/**
 * Bytte mellom demoens fire personer (v1.58): admin, møteleder, musiker og frivillig.
 * Bare i en demo, og bare til en av de fire — en vanlig organisasjon får 404.
 * Virker også utlogget: demokontoene har ikke passord, så dette er den eneste veien inn.
 */
const { lagRouter } = require('../ruter');
const router = lagRouter();

const { sjekkCsrf } = require('../auth');
const demo = require('../demo');
const { visFeil } = require('../feilside');

router.post('/bytt', async (req, res) => {
    if (!req.tenant.demo) return visFeil(res, 404);
    if (!sjekkCsrf(req)) return visFeil(res, 403);
    const bruker = await demo.personaBruker(req.tenant.id, req.body.persona);
    if (!bruker) return visFeil(res, 400);
    await demo.loggInn(req, req.tenant.id, bruker.id);
    res.redirect(`${req.tenant.basePath}/`);
});

module.exports = router;
