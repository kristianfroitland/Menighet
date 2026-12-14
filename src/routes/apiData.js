/**
 * Lese-API for organisasjonen (v1.91): `/t/<slug>/api/v1/...` med en nøkkel admin har laget under Innstillinger →
 * Integrasjoner (src/routes/adminIntegrasjoner.js). Dokumentasjonen står i juss/<språk>/api.md (/api-docs).
 *
 *   GET /organisasjon            hvem nøkkelen hører til, og hva den får lese (for å prøve en nøkkel)
 *   GET /moter?fra=&til=         møtene i en periode (høyst 366 dager)          omfang «moter»
 *   GET /moter/:id               ett møte med kjøreplan, øvelse og bemanning     omfang «moter»
 *   GET /roller                  bemanningsrollene                               omfang «moter»
 *   GET /personer                personene, med e-post og telefon                omfang «personer»
 *   GET /sanger                  sangbiblioteket, uten tekst og akkorder         omfang «sanger»
 *
 * Fem ting å vite:
 *  1. Bare `Authorization: Bearer sfk_…`. Ikke i adressen (den havner i logger), og økten leses aldri, så det er ingen
 *     CSRF å beskytte. Personlige nøkler (Stream Deck, Min konto) virker ikke her, og disse virker ikke der.
 *  2. Nøkkelen er organisasjonens, med et omfang admin har valgt. Den ser det en admin ser innenfor omfanget, også
 *     kjøreplaner som er utkast (`planPublisert` sier fra). Aldri: personlige notater, private samtaler,
 *     designbestillinger, svarenes merknader, adminens merknad om en person, eller sangtekster (opphavsrett).
 *  3. Modulene gjelder: uten Integrasjoner finnes ikke API-et, og en del organisasjonen ikke har, er `null` eller 404.
 *  4. Feil er koder (`nokkel`, `omfang`, `modul`, `periode`, `finnes-ikke`, `for-mange`, `intern`), som i Stream Deck-API-et.
 *  5. Ruterne her har ingen «alt annet»: en adresse som ikke står her, går videre til skrive-API-et (apiSkriv.js, v1.98)
 *     og så til Stream Deck-API-et (api.js).
 */
const { lagRouter } = require('../ruter');
const { pool } = require('../db');
const repo = require('../repos/integrasjoner');
const tenantsRepo = require('../repos/tenants');
const meetingsRepo = require('../repos/meetings');
const staffingRolesRepo = require('../repos/staffingRoles');
const { harModul } = require('../moduler');
const { innenfor } = require('../ratelimit');
const { config } = require('../config');
const { iDag, gyldigDato, punktTider } = require('../helpers');

const router = lagRouter();

const MAKS_PER_MINUTT = 300;
const MAKS_FEIL_PER_MINUTT = 60;
const MAKS_DAGER = 366;
const MAKS_MOTER = 1000;

/** `ekstra`: mer om feilen, som `felt` (skrive-API-et, v1.98). */
const feil = (res, status, kode, ekstra) => res.status(status).json({ ok: false, feil: kode, ...ekstra });

/**
 * Nøkkel, omfang og moduler. `moduler`: minst én av dem (som kreverModul). Fra Lys (v1.99, apiApp.js) er nøkkelen og
 * modulen Lys allerede sjekket, og omfanget følger personens rolle (`req.appTilgang`); da gjelder ikke Integrasjoner.
 */
function krev(omfang, ...moduler) {
    return async (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        if (req.appTilgang) {
            if (omfang && !req.appTilgang.omfang.includes(omfang)) return feil(res, 403, 'omfang');
            if (moduler.length && !harModul(req.tenant, ...moduler)) return feil(res, 404, 'modul');
            req.orgNokkel = { id: `app:${req.appTilgang.enhetId}`, navn: req.appTilgang.navn, omfang: req.appTilgang.omfang };
            return next();
        }
        if (!harModul(req.tenant, 'integrasjoner')) return feil(res, 404, 'modul');
        if (!await innenfor(`apidata:ip:${req.ip}`, MAKS_PER_MINUTT * 4, 60000)) return feil(res, 429, 'for-mange');
        const treff = (req.get('authorization') || '').match(/^Bearer\s+(\S+)$/i);
        const nokkel = treff ? await repo.finnVedNokkel(req.tenant.id, treff[1]) : null;
        if (!nokkel) {
            if (!await innenfor(`apidata:feil:${req.ip}`, MAKS_FEIL_PER_MINUTT, 60000)) return feil(res, 429, 'for-mange');
            return feil(res, 401, 'nokkel');
        }
        if (omfang && !nokkel.omfang.includes(omfang)) return feil(res, 403, 'omfang');
        if (moduler.length && !harModul(req.tenant, ...moduler)) return feil(res, 404, 'modul');
        if (!await innenfor(`apidata:nokkel:${nokkel.id}`, MAKS_PER_MINUTT, 60000)) return feil(res, 429, 'for-mange');
        req.orgNokkel = nokkel;
        next();
    };
}

