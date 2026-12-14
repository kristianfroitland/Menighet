const { lagRouter } = require('../ruter');
const aktivitet = require('../aktivitet');
const router = lagRouter();

const sangerRepo = require('../repos/sanger');
const vedleggRepo = require('../repos/kjoreplanVedlegg');
const vedlegg = require('../vedlegg');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { kreverSangbibliotek } = require('../middleware/tenant');
const { formaterDato } = require('../helpers');
const { tilCsv } = require('../eksport');
const arrRepo = require('../repos/arrangementer');
const { visFeil } = require('../feilside');
const sangkilder = require('../sangkilder');

// Admin, ansatt og den som har Lovsang (v1.106). Lovsang får se, søke, lage og lagre sanger, arrangementer og filer, men
// ikke arkivere, slette eller se rapporten (`bareAnsatt`). Rollen er alt lest fra databasen av kreverSangbibliotek.
router.use(kreverSangbibliotek);
const kanAdministrere = (res) => ['admin', 'ansatt'].includes(res.locals.session.user.rolle);
const bareAnsatt = (req, res, next) => (kanAdministrere(res) ? next() : visFeil(res, 403));

const BASE = (req) => `${req.tenant.basePath}/admin-sanger`;

function lesSkjema(req) {
    return {
        tittel: req.body.tittel,
        artist: req.body.artist,
        ccliNummer: req.body.ccliNummer,
        standardToneart: req.body.standardToneart,
        standardTempoBpm: req.body.standardTempoBpm,
        standardTaktart: req.body.standardTaktart,
        notat: req.body.notat,
        chordproTekst: req.body.chordproTekst,
    };
}

router.post('/ny', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(BASE(req));
    const data = lesSkjema(req);
    if (!(data.tittel || '').trim()) return res.redirect(`${BASE(req)}?feil=tittel`);

    const id = await sangerRepo.opprett(req.tenant.id, data, res.locals.session.user.id);
    res.redirect(`${BASE(req)}?vis=${id}&lagret=1`);
});

router.post('/:id/lagre', async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(BASE(req));
    const sang = await sangerRepo.finn(req.tenant.id, req.params.id);
    if (!sang) return res.redirect(BASE(req));

    const data = lesSkjema(req);
    if (!(data.tittel || '').trim()) return res.redirect(`${BASE(req)}?vis=${sang.id}&feil=tittel`);

    // Sender skjemaet ikke akkordark-feltet i det hele tatt (f.eks. et
    // framtidig kortskjema), skal den lagrede teksten stå — ikke bli slettet.
    const chordproTekst = req.body.chordproTekst === undefined ? sang.chordpro_tekst : data.chordproTekst;
    await sangerRepo.oppdater(req.tenant.id, sang.id, { ...data, chordproTekst });
    res.redirect(`${BASE(req)}?vis=${sang.id}&lagret=1`);
});

router.post('/:id/arkiver', bareAnsatt, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(BASE(req));
    const sang = await sangerRepo.finn(req.tenant.id, req.params.id);
    if (!sang) return res.redirect(BASE(req));
    await sangerRepo.settArkivert(req.tenant.id, sang.id, !sang.arkivert);
    await aktivitet.logg(req, res, sang.arkivert ? 'sang.hentetFram' : 'sang.arkivert', { tittel: sang.tittel });
    res.redirect(BASE(req));
});

/**
 * Sletter en sang for godt. Kjøreplanpunkter som pekte hit beholdes (FK-en er
 * ON DELETE SET NULL) — historiske møter skal ikke endre seg fordi noen ryddet
 * i biblioteket. Filene på disk må ryddes FØR raden slettes, siden
 * vedleggsradene forsvinner med sangen (ON DELETE CASCADE) og vi da ikke lenger
 * ville visst hvilke filnavn som skulle fjernes.
 */
