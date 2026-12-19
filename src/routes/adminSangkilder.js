/**
 * «Hent sanger fra sangbibliotek» (v1.105): menigheten velger sanger fra den felles katalogen (src/sangkilder/) og får dem
 * inn i Sangbiblioteket. Montert på /admin-sanger/hent før adminSanger.js. Admin og ansatt, modulen Sanger. Stengt i
 * demoene (DEMO_SPERRET) og når ingen kilde er på (SANGKILDER_AV), da finnes siden ikke.
 */
const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverAnsattEllerHoyere } = require('../middleware/tenant');
const { visFeil } = require('../feilside');
const { formaterDato } = require('../helpers');
const kilder = require('../sangkilder');
const katalogRepo = require('../repos/sangkatalog');
const importer = require('../sangkilder/importer');
const { tittelNokkel } = require('../sangkilder/felles');

const router = lagRouter();
router.use(kreverAnsattEllerHoyere);
router.use((req, res, next) => (kilder.aktive().length ? next() : visFeil(res, 404)));

const BASE = (req) => `${req.tenant.basePath}/admin-sanger/hent`;

/** Notatet en sang får når den legges inn (eller ikke har noe notat): låtskriver, opphavsrett, album og lenken. */
function notatFor(t) {
    return (sang) => [
        sang.laatskriver && t('sangkilde.notatLaatskriver', { navn: sang.laatskriver }),
        sang.opphavsrett && t('sangkilde.notatOpphavsrett', { navn: sang.opphavsrett }),
        sang.album && t('sangkilde.notatAlbum', { navn: sang.aar ? `${sang.album} (${sang.aar})` : sang.album }),
        sang.lenke && t('sangkilde.notatKilde', { lenke: sang.lenke }),
    ].filter(Boolean).join('\n');
}

const tall = (v) => (/^\d{1,4}$/.test(String(v || '')) ? Number(v) : 0);

router.get('/', async (req, res) => {
    const aktive = kilder.aktive();
    const kilde = kilder.finn(req.query.kilde) || aktive[0];
    const [liste, status, bibliotek] = await Promise.all([
        katalogRepo.hentListe(kilde.navn), katalogRepo.status(kilde.navn), importer.hentBiblioteket(req.tenant.id)]);

    const temaer = [...new Set(liste.flatMap((s) => s.tema))].sort((a, b) => a.localeCompare(b, 'nb'));
    const sok = String(req.query.sok || '').trim().slice(0, 100);
    const valgtTema = temaer.includes(req.query.tema) ? req.query.tema : '';
    const sokNokkel = tittelNokkel(sok);
    const valgte = liste.filter((s) => (!valgtTema || s.tema.includes(valgtTema))
        && (!sokNokkel || tittelNokkel(`${s.tittel} ${s.artist}`).includes(sokNokkel)));

    res.render('adminSangkilder', {
        kilde: { navn: kilde.navn, visningsnavn: kilde.visningsnavn, nettsted: kilde.nettsted },
        kilder: aktive.map((k) => ({ navn: k.navn, visningsnavn: k.visningsnavn })),
        planer: importer.planlegg(valgte, bibliotek, notatFor(res.locals.t)),
        // Hele katalogen, ikke bare det søket viser: knappen fyller ut alle sangene menigheten har.
        kanFyllesUt: importer.planleggUtfylling(liste, bibliotek, notatFor(res.locals.t)).planer.length,
        antallIKatalogen: liste.length,
        temaer,
        sok,
        valgtTema,
        // «YYYY-MM-DD HH:MM:SS» fra databasen (dateStrings); formaterDato vil ha datoen alene.
        sistSjekket: status.sistSjekket ? String(status.sistSjekket).slice(0, 10) : null,
        resultat: req.query.ny !== undefined || req.query.fylt === '1' ? {
            fylt: req.query.fylt === '1', ny: tall(req.query.ny), akkorder: tall(req.query.akkorder), felt: tall(req.query.felt), hoppet: tall(req.query.hoppet),
        } : null,
        ingenValgt: req.query.ingen === '1',
        opptatt: req.query.opptatt === '1',
        formaterDato,
        csrf: sikreCsrf(req),
        aktivFane: 'sanger',
    });
});

router.post('/', async (req, res) => {
    const kilde = kilder.finn(req.body.kilde);
    if (!sjekkCsrf(req) || !kilde) return res.redirect(BASE(req));
    // Søket og temaet står etterpå, så man kan fortsette der man var.
    const filter = ['sok', 'tema'].map((k) => (req.body[k] ? `&${k}=${encodeURIComponent(String(req.body[k]).slice(0, 100))}` : '')).join('');
    const tilbake = `${BASE(req)}?kilde=${encodeURIComponent(kilde.navn)}${filter}`;

    const valgt = [].concat(req.body.valgt || []);
    const sanger = await katalogRepo.hentForIder(kilde.navn, valgt);
    if (!sanger.length) return res.redirect(`${tilbake}&ingen=1`);

    const bruker = res.locals.session.user;
    const resultat = await importer.utfor(req.tenant.id, sanger, { notatFor: notatFor(res.locals.t), brukerId: bruker.id });
    if (!resultat) return res.redirect(`${tilbake}&opptatt=1`);

    const endret = resultat.akkorder + resultat.felt;
    if (resultat.ny + endret > 0) {
        await aktivitet.logg(req, res, 'sang.importert', { kilde: kilde.visningsnavn, ny: resultat.ny, endret });
    }
    res.redirect(`${tilbake}&ny=${resultat.ny}&akkorder=${resultat.akkorder}&felt=${resultat.felt}&hoppet=${resultat.har + resultat.tvetydig}`);
});

/**
 * «Fyll ut sangene vi har»: sangene menigheten har fra før, får det som mangler fra hele katalogen. Ingen nye sanger.
 * Søket og temaet står etterpå, som ved importen.
 */
router.post('/fyll-ut', async (req, res) => {
    const kilde = kilder.finn(req.body.kilde);
    if (!sjekkCsrf(req) || !kilde) return res.redirect(BASE(req));
    const filter = ['sok', 'tema'].map((k) => (req.body[k] ? `&${k}=${encodeURIComponent(String(req.body[k]).slice(0, 100))}` : '')).join('');
    const tilbake = `${BASE(req)}?kilde=${encodeURIComponent(kilde.navn)}${filter}`;

    const resultat = await importer.fyllUt(req.tenant.id, await katalogRepo.hentAlle(kilde.navn), { notatFor: notatFor(res.locals.t) });
    if (!resultat) return res.redirect(`${tilbake}&opptatt=1`);

    const endret = resultat.akkorder + resultat.felt;
    if (endret > 0) await aktivitet.logg(req, res, 'sang.importert', { kilde: kilde.visningsnavn, ny: 0, endret });
    res.redirect(`${tilbake}&fylt=1&akkorder=${resultat.akkorder}&felt=${resultat.felt}&hoppet=${resultat.tvetydig}`);
});

module.exports = router;
