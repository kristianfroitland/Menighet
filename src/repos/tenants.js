const crypto = require('crypto');
const { pool } = require('../db');
const { krypter, dekrypter } = require('../krypto');
const moduler = require('../moduler');

function nyNokkel() {
    return crypto.randomBytes(20).toString('base64url');
}

const TENANT_SELECT = `
    SELECT t.id, t.slug, t.navn, t.status, t.custom_domain,
           t.demo_utloper, TIMESTAMPDIFF(MINUTE, NOW(), t.demo_utloper) AS demo_minutter_igjen,
           t.prove_utloper, TIMESTAMPDIFF(SECOND, NOW(), t.prove_utloper) AS prove_sekunder_igjen,
           t.vilkar_godtatt, t.vilkar_versjon, t.vilkar_godtatt_av,
           ts.site_navn, ts.site_undertekst, ts.mote_varighet_min, ts.kalender_domene,
           ts.feed_nokkel, ts.live_nokkel, ts.logo_url, ts.logo_url_negativ, ts.plan_toppbilde, ts.plan_logo, ts.plan_skjul, ts.farge_primaer, ts.farge_aksent, ts.paaminnelse_dager,
           ts.vis_merknader, ts.vis_autoscroll, ts.vis_programpanel, ts.vis_presentasjon,
           ts.vis_live_sluttanslag, ts.vis_live_nedtelling, ts.vis_live_notater, ts.vis_live_fremdrift,
           ts.ss_etikett_eldre, ts.ss_etikett_yngre, ts.ss_etikett_mat, ts.ss_etikett_notat,
           ts.krev_svar, ts.nye_planer_utkast,
           sso.google_aktivert, sso.google_client_id, sso.google_client_secret,
           sso.microsoft_aktivert, sso.microsoft_client_id, sso.microsoft_client_secret, sso.microsoft_tenant,
           (SELECT GROUP_CONCAT(CONCAT(m.niva, ':', m.modul)) FROM tenant_moduler_av m WHERE m.tenant_id = t.id) AS moduler_av
    FROM tenants t
    JOIN tenant_settings ts ON ts.tenant_id = t.id
    LEFT JOIN tenant_sso_config sso ON sso.tenant_id = t.id
`;

/**
 * basePath er '' når tenanten nås via sitt eget egendomene (alle lenker i
 * appen bygges relativt til roten da), eller '/t/<slug>' når den nås via
 * den delte installasjonens domene. brukesEgendomene forteller views/ruter
 * om de skal bygge absolutte lenker til DENNE tenantens eget domene når de
 * lenker til en ANNEN kontekst (f.eks. master-dashbordet linker hit).
 */
function tilTenantObjekt(rad, { viaCustomDomain } = {}) {
    return {
        id: rad.id,
        slug: rad.slug,
        navn: rad.navn,
        status: rad.status,
        customDomain: rad.custom_domain,
        // En demo fra /demo (v1.58): sperrer e-post, SSO, egendomene, import og
        // opplasting (middleware/tenant.js#demoSperre), og slettes når tiden er ute.
        demo: rad.demo_utloper ? { minutterIgjen: Number(rad.demo_minutter_igjen) } : null,
        // En prøveperiode fra salgssiden (v1.73, src/proveperiode.js): stengt når tiden er ute, uten eget domene.
        prove: rad.prove_utloper ? { utloper: rad.prove_utloper, utlopt: Number(rad.prove_sekunder_igjen) <= 0 } : null,
        // Vilkårene og databehandleravtalen godtatt da prøveperioden ble startet (v1.90). Null = ikke godtatt i appen.
        vilkar: rad.vilkar_godtatt ? { godtatt: rad.vilkar_godtatt, versjon: rad.vilkar_versjon, av: rad.vilkar_godtatt_av } : null,
        basePath: viaCustomDomain ? '' : `/t/${rad.slug}`,
        // Hvilke funksjoner organisasjonen har (v1.63, src/moduler.js): et Set med de
        // aktive, og hva som er slått av på hvert nivå (til skjemaene).
        moduler: moduler.aktive(moduler.tolkAv(rad.moduler_av)),
        modulerAv: moduler.tolkAv(rad.moduler_av),
        settings: {
            siteNavn: rad.site_navn,
            siteUndertekst: rad.site_undertekst,
            moteVarighetMin: rad.mote_varighet_min,
            kalenderDomene: rad.kalender_domene,
            feedNokkel: rad.feed_nokkel,
            liveNokkel: rad.live_nokkel,
            paaminnelseDager: rad.paaminnelse_dager,
            // Om bemanning skal bekreftes av den enkelte i det hele tatt.
            // Av = tildelinger opprettes ferdig bekreftet, se settTildelinger.
            krevSvar: !!rad.krev_svar,
            // En ny kjøreplan er utkast til den publiseres (v1.82, src/planUtkast.js).
            nyePlanerUtkast: !!rad.nye_planer_utkast,
            logoUrl: rad.logo_url,
            logoUrlNegativ: rad.logo_url_negativ,
            planToppbilde: rad.plan_toppbilde || null,
            planLogo: rad.plan_logo || null,
            planSkjul: rad.plan_skjul || '',
            fargePrimaer: rad.farge_primaer,
            fargeAksent: rad.farge_aksent,
            // Hva menigheten faktisk bruker. Se migrering 036 for hvorfor kun
            // de alltid-synlige tingene har bryter.
            visMerknader: !!rad.vis_merknader,
            visAutoscroll: !!rad.vis_autoscroll,
            visProgrampanel: !!rad.vis_programpanel,
            visPresentasjon: !!rad.vis_presentasjon,
            visLiveSluttanslag: !!rad.vis_live_sluttanslag,
            visLiveNedtelling: !!rad.vis_live_nedtelling,
            visLiveNotater: !!rad.vis_live_notater,
            visLiveFremdrift: !!rad.vis_live_fremdrift,
            // Søndagsskolen (migrering 041). Etikettene er kundens egne ord
            // for de tre tekstfeltene, siden «Tema stein på stein 5.-7.» ikke
            // er noe vi kunne funnet på.
            ssEtikettEldre: rad.ss_etikett_eldre,
            ssEtikettYngre: rad.ss_etikett_yngre,
            ssEtikettMat: rad.ss_etikett_mat,
            ssEtikettNotat: rad.ss_etikett_notat,
        },
        sso: {
            google: {
                aktivert: !!rad.google_aktivert,
                clientId: rad.google_client_id,
                clientSecret: dekrypter(rad.google_client_secret),
            },
            microsoft: {
                aktivert: !!rad.microsoft_aktivert,
                clientId: rad.microsoft_client_id,
                clientSecret: dekrypter(rad.microsoft_client_secret),
                tenant: rad.microsoft_tenant,
            },
        },
    };
}

