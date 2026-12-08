/**
 * Skjemaet for et punkt i kjøreplanen, lest likt fra kjøreplanens side (routes/mote.js) og siden for en bolk (v1.104).
 * Ingenting her sjekker tilgang: det gjør rutene før de kaller.
 */
const sangerRepo = require('./repos/sanger');
const arrRepo = require('./repos/arrangementer');
const meetingsRepo = require('./repos/meetings');
const vedleggRepo = require('./repos/kjoreplanVedlegg');
const vedlegg = require('./vedlegg');
const bolker = require('./bolker');
const { tilId } = require('./helpers');

/**
 * Sang-id fra skjemaet, men KUN hvis sangen finnes i denne organisasjonen.
 *
 * Fremmednøkkelen i databasen godtar et hvilket som helst gyldig sang-id, også
 * en annen kundes — så uten dette oppslaget kunne en manipulert skjemaverdi
 * koblet et punkt til en fremmed organisasjons sang, og dermed eksponert
 * akkordarkene deres gjennom møtets egen vedlegg-rute.
 */
async function lesSangId(req) {
    const raa = parseInt(req.body.sangId, 10);
    if (!Number.isInteger(raa) || raa <= 0) return null;
    const sang = await sangerRepo.finn(req.tenant.id, raa);
    return sang ? sang.id : null;
}

/**
 * Arrangement fra skjemaet — kun hvis det finnes i denne organisasjonen OG
 * hører til sangen punktet faktisk er koblet til. Uten sangsjekken kunne et
 * punkt havnet på en helt annen sangs arrangement.
 */
async function lesArrangementId(req, sangId) {
    const raa = parseInt(req.body.arrangementId, 10);
    if (!Number.isInteger(raa) || raa <= 0 || !sangId) return null;
    const arr = await arrRepo.finn(req.tenant.id, raa);
    return arr && arr.sang_id === sangId ? arr.id : null;
}

/** De vanlige feltene, slik både «Legg til punkt» og «Lagre punkt» leser dem. */
function lesPunktFelter(req) {
    const b = req.body;
    const tempo = parseInt(b.tempoBpm, 10);
    const varighet = parseInt(b.varighetMin, 10);
    return {
        tittel: String(b.tittel || '').trim(),
        type: String(b.type || 'annet').trim(),
        toneart: String(b.toneart || '').trim(),
        tempoBpm: Number.isInteger(tempo) && tempo > 0 && tempo <= 400 ? tempo : null,
        taktart: String(b.taktart || '').trim(),
        notat: String(b.punktNotat || '').trim(),
        varighetMin: Number.isInteger(varighet) && varighet > 0 ? varighet : null,
    };
}

/**
 * Bolken fra skjemaet (v1.104): undefined når feltet ikke var der (behold), null for «ikke i en bolk», ellers en id.
 * Noe som ikke er en id, gir -1, som ingen bolk har: da lagres ingenting, i stedet for at punktet flyttes ut.
 */
function lesBolkId(req) {
    if (!Object.prototype.hasOwnProperty.call(req.body, 'bolkId')) return undefined;
    if (req.body.bolkId === '') return null;
    return tilId(req.body.bolkId) || -1;
}

/** «Lovsang kan fylle denne»: bare når skjemaet viste valget (markøren `lovsangSkjema`), ellers undefined (behold). */
function lesLovsangFyller(req) {
    return req.body.lovsangSkjema ? req.body.lovsangFyller === '1' : undefined;
}

/**
 * Sletter punktet, og er det en bolk, punktene inni (CASCADE), med vedleggsfilene på disken. Radene ryddes av
 * databasen, filene gjør ikke det: uten dette ble filene liggende for alltid. Punktet må høre til møtet (kallstedet har
 * funnet det i `allePunkter(mote)`). Sangenes egne filer (biblioteket) røres aldri.
 */
async function slettMedFiler(req, mote, punkt) {
    for (const p of bolker.medInnhold(meetingsRepo.allePunkter(mote), punkt.id)) {
        for (const fil of await vedleggRepo.hentForPunkt(req.tenant.id, p.id)) {
            await vedlegg.slettFraDisk(req.tenant.id, p.id, fil.lagret_filnavn);
        }
    }
    return meetingsRepo.slettPunkt(req.tenant.id, mote.id, punkt.id);
}

module.exports = { lesSangId, lesArrangementId, lesPunktFelter, lesBolkId, lesLovsangFyller, slettMedFiler };
