const fsp = require('fs').promises;
const { lagRouter } = require('../ruter');
const router = lagRouter();

const designRepo = require('../repos/design');
const usersRepo = require('../repos/users');
const designFiler = require('../designFiler');
const { varsleOmDesign } = require('../varsling');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverInnlogget, kreverDesignTilgang } = require('../middleware/tenant');
const { formaterDato, iDag, lagKortDato, lagTidspunkt, lagStorrelse } = require('../helpers');
const { visFeil } = require('../feilside');

/**
 * Designbestillinger (migrering 048).
 *
 * Tilgangen er lagdelt, og hvert lag håndheves på serveren — at en knapp er
 * skjult i malen stenger ikke endepunktet:
 *
 *  1. Innlogget, og merket som bestiller eller designer (kreverDesignTilgang).
 *  2. Kan SE bestillingen: bestilleren eller en designer. Ligger i selve
 *     spørringen (designRepo.finnForBruker), og et nei gir samme 404 som en
 *     bestilling som ikke finnes — ingen skal kunne bekrefte at en fremmed
 *     bestilling eksisterer.
 *  3. Kan GJØRE handlingen: designRepo.hva(), som malene også bruker.
 */

router.use(kreverInnlogget);
router.use(kreverDesignTilgang);

// Formateringshjelperne malene bruker. Satt her, etter kreverInnlogget, fordi
// de trenger oversetteren for DENNE brukerens språk.
router.use((req, res, next) => {
    res.locals.formaterDato = formaterDato;
    res.locals.kortDato = lagKortDato(res.locals.t);
    res.locals.tidspunkt = lagTidspunkt(res.locals.t);
    res.locals.storrelse = lagStorrelse(res.locals.t);
    next();
});

const BASE = (req) => `${req.tenant.basePath}/design`;

/**
 * Brukeren slik repoet vil ha den: id fra sesjonen, men designerstatus fra
 * databasen (res.locals.designTilgang, satt av middlewaren) — aldri fra kaken.
 */
function bruker(res) {
    const u = res.locals.session.user;
    return { id: u.id, navn: u.navn, erDesigner: res.locals.designTilgang.erDesigner };
}

function ikkeFunnet(res) {
    return visFeil(res, 404, 'feilside.bestilling');
}

function forbudt(res) {
    return visFeil(res, 403, 'feilside.ingenTilgangHandling');
}

/**
 * Avviser en handling brukeren kan SE bestillingen for, men ikke får gjøre nå.
 * To ting ser like ut men er forskjellige:
 *
 *  - «du har aldri lov til dette» (feil rolle) er en 403.
 *  - «du har lov, men bestillingen har endret status siden siden ble lastet» er
 *    ikke en feil brukeren har gjort: et dobbeltklikk, eller en annen designer
 *    som var raskere. Da går de tilbake til bestillingen med en forklaring.
 *    En rå tekstside ville fått en vellykket handling til å se ut som en feil.
 *
 * Skillet avgjøres ved å spørre regelfunksjonen selv om handlingen er tillatt
 * under NOEN status — ikke en egen kopi av reglene her.
 */
function avvis(res, bestilling, bruker, krever, tilbake) {
    const tillattVedAnnenStatus = designRepo.STATUSER.some(
        (status) => designRepo.hva({ ...bestilling, status }, bruker)[krever]);
    return tillattVedAnnenStatus ? res.redirect(`${tilbake}?feil=status`) : forbudt(res);
}

/** Henter bestillingen brukeren får se, pluss det de har lov til å gjøre med den. */
async function hentBestilling(req, res) {
    const b = bruker(res);
    const bestilling = await designRepo.finnForBruker(req.tenant.id, req.params.id, b);
    if (!bestilling) return null;
    return { b, bestilling, rett: designRepo.hva(bestilling, b) };
}

/**
 * Wrapper for handlere som tar imot filer. Opplastede filer ligger først i en
 * midlertidig mappe og flyttes bare på plass når ALLE sjekkene har gått
 * gjennom; det som er igjen etterpå — fordi en sjekk feilet, CSRF-tokenet var
 * ugyldig eller handleren kastet — ryddes bort her, uansett utfall.
 */
function medOpprydding(handler) {
    return async function (req, res, next) {
        try {
            await handler(req, res, next);
        } finally {
            await designFiler.ryddTmp(req.files);
        }
    };
}

