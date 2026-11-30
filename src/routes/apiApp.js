/**
 * App-API-et for Lys (v1.99, ROADMAP Fase 7): `/t/<slug>/api/app/v1/...` med nøkkelen fra «Logg inn med Showflow»
 * (routes/appInnlogging.js). Lys snakker bare med dette.
 *
 *   GET /meg                 personen, organisasjonen, maskinen og hva den kan
 *   GET /bibliotek?siden=…   sangbiblioteket MED tekst, det som er endret siden `merke` fra forrige svar, og alle id-ene
 *   POST /logg-ut            Lys logger ut: maskinen kobles fra, som «Koble fra» under Min konto (v1.100.1)
 *   … og alle adressene i lese- og skrive-API-et (apiData.js, apiSkriv.js) og live-adressene (api.js: følge og styre
 *   møtet som personen selv), montert etter `autentiser` i server.js
 *
 * Fem ting å vite:
 *  1. Nøkkelen er personens, på én maskin, i én organisasjon. Rolle og status leses ved hver forespørsel (`finnVedNokkel`):
 *     admin, ansatt og møteleder (som kontrollrommet), ellers 403 `tilgang`.
 *  2. `autentiser` setter `req.appTilgang` med et omfang som følger rollen, og lese- og skriverutene sjekker det i stedet
 *     for en organisasjonsnøkkel (`krev` i apiData.js): alle får møtene og kjøreplanen og kan endre dem; sangene kan alle
 *     lese, men bare admin og ansatt endre (som /admin-sanger i appen). Det de endrer, står i aktivitetsloggen med
 *     PERSONENS navn, og de varsles ikke om sine egne endringer.
 *  3. Sangtekstene gis bare her (valgt av brukeren: ett felles bibliotek, og Lys viser tekstene). Lese-API-et med
 *     organisasjonens nøkler gir dem fortsatt aldri ut.
 *  4. Modulen Lys må være på (404 `modul`), og den krever Kjøreplan. Stengt i demoene (`/api` i DEMO_SPERRET) og når en
 *     prøveperiode er ute (proveSperre).
 *  5. `/bibliotek` er laget for at Lys skal virke uten nett: Lys har en kopi og henter bare det som er endret siden
 *     `merke` fra forrige svar (databasens klokke, som Lys bare tar vare på og sender tilbake; ett sekund overlapp, så
 *     ingenting faller mellom). `ider` er alle sangene som finnes, så Lys kan fjerne dem som er slettet her.
 */
const { lagRouter } = require('../ruter');
const repo = require('../repos/appEnheter');
const { pool } = require('../db');
const { harModul } = require('../moduler');
const { innenfor } = require('../ratelimit');
const { config } = require('../config');
const { grunnUrlFraForesporsel } = require('../helpers');
const { chordProTilTekst } = require('../sangtekst');
const { LYS_ROLLER } = require('./appInnlogging');
const aktivitet = require('../aktivitet');

const MAKS_PER_MINUTT = 600;
const MAKS_FEIL_PER_MINUTT = 60;
const SANGROLLER = ['admin', 'ansatt'];

const feil = (res, status, kode) => res.status(status).json({ ok: false, feil: kode });

/** Nøkkelen, modulen og rollen. Setter `req.appTilgang` (se punkt 2 øverst). */
async function autentiser(req, res, next) {
    try {
        res.set('Cache-Control', 'no-store');
        if (!harModul(req.tenant, 'lys')) return feil(res, 404, 'modul');
        if (!await innenfor(`apiapp:ip:${req.ip}`, MAKS_PER_MINUTT * 4, 60000)) return feil(res, 429, 'for-mange');
        const treff = (req.get('authorization') || '').match(/^Bearer\s+(\S+)$/i);
        const versjon = /^[0-9A-Za-z.+-]{1,20}$/.test(req.get('x-lys-versjon') || '') ? req.get('x-lys-versjon') : null;
        const funnet = treff ? await repo.finnVedNokkel(req.tenant.id, treff[1], versjon) : null;
        if (!funnet) {
            if (!await innenfor(`apiapp:feil:${req.ip}`, MAKS_FEIL_PER_MINUTT, 60000)) return feil(res, 429, 'for-mange');
            return feil(res, 401, 'nokkel');
        }
        if (!LYS_ROLLER.includes(funnet.rolle)) return feil(res, 403, 'tilgang');
        if (!await innenfor(`apiapp:enhet:${funnet.enhetId}`, MAKS_PER_MINUTT, 60000)) return feil(res, 429, 'for-mange');
        const kanSanger = SANGROLLER.includes(funnet.rolle);
        req.appTilgang = {
            enhetId: funnet.enhetId,
            enhetNavn: funnet.enhetNavn,
            brukerId: funnet.userId,
            navn: funnet.navn,
            rolle: funnet.rolle,
            sprak: funnet.sprak || null,
            omfang: ['moter', 'moter-skriv', 'sanger', ...(kanSanger ? ['sanger-skriv'] : [])],
        };
        next();
    } catch (e) {
        next(e);
    }
}

