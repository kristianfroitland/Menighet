/**
 * Tekstene til salgssiden (v1.57): locales/salg/en.json og nb.json, og den trygge
 * formateringen av dem. Egen modul uten database, så test-oversettelser kan
 * sjekke tekstene og tegne malen uten server.
 */
const fs = require('fs');
const path = require('path');

const SPRAK = ['en', 'nb'];

const TEKSTER = Object.fromEntries(SPRAK.map((sprak) => [
    sprak,
    JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'locales', 'salg', `${sprak}.json`), 'utf8')),
]));

/** De eneste kodene en salgstekst får inneholde. Ingen attributter. */
const TILLATTE = ['strong', 'em', 'b'];

/**
 * Tekst med litt formatering som trygg HTML: alt escapes først, og bare
 * <strong>, <em> og <b> (uten attributter) slippes tilbake. Tekstene er våre egne,
 * men en oversetter skal ikke kunne legge inn et skript ved et uhell.
 */
function medFormatering(tekst) {
    return String(tekst ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
        .replace(new RegExp(`&lt;(\\/?)(${TILLATTE.join('|')})&gt;`, 'g'), '<$1$2>');
}

/** Teksten uten formatering — til meta-tagger og strukturerte data. */
function utenFormatering(tekst) {
    return String(tekst ?? '').replace(new RegExp(`<\\/?(${TILLATTE.join('|')})>`, 'g'), '');
}

module.exports = { TEKSTER, SPRAK, TILLATTE, medFormatering, utenFormatering };
