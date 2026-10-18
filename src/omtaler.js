/**
 * @-omtaler i delte tekstfelt (møtebeskrivelse, notat på et kjøreplanpunkt).
 *
 * Navn inneholder mellomrom, så vi kan ikke bare lese «ett ord etter @».
 * I stedet matcher vi teksten etter @ mot de faktiske navnene i
 * organisasjonen, og tar det LENGSTE navnet som passer — ellers ville
 * «@Anne Marie» truffet «Anne» og latt « Marie» bli stående som tekst.
 */

/** Fornavn brukes kun når det entydig peker på én person. */
function byggKandidater(personer) {
    const kandidater = [];
    const fornavnTeller = {};
    for (const p of personer) {
        const fornavn = (p.navn || '').trim().split(/\s+/)[0];
        if (fornavn) fornavnTeller[fornavn.toLowerCase()] = (fornavnTeller[fornavn.toLowerCase()] || 0) + 1;
    }
    for (const p of personer) {
        const navn = (p.navn || '').trim();
        if (!navn) continue;
        kandidater.push({ tekst: navn, userId: p.id });
        const fornavn = navn.split(/\s+/)[0];
        if (fornavn && fornavn.toLowerCase() !== navn.toLowerCase() && fornavnTeller[fornavn.toLowerCase()] === 1) {
            kandidater.push({ tekst: fornavn, userId: p.id });
        }
    }
    // Lengst først, slik at det mest spesifikke navnet vinner.
    return kandidater.sort((a, b) => b.tekst.length - a.tekst.length);
}

/** Bruker-id-ene som er omtalt i teksten. */
function finnOmtalte(tekst, personer) {
    if (!tekst || !personer || personer.length === 0) return [];
    const kandidater = byggKandidater(personer);
    const funnet = new Set();

    for (let i = 0; i < tekst.length; i++) {
        if (tekst[i] !== '@') continue;
        // «e-post@domene.no» er ikke en omtale — krev at @ står først eller
        // etter et tegn som ikke er en del av et ord.
        if (i > 0 && /[\w.@-]/.test(tekst[i - 1])) continue;

        const etter = tekst.slice(i + 1);
        for (const kandidat of kandidater) {
            if (etter.toLowerCase().startsWith(kandidat.tekst.toLowerCase())) {
                funnet.add(kandidat.userId);
                i += kandidat.tekst.length;
                break;
            }
        }
    }
    return [...funnet];
}

/**
 * Omtaler som er NYE siden forrige lagring. Uten dette ville hver eneste
 * redigering av et notat sende varsel på nytt til alle som står nevnt i det.
 */
function nyeOmtalte(nyTekst, gammelTekst, personer) {
    const gamle = new Set(finnOmtalte(gammelTekst, personer));
    return finnOmtalte(nyTekst, personer).filter((id) => !gamle.has(id));
}

module.exports = { finnOmtalte, nyeOmtalte };