/** Slår opp en tenant + settings + SSO-config via slug. Brukes av tenant-middlewaren (delt domene). */
async function hentTenantVedSlug(slug) {
    const [rader] = await pool.query(TENANT_SELECT + ' WHERE t.slug = ?', [slug]);
    const rad = rader[0];
    return rad ? tilTenantObjekt(rad, { viaCustomDomain: false }) : null;
}

/** Slår opp en tenant via numerisk id (f.eks. fra session.user.tenantId). */
async function hentTenantVedId(id) {
    const [rader] = await pool.query(TENANT_SELECT + ' WHERE t.id = ?', [id]);
    const rad = rader[0];
    return rad ? tilTenantObjekt(rad, { viaCustomDomain: false }) : null;
}

/** Slår opp en tenant via egendomene (case-insensitivt, matcher Host-headeren). */
async function hentTenantVedCustomDomain(hostname) {
    const [rader] = await pool.query(TENANT_SELECT + ' WHERE LOWER(t.custom_domain) = LOWER(?)', [hostname]);
    const rad = rader[0];
    return rad ? tilTenantObjekt(rad, { viaCustomDomain: true }) : null;
}

// Domenesuffikser reservert av RFC 2606 (aldri ekte internett-domener) —
// pluss appens egne, som aldri skal kunne «eies» av en tenant.
const RESERVERTE_SUFFIKSER = ['.local', '.localhost', '.test', '.invalid', '.example'];

function erIpAdresse(streng) {
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(streng)) return true; // IPv4
    if (streng.includes(':')) return true; // IPv6 — et ekte DNS-navn har aldri kolon
    return false;
}

/**
 * Validerer og normaliserer et egendomene-forsøk.
 *
 * `egneVerter` er settet av vertsnavn DENNE installasjonen selv svarer på
 * AKKURAT NÅ (typisk `req.hostname` fra selve forespørselen, se
 * `src/routes/adminUrl.js`) — bevisst ikke en fast liste, siden appen ikke
 * kjenner sitt eget produksjonsdomene på forhånd, og en fast liste ville
 * vært feil i utvikling (127.0.0.1/localhost) og lett å glemme å oppdatere
 * ved flytting til nytt domene.
 *
 * **Hvorfor dette finnes (funnet ved faktisk testing, ikke kodelesing):**
 * uten denne sjekken kunne en organisasjons EGEN admin registrere
 * installasjonens eget vertsnavn (i test: «127.0.0.1») som «sitt» egendomene.
 * Fra det øyeblikket gikk HELE den organisasjonens tenant-router på det
 * navnet (se host-mellomvaren i server.js) — master-panelet ble
 * utilgjengelig, og en HELT ANNEN, urelatert organisasjons allerede
 * innloggede admin ble kastet ut og kunne ikke logge inn igjen selv med
 * riktig passord, fordi navnet nå pekte på feil organisasjons ruter.
 *
 * Returnerer den normaliserte strengen (tom streng = fjern egendomenet),
 * eller `null` hvis forsøket skal avvises.
 */
function normaliserEgendomene(raaVerdi, egneVerter) {
    const d = String(raaVerdi || '').trim().toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '')   // en sti etter domenet er ikke en del av domenet
        .replace(/:\d+$/, '');  // en portspesifikasjon er ikke en del av domenet
    if (!d) return '';
    if (d.length > 255) return null;
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d)) return null;
    if (erIpAdresse(d)) return null;
    if (d === 'localhost' || RESERVERTE_SUFFIKSER.some((suffiks) => d.endsWith(suffiks))) return null;
    if (egneVerter && egneVerter.has(d)) return null;
    return d;
}

