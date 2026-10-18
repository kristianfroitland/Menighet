const { pool } = require('../db');

/**
 * Søndagsskolens egne tekstfelt per møte (migrering 041).
 *
 * Bemanningen ligger IKKE her — søndagsskolerollene er vanlige
 * bemanningsroller, merket med `staffing_roles.gruppe = 'sondagsskole'`, og
 * lagres i `tildelinger` som alt annet. Det er nettopp poenget: de skal vises
 * i matrisen og på møtet uten å være en egen datamodell.
 *
 * Denne filen dekker bare det regnearket hadde som ren tekst: tema for hver
 * aldersgruppe, hva som serveres, og et notat.
 */

const FELT = ['tema_eldre', 'tema_yngre', 'mat', 'notat'];

/** { meetingId: { tema_eldre, tema_yngre, mat, notat } } for flere møter. */
async function hentForMoter(meetingIder) {
    if (!meetingIder || meetingIder.length === 0) return {};
    const [rader] = await pool.query(
        'SELECT * FROM mote_sondagsskole WHERE meeting_id IN (?)',
        [meetingIder]
    );
    const kart = {};
    for (const r of rader) kart[r.meeting_id] = r;
    return kart;
}

async function hentForMote(meetingId) {
    const [rader] = await pool.query('SELECT * FROM mote_sondagsskole WHERE meeting_id = ?', [meetingId]);
    return rader[0] || null;
}

/**
 * Lagrer feltene for ett møte.
 *
 * Raden opprettes først når noe faktisk fylles ut, og fjernes igjen når alt
 * tømmes — da slipper vi tomme rader for hvert eneste møte hos en menighet
 * som ikke bruker søndagsskole.
 *
 * Kolonnenavnene kommer fra FELT, aldri fra skjemaet.
 */
async function lagre(meetingId, verdier) {
    const rensket = {};
    for (const felt of FELT) {
        const v = String(verdier[felt] === undefined || verdier[felt] === null ? '' : verdier[felt]).trim();
        rensket[felt] = v ? v.slice(0, felt === 'notat' ? 2000 : 255) : null;
    }

    if (FELT.every((f) => rensket[f] === null)) {
        await pool.query('DELETE FROM mote_sondagsskole WHERE meeting_id = ?', [meetingId]);
        return;
    }

    const kolonner = FELT.join(', ');
    const plasser = FELT.map(() => '?').join(', ');
    const oppdater = FELT.map((f) => `${f} = VALUES(${f})`).join(', ');
    await pool.query(
        `INSERT INTO mote_sondagsskole (meeting_id, ${kolonner}) VALUES (?, ${plasser})
         ON DUPLICATE KEY UPDATE ${oppdater}`,
        [meetingId, ...FELT.map((f) => rensket[f])]
    );
}

module.exports = { FELT, hentForMoter, hentForMote, lagre };