/**
 * Sjekker de opplastede filene UTEN å lagre noe. Returnerer de som kan godtas,
 * og den første feilkoden hvis noe ble avvist — en fil med feil hindrer ikke de
 * andre. Delt fra lagringen fordi levering må vite om det finnes noe å levere
 * FØR statusen flyttes; ellers kunne en bestilling bli «levert» uten en eneste
 * fil fordi alle feilet sjekken.
 */
async function godkjennFiler(req) {
    const gode = [];
    let feil = req.opplastingsfeil || (req.avvisteFiler && req.avvisteFiler.length > 0 ? 'type' : '');
    for (const fil of req.files || []) {
        let avvist;
        try {
            avvist = await designFiler.sjekkFil(fil);
        } catch (lesefeil) {
            // Filen ligger ikke der lenger (opplastingen ble avbrutt underveis). Det er
            // en mislykket opplasting brukeren kan prøve på nytt, ikke en serverfeil.
            if (lesefeil.code !== 'ENOENT') throw lesefeil;
            avvist = 'opplasting';
        }
        if (avvist) feil = feil || avvist;
        else gode.push(fil);
    }
    return { gode, feil };
}

/** Flytter de godkjente filene på plass og registrerer dem. */
async function lagreGodkjente(req, gode, bestillingId, rolle, userId) {
    for (const fil of gode) {
        const lagretFilnavn = await designFiler.lagreFil(req.tenant.id, bestillingId, fil);
        try {
            await designRepo.leggTilFil(req.tenant.id, {
                bestillingId,
                rolle,
                opprinneligNavn: designFiler.visningsnavn(fil.originalname),
                lagretFilnavn,
                mimetype: designFiler.kanoniskMimetype(designFiler.tilFilendelse(fil.originalname)),
                storrelseBytes: fil.size,
                lastetOppAv: userId,
            });
        } catch (dbFeil) {
            // Filen er flyttet på plass, men raden ble ikke lagret. Uten
            // opprydding blir den liggende uten at noen vet om den.
            await designFiler.slettFraDisk(req.tenant.id, bestillingId, lagretFilnavn).catch(() => {});
            throw dbFeil;
        }
    }
}

/** Feilkoden som ?filfeil= på siden forklarer, eller tom streng. */
function filfeilParam(feil) {
    return feil ? `&filfeil=${encodeURIComponent(feil)}` : '';
}

async function designere(req) {
    return usersRepo.hentDesignere(req.tenant.id);
}

/**
 * Hvem som skal varsles når `rett`-brukeren gjør noe: den andre parten.
 * Bestilleren skriver til designerne, en designer til bestilleren. Er
 * personen begge deler, varsles begge sider — og varslet til dem selv droppes
 * av varslerRepo.opprett().
 */
async function motparter(req, bestilling, rett) {
    const til = [];
    if (rett.erBestiller) til.push(...await designere(req));
    if (rett.erDesigner) til.push(bestilling.bestilt_av);
    return til;
}

// ---------- Liste ----------

router.get('/', async (req, res) => {
    const alle = req.query.alle === '1';
    const liste = await designRepo.hentListe(req.tenant.id, bruker(res), { alle });
    res.render('designListe', {
        apne: liste.apne,
        ferdige: liste.ferdige,
        harFlere: liste.harFlere,
        alle,
        slettet: req.query.slettet === '1',
        tilgang: res.locals.designTilgang,
        idag: iDag(),
        csrf: sikreCsrf(req),
        aktivFane: 'design',
    });
});

// ---------- Ny bestilling ----------

router.get('/ny', async (req, res) => {
    if (!res.locals.designTilgang.kanBestille) return forbudt(res);
    const moter = await designRepo.hentMoteValg(req.tenant.id, req.query.mote);
    res.render('designNy', {
        moter,
        valgtMote: moter.find((m) => String(m.id) === String(req.query.mote)) || null,
        typer: designRepo.TYPER,
        tittelFeil: req.query.feil === 'tittel',
        maksMb: designFiler.MAKS_MB,
        maksFiler: designFiler.MAKS_FILER,
        tillatteEndelser: designFiler.TILLATTE_ENDELSER,
        csrf: sikreCsrf(req),
        aktivFane: 'design',
    });
});

