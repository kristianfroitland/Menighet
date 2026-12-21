/**
 * Oversikten (v1.110, src/oversikt.js): det som venter de neste fire ukene, for admin, ansatt og møteleder (master-admin
 * slipper inn som admin). Ikke bak en modul: Personer er alltid med. Hvert kort følger selv modulene og rollen.
 */
const { lagRouter } = require('../ruter');
const router = lagRouter();

const { kreverMoteRedigering } = require('../middleware/tenant');
const { byggOversikt, lagKontekst } = require('../oversikt');

router.get('/', kreverMoteRedigering, async (req, res) => {
    const { aktive, stille } = await byggOversikt(lagKontekst(req, res));
    res.render('oversikt', { aktive, stille, aktivFane: 'oversikt' });
});

module.exports = router;
