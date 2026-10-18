const bcrypt = require('bcryptjs');
const totp = require('./totp');
const { krypter, dekrypter } = require('./krypto');

/**
 * Delt tofaktor-logikk for både tenant-brukere og master-admin. Begge lagrer
 * feltene likt (`totp_hemmelighet`, `totp_aktivert`, `totp_reservekoder`), så
 * denne modulen tar imot en hvilken som helst slik rad.
 */

const BCRYPT_RUNDER = 10;

function harTofaktor(rad) {
    return Boolean(rad && rad.totp_aktivert && rad.totp_hemmelighet);
}

/** Klartekst-hemmeligheten, eller null hvis den ikke lar seg dekryptere. */
function hemmelighetFor(rad) {
    return rad ? dekrypter(rad.totp_hemmelighet) : null;
}

function krypterHemmelighet(hemmelighet) {
    return krypter(hemmelighet);
}

/** Én bcrypt-hash per linje. */
function hashReservekoder(koder) {
    return koder.map((kode) => bcrypt.hashSync(normaliser(kode), BCRYPT_RUNDER)).join('\n');
}

function normaliser(kode) {
    return String(kode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Sjekker en innsendt verdi mot både autentiseringsappen og reservekodene.
 *
 * En brukt reservekode fjernes fra lista (returneres som `nyeReservekoder`,
 * som kallstedet må lagre) — ellers ville en kode som lekker fra en utskrift
 * eller en skjermdump fungere om igjen for alltid.
 */
async function sjekkKode(rad, innsendt) {
    const verdi = String(innsendt || '').trim();
    if (!verdi) return { ok: false };

    const hemmelighet = hemmelighetFor(rad);
    if (hemmelighet && totp.verifiser(hemmelighet, verdi)) {
        return { ok: true, viaReservekode: false };
    }

    const hasher = (rad.totp_reservekoder || '').split('\n').filter(Boolean);
    const normalisert = normaliser(verdi);
    // Reservekoder er 10 heksadesimale tegn; alt annet er en app-kode som
    // allerede er avvist over, og skal ikke koste oss åtte bcrypt-runder.
    if (!/^[0-9A-F]{10}$/.test(normalisert)) return { ok: false };

    for (let i = 0; i < hasher.length; i++) {
        if (await bcrypt.compare(normalisert, hasher[i])) {
            const gjenstaende = hasher.filter((_, j) => j !== i);
            return {
                ok: true,
                viaReservekode: true,
                nyeReservekoder: gjenstaende.join('\n'),
                antallIgjen: gjenstaende.length,
            };
        }
    }
    return { ok: false };
}

module.exports = {
    harTofaktor,
    hemmelighetFor,
    krypterHemmelighet,
    hashReservekoder,
    sjekkKode,
    lagHemmelighet: totp.lagHemmelighet,
    lagReservekoder: totp.lagReservekoder,
    otpauthUrl: totp.otpauthUrl,
};
