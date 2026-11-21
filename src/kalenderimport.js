const crypto = require('crypto');
const ical = require('node-ical');

const kalenderRepo = require('./repos/kalender');
const tenantsRepo = require('./repos/tenants');
const usersRepo = require('./repos/users');
const varsling = require('./varsling');
const { hentTrygt } = require('./tryggHenting');
const delt = require('./delt');

/**
 * Henter møter fra en ekstern ICS-kalender (Google Calendar, iCloud, Outlook)
 * og holder dem i synk.
 *
 * Flyten er bevisst «forsiktig»:
 *  - Nye hendelser blir FORSLAG som admin må godta. En kalender inneholder
 *    som regel mye annet enn gudstjenester, og møtelisten skal ikke fylles
 *    med bursdager og personlige avtaler.
 *  - Godkjente møter får dato/klokkeslett oppdatert automatisk.
 *  - Forsvinner en hendelse fra kalenderen, SLETTES aldri møtet — det
 *    markeres som avlyst. Bemanning, kjøreplan og alles private notater er
 *    for dyrt å miste på et feilklikk i Google.
 *
 * Gjentakende hendelser («hver søndag kl. 11») utvides til ett møte per
 * dato, slik at hver enkelt gudstjeneste kan ha sin egen bemanning og
 * kjøreplan. Det er også derfor nøkkelen inneholder datoen: hver forekomst
 * er sin egen rad, ikke én delt serie.
 */

const VINDU_BAKOVER_DAGER = 1; // ta med gårsdagen, i tilfelle et møte pågår over midnatt
const VINDU_FRAMOVER_MANEDER = 12;
const MAKS_FOREKOMSTER = 500; // vern mot en kalender med uendelig gjentakelse

/** Fast, kollisjonstrygg nøkkel per forekomst — se kommentaren i migrasjon 016. */
function lagNokkel(uid, dato) {
    return crypto.createHash('sha256').update(`${uid}#${dato}`).digest('hex');
}

/**
 * Gjør et tidspunkt om til dato + klokkeslett slik det ser ut i Norge.
 * ICS-en kan oppgi tid i vilkårlig tidssone (eller UTC); det vi lagrer er
 * alltid lokal norsk tid, som er det møtelisten og kjøreplanen forholder
 * seg til ellers i appen.
 */
function tilOsloDatoOgTid(dato) {
    const deler = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Europe/Oslo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).format(dato);
    // 'sv-SE' gir formen "2026-09-06 11:00" — allerede ISO-likt.
    const [datoDel, tidDel] = deler.split(' ');
    return { dato: datoDel, tid: `${tidDel}:00` };
}

function erGyldigDato(d) {
    return d instanceof Date && !Number.isNaN(d.getTime());
}

/**
 * Plukker ut alle forekomster i tidsvinduet, inkludert utvidede gjentakelser,
 * med hensyn til både flyttede enkeltforekomster (RECURRENCE-ID) og slettede
 * enkeltforekomster (EXDATE).
 */
