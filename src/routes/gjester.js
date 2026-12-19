/**
 * «Legg til som gjest» (v1.109): en person uten konto og uten e-post, rett fra bemanningsvelgerne (møtets redigering,
 * matrisen og søndagsskolen). Gjesten huskes under Personer, der admin kan endre navnet, slette den eller invitere den.
 *
 * Svarer JSON til skriptet i velgeren: { ok: true, id, navn, ny }, eller { ok: false, feil: 'csrf' | 'navn' }. Finnes det
 * en gjest med samme navn, gis den (`ny: false`), så et dobbeltklikk aldri gir to (`usersRepo.opprettGjest`).
 *
 * Den som kan sette bemanningen et av disse stedene, kan legge til en gjest. Montert bak modulene Bemanning eller
 * Søndagsskole i server.js.
 */
const { lagRouter } = require('../ruter');
const router = lagRouter({ mergeParams: true });

const usersRepo = require('../repos/users');
const aktivitet = require('../aktivitet');
const { sjekkCsrf } = require('../auth');
const { kreverRolle } = require('../middleware/tenant');

router.use(kreverRolle(['admin', 'ansatt', 'moteleder', 'sondagsskoleleder']));

router.post('/', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ ok: false, feil: 'csrf' });
    const navn = typeof req.body.navn === 'string' ? req.body.navn : '';
    const gjest = await usersRepo.opprettGjest(req.tenant.id, navn);
    if (!gjest) return res.status(400).json({ ok: false, feil: 'navn' });
    const rad = await usersRepo.finn(req.tenant.id, gjest.id);
    if (gjest.ny) await aktivitet.logg(req, res, 'gjest.lagtTil', { navn: rad.navn });
    res.json({ ok: true, id: gjest.id, navn: rad.navn, ny: gjest.ny });
});

module.exports = router;