/**
 * Bytter organisasjonens felles feed-nøkkel. Slår av ALLE kalenderlenker laget
 * før 1.44 (de brukte den, pluss `person=`). De personlige lenkene fra 1.44
 * har egen nøkkel per person og påvirkes ikke. Se src/routes/feed.js.
 */
async function byttFeedNokkel(tenantId) {
    await pool.query('UPDATE tenant_settings SET feed_nokkel = ? WHERE tenant_id = ?', [nyNokkel(), tenantId]);
}

async function settCustomDomain(tenantId, domain, egneVerter) {
    const normalisert = normaliserEgendomene(domain, egneVerter);
    if (normalisert === null) return false;
    await pool.query('UPDATE tenants SET custom_domain = ? WHERE id = ?', [normalisert || null, tenantId]);
    return true;
}

// Adressen i /t/<slug>/. Samme regel ved opprettelse og ved bytte.
const SLUG_REGEX = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// Kalenderdomenet står i hver kalenderoppførings UID (meeting-<id>@<slug>.<domene>)
// og i PRODID — et mellomrom eller en @ der gir en ødelagt kalenderfil.
const KALENDERDOMENE_REGEX = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
// «demo-» er reservert for demoene (v1.58): en utløpt demoadresse sender til /demo, og
// en ekte organisasjon skal aldri kunne forveksles med en.
const gyldigSlug = (s) => SLUG_REGEX.test(s) && s.length <= 64 && !s.startsWith('demo-');
const gyldigKalenderdomene = (d) => KALENDERDOMENE_REGEX.test(d) && d.length <= 255;

/**
 * Leser og sjekker skjemaet for én organisasjon i master-panelet (v1.52). Ren
 * funksjon. `feil` er en liste med koder — ruten gjør dem om til tekst.
 */
function tolkOrganisasjon(felt) {
    const tekst = (navn) => String(felt[navn] || '').trim();
    const verdier = {
        navn: tekst('navn'),
        slug: tekst('slug').toLowerCase(),
        siteNavn: tekst('siteNavn'),
        siteUndertekst: tekst('siteUndertekst'),
        kalenderDomene: tekst('kalenderDomene').toLowerCase(),
        moteVarighetMin: Number(tekst('moteVarighetMin')),
    };
    const feil = [];
    if (!verdier.navn || verdier.navn.length > 255) feil.push('navn');
    if (!gyldigSlug(verdier.slug)) feil.push('slug');
    if (!verdier.siteNavn || verdier.siteNavn.length > 255) feil.push('siteNavn');
    if (verdier.siteUndertekst.length > 255) feil.push('siteUndertekst');
    if (!gyldigKalenderdomene(verdier.kalenderDomene)) feil.push('kalenderDomene');
    const v = verdier.moteVarighetMin;
    if (!Number.isInteger(v) || v < 15 || v > 1440) feil.push('varighet');
    return { verdier, feil };
}

/**
 * Adressebytter og nye organisasjoner tar samme navngitte lås (v1.52). Sjekken
 * «ledig både i tenants og i historikken» går over to tabeller, så uten lås kunne
 * to samtidige endringer begge se adressen som ledig. Første versjon ga dessuten
 * VRANGLÅS: to DELETE-er av en historikkrad som ikke fantes tok hver sin gap-lås,
 * og INSERT-ene ventet på hverandre (fanget av testen med Promise.all).
 * Låsen hører til tilkoblingen og MÅ slippes før den går tilbake til poolen.
 */
const SLUG_LAAS = 'teknikerkalender:slug';
async function medSlugLaas(tilkobling, arbeid) {
    const [[{ fikk }]] = await tilkobling.query('SELECT GET_LOCK(?, 10) AS fikk', [SLUG_LAAS]);
    if (Number(fikk) !== 1) throw new Error('Fikk ikke låsen for adresser innen 10 s');
    try {
        return await arbeid();
    } finally {
        await tilkobling.query('SELECT RELEASE_LOCK(?)', [SLUG_LAAS]);
    }
}

/**
 * Lagrer en organisasjon fra master-panelet (v1.52). Byttes adressen, huskes den
 * gamle i tenant_slug_historikk, så gamle lenker sendes videre (resolveTenant).
 *
 * En adresse er opptatt når en ANNEN organisasjon har den nå eller har hatt den —
 * de gamle lenkene til den andre skal aldri havne her. Tilbake til en av sine EGNE
 * gamle adresser er lov; den er da ikke lenger «gammel».
 *
 * Returnerer { ok: true, gammelSlug } (null uten bytte), eller { ok: false, feil }
 * med 'finnes-ikke' / 'slug-opptatt'.
 */
async function oppdaterOrganisasjon(tenantId, { navn, slug, siteNavn, siteUndertekst, kalenderDomene, moteVarighetMin }) {
    const tilkobling = await pool.getConnection();
    try {
        return await medSlugLaas(tilkobling, () => lagreOrganisasjon(tilkobling, tenantId,
            { navn, slug, siteNavn, siteUndertekst, kalenderDomene, moteVarighetMin }));
    } finally {
        tilkobling.release();
    }
}

