const { lagRouter } = require('../ruter');
const router = lagRouter();

const meetingsRepo = require('../repos/meetings');
const { kreverMoteRedigering } = require('../middleware/tenant');
const { formaterDato, iDag, KAMERA_TILLATT, MIKROFON_TILLATT } = require('../helpers');
const { harModul } = require('../moduler');
const { leggTilDager } = require('../moteserie');
const { visFeil } = require('../feilside');

/**
 * Kontrollrommet (v1.72): styringen som en app man installerer på PC eller Mac, med sceneklokka i et eget vindu
 * på skjerm 2, og som virker uten nett. Selve styringen skjer i nettleseren (public/kontrollrom.js), mot
 * `/mote/:id/styring/data` og `/mote/:id/styring/synk`. Sidene her har derfor ingenting personlig eller hemmelig
 * i seg, ikke CSRF-tokenet heller: service workeren tar vare på dem, så appen åpner også uten nett.
 *
 * Samme tilgang som styringen (`kreverMoteRedigering`) og samme modul (Kjøreplan, i server.js).
 */

// Nettleseren henter manifestet uten informasjonskapsler, så det står foran innloggingen. Ingenting hemmelig i det.
router.get('/manifest.webmanifest', (req, res) => {
    const s = req.tenant.settings;
    const t = res.locals.t;
    const rot = `${req.tenant.basePath}/kontrollrom`;
    res.type('application/manifest+json').json({
        // Egen id, så kontrollrommet blir en egen app ved siden av den vanlige (som har sin egen start_url).
        id: rot,
        name: `${t('kontrollrom.tittel')} – ${s.siteNavn}`,
        short_name: t('kontrollrom.tittel'),
        description: t('kontrollrom.beskrivelse'),
        start_url: rot,
        scope: rot,
        display: 'standalone',
        background_color: '#111111',
        theme_color: '#111111',
        icons: [
            { src: '/ikon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/ikon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: '/ikon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
            { src: '/ikon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
    });
});

router.use(kreverMoteRedigering);

// Fra i går, så et møte som drar ut over midnatt, fortsatt står der.
router.get('/', async (req, res) => {
    res.render('kontrollromListe', {
        moter: await meetingsRepo.hentForKontrollrom(req.tenant.id, leggTilDager(iDag(), -1)),
        formaterDato,
    });
});

router.get('/:id', async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return visFeil(res, 404, 'feilside.mote');
    // Intercom (v1.81) nederst, som i live-visningen. Krever nett; uten nett står bare kontrollrommet.
    // Bare kanalene personen får bruke (v1.83), og de andre til «Direkte».
    const intercom = harModul(req.tenant, 'intercom') ? await require('./intercom').forSiden(req, res) : { kanaler: [], personer: [] };
    const intercomKanaler = intercom.kanaler;
    if (intercomKanaler.length) res.set('Permissions-Policy', MIKROFON_TILLATT);
    res.render('kontrollrom', { mote, formaterDato, intercomKanaler, intercomPersoner: intercom.personer });
});

// Sceneklokka, i kontrollrommets eget vindu. Den samme siden som /live/:id/scene, men innenfor appen, så den også
// åpner uten nett, og «Lukk» fører tilbake hit.
router.get('/:id/scene', async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return visFeil(res, 404, 'feilside.mote');
    res.set('Permissions-Policy', KAMERA_TILLATT);
    res.render('moteScene', {
        mote,
        formaterDato,
        // Uten token i selve siden, siden den tas vare på: siden henter et før den kobler til.
        wsUrl: '',
        tokenUrl: `${req.tenant.basePath}/live/${mote.id}/scene/token`,
        moteUrl: `${req.tenant.basePath}/kontrollrom/${mote.id}`,
        moteStart: (({ dato, tid }) => `${dato}T${tid}`)(meetingsRepo.liveStart(mote)),
        // Siden tas vare på av service workeren; det kontrollrommet sender over kanalen, går foran (v1.75).
        liveDel: meetingsRepo.liveStart(mote).del,
        serverNaa: Date.now(),
    });
});

module.exports = router;
