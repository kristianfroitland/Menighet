/**
 * Flere tilganger på samme person (v1.67), for eksempel både møteleder og søndagsskoleleder.
 *
 * Tilgangene er en kjede: hver sjekk i appen er en liste der de sterkere alltid er med
 * (`kreverSondagsskole` slipper inn møteleder, ansatt og admin). Det en person får lov til, er
 * derfor det den STERKESTE tilgangen gir. Den ligger i `users.rolle`, som alle sjekker leser, og
 * resten i `users.ekstra_tilganger`. Slik endrer ikke dette noen tilgangssjekk.
 *
 * En ny tilgang som IKKE passer inn i kjeden (som gir noe de sterkere ikke har), krever at
 * `kreverRolle` og sjekkene i rutene også leser `ekstra_tilganger`.
 */
const KJEDE = ['admin', 'ansatt', 'moteleder', 'sondagsskoleleder', 'member'];

/**
 * Det som er krysset av i skjemaet → { rolle, ekstra }. Ukjente verdier og «member» telles ikke:
 * ingenting krysset av er en vanlig bruker.
 */
function lesTilganger(valg) {
    const valgte = KJEDE.filter((r) => r !== 'member' && [].concat(valg === undefined ? [] : valg).includes(r));
    return { rolle: valgte[0] || 'member', ekstra: valgte.slice(1) };
}

/** Alle personens tilganger, den sterkeste først. `ekstra_tilganger` kommer som «a,b» fra MariaDB. */
function alleTilganger(person) {
    const ekstra = String(person.ekstra_tilganger || '').split(',').filter(Boolean);
    return [person.rolle, ...KJEDE.filter((r) => r !== person.rolle && ekstra.includes(r))];
}

module.exports = { KJEDE, lesTilganger, alleTilganger };
