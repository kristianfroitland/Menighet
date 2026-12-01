/**
 * Salgssiden og det rundt den (v1.57): `/` (engelsk), `/no` (norsk),
 * robots.txt, sitemap.xml, demoskjemaet (POST /api/contact) og «finn
 * organisasjonen din» på `/logg-inn` (var på `/` før).
 *
 * Bare på installasjonens EGEN adresse. På en menighets egendomene har
 * egendomene-mellomvaren i server.js allerede satt `req.tenant` og kjørt
 * menighetens ruter; det som faller igjennom hit, skal ikke vise vår salgsside
 * på kundens navn — derfor `if (req.tenant) return next()` i hver rute.
 *
 * Tekstene står i locales/salg/en.json og nb.json (samme oppbygning, sjekket av
 * test-oversettelser). Andre språk får engelsk: salgsteksten er skrevet med omhu
 * på to språk, ikke maskinoversatt til åtte.
 */
const { lagRouter } = require('../ruter');
const { config } = require('../config');
const { grunnUrlFraForesporsel } = require('../helpers');
const tenantsRepo = require('../repos/tenants');
const kontaktskjema = require('../kontaktskjema');
const henvendelserRepo = require('../repos/henvendelser');
const { innenfor } = require('../ratelimit');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { tilgjengeligeSprak } = require('../i18n');
const demo = require('../demo');
const proveperiode = require('../proveperiode');
const { TEKSTER, medFormatering, utenFormatering } = require('../salgstekst');
const juss = require('../juss');
const lysUtgaver = require('../lysUtgaver');
// Besøksstatistikken (v1.102): telles på serveren, uten skript eller informasjonskapsler. Se src/besok.js.
const besok = require('../besok');

const router = lagRouter();

// robots.txt: en menighets egendomene skal ikke i søkemotorene i det hele tatt.
const ROBOTS_EGENDOMENE = ['User-agent: *', 'Disallow: /', ''].join('\n');
const robotsHoveddomene = (base) => ['User-agent: *', 'Allow: /', 'Disallow: /api/', 'Disallow: /t/', 'Disallow: /henvendelse/', 'Disallow: /master', 'Disallow: /lys/last-ned/',
    '', `Sitemap: ${base}/sitemap.xml`, ''].join('\n');

function grunnUrl(req) {
    return (config.baseUrlOverride || grunnUrlFraForesporsel(req)).replace(/\/$/, '');
}

function visSalgsside(req, res, sprak) {
    besok.registrer(req, 'side', { sti: sprak === 'nb' ? '/no' : '/', sprak });
    const s = TEKSTER[sprak];
    const base = grunnUrl(req);
    const sti = sprak === 'nb' ? '/no' : '/';
    const strukturert = [
        {
            '@context': 'https://schema.org',
            '@type': 'SoftwareApplication',
            name: 'Showflow',
            url: `${base}/`,
            applicationCategory: 'BusinessApplication',
            operatingSystem: 'Web browser',
            description: s.meta.appBeskrivelse,
            inLanguage: ['en', 'nb', 'sv', 'da', 'de', 'es', 'pl', 'uk'],
            featureList: s.funksjoner.kort.map((k) => k.tittel),
            publisher: { '@type': 'Organization', name: 'WLG Media', url: 'https://wlg.no' },
        },
        {
            '@context': 'https://schema.org',
            '@type': 'FAQPage',
            mainEntity: s.faq.sporsmal.map((q) => ({
                '@type': 'Question',
                name: q.s,
                acceptedAnswer: { '@type': 'Answer', text: utenFormatering(q.svar) },
            })),
        },
    ];
    res.set('Vary', 'Accept-Language');
    res.render('salg', {
        s,
        sprak,
        m: medFormatering,
        base,
        kanonisk: `${base}${sti}`,
        annenSti: sprak === 'nb' ? '/?lang=en' : '/no',
        annetSprak: sprak === 'nb' ? 'en' : 'nb',
        strukturert,
        kontaktEpost: config.kontakt.til,
        // Personvernerklæringen, vilkårene og databehandleravtalen (v1.90): bare de som er publisert.
        jussLenker: juss.publiserte(sprak),
    });
}

