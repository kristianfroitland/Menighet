/**
 * Tidsbruken etter et møte (v1.97): hvor møtet sprakk og hvor det tok inn tid, ut fra tidene i `live_tider`
 * (src/repos/liveTider.js). Ren utregning uten database, så den kan prøves for seg (test-tilgang).
 *
 * Fire regler:
 *  1. Hvert punkt måles mot varigheten det hadde da det startet første gang (`planlagt_min`), ikke mot planen etter at
 *     noen la til eller trakk fra minutter underveis (valgt av brukeren). Et punkt som ikke er kjørt, har planen slik den
 *     er nå.
 *  2. Et punkt som er kjørt flere ganger (Forrige, så Neste), har summen av gangene.
 *  3. En rad uten slutt slutter når den neste startet. Den siste uten slutt går ennå bare når den er punktet som går nå
 *     (samme punkt og samme starttid som på møtet); ellers vet vi ikke når den sluttet, og den telles ikke.
 *  4. Møtet og øvelsen er hver sin del, med hver sin plan og starttid. En del uten tider vises ikke.
 */
const { tilUtcDato } = require('./ics');
const bolker = require('./bolker');

const ms = (utcTekst) => (utcTekst ? Date.parse(String(utcTekst).replace(' ', 'T') + 'Z') : null);

/** Klokkeslett i Norge for et tidspunkt i ms: «11:03». */
function klokke(tid) {
    if (tid === null || tid === undefined || !Number.isFinite(tid)) return null;
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', hour: '2-digit', minute: '2-digit', hour12: false }).format(tid);
}

/** Sekunder som «4:05», «1:02:03» eller «−0:30». */
function varighet(sek) {
    if (sek === null || sek === undefined || !Number.isFinite(sek)) return '';
    const hele = Math.round(Math.abs(sek));
    const t = Math.floor(hele / 3600);
    const m = Math.floor((hele % 3600) / 60);
    const s = String(hele % 60).padStart(2, '0');
    return (sek < 0 && hele > 0 ? '−' : '') + (t > 0 ? `${t}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`);
}

/** Et avvik med fortegn: «+4:05», «−1:10» eller «0:00». */
function avvik(sek) {
    if (sek === null || sek === undefined || !Number.isFinite(sek)) return '';
    return (Math.round(sek) > 0 ? '+' : '') + varighet(sek);
}