async function lagreOrganisasjon(tilkobling, tenantId, { navn, slug, siteNavn, siteUndertekst, kalenderDomene, moteVarighetMin }) {
    try {
        await tilkobling.beginTransaction();
        const [[naa]] = await tilkobling.query('SELECT slug FROM tenants WHERE id = ? FOR UPDATE', [tenantId]);
        if (!naa) {
            await tilkobling.rollback();
            return { ok: false, feil: 'finnes-ikke' };
        }
        const byttet = naa.slug !== slug;
        if (byttet) {
            const [[opptatt]] = await tilkobling.query(
                `SELECT (SELECT COUNT(*) FROM tenants WHERE slug = ? AND id <> ?)
                      + (SELECT COUNT(*) FROM tenant_slug_historikk WHERE slug = ? AND tenant_id <> ?) AS n`,
                [slug, tenantId, slug, tenantId]
            );
            if (Number(opptatt.n) > 0) {
                await tilkobling.rollback();
                return { ok: false, feil: 'slug-opptatt' };
            }
            await tilkobling.query('DELETE FROM tenant_slug_historikk WHERE slug = ? AND tenant_id = ?', [slug, tenantId]);
            await tilkobling.query('INSERT INTO tenant_slug_historikk (slug, tenant_id) VALUES (?, ?)', [naa.slug, tenantId]);
        }
        await tilkobling.query('UPDATE tenants SET navn = ?, slug = ? WHERE id = ?', [navn, slug, tenantId]);
        await tilkobling.query(
            'UPDATE tenant_settings SET site_navn = ?, site_undertekst = ?, kalender_domene = ?, mote_varighet_min = ? WHERE tenant_id = ?',
            [siteNavn, siteUndertekst, kalenderDomene, moteVarighetMin, tenantId]
        );
        await tilkobling.commit();
        return { ok: true, gammelSlug: byttet ? naa.slug : null };
    } catch (feil) {
        await tilkobling.rollback();
        // Skal ikke skje med låsen, men en unik nøkkel er siste skanse.
        if (feil.code === 'ER_DUP_ENTRY') return { ok: false, feil: 'slug-opptatt' };
        throw feil;
    }
}

/** Den nåværende adressen for en gammel adresse, eller null (v1.52). */
async function nySlugFor(gammelSlug) {
    const [[rad]] = await pool.query(
        'SELECT t.slug FROM tenant_slug_historikk h JOIN tenants t ON t.id = h.tenant_id WHERE h.slug = ?',
        [gammelSlug]
    );
    return rad ? rad.slug : null;
}

/** Organisasjonens tidligere adresser, nyeste først (vises i master-panelet). */
async function hentSlugHistorikk(tenantId) {
    const [rader] = await pool.query(
        'SELECT slug, endret FROM tenant_slug_historikk WHERE tenant_id = ? ORDER BY endret DESC, slug',
        [tenantId]
    );
    return rader;
}

/**
 * Navnet og undertittelen brukerne ser — i topplinja, e-post, PDF og kalendernavnet.
 * Organisasjonens egen admin endrer dem under Merkevare (v1.52; før bare i databasen).
 * Returnerer false ved tomt eller for langt navn.
 */
async function lagreVisningsnavn(tenantId, { siteNavn, siteUndertekst }) {
    const navn = String(siteNavn || '').trim();
    const undertekst = String(siteUndertekst || '').trim();
    if (!navn || navn.length > 255 || undertekst.length > 255) return false;
    await pool.query('UPDATE tenant_settings SET site_navn = ?, site_undertekst = ? WHERE tenant_id = ?', [navn, undertekst, tenantId]);
    return true;
}

/** Alle EKTE organisasjoner — demoene (v1.58) holdes utenfor master-panelets liste. */
async function listAlle() {
    const [rader] = await pool.query(
        `SELECT t.id, t.slug, t.navn, t.status, t.opprettet, t.custom_domain, t.prove_utloper,
                (SELECT COUNT(*) FROM users u WHERE u.tenant_id = t.id) AS antall_brukere
         FROM tenants t WHERE t.demo_utloper IS NULL ORDER BY t.opprettet DESC`
    );
    return rader;
}

/**
 * Fører at vilkårene og databehandleravtalen er godtatt (v1.90): tidspunktet, versjonene og hvem som trykket.
 * Bare første gang: en senere start av samme organisasjon skal ikke flytte tidspunktet avtalen ble inngått.
 */
async function settVilkarGodtatt(tenantId, versjon, av) {
    const [r] = await pool.query(
        'UPDATE tenants SET vilkar_godtatt = NOW(), vilkar_versjon = ?, vilkar_godtatt_av = ? WHERE id = ? AND vilkar_godtatt IS NULL',
        [String(versjon).slice(0, 80), String(av).slice(0, 400), tenantId]
    );
    return r.affectedRows === 1;
}

/** Antall demoer som fortsatt lever (v1.58). */
async function antallAktiveDemoer() {
    const [[{ antall }]] = await pool.query('SELECT COUNT(*) AS antall FROM tenants WHERE demo_utloper > NOW()');
    return Number(antall);
}

