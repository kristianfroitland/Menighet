const { config } = require('./config');

/**
 * Flyttingen til showflow.church (v1.59, trinn 3 i veikartets Fase 5).
 *
 * Med BASE_URL satt til den nye adressen og de gamle i GAMLE_DOMENER sendes alt
 * som kommer inn på en gammel adresse videre dit, permanent og med samme sti
 * (301 for GET/HEAD, 308 for skjemaer, så metoden beholdes). To unntak svarer
 * der de er:
 *  - kalenderfeeden (`/t/<navn>/feed.ics`): abonnementene folk har lagt inn i
 *    Google/Apple/Outlook må virke for alltid, og ikke alle kalenderapper følger
 *    en videresending — da forsvinner vaktene fra telefonene deres i stillhet;
 *  - /healthz (helsesjekken).
 * Lenkene INNI feeden (live-visningen) peker likevel til den nye adressen, se
 * grunnUrlFraForesporsel i helpers.js.
 *
 * Menighetenes egendomener berøres ikke — de står aldri i GAMLE_DOMENER.
 */

const FEED = /^\/t\/[^/]+\/feed\.ics(\/|$)/;

/** Den nye adressen (origin fra BASE_URL), eller null hvis BASE_URL mangler eller er ugyldig. */
function nyAdresse() {
    if (!config.baseUrlOverride) return null;
    try {
        return new URL(config.baseUrlOverride).origin;
    } catch {
        return null;
    }
}

function erGammeltDomene(vert) {
    const v = String(vert || '').toLowerCase().replace(/:\d+$/, '');
    if (!v || !config.gamleDomener.includes(v)) return false;
    // Står den nye adressen selv i lista ved en feil, skal den ikke sende til seg selv.
    const ny = nyAdresse();
    return Boolean(ny) && new URL(ny).hostname !== v;
}

function mellomvare(req, res, next) {
    if (!config.gamleDomener.length || !erGammeltDomene(req.hostname)) return next();
    if (req.path === '/healthz' || FEED.test(req.path)) return next();
    const status = req.method === 'GET' || req.method === 'HEAD' ? 301 : 308;
    // originalUrl begynner alltid med «/», så målet blir aldri en annen vert.
    res.redirect(status, nyAdresse() + req.originalUrl);
}

module.exports = { mellomvare, erGammeltDomene, nyAdresse };
