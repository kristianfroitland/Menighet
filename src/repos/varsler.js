const { pool } = require('../db');
const { lagVarselTekst } = require('../varseltekst');
const { lagOversetter } = require('../i18n');

// Teksten som lagres i `tekst` (reserve og sammenligning) er alltid norsk.
const norsk = lagOversetter('nb');

/**
 * Varsler til bjella oppe til høyre. Ett varsel er alltid rettet mot én
 * bruker; skal flere varsles om det samme, opprettes én rad per mottaker.
 */

// Hvor mange varsler nedtrekket viser. Resten finnes på /varsler.
const ANTALL_I_NEDTREKK = 8;

/**
 * Oppretter ett varsel. Varsler man seg selv (du la deg selv på et møte,
 * du nevnte deg selv i et notat), droppes det — det er støy, ikke nyhet.
 *
 * `nokkel` + `verdier` er selve varselet (teksten lages på leserens språk, se
 * src/varseltekst.js). `tekst` fylles med den norske setningen, som reserve.
 */
async function opprett(tenantId, { userId, fraUserId, type, nokkel, verdier, tekst, lenke }) {
    if (!userId) return;
    if (fraUserId && Number(fraUserId) === Number(userId)) return;
    const norskTekst = nokkel ? lagVarselTekst({ nokkel, verdier }, norsk) : String(tekst || '');
    // Bare til en person i organisasjonen, og aldri til en gjest (v1.109): de logger aldri inn, og bjella ville bare
    // fylt seg opp. Én spørring, så det er ingen luke mellom sjekken og innsettingen.
    const [ny] = await pool.query(
        `INSERT INTO varsler (tenant_id, user_id, fra_user_id, type, nokkel, verdier, tekst, lenke)
         SELECT ?, u.id, ?, ?, ?, ?, ?, ? FROM users u WHERE u.id = ? AND u.tenant_id = ? AND u.status <> 'gjest'`,
        [tenantId, fraUserId || null, type, nokkel || null, verdier ? JSON.stringify(verdier) : null,
            norskTekst.slice(0, 500), lenke ? lenke.slice(0, 500) : null, userId, tenantId]
    );
    if (!ny.affectedRows) return;

    // Push henges på HER, ikke i hvert enkelt kallsted i varsling.js. Hvert
    // eneste varsel i appen går gjennom denne funksjonen, så da kan ingen
    // varseltype bli glemt — heller ikke en som legges til senere.
    //
    // Med vilje uten await: at en telefon ikke kunne nås skal aldri velte
    // handlingen som utløste varselet. Feil logges inne i push.send().
    sendPush(tenantId, userId, { nokkel, verdier, tekst: norskTekst }, lenke, ny.insertId);
}

/**
 * Det et trykk på push-varselet åpner (v1.96.1): `<organisasjonen>/varsler/<id>`, som merker varselet lest og sender
 * videre til saken. Før åpnet trykket saken direkte, og varselet ble stående ulest i bjella. Organisasjonens del av
 * adressen står først i lenka (`/t/<navn>`, eller ingenting på et eget domene). Uten lenke: som før.
 */
