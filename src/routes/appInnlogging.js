/**
 * «Logg inn med Showflow» for Lys (v1.99, ROADMAP Fase 7). Bare på installasjonens egen adresse, som kontoinnloggingen:
 * organisasjonen velges når innloggingen godkjennes, ikke av adressen.
 *
 *   POST /api/app/innlogging          Lys ber om en innlogging: brukerkode, enhetskode og adressen til godkjenningen
 *   POST /api/app/innlogging/nokkel   Lys spør med enhetskoden til innloggingen er godkjent, og får nøkkelen ÉN gang
 *   GET  /app/koble?kode=…            godkjenningssiden (krever kontoinnloggingen; uten den sendes personen dit og tilbake)
 *   POST /app/koble                   godkjenn for én organisasjon
 *   POST /app/koble/avvis             avvis
 *
 * Fem ting å vite:
 *  1. API-delen leser aldri økten (ingen CSRF å beskytte). Godkjenningen er et vanlig skjema med CSRF.
 *  2. Bare organisasjoner der personen kan bruke Lys, kan velges (`kanBrukeLys`): aktiv rad, rollen admin, ansatt eller
 *     møteleder (som kontrollrommet), modulen Lys på, og ikke en prøveperiode som er ute. Det samme sjekker app-API-et ved
 *     hver forespørsel (apiApp.js), så en godkjenning gir aldri mer enn personen har.
 *  3. Siden advarer mot å godkjenne en innlogging man ikke selv har startet: den som har koden, kunne ellers lurt noen til
 *     å gi en fremmed maskin tilgang. Koden er gyldig i `GYLDIG_MIN` minutter.
 *  4. Uten kontoinnlogging husker økten koden (`appKoble`), og konto.js sender tilbake hit etter innloggingen.
 *  5. Takstgrenser per IP (og samlet) på det Lys kaller, og per konto på koder som ikke finnes.
 */
const { lagRouter } = require('../ruter');
const repo = require('../repos/appEnheter');
const usersRepo = require('../repos/users');
const tenantsRepo = require('../repos/tenants');
const aktivitet = require('../aktivitet');
const { innenfor } = require('../ratelimit');
const { sikreCsrf, sjekkCsrf } = require('../auth');
const { config } = require('../config');
const { grunnUrlFraForesporsel } = require('../helpers');

const router = lagRouter();
router.use((req, res, next) => (req.tenant ? next('router') : next()));

const LYS_ROLLER = ['admin', 'ansatt', 'moteleder'];
const PLATTFORMER = ['mac', 'windows'];
const INTERVALL_SEK = 3;

const feil = (res, status, kode) => res.status(status).json({ ok: false, feil: kode });
const base = (req) => (config.baseUrlOverride || grunnUrlFraForesporsel(req)).replace(/\/$/, '');

/** Navnet Lys gir maskinen: vanlig tekst, uten kontrolltegn. */
function rensNavn(raa) {
    if (typeof raa !== 'string') return '';
    return raa.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

// ---------- Det Lys kaller ----------

router.post('/api/app/innlogging', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!await innenfor(`appinn:start:${req.ip}`, 10, 10 * 60000) || !await innenfor('appinn:start', 300, 60000)) return feil(res, 429, 'for-mange');
    const kropp = req.body && typeof req.body === 'object' ? req.body : {};
    const navn = rensNavn(kropp.navn);
    if (!navn) return feil(res, 400, 'felt');
    const plattform = PLATTFORMER.includes(kropp.plattform) ? kropp.plattform : 'annen';
    const versjon = typeof kropp.versjon === 'string' && /^[0-9A-Za-z.+-]{1,20}$/.test(kropp.versjon) ? kropp.versjon : '';
    const { brukerkode, enhetskode } = await repo.startInnlogging({ navn, plattform, versjon });
    res.json({
        ok: true,
        brukerkode: repo.visBrukerkode(brukerkode),
        enhetskode,
        adresse: `${base(req)}/app/koble?kode=${brukerkode}`,
        intervallSek: INTERVALL_SEK,
        gyldigMin: repo.GYLDIG_MIN,
    });
});

