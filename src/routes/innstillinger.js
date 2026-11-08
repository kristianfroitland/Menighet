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
const { kreverMoteRedigering } = require('../middleware/tenant');

// Møteredigerer og oppover: det er den svakeste rollen som har noe her i det
// hele tatt (besøksrapporten). Er lista tom, har man ikke tilgang uansett.
router.use(kreverMoteRedigering);

router.get('/', (req, res) => {
    const bruker = res.locals.session.user || {};
    res.render('innstillinger', {
        sider: innstillingssider(req.tenant.basePath, res.locals.t, bruker.rolle,
            !!res.locals.session.masterAdmin, !!req.tenant.demo, req.tenant.moduler, !!req.tenant.prove),
        aktivFane: 'innstillinger',
    });
});

module.exports = router;