const router = lagRouter();
const json = (fn) => async (req, res) => {
    try {
        await fn(req, res);
    } catch (e) {
        console.error('Feil i app-API-et:', e);
        if (!res.headersSent) feil(res, 500, 'intern');
    }
};

router.get('/meg', json(async (req, res) => {
    const a = req.appTilgang;
    res.json({
        ok: true,
        person: { id: a.brukerId, navn: a.navn, rolle: a.rolle },
        organisasjon: {
            navn: require('../repos/tenants').organisasjonsnavn(req.tenant.settings.siteNavn, req.tenant.navn),
            slug: req.tenant.slug,
            adresse: `${(config.baseUrlOverride || grunnUrlFraForesporsel(req)).replace(/\/$/, '')}${req.tenant.basePath}`,
        },
        enhet: { id: a.enhetId, navn: a.enhetNavn },
        kan: { sanger: harModul(req.tenant, 'sanger'), endreSanger: a.omfang.includes('sanger-skriv') },
    });
}));

/** `merke` fra et tidligere svar (databasens klokke, «2026-11-30 10:00:00.123456»), eller null når det ikke er et. */
const gyldigMerke = (raa) => typeof raa === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?$/.test(raa) && Number.isFinite(Date.parse(raa.replace(' ', 'T') + 'Z'));

router.get('/bibliotek', json(async (req, res) => {
    if (!harModul(req.tenant, 'sanger')) return feil(res, 404, 'modul');
    const siden = req.query.siden === undefined ? null : String(req.query.siden);
    if (siden !== null && !gyldigMerke(siden)) return feil(res, 400, 'felt');
    // Merket leses FØR sangene: en sang som endres mens vi leser, kommer med neste gang.
    const [[{ merke }]] = await pool.query("SELECT DATE_FORMAT(NOW(6), '%Y-%m-%d %H:%i:%s.%f') AS merke");
    const [rader] = await pool.query(
        `SELECT id, tittel, artist, ccli_nummer, standard_toneart, standard_tempo_bpm, standard_taktart, chordpro_tekst, arkivert
           FROM sanger WHERE tenant_id = ?${siden ? ' AND oppdatert >= ? - INTERVAL 1 SECOND' : ''} ORDER BY id`,
        siden ? [req.tenant.id, siden] : [req.tenant.id]
    );
    const [ider] = await pool.query('SELECT id FROM sanger WHERE tenant_id = ? ORDER BY id', [req.tenant.id]);
    res.json({
        ok: true,
        merke,
        sanger: rader.map((s) => ({
            id: s.id, tittel: s.tittel, artist: s.artist || '', ccli: s.ccli_nummer || '', toneart: s.standard_toneart || '',
            tempoBpm: s.standard_tempo_bpm || null, taktart: s.standard_taktart || '', arkivert: !!s.arkivert,
            tekst: chordProTilTekst(s.chordpro_tekst || ''), chordpro: s.chordpro_tekst || '',
        })),
        ider: ider.map((r) => r.id),
    });
}));

// Utloggingen i Lys (v1.100.1): nøkkelen virker ikke lenger, og maskinen er borte fra Min konto. Bare personens egen maskin
// (den nøkkelen hører til); Lys glemmer nøkkelen uansett hva svaret er, også uten nett.
router.post('/logg-ut', json(async (req, res) => {
    const a = req.appTilgang;
    const navn = await repo.slett(req.tenant.id, a.brukerId, a.enhetId);
    if (navn !== null) await aktivitet.loggFor(req.tenant.id, { id: a.brukerId, navn: a.navn }, 'lys.frakoblet', { navn });
    res.json({ ok: true });
}));

module.exports = router;
module.exports.autentiser = autentiser;
module.exports.GRENSER = { MAKS_PER_MINUTT, MAKS_FEIL_PER_MINUTT };
