/**
 * Feilsider på brukerens språk (v1.51).
 *
 * Før sto 29 steder med `res.status(…).type('text/plain').send('Fant ikke …')`:
 * alltid norsk, uten meny og uten vei videre. Nå går alle gjennom `visFeil`, som
 * tegner én felles side med oversetteren for forespørselen (`res.locals.t` —
 * satt for alle i server.js og byttet til brukerens eget språk i tenant.js).
 * Anonyme besøkende får standardspråket, som resten av innloggingen.
 *
 * Feiler selve malen, faller den tilbake til ren tekst i stedet for en ny 500 —
 * feilsiden får nettopp de forespørslene der noe annet allerede har gått galt.
 */
const { lagOversetter } = require('./i18n');

const TITTEL = {
    400: 'feilside.ugyldigTittel',
    403: 'feilside.ingenTilgangTittel',
    404: 'feilside.ikkeFunnetTittel',
    413: 'feilside.forStorTittel',
    500: 'feilside.feilTittel',
};

const TEKST = {
    400: 'feilside.ugyldig',
    403: 'feilside.ingenTilgang',
    404: 'feilside.ikkeFunnet',
    413: 'feilside.forStor',
    500: 'feilside.feil',
};

/**
 * @param status      HTTP-status (400, 403, 404, 413 eller 500; andre 4xx/5xx
 *                    får tittelen til 400/500)
 * @param tekstNokkel valgfri mer presis tekst, f.eks. 'feilside.mote'
 */
function visFeil(res, status, tekstNokkel) {
    const t = typeof res.locals.t === 'function' ? res.locals.t : lagOversetter();
    const type = TITTEL[status] ? status : status >= 500 ? 500 : 400;
    const tekst = t(tekstNokkel || TEKST[type]);
    const tenant = res.locals.tenant;
    const okt = res.locals.session || {};
    const tilbake = tenant ? `${tenant.basePath}/` : okt.masterAdmin ? '/master' : '/';

    // Vedleggsrutene setter «attachment» FØR de vet om filen finnes — uten dette
    // ble feilsiden lastet ned som en fil med vedleggets navn.
    res.removeHeader('Content-Disposition');
    res.status(status);
    // t sendes med: en feil fra body-parseren kommer FØR mellomvaren som setter
    // res.locals.t, og da manglet oversetteren i malen (fanget av test-sikkerhet).
    res.render('feilside', { status, tittel: t(TITTEL[type]), tekst, tilbake, t, session: okt }, (feil, html) => {
        if (feil) {
            console.error('Klarte ikke vise feilsiden:', feil);
            return res.type('text/plain').send(tekst);
        }
        res.type('html').send(html);
    });
}

module.exports = { visFeil };
