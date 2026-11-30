const varslerRepo = require('./repos/varsler');
const { nyeOmtalte, finnOmtalte } = require('./omtaler');

/**
 * Bygger og lagrer varslene. Ligger for seg selv slik at rutefilene bare sier
 * HVA som skjedde, ikke hvordan det formuleres — teksten til de samme
 * hendelsene skal se lik ut uansett hvor i appen de utløses.
 *
 * Fra 1.49 lagres HVA som skjedde (en tekstnøkkel og verdiene), ikke en ferdig
 * norsk setning: teksten lages når varselet vises, på leserens språk. Se
 * src/varseltekst.js og `varseltekst.*` i locales/.
 */

/** Møtet slik det lagres i et varsel: nok til å lage navnet på hvert språk. */
function mote_(mote) {
    return { tittel: mote.tittel || '', dato: String(mote.dato || '').slice(0, 10) };
}

/**
 * Bemanning er lagret som «slett alt, sett inn på nytt», så vi kan ikke lese
 * av hva som endret seg fra selve skrivingen — vi må sammenligne før og etter.
 * Kun reelle endringer varsles; lagrer man skjemaet uendret, skjer ingenting.
 */
async function varsleOmBemanning(tenant, mote, fraUserId, gamle, nye, roller) {
    const rolleNavn = {};
    for (const r of roller) rolleNavn[r.id] = r.navn;

    const nokkel = (t) => `${t.roleId}:${t.userId}`;
    const gamleSett = new Set(gamle.map(nokkel));
    const nyeSett = new Set(nye.map(nokkel));
    const lenke = `${tenant.basePath}/mote/${mote.id}`;

    for (const t of nye) {
        if (gamleSett.has(nokkel(t))) continue;
        await varslerRepo.opprett(tenant.id, {
            userId: t.userId,
            fraUserId,
            type: 'bemanning',
            nokkel: 'varseltekst.bemanning',
            verdier: { rolle: rolleNavn[t.roleId] || '', mote: mote_(mote) },
            lenke,
        });
    }
    for (const t of gamle) {
        if (nyeSett.has(nokkel(t))) continue;
        await varslerRepo.opprett(tenant.id, {
            userId: t.userId,
            fraUserId,
            type: 'bemanning-fjernet',
            nokkel: 'varseltekst.bemanningFjernet',
            verdier: { rolle: rolleNavn[t.roleId] || '', mote: mote_(mote) },
            lenke,
        });
    }
}

/**
 * @-omtaler i et delt tekstfelt. Kun omtaler som er NYE siden forrige lagring
 * varsles — ellers ville hver lille retting i notatet pinge alle som står
 * nevnt der fra før.
 *
 * `hvor` er 'beskrivelse' (møtets beskrivelse) eller { punkt: tittel } (notatet
 * på et punkt i møteplanen).
 */
/** `fraNavn`: avsenderen når den ikke er en person, som en API-nøkkel (v1.98). */
async function varsleOmOmtaler(tenant, mote, fraUserId, { nyTekst, gammelTekst, personer, hvor, fraNavn }) {
    const omtalte = nyeOmtalte(nyTekst, gammelTekst, personer);
    if (omtalte.length === 0) return;
    const fra = personer.find((p) => Number(p.id) === Number(fraUserId));
    const punkt = hvor && typeof hvor === 'object' ? hvor.punkt : null;
    // En omtale i kjøreplanen mens den er utkast (v1.82): den nevnte kan ikke se punktet ennå, så ingen varsel.
    // Publiseringen varsler bemanningen.
    if (punkt && mote.planPublisert === false) return;

    await varslerRepo.opprettFlere(tenant.id, omtalte, {
        fraUserId,
        type: 'omtale',
        nokkel: punkt ? 'varseltekst.omtalePunkt' : 'varseltekst.omtale',
        verdier: { navn: fra ? fra.navn : fraNavn || '', punkt: punkt || '', mote: mote_(mote) },
        lenke: `${tenant.basePath}/mote/${mote.id}`,
    });
}

