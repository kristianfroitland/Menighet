const { pool } = require('../db');

/**
 * Den enkeltes egne visningsvalg (migrering 037).
 *
 * Én rad = «denne brukeren har skjult dette for seg selv». Fravær av rad =
 * følg organisasjonen.
 *
 * Modellen er bevisst enveis: en bruker kan bare skjule MER enn admin har
 * gjort, aldri slå på igjen noe organisasjonen har skrudd av. Derfor gjøres
 * sammenslåingen med OG (`bareHvisBegge`), ikke med en overstyring.
 */

// Samme nøkler som tenant_settings, og samme liste som siles mot i settVisningsvalg.
// Kartet oversetter mellom kolonnenavnet (skjemaets feltverdi) og navnet
// malene faktisk leser.
const VALG = {
    vis_merknader: 'visMerknader',
    vis_autoscroll: 'visAutoscroll',
    vis_programpanel: 'visProgrampanel',
    vis_presentasjon: 'visPresentasjon',
    vis_live_sluttanslag: 'visLiveSluttanslag',
    vis_live_nedtelling: 'visLiveNedtelling',
    vis_live_notater: 'visLiveNotater',
    vis_live_fremdrift: 'visLiveFremdrift',
};

/** Settet med nøkler denne brukeren har skjult. */
async function hentSkjulte(userId) {
    if (!userId) return new Set();
    const [rader] = await pool.query(
        'SELECT nokkel FROM bruker_visningsvalg WHERE user_id = ?', [userId]
    );
    return new Set(rader.map((r) => r.nokkel));
}

/**
 * Lagrer hvilke brukeren har skjult. `skjulte` siles mot VALG — en oppdiktet
 * verdi fra skjemaet kan ikke bli en rad.
 */
async function sett(userId, skjulte) {
    const gyldige = (skjulte || []).filter((n) => Object.prototype.hasOwnProperty.call(VALG, n));
    const tilkobling = await pool.getConnection();
    try {
        await tilkobling.beginTransaction();
        await tilkobling.query('DELETE FROM bruker_visningsvalg WHERE user_id = ?', [userId]);
        for (const nokkel of gyldige) {
            await tilkobling.query(
                'INSERT INTO bruker_visningsvalg (user_id, nokkel) VALUES (?, ?)', [userId, nokkel]
            );
        }
        await tilkobling.commit();
    } catch (feil) {
        await tilkobling.rollback();
        throw feil;
    } finally {
        tilkobling.release();
    }
}

/**
 * Slår brukerens valg sammen med organisasjonens, rett på settings-objektet.
 *
 * Objektet er ferskt per forespørsel (tenants-repoet cacher ikke), så det er
 * trygt å endre her — men det er verdt å vite: gjør noen det om til en cache
 * senere, må dette flyttes ut i en kopi.
 */
function slaSammen(settings, skjulte) {
    for (const [kolonne, felt] of Object.entries(VALG)) {
        if (skjulte.has(kolonne)) settings[felt] = false;
    }
    return settings;
}

module.exports = { VALG, hentSkjulte, sett, slaSammen };
