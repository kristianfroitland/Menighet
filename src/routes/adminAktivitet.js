const { lagRouter } = require('../ruter');
const router = lagRouter();

const aktivitetRepo = require('../repos/aktivitet');
const { KATEGORIER, handlingerI, lagAktivitetTekst } = require('../aktivitetstekst');
const { kreverAdmin } = require('../middleware/tenant');
const { formaterDato } = require('../helpers');

/**
 * Aktivitetsloggen (v1.54): «hvem slettet møtet?». Bare admin — den viser hva
 * alle andre har gjort. Nyeste først, 50 om gangen med «Vis flere», og et filter
 * per kategori. Teksten lages her, på leserens språk (src/aktivitetstekst.js).
 */
router.use(kreverAdmin);

const STEG = 50;
const MAKS = 1000;

router.get('/', async (req, res) => {
    const t = res.locals.t;
    const kategori = Object.hasOwn(KATEGORIER, req.query.kategori) ? req.query.kategori : null;
    const n = parseInt(req.query.antall, 10);
    const grense = Number.isFinite(n) ? Math.min(Math.max(n, STEG), MAKS) : STEG;
    const { rader, antall } = await aktivitetRepo.hent(req.tenant.id, { grense, handlinger: handlingerI(kategori) });

    const lenke = (felt) => {
        const p = new URLSearchParams();
        const k = 'kategori' in felt ? felt.kategori : kategori;
        if (k) p.set('kategori', k);
        if (felt.antall) p.set('antall', felt.antall);
        const q = p.toString();
        return `${req.tenant.basePath}/admin-aktivitet${q ? '?' + q : ''}`;
    };
    res.render('adminAktivitet', {
        aktivFane: 'aktivitet',
        rader: rader.map((r) => {
            const tid = String(r.opprettet || '');
            return {
                naar: `${formaterDato(tid.slice(0, 10), t)} ${tid.slice(11, 16)}`,
                hvem: r.bruker_navn || t('aktivitet.ukjent'),
                hva: lagAktivitetTekst(r, t),
            };
        }),
        antall,
        filtre: [{ kode: null, tekst: t('aktivitet.alle') }, ...Object.entries(KATEGORIER).map(([kode, nokkel]) => ({ kode, tekst: t(nokkel) }))]
            .map((f) => ({ ...f, url: lenke({ kategori: f.kode }), aktiv: f.kode === kategori })),
        flere: rader.length < antall && grense < MAKS ? lenke({ antall: grense + STEG }) : null,
    });
});

module.exports = router;