// Kjenner igjen hvem som besøker forsiden og sender dem rett dit de hører hjemme —
// master-admin til /master, en innlogget person til sin organisasjon — slik `/`
// alltid har gjort. Alle andre får salgssiden: norsk når nettleseren sier norsk
// først (med mindre de har bedt om engelsk), ellers engelsk.
router.get('/', async (req, res, next) => {
    if (req.tenant) return next();
    if (req.session.masterAdmin) return res.redirect('/master');
    if (req.session.user) {
        const tenant = await tenantsRepo.hentTenantVedId(req.session.user.tenantId);
        if (tenant && tenant.status === 'active') return res.redirect(`${tenant.basePath}/`);
    }
    if (req.query.lang !== 'en') {
        const best = req.acceptsLanguages('en', 'nb', 'nn', 'no');
        if (best && best !== 'en') {
            res.set('Vary', 'Accept-Language');
            return res.redirect(302, '/no');
        }
    }
    visSalgsside(req, res, 'en');
});

router.get('/no', (req, res, next) => {
    if (req.tenant) return next();
    visSalgsside(req, res, 'nb');
});

// ---------- Lys (v1.100, ROADMAP Fase 7 trinn 5) ----------
// Nedlastingssiden for presentasjonsprogrammet: /lys (engelsk) og /no/lys (norsk), med den nyeste utgaven for Mac og
// Windows fra Lys' egen oppdateringsside (src/lysUtgaver.js). Filene ligger der; /lys/last-ned/:plattform sender videre.

/** Plassholderne i salgstekstene («{versjon}»). */
const fyll = (tekst, verdier) => String(tekst || '').replace(/\{(\w+)\}/g, (_, k) => (verdier[k] ?? ''));

async function visLys(req, res, sprak) {
    besok.registrer(req, 'side', { sti: sprak === 'nb' ? '/no/lys' : '/lys', sprak });
    const s = TEKSTER[sprak];
    const base = grunnUrl(req);
    const sti = sprak === 'nb' ? '/no/lys' : '/lys';
    const utgaver = await lysUtgaver.hent();
    const tall = sprak === 'nb' ? 'nb-NO' : 'en-GB';
    const strukturert = [{
        '@context': 'https://schema.org',
        '@type': 'SoftwareApplication',
        name: 'Lys',
        url: `${base}${sti}`,
        applicationCategory: 'MultimediaApplication',
        operatingSystem: ['macOS', 'Windows'].filter((_, i) => [utgaver.mac, utgaver.windows][i]).join(', ') || 'macOS',
        description: s.lysSide.meta.beskrivelse,
        ...(utgaver.mac ? { softwareVersion: utgaver.mac.versjon } : {}),
        publisher: { '@type': 'Organization', name: 'WLG Media', url: 'https://wlg.no' },
    }];
    res.set('Vary', 'Accept-Language');
    res.render('salgLys', {
        s,
        sprak,
        m: medFormatering,
        fyll,
        base,
        kanonisk: `${base}${sti}`,
        hjem: sprak === 'nb' ? '/no' : '/',
        annenSti: sprak === 'nb' ? '/lys?lang=en' : '/no/lys',
        annetSprak: sprak === 'nb' ? 'en' : 'nb',
        utgaver,
        storrelse: (bytes) => `${(bytes / 1048576).toLocaleString(tall, { maximumFractionDigits: 1 })} MB`,
        strukturert,
        jussLenker: juss.publiserte(sprak),
    });
}

router.get('/lys', async (req, res, next) => {
    if (req.tenant) return next();
    if (req.query.lang !== 'en') {
        const best = req.acceptsLanguages('en', 'nb', 'nn', 'no');
        if (best && best !== 'en') {
            res.set('Vary', 'Accept-Language');
            return res.redirect(302, '/no/lys');
        }
    }
    await visLys(req, res, 'en');
});

router.get('/no/lys', async (req, res, next) => {
    if (req.tenant) return next();
    await visLys(req, res, 'nb');
});

