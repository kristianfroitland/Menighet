const { pool } = require('../db');

/** Vedlegg (akkordark/noter, øvingsspor) på kjøreplanpunkter. Tenant-scopet. */

async function hentForPunkt(tenantId, kjoreplanItemId) {
    const [rader] = await pool.query(
        'SELECT * FROM kjoreplan_vedlegg WHERE tenant_id = ? AND kjoreplan_item_id = ? ORDER BY type, rekkefolge, id',
        [tenantId, kjoreplanItemId]
    );
    return rader;
}

/** { kjoreplanItemId: [vedlegg, ...] } for et helt sett punkter i ett kall. */
async function hentForPunkter(tenantId, kjoreplanItemIds) {
    if (!kjoreplanItemIds || kjoreplanItemIds.length === 0) return {};
    const [rader] = await pool.query(
        'SELECT * FROM kjoreplan_vedlegg WHERE tenant_id = ? AND kjoreplan_item_id IN (?) ORDER BY type, rekkefolge, id',
        [tenantId, kjoreplanItemIds]
    );
    const kart = {};
    for (const r of rader) {
        (kart[r.kjoreplan_item_id] = kart[r.kjoreplan_item_id] || []).push(r);
    }
    return kart;
}

async function finn(tenantId, id) {
    const [rader] = await pool.query('SELECT * FROM kjoreplan_vedlegg WHERE tenant_id = ? AND id = ?', [tenantId, id]);
    return rader[0] || null;
}

/** Vedlegg som eies av en biblioteksang (og dermed følger sangen til hvert møte). */
async function hentForSang(tenantId, sangId) {
    const [rader] = await pool.query(
        'SELECT * FROM kjoreplan_vedlegg WHERE tenant_id = ? AND sang_id = ? ORDER BY type, rekkefolge, id',
        [tenantId, sangId]
    );
    return rader;
}

/** { sangId: [vedlegg, ...] } for et helt sett sanger i ett kall. */
async function hentForSanger(tenantId, sangIder) {
    const unike = [...new Set((sangIder || []).filter(Boolean))];
    if (unike.length === 0) return {};
    const [rader] = await pool.query(
        'SELECT * FROM kjoreplan_vedlegg WHERE tenant_id = ? AND sang_id IN (?) ORDER BY type, rekkefolge, id',
        [tenantId, unike]
    );
    const kart = {};
    for (const r of rader) {
        (kart[r.sang_id] = kart[r.sang_id] || []).push(r);
    }
    return kart;
}

async function opprettForSang(tenantId, sangId, { type, etikett, opprinneligNavn, lagretFilnavn, mimetype, storrelseBytes, lastetOppAv }) {
    const [[{ storste }]] = await pool.query(
        'SELECT COALESCE(MAX(rekkefolge), -1) AS storste FROM kjoreplan_vedlegg WHERE sang_id = ? AND type = ?',
        [sangId, type]
    );
    const [res] = await pool.query(
        `INSERT INTO kjoreplan_vedlegg (tenant_id, sang_id, type, etikett, rekkefolge, opprinnelig_navn, lagret_filnavn, mimetype, storrelse_bytes, lastet_opp_av)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [tenantId, sangId, type, (etikett || '').trim().slice(0, 60) || null, storste + 1,
         String(opprinneligNavn).slice(0, 255), lagretFilnavn, mimetype, storrelseBytes, lastetOppAv || null]
    );
    return res.insertId;
}

/** Ny siderekkefølge for et notark som eies av en sang. */
async function settRekkefolgeForSang(tenantId, sangId, ordnedeIder) {
    const eksisterende = await hentForSang(tenantId, sangId);
    const gyldige = new Set(eksisterende.map((v) => v.id));
    let i = 0;
    for (const id of ordnedeIder) {
        if (!gyldige.has(Number(id))) continue;
        await pool.query('UPDATE kjoreplan_vedlegg SET rekkefolge = ? WHERE id = ? AND tenant_id = ?', [i++, id, tenantId]);
    }
}

async function opprett(tenantId, kjoreplanItemId, { type, etikett, opprinneligNavn, lagretFilnavn, mimetype, storrelseBytes, lastetOppAv }) {
    // Nye sider legges bakerst i rekkefølgen for sin egen type (node/lydspor/
    // annet vises jo i egne grupper i Notestativet, se moteStand.ejs).
    const [[{ storste }]] = await pool.query(
        'SELECT COALESCE(MAX(rekkefolge), -1) AS storste FROM kjoreplan_vedlegg WHERE kjoreplan_item_id = ? AND type = ?',
        [kjoreplanItemId, type]
    );
    const [res] = await pool.query(
        `INSERT INTO kjoreplan_vedlegg (tenant_id, kjoreplan_item_id, type, etikett, rekkefolge, opprinnelig_navn, lagret_filnavn, mimetype, storrelse_bytes, lastet_opp_av)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [tenantId, kjoreplanItemId, type, (etikett || '').trim().slice(0, 60) || null, storste + 1,
         String(opprinneligNavn).slice(0, 255), lagretFilnavn, mimetype, storrelseBytes, lastetOppAv || null]
    );
    return res.insertId;
}

/**
 * Ny rekkefølge for sidene i ett notark (dra-og-slipp). `ordnedeIder` må alle
 * tilhøre samme punkt og type — sjekket av kallstedet, som allerede vet dette
 * fra hvilken sideliste brukeren dro i.
 */
async function settRekkefolge(tenantId, kjoreplanItemId, ordnedeIder) {
    const eksisterende = await hentForPunkt(tenantId, kjoreplanItemId);
    const gyldige = new Set(eksisterende.map((v) => v.id));
    let i = 0;
    for (const id of ordnedeIder) {
        if (!gyldige.has(Number(id))) continue; // fremmed id — ignoreres, ikke feil
        await pool.query('UPDATE kjoreplan_vedlegg SET rekkefolge = ? WHERE id = ? AND tenant_id = ?', [i++, id, tenantId]);
    }
}

async function slett(tenantId, id) {
    await pool.query('DELETE FROM kjoreplan_vedlegg WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}

module.exports = {
    hentForPunkt, hentForPunkter, finn, opprett, settRekkefolge, slett,
    hentForSang, hentForSanger, opprettForSang, settRekkefolgeForSang,
};
