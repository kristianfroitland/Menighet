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
 *
 * Flere prosesser (v1.95, src/delt.js): hver prosess har en kopi, og hver endring sendes til de andre med et
 * versjonsnummer (tid, teller, prosess). En prosess tar bare imot en endring som er NYERE enn den den har, så to
 * endringer i to prosesser i samme øyeblikk ender likt overalt, uansett hvilken rekkefølge de kom fram i.
 */
const delt = require('./delt');

// String(meetingId) -> { punktId, sideIndex, rullefraksjon, lederUserId, lederNavn }
const tilstandPerMote = new Map();
// String(meetingId) -> versjonen av siste endring, også når tilstanden er slettet: [tid, teller, prosess]
const versjoner = new Map();
let teller = 0;

function nyVersjon() {
    teller = (teller + 1) % 1e6;
    return [Date.now(), teller, delt.PROSESS];
}

/** Er versjon a nyere enn b? */
function nyere(a, b) {
    if (!b) return true;
    if (a[0] !== b[0]) return a[0] > b[0];
    if (a[1] !== b[1]) return a[1] > b[1];
    return String(a[2]) > String(b[2]);
}

/** Setter tilstanden (null = ingen leder). Fra denne prosessen (`v` mangler) sendes den til de andre. */
function sett(meetingId, tilstand, v) {
    const id = String(meetingId);
    const egen = !v;
    const versjon = v || nyVersjon();
    if (!nyere(versjon, versjoner.get(id))) return;
    versjoner.set(id, versjon);
    if (tilstand) tilstandPerMote.set(id, tilstand);
    else tilstandPerMote.delete(id);
    if (egen) delt.publiser('standSync', { moteId: id, tilstand, v: versjon });
}

delt.lytt('standSync', (d) => {
    if (!d || !Array.isArray(d.v) || d.v.length !== 3) return;
    sett(d.moteId, d.tilstand || null, d.v);
});

// Versjonene for møter uten leder ryddes etter et døgn, så kartet ikke vokser.
setInterval(() => {
    const grense = Date.now() - 24 * 60 * 60 * 1000;
    for (const [id, v] of versjoner) if (v[0] < grense && !tilstandPerMote.has(id)) versjoner.delete(id);
}, 60 * 60 * 1000).unref();

function hent(meetingId) {
    return tilstandPerMote.get(String(meetingId)) || null;
}

/** Tar over ledelsen. Nullstiller alltid til side 0 på den valgte sangen. */
function taLederskap(meetingId, punktId, userId, navn) {
    sett(meetingId, { punktId, sideIndex: 0, rullefraksjon: 0, lederUserId: userId, lederNavn: navn });
}

/** Kun lederen selv kan flytte siden — ellers kunne hvem som helst kapre kontrollen fra en annens skjerm. */
function settSide(meetingId, punktId, sideIndex, userId) {
    const naa = tilstandPerMote.get(String(meetingId));
    if (!naa || naa.lederUserId !== userId) return false;
    sett(meetingId, { ...naa, punktId, sideIndex, rullefraksjon: 0 });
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
    sett(meetingId, { ...naa, punktId, rullefraksjon: klemt });
    return true;
}

function slippLederskap(meetingId, userId) {
    const naa = tilstandPerMote.get(String(meetingId));
    if (naa && naa.lederUserId === userId) sett(meetingId, null);
}

/** Kalt fra WebSocket-close: rydder automatisk om det var lederens fane som ble lukket. */
function fjernHvisLeder(meetingId, userId) {
    slippLederskap(meetingId, userId);
}

module.exports = { hent, taLederskap, settSide, settRulling, slippLederskap, fjernHvisLeder };
