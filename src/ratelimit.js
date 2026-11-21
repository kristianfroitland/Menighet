/**
 * Takstgrensen (hvor ofte noe får skje), brukt av chatten, e-posten, skjemaene og API-ene.
 *
 * Fra 1.95 delt mellom prosessene med Redis (src/delt.js), ellers i minnet som før. Derfor asynkron: `await innenfor(...)`.
 * Formålet er fortsatt å stoppe en løpsk klient eller en som hamrer på et skjema, ikke å avverge et distribuert angrep.
 */
const delt = require('./delt');

/**
 * Gir true hvis handlingen er innenfor grensen (og teller den), false hvis den skal avvises. `nokkel` bør identifisere
 * både hvem og hva.
 */
function innenfor(nokkel, maks, vinduMs) {
    return delt.innenfor(nokkel, maks, vinduMs);
}

module.exports = { innenfor };
