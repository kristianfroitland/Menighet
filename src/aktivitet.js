/**
 * Skriver til aktivitetsloggen (v1.54) — «hvem slettet møtet?».
 *
 * Kalles fra rutene ETTER at handlingen har lykkes. Feiler loggingen, stopper den
 * ALDRI handlingen: feilen går til feilloggen (console.error), og brukeren merker
 * ingenting. Hvem som gjorde det, leses fra økten — for master-admin er det
 * systembrukeren med master-adminens navn og «(support)».
 */
const aktivitetRepo = require('./repos/aktivitet');
const { HANDLINGER, bemanningsendring } = require('./aktivitetstekst');

async function logg(req, res, handling, verdier = {}) {
    try {
        if (!HANDLINGER[handling]) throw new Error(`Ukjent handling i aktivitetsloggen: ${handling}`);
        const bruker = req.apiBruker || (res.locals.session && res.locals.session.user) || {};
        await aktivitetRepo.lagre(req.tenant.id, { userId: bruker.id, brukerNavn: bruker.navn, handling, verdier });
    } catch (feil) {
        console.error('Klarte ikke skrive til aktivitetsloggen:', feil);
    }
}

/**
 * Uten en forespørsel i organisasjonen (v1.99): godkjenningen av Lys skjer på installasjonens adresse, der organisasjonen
 * velges i skjemaet. Samme vern som `logg`.
 */
async function loggFor(tenantId, bruker, handling, verdier = {}) {
    try {
        if (!HANDLINGER[handling]) throw new Error(`Ukjent handling i aktivitetsloggen: ${handling}`);
        await aktivitetRepo.lagre(tenantId, { userId: bruker.id, brukerNavn: bruker.navn, handling, verdier });
    } catch (feil) {
        console.error('Klarte ikke skrive til aktivitetsloggen:', feil);
    }
}

/** Møtet slik loggen husker det: tittel og dato, ikke hele objektet. */
const moteVerdi = (mote) => ({ tittel: mote.tittel || '', dato: String(mote.dato || '').slice(0, 10) });

/**
 * Bemanningen på et møte er endret (møtesiden, matrisen, søndagsskolen). Logger
 * hvem som ble satt på og tatt av — ingenting hvis ingenting endret seg.
 */
async function loggBemanning(req, res, mote, gamle, nye, roller, personer) {
    const { lagtTil, fjernet } = bemanningsendring(gamle, nye, roller, personer);
    if (lagtTil.length === 0 && fjernet.length === 0) return;
    await logg(req, res, 'mote.bemanning', { mote: moteVerdi(mote), lagtTil, fjernet });
}

module.exports = { logg, loggFor, loggBemanning, moteVerdi };