/** Gjør en NY organisasjon til demo, som utløper om `timer` timer. */
async function settDemo(tenantId, timer) {
    await pool.query('UPDATE tenants SET demo_utloper = NOW() + INTERVAL ? HOUR WHERE id = ?', [timer, tenantId]);
}

/**
 * Demoer som er gått ut på tid. Vilkåret står i spørringen: en ekte organisasjon
 * (demo_utloper NULL) kommer aldri med, uansett hva kalleren gjør.
 */
async function hentUtlopteDemoer() {
    const [rader] = await pool.query('SELECT id FROM tenants WHERE demo_utloper IS NOT NULL AND demo_utloper <= NOW()');
    return rader.map((r) => r.id);
}

/**
 * En demo som feilet underveis mens den ble laget (v1.58). «demo-» er reservert
 * (gyldigSlug), så vilkåret på adressen treffer aldri en ekte organisasjon — heller
 * ikke før demo_utloper er satt.
 */
async function forkastNyDemo(tenantId) {
    await pool.query("DELETE FROM tenants WHERE id = ? AND slug LIKE 'demo-%'", [tenantId]);
}

async function slettUtloptDemo(tenantId) {
    const [r] = await pool.query('DELETE FROM tenants WHERE id = ? AND demo_utloper IS NOT NULL AND demo_utloper <= NOW()', [tenantId]);
    return r.affectedRows === 1;
}

// ---------- Prøveperioder (v1.73, src/proveperiode.js) ----------

async function settProve(tenantId, dager) {
    await pool.query("UPDATE tenants SET prove_utloper = NOW() + INTERVAL ? DAY, prove_varslet = '' WHERE id = ?", [dager, tenantId]);
}

/** MSP-admin gjør prøveperioden om til lisens: organisasjonen er en vanlig kunde. Usann uten prøveperiode. */
async function gjorTilLisens(tenantId) {
    const [r] = await pool.query("UPDATE tenants SET prove_utloper = NULL, prove_varslet = '' WHERE id = ? AND prove_utloper IS NOT NULL", [tenantId]);
    return r.affectedRows === 1;
}

/** Forlenger fra i dag eller fra slutten, det som er senest, og påminnelsene kan komme igjen. */
async function forlengProve(tenantId, dager) {
    const [r] = await pool.query(
        "UPDATE tenants SET prove_utloper = GREATEST(prove_utloper, NOW()) + INTERVAL ? DAY, prove_varslet = '' WHERE id = ? AND prove_utloper IS NOT NULL",
        [dager, tenantId]
    );
    return r.affectedRows === 1;
}

/** Prøveperioder som går ut innen `dager`, uten påminnelsen `merke` ennå. */
async function proverForPaaminnelse(merke, dager) {
    const [rader] = await pool.query(
        `SELECT id FROM tenants WHERE prove_utloper IS NOT NULL AND prove_utloper > NOW()
            AND prove_utloper <= NOW() + INTERVAL ? DAY AND NOT FIND_IN_SET(?, prove_varslet)`, [dager, merke]
    );
    return rader.map((r) => r.id);
}

/** Merker påminnelsen som sendt FØR den sendes, så to kjøringer aldri sender den samme. Sann for den som fikk den. */
async function merkProveVarslet(tenantId, merke) {
    const [r] = await pool.query(
        "UPDATE tenants SET prove_varslet = CONCAT_WS(',', NULLIF(prove_varslet, ''), ?) WHERE id = ? AND prove_utloper IS NOT NULL AND NOT FIND_IN_SET(?, prove_varslet)",
        [merke, tenantId, merke]
    );
    return r.affectedRows === 1;
}

/** Prøveperioder som gikk ut for mer enn `dagerEtter` dager siden. Vilkåret står i spørringen. */
async function proverTilSletting(dagerEtter) {
    const [rader] = await pool.query('SELECT id FROM tenants WHERE prove_utloper IS NOT NULL AND prove_utloper <= NOW() - INTERVAL ? DAY', [dagerEtter]);
    return rader.map((r) => r.id);
}

async function slettUtloptProve(tenantId, dagerEtter) {
    const [r] = await pool.query('DELETE FROM tenants WHERE id = ? AND prove_utloper IS NOT NULL AND prove_utloper <= NOW() - INTERVAL ? DAY', [tenantId, dagerEtter]);
    return r.affectedRows === 1;
}

/** Oppretter en ny tenant + tilhørende settings-rad med genererte nøkler. */
async function opprett({ slug, navn, kalenderDomene, opprettetAv }) {
    const tilkobling = await pool.getConnection();
    try {
        return await medSlugLaas(tilkobling, () => opprettMedTilkobling(tilkobling, { slug, navn, kalenderDomene, opprettetAv }));
    } finally {
        tilkobling.release();
    }
}