// Nedlastingen går via showflow.church, til filen på Lys' egen side. Bare en adresse lysUtgaver har godtatt (samme vert
// som utgavelista). Finnes ingen utgave, tilbake til siden, som forklarer.
router.get('/lys/last-ned/:plattform', async (req, res, next) => {
    if (req.tenant || !['mac', 'windows'].includes(req.params.plattform)) return next();
    res.set('Cache-Control', 'no-store');
    const utgave = (await lysUtgaver.hent())[req.params.plattform];
    if (!utgave) return res.redirect(302, req.query.lang === 'nb' ? '/no/lys' : '/lys');
    besok.registrer(req, `lys-${req.params.plattform}`);
    res.redirect(302, utgave.url);
});

router.get('/robots.txt', (req, res) => {
    res.type('text/plain');
    res.send(req.tenant ? ROBOTS_EGENDOMENE : robotsHoveddomene(grunnUrl(req)));
});

router.get('/sitemap.xml', (req, res, next) => {
    if (req.tenant) return next();
    const base = grunnUrl(req);
    const url = (sti, sprak, annen, annenSprak) => `  <url>
    <loc>${base}${sti}</loc>
    <xhtml:link rel="alternate" hreflang="${sprak}" href="${base}${sti}"/>
    <xhtml:link rel="alternate" hreflang="${annenSprak}" href="${base}${annen}"/>
  </url>`;
    res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${url('/', 'en', '/no', 'nb')}
${url('/no', 'nb', '/', 'en')}
${url('/lys', 'en', '/no/lys', 'nb')}
${url('/no/lys', 'nb', '/lys', 'en')}
</urlset>
`);
});

// ---------- Demoen (v1.58) ----------

/** Salgssidens språk for denne forespørselen: ?lang vinner, ellers nettleserens ønske. */
function salgssprak(req) {
    if (req.query.lang === 'en' || req.query.lang === 'nb') return req.query.lang;
    const best = req.acceptsLanguages('en', 'nb', 'nn', 'no');
    return best && best !== 'en' ? 'nb' : 'en';
}

function visDemo(req, res, sprak, beskjed, status = 200) {
    const s = TEKSTER[sprak];
    const base = grunnUrl(req);
    res.status(status).render('demo', {
        s,
        sprak,
        m: medFormatering,
        base,
        kanonisk: `${base}/demo`,
        hjem: sprak === 'nb' ? '/no' : '/',
        annenSti: sprak === 'nb' ? '/demo?lang=en' : '/demo?lang=nb',
        annetSprak: sprak === 'nb' ? 'en' : 'nb',
        beskjed: beskjed && s.demo.beskjeder[beskjed] ? beskjed : null,
        personas: demo.PERSONA_NAVN,
        csrf: sikreCsrf(req),
        jussLenker: juss.publiserte(sprak),
    });
}

router.get('/demo', (req, res, next) => {
    if (req.tenant) return next();
    const sprak = salgssprak(req);
    besok.registrer(req, 'side', { sti: '/demo', sprak });
    visDemo(req, res, sprak, req.query.utlopt ? 'utlopt' : null);
});

router.post('/demo', async (req, res, next) => {
    if (req.tenant) return next();
    const sprak = req.body.lang === 'nb' ? 'nb' : 'en';
    const persona = demo.PERSONA_NAVN.includes(req.body.persona) ? req.body.persona : null;
    if (!sjekkCsrf(req) || !persona) return visDemo(req, res, sprak, 'feil', 400);

    // Billigst først: er det plass i det hele tatt? Så grensen per IP, og til sist
    // den samlede per time — slik at en avvist forespørsel ikke bruker opp kvoten.
    if (await tenantsRepo.antallAktiveDemoer() >= config.demo.maksAktive) {
        console.warn('Demo: fullt (maks antall aktive demoer)');
        return visDemo(req, res, sprak, 'opptatt', 503);
    }
    const ip = req.ip || 'ukjent';
    if (!await innenfor(`demo:time:${ip}`, 3, 60 * 60 * 1000) || !await innenfor(`demo:dogn:${ip}`, 10, 24 * 60 * 60 * 1000)) {
        return visDemo(req, res, sprak, 'forMange', 429);
    }
    if (!await innenfor('demo:alle', config.demo.maksPerTime, 60 * 60 * 1000)) {
        console.warn('Demo: fullt (maks nye i timen)');
        return visDemo(req, res, sprak, 'opptatt', 503);
    }

    // Innholdet er norsk eller engelsk; appen selv får besøkerens språk av de åtte. tilgjengeligeSprak() gir { kode, navn }:
    // før 1.84 gikk objektene rett inn her, og alle som ikke kom fra den norske siden, fikk en feilside i stedet for demoen.
    // Engelsk først (v1.85): sier nettleseren «hva som helst» (`*`), gir acceptsLanguages det første, og det var dansk.
    const koder = ['en', ...tilgjengeligeSprak().map((s) => s.kode).filter((k) => k !== 'nb' && k !== 'en')];
    const uiSprak = sprak === 'nb' ? 'nb' : (req.acceptsLanguages(...koder) || 'en');
    let laget;
    try {
        laget = await demo.lagDemo({ dataSprak: sprak, uiSprak, persona });
    } catch (feil) {
        console.error('Demoen ble ikke laget:', feil.message);
        return visDemo(req, res, sprak, 'feil', 500);
    }
    await demo.loggInn(req, laget.tenantId, laget.brukerId);
    besok.registrer(req, 'demo');
    res.redirect(`/t/${laget.slug}/`);
});

// ---------- Demoskjemaet ----------

router.post('/api/contact', async (req, res, next) => {
    if (req.tenant) return next();
    res.set('Cache-Control', 'no-store');
    const vurdering = kontaktskjema.vurder(req.body);
    // Normale avvisninger er ikke feil i appen — console.log, ikke console.error
    // (som havner i feilloggen).
    if (vurdering.utfall === 'kast') {
        console.log(`Demoskjema: kastet (${vurdering.grunn})`);
        return res.json({ ok: true });
    }
    if (vurdering.utfall === 'avvis') {
        console.log(`Demoskjema: avvist (${vurdering.grunn})`);
        return res.status(400).json({ ok: false, kode: vurdering.grunn });
    }
    // Per IP, og en samlet grense i tillegg: req.ip kommer fra X-Forwarded-For, som
    // en avsender kan fylle inn selv så lenge appen stoler på alle proxyer
    // (trust proxy). Den samlede grensen holder innboksen fri også da.
    const ip = req.ip || 'ukjent';
    if (!await innenfor(`kontakt:time:${ip}`, 3, 60 * 60 * 1000) || !await innenfor(`kontakt:dogn:${ip}`, 10, 24 * 60 * 60 * 1000)
        || !await innenfor('kontakt:alle', 30, 60 * 60 * 1000)) {
        console.log('Demoskjema: avvist (takstgrense)');
        return res.status(429).json({ ok: false, kode: 'takstgrense' });
    }
    // Går rett i innboksen (v1.70). Feiler det, åpner siden besøkerens e-postprogram i stedet.
    // Og en lenke på e-post som starter en prøveperiode (v1.73, src/proveperiode.js). Går den ikke ut, står
    // henvendelsen likevel i innboksen, og siden sier det samme som før.
    try {
        const sprak = req.body.lang === 'nb' ? 'nb' : 'en';
        const henvendelseId = await henvendelserRepo.opprettKontakt(vurdering.data, sprak);
        console.log('Demoskjema: lagret i innboksen');
        const prove = await proveperiode.registrer(vurdering.data, sprak, henvendelseId, grunnUrl(req));
        besok.registrer(req, 'kontakt');
        res.json({ ok: true, prove: prove.sendt });
    } catch (feil) {
        console.error('Demoskjema: ble ikke lagret:', feil.message);
        res.status(500).json({ ok: false, kode: 'lagring' });
    }
});

// ---------- Innlogging ----------
// Innloggingen med kontoen ligger i src/routes/konto.js (v1.64). Før spurte `/logg-inn` bare om
// e-posten og viste hvilke organisasjoner den var med i, til hvem som helst. POST `/` beholdes
// for sider som fortsatt har det gamle skjemaet i hurtigbufferen.
router.post('/', (req, res, next) => (req.tenant ? next() : res.redirect(303, '/logg-inn')));

module.exports = router;