/** Nytt møte hentet inn fra kalenderfeeden, venter på godkjenning. */
async function varsleOmKalenderforslag(tenant, godkjennere, antall) {
    const varsel = {
        type: 'kalender-forslag',
        nokkel: antall === 1 ? 'varseltekst.kalenderEtt' : 'varseltekst.kalenderFlere',
        verdier: { n: antall },
        lenke: `${tenant.basePath}/admin-kalender`,
    };
    for (const userId of godkjennere) {
        // Synken kjører hver time; uten denne sjekken ville samme ventende
        // forslag gitt et nytt varsel hver eneste runde.
        if (await varslerRepo.finnesNylig(tenant.id, userId, varsel)) continue;
        await varslerRepo.opprett(tenant.id, { ...varsel, userId });
    }
}

/** Møtet er borte fra kalenderfeeden — de som står oppført bør vite det. */
/**
 * Kjøreplanen er publisert (v1.82): til alle i bemanningen, unntatt den som publiserte (også varslerRepo.opprett hopper over
 * den som utløste varselet). Kalles bare når publiseringen faktisk endret noe (betinget UPDATE), så et dobbeltklikk gir ikke
 * to varsler.
 */
async function varsleOmPublisering(tenant, mote, fraUserId, mottakere) {
    const varsel = {
        type: 'plan-publisert',
        nokkel: 'varseltekst.planPublisert',
        verdier: { mote: mote_(mote) },
        lenke: `${tenant.basePath}/mote/${mote.id}`,
    };
    for (const userId of new Set(mottakere)) {
        if (userId === fraUserId) continue;
        await varslerRepo.opprett(tenant.id, { ...varsel, userId, fraUserId });
    }
}

/**
 * Intercom (v1.83): noen snakker eller kaller på en kanal personen er lagt til i, eller vil snakke direkte med dem. Lenken
 * åpner intercomen (med kanalen valgt). Hvor ofte styres av src/intercom.js; her lages bare varselet.
 */
const INTERCOM_NOKKEL = { aktivitet: 'varseltekst.intercomAktivitet', kall: 'varseltekst.intercomKall', direkte: 'varseltekst.intercomDirekte' };
async function varsleOmIntercom(tenantId, basePath, userId, fraUserId, hva, verdier, kanalId) {
    await varslerRepo.opprett(tenantId, {
        userId,
        fraUserId,
        type: 'intercom',
        nokkel: INTERCOM_NOKKEL[hva],
        verdier,
        lenke: `${basePath}/intercom${kanalId ? `?kanal=${kanalId}` : ''}`,
    });
}

async function varsleOmAvlysning(tenant, mote, berorteUserIder) {
    const varsel = {
        type: 'kalender-avlyst',
        nokkel: 'varseltekst.avlyst',
        verdier: { mote: mote_(mote) },
        lenke: `${tenant.basePath}/mote/${mote.id}`,
    };
    for (const userId of berorteUserIder) {
        if (await varslerRepo.finnesNylig(tenant.id, userId, varsel, 24 * 30)) continue;
        await varslerRepo.opprett(tenant.id, { ...varsel, userId });
    }
}

/**
 * Ny melding i møtechatten. Varselet er bevisst kort og uten selve teksten
 * utover en smakebit — bjella er en påminnelse om å gå inn i samtalen, ikke
 * et sted å lese den.
 *
 * Ett varsel per person per møte om gangen: står det allerede et ulest
 * chat-varsel for dette møtet, lages det ikke et nytt. Ellers ville en aktiv
 * samtale rett før møtet fylt bjella med tjue like linjer.
 */
async function varsleOmChat(tenant, mote, fraUserId, fraNavn, tekst, mottakere) {
    const smakebit = tekst.length > 80 ? tekst.slice(0, 80).trim() + '…' : tekst;
    for (const userId of mottakere) {
        if (await varslerRepo.finnesUlestAvType(tenant.id, userId, 'chat', `${tenant.basePath}/mote/${mote.id}#chat`)) {
            continue;
        }
        await varslerRepo.opprett(tenant.id, {
            userId,
            fraUserId,
            type: 'chat',
            nokkel: 'varseltekst.chat',
            verdier: { navn: fraNavn, smakebit, mote: mote_(mote) },
            lenke: `${tenant.basePath}/mote/${mote.id}#chat`,
        });
    }
}

