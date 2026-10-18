/**
 * «Følg lederen»-tilstand for Notestativet: hvem (om noen) styrer hvilken
 * side som vises i et flersides akkordark, og hvilken side det er.
 *
 * Bevisst i minnet, ikke i databasen — dette er flyktig UI-tilstand for
 * ØYEBLIKKET (hvor i et notark en er, akkurat nå), ikke noe med varig verdi
 * å slå opp senere. Restart av serveren nullstiller alle sideposisjoner,
 * som er helt greit — akkurat som klienterPerMote i src/ws.js, som denne
 * modulen er tenkt brukt sammen med.
 *
 * Kun ÉN leder om gangen per møte: «en blar for alle», ikke én leder per
 * sang. Bytter lederen sang, følger alle med dit i tillegg til sidetallet.
 */

// String(meetingId) -> { punktId, sideIndex, rullefraksjon, lederUserId, lederNavn }
const tilstandPerMote = new Map();

function hent(meetingId) {
    return tilstandPerMote.get(String(meetingId)) || null;
}

/** Tar over ledelsen. Nullstiller alltid til side 0 på den valgte sangen. */
function taLederskap(meetingId, punktId, userId, navn) {
    tilstandPerMote.set(String(meetingId), {
        punktId, sideIndex: 0, rullefraksjon: 0, lederUserId: userId, lederNavn: navn,
    });
}

/** Kun lederen selv kan flytte siden — ellers kunne hvem som helst kapre kontrollen fra en annens skjerm. */
function settSide(meetingId, punktId, sideIndex, userId) {
    const naa = tilstandPerMote.get(String(meetingId));
    if (!naa || naa.lederUserId !== userId) return false;
    tilstandPerMote.set(String(meetingId), { ...naa, punktId, sideIndex, rullefraksjon: 0 });
    return true;
}

/**
 * Hvor langt ned i sangen lederen er.
 *
 * Et tekstbasert akkordark har ingen «sider» å bla i — det er én lang flyt.
 * Derfor sendes posisjonen som hvilken SANG lederen står i, pluss hvor langt
 * ned i akkurat det kortet (0–1). Å sende en fraksjon av hele siden i stedet
 * ville sklidd ut så snart to enheter har ulik skjermbredde og dermed ulik
 * sidehøyde; en fraksjon innenfor ett kort treffer likt på telefon og
 * nettbrett.
 */
function settRulling(meetingId, punktId, rullefraksjon, userId) {
    const naa = tilstandPerMote.get(String(meetingId));
    if (!naa || naa.lederUserId !== userId) return false;
    const klemt = Math.max(0, Math.min(1, Number(rullefraksjon) || 0));
    tilstandPerMote.set(String(meetingId), { ...naa, punktId, rullefraksjon: klemt });
    return true;
}

function slippLederskap(meetingId, userId) {
    const naa = tilstandPerMote.get(String(meetingId));
    if (naa && naa.lederUserId === userId) tilstandPerMote.delete(String(meetingId));
}

/** Kalt fra WebSocket-close: rydder automatisk om det var lederens fane som ble lukket. */
function fjernHvisLeder(meetingId, userId) {
    slippLederskap(meetingId, userId);
}

module.exports = { hent, taLederskap, settSide, settRulling, slippLederskap, fjernHvisLeder };
