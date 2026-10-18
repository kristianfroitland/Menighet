/**
 * Enkel takstbegrenser i minnet.
 *
 * Bevisst ikke et bibliotek eller en Redis-basert løsning: appen kjører som
 * ÉN prosess (se CLAUDE.md om PM2-cluster), og formålet her er å stoppe en
 * innlogget bruker fra å oversvømme chatten — ikke å avverge et distribuert
 * angrep. Skulle appen en dag kjøre i flere prosesser, må dette flyttes til
 * et delt lager, på samme måte som WebSocket-klientlista.
 */

const bøtter = new Map();

/**
 * Returnerer true hvis handlingen er innenfor grensen, false hvis den skal
 * avvises. `nokkel` bør identifisere både brukeren og handlingen.
 */
function innenfor(nokkel, maks, vinduMs) {
    const naa = Date.now();
    const tidspunkter = (bøtter.get(nokkel) || []).filter((t) => naa - t < vinduMs);
    if (tidspunkter.length >= maks) {
        bøtter.set(nokkel, tidspunkter);
        return false;
    }
    tidspunkter.push(naa);
    bøtter.set(nokkel, tidspunkter);
    return true;
}

// Rydder bort bøtter ingen har rørt på en stund, slik at kartet ikke vokser
// i det uendelige i en prosess som lever i månedsvis.
const RYDD_INTERVALL_MS = 10 * 60 * 1000;
setInterval(() => {
    const grense = Date.now() - RYDD_INTERVALL_MS;
    for (const [nokkel, tider] of bøtter) {
        if (tider.every((t) => t < grense)) bøtter.delete(nokkel);
    }
}, RYDD_INTERVALL_MS).unref();

module.exports = { innenfor };
