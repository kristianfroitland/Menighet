const { pool } = require('../db');

/**
 * Ressursbruk per organisasjon (v1.60): høyeste samtidige bruk per dag
 * (src/samtidig.js) og siste lagringsmåling (src/lagring.js). Bare for master-admin
 * (/master/ressursbruk); demoene holdes utenfor oversikten.
 */

/**
 * Dagens topp for én organisasjon — går aldri ned (GREATEST). En organisasjon som er
 * slettet mens toppen ventet (f.eks. en demo), hoppes over: ellers ville den samme
 * raden blitt forsøkt igjen hvert minutt for alltid.
 */
async function registrerTopp(tenantId, dato, maks) {
    try {
        await pool.query(
            `INSERT INTO ressursbruk_dag (tenant_id, dato, maks_samtidige) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE maks_samtidige = GREATEST(maks_samtidige, VALUES(maks_samtidige))`,
            [tenantId, dato, maks]
        );
        return true;
    } catch (feil) {
        if (feil.errno === 1452) return false; // fremmednøkkelen: organisasjonen finnes ikke lenger
        throw feil;
    }
}

async function lagreLagring(tenantId, { bytes, filer }) {
    await pool.query(
        `INSERT INTO ressursbruk_lagring (tenant_id, bytes, filer, malt_tid) VALUES (?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE bytes = VALUES(bytes), filer = VALUES(filer), malt_tid = VALUES(malt_tid)`,
        [tenantId, bytes, filer]
    );
}

/**
 * Én rad per ekte organisasjon: lagring, høyeste samtidige bruk i perioden
 * (`fra`–`til`, begge med) og de siste 30 dagene, tilleggene og antall aktive personer
 * (til sammenligning — prisen er ikke per person).
 */
async function oversikt({ fra, til }) {
    const [rader] = await pool.query(
        `SELECT t.id, t.slug, t.navn, t.status, t.custom_domain,
                (COALESCE(sso.google_aktivert, FALSE) OR COALESCE(sso.microsoft_aktivert, FALSE)) AS sso,
                COALESCE(smtp.aktivert, FALSE) AS egen_epost,
                (SELECT COUNT(*) FROM users u WHERE u.tenant_id = t.id AND u.status = 'active' AND u.skjult = FALSE) AS aktive,
                l.bytes, l.filer, l.malt_tid,
                (SELECT MAX(d.maks_samtidige) FROM ressursbruk_dag d
                  WHERE d.tenant_id = t.id AND d.dato BETWEEN ? AND ?) AS maks_periode,
                (SELECT MAX(d.maks_samtidige) FROM ressursbruk_dag d
                  WHERE d.tenant_id = t.id AND d.dato >= CURDATE() - INTERVAL 30 DAY) AS maks_30
           FROM tenants t
           LEFT JOIN tenant_sso_config sso ON sso.tenant_id = t.id
           LEFT JOIN tenant_smtp_config smtp ON smtp.tenant_id = t.id
           LEFT JOIN ressursbruk_lagring l ON l.tenant_id = t.id
          WHERE t.demo_utloper IS NULL
          ORDER BY t.navn, t.id`,
        [fra, til]
    );
    // mysql2 gir BIGINT og aggregater som strenger eller null — tall her, én gang.
    return rader.map((r) => ({
        id: r.id,
        slug: r.slug,
        navn: r.navn,
        status: r.status,
        egetDomene: r.custom_domain || null,
        sso: !!Number(r.sso),
        egenEpost: !!Number(r.egen_epost),
        aktive: Number(r.aktive) || 0,
        bytes: r.bytes === null || r.bytes === undefined ? null : Number(r.bytes),
        filer: r.filer === null || r.filer === undefined ? null : Number(r.filer),
        maltTid: r.malt_tid || null,
        maksPeriode: Number(r.maks_periode) || 0,
        maks30: Number(r.maks_30) || 0,
    }));
}

/**
 * Dagstoppene eldre enn to år — fakturagrunnlaget trengs ikke lenger enn det.
 * `bare` (organisasjons-id-er) er for testene: da slettes aldri noe utenfor dem, selv
 * om vilkåret skulle være feil (se lærdommen fra 13. okt 2026 i CLAUDE.md).
 */
const GAMMEL_DAG = 'dato < CURDATE() - INTERVAL 2 YEAR';

async function rydd({ bare = null } = {}) {
    if (bare && !bare.length) return 0;
    // Samme datovilkår i begge — testen prøver altså det som kjører i drift.
    const [r] = bare
        ? await pool.query(`DELETE FROM ressursbruk_dag WHERE tenant_id IN (?) AND ${GAMMEL_DAG}`, [bare])
        : await pool.query(`DELETE FROM ressursbruk_dag WHERE ${GAMMEL_DAG}`);
    return r.affectedRows;
}

module.exports = { registrerTopp, lagreLagring, oversikt, rydd };
