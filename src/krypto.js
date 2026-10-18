const crypto = require('crypto');
const { config } = require('./config');

/**
 * Kryptering av hemmeligheter som må kunne LESES TILBAKE i klartekst for å
 * brukes (SMTP-passord, SSO client secrets) — i motsetning til brukerpassord,
 * som hashes med bcrypt og aldri skal kunne reverseres.
 *
 * Uten dette ligger kundenes e-postpassord og OAuth-hemmeligheter åpent i
 * databasen: en backup på avveie, en feilkonfigurert DB-bruker eller en
 * fremtidig SQL-injeksjon ett vilkårlig sted ville eksponert dem direkte.
 *
 * AES-256-GCM gir både konfidensialitet og autentisering (endres teksten i
 * databasen, feiler dekrypteringen i stedet for å gi søppel). Nøkkelen
 * utledes med scrypt slik at en kort/menneskeskrevet KRYPTERINGSNOKKEL
 * fortsatt blir en full 32-byte nøkkel.
 */

const PREFIKS = 'v1:';
let nokkelBuffer = null;

function nokkel() {
    if (!nokkelBuffer) {
        // Fast salt: nøkkelen må gi SAMME resultat hver oppstart, ellers kan
        // ikke det som ble lagret i går dekrypteres i dag. Saltet gir her kun
        // domeneseparasjon fra annen bruk av samme hemmelighet.
        nokkelBuffer = crypto.scryptSync(config.krypteringsnokkel, 'teknikerkalender-hemmeligheter', 32);
    }
    return nokkelBuffer;
}

/** Krypterer en klartekst-hemmelighet for lagring. Tom/manglende verdi lagres som den er. */
function krypter(klartekst) {
    if (klartekst === null || klartekst === undefined || klartekst === '') return klartekst;
    const iv = crypto.randomBytes(12);
    const chiffer = crypto.createCipheriv('aes-256-gcm', nokkel(), iv);
    const kryptert = Buffer.concat([chiffer.update(String(klartekst), 'utf8'), chiffer.final()]);
    const tag = chiffer.getAuthTag();
    return PREFIKS + [iv.toString('base64'), tag.toString('base64'), kryptert.toString('base64')].join(':');
}

/**
 * Dekrypterer en lagret verdi. Verdier UTEN v1-prefikset returneres uendret —
 * det er hemmeligheter som ble lagret før krypteringen ble innført, og de
 * krypteres automatisk neste gang de lagres på nytt. Dermed trengs ingen
 * risikabel engangsmigrering av eksisterende data.
 */
function dekrypter(lagret) {
    if (!lagret || typeof lagret !== 'string' || !lagret.startsWith(PREFIKS)) return lagret;
    try {
        const [ivB64, tagB64, dataB64] = lagret.slice(PREFIKS.length).split(':');
        const dechiffer = crypto.createDecipheriv('aes-256-gcm', nokkel(), Buffer.from(ivB64, 'base64'));
        dechiffer.setAuthTag(Buffer.from(tagB64, 'base64'));
        return Buffer.concat([dechiffer.update(Buffer.from(dataB64, 'base64')), dechiffer.final()]).toString('utf8');
    } catch {
        // Feil nøkkel (f.eks. KRYPTERINGSNOKKEL endret) eller tuklet data.
        // Returnerer null slik at kallstedet ser "ingen hemmelighet satt" og
        // ber om at den legges inn på nytt — bedre enn å krasje forespørselen.
        console.error('Klarte ikke dekryptere en lagret hemmelighet — er KRYPTERINGSNOKKEL endret?');
        return null;
    }
}

module.exports = { krypter, dekrypter };