router.post('/:id/slett', bareAnsatt, async (req, res) => {
    if (!sjekkCsrf(req)) return res.redirect(BASE(req));
    const sang = await sangerRepo.finn(req.tenant.id, req.params.id);
    if (!sang) return res.redirect(BASE(req));

    for (const fil of await vedleggRepo.hentForSang(req.tenant.id, sang.id)) {
        await vedlegg.slettFraDiskForSang(req.tenant.id, sang.id, fil.lagret_filnavn);
    }
    await sangerRepo.slett(req.tenant.id, sang.id);
    await aktivitet.logg(req, res, 'sang.slettet', { tittel: sang.tittel });
    res.redirect(`${BASE(req)}?slettet=1`);
});

// ---------- Arrangementer ----------

function lesArrSkjema(req) {
    return {
        navn: req.body.navn,
        toneart: req.body.toneart,
        tempoBpm: req.body.tempoBpm,
        taktart: req.body.taktart,
        chordproTekst: req.body.chordproTekst,
        sekvens: req.body.sekvens,
    };
}

router.post('/:id/arrangement', async (req, res) => {
    const tilbake = `${BASE(req)}?vis=${req.params.id}`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const sang = await sangerRepo.finn(req.tenant.id, req.params.id);
    if (!sang) return res.redirect(BASE(req));

    const data = lesArrSkjema(req);
    if (!(data.navn || '').trim()) return res.redirect(tilbake);
    await arrRepo.opprett(req.tenant.id, sang.id, data);
    res.redirect(tilbake);
});

router.post('/:id/arrangement/:arrId/lagre', async (req, res) => {
    const tilbake = `${BASE(req)}?vis=${req.params.id}`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const sang = await sangerRepo.finn(req.tenant.id, req.params.id);
    const arr = await arrRepo.finn(req.tenant.id, req.params.arrId);
    // Både tenant- OG sangtilhørighet: et arrangement som hører til en annen
    // sang skal ikke kunne endres herfra.
    if (!sang || !arr || arr.sang_id !== sang.id) return res.redirect(BASE(req));

    await arrRepo.oppdater(req.tenant.id, arr.id, lesArrSkjema(req));
    res.redirect(tilbake);
});

router.post('/:id/arrangement/:arrId/standard', async (req, res) => {
    const tilbake = `${BASE(req)}?vis=${req.params.id}`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const sang = await sangerRepo.finn(req.tenant.id, req.params.id);
    const arr = await arrRepo.finn(req.tenant.id, req.params.arrId);
    if (!sang || !arr || arr.sang_id !== sang.id) return res.redirect(BASE(req));

    await arrRepo.settStandard(req.tenant.id, sang.id, arr.id);
    res.redirect(tilbake);
});

router.post('/:id/arrangement/:arrId/slett', async (req, res) => {
    const tilbake = `${BASE(req)}?vis=${req.params.id}`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const sang = await sangerRepo.finn(req.tenant.id, req.params.id);
    const arr = await arrRepo.finn(req.tenant.id, req.params.arrId);
    if (!sang || !arr || arr.sang_id !== sang.id) return res.redirect(BASE(req));

    // Møtepunkter som pekte hit beholdes (FK er ON DELETE SET NULL) og faller
    // tilbake på sangens eget ark — historiske møter skal ikke bli tomme.
    await arrRepo.slett(req.tenant.id, arr.id);
    res.redirect(tilbake);
});

// ---------- Vedlegg som eies av sangen ----------

