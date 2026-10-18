/**
 * Besøkstall: rapporten, og oppsettet av kategoriene den bygger på.
 *
 * Begge på samme side, men rapporten ligger øverst og oppsettet sammenlagt:
 * kategoriene settes opp én gang, tallene leses hver måned.
 *
 * Selve REGISTRERINGEN skjer på møtesiden (POST /mote/:id/besokstall) — der
 * man uansett er når møtet nettopp er ferdig.
 */
const { lagRouter } = require('../ruter');
const router = lagRouter();

const besokRepo = require('../repos/besokstall');
const { sikreCsrf } = require('../auth');
const { kreverMoteRedigering } = require('../middleware/tenant');
const { formaterDato } = require('../helpers');

// Samme tilgang som å registrere tallet. Å se rapporten uten å kunne fylle
// den ut ville vært en merkelig halv tilgang.
router.use(kreverMoteRedigering);

/** Standard periode: inneværende år. Nesten alltid det man vil se. */
function periode(req) {
    const iAar = new Date().getFullYear();
    const gyldig = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    return {
        fra: gyldig(req.query.fra) ? req.query.fra : `${iAar}-01-01`,
        til: gyldig(req.query.til) ? req.query.til : `${iAar}-12-31`,
    };
}

router.get('/', async (req, res) => {
    const { fra, til } = periode(req);
    const [kategorier, historikk] = await Promise.all([
        besokRepo.hentKategorier(req.tenant.id, { inkluderArkiverte: true }),
        besokRepo.hentHistorikk(req.tenant.id, { fra, til }),
    ]);

    // Snitt og total regnes bare over møter der noe FAKTISK er registrert —
    // et møte uten tall skal ikke trekke snittet ned til noe som ikke stemmer.
    const sum = historikk.reduce((n, m) => n + m.sum, 0);
    const snitt = historikk.length ? Math.round(sum / historikk.length) : 0;

    res.render('adminBesok', {
        kategorier,
        historikk,
        fra,
        til,
        sum,
        snitt,
        formaterDato,
        csrf: sikreCsrf(req),
        aktivFane: 'besok',
        melding: req.query.lagret === '1',
        // Siden er åpen for møteleder, men oppsettet (kategoriene) er det ikke.
        kanSetteOpp: ['admin', 'ansatt'].includes((res.locals.session.user || {}).rolle) || !!res.locals.session.masterAdmin,
    });
});

// ---------- CSV ----------

router.get('/rapport.csv', async (req, res) => {
    const { fra, til } = periode(req);
    const [kategorier, historikk] = await Promise.all([
        besokRepo.hentKategorier(req.tenant.id, { inkluderArkiverte: true }),
        besokRepo.hentHistorikk(req.tenant.id, { fra, til }),
    ]);

    // Én kolonne per kategori, slik at fila kan pivoteres i et regneark.
    // Arkiverte tas med: historikken skal være hel selv om kategorien er ute.
    const kolonner = ['Dato', 'Tid', 'Tittel', ...kategorier.map((k) => k.navn), 'Sum'];
    const rader = historikk.map((m) => {
        const perKategori = new Map(m.tall.map((t) => [t.kategoriId, t.antall]));
        return [
            m.dato instanceof Date ? m.dato.toISOString().slice(0, 10) : String(m.dato),
            String(m.tid || '').slice(0, 5),
            m.tittel || '',
            ...kategorier.map((k) => (perKategori.has(k.id) ? perKategori.get(k.id) : '')),
            m.sum,
        ];
    });

    const linjer = [kolonner, ...rader].map((rad) =>
        rad.map((v) => {
            const s = String(v == null ? '' : v);
            return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
        }).join(';')
    );
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="besokstall-${fra}-${til}.csv"`);
    // BOM: uten den tolker Excel på Windows æøå som tegnsalat.
    res.send('﻿' + linjer.join('\r\n') + '\r\n');
});

module.exports = router;
