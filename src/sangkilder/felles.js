/**
 * Det kildene og importen deler (v1.105): å sammenligne titler og artister, og å se om et akkordark har akkorder.
 */

/** Tittelen uten «(Live)» eller «(Live fra …)» til slutt. */
function renTittel(tittel) {
    return String(tittel || '').replace(/\s*\((?=[^()]*\blive\b)[^()]*\)\s*$/i, '').trim();
}

/** Slik Showflow sammenligner titler (som skrive-API-ets synkronisering): NFC, ett mellomrom, små bokstaver. */
function tittelNokkel(tittel) {
    return String(tittel || '').normalize('NFC').split(/\s+/).filter(Boolean).join(' ').toLowerCase();
}

/** Ord som ikke sier noe om hvem som har laget sangen. */
const VANLIGE_ORD = new Set(['lovsang', 'worship', 'kirken', 'kirke', 'church', 'live', 'band', 'feat', 'music', 'musikk', 'med', 'and', 'og']);

function ord(tekst) {
    return new Set((String(tekst || '').toLowerCase().normalize('NFC').match(/[\p{L}\p{N}]+/gu) || [])
        .filter((o) => o.length >= 3 && !VANLIGE_ORD.has(o)));
}

/**
 * Om artisten menigheten har skrevet, kan være den samme som artisten eller låtskriveren hos kilden. En tom artist (eller
 * bare vanlige ord) passer alltid. Ellers må de dele et ord: «Impuls» passer med «Impuls Lovsang», «Hillsong» gjør ikke.
 */
function sammeOpphav(artistIShowflow, artistOgLaatskriver) {
    const her = ord(artistIShowflow);
    if (her.size === 0) return true;
    const der = ord(artistOgLaatskriver);
    for (const o of her) if (der.has(o)) return true;
    return false;
}

/**
 * Om et akkordark har akkorder: en akkord i hakeparentes som begynner med en tone (A–H). Tekst fra Lys har aldri
 * hakeparenteser (de blir parenteser i `tekstTilChordPro`), og «[x2]» er ingen akkord.
 */
function harAkkorder(chordpro) {
    return /\[[A-H][^\]\n]{0,15}\]/.test(String(chordpro || ''));
}

module.exports = { renTittel, tittelNokkel, sammeOpphav, harAkkorder, VANLIGE_ORD };
