/**
 * Demoskjemaet på salgssiden (v1.57): «Bestill en demo» → e-post til WLG Media.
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
 * `vurder` er ren og testes uten nettverk. Sendingen bruker installasjonens egen
 * SMTP fra .env (KONTAKT_*), aldri en organisasjons.
 */
const nodemailer = require('nodemailer');
const { config } = require('./config');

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

/** E-posten til WLG Media. Svar går rett til den som spurte (replyTo). */
function lagEpost(data) {
    const tekst = [
        'Ny demoforespørsel fra salgssiden (Showflow).',
        '',
        'Navn:      ' + data.navn,
        'Menighet:  ' + data.kirke,
        'E-post:    ' + data.epost,
        'Telefon:   ' + (data.telefon || '—'),
        'Størrelse: ' + data.storrelse,
        '',
        data.melding || '(ingen melding)',
        '',
        '—',
        'Svar rett på denne e-posten, så går svaret til ' + data.epost + '.',
    ].join('\n');
    return {
        from: { name: 'Showflow', address: config.kontakt.fra },
        to: config.kontakt.til,
        replyTo: { name: data.navn, address: data.epost },
        subject: 'Demoforespørsel — ' + data.kirke,
        text: tekst,
    };
}

function erSattOpp() {
    return !!(config.kontakt.smtpHost && config.kontakt.fra && config.kontakt.til);
}

let transport = null;
function hentTransport() {
    if (!transport) {
        const k = config.kontakt;
        transport = nodemailer.createTransport({
            host: k.smtpHost,
            port: k.smtpPort,
            // 465 er TLS fra start; 587/2525 bruker STARTTLS, og da kreves det —
            // med mindre KONTAKT_SMTP_UTEN_TLS=1 (egen tjener på samme maskin).
            secure: !k.utenTls && k.smtpPort === 465,
            requireTLS: !k.utenTls && k.smtpPort !== 465,
            ignoreTLS: k.utenTls,
            auth: k.smtpBruker ? { user: k.smtpBruker, pass: k.smtpPassord } : undefined,
            connectionTimeout: 10000,
            greetingTimeout: 10000,
            socketTimeout: 20000,
        });
    }
    return transport;
}

async function send(data) {
    await hentTransport().sendMail(lagEpost(data));
}

module.exports = { vurder, lagEpost, send, erSattOpp, MIN_MS };
