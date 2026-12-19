/**
 * Gjestesiden (v1.109, src/gjestelenke.js): `/t/<menighet>/gjest/<nøkkel>`, UTEN innlogging. Viser møtets kjøreplan slik
 * en gjest skal se den (hvitelisten `gjestelenke.tilSide`, gjennom `planUtkast.forLeser` som for et medlem).
 *
 * - En nøkkel som ikke finnes, hører til en annen organisasjon, er slått av, byttet eller utløpt, gir 410 og en side som
 *   ikke sier hvilket møte den gjaldt.
 * - Feil nøkler teller mot en takstgrense per IP (`MAKS_FEIL` i minuttet), så nøklene ikke kan gjettes; en riktig nøkkel
 *   teller aldri.
 * - Ingen økt skrives, `noindex` og `private, no-store`: siden skal verken huskes av en mellomtjener eller av en søkemotor.
 * - Språket er nettleserens blant de åtte (gjesten har ingen konto); en innlogget person i organisasjonen får sitt eget.
 * - Stengt i demoene (`DEMO_SPERRET`) og uten modulen Kjøreplan (server.js).
 */
const { lagRouter } = require('../ruter');
const router = lagRouter({ mergeParams: true });

const meetingsRepo = require('../repos/meetings');
const gjestelenke = require('../gjestelenke');
const planUtkast = require('../planUtkast');
const { lagOversetter, tilgjengeligeSprak } = require('../i18n');
const { innenfor } = require('../ratelimit');
const { iDag, formaterDato } = require('../helpers');
const { lagGjesteToken } = require('../liveAuth');

const MAKS_FEIL = 60;

/** Nettleserens språk blant appens; «no» og «nn» er norsk. */
function sprakFor(req, res) {
    const bruker = res.locals.session && res.locals.session.user;
    if (bruker && bruker.tenantId === req.tenant.id && bruker.sprak) return bruker.sprak;
    // Norsk først: med «*» (eller ingen) gir acceptsLanguages det første i lista.
    const koder = tilgjengeligeSprak().map((s) => s.kode).filter((k) => k !== 'nb');
    const valgt = req.acceptsLanguages(['nb', 'no', 'nn', ...koder]);
    return valgt === 'no' || valgt === 'nn' ? 'nb' : valgt || 'nb';
}

/**
 * Møtet lenken gjelder, eller null: nøkkelen finnes, hører til DENNE organisasjonen og virker i dag. Feil nøkler teller mot
 * takstgrensen (`forMange` er da sann). Felles for siden og tokenet til live.
 */
async function finnMote(req) {
    const nokkel = req.params.nokkel;
    const treff = gjestelenke.erNokkel(nokkel) ? await meetingsRepo.finnVedGjestNokkel(nokkel) : null;
    const gyldig = !!treff && treff.tenantId === req.tenant.id && gjestelenke.erGyldig(treff.dato, iDag());
    const mote = gyldig ? await meetingsRepo.finn(req.tenant.id, treff.moteId) : null;
    if (mote) return { mote, forMange: false };
    return { mote: null, forMange: !(await innenfor(`gjest:${req.ip}`, MAKS_FEIL, 60000)) };
}

function hoder(res) {
    res.set('X-Robots-Tag', 'noindex');
    res.set('Cache-Control', 'private, no-store');
}

router.get('/:nokkel', async (req, res) => {
    hoder(res);
    const t = lagOversetter(sprakFor(req, res));
    res.locals.t = t;
    res.locals.valgtSprak = t.sprak;

    const { mote, forMange } = await finnMote(req);
    if (!mote) {
        return res.status(forMange ? 429 : 410).render('gjest', { side: null, melding: forMange ? 'forMange' : 'virkerIkke', formaterDato });
    }
    const side = gjestelenke.tilSide(planUtkast.forLeser(mote, 'gjest', false, false), { t });
    res.render('gjest', {
        side,
        melding: null,
        formaterDato,
        tokenUrl: `${req.tenant.basePath}/gjest/${req.params.nokkel}/token`,
        wsUrl: wsAdresse(mote.id, req.params.nokkel, t.sprak),
    });
});

/** Live (v1.109): et token bundet til møtet og lenkens avtrykk, med sidens språk. Siden henter nytt før hvert nytt forsøk. */
router.get('/:nokkel/token', async (req, res) => {
    hoder(res);
    const { mote, forMange } = await finnMote(req);
    if (!mote) return res.status(forMange ? 429 : 410).json({ ok: false });
    res.json({ ok: true, wsUrl: wsAdresse(mote.id, req.params.nokkel, sprakFor(req, res)) });
});

const wsAdresse = (moteId, nokkel, sprak) => `/ws/live?id=${encodeURIComponent(moteId)}&token=${encodeURIComponent(lagGjesteToken(moteId, nokkel, sprak))}`;

module.exports = router;
