/**
 * Det to innlogginger har felles for MSP-adminen (v1.70.1): /master og den vanlige /logg-inn. Passordet, sperren
 * og tofaktor er MSP-adminens egne, også når samme e-post har en konto i en organisasjon.
 *
 * **Kontoens passord gir aldri MSP-tilgang.** Det kan en organisasjons admin kjenne (se `bekreftet` i
 * migrering 061), og samme e-post alene beviser ingenting. Derfor kobles de to aldri automatisk.
 */
const { passordMerke } = require('./oktSikkerhet');
const tofaktor = require('./tofaktor');
const sperre = require('./innloggingssperre');
const masterAdminsRepo = require('./repos/masterAdmins');
const { sammeEpost } = require('./repos/users');

/**
 * MSP-adminen med NØYAKTIG denne adressen, eller null. `finnVedEpost` følger databasens sortering, der
 * kåri@x.no og kari@x.no er like (se «Kontoer» i CLAUDE.md).
 */
async function finnMedNoyaktigEpost(epost) {
    const bruker = await masterAdminsRepo.finnVedEpost(epost);
    return bruker && sammeEpost(bruker.epost, epost) ? bruker : null;
}

/** Riktig passord: tofaktor hvis det er på, ellers inn. Ingen økt og ingen nullstilling før koden er bekreftet. */
async function slippInn(req, res, bruker) {
    if (tofaktor.harTofaktor(bruker)) {
        req.session.masterTofaktor = { id: bruker.id, startet: Date.now(), passordMerke: passordMerke(bruker) };
        return res.render('masterTofaktor', { feil: '' });
    }
    if (bruker.feilede_innlogginger > 0) await masterAdminsRepo.nullstillFeiledeInnlogginger(bruker.id);
    req.session.masterAdmin = { passordMerke: passordMerke(bruker), id: bruker.id, epost: bruker.epost, navn: bruker.navn, sprak: bruker.sprak };
    return res.redirect('/master');
}

/**
 * Feil passord. Master-admin deaktiveres ALDRI automatisk (da kunne en angriper låst eieren ute av hele
 * installasjonen med vilje): vedvarende gjetting gir en ny utestengelse i stedet.
 */
async function registrerFeil(bruker) {
    const tilstand = sperre.nesteTilstandEtterFeil(bruker);
    if (tilstand.deaktiver) {
        tilstand.deaktiver = false;
        tilstand.laastUteTil = new Date(Date.now() + sperre.SPERRE_MINUTTER * 60000);
    }
    await masterAdminsRepo.registrerFeiletInnlogging(bruker.id, tilstand);
    return tilstand;
}

module.exports = { finnMedNoyaktigEpost, slippInn, registrerFeil };