router.post('/ny', designFiler.tarImotFiler, medOpprydding(async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(BASE(req));
    if (!res.locals.designTilgang.kanBestille) return forbudt(res);

    const b = bruker(res);
    const id = await designRepo.opprett(req.tenant.id, {
        bestiltAv: b.id,
        meetingId: req.body.meetingId,
        type: req.body.type,
        tittel: req.body.tittel,
        beskrivelse: req.body.beskrivelse,
        frist: req.body.frist,
    });
    if (!id) {
        const mote = req.body.meetingId ? `&mote=${encodeURIComponent(req.body.meetingId)}` : '';
        return res.redirect(`${BASE(req)}/ny?feil=tittel${mote}`);
    }

    // Filene hører til bestillingen, og bestillingen finnes nå. Går en fil galt
    // (for stor, feil type), er bestillingen fortsatt lagret — bestilleren får
    // beskjed på siden i stedet for å miste alt de skrev.
    const { gode, feil } = await godkjennFiler(req);
    await lagreGodkjente(req, gode, id, 'referanse', b.id);

    const bestilling = await designRepo.finnForBruker(req.tenant.id, id, b);
    await varsleOmDesign(req.tenant, bestilling, 'ny', b.id, b.navn, '', await designere(req));
    res.redirect(`${BASE(req)}/${id}?ny=1${filfeilParam(feil)}`);
}));

// ---------- Én bestilling ----------

router.get('/:id', async (req, res) => {
    const funnet = await hentBestilling(req, res);
    if (!funnet) return ikkeFunnet(res);
    const { b, bestilling, rett } = funnet;

    const [trad, filer, moter] = await Promise.all([
        designRepo.hentTrad(req.tenant.id, bestilling.id),
        designRepo.hentFiler(req.tenant.id, bestilling.id),
        rett.kanRedigere ? designRepo.hentMoteValg(req.tenant.id, bestilling.meeting_id) : [],
    ]);

    res.render('designVis', {
        bestilling,
        rett,
        trad,
        referanser: filer.filter((f) => f.rolle === 'referanse'),
        leveranser: filer.filter((f) => f.rolle === 'levert'),
        kanSletteFil: (fil) => designRepo.kanSletteFil(fil, bestilling, b),
        moter,
        typer: designRepo.TYPER,
        melding: {
            ny: req.query.ny === '1',
            lagret: req.query.lagret === '1',
            levert: req.query.levert === '1',
            feil: ['status', 'tekst', 'tom', 'tittel'].includes(req.query.feil) ? req.query.feil : '',
            filfeil: ['stor', 'type', 'innhold', 'antall', 'opplasting'].includes(req.query.filfeil)
                ? req.query.filfeil : '',
        },
        maksMb: designFiler.MAKS_MB,
        maksFiler: designFiler.MAKS_FILER,
        tillatteEndelser: designFiler.TILLATTE_ENDELSER,
        erBilde: (fil) => designFiler.erBilde(designFiler.tilFilendelse(fil.lagret_filnavn)),
        idag: iDag(),
        csrf: sikreCsrf(req),
        aktivFane: 'design',
    });
});

router.post('/:id/rediger', async (req, res) => {
    const funnet = await hentBestilling(req, res);
    if (!funnet) return ikkeFunnet(res);
    const tilbake = `${BASE(req)}/${funnet.bestilling.id}`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    if (!funnet.rett.kanRedigere) return avvis(res, funnet.bestilling, funnet.b, 'kanRedigere', tilbake);

    const ok = await designRepo.oppdater(req.tenant.id, funnet.bestilling.id, {
        meetingId: req.body.meetingId,
        type: req.body.type,
        tittel: req.body.tittel,
        beskrivelse: req.body.beskrivelse,
        frist: req.body.frist,
    });
    // false betyr enten manglende tittel eller at bestillingen ble levert eller
    // avbrutt mens skjemaet sto åpent — begge deler forklares på siden.
    res.redirect(`${tilbake}?${ok ? 'lagret=1' : 'feil=tittel'}`);
});

router.post('/:id/kommentar', async (req, res) => {
    const funnet = await hentBestilling(req, res);
    if (!funnet) return ikkeFunnet(res);
    const { b, bestilling, rett } = funnet;
    const tilbake = `${BASE(req)}/${bestilling.id}`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    if (!rett.kanKommentere) return forbudt(res);

    const tekst = String(req.body.tekst || '').trim();
    if (!tekst) return res.redirect(`${tilbake}?feil=tekst#trad`);
    await designRepo.leggTilKommentar(req.tenant.id, bestilling.id, b.id, tekst, null);

    await varsleOmDesign(req.tenant, bestilling, 'kommentar', b.id, b.navn, tekst, await motparter(req, bestilling, rett));
    res.redirect(`${tilbake}#trad`);
});

