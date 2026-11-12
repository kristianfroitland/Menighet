const { config } = require('./config');
const feillogg = require('./feillogg');
const feilloggRepo = require('./repos/feillogg');
const { finnMedNoyaktigEpost } = require('./masterInnlogging');
const { lagOversetter } = require('./i18n');
const smtp2go = require('./smtp2go');

let kjorer = false;

/** Sender én oppsummering av nye og gjenåpnede feil. Ved avvist sending beholdes køen. */
async function kjor() {
    const til = config.masterAdmin.epost.trim();
    if (kjorer || !smtp2go.erPaa() || !smtp2go.gyldigMottaker(til)) return 0;
    kjorer = true;
    try {
        const rader = await feilloggRepo.hentVarselventende();
        if (!rader.length) return 0;
        const admin = await finnMedNoyaktigEpost(til);
        if (!admin) return 0;

        const t = lagOversetter(admin.sprak);
        const kilder = {
            feilside: t('feillogg.kildeFeilside'),
            logget: t('feillogg.kildeLogget'),
            prosess: t('feillogg.kildeProsess'),
            nettleser: t('feillogg.kildeNettleser'),
        };
        const feilloggUrl = config.baseUrlOverride.replace(/\/+$/, '') + '/master/feil';
        // Rå feilmeldinger, stier og stacktraces kan inneholde kundedata.
        const linjer = rader.map(({ id, kilde, antall }) =>
            `#${id} · ${kilder[kilde] || t('feillogg.tittel')} · ${t('feillogg.antall', { n: antall })}\n${feilloggUrl}#feil-${id}`);
        const emne = t('feillogg.varselEmne');
        const resultat = await feillogg.utenOpptak(() => smtp2go.send({
            fraNavn: 'Showflow', til, emne, tekst: [emne, ...linjer].join('\n\n'),
        }));
        if (!resultat.sendt) return 0;
        await feilloggRepo.markerVarslet(rader);
        return rader.length;
    } finally {
        kjorer = false;
    }
}

module.exports = { kjor };
