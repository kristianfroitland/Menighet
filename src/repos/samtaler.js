const { pool } = require('../db');

/**
 * Chat mellom personer og grupper (migrering 038).
 *
 * To regler går igjen i hele denne filen:
 *
 * 1. `tenantId` først, som i alle andre repos.
 * 2. **Deltakelse er tilgangen.** Alt som leser eller endrer en samtale går
 *    via `erDeltaker()` eller en JOIN mot `samtale_deltakere`. Det er ikke nok
 *    å høre til riktig organisasjon — en samtale er privat for dem som er i
 *    den, også for en admin. Derfor finnes det ingen «hent samtale uten
 *    bruker»-funksjon her å komme til å kalle ved et uhell.
 */

const MAKS_LENGDE = 4000;
const MAKS_NAVN = 120;

/** Nøkkelen som gjør at to personer bare kan ha ÉN direktesamtale. */
function direkteNokkel(aId, bId) {
    const [lav, hoy] = [Number(aId), Number(bId)].sort((x, y) => x - y);
    return `${lav}-${hoy}`;
}

async function erDeltaker(samtaleId, userId) {
    const [[rad]] = await pool.query(
        'SELECT COUNT(*) AS antall FROM samtale_deltakere WHERE samtale_id = ? AND user_id = ?',
        [samtaleId, userId]
    );
    return rad.antall > 0;
}

/**
 * Samtalen slik DENNE brukeren ser den, eller null hvis de ikke er med.
 * Direktesamtaler har ikke noe eget navn — de heter det motparten heter.
 */
async function finn(tenantId, samtaleId, userId) {
    const [rader] = await pool.query(
        `SELECT s.*, d.eier, d.siste_lest_id, d.varsler_av
           FROM samtaler s
           JOIN samtale_deltakere d ON d.samtale_id = s.id AND d.user_id = ?
          WHERE s.tenant_id = ? AND s.id = ?`,
        [userId, tenantId, samtaleId]
    );
    const s = rader[0];
    if (!s) return null;
    s.deltakere = await hentDeltakere(samtaleId);
    if (s.type === 'direkte') {
        const motpart = s.deltakere.find((d) => d.id !== userId);
        s.visningsnavn = motpart ? motpart.navn : '(slettet bruker)';
    } else {
        s.visningsnavn = s.navn || '(uten navn)';
    }
    return s;
}

async function hentDeltakere(samtaleId) {
    const [rader] = await pool.query(
        `SELECT u.id, u.navn, u.epost, d.eier, d.siste_lest_id
           FROM samtale_deltakere d JOIN users u ON u.id = d.user_id
          WHERE d.samtale_id = ? ORDER BY u.navn`,
        [samtaleId]
    );
    return rader;
}

/**
 * Innboksen: alle samtaler brukeren er med i, nyest aktivitet først, med
 * siste melding og antall uleste.
 *
 * Uleste telles med `m.user_id <> userId` — egne meldinger skal aldri gjøre
 * din egen innboks uthevet.
 */
async function hentInnboks(tenantId, userId) {
    const [rader] = await pool.query(
        `SELECT s.id, s.type, s.navn, s.sist_aktiv, s.fra_rolle_id,
                d.siste_lest_id, d.varsler_av,
                (SELECT COUNT(*) FROM samtale_meldinger m
                  WHERE m.samtale_id = s.id AND m.id > d.siste_lest_id
                    AND m.user_id <> ? AND m.slettet = FALSE) AS uleste,
                (SELECT m2.tekst FROM samtale_meldinger m2
                  WHERE m2.samtale_id = s.id ORDER BY m2.id DESC LIMIT 1) AS siste_tekst,
                (SELECT m3.slettet FROM samtale_meldinger m3
                  WHERE m3.samtale_id = s.id ORDER BY m3.id DESC LIMIT 1) AS siste_slettet,
                (SELECT u3.navn FROM samtale_meldinger m4 LEFT JOIN users u3 ON u3.id = m4.user_id
                  WHERE m4.samtale_id = s.id ORDER BY m4.id DESC LIMIT 1) AS siste_avsender,
                (SELECT COUNT(*) FROM samtale_vedlegg v
                  WHERE v.melding_id = (SELECT m5.id FROM samtale_meldinger m5
                                         WHERE m5.samtale_id = s.id ORDER BY m5.id DESC LIMIT 1)) AS siste_vedlegg
           FROM samtaler s
           JOIN samtale_deltakere d ON d.samtale_id = s.id AND d.user_id = ?
          WHERE s.tenant_id = ?
          ORDER BY s.sist_aktiv DESC`,
        [userId, userId, tenantId]
    );

    // Direktesamtaler heter det motparten heter, så deltakerne må hentes for
    // dem. Ett oppslag for alle samtalene i stedet for ett per samtale.
    const direkteIder = rader.filter((r) => r.type === 'direkte').map((r) => r.id);
    let motparter = {};
    if (direkteIder.length > 0) {
        const [dr] = await pool.query(
            `SELECT d.samtale_id, u.id, u.navn FROM samtale_deltakere d
               JOIN users u ON u.id = d.user_id
              WHERE d.samtale_id IN (?) AND d.user_id <> ?`,
            [direkteIder, userId]
        );
        for (const r of dr) motparter[r.samtale_id] = r.navn;
    }
    for (const r of rader) {
        r.visningsnavn = r.type === 'direkte'
            ? (motparter[r.id] || '(slettet bruker)')
            : (r.navn || '(uten navn)');
    }
    return rader;
}

