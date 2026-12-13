/**
 * Bakgrunnsjobben som fyller den felles sangkatalogen (v1.105). Kjøres hver time av lederen (`somLeder` i server.js), men
 * gjør noe bare når det er over 20 timer siden kilden sist ble sjekket. Høflig mot kilden:
 *  - bare én forespørsel om gangen, med `PAUSE_MS` etter hver (også etter en feil);
 *  - en sang hentes bare når den er ny, endret i sitemap (`lastmod`), tilbake etter å ha vært borte, eller (uten
 *    `lastmod`) eldre enn 30 dager. Første runde for lovsang.no tar rundt 25 minutter, siden bare noen få forespørsler;
 *  - 429 eller 503, eller tre feil på rad, stopper runden. Den fortsetter neste døgn.
 * En sang som er borte fra sitemap, merkes `borte` (vises ikke), men bare når sitemap har minst halvparten av sangene
 * katalogen har: et tomt eller halvt sitemap betyr at noe er galt hos kilden, ikke at sangene er fjernet.
 */
const kilder = require('./index');
const repo = require('../repos/sangkatalog');
const { hentTrygt } = require('../tryggHenting');

const PAUSE_MS = 1500;
const TIMER_MELLOM = 20;
const USER_AGENT = 'Showflow-sangbibliotek/1.0 (+https://showflow.church)';

const sov = (ms) => new Promise((r) => setTimeout(r, ms));

/** Henter en adresse som tekst gjennom `tryggHenting` (ingen interne adresser, frist og grense på størrelsen). */
async function hentFraNett(adresse) {
    const { status, tekst } = await hentTrygt(adresse, {
        headers: { 'User-Agent': USER_AGENT, Accept: '*/*' }, maksBytes: 2 * 1024 * 1024, tidsavbruddMs: 30000,
    });
    if (status === 200) return tekst;
    const feil = new Error(`${adresse} svarte ${status}`);
    feil.stopp = status === 429 || status === 503;
    throw feil;
}

/**
 * Én runde for én kilde. `hent` og `vent` byttes ut i testene. Gir { hentet, feil, borte, stoppet } der `stoppet` er
 * grunnen når runden stoppet før den var ferdig.
 */
async function oppdaterKilde(kilde, { hent = hentFraNett, vent = () => sov(PAUSE_MS) } = {}) {
    const resultat = { hentet: 0, feil: 0, borte: 0, stoppet: null };
    let punkter;
    try {
        punkter = await kilde.liste(hent);
    } catch (feil) {
        // Sitemap kom ikke: prøv igjen neste time (sist sjekket endres ikke).
        resultat.stoppet = feil.message;
        await repo.settStatus(kilde.navn, { sjekket: false, feil: feil.message });
        return resultat;
    }
    await vent();

    const fra = new Map((await repo.hentForJobben(kilde.navn)).map((r) => [r.kilde_id, r]));
    const aktive = [...fra.values()].filter((r) => !r.borte).length;
    if (punkter.length === 0 || punkter.length < aktive / 2) {
        resultat.stoppet = `sitemap har ${punkter.length} sanger, katalogen ${aktive}`;
        await repo.settStatus(kilde.navn, { sjekket: true, feil: resultat.stoppet });
        return resultat;
    }
    resultat.borte = await repo.merkBorte(kilde.navn, punkter.map((p) => p.kildeId));

    let feilPaRad = 0;
    for (const punkt of punkter) {
        const rad = fra.get(punkt.kildeId);
        if (rad && !rad.borte && (punkt.endret ? rad.endret_hos_kilde === punkt.endret : !rad.gammel)) continue;
        try {
            await repo.lagre(kilde.navn, punkt, await kilde.hentSang(punkt, { hent, vent }));
            resultat.hentet++;
            feilPaRad = 0;
        } catch (feil) {
            resultat.feil++;
            feilPaRad++;
            if (rad) await repo.merkFeil(kilde.navn, punkt.kildeId, feil.message);
            console.error(`Sangkatalogen: ${kilde.navn}/${punkt.kildeId} ble ikke hentet: ${feil.message}`);
            if (feil.stopp || feilPaRad >= 3) {
                resultat.stoppet = feil.message;
                break;
            }
            await vent();
        }
    }
    await repo.settStatus(kilde.navn, { sjekket: true, feil: resultat.stoppet });
    return resultat;
}

let kjorer = false;

/**
 * Sjekker hver kilde som er på og ikke er sjekket de siste 20 timene. Gir én linje per kilde som ble sjekket.
 * `kilder` byttes ut i testene. Én runde om gangen i prosessen (en runde kan ta lenger enn en time).
 */
async function oppdaterAlle({ kilder: liste = kilder.aktive(), ...valg } = {}) {
    if (kjorer) return [];
    kjorer = true;
    try {
        const ut = [];
        for (const kilde of liste) {
            if ((await repo.status(kilde.navn, TIMER_MELLOM)).nylig) continue;
            ut.push({ kilde: kilde.navn, ...(await oppdaterKilde(kilde, valg)) });
        }
        return ut;
    } finally {
        kjorer = false;
    }
}

module.exports = { oppdaterKilde, oppdaterAlle, PAUSE_MS, USER_AGENT };