/** En feil i en rute blir JSON, ikke appens feilside. */
const json = (fn) => async (req, res) => {
    try {
        await fn(req, res);
    } catch (e) {
        console.error('API-feil:', e);
        if (!res.headersSent) feil(res, 500, 'intern');
    }
};

const base = () => (config.baseUrlOverride || '').replace(/\/$/, '');
const moteUrl = (req, id) => (base() ? `${base()}/t/${req.tenant.slug}/mote/${id}` : null);
const dato = (d) => (d ? String(d).slice(0, 10) : null);
const tid = (t) => (t ? String(t).slice(0, 5) : null);

/** Et møte i lista, fra en rad i databasen. */
function moteKort(req, m) {
    return {
        id: m.id,
        dato: dato(m.dato),
        tid: tid(m.tid),
        tittel: m.tittel || '',
        informasjon: m.notat || '',
        avlyst: !!m.kalender_avlyst,
        serieId: m.serie_id || null,
        planPublisert: !!m.plan_publisert,
        ovelse: m.ovelse_tid ? { dato: dato(m.ovelse_dato), tid: tid(m.ovelse_tid) } : null,
        url: moteUrl(req, m.id),
    };
}

function punkter(liste, starttid) {
    const tider = punktTider(starttid, liste);
    return liste.map((p, i) => ({
        id: p.id,
        tittel: p.tittel,
        type: p.type,
        start: tider ? tider.starter[i] : null,
        varighetMin: p.varighetMin || null,
        notat: p.notat || '',
        sang: p.sangId ? { id: p.sangId, tittel: p.tittel, artist: p.artist, ccli: p.ccliNummer || '', toneart: p.toneart || '', tempoBpm: p.tempoBpm || null, taktart: p.taktart || '' } : null,
        roller: p.rolleIder,
        // Bolker (v1.104): punktene inni en bolk står rett etter den, med bolkens id.
        bolkId: p.bolkId || null,
        lovsangFyller: !!p.lovsangFyller,
    }));
}

router.get('/organisasjon', krev(null), json(async (req, res) => {
    res.json({
        ok: true,
        // Navnet folk kjenner menigheten ved, ikke standardnavnet «Showflow» (v1.100.1, samme regel som Lys får ved innloggingen).
        organisasjon: { navn: tenantsRepo.organisasjonsnavn(req.tenant.settings.siteNavn, req.tenant.navn), slug: req.tenant.slug, moduler: [...req.tenant.moduler].sort() },
        nokkel: { navn: req.orgNokkel.navn, omfang: req.orgNokkel.omfang },
    });
}));

router.get('/moter', krev('moter', 'moter'), json(async (req, res) => {
    // Uten periode: fra i dag og 90 dager fram.
    const fra = req.query.fra === undefined ? iDag() : String(req.query.fra);
    if (!gyldigDato(fra)) return feil(res, 400, 'periode');
    const til = req.query.til === undefined ? new Date(Date.parse(`${fra}T00:00:00Z`) + 90 * 86400000).toISOString().slice(0, 10) : String(req.query.til);
    if (!gyldigDato(til) || til < fra) return feil(res, 400, 'periode');
    if ((Date.parse(til) - Date.parse(fra)) / 86400000 > MAKS_DAGER) return feil(res, 400, 'periode');
    const [rader] = await pool.query(
        `SELECT id, dato, tid, tittel, notat, serie_id, plan_publisert, ovelse_dato, ovelse_tid, kalender_avlyst
           FROM meetings WHERE tenant_id = ? AND dato BETWEEN ? AND ? ORDER BY dato, tid, id LIMIT ?`,
        [req.tenant.id, fra, til, MAKS_MOTER]
    );
    res.json({ ok: true, fra, til, moter: rader.map((m) => moteKort(req, m)) });
}));

router.get('/moter/:id', krev('moter', 'moter'), json(async (req, res) => {
    const mote = await meetingsRepo.finn(req.tenant.id, req.params.id);
    if (!mote) return feil(res, 404, 'finnes-ikke');
    res.json({ ok: true, mote: await moteSvar(req, mote) });
}));

