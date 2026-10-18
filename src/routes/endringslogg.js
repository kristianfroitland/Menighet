const { lagRouter } = require('../ruter');
const router = lagRouter();

const { hentUtgivelser } = require('../endringslogg');
const { kreverInnlogget } = require('../middleware/tenant');
const { appVersjon } = require('../config');

// Krever innlogging som resten av tenant-området — endringsloggen forteller
// hva som finnes i appen, og hører ikke hjemme på et åpent endepunkt.
router.get('/', kreverInnlogget, (req, res) => {
    res.render('endringslogg', { utgivelser: hentUtgivelser(), appVersjon, aktivFane: null });
});

module.exports = router;
