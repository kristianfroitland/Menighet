const crypto = require('crypto');
const { config } = require('./config');
const users = require('./repos/users');
const masterAdmins = require('./repos/masterAdmins');

/**
 * Binder en økt til passordet som ble kontrollert ved innlogging. HMAC gjør at
 * passordhashen aldri legges i den lesbare sesjonskaken. Også SSO-økter bindes
 * til nåværende passord, slik at en tilbakestilling tilbakekaller gamle økter.
 */
function passordMerke(rad) {
    return crypto.createHmac('sha256', config.sessionSecret)
        .update('okt-passord:' + (rad.passord_hash || ''))
        .digest('hex');
}

/**
 * Kontrolleres før rutene, også før «velg organisasjon» og andre faktor.
 * Eldre økter uten merke krever ny innlogging. En gammel økt skal aldri
 * oppgraderes med dagens passord uten at personen autentiserer seg på nytt.
 */
async function kontroller(req, res, next) {
    const okt = req.session;
    const oppslag = [
        ['user', (v) => users.finn(v.tenantId, v.id)],
        ['konto', (v) => users.finnKonto(v.id)],
        ['tofaktor', (v) => users.finn(v.tenantId, v.userId)],
        ['tofaktorKonto', (v) => users.finnKonto(v.id)],
        ['masterAdmin', (v) => masterAdmins.finnVedId(v.id)],
        ['masterTofaktor', (v) => masterAdmins.finnVedId(v.id)],
    ];
    for (const [felt, hent] of oppslag) {
        const verdi = okt && okt[felt];
        if (!verdi) continue;
        const rad = verdi.passordMerke ? await hent(verdi) : null;
        if (!rad || verdi.passordMerke !== passordMerke(rad)) okt[felt] = null;
    }
    next();
}

module.exports = { passordMerke, kontroller };
