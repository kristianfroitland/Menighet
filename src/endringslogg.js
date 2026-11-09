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

/**
 * [{ versjon, dato, seksjoner: [{ tittel, avsnitt: [html], punkter: [html] }] }]
 *
 * Tre slags innhold under en versjon: en linje som bare er **fet** (en overskrift), vanlige avsnitt (gjerne med en
 * **fet innledning.**), og punktlister. Før 1.81 ble avsnittene hoppet over, så versjoner som bare hadde avsnitt
 * (1.73–1.80 og flere eldre), sto tomme i appen. test-tilgang sjekker at hver versjon i CHANGELOG.md får innhold.
 */
function hentUtgivelser() {
    if (bufret && Date.now() - bufretTid < BUFFER_MS) return bufret;

    let raa;
    try {
        raa = fs.readFileSync(STI, 'utf8');
    } catch {
        return [];
    }
    bufret = lesUtgivelser(raa);
    bufretTid = Date.now();
    return bufret;
}

function lesUtgivelser(raa) {
    const utgivelser = [];
    let utgivelse = null;
    let seksjon = null;
    let punkt = null;   // punktet som samles (kan gå over flere linjer med innrykk)
    let avsnitt = null; // avsnittet som samles (går til neste tomme linje)

    const nySeksjon = (tittel) => {
        seksjon = { tittel, avsnitt: [], punkter: [] };
        utgivelse.seksjoner.push(seksjon);
    };
    const lukk = () => {
        if (punkt !== null) seksjon.punkter.push(inline(punkt.trim()));
        if (avsnitt !== null) seksjon.avsnitt.push(inline(avsnitt.trim()));
        punkt = null;
        avsnitt = null;
    };

    for (const linje of raa.split('\n')) {
        const h2 = linje.match(/^##\s+(.+)$/);
        if (h2) {
            if (utgivelse) lukk();
            const [versjon, dato] = h2[1].split('–').map((d) => d.trim());
            utgivelse = { versjon, dato: dato || '', seksjoner: [] };
            utgivelser.push(utgivelse);
            seksjon = null;
            continue;
        }
        if (!utgivelse) continue;
        if (!linje.trim()) {
            lukk();
            continue;
        }

        const fetTittel = linje.match(/^\*\*([^*]+)\*\*$/);
        if (fetTittel) {
            lukk();
            nySeksjon(fetTittel[1]);
            continue;
        }

        const listepunkt = linje.match(/^-\s+(.+)$/);
        if (listepunkt) {
            lukk();
            if (!seksjon) nySeksjon('');
            punkt = listepunkt[1];
            continue;
        }

        // Fortsettelseslinje i et punkt (innrykk under en bindestrek).
        if (punkt !== null && /^\s+\S/.test(linje)) {
            punkt += ' ' + linje.trim();
            continue;
        }
        if (avsnitt !== null) {
            avsnitt += ' ' + linje.trim();
            continue;
        }
        // Et nytt avsnitt. Kommer det etter en liste, begynner det en ny del, så teksten står etter lista og ikke foran.
        lukk();
        if (!seksjon || seksjon.punkter.length) nySeksjon('');
        avsnitt = linje.trim();
    }
    if (utgivelse) lukk();
    return utgivelser;
}

module.exports = { hentUtgivelser, lesUtgivelser };