async function opprettMedTilkobling(tilkobling, { slug, navn, kalenderDomene, opprettetAv }) {
    try {
        await tilkobling.beginTransaction();
        // En annen organisasjons GAMLE adresse er også opptatt (v1.52): ellers ville
        // de gamle lenkene til den ført til denne nye organisasjonens innlogging.
        const [[gammel]] = await tilkobling.query('SELECT 1 AS finnes FROM tenant_slug_historikk WHERE slug = ?', [slug]);
        if (gammel) throw Object.assign(new Error('Adressen er en annen organisasjons tidligere adresse'), { code: 'ER_DUP_ENTRY' });
        const [resultat] = await tilkobling.query(
            'INSERT INTO tenants (slug, navn, opprettet_av) VALUES (?, ?, ?)',
            [slug, navn, opprettetAv]
        );
        const tenantId = resultat.insertId;
        await tilkobling.query(
            `INSERT INTO tenant_settings (tenant_id, kalender_domene, feed_nokkel, live_nokkel)
             VALUES (?, ?, ?, ?)`,
            [tenantId, kalenderDomene, nyNokkel(), nyNokkel()]
        );
        await tilkobling.query('INSERT INTO tenant_sso_config (tenant_id) VALUES (?)', [tenantId]);
        // Tilleggene som er av til MSP-admin slår dem på (Lys, v1.99).
        for (const modul of require('../moduler').STANDARD_AV) {
            await tilkobling.query("INSERT INTO tenant_moduler_av (tenant_id, modul, niva) VALUES (?, ?, 'master')", [tenantId, modul]);
        }
        await tilkobling.commit();
        return tenantId;
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    }
}

const HEX_FARGE_REGEX = /^#[0-9a-fA-F]{6}$/;

async function settNyePlanerUtkast(tenantId, utkast) {
    await pool.query('UPDATE tenant_settings SET nye_planer_utkast = ? WHERE tenant_id = ?', [utkast ? 1 : 0, tenantId]);
}

async function settPaaminnelseDager(tenantId, dager) {
    await pool.query('UPDATE tenant_settings SET paaminnelse_dager = ? WHERE tenant_id = ?', [dager, tenantId]);
}

const PLANBILDE_KOLONNE = { toppbilde: 'plan_toppbilde', logo: 'plan_logo' };

async function settPlanbilde(tenantId, type, fil) {
    await pool.query(`UPDATE tenant_settings SET ${PLANBILDE_KOLONNE[type]} = ? WHERE tenant_id = ?`, [fil, tenantId]);
}

async function settPlanSkjul(tenantId, verdier) {
    await pool.query('UPDATE tenant_settings SET plan_skjul = ? WHERE tenant_id = ?', [verdier.join(','), tenantId]);
}

async function lagreMerkevare(tenantId, { logoUrl, logoUrlNegativ, fargePrimaer, fargeAksent }) {
    const gyldigPrimaer = HEX_FARGE_REGEX.test(fargePrimaer || '') ? fargePrimaer : null;
    const gyldigAksent = HEX_FARGE_REGEX.test(fargeAksent || '') ? fargeAksent : null;
    await pool.query(
        'UPDATE tenant_settings SET logo_url = ?, logo_url_negativ = ?, farge_primaer = ?, farge_aksent = ? WHERE tenant_id = ?',
        [logoUrl || null, logoUrlNegativ || null, gyldigPrimaer, gyldigAksent, tenantId]
    );
}

/**
 * Sletter en organisasjon for godt (v1.53) — og bare en SUSPENDERT. Vilkåret står i
 * spørringen, ikke bare i ruten, så en organisasjon som ble aktivert igjen i mellomtiden
 * aldri slettes. Alt i databasen følger med (ON DELETE CASCADE, feilloggen får NULL);
 * filene på disk slettes av kalleren (vedlegg.fjernOrganisasjonensFiler).
 */
async function slettOrganisasjon(tenantId) {
    const [r] = await pool.query("DELETE FROM tenants WHERE id = ? AND status = 'suspended'", [tenantId]);
    return r.affectedRows === 1;
}

async function settStatus(id, status) {
    await pool.query('UPDATE tenants SET status = ? WHERE id = ?', [status, id]);
}

async function hentSsoAllowlist(tenantId) {
    const [epostRader] = await pool.query('SELECT epost FROM tenant_sso_allowed_emails WHERE tenant_id = ?', [tenantId]);
    const [domeneRader] = await pool.query('SELECT domene FROM tenant_sso_allowed_domains WHERE tenant_id = ?', [tenantId]);
    return {
        eposter: epostRader.map((r) => r.epost),
        domener: domeneRader.map((r) => r.domene),
    };
}

/** Som hentSsoAllowlist, men med rad-id-er med — til admin-UI-et for å kunne fjerne enkeltrader. */
async function hentSsoAllowlistMedId(tenantId) {
    const [epostRader] = await pool.query('SELECT id, epost FROM tenant_sso_allowed_emails WHERE tenant_id = ? ORDER BY epost', [tenantId]);
    const [domeneRader] = await pool.query('SELECT id, domene FROM tenant_sso_allowed_domains WHERE tenant_id = ? ORDER BY domene', [tenantId]);
    return { eposter: epostRader, domener: domeneRader };
}

async function leggTilSsoEpost(tenantId, epost) {
    await pool.query('INSERT IGNORE INTO tenant_sso_allowed_emails (tenant_id, epost) VALUES (?, ?)', [tenantId, epost]);
}

async function leggTilSsoDomene(tenantId, domene) {
    await pool.query('INSERT IGNORE INTO tenant_sso_allowed_domains (tenant_id, domene) VALUES (?, ?)', [tenantId, domene]);
}