/** Ett møte som i `GET /moter/:id`. Skrive-API-et (apiSkriv.js) svarer med det samme etter en endring. */
async function moteSvar(req, mote) {
    const kjoreplan = harModul(req.tenant, 'kjoreplan');
    let bemanning = null;
    if (harModul(req.tenant, 'bemanning')) {
        const roller = await staffingRolesRepo.hentForMote(req.tenant.id, mote.id);
        const ider = [...new Set(mote.tildelinger.map((t) => t.userId))];
        const [personer] = ider.length ? await pool.query('SELECT id, navn FROM users WHERE tenant_id = ? AND id IN (?)', [req.tenant.id, ider]) : [[]];
        const navn = new Map(personer.map((p) => [p.id, p.navn]));
        bemanning = roller.map((r) => ({
            rolle: { id: r.id, navn: r.navn },
            personer: mote.tildelinger.filter((t) => t.roleId === r.id).map((t) => ({ id: t.userId, navn: navn.get(t.userId) || '', svar: t.svar })),
        }));
    }
    return {
        id: mote.id,
        dato: dato(mote.dato),
        tid: mote.tid || null,
        tittel: mote.tittel,
        informasjon: mote.notat,
        avlyst: mote.kalenderAvlyst,
        serieId: mote.serieId,
        planPublisert: mote.planPublisert,
        url: moteUrl(req, mote.id),
        kjoreplan: kjoreplan ? punkter(mote.kjoreplan, mote.tid) : null,
        ovelse: mote.ovelse ? { dato: dato(mote.ovelse.dato), tid: mote.ovelse.tid, punkter: kjoreplan ? punkter(mote.ovelse.punkter, mote.ovelse.tid) : null } : null,
        bemanning,
    };
}

router.get('/roller', krev('moter', 'bemanning', 'sondagsskole', 'mat'), json(async (req, res) => {
    const roller = await staffingRolesRepo.hentAlle(req.tenant.id);
    res.json({
        ok: true,
        roller: roller.map((r) => ({ id: r.id, navn: r.navn, gruppe: r.gruppe || null, matrolle: !!r.er_matrolle, musikerrolle: !!r.er_musikerrolle })),
    });
}));

router.get('/personer', krev('personer'), json(async (req, res) => {
    const [rader] = await pool.query(
        `SELECT id, navn, epost, telefon, rolle, ekstra_tilganger, status, sprak FROM users
          WHERE tenant_id = ? AND skjult = FALSE ORDER BY navn, id`,
        [req.tenant.id]
    );
    const [vanlige] = await pool.query(
        'SELECT v.user_id, v.role_id FROM user_vanlige_roller v JOIN users u ON u.id = v.user_id WHERE u.tenant_id = ? ORDER BY v.role_id', [req.tenant.id]);
    res.json({
        ok: true,
        personer: rader.map((p) => ({
            id: p.id, navn: p.navn, epost: p.epost, telefon: p.telefon || '',
            tilgang: [p.rolle, ...(p.ekstra_tilganger ? p.ekstra_tilganger.split(',') : [])],
            status: p.status, sprak: p.sprak || null,
            vanligeRoller: vanlige.filter((v) => v.user_id === p.id).map((v) => v.role_id),
        })),
    });
}));

router.get('/sanger', krev('sanger', 'sanger'), json(async (req, res) => {
    const [rader] = await pool.query(
        `SELECT id, tittel, artist, ccli_nummer, standard_toneart, standard_tempo_bpm, standard_taktart, arkivert
           FROM sanger WHERE tenant_id = ? ORDER BY tittel, id`,
        [req.tenant.id]
    );
    res.json({
        ok: true,
        sanger: rader.map((s) => ({
            id: s.id, tittel: s.tittel, artist: s.artist || '', ccli: s.ccli_nummer || '',
            toneart: s.standard_toneart || '', tempoBpm: s.standard_tempo_bpm || null, taktart: s.standard_taktart || '', arkivert: !!s.arkivert,
        })),
    });
}));

module.exports = router;
/** Grensene, til testene (API-dokumentasjonen skal si det samme). */
module.exports.GRENSER = { MAKS_PER_MINUTT, MAKS_FEIL_PER_MINUTT, MAKS_DAGER, MAKS_MOTER };
/** Til skrive-API-et (apiSkriv.js): samme nøkkelsjekk, samme feil og samme svar. */
module.exports.felles = { krev, feil, json, moteSvar, punkter };
