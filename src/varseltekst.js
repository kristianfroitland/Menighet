/**
 * Varselets tekst, på leserens språk (v1.49).
 *
 * Et varsel lagres som en tekstnøkkel (`varseltekst.bemanning`) og verdiene
 * som skal inn i den (rolle, navn, møte …). Her lages setningen — når den
 * vises i bjella, i push-varselet og på /varsler — med språket til den som
 * leser. Datoer formateres også først nå, så de følger språket.
 *
 * Verdiene er det brukerne selv har skrevet (navn, roller, møtetitler,
 * meldinger) og oversettes aldri. Malene escaper teksten som før.
 *
 * Gamle varsler (fra før 1.49) har ingen nøkkel og vises med den lagrede
 * norske teksten. Det samme gjør et varsel med en nøkkel som ikke finnes
 * (f.eks. etter en nedgradering) — hellere norsk enn en rå nøkkel.
 */

const { formaterDato } = require('./helpers');

function moteNavn(mote, t) {
    if (!mote || !mote.dato) return (mote && mote.tittel) || '';
    const dato = formaterDato(String(mote.dato).slice(0, 10), t);
    return mote.tittel ? `${mote.tittel} (${dato})` : dato;
}

function lesVerdier(verdier) {
    if (!verdier) return {};
    if (typeof verdier === 'object') return verdier;
    try {
        return JSON.parse(verdier) || {};
    } catch {
        return {};
    }
}

/** Teksten til et varsel `v` (en rad fra `varsler`, eller { nokkel, verdier }) med oversetteren `t`. */
function lagVarselTekst(v, t) {
    if (!v || !v.nokkel) return (v && v.tekst) || '';
    const verdier = lesVerdier(v.verdier);
    const vars = { ...verdier };
    if (verdier.mote) vars.mote = moteNavn(verdier.mote, t);
    if (verdier.frist) vars.frist = formaterDato(String(verdier.frist).slice(0, 10), t);
    if (!verdier.rolle) vars.rolle = t('varseltekst.enRolle');
    if (!verdier.navn) vars.navn = t('varseltekst.noen');
    const tekst = t(v.nokkel, vars);
    return tekst === v.nokkel ? (v.tekst || '') : tekst;
}

/** Varslene med `tekst` byttet ut med teksten på leserens språk. */
function medTekst(varsler, t) {
    return (varsler || []).map((v) => ({ ...v, tekst: lagVarselTekst(v, t) }));
}

module.exports = { lagVarselTekst, medTekst, moteNavn };
