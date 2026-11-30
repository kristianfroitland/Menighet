/**
 * Sangtekst mellom Lys og Showflow (v1.98–1.99). Showflow lagrer ChordPro (`sanger.chordpro_tekst`); Lys skriver ren tekst
 * med delene i hakeparentes på egen linje («[Vers 1]»), og tomme linjer deler lysbildene.
 *
 *  - `tekstTilChordPro`: fra Lys (skrive-API-et). En linje med bare «[Noe]» blir {comment: Noe}; hakeparenteser ellers i en
 *    linje blir parenteser, så «Halleluja [x2]» ikke leses som en akkord. Et direktiv ({…}) på egen linje får parenteser.
 *  - `chordProTilTekst`: til Lys (app-API-et). {comment: Noe} (og {c:}, {ci:}) blir «[Noe]», akkordene tas bort, andre
 *    direktiver tas bort, og en linje med bare akkorder forsvinner. Tomme linjer står.
 *
 * Tekst fra Lys tåler turen fram og tilbake uendret, bortsett fra hakeparenteser midt i en linje (de er parenteser etterpå).
 */

function tekstTilChordPro(raa) {
    return String(raa || '').replace(/\r\n?/g, '\n').split('\n').map((linje) => {
        const overskrift = linje.trim().match(/^\[([^\]]+)\]$/);
        if (overskrift) return `{comment: ${overskrift[1].trim().replace(/[{}]/g, '')}}`;
        return linje.replace(/\[([^\]]*)\]/g, '($1)').replace(/^(\s*)\{(.*)\}(\s*)$/, '$1($2)$3');
    }).join('\n');
}

const KOMMENTAR = /^\{\s*(?:comment|c|comment_italic|ci|comment_box|cb)\s*:\s*([^}]*)\}$/i;
const DIREKTIV = /^\{[^}]*\}$/;

function chordProTilTekst(raa) {
    const ut = [];
    for (const linje of String(raa || '').replace(/\r\n?/g, '\n').split('\n')) {
        const t = linje.trim();
        const kommentar = t.match(KOMMENTAR);
        if (kommentar) {
            ut.push(`[${kommentar[1].trim()}]`);
            continue;
        }
        if (DIREKTIV.test(t)) continue;
        if (!/\[[^\]]*\]/.test(linje)) {
            ut.push(linje.replace(/\s+$/, ''));
            continue;
        }
        // Akkordene ut. Står det ingenting igjen (en linje med bare akkorder), er linja borte.
        const uten = linje.replace(/\[[^\]]*\]/g, '').replace(/ {2,}/g, ' ').replace(/\s+$/, '');
        if (uten.trim()) ut.push(uten.replace(/^\s+/, ''));
    }
    // Tomme linjer i starten og slutten, og flere tomme på rad, blir én (de deler lysbildene i Lys).
    return ut.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

module.exports = { tekstTilChordPro, chordProTilTekst };
