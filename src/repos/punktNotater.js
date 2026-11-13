const { pool } = require('../db');

/**
 * Notater på punktene i kjøreplanen. Ett notat per person per punkt.
 *
 * Fra 1.88 kan den som skriver notatet, dele det (migrering 085): med en eller flere av rollene på møtet
 * (`punkt_notat_roller`), eller med alle som ser møtet (`delt_alle`). Uten noe valg er notatet privat, som før.
 * Bare den som skrev notatet, kan endre det. HVEM som ser et delt notat, står i spørringen i `hentDelteForLeser`,
 * ikke i kallstedet. Notatene er ikke med i søket eller i utleveringen.
 */

const MAKS_NOTAT = 5000;
const INGEN = Object.freeze({ alle: false, rolleIder: [], rolleNavn: [] });

/** { kjoreplanItemId: notat } for ALLE punkter i ett møte — for visning i møtevisning/live. */
async function hentForBrukerOgMote(tenantId, userId, meetingId) {
    const [rader] = await pool.query(
        `SELECT pn.kjoreplan_item_id, pn.notat FROM punkt_notater pn
         JOIN kjoreplan_items ki ON ki.id = pn.kjoreplan_item_id
         WHERE pn.tenant_id = ? AND pn.user_id = ? AND ki.meeting_id = ?`,
        [tenantId, userId, meetingId]
    );
    const kart = {};
    for (const r of rader) kart[r.kjoreplan_item_id] = r.notat;
    return kart;
}

/** Ett enkelt punkts notat for én bruker — brukt av live-kringkastingen (per tilkoblet klient). */
async function hentEtt(userId, kjoreplanItemId) {
    if (!userId || !kjoreplanItemId) return '';
    const [rader] = await pool.query(
        'SELECT notat FROM punkt_notater WHERE user_id = ? AND kjoreplan_item_id = ?',
        [userId, kjoreplanItemId]
    );
    return rader[0] ? rader[0].notat : '';
}

/** { notat-id: [{ id, navn }] }: rollene hvert notat er delt med. */
async function rollerFor(notatIder) {
    const kart = {};
    if (notatIder.length === 0) return kart;
    const [rader] = await pool.query(
        `SELECT pr.notat_id, r.id, r.navn FROM punkt_notat_roller pr JOIN staffing_roles r ON r.id = pr.role_id
          WHERE pr.notat_id IN (?) ORDER BY r.meeting_id IS NOT NULL, r.rekkefolge, r.id`,
        [notatIder]
    );
    for (const r of rader) (kart[r.notat_id] = kart[r.notat_id] || []).push({ id: r.id, navn: r.navn });
    return kart;
}

/**
 * Personens egne notater i møtet, med delingen: `perPunkt` er { punkt-id: { notat, alle, rolleIder, rolleNavn } }, og
 * `husket` er delingen på notatet personen endret sist i DETTE møtet. Skjemaet har den krysset av på punkter uten
 * notat (valgt av brukeren 12. nov 2026: kamerafolkene skal slippe å krysse av på hvert punkt).
 */
async function hentEgneMedDeling(tenantId, userId, meetingId) {
    const [rader] = await pool.query(
        `SELECT pn.id, pn.kjoreplan_item_id AS punktId, pn.notat, pn.delt_alle
           FROM punkt_notater pn JOIN kjoreplan_items ki ON ki.id = pn.kjoreplan_item_id
          WHERE pn.tenant_id = ? AND pn.user_id = ? AND ki.meeting_id = ?
          ORDER BY pn.oppdatert DESC, pn.id DESC`,
        [tenantId, userId, meetingId]
    );
    const roller = await rollerFor(rader.map((r) => r.id));
    const deling = (r) => ({
        alle: !!r.delt_alle,
        rolleIder: (roller[r.id] || []).map((x) => x.id),
        rolleNavn: (roller[r.id] || []).map((x) => x.navn),
    });
    const perPunkt = {};
    for (const r of rader) perPunkt[r.punktId] = { notat: r.notat, ...deling(r) };
    return { perPunkt, husket: rader[0] ? deling(rader[0]) : INGEN };
}

/**
 * Notatene ANDRE har delt med denne personen i møtet: { punkt-id: [{ navn, notat }] }.
 *
 * Vilkåret står her, i spørringen: notatet er delt med alle, eller med en rolle leseren står i på DETTE møtet
 * (og ikke har takket nei til). Forfatteren må være aktiv i organisasjonen. Leserens egne notater er ikke med.
 */