/** Bestilleren legger ved mer referansemateriale mens bestillingen er åpen. */
router.post('/:id/filer', designFiler.tarImotFiler, medOpprydding(async (req, res) => {
    const funnet = await hentBestilling(req, res);
    if (!funnet) return ikkeFunnet(res);
    const { b, bestilling, rett } = funnet;
    const tilbake = `${BASE(req)}/${bestilling.id}`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    if (!rett.kanLeggeVedFiler) return avvis(res, bestilling, b, 'kanLeggeVedFiler', tilbake);

    const { gode, feil } = await godkjennFiler(req);
    await lagreGodkjente(req, gode, bestilling.id, 'referanse', b.id);
    res.redirect(`${tilbake}?lagret=1${filfeilParam(feil)}`);
}));

/**
 * Designeren leverer: filer, en melding, eller begge. Lever-skjemaet står også
 * åpent på en allerede levert bestilling, slik at en glemt fil kan legges til i
 * ettertid uten å måtte åpne den på nytt.
 */
router.post('/:id/lever', designFiler.tarImotFiler, medOpprydding(async (req, res) => {
    const funnet = await hentBestilling(req, res);
    if (!funnet) return ikkeFunnet(res);
    const { b, bestilling, rett } = funnet;
    const tilbake = `${BASE(req)}/${bestilling.id}`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    if (!rett.kanLevere) return avvis(res, bestilling, b, 'kanLevere', tilbake);

    const melding = String(req.body.tekst || '').trim();
    const { gode, feil } = await godkjennFiler(req);
    if (gode.length === 0 && !melding) {
        // Ingenting å levere. Feilet filene, sier feilkoden hvorfor; ellers var
        // skjemaet bare tomt.
        return res.redirect(`${tilbake}?${feil ? 'filfeil=' + encodeURIComponent(feil) : 'feil=tom'}`);
    }

    // Statusen flyttes FØR filene lagres, og bare hvis den fortsatt er åpen:
    // avbrøt bestilleren i mellomtiden, skal ikke leveransen stille overstyre
    // det. En bestilling som allerede er levert beholder statusen sin.
    if (bestilling.status !== 'levert') {
        const flyttet = await designRepo.settStatus(req.tenant.id, bestilling.id, ['ny', 'pagar'], 'levert');
        if (!flyttet) return res.redirect(`${tilbake}?feil=status`);
    }

    await lagreGodkjente(req, gode, bestilling.id, 'levert', b.id);
    await designRepo.leggTilKommentar(req.tenant.id, bestilling.id, b.id, melding, 'levert');
    await varsleOmDesign(req.tenant, bestilling, 'levert', b.id, b.navn, melding, [bestilling.bestilt_av]);
    res.redirect(`${tilbake}?levert=1${filfeilParam(feil)}`);
}));

/**
 * Statusendringene som ikke leverer filer. Hver handling kan bare gjøres fra
 * bestemte statuser, og det sjekkes i selve UPDATE-en: trykker to samtidig,
 * vinner én og den andre får beskjed om at bestillingen allerede har endret seg.
 */
const HANDLINGER = {
    start:   { fra: ['ny'],            til: 'pagar',   hendelse: 'start',   krever: 'kanStarte' },
    avbryt:  { fra: ['ny', 'pagar'],   til: 'avbrutt', hendelse: 'avbrutt', krever: 'kanAvbryte' },
    apne:    { fra: ['avbrutt'],       til: 'ny',      hendelse: 'apnet',   krever: 'kanApneIgjen' },
    endring: { fra: ['levert'],        til: 'pagar',   hendelse: 'endring', krever: 'kanBeOmEndring' },
};

router.post('/:id/status', async (req, res) => {
    const funnet = await hentBestilling(req, res);
    if (!funnet) return ikkeFunnet(res);
    const { b, bestilling, rett } = funnet;
    const tilbake = `${BASE(req)}/${bestilling.id}`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    const handling = Object.prototype.hasOwnProperty.call(HANDLINGER, req.body.handling)
        ? HANDLINGER[req.body.handling] : null;
    if (!handling) return res.redirect(tilbake);
    if (!rett[handling.krever]) return avvis(res, bestilling, b, handling.krever, tilbake);

    // Å be om endring uten å si hva som skal endres gir designeren ingenting å
    // jobbe med — meldingen er selve poenget.
    const tekst = String(req.body.tekst || '').trim();
    if (req.body.handling === 'endring' && !tekst) return res.redirect(`${tilbake}?feil=tekst#endring`);

    const flyttet = await designRepo.settStatus(req.tenant.id, bestilling.id, handling.fra, handling.til);
    if (!flyttet) return res.redirect(`${tilbake}?feil=status`);

    await designRepo.leggTilKommentar(req.tenant.id, bestilling.id, b.id, tekst, handling.hendelse);

    // Hvem som skal vite det: den andre parten. Når designeren tar oppdraget,
    // skal også de andre designerne se det, ellers gjør to det samme.
    const til = handling.hendelse === 'start'
        ? [bestilling.bestilt_av, ...await designere(req)]
        : await motparter(req, bestilling, rett);
    await varsleOmDesign(req.tenant, bestilling, handling.hendelse, b.id, b.navn, tekst, til);
    res.redirect(tilbake);
});

