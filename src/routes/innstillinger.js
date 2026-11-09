/**
 * Landingsside for innstillingene.
 *
 * Fantes ikke før: på mobil lå alle ti innstillingssidene inne i «Mer»-arket,
 * side om side med matrisen og sangbiblioteket. Fjorten lenker uten
 * forklaring i et lite ark er en liste man leter i, ikke en meny man bruker.
 *
 * Siden bruker samme definisjon som menyen (src/innstillinger.js), så en ny
 * innstillingsside dukker opp begge steder uten at noen må huske det.
 */
const { lagRouter } = require('../ruter');
const router = lagRouter();

const { innstillingssider } = require('../innstillinger');
const { kreverInnlogget } = require('../middleware/tenant');
const { visFeil } = require('../feilside');

// Åpen for den som har minst én side her: møteredigerer og oppover (besøksrapporten), og fra 1.81 også et medlem i
// gruppen «Basestasjoner» (basestasjonen). En tom liste gir 403, som før.
router.use(kreverInnlogget);

router.get('/', (req, res) => {
    const bruker = res.locals.session.user || {};
    const sider = innstillingssider(req.tenant.basePath, res.locals.t, bruker.rolle,
        !!res.locals.session.masterAdmin, !!req.tenant.demo, req.tenant.moduler, !!req.tenant.prove, res.locals.kanIntercomBase === true);
    if (!sider.length) return visFeil(res, 403);
    res.render('innstillinger', { sider, aktivFane: 'innstillinger' });
});

module.exports = router;