async function hentDelteForLeser(tenantId, userId, meetingId) {
    const kart = {};
    if (!userId) return kart;
    const [rader] = await pool.query(
        `SELECT pn.kjoreplan_item_id AS punktId, pn.notat, u.navn
           FROM punkt_notater pn
           JOIN kjoreplan_items ki ON ki.id = pn.kjoreplan_item_id
           JOIN users u ON u.id = pn.user_id AND u.tenant_id = pn.tenant_id AND u.status = 'active' AND u.skjult = FALSE
          WHERE pn.tenant_id = ? AND ki.meeting_id = ? AND pn.user_id <> ?
            AND (pn.delt_alle = TRUE OR EXISTS (
                  SELECT 1 FROM punkt_notat_roller pr
                    JOIN tildelinger t ON t.role_id = pr.role_id AND t.meeting_id = ki.meeting_id
                   WHERE pr.notat_id = pn.id AND t.user_id = ? AND t.svar <> 'avslatt'))
          ORDER BY pn.oppdatert, pn.id`,
        [tenantId, meetingId, userId, userId]
    );
    for (const r of rader) (kart[r.punktId] = kart[r.punktId] || []).push({ navn: r.navn, notat: r.notat });
    return kart;
}

/**
 * Lagrer notatet (tom tekst sletter det). `deling` er { alle, rolleIder } når skjemaet viste valget; ruten har da silt
 * rollene mot møtets egne. Uten `deling` (live-visningen har ikke valget) beholder et notat som finnes, delingen sin,
 * og et NYTT notat får den huskede fra samme møte, som siden viser under feltet.
 *
 * Gir { delt, varDelt }, så ruten vet om andre som følger møtet, må få ny status.
 */
async function settNotat(tenantId, userId, kjoreplanItemId, notat, { meetingId, deling } = {}) {
    const tekst = String(notat || '').trim().slice(0, MAKS_NOTAT);
    const [[for0]] = await pool.query(
        'SELECT id, delt_alle FROM punkt_notater WHERE tenant_id = ? AND user_id = ? AND kjoreplan_item_id = ?',
        [tenantId, userId, kjoreplanItemId]
    );
    const forRoller = for0 ? ((await rollerFor([for0.id]))[for0.id] || []).map((r) => r.id) : [];
    const varDelt = !!(for0 && (for0.delt_alle || forRoller.length > 0));
    if (!tekst) {
        // Rollene følger notatet (ON DELETE CASCADE).
        await pool.query('DELETE FROM punkt_notater WHERE tenant_id = ? AND user_id = ? AND kjoreplan_item_id = ?', [
            tenantId,
            userId,
            kjoreplanItemId,
        ]);
        return { delt: false, varDelt };
    }

    let valg;
    if (deling) valg = { alle: !!deling.alle, rolleIder: [...new Set((deling.rolleIder || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))] };
    else if (for0) valg = { alle: !!for0.delt_alle, rolleIder: forRoller };
    else valg = meetingId ? (await hentEgneMedDeling(tenantId, userId, meetingId)).husket : INGEN;

    // oppdatert settes uttrykkelig: «sist endret» bestemmer det huskede valget, og en endring bare i rollene
    // (den andre tabellen) rører ellers ikke raden.
    await pool.query(
        `INSERT INTO punkt_notater (tenant_id, user_id, kjoreplan_item_id, notat, delt_alle) VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE notat = VALUES(notat), delt_alle = VALUES(delt_alle), oppdatert = NOW()`,
        [tenantId, userId, kjoreplanItemId, tekst, valg.alle]
    );
    const [[rad]] = await pool.query(
        'SELECT id FROM punkt_notater WHERE tenant_id = ? AND user_id = ? AND kjoreplan_item_id = ?',
        [tenantId, userId, kjoreplanItemId]
    );
    await pool.query('DELETE FROM punkt_notat_roller WHERE notat_id = ?', [rad.id]);
    if (valg.rolleIder.length > 0) {
        // Bare roller i samme organisasjon: vilkåret står i spørringen, uansett hva kallstedet sendte.
        await pool.query(
            'INSERT IGNORE INTO punkt_notat_roller (notat_id, role_id) SELECT ?, r.id FROM staffing_roles r WHERE r.tenant_id = ? AND r.id IN (?)',
            [rad.id, tenantId, valg.rolleIder]
        );
    }
    return { delt: valg.alle || valg.rolleIder.length > 0, varDelt };
}

module.exports = { MAKS_NOTAT, hentForBrukerOgMote, hentEtt, hentEgneMedDeling, hentDelteForLeser, settNotat };
