/**
 * Organisasjonens API-nøkler og webhooks (v1.91, migrering 087). Alt SQL for integrasjonene bor her, med
 * organisasjonen som første argument der det gjelder én organisasjon. Unntaket er leveringskøen, som jobbes av
 * for alle organisasjoner (src/webhooks.js#kjor), men alltid gjennom webhooken raden hører til.
 *
 * Hemmeligheter: en API-nøkkel lagres bare som sha256 (vises én gang). En webhooks adresse og signeringsnøkkel lagres
 * kryptert (src/krypto.js), for de trengs i klartekst hver gang noe sendes. Ingen funksjon her gir dem til en side,
 * bortsett fra `finnWebhookMedHemmeligheter`, som bare leveringen bruker.
 */
const crypto = require('crypto');
const { pool } = require('../db');
const { krypter, dekrypter } = require('../krypto');

const MAKS_NOKLER = 10;
const MAKS_WEBHOOKS = 10;
// Lesing (v1.91) og skriving (v1.98, src/routes/apiSkriv.js). Et skriveomfang gir ikke lesing.
const OMFANG = ['moter', 'personer', 'sanger', 'moter-skriv', 'sanger-skriv'];

// ---------- API-nøkler ----------

const hash = (nokkel) => crypto.createHash('sha256').update(String(nokkel)).digest('hex');
/** `sfk_` + 43 tegn base64url (32 tilfeldige byte). Prefikset skiller den fra personlige nøkler (64 heks, Min konto). */
const NOKKEL_FORMAT = /^sfk_[A-Za-z0-9_-]{43}$/;

async function hentNokler(tenantId) {
    const [rader] = await pool.query(
        `SELECT n.id, n.navn, n.prefiks, n.omfang, n.laget, n.sist_brukt, u.navn AS laget_av_navn
           FROM api_nokler n LEFT JOIN users u ON u.id = n.laget_av
          WHERE n.tenant_id = ? ORDER BY n.id`,
        [tenantId]
    );
    return rader.map((r) => ({ ...r, omfang: r.omfang ? r.omfang.split(',') : [] }));
}

/** Lager en nøkkel og gir den i klartekst (eneste gang), eller null når grensen er nådd. */
async function lagNokkel(tenantId, { navn, omfang, lagetAv }) {
    const [[{ antall }]] = await pool.query('SELECT COUNT(*) AS antall FROM api_nokler WHERE tenant_id = ?', [tenantId]);
    if (Number(antall) >= MAKS_NOKLER) return null;
    const nokkel = 'sfk_' + crypto.randomBytes(32).toString('base64url');
    const [res] = await pool.query(
        'INSERT INTO api_nokler (tenant_id, navn, nokkel_hash, prefiks, omfang, laget_av) VALUES (?, ?, ?, ?, ?, ?)',
        [tenantId, navn, hash(nokkel), nokkel.slice(0, 12), omfang.filter((o) => OMFANG.includes(o)).join(','), lagetAv || null]
    );
    return { id: res.insertId, nokkel };
}