router.post('/:id/vedlegg', (req, res, next) => {
    vedlegg.upload(req, res, (feil) => {
        if (!feil) return next();
        res.redirect(`${BASE(req)}?vis=${encodeURIComponent(req.params.id)}&vedleggFeil=${vedlegg.opplastingsfeil(feil)}`);
    });
}, async (req, res) => {
    const tilbake = `${BASE(req)}?vis=${req.params.id}`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const sang = await sangerRepo.finn(req.tenant.id, req.params.id);
    if (!sang) return res.redirect(BASE(req));

    const type = ['node', 'lydspor', 'annet'].includes(req.body.vedleggType) ? req.body.vedleggType : 'annet';
    const feilkode = vedlegg.valider(type, req.file);
    if (feilkode) return res.redirect(`${tilbake}&vedleggFeil=${feilkode}`);

    const lagretFilnavn = await vedlegg.lagreForSang(req.tenant.id, sang.id, req.file);
    await vedleggRepo.opprettForSang(req.tenant.id, sang.id, {
        type,
        etikett: req.body.etikett,
        opprinneligNavn: req.file.originalname,
        lagretFilnavn,
        // Kanonisk type fra filendelsen, aldri klientens egen Content-Type —
        // se kommentaren ved kanoniskMimetype i src/vedlegg.js.
        mimetype: vedlegg.kanoniskMimetype(vedlegg.tilFilendelse(req.file.originalname)),
        storrelseBytes: req.file.size,
        lastetOppAv: res.locals.session.user.id,
    });
    res.redirect(tilbake);
});

router.post('/:id/vedlegg/:vedleggId/slett', async (req, res) => {
    const tilbake = `${BASE(req)}?vis=${req.params.id}`;
    if (!sjekkCsrf(req)) return res.redirect(tilbake);
    const sang = await sangerRepo.finn(req.tenant.id, req.params.id);
    if (!sang) return res.redirect(BASE(req));

    const fil = await vedleggRepo.finn(req.tenant.id, req.params.vedleggId);
    // Både tenant- og sang-tilhørighet sjekkes: en vedlegg-id som hører til en
    // ANNEN sang (eller til et kjøreplanpunkt) skal ikke kunne slettes herfra.
    if (!fil || fil.sang_id !== sang.id) return res.redirect(tilbake);

    await vedleggRepo.slett(req.tenant.id, fil.id);
    await vedlegg.slettFraDiskForSang(req.tenant.id, sang.id, fil.lagret_filnavn);
    res.redirect(tilbake);
});

router.post('/:id/vedlegg/sorter', async (req, res) => {
    if (!sjekkCsrf(req)) return res.status(403).json({ ok: false });
    const sang = await sangerRepo.finn(req.tenant.id, req.params.id);
    if (!sang) return res.status(404).json({ ok: false });

    let ider = req.body.rekkefolge || [];
    if (!Array.isArray(ider)) ider = String(ider).split(',');
    await vedleggRepo.settRekkefolgeForSang(req.tenant.id, sang.id, ider);
    res.json({ ok: true });
});

