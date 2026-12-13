const { kjoreplanTypeNavn, punktTider } = require('./helpers');
const bolker = require('./bolker');

// En øvelse uten varigheter må likevel ha en slutt i kalenderen.
const OVELSE_UTEN_VARIGHET_MIN = 60;

/**
 * Hvor lenge møtet varer i kalenderen (v1.89): så lenge kjøreplanen sier, altså til «Ferdig ca.» (summen av punktenes
 * varigheter, samme regel som `punktTider`). Uten varigheter gjelder menighetens faste møtelengde. Det gjør den også
 * mens kjøreplanen er et utkast: den er ikke ferdig, og de fleste ser den ikke.
 */
function moteMinutter(m, standardMin) {
    if (m.planPublisert === false || m.planSkjult) return standardMin;
    const sum = bolker.minutter(m.kjoreplan || []);
    return sum > 0 ? sum : standardMin;
}

/**
 * Gjelder øvelsen denne personen? Punktene kan merkes med roller, som i møteplanen, og et punkt
 * uten merking gjelder alle. Slik får ikke kjøkkenet en øvelse i kalenderen bandet skal på.
 */
function ovelsenGjelder(m, personId) {
    if (!personId || m.ovelse.punkter.length === 0) return true;
    const mine = m.tildelinger.filter((t) => t.userId === personId).map((t) => t.roleId);
    return m.ovelse.punkter.some((p) => p.rolleIder.length === 0 || p.rolleIder.some((r) => mine.includes(r)));
}

/** Konverterer en lokal Europe/Oslo-dato+tid til et UTC Date-objekt (håndterer sommer-/vintertid korrekt). */
function tilUtcDato(dato, tid) {
    const naivUtc = new Date(`${dato}T${tid}:00Z`);
    const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Europe/Oslo',
        hour12: false,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const deler = fmt.formatToParts(naivUtc).reduce((acc, p) => {
        acc[p.type] = p.value;
        return acc;
    }, {});
    const time = deler.hour === '24' ? '00' : deler.hour;
    const gjettetOsloSomUtc = new Date(Date.UTC(deler.year, deler.month - 1, deler.day, time, deler.minute, deler.second));
    const offsetMs = gjettetOsloSomUtc.getTime() - naivUtc.getTime();
    return new Date(naivUtc.getTime() - offsetMs);
}

/** Formaterer et UTC Date-objekt som ICS-tidsstempel, f.eks. 20260816T090000Z. */
function icsTidsstempel(dato) {
    return dato.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
}

/** Escaper spesialtegn og bryter en linje til maks 75 oktetter (bytes), slik ICS-spesifikasjonen krever. */
function icsLinje(tekst) {
    // Tekstfelt fra nettleseren har \r\n som linjeskift. Uten dette ble \n
    // escapet og \r stod igjen løst midt i linja — og strenge kalenderapper
    // brøt beskrivelsen der.
    const escaped = String(tekst).replace(/\r\n?/g, '\n').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
    const bytes = Buffer.from(escaped, 'utf-8');

    if (bytes.length <= 75) {
        return escaped + '\r\n';
    }

    let ut = '';
    let start = 0;
    let forsteLinje = true;
    const maks = 75;
    while (start < bytes.length) {
        // Ikke kutt midt i et multi-byte UTF-8-tegn: gå bakover til en byte
        // som ikke er en "fortsettelsesbyte" (0x80–0xBF)
        let slutt = Math.min(start + (forsteLinje ? maks : maks - 1), bytes.length);
        while (slutt < bytes.length && (bytes[slutt] & 0xc0) === 0x80) {
            slutt--;
        }
        ut += bytes.slice(start, slutt).toString('utf-8') + '\r\n';
        start = slutt;
        if (start < bytes.length) {
            ut += ' ';
        }
        forsteLinje = false;
    }
    return ut;
}

/**
 * Bygger hele .ics-innholdet for en liste med møter.
 * moter: liste med møteobjekter (fra repos/meetings.hentForPerson)
 * roller/personer: fulle lister, for oppslag av navn
 * kalendernavn: vises som kalenderens navn i abonnentens app
 * tenantSlug/kalenderDomene: brukt til å bygge kollisjonstrygge UID-er på tvers av tenants
 * moteVarighetMin: menighetens faste møtelengde i minutter, brukt til DTEND når kjøreplanen ikke har varigheter
 *   (se moteMinutter)
 * personId: den kalenderen tilhører (lenkene er personlige fra 1.44). Da
 * står møtets tittel og DENNE personens roller i navnet — «Gudstjeneste –
 * Lyd» — ikke alle rollene som er bemannet. Hele bemanningen står i beskrivelsen.
 * baseUrl/tenantBasePath: brukt til å bygge en direkte lenke til
 * live-visningen av hvert møte, lagt inn i kalenderoppføringen (URL-felt +
 * i beskrivelsen, siden ikke alle kalender-apper viser URL-feltet like tydelig).
 * Live-visningen krever nå innlogging (ikke lenger en nøkkel i URL-en), så
 * lenken peker rett dit — den som klikker og ikke er logget inn ennå blir
 * bedt om å logge inn først, helt som forventet.
 * ovelseTittel: gir navnet på øvelsens egen oppføring, på personens språk (v1.67). Utelatt =
 * ingen øvelser i kalenderen, som når organisasjonen ikke har Kjøreplan.
 */