function finnForekomster(data, fra, til) {
    const forekomster = [];

    for (const nokkel of Object.keys(data)) {
        const hendelse = data[nokkel];
        if (!hendelse || hendelse.type !== 'VEVENT') continue;
        if (!erGyldigDato(hendelse.start)) continue;

        const tittel = (hendelse.summary || '').toString().trim().slice(0, 255) || 'Møte';

        if (!hendelse.rrule) {
            if (hendelse.start >= fra && hendelse.start <= til) {
                const { dato, tid } = tilOsloDatoOgTid(hendelse.start);
                forekomster.push({ uid: hendelse.uid, tittel, dato, tid });
            }
            continue;
        }

        // Gjentakende: be rrule om alle datoer i vinduet.
        let datoer = [];
        try {
            datoer = hendelse.rrule.between(fra, til, true).slice(0, MAKS_FOREKOMSTER);
        } catch {
            continue; // ødelagt gjentakelsesregel — hopp over hendelsen
        }

        for (const forekomstStart of datoer) {
            const isoDag = tilOsloDatoOgTid(forekomstStart).dato;

            // Er nettopp denne datoen strøket i kalenderen (EXDATE)?
            const strokket =
                hendelse.exdate &&
                Object.values(hendelse.exdate).some((d) => erGyldigDato(d) && tilOsloDatoOgTid(d).dato === isoDag);
            if (strokket) continue;

            // ...eller flyttet/endret (RECURRENCE-ID)? Da gjelder den versjonen.
            let start = forekomstStart;
            let forekomstTittel = tittel;
            if (hendelse.recurrences) {
                const endret = Object.values(hendelse.recurrences).find(
                    (r) => erGyldigDato(r.start) && tilOsloDatoOgTid(r.start).dato === isoDag
                );
                if (endret) {
                    start = endret.start;
                    forekomstTittel = (endret.summary || tittel).toString().trim().slice(0, 255);
                }
            }

            const { dato, tid } = tilOsloDatoOgTid(start);
            forekomster.push({ uid: hendelse.uid, tittel: forekomstTittel, dato, tid });
        }
    }

    return forekomster;
}

/**
 * Henter og parser feeden. webcal:// er bare https:// med et annet navn.
 *
 * Via `hentTrygt` (src/tryggHenting.js): ingen interne adresser, maks 10 MB,
 * maks 15 s — se filkommentaren der for hva som skjedde uten. `valg` sendes
 * bare med av testene (`tillatPrivat`, lavere grenser).
 */