/** Totalt antall uleste — tallet på chat-ikonet i menyen. */
async function antallUleste(tenantId, userId) {
    if (!userId) return 0;
    const [[rad]] = await pool.query(
        `SELECT COUNT(*) AS antall
           FROM samtale_meldinger m
           JOIN samtale_deltakere d ON d.samtale_id = m.samtale_id AND d.user_id = ?
           JOIN samtaler s ON s.id = m.samtale_id
          WHERE s.tenant_id = ? AND m.id > d.siste_lest_id
            AND m.user_id <> ? AND m.slettet = FALSE`,
        [userId, tenantId, userId]
    );
    return rad.antall;
}

/**
 * Direktesamtalen mellom to personer — den som finnes, eller en ny.
 *
 * `INSERT ... ON DUPLICATE KEY` i stedet for «sjekk om den finnes, opprett
 * ellers»: to personer som trykker «send melding» til hverandre i samme
 * sekund ville ellers fått hver sin samtale, og meldingene havnet i to
 * atskilte tråder.
 */
async function finnEllerOpprettDirekte(tenantId, userId, motpartId) {
    if (Number(userId) === Number(motpartId)) return null;
    const nokkel = direkteNokkel(userId, motpartId);

    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        await tilkobling.query(
            `INSERT INTO samtaler (tenant_id, type, direkte_nokkel, opprettet_av)
             VALUES (?, 'direkte', ?, ?)
             ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
            [tenantId, nokkel, userId]
        );
        const [[rad]] = await tilkobling.query('SELECT LAST_INSERT_ID() AS id');
        const samtaleId = rad.id;
        await tilkobling.query(
            `INSERT IGNORE INTO samtale_deltakere (samtale_id, user_id) VALUES (?, ?), (?, ?)`,
            [samtaleId, userId, samtaleId, motpartId]
        );
        await tilkobling.commit();
        return samtaleId;
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

async function opprettGruppe(tenantId, userId, navn, deltakerIder, fraRolleId) {
    const rensketNavn = String(navn || '').trim().slice(0, MAKS_NAVN);
    if (!rensketNavn) return null;

    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        const [res] = await tilkobling.query(
            `INSERT INTO samtaler (tenant_id, type, navn, fra_rolle_id, opprettet_av)
             VALUES (?, 'gruppe', ?, ?, ?)`,
            [tenantId, rensketNavn, fraRolleId || null, userId]
        );
        const samtaleId = res.insertId;

        // Oppretteren er alltid med, og er eier. Deltakerlisten siles mot
        // organisasjonens egne brukere — en id fra skjemaet skal aldri kunne
        // dra inn noen fra en annen kunde, eller en gjest (v1.109).
        const unike = [...new Set([Number(userId), ...deltakerIder.map(Number)])].filter(Number.isInteger);
        const [gyldige] = await tilkobling.query(
            "SELECT id FROM users WHERE tenant_id = ? AND status <> 'gjest' AND id IN (?)",
            [tenantId, unike.length ? unike : [0]]
        );
        for (const u of gyldige) {
            await tilkobling.query(
                'INSERT IGNORE INTO samtale_deltakere (samtale_id, user_id, eier) VALUES (?, ?, ?)',
                [samtaleId, u.id, u.id === Number(userId)]
            );
        }
        await tilkobling.commit();
        return samtaleId;
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

/**
 * Meldingene i en samtale, med reaksjoner, vedlegg og det de svarer på.
 *
 * `etterId` brukes til å hente kun det nye (henting hvert par sekunder som
 * reserve når WebSocket ikke er tilgjengelig).
 */
async function hentMeldinger(tenantId, samtaleId, etterId = 0, grense = 200) {
    const [rader] = await pool.query(
        `SELECT m.id, m.tekst, m.opprettet, m.user_id, m.redigert, m.slettet, m.svar_til_id,
                u.navn AS avsender,
                sm.tekst AS svar_tekst, su.navn AS svar_avsender, sm.slettet AS svar_slettet
           FROM samtale_meldinger m
           LEFT JOIN users u ON u.id = m.user_id
           LEFT JOIN samtale_meldinger sm ON sm.id = m.svar_til_id
           LEFT JOIN users su ON su.id = sm.user_id
          WHERE m.tenant_id = ? AND m.samtale_id = ? AND m.id > ?
          ORDER BY m.id
          LIMIT ?`,
        [tenantId, samtaleId, Number(etterId) || 0, Number(grense)]
    );
    if (rader.length === 0) return [];

    const ider = rader.map((r) => r.id);
    const [reaksjoner] = await pool.query(
        `SELECT r.melding_id, r.emoji, r.user_id, u.navn
           FROM samtale_reaksjoner r JOIN users u ON u.id = r.user_id
          WHERE r.melding_id IN (?)`,
        [ider]
    );
    const [vedlegg] = await pool.query(
        `SELECT id, melding_id, opprinnelig_navn, mimetype, storrelse_bytes
           FROM samtale_vedlegg WHERE melding_id IN (?)`,
        [ider]
    );

    const perMelding = new Map(rader.map((r) => [r.id, r]));
    for (const r of rader) { r.reaksjoner = []; r.vedlegg = []; }
    for (const v of vedlegg) perMelding.get(v.melding_id)?.vedlegg.push(v);
    // Reaksjoner grupperes per emoji, med hvem som reagerte — det er den
    // formen visningen trenger («👍 3», med navnene i tooltip).
    const gruppert = new Map();
    for (const r of reaksjoner) {
        const key = `${r.melding_id}|${r.emoji}`;
        if (!gruppert.has(key)) gruppert.set(key, { emoji: r.emoji, meldingId: r.melding_id, hvem: [] });
        gruppert.get(key).hvem.push({ id: r.user_id, navn: r.navn });
    }
    for (const g of gruppert.values()) perMelding.get(g.meldingId)?.reaksjoner.push(g);

    // Slettede meldinger skal ikke lekke teksten sin til klienten.
    for (const r of rader) {
        if (r.slettet) { r.tekst = null; r.vedlegg = []; r.reaksjoner = []; }
        if (r.svar_slettet) r.svar_tekst = null;
    }
    return rader;
}

async function send(tenantId, samtaleId, userId, tekst, svarTilId) {
    const rensket = String(tekst || '').trim().slice(0, MAKS_LENGDE);
    if (!rensket) return null;
    return sendRaa(tenantId, samtaleId, userId, rensket, svarTilId);
}

/** Deles med vedleggsopplasting, der teksten lovlig kan være tom. */
async function sendRaa(tenantId, samtaleId, userId, tekst, svarTilId) {
    // Det man svarer på må ligge i SAMME samtale — ellers kunne en id fra et
    // skjema sitert en melding fra en samtale man ikke er med i.
    let svarId = null;
    if (svarTilId) {
        const [[rad]] = await pool.query(
            'SELECT COUNT(*) AS antall FROM samtale_meldinger WHERE id = ? AND samtale_id = ?',
            [svarTilId, samtaleId]
        );
        if (rad.antall > 0) svarId = Number(svarTilId);
    }
    const [res] = await pool.query(
        'INSERT INTO samtale_meldinger (tenant_id, samtale_id, user_id, tekst, svar_til_id) VALUES (?, ?, ?, ?, ?)',
        [tenantId, samtaleId, userId, tekst || null, svarId]
    );
    await pool.query('UPDATE samtaler SET sist_aktiv = NOW() WHERE id = ?', [samtaleId]);
    // Egen melding er lest i det den sendes.
    await markerLest(samtaleId, userId, res.insertId);
    return res.insertId;
}

async function rediger(tenantId, meldingId, userId, tekst) {
    const rensket = String(tekst || '').trim().slice(0, MAKS_LENGDE);
    if (!rensket) return false;
    const [res] = await pool.query(
        `UPDATE samtale_meldinger SET tekst = ?, redigert = NOW()
          WHERE id = ? AND tenant_id = ? AND user_id = ? AND slettet = FALSE`,
        [rensket, meldingId, tenantId, userId]
    );
    return res.affectedRows > 0;
}

/** Kun egne meldinger. Raden blir stående, men tømmes. */
async function slett(tenantId, meldingId, userId) {
    const [res] = await pool.query(
        `UPDATE samtale_meldinger SET slettet = TRUE, tekst = NULL
          WHERE id = ? AND tenant_id = ? AND user_id = ?`,
        [meldingId, tenantId, userId]
    );
    if (res.affectedRows > 0) {
        await pool.query('DELETE FROM samtale_reaksjoner WHERE melding_id = ?', [meldingId]);
    }
    return res.affectedRows > 0;
}

/** Av/på — trykker du samme emoji igjen, fjernes den. Returnerer samtale-id. */
async function reager(tenantId, meldingId, userId, emoji) {
    const rensket = String(emoji || '').trim().slice(0, 16);
    if (!rensket) return null;
    const [[melding]] = await pool.query(
        `SELECT m.samtale_id FROM samtale_meldinger m
           JOIN samtale_deltakere d ON d.samtale_id = m.samtale_id AND d.user_id = ?
          WHERE m.id = ? AND m.tenant_id = ? AND m.slettet = FALSE`,
        [userId, meldingId, tenantId]
    );
    if (!melding) return null;
    const [res] = await pool.query(
        'DELETE FROM samtale_reaksjoner WHERE melding_id = ? AND user_id = ? AND emoji = ?',
        [meldingId, userId, rensket]
    );
    if (res.affectedRows === 0) {
        await pool.query(
            'INSERT IGNORE INTO samtale_reaksjoner (melding_id, user_id, emoji) VALUES (?, ?, ?)',
            [meldingId, userId, rensket]
        );
    }
    return melding.samtale_id;
}

async function markerLest(samtaleId, userId, sisteId) {
    await pool.query(
        `UPDATE samtale_deltakere SET siste_lest_id = GREATEST(siste_lest_id, ?)
          WHERE samtale_id = ? AND user_id = ?`,
        [Number(sisteId) || 0, samtaleId, userId]
    );
}

async function leggTilDeltakere(tenantId, samtaleId, brukerIder) {
    const ider = [...new Set(brukerIder.map(Number))].filter(Number.isInteger);
    if (ider.length === 0) return;
    // Aldri en gjest (v1.109): de har ingen konto og kan ikke lese samtalen.
    const [gyldige] = await pool.query(
        "SELECT id FROM users WHERE tenant_id = ? AND status <> 'gjest' AND id IN (?)", [tenantId, ider]
    );
    for (const u of gyldige) {
        await pool.query(
            'INSERT IGNORE INTO samtale_deltakere (samtale_id, user_id) VALUES (?, ?)',
            [samtaleId, u.id]
        );
    }
}

/** Man forlater bare grupper. En direktesamtale har ingen mening med én part. */
async function forlat(samtaleId, userId) {
    const [[s]] = await pool.query('SELECT type FROM samtaler WHERE id = ?', [samtaleId]);
    if (!s || s.type !== 'gruppe') return false;
    const [res] = await pool.query(
        'DELETE FROM samtale_deltakere WHERE samtale_id = ? AND user_id = ?', [samtaleId, userId]
    );
    return res.affectedRows > 0;
}

async function settNavn(tenantId, samtaleId, navn) {
    const rensket = String(navn || '').trim().slice(0, MAKS_NAVN);
    if (!rensket) return false;
    const [res] = await pool.query(
        "UPDATE samtaler SET navn = ? WHERE id = ? AND tenant_id = ? AND type = 'gruppe'",
        [rensket, samtaleId, tenantId]
    );
    return res.affectedRows > 0;
}

async function settVarsler(samtaleId, userId, av) {
    await pool.query(
        'UPDATE samtale_deltakere SET varsler_av = ? WHERE samtale_id = ? AND user_id = ?',
        [av ? 1 : 0, samtaleId, userId]
    );
}

/** Hvem som skal varsles om en ny melding — alle andre som ikke har skrudd av. */
async function varselMottakere(samtaleId, utenomUserId) {
    const [rader] = await pool.query(
        `SELECT user_id FROM samtale_deltakere
          WHERE samtale_id = ? AND user_id <> ? AND varsler_av = FALSE`,
        [samtaleId, utenomUserId || 0]
    );
    return rader.map((r) => r.user_id);
}

/** Alle deltakernes user_id — mottakerne av en sanntidsoppdatering. */
async function deltakerIder(samtaleId) {
    const [rader] = await pool.query(
        'SELECT user_id FROM samtale_deltakere WHERE samtale_id = ?', [samtaleId]
    );
    return rader.map((r) => r.user_id);
}

module.exports = {
    MAKS_LENGDE, MAKS_NAVN,
    erDeltaker, finn, hentDeltakere, hentInnboks, antallUleste,
    finnEllerOpprettDirekte, opprettGruppe,
    hentMeldinger, send, sendRaa, rediger, slett, reager,
    markerLest, leggTilDeltakere, forlat, settNavn, settVarsler,
    varselMottakere, deltakerIder,
};
