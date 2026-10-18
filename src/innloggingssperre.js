/**
 * Felles regler for å bremse passordgjetting. Brukes både for tenant-brukere
 * og master-admin, slik at den mest verdifulle kontoen i installasjonen ikke
 * er svakere beskyttet enn kundenes.
 *
 * To nivåer, med vilje:
 *  - Etter FORSOK_FOR_SPERRE feil: kort automatisk utestengelse. Rammer en
 *    angriper hardt (venting per forsøk), men en glemsom bruker slipper unna
 *    med noen minutter og trenger ikke kontakte noen.
 *  - Etter FORSOK_FOR_DEAKTIVERING feil: kontoen deaktiveres helt og må låses
 *    opp av en admin. Da er det ikke lenger en glemt bokstav, og vedvarende
 *    gjetting skal stoppes permanent, ikke bare bremses.
 *
 * Telleren ligger i databasen (ikke i minnet) nettopp fordi en angriper ellers
 * kunne nullstilt den ved å vente på en omstart.
 */

const FORSOK_FOR_SPERRE = 5;
const SPERRE_MINUTTER = 15;
const FORSOK_FOR_DEAKTIVERING = 10;

/** Er kontoen midlertidig utestengt akkurat nå? */
function erUtestengt(rad) {
    if (!rad || !rad.laast_ute_til) return false;
    return new Date(rad.laast_ute_til).getTime() > Date.now();
}

function minutterIgjen(rad) {
    if (!erUtestengt(rad)) return 0;
    return Math.max(1, Math.ceil((new Date(rad.laast_ute_til).getTime() - Date.now()) / 60000));
}

/**
 * Regner ut ny tilstand etter ETT mislykket forsøk. Returnerer feltene som
 * skal lagres, slik at kallstedet (repoet) står for selve skrivingen.
 */
function nesteTilstandEtterFeil(rad) {
    const antall = (rad && rad.feilede_innlogginger ? rad.feilede_innlogginger : 0) + 1;

    if (antall >= FORSOK_FOR_DEAKTIVERING) {
        return { antall, deaktiver: true, laastUteTil: null };
    }
    if (antall % FORSOK_FOR_SPERRE === 0) {
        return { antall, deaktiver: false, laastUteTil: new Date(Date.now() + SPERRE_MINUTTER * 60000) };
    }
    return { antall, deaktiver: false, laastUteTil: null };
}

// Tekstene tar oversetteren (res.locals.t) — før 1.51 var de faste norske setninger.
function sperremelding(rad, t) {
    return t('innlogging.sperret', { n: minutterIgjen(rad) });
}

function deaktivertMelding(t) {
    return t('innlogging.laast');
}

module.exports = {
    FORSOK_FOR_SPERRE,
    FORSOK_FOR_DEAKTIVERING,
    SPERRE_MINUTTER,
    erUtestengt,
    minutterIgjen,
    nesteTilstandEtterFeil,
    sperremelding,
    deaktivertMelding,
};
