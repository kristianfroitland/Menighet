/**
 * Kjøreplanen som utkast (v1.82, migrering 078): `meetings.plan_publisert`. Til den publiseres, ser bare admin, ansatt og
 * møteleder kjøreplanen; alle andre ser møtet, tiden og bemanningen, men ikke punktene (heller ikke øvelsens).
 *
 * ÉN regel, brukt overalt der en vanlig bruker kan se planen: møtesiden, notestativet, live-visningen og sceneklokka
 * (også over WebSocket), kalenderfeeden, søket og EasyWorship-eksport for tildelte skjermteknikere.
 * Program, PDF, styring, kontrollrom og API-et krever møteredigering. En ny side som viser
 * kjøreplanen til andre enn møteredigerere, må gå gjennom `forLeser`.
 */
const REDIGERERE = ['admin', 'ansatt', 'moteleder'];

/** Ser denne personen kjøreplaner som ikke er publisert? (Rollen er den sterkeste tilgangen, se src/tilganger.js.) */
function kanSeUtkast(rolle, erMasterAdmin = false) {
    return !!erMasterAdmin || REDIGERERE.includes(rolle);
}

/** Er planen skjult for denne leseren? */
function erSkjult(mote, rolle, erMasterAdmin = false) {
    return !!mote && mote.planPublisert === false && !kanSeUtkast(rolle, erMasterAdmin);
}

/**
 * Møtet slik leseren skal se det: uendret, eller uten punktene (`planSkjult: true`). Lager en kopi; originalen røres ikke.
 */
function forLeser(mote, rolle, erMasterAdmin = false) {
    if (!erSkjult(mote, rolle, erMasterAdmin)) return mote;
    return {
        ...mote,
        kjoreplan: [],
        ovelse: mote.ovelse ? { ...mote.ovelse, punkter: [] } : null,
        aktivtPunktId: null,
        planSkjult: true,
    };
}

/** Rollen og master-flagget fra økten (res.locals.session). */
function leser(res) {
    const okt = res.locals.session || {};
    return [okt.user ? okt.user.rolle : null, !!okt.masterAdmin];
}

module.exports = { REDIGERERE, kanSeUtkast, erSkjult, forLeser, leser };