function pushLenke(lenke, id) {
    if (!lenke || !id) return lenke || '/';
    const organisasjon = (String(lenke).match(/^\/t\/[^/?#]+/) || [''])[0];
    return `${organisasjon}/varsler/${id}`;
}

/**
 * Tittelen i push-varselet er organisasjonens eget navn — på en låst skjerm er
 * «Nordbyen Kirke» langt mer nyttig enn «Showflow». Navnet slås opp én
 * gang per organisasjon og huskes; det endres praktisk talt aldri, og et
 * databaseoppslag per varsel ville vært bortkastet.
 */
const navnBuffer = new Map();

async function tenantNavn(tenantId) {
    if (navnBuffer.has(tenantId)) return navnBuffer.get(tenantId);
    try {
        const [[rad]] = await pool.query(
            'SELECT site_navn FROM tenant_settings WHERE tenant_id = ?', [tenantId]
        );
        const navn = (rad && rad.site_navn) || 'Showflow';
        navnBuffer.set(tenantId, navn);
        return navn;
    } catch {
        return 'Showflow';
    }
}

/** Push-teksten, på mottakerens språk (push går ut før noen har åpnet appen). */
async function pushTekst(tenantId, userId, varsel) {
    const [rader] = await pool.query('SELECT sprak FROM users WHERE tenant_id = ? AND id = ?', [tenantId, userId]);
    return lagVarselTekst(varsel, lagOversetter(rader[0] ? rader[0].sprak : null));
}

function sendPush(tenantId, userId, varsel, lenke, id) {
    // Krevd her, ikke øverst: push.js krever config, og config krever ikke
    // dette repoet — men en sirkulær import er lett å innføre ved et uhell
    // senere, og et lokalt require koster ingenting.
    const push = require('../push');
    if (!push.erPaa()) return;
    Promise.all([tenantNavn(tenantId), antallUleste(tenantId, userId), pushTekst(tenantId, userId, varsel)])
        .then(([navn, uleste, tekst]) => push.send(tenantId, [userId], {
            tittel: navn,
            tekst,
            lenke: pushLenke(lenke, id),
            // Saken selv: telefonen samler varsler om samme sak i ett (tag i sw.js).
            sak: lenke || '/',
            merke: uleste,
        }))
        .catch((feil) => console.error('Klarte ikke sende push:', feil.message));
}

/** Samme varsel til flere mottakere. */
async function opprettFlere(tenantId, userIder, varsel) {
    for (const userId of new Set(userIder.filter(Boolean))) {
        await opprett(tenantId, { ...varsel, userId });
    }
}

async function antallUleste(tenantId, userId) {
    if (!userId) return 0;
    const [rader] = await pool.query(
        'SELECT COUNT(*) AS antall FROM varsler WHERE tenant_id = ? AND user_id = ? AND lest = FALSE',
        [tenantId, userId]
    );
    return rader[0].antall;
}

async function hentSiste(tenantId, userId, grense = ANTALL_I_NEDTREKK, { bareUleste = false } = {}) {
    if (!userId) return [];
    const [rader] = await pool.query(
        `SELECT v.*, u.navn AS fra_navn FROM varsler v
         LEFT JOIN users u ON u.id = v.fra_user_id
         WHERE v.tenant_id = ? AND v.user_id = ?${bareUleste ? ' AND v.lest = FALSE' : ''}
         ORDER BY v.opprettet DESC, v.id DESC LIMIT ?`,
        [tenantId, userId, Number(grense)]
    );
    return rader;
}

/**
 * Markerer ETT varsel lest. user_id er med i WHERE-en, ikke bare id-en —
 * ellers kunne en innlogget bruker markert andres varsler som lest ved å
 * gjette en id.
 */
async function markerLest(tenantId, userId, id) {
    const [rader] = await pool.query(
        'SELECT lenke FROM varsler WHERE tenant_id = ? AND user_id = ? AND id = ?',
        [tenantId, userId, id]
    );
    if (!rader[0]) return null;
    await pool.query('UPDATE varsler SET lest = TRUE WHERE tenant_id = ? AND user_id = ? AND id = ?', [
        tenantId,
        userId,
        id,
    ]);
    return rader[0].lenke;
}

async function markerAlleLest(tenantId, userId) {
    await pool.query('UPDATE varsler SET lest = TRUE WHERE tenant_id = ? AND user_id = ? AND lest = FALSE', [
        tenantId,
        userId,
    ]);
}

/**
 * Har denne brukeren allerede fått nøyaktig dette varselet nylig? Brukes av
 * kalendersynken, som kjører hver time og ellers ville laget en ny rad om
 * det samme avlyste møtet for hver runde. Sammenligner den norske teksten —
 * den er den samme for samme nøkkel og verdier, uansett leserens språk.
 */
async function finnesNylig(tenantId, userId, { type, nokkel, verdier, tekst }, timer = 24) {
    const norskTekst = nokkel ? lagVarselTekst({ nokkel, verdier }, norsk) : String(tekst || '');
    const [rader] = await pool.query(
        `SELECT id FROM varsler
         WHERE tenant_id = ? AND user_id = ? AND type = ? AND tekst = ?
           AND opprettet > DATE_SUB(NOW(), INTERVAL ? HOUR) LIMIT 1`,
        [tenantId, userId, type, norskTekst.slice(0, 500), Number(timer)]
    );
    return rader.length > 0;
}

/**
 * Finnes det allerede et ULEST varsel av denne typen mot samme lenke?
 * Brukes av chatten for å samle en pågående samtale i ett varsel i stedet
 * for ett per melding.
 */
async function finnesUlestAvType(tenantId, userId, type, lenke) {
    const [rader] = await pool.query(
        `SELECT id FROM varsler
         WHERE tenant_id = ? AND user_id = ? AND type = ? AND lenke = ? AND lest = FALSE LIMIT 1`,
        [tenantId, userId, type, lenke]
    );
    return rader.length > 0;
}

module.exports = {
    pushLenke,
    pushTekst,
    finnesUlestAvType,
    opprett,
    opprettFlere,
    antallUleste,
    hentSiste,
    markerLest,
    markerAlleLest,
    finnesNylig,
    ANTALL_I_NEDTREKK,
};