async function fjernSsoEpost(tenantId, id) {
    await pool.query('DELETE FROM tenant_sso_allowed_emails WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}

async function fjernSsoDomene(tenantId, id) {
    await pool.query('DELETE FROM tenant_sso_allowed_domains WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}

async function lagreSsoConfig(tenantId, { googleAktivert, googleClientId, googleClientSecret, microsoftAktivert, microsoftClientId, microsoftClientSecret, microsoftTenant }) {
    await pool.query(
        `UPDATE tenant_sso_config SET
            google_aktivert = ?, google_client_id = ?, google_client_secret = ?,
            microsoft_aktivert = ?, microsoft_client_id = ?, microsoft_client_secret = ?, microsoft_tenant = ?
         WHERE tenant_id = ?`,
        [
            googleAktivert,
            googleClientId || null,
            krypter(googleClientSecret) || null,
            microsoftAktivert,
            microsoftClientId || null,
            krypter(microsoftClientSecret) || null,
            microsoftTenant || null,
            tenantId,
        ]
    );
}

// Notestativet hører til modulen Sanger, live-visningen til Kjøreplan (v1.63).
const VISNINGSVALG_NOTESTATIV = ['vis_merknader', 'vis_autoscroll', 'vis_programpanel', 'vis_presentasjon'];
const VISNINGSVALG_LIVE = ['vis_live_sluttanslag', 'vis_live_nedtelling', 'vis_live_notater', 'vis_live_fremdrift'];
const VISNINGSVALG = [...VISNINGSVALG_NOTESTATIV, ...VISNINGSVALG_LIVE];

/**
 * Lagrer hvilke deler av Notestativet og live-visningen menigheten bruker.
 *
 * Kolonnenavnene kommer fra listen over, ALDRI fra skjemaet — feltnavn rett
 * inn i en SQL-setning ville vært en åpen dør. `valgte` er bare et sett med
 * de som var krysset av. `berorte` er kolonnene skjemaet faktisk viste (v1.63): en
 * gruppe som var skjult fordi modulen er av, skal ikke slås av av at den manglet.
 */
async function settVisningsvalg(tenantId, valgte, berorte = VISNINGSVALG) {
    const pa = new Set(valgte || []);
    const kolonner = VISNINGSVALG.filter((k) => berorte.includes(k));
    if (kolonner.length === 0) return;
    const settDeler = kolonner.map((kolonne) => `${kolonne} = ?`).join(', ');
    const verdier = kolonner.map((kolonne) => (pa.has(kolonne) ? 1 : 0));
    await pool.query(
        `UPDATE tenant_settings SET ${settDeler} WHERE tenant_id = ?`,
        [...verdier, tenantId]
    );
}


/**
 * Slår ja/nei-svar på bemanning av eller på for hele menigheten.
 *
 * Når det slås AV ryddes de som står ubesvart framover — ellers ville de blitt
 * hengende som «?» i en menighet som nettopp har sagt at de ikke bruker svar,
 * uten noe sted å svare fra siden grensesnittet er borte.
 *
 * To bevisste avgrensninger:
 *  - Kun `venter` røres. Har noen sagt NEI, blir det stående; å gjøre et avslag
 *    om til et ja ville satt noen opp på en vakt de uttrykkelig har takket nei
 *    til, og det er verre enn et gjenstående spørsmålstegn.
 *  - Kun møter fra i dag og framover. Historikken forblir det som faktisk
 *    skjedde.
 */
/**
 * Hva som er slått av på ett nivå (v1.63): 'master' (MSP-admin) eller 'org' (kundens
 * admin). Erstatter hele lista for nivået. Ukjente moduler siles bort. På `org` siles også
 * det master allerede har slått av: organisasjonen kan bare skjule noe den HAR.
 */
async function settModulerAv(tenantId, niva, av) {
    if (niva !== 'master' && niva !== 'org') throw new Error(`ukjent nivå: ${niva}`);
    let liste = [...new Set((Array.isArray(av) ? av : [av]).filter(moduler.gyldig))];
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        if (niva === 'org') {
            const [master] = await tilkobling.query(
                "SELECT modul FROM tenant_moduler_av WHERE tenant_id = ? AND niva = 'master' FOR UPDATE", [tenantId]);
            const masterAv = new Set(master.map((r) => r.modul));
            liste = liste.filter((m) => !masterAv.has(m));
        }
        await tilkobling.query('DELETE FROM tenant_moduler_av WHERE tenant_id = ? AND niva = ?', [tenantId, niva]);
        for (const modul of liste) {
            await tilkobling.query('INSERT INTO tenant_moduler_av (tenant_id, modul, niva) VALUES (?, ?, ?)', [tenantId, modul, niva]);
        }
        await tilkobling.commit();
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
    return liste;
}

/** Aktive moduler for hver organisasjon som har slått noe av (til bakgrunnsjobbene). Map id → Set. */
async function hentModulerForAlle() {
    const [rader] = await pool.query('SELECT tenant_id, niva, modul FROM tenant_moduler_av');
    const av = new Map();
    for (const r of rader) {
        if (!av.has(r.tenant_id)) av.set(r.tenant_id, { master: [], org: [] });
        if (moduler.gyldig(r.modul)) av.get(r.tenant_id)[r.niva].push(r.modul);
    }
    const ut = new Map();
    for (const [id, a] of av) ut.set(id, moduler.aktive(a));
    return ut;
}

/**
 * Navnet personen kjenner organisasjonen ved (v1.99, til Lys): visningsnavnet, med mindre det er standardnavnet «Showflow»
 * fra migrering 057 (som sier ingenting om hvem det er), ellers organisasjonens navn. Samme regel som valget i konto.js.
 */
function organisasjonsnavn(siteNavn, navn) {
    return siteNavn && siteNavn !== 'Showflow' ? siteNavn : navn;
}

/** Organisasjonene blant `ider` med en prøveperiode som er ute (v1.99: Lys kan ikke kobles til dem). */
async function utlopteProver(ider) {
    if (!ider || ider.length === 0) return new Set();
    const [rader] = await pool.query('SELECT id FROM tenants WHERE id IN (?) AND prove_utloper IS NOT NULL AND prove_utloper <= NOW()', [ider]);
    return new Set(rader.map((r) => r.id));
}

/** For en bakgrunnsjobb: har organisasjonen `modul`? En som ikke står i kartet, har alt. */
function harModulIKart(kart, tenantId, modul) {
    const sett = kart.get(tenantId);
    return !sett || sett.has(modul);
}

async function settKrevSvar(tenantId, krevSvar) {
    await pool.query(
        'UPDATE tenant_settings SET krev_svar = ? WHERE tenant_id = ?',
        [krevSvar ? 1 : 0, tenantId]
    );
    if (krevSvar) return { ryddet: 0 };

    const [res] = await pool.query(
        `UPDATE tildelinger t
           JOIN meetings m ON m.id = t.meeting_id
            SET t.svar = 'bekreftet', t.svar_tidspunkt = NOW()
          WHERE m.tenant_id = ? AND t.svar = 'venter' AND m.dato >= CURDATE()`,
        [tenantId]
    );
    return { ryddet: res.affectedRows || 0 };
}

/**
 * Hva en NY tildeling skal starte som. Ett sted, slik at ingen innsettingssti
 * kan glemme innstillingen og etterlate rader som står «venter» i en menighet
 * der det ikke finnes noe sted å svare.
 */
async function startsvarFor(tenantId) {
    const [rader] = await pool.query(
        'SELECT krev_svar FROM tenant_settings WHERE tenant_id = ?',
        [tenantId]
    );
    return rader.length && !rader[0].krev_svar ? 'bekreftet' : 'venter';
}

/**
 * Menighetens egne ord for søndagsskolens fire tekstkolonner.
 *
 * Kolonnenavnene kommer fra denne funksjonen, aldri fra skjemaet — et feltnavn
 * rett inn i en UPDATE ville vært en åpen dør.
 */
async function settSondagsskoleEtiketter(tenantId, { eldre, yngre, mat, notat }) {
    const rens = (v, standard) => (String(v || '').trim() || standard).slice(0, 80);
    await pool.query(
        `UPDATE tenant_settings
            SET ss_etikett_eldre = ?, ss_etikett_yngre = ?, ss_etikett_mat = ?, ss_etikett_notat = ?
          WHERE tenant_id = ?`,
        [rens(eldre, 'Tema eldre'), rens(yngre, 'Tema yngre'),
         rens(mat, 'Mat'), rens(notat, 'Notat'), tenantId]
    );
}

module.exports = {
    settSondagsskoleEtiketter,
    settVisningsvalg,
    VISNINGSVALG_NOTESTATIV,
    VISNINGSVALG_LIVE,
    settModulerAv,
    hentModulerForAlle,
    harModulIKart,
    utlopteProver,
    organisasjonsnavn,
    settKrevSvar,
    settNyePlanerUtkast,
    startsvarFor,
    VISNINGSVALG,
    hentTenantVedSlug,
    hentTenantVedId,
    hentTenantVedCustomDomain,
    settCustomDomain,
    byttFeedNokkel,
    normaliserEgendomene,
    listAlle,
    settProve,
    settVilkarGodtatt,
    gjorTilLisens,
    forlengProve,
    proverForPaaminnelse,
    merkProveVarslet,
    proverTilSletting,
    slettUtloptProve,
    antallAktiveDemoer,
    settDemo,
    hentUtlopteDemoer,
    slettUtloptDemo,
    forkastNyDemo,
    opprett,
    settStatus,
    SLUG_REGEX,
    gyldigSlug,
    gyldigKalenderdomene,
    tolkOrganisasjon,
    oppdaterOrganisasjon,
    slettOrganisasjon,
    nySlugFor,
    hentSlugHistorikk,
    lagreVisningsnavn,
    hentSsoAllowlist,
    hentSsoAllowlistMedId,
    leggTilSsoEpost,
    leggTilSsoDomene,
    fjernSsoEpost,
    fjernSsoDomene,
    lagreSsoConfig,
    lagreMerkevare,
    settPlanbilde,
    settPlanSkjul,
    settPaaminnelseDager,
};