/** Sletter en nøkkel i organisasjonen. Gir navnet (til aktivitetsloggen), eller null når den ikke fantes. */
async function slettNokkel(tenantId, id) {
    const [[rad]] = await pool.query('SELECT navn FROM api_nokler WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    if (!rad) return null;
    await pool.query('DELETE FROM api_nokler WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    return rad.navn;
}

/** Nøkkelen i DENNE organisasjonen, med omfanget. «Sist brukt» skrives høyst én gang i minuttet. */
async function finnVedNokkel(tenantId, nokkel) {
    if (typeof nokkel !== 'string' || !NOKKEL_FORMAT.test(nokkel)) return null;
    const [[rad]] = await pool.query('SELECT id, navn, omfang FROM api_nokler WHERE tenant_id = ? AND nokkel_hash = ?', [tenantId, hash(nokkel)]);
    if (!rad) return null;
    await pool.query(
        'UPDATE api_nokler SET sist_brukt = NOW() WHERE id = ? AND (sist_brukt IS NULL OR sist_brukt < NOW() - INTERVAL 1 MINUTE)',
        [rad.id]
    );
    return { id: rad.id, navn: rad.navn, omfang: rad.omfang ? rad.omfang.split(',') : [] };
}

// ---------- Webhooks ----------

const lesHendelser = (tekst) => String(tekst || '').split(',').filter(Boolean);

function tilWebhook(r) {
    return {
        id: r.id, navn: r.navn, vert: r.vert, hendelser: lesHendelser(r.hendelser), aktiv: !!r.aktiv,
        stoppetGrunn: r.stoppet_grunn || null, feilPaRad: r.feil_pa_rad, laget: r.laget, lagetAvNavn: r.laget_av_navn || null,
        sisteStatus: r.siste_status || null, sisteTid: r.siste_tid || null, venter: Number(r.venter || 0),
    };
}

const WEBHOOK_SELECT = `SELECT w.*, u.navn AS laget_av_navn,
        (SELECT l.status FROM webhook_leveringer l WHERE l.webhook_id = w.id AND l.status <> 'venter' ORDER BY l.id DESC LIMIT 1) AS siste_status,
        (SELECT l.sist_forsok FROM webhook_leveringer l WHERE l.webhook_id = w.id AND l.status <> 'venter' ORDER BY l.id DESC LIMIT 1) AS siste_tid,
        (SELECT COUNT(*) FROM webhook_leveringer l WHERE l.webhook_id = w.id AND l.status = 'venter') AS venter
     FROM webhooks w LEFT JOIN users u ON u.id = w.laget_av`;

async function hentWebhooks(tenantId) {
    const [rader] = await pool.query(`${WEBHOOK_SELECT} WHERE w.tenant_id = ? ORDER BY w.id`, [tenantId]);
    return rader.map(tilWebhook);
}

async function finnWebhook(tenantId, id) {
    const [[rad]] = await pool.query(`${WEBHOOK_SELECT} WHERE w.tenant_id = ? AND w.id = ?`, [tenantId, id]);
    return rad ? tilWebhook(rad) : null;
}

/** Bare til leveringen: adressen og signeringsnøkkelen i klartekst. */
async function finnWebhookMedHemmeligheter(id) {
    const [[rad]] = await pool.query(
        'SELECT w.id, w.tenant_id, w.aktiv, w.url_kryptert, w.hemmelighet_kryptert FROM webhooks w WHERE w.id = ?', [id]);
    if (!rad) return null;
    return { id: rad.id, tenantId: rad.tenant_id, aktiv: !!rad.aktiv, url: dekrypter(rad.url_kryptert), hemmelighet: dekrypter(rad.hemmelighet_kryptert) };
}

const nyHemmelighet = () => 'whsec_' + crypto.randomBytes(32).toString('base64url');

/** Lager en webhook. Gir { id, hemmelighet } (hemmeligheten i klartekst, eneste gang), eller null når grensen er nådd. */
async function lagWebhook(tenantId, { navn, url, vert, hendelser, lagetAv }) {
    const [[{ antall }]] = await pool.query('SELECT COUNT(*) AS antall FROM webhooks WHERE tenant_id = ?', [tenantId]);
    if (Number(antall) >= MAKS_WEBHOOKS) return null;
    const hemmelighet = nyHemmelighet();
    const [res] = await pool.query(
        `INSERT INTO webhooks (tenant_id, navn, url_kryptert, vert, hemmelighet_kryptert, hendelser, laget_av)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [tenantId, navn, krypter(url), vert, krypter(hemmelighet), hendelser.join(','), lagetAv || null]
    );
    return { id: res.insertId, hemmelighet };
}

/** Endrer navn, hendelser og eventuelt adressen (`url` null = behold). Gir true når webhooken finnes. */
async function endreWebhook(tenantId, id, { navn, hendelser, url, vert }) {
    const [res] = url
        ? await pool.query('UPDATE webhooks SET navn = ?, hendelser = ?, url_kryptert = ?, vert = ? WHERE tenant_id = ? AND id = ?',
            [navn, hendelser.join(','), krypter(url), vert, tenantId, id])
        : await pool.query('UPDATE webhooks SET navn = ?, hendelser = ? WHERE tenant_id = ? AND id = ?', [navn, hendelser.join(','), tenantId, id]);
    return res.affectedRows > 0;
}

/** Ny signeringsnøkkel. Gir den i klartekst, eller null. */
async function byttHemmelighet(tenantId, id) {
    const hemmelighet = nyHemmelighet();
    const [res] = await pool.query('UPDATE webhooks SET hemmelighet_kryptert = ? WHERE tenant_id = ? AND id = ?', [krypter(hemmelighet), tenantId, id]);
    return res.affectedRows > 0 ? hemmelighet : null;
}

/** Slår av (av admin) eller på igjen. På igjen nullstiller telleren for feil på rad. */
async function settAktiv(tenantId, id, aktiv) {
    const [res] = await pool.query(
        `UPDATE webhooks SET aktiv = ?, stoppet_grunn = ${aktiv ? 'NULL' : "'admin'"}, feil_pa_rad = ${aktiv ? '0' : 'feil_pa_rad'}
          WHERE tenant_id = ? AND id = ?`,
        [aktiv ? 1 : 0, tenantId, id]
    );
    return res.affectedRows > 0;
}

async function slettWebhook(tenantId, id) {
    const [[rad]] = await pool.query('SELECT navn FROM webhooks WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    if (!rad) return null;
    await pool.query('DELETE FROM webhooks WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    return rad.navn;
}

/** De aktive webhookene i organisasjonen som vil ha `type`, med organisasjonens adresse (til lenkene i innholdet). */
async function abonnenter(tenantId, type) {
    const [rader] = await pool.query(
        `SELECT w.id, t.slug FROM webhooks w JOIN tenants t ON t.id = w.tenant_id
          WHERE w.tenant_id = ? AND w.aktiv = TRUE AND FIND_IN_SET(?, w.hendelser) > 0`,
        [tenantId, type]
    );
    return rader;
}

// ---------- Leveringene ----------

/** Høyst så mange som venter per webhook: en mottaker som er nede i dagevis, skal ikke fylle databasen. */
const MAKS_VENTENDE = 1000;

async function leggIKo(webhookId, { hendelseId, type, innhold }) {
    const [res] = await pool.query(
        `INSERT INTO webhook_leveringer (webhook_id, hendelse_id, type, innhold)
         SELECT ?, ?, ?, ? FROM DUAL
          WHERE (SELECT COUNT(*) FROM webhook_leveringer WHERE webhook_id = ? AND status = 'venter') < ?`,
        [webhookId, hendelseId, type, innhold, webhookId, MAKS_VENTENDE]
    );
    return res.affectedRows > 0 ? res.insertId : null;
}

/**
 * Leveringer som skal sendes nå: den eldste per webhook (så én treg mottaker ikke holder igjen de andre, og hver
 * mottaker får dem i rekkefølge). `bare` avgrenser til bestemte webhooks (testene).
 */
async function hentForfalte(antall, bare = null) {
    const [rader] = await pool.query(
        `SELECT l.* FROM webhook_leveringer l
           JOIN (SELECT webhook_id, MIN(id) AS id FROM webhook_leveringer
                  WHERE status = 'venter' AND neste_forsok <= NOW() ${bare ? 'AND webhook_id IN (?)' : ''}
                  GROUP BY webhook_id ORDER BY MIN(id) LIMIT ?) f ON f.id = l.id`,
        bare ? [bare, antall] : [antall]
    );
    return rader;
}

/** Tar en levering til sending. Betinget, så to som jobber samtidig aldri sender samme rad. */
async function taTilSending(id) {
    const [res] = await pool.query("UPDATE webhook_leveringer SET status = 'sender', sist_forsok = NOW() WHERE id = ? AND status = 'venter'", [id]);
    return res.affectedRows > 0;
}

/** En sending som ble avbrutt (prosessen stoppet midt i), går tilbake i køen. */
async function slippHengende({ bare = null } = {}) {
    await pool.query(
        `UPDATE webhook_leveringer SET status = 'venter'
          WHERE status = 'sender' AND sist_forsok < NOW() - INTERVAL 2 MINUTE ${bare ? 'AND webhook_id IN (?)' : ''}`,
        bare ? [bare] : []
    );
}

async function merkLevert(id, httpStatus) {
    await pool.query(
        "UPDATE webhook_leveringer SET status = 'levert', forsok = forsok + 1, http_status = ?, feilkode = NULL WHERE id = ?", [httpStatus, id]);
}

/** Et forsøk som feilet: nytt forsøk om `omMinutter`, eller `feilet` når det ikke kommer flere (null). */
async function merkFeil(id, { httpStatus = null, feilkode = null, omMinutter = null }) {
    await pool.query(
        `UPDATE webhook_leveringer SET forsok = forsok + 1, http_status = ?, feilkode = ?,
                status = ${omMinutter === null ? "'feilet'" : "'venter'"},
                neste_forsok = ${omMinutter === null ? 'neste_forsok' : 'NOW() + INTERVAL ? MINUTE'}
          WHERE id = ?`,
        omMinutter === null ? [httpStatus, feilkode, id] : [httpStatus, feilkode, omMinutter, id]
    );
}

async function merkAvbrutt(id) {
    await pool.query("UPDATE webhook_leveringer SET status = 'avbrutt' WHERE id = ?", [id]);
}

/** Etter en levering: telleren for feil på rad, og webhooken stoppes når den har feilet `stoppEtter` ganger på rad. */
async function registrerUtfall(webhookId, levert, stoppEtter) {
    if (levert) {
        await pool.query('UPDATE webhooks SET feil_pa_rad = 0 WHERE id = ?', [webhookId]);
        return false;
    }
    await pool.query('UPDATE webhooks SET feil_pa_rad = feil_pa_rad + 1 WHERE id = ?', [webhookId]);
    const [res] = await pool.query(
        "UPDATE webhooks SET aktiv = FALSE, stoppet_grunn = 'feil' WHERE id = ? AND aktiv = TRUE AND feil_pa_rad >= ?", [webhookId, stoppEtter]);
    return res.affectedRows > 0;
}

async function hentLeveringer(tenantId, webhookId, antall = 30) {
    const [rader] = await pool.query(
        `SELECT l.id, l.type, l.status, l.forsok, l.http_status, l.feilkode, l.laget, l.sist_forsok, l.neste_forsok
           FROM webhook_leveringer l JOIN webhooks w ON w.id = l.webhook_id
          WHERE w.tenant_id = ? AND l.webhook_id = ? ORDER BY l.id DESC LIMIT ?`,
        [tenantId, webhookId, antall]
    );
    return rader;
}

/** En levering i organisasjonens webhook (til «Send på nytt» og testen). */
async function finnLevering(tenantId, webhookId, id) {
    const [[rad]] = await pool.query(
        `SELECT l.* FROM webhook_leveringer l JOIN webhooks w ON w.id = l.webhook_id
          WHERE w.tenant_id = ? AND l.webhook_id = ? AND l.id = ?`,
        [tenantId, webhookId, id]
    );
    return rad || null;
}

/** «Send på nytt»: en levering som har feilet eller er levert, går tilbake i køen med nye forsøk. */
async function sendIgjen(tenantId, webhookId, id) {
    const [res] = await pool.query(
        `UPDATE webhook_leveringer l JOIN webhooks w ON w.id = l.webhook_id
            SET l.status = 'venter', l.forsok = 0, l.neste_forsok = NOW()
          WHERE w.tenant_id = ? AND l.webhook_id = ? AND l.id = ? AND l.status IN ('feilet', 'levert', 'avbrutt')`,
        [tenantId, webhookId, id]
    );
    return res.affectedRows > 0;
}

/** Leveringer eldre enn `dager` (innholdet har navn i seg). `bare` avgrenser til bestemte webhooks (testene). */
async function ryddLeveringer(dager, { bare = null } = {}) {
    if (bare && !bare.length) return 0;
    const [res] = await pool.query(
        `DELETE FROM webhook_leveringer WHERE laget < NOW() - INTERVAL ? DAY AND status <> 'sender' ${bare ? 'AND webhook_id IN (?)' : ''}`,
        bare ? [dager, bare] : [dager]
    );
    return res.affectedRows;
}

module.exports = {
    MAKS_NOKLER, MAKS_WEBHOOKS, MAKS_VENTENDE, OMFANG, NOKKEL_FORMAT,
    hentNokler, lagNokkel, slettNokkel, finnVedNokkel,
    hentWebhooks, finnWebhook, finnWebhookMedHemmeligheter, lagWebhook, endreWebhook, byttHemmelighet, settAktiv, slettWebhook, abonnenter,
    leggIKo, hentForfalte, taTilSending, slippHengende, merkLevert, merkFeil, merkAvbrutt, registrerUtfall,
    hentLeveringer, finnLevering, sendIgjen, ryddLeveringer,
};
