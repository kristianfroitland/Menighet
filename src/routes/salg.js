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
const usersRepo = require('../repos/users');
const masterAdminsRepo = require('../repos/masterAdmins');
const kontaktskjema = require('../kontaktskjema');
const { innenfor } = require('../ratelimit');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { tilgjengeligeSprak } = require('../i18n');
const demo = require('../demo');
const { TEKSTER, medFormatering, utenFormatering } = require('../salgstekst');

const router = lagRouter();

// robots.txt: en menighets egendomene skal ikke i søkemotorene i det hele tatt.
const ROBOTS_EGENDOMENE = ['User-agent: *', 'Disallow: /', ''].join('\n');
const robotsHoveddomene = (base) => ['User-agent: *', 'Allow: /', 'Disallow: /api/', 'Disallow: /t/', 'Disallow: /master',
    '', `Sitemap: ${base}/sitemap.xml`, ''].join('\n');

function grunnUrl(req) {
    return (config.baseUrlOverride || grunnUrlFraForesporsel(req)).replace(/\/$/, '');
}

function visSalgsside(req, res, sprak) {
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
    });
}

router.get('/demo', (req, res, next) => {
    if (req.tenant) return next();
    visDemo(req, res, salgssprak(req), req.query.utlopt ? 'utlopt' : null);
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
    if (!innenfor(`demo:time:${ip}`, 3, 60 * 60 * 1000) || !innenfor(`demo:dogn:${ip}`, 10, 24 * 60 * 60 * 1000)) {
        return visDemo(req, res, sprak, 'forMange', 429);
    }
    if (!innenfor('demo:alle', config.demo.maksPerTime, 60 * 60 * 1000)) {
        console.warn('Demo: fullt (maks nye i timen)');
        return visDemo(req, res, sprak, 'opptatt', 503);
    }

    // Innholdet er norsk eller engelsk; appen selv får besøkerens språk av de åtte.
    const uiSprak = sprak === 'nb' ? 'nb' : (req.acceptsLanguages(...tilgjengeligeSprak().filter((k) => k !== 'nb')) || 'en');
    let laget;
    try {
        laget = await demo.lagDemo({ dataSprak: sprak, uiSprak, persona });
    } catch (feil) {
        console.error('Demoen ble ikke laget:', feil.message);
        return visDemo(req, res, sprak, 'feil', 500);
    }
    await demo.loggInn(req, laget.tenantId, laget.brukerId);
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
    if (!innenfor(`kontakt:time:${ip}`, 3, 60 * 60 * 1000) || !innenfor(`kontakt:dogn:${ip}`, 10, 24 * 60 * 60 * 1000)
        || !innenfor('kontakt:alle', 30, 60 * 60 * 1000)) {
        console.log('Demoskjema: avvist (takstgrense)');
        return res.status(429).json({ ok: false, kode: 'takstgrense' });
    }
    // Ikke satt opp: siden åpner besøkerens e-postprogram i stedet.
    if (!kontaktskjema.erSattOpp()) return res.status(503).json({ ok: false, kode: 'ikke-satt-opp' });
    try {
        await kontaktskjema.send(vurdering.data);
        console.log('Demoskjema: sendt');
        res.json({ ok: true });
    } catch (feil) {
        console.error('Demoskjema: e-posten ble ikke sendt:', feil.message);
        res.status(502).json({ ok: false, kode: 'smtp' });
    }
});

// ---------- Finn organisasjonen din (var på `/` før 1.57) ----------

router.get('/logg-inn', (req, res, next) => {
    if (req.tenant) return next();
    if (req.session.masterAdmin) return res.redirect('/master');
    res.render('velgTenant', { feil: '' });
});

// Slipper brukeren å vite/skrive inn organisasjonens adresse selv — de
// skriver bare e-posten sin, og appen finner riktig organisasjon (og om
// de er master-admin) og sender dem til riktig innloggingsside.
// POST `/` beholdes for sider som fortsatt har det gamle skjemaet i hurtigbufferen.
async function finnOrganisasjon(req, res, next) {
    if (req.tenant) return next();
    const epost = (req.body.epost || '').trim().toLowerCase();
    if (!epost) return res.render('velgTenant', { feil: res.locals.t('velg.skrivInnEpost') });

    const [masterAdminTreff, tenantTreff] = await Promise.all([
        masterAdminsRepo.finnVedEpost(epost),
        usersRepo.finnTenantsForEpost(epost),
    ]);

    const totalTreff = tenantTreff.length + (masterAdminTreff ? 1 : 0);

    if (totalTreff === 0) {
        return res.render('velgTenant', {
            feil: res.locals.t('velg.ingenKonto'),
        });
    }
    if (totalTreff === 1) {
        if (masterAdminTreff) return res.redirect(`/master?epost=${encodeURIComponent(epost)}`);
        return res.redirect(`/t/${tenantTreff[0].slug}/logg-inn?epost=${encodeURIComponent(epost)}`);
    }

    // Sjelden, men mulig: samme e-post brukt i flere organisasjoner (eller
    // både som master-admin og tenant-bruker) — la brukeren velge selv.
    res.render('velgTenant', {
        feil: '',
        flereTreff: { erMasterAdmin: !!masterAdminTreff, tenants: tenantTreff },
        epost,
    });
}
router.post('/logg-inn', finnOrganisasjon);
router.post('/', finnOrganisasjon);

module.exports = router;
