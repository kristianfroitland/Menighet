/**
 * Siden for en bolk (v1.106, «Velg sanger»): `/mote/:id/bolk/:bolkId`. Den som har tilgangen Lovsang, fyller en bolk merket
 * «Lovsang kan fylle denne» med sanger og punkter, på alle møter. Admin, ansatt og møteleder kan bruke siden for alle bolker.
 *
 * Bare INNHOLDET i bolken: aldri bolkens navn, tid eller merking, aldri noe utenfor, ingen roller eller vedlegg, og ingen
 * bolk i bolken. Hvem som får, står ÉN plass (`bolker.kanEndre`), og Lovsang er lest fra databasen ved hver forespørsel
 * (`req.harLovsang`, satt av revaliderBruker), så en tilgang admin tar bort, virker med én gang.
 *
 * Montert i server.js FØR mote.js, som slipper inn bare møteredigerere.
 */
const { lagRouter } = require('../ruter');
const router = lagRouter();

const meetingsRepo = require('../repos/meetings');
const staffingRolesRepo = require('../repos/staffingRoles');
const usersRepo = require('../repos/users');
const vedleggRepo = require('../repos/kjoreplanVedlegg');
const arrRepo = require('../repos/arrangementer');
const bolker = require('../bolker');
const aktivitet = require('../aktivitet');
const varsling = require('../varsling');
const { kringkastOppdatering } = require('../ws');
const { kreverInnlogget, kreverModul } = require('../middleware/tenant');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { punktTider, formaterDato, kjoreplanTypeNavn, tilId } = require('../helpers');
const { visFeil } = require('../feilside');
const { lesSangId, lesArrangementId, lesPunktFelter, slettMedFiler } = require('../punktSkjema');

// Innlogget, og modulene: Kjøreplan og Sanger (siden er for å velge sanger).
router.use('/:id/bolk/:bolkId', kreverInnlogget, kreverModul('kjoreplan'), kreverModul('sanger'));

const side = (req) => `${req.tenant.basePath}/mote/${req.params.id}/bolk/${req.params.bolkId}`;

/**
 * Møtet i organisasjonen → bolken i møtet → får personen endre den? Gir { mote, bolk, innhold, liste } eller null.
 * `innhold` er punktene i bolken (uten bolken selv), `liste` hele lista bolken står i (møtet eller øvelsen).
 */
async function finnBolk(req, res) {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return null;
    const alle = meetingsRepo.allePunkter(mote);
    const bolk = alle.find((p) => p.id === Number(req.params.bolkId) && bolker.erBolk(p));
    if (!bolk) return null;
    const bruker = res.locals.session.user;
    if (!bruker || !bolker.kanEndre({ rolle: bruker.rolle, lovsang: !!req.harLovsang }, bolk)) return null;
    const liste = bolk.erOvelse ? (mote.ovelse ? mote.ovelse.punkter : []) : mote.kjoreplan;
    return { mote, bolk, liste, innhold: bolker.medInnhold(alle, bolk.id).filter((p) => p.id !== bolk.id) };
}

/** Et punkt i bolken, fra skjemaet. Aldri bolken selv eller noe utenfor. */
function punktIBolken(req, innhold) {
    const id = tilId(req.body.punktId);
    return innhold.find((p) => p.id === id) || null;
}

/** Det samme som kjøreplanens skjemaer etter en endring: aktivitetsloggen, @omtaler (ikke i et utkast) og live. */
async function etterEndring(req, res, { mote, bolk }, omtale) {
    await aktivitet.logg(req, res, 'plan.bolkFylt', { mote: aktivitet.moteVerdi(mote), bolk: bolk.tittel, erOvelse: bolk.erOvelse });
    if (omtale) {
        await varsling.varsleOmOmtaler(req.tenant, mote, res.locals.session.user.id, {
            nyTekst: omtale.nyTekst,
            gammelTekst: omtale.gammelTekst,
            personer: await usersRepo.hentAlle(req.tenant.id),
            hvor: { punkt: omtale.punkt },
        });
    }
    await kringkastOppdatering(mote.id);
}

router.get('/:id/bolk/:bolkId', async (req, res) => {
    const funnet = await finnBolk(req, res);
    if (!funnet) return visFeil(res, 404);
    const { mote, bolk, liste, innhold } = funnet;
    const [roller, personer, vedleggPerPunkt, arrPerSang] = await Promise.all([
        staffingRolesRepo.hentForMote(req.tenant.id, mote.id),
        usersRepo.hentAlle(req.tenant.id),
        vedleggRepo.hentForPunkter(req.tenant.id, innhold.map((p) => p.id)),
        arrRepo.hentForSanger(req.tenant.id, innhold.map((p) => p.sangId)),
    ]);
    res.render('moteBolk', {
        mote,
        bolk,
        innhold,
        punkter: liste,
        tider: punktTider(bolk.erOvelse ? mote.ovelse.tid : mote.tid, liste),
        roller,
        personer,
        vedleggPerPunkt,
        arrPerSang,
        // Lenken til hele kjøreplanen: bare for dem som kan redigere den.
        kanRedigereHele: bolker.REDIGERERE.includes(res.locals.session.user.rolle) || !!res.locals.session.masterAdmin,
        csrf: sikreCsrf(req),
        formaterDato,
        kjoreplanTypeNavn,
    });
});