// ---------- Filer ----------

router.get('/:id/fil/:filId', async (req, res) => {
    const funnet = await hentBestilling(req, res);
    if (!funnet) return ikkeFunnet(res);
    const fil = await designRepo.finnFil(req.tenant.id, funnet.bestilling.id, req.params.filId);
    if (!fil) return visFeil(res, 404, 'feilside.fil');

    // Endelsen er validert mot en hvitliste da filen ble lastet opp, og det
    // lagrede navnet er tilfeldig — det er ikke brukerstyrt tekst.
    const ext = designFiler.tilFilendelse(fil.lagret_filnavn);
    const innebygd = designFiler.visesInnebygd(ext) && req.query.last !== '1';
    const sti = designFiler.stiTil(req.tenant.id, funnet.bestilling.id, fil.lagret_filnavn);

    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'private, max-age=3600');
    // Alt som ikke er bilde eller PDF lastes ned, og får i tillegg en sandkasse:
    // skulle en fil likevel bli åpnet, kan den ikke kjøre skript i appens
    // opprinnelse. (Ikke på PDF: sandkassen stenger nettleserens PDF-visning.)
    if (!innebygd) res.set('Content-Security-Policy', "sandbox; default-src 'none'");
    res.type(designFiler.kanoniskMimetype(ext));
    res.set('Content-Disposition', designFiler.innholdsDisposisjon(innebygd, fil.opprinnelig_navn));
    res.sendFile(sti, (feil) => {
        if (feil && !res.headersSent) {
            console.error(`Designfil ${fil.id} mangler på disk: ${sti} (${feil.code || feil.message})`);
            res.set('Cache-Control', 'no-store');
            visFeil(res, 404, 'feilside.fil');
        }
    });
});

router.post('/:id/fil/:filId/slett', async (req, res) => {
    const funnet = await hentBestilling(req, res);
    if (!funnet) return ikkeFunnet(res);
    const { b, bestilling } = funnet;
    const tilbake = `${BASE(req)}/${bestilling.id}`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);

    const fil = await designRepo.finnFil(req.tenant.id, bestilling.id, req.params.filId);
    if (!fil) return res.redirect(tilbake);
    if (!designRepo.kanSletteFil(fil, bestilling, b)) {
        // Samme skille som i avvis(): fjernet noen tilgangen, eller ble bestillingen bare levert i mellomtiden?
        const tillattVedAnnenStatus = designRepo.STATUSER.some(
            (status) => designRepo.kanSletteFil(fil, { ...bestilling, status }, b));
        return tillattVedAnnenStatus ? res.redirect(`${tilbake}?feil=status`) : forbudt(res);
    }

    // Raden først: går diskoppryddingen galt, blir det en fil uten rad (ufarlig,
    // og funnet av scripts/sjekk-vedlegg.js) — ikke en rad uten fil, som viser
    // en knapp til en 404.
    await designRepo.slettFil(req.tenant.id, bestilling.id, fil.id);
    await designFiler.slettFraDisk(req.tenant.id, bestilling.id, fil.lagret_filnavn);
    res.redirect(tilbake);
});

// ---------- Sletting ----------

router.post('/:id/slett', async (req, res) => {
    const funnet = await hentBestilling(req, res);
    if (!funnet) return ikkeFunnet(res);
    if (!sjekkCsrf(req)) return res.redirect(`${BASE(req)}/${funnet.bestilling.id}`);
    if (!funnet.rett.kanSlette) return forbudt(res);

    const filer = await designRepo.slett(req.tenant.id, funnet.bestilling.id);
    for (const fil of filer) {
        await designFiler.slettFraDisk(req.tenant.id, funnet.bestilling.id, fil.lagret_filnavn);
    }
    // Mappen er tom nå. rmdir feiler (og det er greit) hvis noe likevel ligger igjen.
    await fsp.rmdir(designFiler.mappeFor(req.tenant.id, funnet.bestilling.id)).catch(() => {});
    res.redirect(`${BASE(req)}?slettet=1`);
});

module.exports = router;
