/**
 * Sangbibliotekene menighetene kan hente sanger fra (v1.105). En ny kilde er én fil i denne mappen med `navn`,
 * `visningsnavn`, `nettsted`, `liste(hent)` og `hentSang(punkt, { hent, vent })` (se lovsang.js), lagt til i KILDER.
 *
 * Nødbryteren `SANGKILDER_AV` (miljøvariabel, kildenavn med komma eller «alle») stopper hentingen fra en kilde og
 * skjuler den for menighetene, for eksempel hvis nettstedet ber oss stoppe. Katalogen står i databasen og kommer
 * tilbake når bryteren tas bort. Leses ved hvert kall, så en test kan sette den. Testene starter serveren med
 * `SANGKATALOG_HENTING=av` (scripts/testhjelp.js): sidene virker, men bakgrunnsjobben henter aldri fra et ekte nettsted.
 */
const KILDER = [require('./lovsang')];

function avslatt() {
    return new Set(String(process.env.SANGKILDER_AV || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
}

/** Kildene som er på. */
function aktive() {
    const av = avslatt();
    if (av.has('alle')) return [];
    return KILDER.filter((k) => !av.has(k.navn));
}

/** Kilden med dette navnet, eller null når den ikke finnes eller er slått av. */
function finn(navn) {
    return aktive().find((k) => k.navn === navn) || null;
}

module.exports = { aktive, finn, KILDER };
