/**
 * Demoskjemaet på salgssiden (v1.57): «Bestill en demo» → innboksen hos MSP-admin (v1.70, repos/henvendelser.js).
 *
 * Flyttet inn fra salgssidens egen lille tjeneste (salgsside-pakke/server/
 * contact.mjs), med samme vern. En robot poster rett mot adressen og kjører
 * aldri sidens skript, så alt sjekkes her også:
 *
 *   - honningkrukkene fylt ut          → «takk», og kastes
 *   - mangler token, eller skjemaet ble
 *     fylt ut på under fire sekunder   → avvist
 *   - over 3 i timen / 10 i døgnet fra
 *     samme IP                         → 429 (sjekkes i ruta, etter de to over)
 *   - mangler felt, ugyldig e-post     → avvist
 *   - mest lenker eller kjente spamord → «takk», og kastes (ingen tilbakemelding
 *     å finjustere etter)
 *
 * `vurder` er ren og testes uten nettverk. Det sendes ingen e-post når skjemaet fylles ut, heller ikke en
 * bekreftelse til adressen som ble skrevet inn: da kunne hvem som helst fått oss til å sende e-post til hvem som helst.
 */
const MIN_MS = 4000;

const enLinje = (v, maks = 200) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, maks);
const erEpost = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length < 254;

/**
 * → { utfall: 'kast' | 'avvis' | 'send', grunn, data }
 * `kast` svares med 200 (roboten skal tro det gikk), `avvis` med 400.
 */
function vurder(felter) {
    const f = felter || {};
    if (enLinje(f.website) || enLinje(f._gotcha)) return { utfall: 'kast', grunn: 'honningkrukke' };

    const brukt = Number(f.elapsed || 0);
    const token = enLinje(f.token, 64);
    if (!/^[a-z0-9]+\.[a-z0-9]+\.[a-z0-9]+$/i.test(token) || !brukt || brukt < MIN_MS) {
        return { utfall: 'avvis', grunn: 'token' };
    }

    const data = {
        navn: enLinje(f.name, 120),
        kirke: enLinje(f.church, 160),
        epost: enLinje(f.email, 254).toLowerCase(),
        telefon: enLinje(f.phone, 60),
        storrelse: enLinje(f.size, 40),
        melding: String(f.message ?? '').replace(/\r/g, '').trim().slice(0, 4000),
    };
    if (!data.navn || !data.kirke || !data.storrelse || !erEpost(data.epost)) {
        return { utfall: 'avvis', grunn: 'felter' };
    }

    const lenker = (data.melding.match(/https?:\/\/|www\./gi) || []).length;
    if (lenker > 3 || /\b(viagra|casino|crypto airdrop|seo services|backlinks)\b/i.test(data.melding)) {
        return { utfall: 'kast', grunn: 'spam' };
    }
    return { utfall: 'send', data };
}

module.exports = { vurder, MIN_MS };