router.post('/:id/bolk/:bolkId/legg-til', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(side(req));
    const funnet = await finnBolk(req, res);
    if (!funnet) return res.redirect(side(req));
    const felter = lesPunktFelter(req);
    // Ingen bolk i bolken, og ingen bolk fra denne siden (en bolk med `bolkId` ville blitt en ny bolk øverst).
    if (!felter.tittel || felter.type === 'bolk') return res.redirect(side(req));
    const sangId = await lesSangId(req);
    const id = await meetingsRepo.leggTilPunkt(req.tenant.id, funnet.mote.id, {
        ...felter,
        sangId,
        arrangementId: await lesArrangementId(req, sangId),
        erOvelse: funnet.bolk.erOvelse,
        bolkId: funnet.bolk.id,
        lovsangFyller: false,
    });
    if (id) await etterEndring(req, res, funnet, { nyTekst: felter.notat, gammelTekst: '', punkt: felter.tittel });
    res.redirect(side(req));
});

router.post('/:id/bolk/:bolkId/oppdater', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(side(req));
    const funnet = await finnBolk(req, res);
    if (!funnet) return res.redirect(side(req));
    const punkt = punktIBolken(req, funnet.innhold);
    const felter = lesPunktFelter(req);
    if (!punkt || !felter.tittel || felter.type === 'bolk') return res.redirect(side(req));
    const sangId = await lesSangId(req);
    // Bolken, «Lovsang kan fylle» og rollene leses ikke herfra: punktet blir i bolken, og resten er planleggerens.
    const for_ = await meetingsRepo.oppdaterPunkt(req.tenant.id, funnet.mote.id, punkt.id, {
        ...felter,
        sangId,
        arrangementId: await lesArrangementId(req, sangId),
        bolkId: undefined,
        lovsangFyller: undefined,
    });
    if (for_ && for_.endret) {
        await etterEndring(req, res, funnet, { nyTekst: felter.notat, gammelTekst: for_.notat || '', punkt: felter.tittel });
    }
    res.redirect(side(req));
});

router.post('/:id/bolk/:bolkId/slett', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(side(req));
    const funnet = await finnBolk(req, res);
    if (!funnet) return res.redirect(side(req));
    const punkt = punktIBolken(req, funnet.innhold);
    // Et punkt i bolken er aldri en bolk, så bare punktets egne filer slettes (src/punktSkjema.js).
    if (punkt && await slettMedFiler(req, funnet.mote, punkt)) await etterEndring(req, res, funnet, null);
    res.redirect(side(req));
});

router.post('/:id/bolk/:bolkId/flytt', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(side(req));
    const funnet = await finnBolk(req, res);
    if (!funnet) return res.redirect(side(req));
    const punkt = punktIBolken(req, funnet.innhold);
    // Et punkt i en bolk flyttes bare blant punktene i den (meetingsRepo.flyttPunkt).
    if (punkt && await meetingsRepo.flyttPunkt(req.tenant.id, funnet.mote.id, punkt.id, req.body.retning || '')) {
        await etterEndring(req, res, funnet, null);
    }
    res.redirect(side(req));
});

/** Dra-og-slipp (JSON, som kjøreplanens). Id-ene må være NØYAKTIG punktene i bolken, ellers endres ingenting. */
router.post('/:id/bolk/:bolkId/sorter', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ ok: false });
    const funnet = await finnBolk(req, res);
    if (!funnet) return res.status(404).json({ ok: false });
    let raa = req.body.rekkefolge || [];
    if (!Array.isArray(raa)) raa = String(raa).split(',');
    const ider = raa.map(tilId);
    const iBolken = new Set(funnet.innhold.map((p) => p.id));
    if (ider.length !== iBolken.size || new Set(ider).size !== ider.length || !ider.every((id) => iBolken.has(id))) {
        return res.status(400).json({ ok: false });
    }
    if (await meetingsRepo.settRekkefolge(req.tenant.id, funnet.mote.id, ider)) await etterEndring(req, res, funnet, null);
    // De nye klokkeslettene for hele lista, som /sorter-punkter.
    const etter = await meetingsRepo.finn(req.tenant.id, funnet.mote.id);
    const liste = meetingsRepo.listeMed(etter, ider);
    res.json({ ok: true, tider: liste && punktTider(liste[0].erOvelse ? etter.ovelse.tid : etter.tid, liste), ider: liste ? liste.map((p) => p.id) : [] });
});

module.exports = router;
