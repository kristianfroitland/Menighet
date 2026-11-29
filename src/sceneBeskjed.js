/**
 * Beskjed til sceneklokka (v1.97): en tekst over alt annet på sceneskjermen, med størrelse, farge og plassering valgt i
 * kontrollrommet. Lagret som JSON i `meetings.scene_beskjed` (migrering 090) og sendt ut i live-statusen (src/ws.js).
 *
 * Hvitelisten står her, og brukes både når beskjeden lagres og når den leses: det som står i databasen eller kommer
 * fra skjemaet, når aldri sceneklokka uten å ha gått gjennom `rens`. Fargene og størrelsene er navn, ikke CSS: siden
 * oversetter dem til klasser (views/moteScene.ejs), så ingen kan sende inn sin egen stil.
 */
const MAKS_TEGN = 200;
const STORRELSER = ['liten', 'middels', 'stor', 'storst'];
const FARGER = ['gul', 'rod', 'gronn', 'bla', 'hvit'];
const PLASSERINGER = ['oppe', 'midt', 'nede'];
const STANDARD = { storrelse: 'stor', farge: 'gul', plassering: 'nede' };

const velg = (verdi, lov, standard) => (lov.includes(verdi) ? verdi : standard);

/** En gyldig beskjed, eller null (ingen tekst = ingen beskjed). `id` skiller to like beskjeder sendt etter hverandre. */
function rens(kilde) {
    if (!kilde || typeof kilde !== 'object') return null;
    const tekst = typeof kilde.tekst === 'string' ? kilde.tekst.replace(/\r\n?/g, '\n').trim().slice(0, MAKS_TEGN) : '';
    if (!tekst) return null;
    return {
        tekst,
        storrelse: velg(kilde.storrelse, STORRELSER, STANDARD.storrelse),
        farge: velg(kilde.farge, FARGER, STANDARD.farge),
        plassering: velg(kilde.plassering, PLASSERINGER, STANDARD.plassering),
        id: typeof kilde.id === 'string' && /^[a-z0-9]{1,24}$/.test(kilde.id) ? kilde.id : null,
    };
}

/**
 * Fra skjemaet i kontrollrommet. Kontrollrommet gir beskjeden en id (den samme som sceneklokka på maskinen alt har fått
 * over kanalen, så den ikke blinker to ganger); ellers lages en. Id-en sier bare om det er en ny beskjed.
 */
function les(body) {
    const beskjed = rens(body);
    if (beskjed && !beskjed.id) beskjed.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    return beskjed;
}

function fraDb(tekst) {
    if (!tekst) return null;
    try {
        return rens(JSON.parse(tekst));
    } catch {
        return null;
    }
}

const tilDb = (beskjed) => (beskjed ? JSON.stringify(rens(beskjed)) : null);

module.exports = { les, rens, fraDb, tilDb, MAKS_TEGN, STORRELSER, FARGER, PLASSERINGER, STANDARD };