function bygIcs({ moter, roller, personer, kalendernavn, tenantSlug, kalenderDomene, moteVarighetMin, baseUrl, ovelseTittel, tenantBasePath, personId }) {
    const linjer = [];
    const push = (t) => linjer.push(icsLinje(t));

    push('BEGIN:VCALENDAR');
    push('VERSION:2.0');
    push(`PRODID:-//${kalenderDomene}//Showflow//NO`);
    push('CALSCALE:GREGORIAN');
    push('METHOD:PUBLISH');
    push('X-WR-CALNAME:' + kalendernavn);
    push('X-WR-TIMEZONE:Europe/Oslo');
    push('X-PUBLISHED-TTL:PT12H');
    push('REFRESH-INTERVAL;VALUE=DURATION:PT12H');

    const naa = icsTidsstempel(new Date());

    for (const m of moter) {
        const start = tilUtcDato(m.dato, m.tid);
        const slutt = new Date(start.getTime() + moteMinutter(m, moteVarighetMin) * 60000);

        const rolleTekster = [];
        for (const rolle of roller) {
            const navnListe = m.tildelinger
                .filter((t) => t.roleId === rolle.id)
                .map((t) => {
                    const p = personer.find((x) => x.id === t.userId);
                    return p ? p.navn : 'ikke satt';
                });
            if (navnListe.length > 0) {
                rolleTekster.push(`${rolle.navn}: ${navnListe.join(', ')}`);
            }
        }
        const bemanningTekst = rolleTekster.length > 0 ? rolleTekster.join(' · ') : 'Ingen roller bemannet ennå';
        const rollenavn = roller
            .filter((r) => m.tildelinger.some((t) => t.roleId === r.id && (!personId || t.userId === personId)))
            .map((r) => r.navn);
        const moteNavn = m.tittel || 'Møte';
        const tittel = rollenavn.length > 0 ? `${moteNavn} – ${rollenavn.join(', ')}` : moteNavn;

        const liveUrl = `${baseUrl}${tenantBasePath}/live/${m.id}`;

        let beskrivelse = bemanningTekst;
        // `planSkjult` (v1.82, src/planUtkast.js): kjøreplanen er utkast, og personen redigerer ikke møter. Da står ingen
        // punkter i kalenderen; øvelsens oppføring vises (tiden og hvem den gjelder), men uten punktene.
        if (m.kjoreplan.length > 0 && !m.planSkjult) {
            const punkter = m.kjoreplan.slice(0, 6);
            // Bolker (v1.104): bolken som et punkt, innholdet rykket inn med «– » foran.
            beskrivelse += '\n\nMøteplan:\n' + punkter.map((p) => (p.bolkId ? '  – ' : '- ') + p.tittel).join('\n');
            if (m.kjoreplan.length > 6) {
                beskrivelse += `\n… og ${m.kjoreplan.length - 6} punkt(er) til`;
            }
        }
        if (m.notat) {
            beskrivelse += '\n' + m.notat;
        }
        beskrivelse += '\n\nLive-visning (følg møtet nå): ' + liveUrl;

        push('BEGIN:VEVENT');
        push(`UID:meeting-${m.id}@${tenantSlug}.${kalenderDomene}`);
        push('DTSTAMP:' + naa);
        push('DTSTART:' + icsTidsstempel(start));
        push('DTEND:' + icsTidsstempel(slutt));
        push('SUMMARY:' + tittel);
        push('DESCRIPTION:' + beskrivelse);
        push('URL:' + liveUrl);
        push('END:VEVENT');

        if (m.ovelse && ovelseTittel && ovelsenGjelder(m, personId)) {
            const tider = punktTider(m.ovelse.tid, m.ovelse.punkter);
            const minutter = bolker.minutter(m.ovelse.punkter);
            const ovelseStart = tilUtcDato(m.ovelse.dato, m.ovelse.tid);
            const ovelseSlutt = new Date(ovelseStart.getTime() + (minutter || OVELSE_UTEN_VARIGHET_MIN) * 60000);
            push('BEGIN:VEVENT');
            push(`UID:meeting-${m.id}-ovelse@${tenantSlug}.${kalenderDomene}`);
            push('DTSTAMP:' + naa);
            push('DTSTART:' + icsTidsstempel(ovelseStart));
            push('DTEND:' + icsTidsstempel(ovelseSlutt));
            push('SUMMARY:' + ovelseTittel(moteNavn));
            if (!m.planSkjult) {
                push('DESCRIPTION:' + m.ovelse.punkter.map((p, i) => (tider ? `${tider.starter[i]} ${p.bolkId ? '– ' : ''}` : p.bolkId ? '  – ' : '- ') + p.tittel).join('\n'));
            }
            push('END:VEVENT');
        }
    }

    push('END:VCALENDAR');
    return linjer.join('');
}

module.exports = { bygIcs, tilUtcDato, icsTidsstempel, icsLinje, ovelsenGjelder, moteMinutter };
