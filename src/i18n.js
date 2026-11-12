const fs = require('fs');
const path = require('path');

/**
 * Oversettelser. Én JSON-fil per språk i locales/ — et nytt språk legges til
 * ved å kopiere nb.json, oversette verdiene, og legge filen i mappa. Ingen
 * kodeendring trengs.
 *
 * Norsk er fasit: mangler en nøkkel i et annet språk, faller den tilbake til
 * norsk i stedet for å vise en tom streng eller selve nøkkelen. En delvis
 * oversatt app skal fortsatt være brukbar.
 */

const STANDARD = 'nb';
const MAPPE = path.join(__dirname, '..', 'locales');
const FLERTALLSREGLER = new Map(['pl', 'uk'].map((kode) => [kode, new Intl.PluralRules(kode)]));

let sprakene = {};
let sistLest = 0;

// `node --watch` følger bare med på filer som er require-et, ikke på JSON vi
// leser selv. Uten dette måtte serveren startes manuelt hver gang noen rettet
// en oversettelse — og gjorde man det ikke, viste appen nøkkelnavn i stedet
// for tekst. Vi ser derfor på endringstidspunktet og laster på nytt ved behov.
// Sjekken er ett stat-kall per sekund, ikke per forespørsel.
const SJEKK_INTERVALL_MS = 1000;
let sistSjekket = 0;

function lesInn() {
    const nye = {};
    for (const fil of fs.readdirSync(MAPPE)) {
        if (!fil.endsWith('.json')) continue;
        try {
            nye[fil.replace(/\.json$/, '')] = JSON.parse(fs.readFileSync(path.join(MAPPE, fil), 'utf8'));
        } catch (feil) {
            console.error(`Klarte ikke lese språkfilen ${fil}:`, feil.message);
            // Beholder forrige versjon av dette språket hvis den finnes — en
            // JSON-feil midt i en redigering skal ikke tømme hele språket.
            if (sprakene[fil.replace(/\.json$/, '')]) nye[fil.replace(/\.json$/, '')] = sprakene[fil.replace(/\.json$/, '')];
        }
    }
    sprakene = nye;
}

function nyesteEndring() {
    let nyeste = 0;
    for (const fil of fs.readdirSync(MAPPE)) {
        if (!fil.endsWith('.json')) continue;
        const m = fs.statSync(path.join(MAPPE, fil)).mtimeMs;
        if (m > nyeste) nyeste = m;
    }
    return nyeste;
}

function sikreOppdatert() {
    const naa = Date.now();
    if (naa - sistSjekket < SJEKK_INTERVALL_MS) return;
    sistSjekket = naa;
    try {
        const endret = nyesteEndring();
        if (endret > sistLest) {
            lesInn();
            sistLest = endret;
        }
    } catch {
        // Mappa er borte eller uleselig — behold det vi har.
    }
}

lesInn();
sistLest = nyesteEndring();

/** [{ kode, navn }] — til nedtrekket i profilmenyen. */
function tilgjengeligeSprak() {
    sikreOppdatert();
    return Object.keys(sprakene)
        .sort()
        .map((kode) => ({ kode, navn: sprakene[kode]['sprak.navn'] || kode }));
}

function erGyldig(kode) {
    sikreOppdatert();
    return Boolean(kode && sprakene[kode]);
}

/**
 * Slår opp én tekst. `vars` fyller inn {plassholdere}, f.eks.
 * t('varsel.minSiden', { n: 5 }) → «5 min siden».
 */
function oversett(sprak, nokkel, vars) {
    sikreOppdatert();
    const norsk = sprakene[STANDARD] || {};
    const valgt = sprakene[sprak] || norsk;
    const n = Number(vars?.n);
    const form = Number.isInteger(n) ? FLERTALLSREGLER.get(sprak)?.select(n) : undefined;
    // Kall t(nøkkel, { n }) for å velge En eller en språksærskilt Faa-variant.
    if (form === 'few' && valgt[nokkel + 'Faa'] !== undefined) {
        nokkel += 'Faa';
    } else if ((n === 1 || form === 'one') &&
        (valgt[nokkel + 'En'] !== undefined || (n === 1 && norsk[nokkel + 'En'] !== undefined))) {
        nokkel += 'En';
    }
    let tekst = valgt[nokkel];
    if (tekst === undefined) tekst = norsk[nokkel];
    if (tekst === undefined) return nokkel; // synlig i UI = lett å oppdage i test
    if (!vars) return tekst;
    return tekst.replace(/\{(\w+)\}/g, (treff, navn) => (vars[navn] !== undefined ? vars[navn] : treff));
}

/** Bygger t()-funksjonen som legges på res.locals for malene. */
function lagOversetter(sprak) {
    const valgt = erGyldig(sprak) ? sprak : STANDARD;
    const t = (nokkel, vars) => oversett(valgt, nokkel, vars);
    t.sprak = valgt;
    return t;
}

module.exports = { lagOversetter, tilgjengeligeSprak, erGyldig, oversett, STANDARD };
