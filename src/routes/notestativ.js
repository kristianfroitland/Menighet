/**
 * Notestativ uten møte.
 *
 * Det opprinnelige Notestativet henger på ett møte: det viser sangene i
 * kjøreplanen og synkroniserer sidebytting mellom leder og følgere. Det er
 * riktig på en søndag, men ubrukelig på en tirsdag — en musiker som vil øve,
 * eller slå opp et akkordark, har ikke noe møte å gå via.
 *
 * Denne ruta gir samme leseopplevelse rett fra sangbiblioteket. Bevisst UTEN
 * leder/følger-synk og «spilles nå»: det er møtefunksjoner, og uten et møte
 * finnes det ingen å være i takt med.
 *
 * Åpen for alle innloggede. /admin-sanger krever ansatt-tilgang fordi den
 * REDIGERER biblioteket; å lese et akkordark man uansett skal spille fra
 * krever ikke mer enn å være med i menigheten.
 */
const { lagRouter } = require('../ruter');
const router = lagRouter();

const sangerRepo = require('../repos/sanger');
const vedleggRepo = require('../repos/kjoreplanVedlegg');
const vedlegg = require('../vedlegg');
const merknaderRepo = require('../repos/vedleggMerknader');
const egenToneartRepo = require('../repos/brukerSangToneart');
const chordpro = require('../../public/akkordteori');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverInnlogget } = require('../middleware/tenant');
const { visFeil } = require('../feilside');

router.use(kreverInnlogget);

router.get('/', async (req, res) => {
    const sok = (req.query.sok || '').trim();
    const sanger = await sangerRepo.hentAlle(req.tenant.id, { sok });
    res.render('notestativListe', {
        sanger,
        sok,
        aktivFane: 'notestativ',
    });
});

router.get('/:sangId', async (req, res) => {
    const bruker = res.locals.session.user;
    const sang = await sangerRepo.finn(req.tenant.id, req.params.sangId);
    if (!sang) return res.redirect(`${req.tenant.basePath}/notestativ`);

    const [vedleggPerSang, egneTonearter] = await Promise.all([
        vedleggRepo.hentForSanger(req.tenant.id, [sang.id]),
        egenToneartRepo.hentForBruker(req.tenant.id, bruker.id, [sang.id]),
    ]);
    const vedlegg = vedleggPerSang[sang.id] || [];

    // Samme form som møtets Notestativ bygger, slik at malen og
    // /akkordark.js kan behandle de to likt.
    const punkt = {
        id: `sang-${sang.id}`,
        sangId: sang.id,
        tittel: sang.tittel,
        vedlegg,
        akkordark: sang.chordpro_tekst ? chordpro.parse(sang.chordpro_tekst) : null,
        toneart: sang.standard_toneart || '',
        egenToneart: egneTonearter[sang.id] || '',
    };

    const bildeIder = vedlegg.filter((v) => v.type === 'node').map((v) => v.id);
    const merknaderPerVedlegg = await merknaderRepo.hentForVedlegg(req.tenant.id, bildeIder, bruker.id);

    res.render('notestativSang', {
        sang,
        punkt,
        merknaderPerVedlegg,
        csrf: sikreCsrf(req),
        aktivFane: 'notestativ',
    });
});

/**
 * Serverer en biblioteksangs egne filer.
 *
 * Finnes fordi /admin-sanger krever ansatt-tilgang — den REDIGERER
 * biblioteket. Musikeren som skal lese arket er ofte bare «Bruker», og har
 * ingenting der å gjøre. Samme resonnement som møtets vedleggsrute, se
 * kommentaren der.
 *
 * Vaktholdet er at filen faktisk tilhører DENNE sangen i DENNE organisasjonen:
 * uten den sjekken kunne en id fra URL-en hentet et hvilket som helst vedlegg,
 * inkludert et punkt-vedlegg fra et møte man ikke har noe med.
 */
router.get('/:sangId/vedlegg/:vedleggId', async (req, res) => {
    const sang = await sangerRepo.finn(req.tenant.id, req.params.sangId);
    if (!sang) return visFeil(res, 404, 'feilside.sang');

    const fil = await vedleggRepo.finn(req.tenant.id, req.params.vedleggId);
    if (!fil || fil.sang_id !== sang.id) {
        return visFeil(res, 404, 'feilside.vedlegg');
    }

    const sti = vedlegg.stiTilSang(req.tenant.id, sang.id, fil.lagret_filnavn);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'private, max-age=3600');
    res.type(fil.mimetype);
    res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(fil.opprinnelig_navn)}`);
    res.sendFile(sti, (feil) => {
        if (feil && !res.headersSent) {
            console.error(`Vedlegg ${fil.id} mangler på disk: ${sti} (${feil.code || feil.message})`);
            res.set('Cache-Control', 'no-store');
            visFeil(res, 404, 'feilside.fil');
        }
    });
});

/** Din egen lesetoneart. Samme lagring som fra møtets Notestativ. */
router.post('/:sangId/min-toneart', async (req, res) => {
    const bruker = res.locals.session.user;
    if (!bruker || !sjekkCsrf(req)) return res.status(403).json({ ok: false });

    const sang = await sangerRepo.finn(req.tenant.id, req.params.sangId);
    if (!sang) return res.status(404).json({ ok: false });

    const toneart = (req.body.toneart || '').trim();
    if (toneart) await egenToneartRepo.sett(req.tenant.id, bruker.id, sang.id, toneart);
    else await egenToneartRepo.slett(req.tenant.id, bruker.id, sang.id);
    // Tonearten MÅ med i svaret: klienten leser `data.toneart` for å vite om
    // knappen nå betyr «husk» eller «fjern». Uten den så knappen ut til å
    // ikke gjøre noe, selv om lagringen gikk fint.
    res.json({ ok: true, toneart });
});

module.exports = router;
