/**
 * Knappene i styringen: sett aktiv, neste, forrige og stopp (v1.77, flyttet ut av routes/mote.js). Brukt av styringen
 * og av API-et for Stream Deck/Companion (routes/api.js), så de to aldri kommer i utakt. Kallstedet har allerede sjekket
 * at personen styrer møtet (`styringRepo.puls(...).min`).
 *
 * Svarer det nye aktive punktet (null = stoppet), eller `undefined` når handlingen ikke er gyldig (et punkt som ikke
 * hører til lista som kjøres). Lagrer selv; kallstedet kringkaster.
 */
const meetingsRepo = require('./repos/meetings');
const bolker = require('./bolker');

async function utfor(tenantId, mote, handling, punktId) {
    const punktIder = meetingsRepo.livePunkter(mote).map((k) => k.id);
    const naavaerendeIndeks = punktIder.indexOf(mote.aktivtPunktId);
    // En bolk som fikk innhold mens den gikk (v1.106), står foran sitt første punkt: «Neste» går dit, «Forrige» til
    // punktet før bolken. Samme regel i public/kontrollrom.js.
    const iGang = naavaerendeIndeks === -1 ? bolker.aktivBolk(meetingsRepo.liveListe(mote), mote.aktivtPunktId) : null;
    const forBolk = iGang ? punktIder.indexOf(iGang.forsteId) : -1;
    let ny = mote.aktivtPunktId;
    if (handling === 'sett-aktiv') {
        // Punktet MÅ tilhøre lista som kjøres. Uten sjekken kunne en id fra et annet møte (også en annen tenants)
        // skrives rett inn — fremmednøkkelen godtar enhver rad i kjoreplan_items — og en ikke-numerisk verdi ga NaN.
        const onsket = Number(punktId);
        if (!Number.isInteger(onsket) || !punktIder.includes(onsket)) return undefined;
        ny = onsket;
    } else if (handling === 'neste') {
        const forsteIMotet = bolker.kjorbare(mote.kjoreplan)[0];
        if (forBolk !== -1) {
            ny = punktIder[forBolk];
        } else if (naavaerendeIndeks === -1 && punktIder.length > 0) {
            ny = punktIder[0];
        } else if (naavaerendeIndeks !== -1 && naavaerendeIndeks < punktIder.length - 1) {
            ny = punktIder[naavaerendeIndeks + 1];
        } else if (mote.liveOvelse && forsteIMotet) {
            // Etter det siste punktet i øvelsen går «Neste» rett over til møtet og starter det første som kjøres (v1.76).
            await meetingsRepo.settLiveDel(tenantId, mote.id, false);
            ny = forsteIMotet.id;
        }
    } else if (handling === 'forrige') {
        if (forBolk > 0) ny = punktIder[forBolk - 1];
        else if (naavaerendeIndeks > 0) ny = punktIder[naavaerendeIndeks - 1];
    } else if (handling === 'stopp') {
        ny = null;
    } else {
        return undefined;
    }
    await meetingsRepo.settAktivtPunkt(tenantId, mote.id, ny);
    return ny;
}

module.exports = { utfor, HANDLINGER: ['sett-aktiv', 'neste', 'forrige', 'stopp'] };