router.post('/api/app/innlogging/nokkel', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!await innenfor(`appinn:nokkel:${req.ip}`, 120, 60000)) return feil(res, 429, 'for-mange');
    const svar = await repo.hentNokkel(req.body && req.body.enhetskode);
    if (svar.status === 'venter') return res.json({ ok: true, status: 'venter' });
    if (svar.status === 'avvist') return feil(res, 400, 'avvist');
    if (svar.status !== 'klar') return feil(res, 400, 'utlopt');
    const [tenant, person] = await Promise.all([tenantsRepo.hentTenantVedId(svar.tenantId), usersRepo.finn(svar.tenantId, svar.userId)]);
    res.json({
        ok: true,
        status: 'klar',
        nokkel: svar.nokkel,
        organisasjon: tenant ? { navn: tenantsRepo.organisasjonsnavn(tenant.settings && tenant.settings.siteNavn, tenant.navn), slug: tenant.slug, adresse: `${base(req)}/t/${tenant.slug}` } : null,
        person: person ? { id: person.id, navn: person.navn } : null,
        enhet: { id: svar.enhetId, navn: svar.navn },
    });
});

// ---------- Godkjenningen i nettleseren ----------

/** Organisasjonene der kontoen kan bruke Lys nå. */
async function kanBrukeLys(kontoId) {
    const liste = (await usersRepo.medlemskap(kontoId)).filter((m) => LYS_ROLLER.includes(m.rolle));
    if (liste.length === 0) return [];
    const [moduler, utlopt] = await Promise.all([
        tenantsRepo.hentModulerForAlle(),
        tenantsRepo.utlopteProver(liste.map((m) => m.tenant_id)),
    ]);
    return liste
        .filter((m) => tenantsRepo.harModulIKart(moduler, m.tenant_id, 'lys') && !utlopt.has(m.tenant_id))
        .map((m) => ({ id: m.id, tenantId: m.tenant_id, navn: tenantsRepo.organisasjonsnavn(m.site_navn, m.tenant_navn), personNavn: m.navn }));
}

async function visSide(req, res, { kode = null, melding = null, ferdig = null } = {}) {
    const innlogging = kode && !ferdig ? await repo.finnVentende(kode) : null;
    res.render('appKoble', {
        innlogging: innlogging ? { navn: innlogging.navn, kode: repo.visBrukerkode(innlogging.brukerkode), raKode: innlogging.brukerkode } : null,
        organisasjoner: innlogging ? await kanBrukeLys(req.session.konto.id) : [],
        melding,
        ferdig,
        csrf: sikreCsrf(req),
    });
}

router.get('/app/koble', async (req, res) => {
    const kode = repo.rensBrukerkode(req.query.kode) || repo.rensBrukerkode((req.session.appKoble || {}).kode);
    if (!req.session.konto) {
        req.session.appKoble = { kode: kode || '', tid: Date.now() };
        return res.redirect('/logg-inn');
    }
    req.session.appKoble = null;
    if (kode && !await repo.finnVentende(kode)) {
        const ok = await innenfor(`appinn:kode:${req.session.konto.id}`, 20, 10 * 60000);
        return visSide(req, res, { melding: ok ? 'ukjent' : 'forMange' });
    }
    await visSide(req, res, { kode });
});

router.post('/app/koble', async (req, res) => {
    if (!req.session.konto || !sjekkCsrf(req)) return res.redirect('/app/koble');
    const kode = repo.rensBrukerkode(req.body.kode);
    const innlogging = kode ? await repo.finnVentende(kode) : null;
    if (!innlogging) return visSide(req, res, { melding: 'utlopt' });
    // Bare en organisasjon personen kan bruke Lys i: id-en fra skjemaet bestemmer ingenting alene.
    const valgt = (await kanBrukeLys(req.session.konto.id)).find((m) => m.id === Number(req.body.id));
    if (!valgt) return visSide(req, res, { kode });
    if (!await repo.godkjenn(kode, valgt.tenantId, valgt.id)) return visSide(req, res, { melding: 'utlopt' });
    await aktivitet.loggFor(valgt.tenantId, { id: valgt.id, navn: valgt.personNavn }, 'lys.koblet', { navn: innlogging.navn });
    await visSide(req, res, { ferdig: { navn: innlogging.navn, org: valgt.navn } });
});

router.post('/app/koble/avvis', async (req, res) => {
    if (!req.session.konto || !sjekkCsrf(req)) return res.redirect('/app/koble');
    await repo.avvis(req.body.kode);
    await visSide(req, res, { melding: 'avvist' });
});

module.exports = router;
module.exports.LYS_ROLLER = LYS_ROLLER;