async function hentFeed(url, valg = {}) {
    const httpUrl = String(url || '').trim().replace(/^webcals?:\/\//i, 'https://');
    const svar = await hentTrygt(httpUrl, valg);
    if (svar.status < 200 || svar.status >= 300) {
        throw new Error(`Kalenderen svarte ${svar.status}. Sjekk at lenken er riktig og offentlig tilgjengelig.`);
    }
    const tekst = svar.tekst;
    if (!tekst.includes('BEGIN:VCALENDAR')) {
        throw new Error('Lenken peker ikke til en kalenderfil (ICS). Bruk «hemmelig adresse i iCal-format» fra Google.');
    }
    return ical.sync.parseICS(tekst);
}

/**
 * Kjører én synkronisering for én tenant. Kaster aldri videre — feil lagres
 * på feed-raden og vises i admin, slik at en kunde med en ødelagt lenke ikke
 * stopper synkroniseringen for alle de andre.
 */
// Organisasjoner som synkroniseres akkurat nå. Et nytt forsøk (timesjobben,
// eller admin som trykker «Synkroniser nå» mange ganger) venter ikke i kø bak
// det forrige — det hoppes over. Ellers kunne gjentatte trykk mot en treg
// kalender holdt mange tilkoblinger og mye minne samtidig.
const synkPagar = new Set();

// `hentValg` sendes bare av testene (test-bakgrunn: `tillatPrivat` mot en lokal kalenderfil).
async function synkroniserTenant(tenantId, { hentValg } = {}) {
    const feed = await kalenderRepo.hentFeed(tenantId);
    if (!feed || !feed.aktivert || !feed.url) return { hoppetOver: true };
    if (synkPagar.has(tenantId)) return { pagar: true };
    synkPagar.add(tenantId);
    // Med flere prosesser (v1.95) også en delt lås: «Synkroniser nå» i én prosess og timesjobben i en annen skal ikke
    // hente den samme kalenderen samtidig. Utløper av seg selv om prosessen dør midt i.
    const slippDelt = delt.erDelt() ? await delt.taLaas(`kalendersynk:${tenantId}`, 5 * 60 * 1000) : async () => {};
    if (!slippDelt) {
        synkPagar.delete(tenantId);
        return { pagar: true };
    }

    try {
        const data = await hentFeed(feed.url, hentValg);

        const naa = new Date();
        const fra = new Date(naa.getTime() - VINDU_BAKOVER_DAGER * 86400000);
        const til = new Date(naa);
        til.setMonth(til.getMonth() + VINDU_FRAMOVER_MANEDER);

        const forekomster = finnForekomster(data, fra, til);

        const sett = new Set();
        let nyeForslag = 0;
        let oppdaterteMoter = 0;

        for (const f of forekomster) {
            const nokkel = lagNokkel(f.uid, f.dato);
            if (sett.has(nokkel)) continue; // samme forekomst to ganger i feeden
            sett.add(nokkel);

            const resultat = await kalenderRepo.registrerForekomst(tenantId, {
                nokkel,
                tittel: f.tittel,
                dato: f.dato,
                tid: f.tid,
            });
            if (resultat === 'nytt-forslag') nyeForslag++;
            if (resultat === 'oppdatert-mote') oppdaterteMoter++;
        }

        // Det som ikke lenger finnes i kalenderen: forslag ryddes bort (ingen
        // data å miste), godkjente møter markeres som avlyst.
        const bortfalte = await kalenderRepo.markerBortfalte(tenantId, [...sett]);

        await varsleOmSynk(tenantId, nyeForslag, bortfalte);

        await kalenderRepo.lagreSynkResultat(tenantId, null);
        return { nyeForslag, oppdaterteMoter, avlyste: bortfalte.length, antallHendelser: sett.size };
    } catch (feil) {
        await kalenderRepo.lagreSynkResultat(tenantId, feil.message);
        return { feil: feil.message };
    } finally {
        synkPagar.delete(tenantId);
        await slippDelt();
    }
}

// Timesjobben: går forrige runde fortsatt (mange kunder, en treg kalender),
// startes ikke en ny oppå den.
let rundePagar = false;

/**
 * Organisasjonene timesjobben synkroniserer: importen er slått på, og de har møter. Importen
 * lager møter, så uten møtemoduler (v1.63, f.eks. bare Design) hoppes de over.
 */
async function hvemSkalSynkes() {
    const moduler = await tenantsRepo.hentModulerForAlle();
    return (await kalenderRepo.tenantsMedAktivFeed()).filter((id) => tenantsRepo.harModulIKart(moduler, id, 'moter'));
}

/** Synkroniserer alle tenants som har importen påslått. Returnerer null hvis forrige runde fortsatt går. */
async function synkroniserAlle() {
    if (rundePagar) {
        console.warn('Kalendersynk: forrige runde går fortsatt — hopper over denne.');
        return null;
    }
    rundePagar = true;
    try {
        const tenantIder = await hvemSkalSynkes();
        for (const id of tenantIder) {
            await synkroniserTenant(id);
        }
        return tenantIder.length;
    } finally {
        rundePagar = false;
    }
}

/**
 * Varsler i etterkant av en synk. Feil her skal ALDRI velte selve
 * synkroniseringen — møtene er allerede riktig oppdatert i databasen på dette
 * tidspunktet, og et manglende varsel er langt mindre alvorlig enn en synk
 * som stopper og etterlater kalenderen utdatert.
 */
async function varsleOmSynk(tenantId, nyeForslag, bortfalte) {
    try {
        const tenant = await tenantsRepo.hentTenantVedId(tenantId);
        if (!tenant) return;

        if (nyeForslag > 0) {
            const godkjennere = await usersRepo.hentGodkjennere(tenantId);
            await varsling.varsleOmKalenderforslag(tenant, godkjennere, nyeForslag);
        }
        for (const mote of bortfalte) {
            const berorte = await kalenderRepo.hentBemannedeUserIder(mote.id);
            if (berorte.length === 0) continue;
            await varsling.varsleOmAvlysning(tenant, { ...mote, tid: (mote.tid || '').slice(0, 5) }, berorte);
        }
    } catch (feil) {
        console.error('Klarte ikke sende varsler etter kalendersynk:', feil.message);
    }
}

module.exports = { synkroniserTenant, synkroniserAlle, hvemSkalSynkes, lagNokkel, hentFeed, _synkPagar: synkPagar };
