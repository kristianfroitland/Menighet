/**
 * Knappene i styringen: sett aktiv, neste, forrige og stopp (v1.77, flyttet ut av routes/mote.js). Brukt av styringen
 * og av API-et for Stream Deck/Companion (routes/api.js), så de to aldri kommer i utakt. Kallstedet har allerede sjekket
 * at personen styrer møtet (`styringRepo.puls(...).min`).
 *
 * Svarer det nye aktive punktet (null = stoppet), eller `undefined` når handlingen ikke er gyldig (et punkt som ikke
 * hører til lista som kjøres). Lagrer selv; kallstedet kringkaster.
 */
const meetingsRepo = require('./repos/meetings');

async function utfor(tenantId, mote, handling, punktId) {
    const punktIder = meetingsRepo.livePunkter(mote).map((k) => k.id);
    const naavaerendeIndeks = punktIder.indexOf(mote.aktivtPunktId);
    let ny = mote.aktivtPunktId;
    if (handling === 'sett-aktiv') {
        // Punktet MÅ tilhøre lista som kjøres. Uten sjekken kunne en id fra et annet møte (også en annen tenants)
        // skrives rett inn — fremmednøkkelen godtar enhver rad i kjoreplan_items — og en ikke-numerisk verdi ga NaN.
        const onsket = Number(punktId);
        if (!Number.isInteger(onsket) || !punktIder.includes(onsket)) return undefined;
        ny = onsket;
    } else if (handling === 'neste') {
        if (naavaerendeIndeks === -1 && punktIder.length > 0) {
            ny = punktIder[0];
        } else if (naavaerendeIndeks !== -1 && naavaerendeIndeks < punktIder.length - 1) {
            ny = punktIder[naavaerendeIndeks + 1];
        } else if (mote.liveOvelse && mote.kjoreplan.length > 0) {
            // Etter det siste punktet i øvelsen går «Neste» rett over til møtet og starter det første punktet (v1.76).
            await meetingsRepo.settLiveDel(tenantId, mote.id, false);
            ny = mote.kjoreplan[0].id;
        }
    } else if (handling === 'forrige') {
        if (naavaerendeIndeks > 0) ny = punktIder[naavaerendeIndeks - 1];
    } else if (handling === 'stopp') {
        ny = null;
    } else {
        return undefined;
    }
    await meetingsRepo.settAktivtPunkt(tenantId, mote.id, ny);
    return ny;
}

module.exports = { utfor, HANDLINGER: ['sett-aktiv', 'neste', 'forrige', 'stopp'] };