/**
 * @-omtaler i en chatmelding. Returnerer hvem som ble varslet, slik at
 * kallstedet kan la være å sende dem det generelle «ny melding»-varselet
 * i tillegg.
 *
 * I motsetning til omtaler i notatfelt sammenlignes det ikke mot en tidligere
 * tekst — en chatmelding er ny hver gang, det finnes ingen «forrige versjon».
 */
async function varsleOmChatOmtale(tenant, mote, fraUserId, fraNavn, tekst, personer) {
    const omtalte = finnOmtalte(tekst, personer).filter((id) => Number(id) !== Number(fraUserId));
    if (omtalte.length === 0) return [];

    const smakebit = tekst.length > 80 ? tekst.slice(0, 80).trim() + '…' : tekst;
    for (const userId of omtalte) {
        await varslerRepo.opprett(tenant.id, {
            userId,
            fraUserId,
            type: 'chat-omtale',
            nokkel: 'varseltekst.chatOmtale',
            verdier: { navn: fraNavn, smakebit, mote: mote_(mote) },
            lenke: `${tenant.basePath}/mote/${mote.id}#chat`,
        });
    }
    return omtalte;
}

/**
 * Noen har svart på en tildeling. Varselet går til dem som kan gjøre noe med
 * det (admin og ansatt) — ikke til hele teamet.
 *
 * Et «jeg kommer» varsles bevisst IKKE: det er det forventede svaret, og en
 * bjelle full av bekreftelser gjør at man slutter å se på den. Kun avbud
 * krever handling, og bare de gir varsel.
 */
async function varsleOmAvbud(tenant, mote, fraBruker, rolleNavn, notat, mottakere) {
    for (const userId of mottakere) {
        await varslerRepo.opprett(tenant.id, {
            userId,
            fraUserId: fraBruker.id,
            type: 'avbud',
            nokkel: notat ? 'varseltekst.avbudNotat' : 'varseltekst.avbud',
            verdier: { navn: fraBruker.navn, rolle: rolleNavn, notat: notat || '', mote: mote_(mote) },
            lenke: `${tenant.basePath}/mote/${mote.id}/rediger`,
        });
    }
}

/**
 * Noen har lagt ut vakten sin. Varsler dem som KAN ta den — altså de som har
 * rollen som «vanlig rolle» — pluss admin/ansatt som har oversiktsansvaret.
 * Å varsle hele menigheten om en lydvakt ville bare lært folk å ignorere
 * bjella.
 */
async function varsleOmByttebehov(tenant, mote, fraBruker, rolleNavn, notat, mottakere) {
    for (const userId of mottakere) {
        await varslerRepo.opprett(tenant.id, {
            userId,
            fraUserId: fraBruker.id,
            type: 'bytte',
            nokkel: notat ? 'varseltekst.bytteNotat' : 'varseltekst.bytte',
            verdier: { navn: fraBruker.navn, rolle: rolleNavn, notat: notat || '', mote: mote_(mote) },
            lenke: `${tenant.basePath}/mote/${mote.id}`,
        });
    }
}

/** Vakten er overtatt — avsenderen og de ansvarlige skal vite det. */
async function varsleOmByttetatt(tenant, mote, tilBruker, rolleNavn, mottakere) {
    for (const userId of mottakere) {
        await varslerRepo.opprett(tenant.id, {
            userId,
            fraUserId: tilBruker.id,
            type: 'bytte',
            nokkel: 'varseltekst.byttetatt',
            verdier: { navn: tilBruker.navn, rolle: rolleNavn, mote: mote_(mote) },
            lenke: `${tenant.basePath}/mote/${mote.id}`,
        });
    }
}


/**
 * Ny melding i en samtale (chatten utenfor møtene).
 *
 * Samme sammenslåing som møtechatten: har du allerede et ulest varsel om
 * DENNE samtalen, får du ikke ett til. Uten det ville en livlig gruppechat
 * fylt bjella med tjue varsler om det samme, og gjort den ubrukelig for alt
 * annet.
 */
