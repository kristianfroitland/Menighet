const { lagRouter } = require('../ruter');
const router = lagRouter();

const sokRepo = require('../repos/sok');
const planUtkast = require('../planUtkast');
const { kreverInnlogget } = require('../middleware/tenant');
const { tolkSok, markerTreff, utdrag, inneholderOrd } = require('../sok');
const { formaterDato, iDag } = require('../helpers');
const { harModul } = require('../moduler');

router.use(kreverInnlogget);

const GRENSE = 30;

/**
 * Søk i møter, personer og sanger (src/sok.js, src/repos/sok.js). Åpent for
 * alle innloggede — det søkes bare i det de uansett kan se, og lenkene går
 * dit rollen får gå (sjekket av test-crawl).
 */
router.get('/', async (req, res) => {
    const q = String(req.query.q || '').slice(0, 200);
    const tolket = tolkSok(q, res.locals.t.sprak);
    const idag = iDag();
    const T = req.tenant.id;
    // Bare det organisasjonen har (v1.63): ingen møter uten møtemoduler, ingen sanger uten
    // Sanger, og verken vakter eller møteplan i treffene uten Bemanning/Kjøreplan.
    const har = (m) => harModul(req.tenant, m);
    // Kjøreplaner som er utkast (v1.82), bare for møteredigerere.
    const medUtkast = planUtkast.kanSeUtkast(...planUtkast.leser(res));
    const [kommende, tidligere, personer, sanger] = await Promise.all([
        har('moter') ? sokRepo.moter(T, tolket, { idag, retning: 'kommende', grense: GRENSE, medUtkast }) : [],
        har('moter') ? sokRepo.moter(T, tolket, { idag, retning: 'tidligere', grense: GRENSE, medUtkast }) : [],
        sokRepo.personer(T, tolket.ord, { idag, grense: GRENSE }),
        har('sanger') ? sokRepo.sanger(T, tolket.ord, { idag, grense: GRENSE, medUtkast }) : [],
    ]);
    if (!har('bemanning')) for (const p of personer) p.vakter = [];

    // Hvor traff det? Tittelen vises uansett; resten bare når ordet står der.
    for (const m of [...kommende, ...tidligere]) {
        m.treff = [];
        if (inneholderOrd(m.notat, tolket.ord)) m.treff.push({ felt: 'beskrivelse', tekst: utdrag(m.notat, tolket.ord) });
        const punkter = har('kjoreplan') ? m.punkter.filter((p) => inneholderOrd(p, tolket.ord)) : [];
        if (punkter.length) m.treff.push({ felt: 'moteplan', tekst: punkter.join(' · ') });
        const folk = har('bemanning') ? m.bemanning.filter((b) => inneholderOrd(b, tolket.ord)) : [];
        if (folk.length) m.treff.push({ felt: 'bemanning', tekst: folk.join(' · ') });
    }
    for (const s of sanger) {
        s.iTeksten = !inneholderOrd([s.tittel, s.artist, s.ccli_nummer].join(' '), tolket.ord);
    }

    const rolle = (res.locals.session.user || {}).rolle;
    const avkort = (liste) => ({ rader: liste.slice(0, GRENSE), flere: liste.length > GRENSE });
    res.render('sok', {
        q,
        tolket,
        sokt: tolket.ord.length > 0 || !!tolket.dato,
        kommende: avkort(kommende),
        tidligere: avkort(tidligere),
        personer: avkort(personer),
        sanger: avkort(sanger),
        // Sangbiblioteket er for ansatte; andre får sangens siste møte i stedet.
        // Lovsang (v1.106) har biblioteket også.
        kanSeSangbibliotek: ['admin', 'ansatt'].includes(rolle) || !!res.locals.session.masterAdmin || !!res.locals.harLovsang,
        markerTreff,
        formaterDato,
        aktivFane: 'sok',
    });
});

module.exports = router;
