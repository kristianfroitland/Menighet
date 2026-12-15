const { lagRouter } = require('../ruter');
const router = lagRouter();

const meetingsRepo = require('../repos/meetings');
const punktNotaterRepo = require('../repos/punktNotater');
const moteNotaterRepo = require('../repos/moteNotater');
const { kreverInnlogget } = require('../middleware/tenant');
const { sikreCsrf } = require('../auth');
const { iDag, tilId } = require('../helpers');
const { leggTilDager } = require('../moteserie');
const planUtkast = require('../planUtkast');
const utenNett = require('../utenNett');

/**
 * Notater i kjøreplanen uten nett (v1.107, ønsket av en kunde: iPaden med lydmiksen står på miksepultens nett uten
 * internett). Mønsteret fra kontrollrommet: `public/uten-nett.js` på hver side i organisasjonen henter møtene herfra og
 * lagrer dem i nettleseren, og service workeren tar vare på skallet (`GET /`), som tegner møtet fra lagringen uten nett.
 * Notatene skrevet uten nett sendes til `POST /mote/:id/notat/synk` (moteVisning.js).
 *
 * Skallet har ingenting personlig i seg, heller ikke CSRF-tokenet: det står i service workerens lager. Dataene går gjennom
 * de samme reglene som møtesiden: `planUtkast.forLeser`, og notatene bare når planen ikke er skjult. Modulen Kjøreplan
 * sjekkes i server.js.
 */
router.use(kreverInnlogget);

const DAGER_FRAM = 14;
const MAKS_APNET = 10;

router.get('/', (req, res) => {
    res.set('Cache-Control', 'private, no-cache');
    res.render('utenNett', { maksNotat: punktNotaterRepo.MAKS_NOTAT });
});

router.get('/data', async (req, res) => {
    const bruker = res.locals.session.user;
    const t = res.locals.t;
    const fra = leggTilDager(iDag(), -1);
    const til = leggTilDager(iDag(), DAGER_FRAM);
    const ekstra = String(req.query.apnet || '').split(',').slice(0, MAKS_APNET).map(tilId).filter(Boolean);
    const moter = await meetingsRepo.hentForUtenNett(req.tenant.id, bruker.id, { fra, til, ekstra });
    const leser = planUtkast.leser(res);
    const ut = [];
    for (const rad of moter) {
        const mote = planUtkast.forLeser(rad, ...leser);
        let notater = {};
        if (!mote.planSkjult) {
            // Med delingen: skallet viser hvem et notat deles med, som møtesiden.
            const egneMedDeling = await punktNotaterRepo.hentEgneMedDeling(req.tenant.id, bruker.id, mote.id);
            notater = {
                egneMedDeling,
                mineNotater: Object.fromEntries(Object.entries(egneMedDeling.perPunkt).map(([pid, d]) => [pid, d.notat])),
                mittMoteNotat: await moteNotaterRepo.hent(bruker.id, mote.id),
                delteNotater: await punktNotaterRepo.hentDelteForLeser(req.tenant.id, bruker.id, mote.id),
            };
        }
        ut.push(utenNett.tilData(mote, { base: req.tenant.basePath, t, ...notater }));
    }
    // Svaret har personlige notater og CSRF-tokenet: aldri i noe lager underveis.
    res.set('Cache-Control', 'private, no-store');
    res.json({ hentet: new Date().toISOString(), csrf: sikreCsrf(req), brukerId: bruker.id, moter: ut });
});

module.exports = router;