async function varsleOmSamtale(tenant, samtaleId, samtaleNavn, fraUserId, fraNavn, tekst, mottakere) {
    const lenke = `${tenant.basePath}/chat/${samtaleId}`;
    const smakebit = tekst.length > 80 ? tekst.slice(0, 80).trim() + '…' : tekst;
    for (const userId of mottakere) {
        if (await varslerRepo.finnesUlestAvType(tenant.id, userId, 'samtale', lenke)) continue;
        await varslerRepo.opprett(tenant.id, {
            userId,
            fraUserId,
            type: 'samtale',
            nokkel: 'varseltekst.samtale',
            verdier: { navn: fraNavn, samtale: samtaleNavn, smakebit },
            lenke,
        });
    }
}

/**
 * @-omtale i en samtale. Denne slås bevisst IKKE sammen — blir du nevnt ved
 * navn, er det verdt en egen linje i bjella hver gang.
 */
async function varsleOmSamtaleOmtale(tenant, samtaleId, samtaleNavn, fraUserId, fraNavn, tekst, personer) {
    const omtalte = finnOmtalte(tekst, personer).filter((id) => Number(id) !== Number(fraUserId));
    if (omtalte.length === 0) return [];
    const smakebit = tekst.length > 80 ? tekst.slice(0, 80).trim() + '…' : tekst;
    for (const userId of omtalte) {
        await varslerRepo.opprett(tenant.id, {
            userId,
            fraUserId,
            type: 'samtale-omtale',
            nokkel: 'varseltekst.samtaleOmtale',
            verdier: { navn: fraNavn, samtale: samtaleNavn, smakebit },
            lenke: `${tenant.basePath}/chat/${samtaleId}`,
        });
    }
    return omtalte;
}

/**
 * Designbestillinger (migrering 048).
 *
 * Én funksjon for alle hendelsene, og teksten bygges HER — samme hendelse skal
 * se lik ut uansett hvilken rute som utløste den. Hvem som skal varsles avgjør
 * kallstedet: det vet hvem som handlet og hvem som er bestiller eller designer.
 *
 * Kommentarer slås sammen per bestilling og mottaker (samme mønster som
 * møtechatten): har du allerede et ulest varsel om DENNE bestillingen, får du
 * ikke ett til. Statushendelser slås aldri sammen — «levert» er noe du vil se.
 */
const DESIGN_NOKKEL = {
    ny: (b) => (b.effektiv_frist ? 'varseltekst.designNyFrist' : 'varseltekst.designNy'),
    start: () => 'varseltekst.designStart',
    levert: () => 'varseltekst.designLevert',
    endring: (b, tekst) => (tekst ? 'varseltekst.designEndringTekst' : 'varseltekst.designEndring'),
    avbrutt: () => 'varseltekst.designAvbrutt',
    apnet: () => 'varseltekst.designApnet',
    kommentar: () => 'varseltekst.designKommentar',
};

function smakebit(tekst) {
    const t = String(tekst || '');
    return t.length > 80 ? t.slice(0, 80).trim() + '…' : t;
}

async function varsleOmDesign(tenant, bestilling, hendelse, fraUserId, fraNavn, tekst, mottakere) {
    const nokkel = DESIGN_NOKKEL[hendelse];
    if (!nokkel) return;
    const lenke = `${tenant.basePath}/design/${bestilling.id}`;
    const type = hendelse === 'kommentar' ? 'design-kommentar' : 'design';
    for (const userId of new Set(mottakere.filter(Boolean))) {
        if (hendelse === 'kommentar'
            && await varslerRepo.finnesUlestAvType(tenant.id, userId, type, lenke)) continue;
        await varslerRepo.opprett(tenant.id, {
            userId,
            fraUserId,
            type,
            nokkel: nokkel(bestilling, tekst),
            verdier: {
                navn: fraNavn,
                tittel: bestilling.tittel,
                smakebit: smakebit(tekst),
                frist: bestilling.effektiv_frist ? String(bestilling.effektiv_frist).slice(0, 10) : '',
            },
            lenke,
        });
    }
}

module.exports = {
    varsleOmPublisering,
    varsleOmIntercom,
    varsleOmDesign,
    varsleOmSamtale,
    varsleOmSamtaleOmtale,
    varsleOmByttebehov,
    varsleOmByttetatt,
    varsleOmAvbud,
    varsleOmChatOmtale,
    varsleOmChat, varsleOmBemanning, varsleOmOmtaler, varsleOmKalenderforslag, varsleOmAvlysning };