function lagDel(del, rader, plan, startDato, startTid, mote, naa) {
    // Når hver rad sluttet (regel 3).
    const segmenter = rader.map((r, i) => {
        const start = ms(r.startetAt);
        let slutt = ms(r.sluttetAt);
        let pagar = false;
        if (slutt === null) {
            const neste = rader.slice(i + 1).find(Boolean);
            if (neste) slutt = ms(neste.startetAt);
            else if (r.punktId && r.punktId === mote.aktivtPunktId && r.startetAt === mote.aktivtPunktStartetAt) {
                slutt = Math.max(start, naa);
                pagar = true;
            }
        }
        return { ...r, start, slutt: slutt === null ? null : Math.max(start, slutt), pagar };
    });

    const punkter = [];
    const etterId = new Map();
    const leggTil = (nokkel, verdier) => {
        etterId.set(nokkel, punkter.length);
        punkter.push(verdier);
    };
    for (const p of plan) leggTil(`p${p.id}`, { id: p.id, tittel: p.tittel, planMin: p.varighetMin || null, segmenter: [], slettet: false });
    for (const s of segmenter) {
        const nokkel = s.punktId && etterId.has(`p${s.punktId}`) ? `p${s.punktId}` : `r${s.punktId || s.id}:${s.tittel}`;
        if (!etterId.has(nokkel)) leggTil(nokkel, { id: s.punktId, tittel: s.tittel, planMin: null, segmenter: [], slettet: true });
        punkter[etterId.get(nokkel)].segmenter.push(s);
    }

    const ut = punkter.map((p) => {
        const segs = p.segmenter;
        // Regel 1: planen slik den var da punktet startet første gang.
        const planMin = segs.length && segs[0].planlagtMin !== null && segs[0].planlagtMin !== undefined ? segs[0].planlagtMin : p.planMin;
        const kjent = segs.filter((s) => s.slutt !== null);
        const pagar = segs.some((s) => s.pagar);
        const faktiskSek = kjent.length ? kjent.reduce((sum, s) => sum + (s.slutt - s.start) / 1000, 0) : null;
        const ukjent = segs.length > 0 && kjent.length < segs.length;
        const status = segs.length === 0 ? 'ikkeKjort' : pagar ? 'pagar' : ukjent && !kjent.length ? 'ukjent' : 'kjort';
        const avvikSek = status === 'kjort' && planMin && faktiskSek !== null ? faktiskSek - planMin * 60 : null;
        return {
            tittel: p.tittel,
            slettet: p.slettet,
            planMin,
            faktiskSek,
            avvikSek,
            ganger: segs.length,
            start: segs.length ? klokke(segs[0].start) : null,
            status,
        };
    });

    const startPlan = startDato && startTid ? tilUtcDato(String(startDato).slice(0, 10), String(startTid).slice(0, 5)).getTime() : null;
    const sumPlanMin = ut.reduce((sum, p) => sum + (p.planMin || 0), 0);
    const forste = segmenter.length ? segmenter[0].start : null;
    const sisteSlutt = segmenter.some((s) => s.slutt !== null) ? Math.max(...segmenter.filter((s) => s.slutt !== null).map((s) => s.slutt)) : null;
    const pagar = segmenter.some((s) => s.pagar);
    const sluttPlan = startPlan !== null && sumPlanMin > 0 ? startPlan + sumPlanMin * 60000 : null;
    const medAvvik = ut.filter((p) => p.avvikSek !== null);
    const storst = medAvvik.filter((p) => p.avvikSek > 0).sort((a, b) => b.avvikSek - a.avvikSek)[0] || null;
    const mestInn = medAvvik.filter((p) => p.avvikSek < 0).sort((a, b) => a.avvikSek - b.avvikSek)[0] || null;
    return {
        del,
        pagar,
        start: { plan: klokke(startPlan), faktisk: klokke(forste), avvikSek: startPlan !== null && forste !== null ? (forste - startPlan) / 1000 : null },
        // Slutten er ikke kjent mens noe går, eller før noe har sluttet.
        slutt: {
            plan: klokke(sluttPlan),
            faktisk: pagar ? null : klokke(sisteSlutt),
            avvikSek: !pagar && sluttPlan !== null && sisteSlutt !== null ? (sisteSlutt - sluttPlan) / 1000 : null,
        },
        punkter: ut,
        sumAvvikSek: medAvvik.length ? medAvvik.reduce((sum, p) => sum + p.avvikSek, 0) : null,
        storst: storst ? { tittel: storst.tittel, avvikSek: storst.avvikSek } : null,
        mestInn: mestInn ? { tittel: mestInn.tittel, avvikSek: mestInn.avvikSek } : null,
    };
}

/**
 * `rader` fra liveTider.hentForMote, `mote` fra meetingsRepo.finn, `naa` i ms. Øvelsen først, som på møtet.
 */
function lagRapport(rader, mote, naa = Date.now()) {
    const deler = [];
    const ovelse = rader.filter((r) => r.erOvelse);
    const motet = rader.filter((r) => !r.erOvelse);
    if (ovelse.length) {
        const o = mote.ovelse || {};
        deler.push(lagDel('ovelse', ovelse, bolker.kjorbare(o.punkter || []), o.dato || mote.dato, o.tid || null, mote, naa));
    }
    // Planen er det som kjøres (v1.106): en bolk med innhold er ikke med, punktene inni er det.
    if (motet.length) deler.push(lagDel('mote', motet, bolker.kjorbare(mote.kjoreplan || []), mote.dato, mote.tid, mote, naa));
    return { harTider: deler.length > 0, deler };
}

module.exports = { lagRapport, varighet, avvik, klokke };