/** Viser/spiller av en fil som eies av en sang. Banen bygges fra databaseraden. */
router.get('/:id/vedlegg/:vedleggId', async (req, res) => {
    const sang = await sangerRepo.finn(req.tenant.id, req.params.id);
    if (!sang) return visFeil(res, 404, 'feilside.sang');

    const fil = await vedleggRepo.finn(req.tenant.id, req.params.vedleggId);
    if (!fil || fil.sang_id !== sang.id) return visFeil(res, 404, 'feilside.vedlegg');

    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'private, max-age=3600');
    res.type(fil.mimetype);
    res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(fil.opprinnelig_navn)}`);
    const sti = vedlegg.stiTilSang(req.tenant.id, sang.id, fil.lagret_filnavn);
    res.sendFile(sti, (feil) => {
        if (feil && !res.headersSent) {
            console.error(`Sangvedlegg ${fil.id} mangler på disk: ${sti} (${feil.code || feil.message})`);
            // En forbigående 404 skal ikke arve suksess-svarets timeslange
            // cache — se samme fiks i src/routes/moteVisning.js.
            res.set('Cache-Control', 'no-store');
            visFeil(res, 404, 'feilside.fil');
        }
    });
});

// ---------- Bruksrapport (CCLI) ----------

/** Standardperiode: siste tolv måneder, som er den vanlige CCLI-syklusen. */
function lesPeriode(req) {
    const idag = new Date();
    const standardTil = idag.toISOString().slice(0, 10);
    const fjor = new Date(idag);
    fjor.setFullYear(fjor.getFullYear() - 1);
    const standardFra = fjor.toISOString().slice(0, 10);

    const gyldig = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
    const fra = gyldig(req.query.fra) ? req.query.fra : standardFra;
    const til = gyldig(req.query.til) ? req.query.til : standardTil;
    // Snudd periode ville gitt et tomt resultat uten forklaring.
    return fra <= til ? { fra, til } : { fra: til, til: fra };
}

router.get('/rapport', bareAnsatt, async (req, res) => {
    const { fra, til } = lesPeriode(req);
    const { linjer, ukoblede } = await sangerRepo.hentBruksrapport(req.tenant.id, fra, til);
    res.render('adminSangRapport', {
        linjer, ukoblede, fra, til,
        csrf: sikreCsrf(req),
        aktivFane: 'sanger',
    });
});

router.get('/rapport.csv', bareAnsatt, async (req, res) => {
    const { fra, til } = lesPeriode(req);
    const { linjer } = await sangerRepo.hentBruksrapport(req.tenant.id, fra, til);

    const csv = tilCsv(
        linjer.map((l) => ({
            tittel: l.tittel,
            artist: l.artist,
            ccliNummer: l.ccliNummer,
            antall: l.antall,
            datoer: l.datoer.join(' '),
        })),
        ['tittel', 'artist', 'ccliNummer', 'antall', 'datoer']
    );
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${req.tenant.slug}-sangrapport-${fra}_${til}.csv"`);
    res.send(csv);
});

/** Søke-endepunkt for sangvelgeren i møteredigeringen. */
router.get('/sok', async (req, res) => {
    const treff = await sangerRepo.hentAlle(req.tenant.id, { sok: req.query.q || '' });
    res.json(
        treff.slice(0, 20).map((s) => ({
            id: s.id,
            tittel: s.tittel,
            artist: s.artist || '',
            toneart: s.standard_toneart || '',
            tempoBpm: s.standard_tempo_bpm || null,
            taktart: s.standard_taktart || '',
            antallVedlegg: s.antallVedlegg,
        }))
    );
});

router.get('/', async (req, res) => {
    const sanger = await sangerRepo.hentAlle(req.tenant.id, { inkluderArkiverte: true, sok: req.query.sok || '' });

    // Detaljene hentes kun for den ene sangen som faktisk er åpnet — et
    // bibliotek kan fint ha flere hundre sanger, og lista skal være rask.
    const apneId = req.query.vis || '';
    const apen = apneId ? await sangerRepo.finn(req.tenant.id, apneId) : null;
    const apenVedlegg = apen ? await vedleggRepo.hentForSang(req.tenant.id, apen.id) : [];
    const apenArrangementer = apen ? await arrRepo.hentForSang(req.tenant.id, apen.id) : [];
    const apenHistorikk = apen ? await sangerRepo.hentHistorikk(req.tenant.id, apen.id) : [];

    res.render('adminSanger', {
        sanger,
        apen,
        apenVedlegg,
        apenArrangementer,
        apenHistorikk,
        sok: req.query.sok || '',
        feil: req.query.feil || '',
        vedleggFeil: vedlegg.feilkode(req.query.vedleggFeil),
        tillatteEndelser: vedlegg.TILLATT.annet.ext.join(', '),
        lagret: req.query.lagret === '1',
        formaterDato,
        maksMb: vedlegg.MAKS_MB,
        // «Hent sanger fra sangbibliotek» (v1.105): ikke i en demo, og bare når en kilde er på.
        kanHenteSanger: !req.tenant.demo && sangkilder.aktive().length > 0,
        csrf: sikreCsrf(req),
        aktivFane: 'sanger',
        // Arkiver, slett og rapporten (v1.106): ikke for Lovsang.
        kanAdministrere: kanAdministrere(res),
    });
});

module.exports = router;
