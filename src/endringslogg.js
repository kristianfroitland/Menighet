const fs = require('fs');
const path = require('path');

/**
 * Endringsloggen bor i CHANGELOG.md ved rota, slik at den er lesbar i
 * kodebasen OG kan vises i appen uten å vedlikeholdes to steder.
 *
 * Parses med en liten egen leser i stedet for et markdown-bibliotek: filen
 * bruker bare overskrifter, lister og **fet**, og en full markdown-parser
 * ville dratt inn HTML-injeksjon som noe vi måtte sikre oss mot.
 */

const STI = path.join(__dirname, '..', 'CHANGELOG.md');

let bufret = null;
let bufretTid = 0;
const BUFFER_MS = 60 * 1000;

function escapeHtml(tekst) {
    return String(tekst)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** Kun **fet** og `kode` støttes — alt annet escapes. */
function inline(tekst) {
    return escapeHtml(tekst)
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/`([^`]+)`/g, '<code>$1</code>');
}

/** [{ versjon, dato, seksjoner: [{ tittel, punkter: [html] }] }] */
function hentUtgivelser() {
    if (bufret && Date.now() - bufretTid < BUFFER_MS) return bufret;

    let raa;
    try {
        raa = fs.readFileSync(STI, 'utf8');
    } catch {
        return [];
    }

    const utgivelser = [];
    let utgivelse = null;
    let seksjon = null;
    let samlet = null;

    const lukkPunkt = () => {
        if (samlet !== null && seksjon) {
            seksjon.punkter.push(inline(samlet.trim()));
            samlet = null;
        }
    };

    for (const linje of raa.split('\n')) {
        const h2 = linje.match(/^##\s+(.+)$/);
        if (h2) {
            lukkPunkt();
            const [versjon, dato] = h2[1].split('–').map((d) => d.trim());
            utgivelse = { versjon, dato: dato || '', seksjoner: [] };
            utgivelser.push(utgivelse);
            seksjon = null;
            continue;
        }
        if (!utgivelse) continue;

        const fetTittel = linje.match(/^\*\*(.+)\*\*$/);
        if (fetTittel) {
            lukkPunkt();
            seksjon = { tittel: fetTittel[1], punkter: [] };
            utgivelse.seksjoner.push(seksjon);
            continue;
        }

        const punkt = linje.match(/^-\s+(.+)$/);
        if (punkt) {
            lukkPunkt();
            if (!seksjon) {
                seksjon = { tittel: '', punkter: [] };
                utgivelse.seksjoner.push(seksjon);
            }
            samlet = punkt[1];
            continue;
        }

        // Fortsettelseslinje i et punkt (innrykk under en bindestrek).
        if (samlet !== null && /^\s+\S/.test(linje)) {
            samlet += ' ' + linje.trim();
            continue;
        }
        lukkPunkt();
    }
    lukkPunkt();

    bufret = utgivelser;
    bufretTid = Date.now();
    return utgivelser;
}

module.exports = { hentUtgivelser };
