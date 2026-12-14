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
 *
 * Lovsang (v1.106) er en slik: den gir sangbiblioteket, som møteleder ikke har, og bare innholdet i bolkene der
 * planleggeren har krysset av «Lovsang kan fylle» (src/bolker.js). Den ligger bare i `ekstra_tilganger`, aldri i
 * `users.rolle`, og virker bare når organisasjonen har modulene Kjøreplan og Sanger (`harLovsang`). Leses fra
 * databasen ved hver forespørsel (`revaliderBruker` setter `req.harLovsang`), aldri fra økta.
 */
const { harModul } = require('./moduler');

const KJEDE = ['admin', 'ansatt', 'moteleder', 'sondagsskoleleder', 'member'];
// Tilgangene utenfor kjeden: alltid ekstra, uansett hva annet som er krysset av.
const TILLEGG = ['lovsang'];

/**
 * Det som er krysset av i skjemaet → { rolle, ekstra }. Ukjente verdier og «member» telles ikke:
 * ingenting krysset av er en vanlig bruker.
 */
function lesTilganger(valg) {
    const liste = [].concat(valg === undefined ? [] : valg);
    const valgte = KJEDE.filter((r) => r !== 'member' && liste.includes(r));
    return { rolle: valgte[0] || 'member', ekstra: [...valgte.slice(1), ...TILLEGG.filter((r) => liste.includes(r))] };
}

const ekstraFra = (person) => String((person && person.ekstra_tilganger) || '').split(',').filter(Boolean);

/** Alle personens tilganger, den sterkeste først og tilleggene sist. `ekstra_tilganger` kommer som «a,b» fra MariaDB. */
function alleTilganger(person) {
    const ekstra = ekstraFra(person);
    return [person.rolle, ...KJEDE.filter((r) => r !== person.rolle && ekstra.includes(r)), ...TILLEGG.filter((r) => ekstra.includes(r))];
}

/** Har personen (en rad fra `users`) Lovsang i denne organisasjonen? Avkrysset, og modulene Kjøreplan og Sanger på. */
function harLovsang(person, tenant) {
    return ekstraFra(person).includes('lovsang') && harModul(tenant, 'kjoreplan') && harModul(tenant, 'sanger');
}

module.exports = { KJEDE, TILLEGG, lesTilganger, alleTilganger, harLovsang };
