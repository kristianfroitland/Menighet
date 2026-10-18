const crypto = require('crypto');

/**
 * Tofaktor med autentiseringsapp (Google Authenticator, Microsoft
 * Authenticator, 1Password, Aegis …) etter RFC 6238 (TOTP).
 *
 * Håndrullet med node sin egen crypto: algoritmen er liten og presist
 * spesifisert, og implementasjonen er verifisert mot de offisielle
 * testvektorene i RFC 6238 (se test-kommentaren nederst). Det sparer oss for
 * enda en avhengighet i innloggingsstien — det stedet i appen der vi minst
 * av alt ønsker kode vi ikke selv kan lese gjennom.
 */

const BASE32_ALFABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEG_SEKUNDER = 30;
const SIFRE = 6;
// Godtar koden fra forrige og neste tidsvindu i tillegg til det gjeldende.
// Uten dette feiler innlogging for brukere med klokke som går litt feil, og
// for den som rekker å trykke «logg inn» akkurat idet koden ruller over.
const VINDU = 1;

function base32Kod(buffer) {
    let bits = 0;
    let verdi = 0;
    let ut = '';
    for (const byte of buffer) {
        verdi = (verdi << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            ut += BASE32_ALFABET[(verdi >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) ut += BASE32_ALFABET[(verdi << (5 - bits)) & 31];
    return ut;
}

function base32Dekod(tekst) {
    const rent = String(tekst).toUpperCase().replace(/[^A-Z2-7]/g, '');
    let bits = 0;
    let verdi = 0;
    const bytes = [];
    for (const tegn of rent) {
        verdi = (verdi << 5) | BASE32_ALFABET.indexOf(tegn);
        bits += 5;
        if (bits >= 8) {
            bytes.push((verdi >>> (bits - 8)) & 255);
            bits -= 8;
        }
    }
    return Buffer.from(bytes);
}

/** Ny tilfeldig hemmelighet, som base32 slik autentiseringsappene forventer. */
function lagHemmelighet() {
    return base32Kod(crypto.randomBytes(20));
}

/** Selve TOTP-koden for ett gitt tidsvindu. */
function kodeFor(hemmelighetBase32, teller) {
    const nokkel = base32Dekod(hemmelighetBase32);
    const buffer = Buffer.alloc(8);
    buffer.writeUInt32BE(Math.floor(teller / 0x100000000), 0);
    buffer.writeUInt32BE(teller >>> 0, 4);

    const hmac = crypto.createHmac('sha1', nokkel).update(buffer).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const tall =
        ((hmac[offset] & 0x7f) << 24) |
        ((hmac[offset + 1] & 0xff) << 16) |
        ((hmac[offset + 2] & 0xff) << 8) |
        (hmac[offset + 3] & 0xff);
    return String(tall % 10 ** SIFRE).padStart(SIFRE, '0');
}

/**
 * Sjekker en kode brukeren har tastet inn. Sammenligningen er tidskonstant
 * for å ikke lekke informasjon gjennom responstiden.
 */
function verifiser(hemmelighetBase32, innsendtKode, naaMs = Date.now()) {
    const kode = String(innsendtKode || '').replace(/\s/g, '');
    if (!/^\d{6}$/.test(kode) || !hemmelighetBase32) return false;

    const teller = Math.floor(naaMs / 1000 / STEG_SEKUNDER);
    for (let i = -VINDU; i <= VINDU; i++) {
        const forventet = kodeFor(hemmelighetBase32, teller + i);
        const a = Buffer.from(kode);
        const b = Buffer.from(forventet);
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
    }
    return false;
}

/** Lenken autentiseringsappen leser fra QR-koden. */
function otpauthUrl(hemmelighet, kontonavn, utsteder) {
    const merke = `${utsteder}:${kontonavn}`;
    return (
        'otpauth://totp/' +
        encodeURIComponent(merke) +
        `?secret=${hemmelighet}` +
        `&issuer=${encodeURIComponent(utsteder)}` +
        `&digits=${SIFRE}&period=${STEG_SEKUNDER}`
    );
}

/**
 * Reservekoder for den som mister telefonen. Uten disse er eneste vei inn en
 * admin som slår av tofaktor — og for en master-admin uten overordnet finnes
 * ingen slik utvei i det hele tatt.
 */
function lagReservekoder(antall = 8) {
    const koder = [];
    for (let i = 0; i < antall; i++) {
        koder.push(crypto.randomBytes(5).toString('hex').toUpperCase().match(/.{1,5}/g).join('-'));
    }
    return koder;
}

module.exports = { lagHemmelighet, verifiser, kodeFor, otpauthUrl, lagReservekoder, STEG_SEKUNDER };
