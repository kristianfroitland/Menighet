const crypto = require('crypto');

/** Sørger for at forespørselen har en CSRF-token i sesjonen, og returnerer den. */
function sikreCsrf(req) {
    if (!req.session.csrf) {
        req.session.csrf = crypto.randomBytes(16).toString('hex');
    }
    return req.session.csrf;
}

/** Sjekker at innsendt CSRF-token matcher sesjonens. */
function sjekkCsrf(req) {
    const innsendt = (req.body && req.body.csrf) || '';
    const forventet = req.session.csrf || '';
    if (!forventet || !innsendt) return false;
    const a = Buffer.from(innsendt);
    const b = Buffer.from(forventet);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

/** Fjerner tenant-brukerens innlogging fra sesjonen (rører ikke en ev. master-admin-sesjon). */
function loggUt(req) {
    req.session.user = null;
    // Kontoen (v1.64) logges ut samtidig — «Logg ut» gjelder alle organisasjonene.
    req.session.konto = null;
    req.session.tofaktorKonto = null;
    req.session.oauthState = null;
    req.session.oauthLeverandor = null;
}

module.exports = { sikreCsrf, sjekkCsrf, loggUt };
