/**
 * Besøksstatistikk for de offentlige sidene (v1.102): salgssiden, siden om Lys og demoen, og hendelsene nedlasting av Lys,
 * demo startet, henvendelse fra kontaktskjemaet og prøveperiode startet. Vist i /master/besok.
 *
 * Personvernet (det salgssiden og personvernerklæringen lover):
 *  1. Ingen skript, ingen informasjonskapsler og ingenting fra andre verter: alt telles på serveren når siden sendes.
 *  2. Ingen IP-adresser lagres. En unik besøkende per dag er en kode (sha256) av dagens nøkkel, IP-adressen og nettleseren;
 *     kodene og nøklene slettes dagen etter, så ingen kan koble besøk på tvers av dager.
 *  3. Ber nettleseren om ikke å bli sporet (DNT eller GPC), telles besøket, men aldri som unik besøkende.
 *  4. Henvisningen lagres bare som vertsnavnet, og bare når den er en annen side. Aldri adressen, stien eller spørringen.
 *
 * Roboter, forhåndshenting og MSP-adminens egne besøk telles ikke. `registrer` kaster aldri og venter ikke på databasen
 * for den som besøker: kallet startes, og siden sendes.
 */
const crypto = require('crypto');
const repo = require('./repos/besok');
const { config } = require('./config');
const { iDag } = require('./helpers');

const HENDELSER = ['side', 'lys-mac', 'lys-windows', 'demo', 'kontakt', 'prove'];
// Sidene som telles: et fast navn per side, aldri adressen slik den ble skrevet.
const SIDER = ['/', '/no', '/lys', '/no/lys', '/demo'];
const ROBOT = /bot\b|bot\/|crawl|spider|slurp|preview|facebookexternalhit|embedly|whatsapp|telegram|curl|wget|python|httpclient|java\/|go-http|headless|lighthouse|pingdom|uptime|monitor|axios|node-fetch|undici|playwright|puppeteer|scrapy/i;

function enhet(ua) {
    if (/ipad|tablet|kindle|silk/i.test(ua)) return 'nettbrett';
    if (/mobi|iphone|ipod|android/i.test(ua)) return 'mobil';
    return 'pc';
}

/** Vertsnavnet i henvisningen, uten «www.», når den er en annen side enn vår. Ellers null. */
function kilde(req) {
    let url;
    try {
        url = new URL(String(req.get('referer') || ''));
    } catch {
        return null;
    }
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    const vert = url.hostname.toLowerCase().replace(/^www\./, '');
    const egne = new Set([String(req.hostname || '').toLowerCase().replace(/^www\./, '')]);
    try {
        if (config.baseUrlOverride) egne.add(new URL(config.baseUrlOverride).hostname.toLowerCase().replace(/^www\./, ''));
    } catch { /* ugyldig BASE_URL */ }
    if (!vert || egne.has(vert)) return null;
    return vert.slice(0, 100);
}

/**
 * Skal forespørselen telles i det hele tatt? Bare nettlesere: alle sender «Mozilla/» i User-Agent, mens skript og
 * verktøy (Node sin fetch sier bare «node», også i testpakkene) ikke gjør det.
 */
function tellbar(req) {
    const ua = String(req.get('user-agent') || '');
    if (!/mozilla\//i.test(ua) || ROBOT.test(ua)) return false;
    const formaal = `${req.get('purpose') || ''} ${req.get('sec-purpose') || ''} ${req.get('x-moz') || ''}`.toLowerCase();
    if (formaal.includes('prefetch') || formaal.includes('prerender')) return false;
    if (req.session && req.session.masterAdmin) return false;
    return true;
}

async function lagre(req, hendelse, sti, sprak) {
    const ua = String(req.get('user-agent') || '');
    const dag = iDag();
    let ny = false;
    const ikkeSpor = req.get('dnt') === '1' || req.get('sec-gpc') === '1';
    if (hendelse === 'side' && !ikkeSpor) {
        const salt = await repo.saltFor(dag);
        ny = await repo.merkBesokende(dag, crypto.createHash('sha256').update(`${salt}|${req.ip}|${ua}`).digest('hex'));
    }
    return repo.lagre({
        dag, hendelse, sti: SIDER.includes(sti) ? sti : '', kilde: hendelse === 'side' ? kilde(req) : null,
        enhet: enhet(ua), sprak: ['nb', 'en'].includes(sprak) ? sprak : '', ny,
    });
}

/** Teller en sidevisning eller hendelse. Kaster aldri, og den som besøker, venter ikke på databasen. */
function registrer(req, hendelse, { sti = '', sprak = '' } = {}) {
    if (!HENDELSER.includes(hendelse) || !tellbar(req)) return Promise.resolve(null);
    if (hendelse === 'side' && req.method !== 'GET') return Promise.resolve(null);
    return lagre(req, hendelse, sti, sprak).catch((e) => {
        console.error('Besøksstatistikken ble ikke lagret:', e.message);
        return null;
    });
}

module.exports = { registrer, HENDELSER, SIDER, enhet, kilde, tellbar };
