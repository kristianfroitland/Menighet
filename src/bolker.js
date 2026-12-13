/**
 * Bolker i kjøreplanen (v1.104, migrering 094). En bolk er et punkt med `type: 'bolk'`, for eksempel «Lovsang, 15 min»;
 * punktene inni har `bolkId` (kolonnen `forelder_id`). Én nivå: en bolk har punkter, aldri andre bolker.
 *
 * Rekkefølgen er én liste som før (`rekkefolge`), med én regel: punktene i en bolk står alltid rett etter bolken. Da gir
 * alle spørringene som sorterer på `rekkefolge`, riktig liste uten å vite om bolker. `meetingsRepo` holder regelen ved like
 * etter hver skriving med `ordne`.
 *
 * Alt her er rent (ingen database) og muterer aldri det det får. Punktene er objekter med minst `{ id, type, bolkId }`,
 * i lagret rekkefølge.
 */

const REDIGERERE = ['admin', 'ansatt', 'moteleder'];

const erBolk = (p) => !!p && p.type === 'bolk';

/**
 * Hvem som er hva: bolkene (alltid øverst, også en bolk som feilaktig har `bolkId`), og forelderen til hvert punkt som
 * står gyldig i en bolk. Et punkt som peker på noe som ikke er en bolk i lista, er foreldreløst.
 */
function analyser(punkter) {
    const bolkIder = new Set(punkter.filter(erBolk).map((p) => p.id));
    const forelder = new Map();
    const foreldrelose = [];
    for (const p of punkter) {
        if (p.bolkId === null || p.bolkId === undefined) continue;
        if (!erBolk(p) && bolkIder.has(p.bolkId)) forelder.set(p.id, p.bolkId);
        else foreldrelose.push(p.id);
    }
    return { bolkIder, forelder, foreldrelose };
}

/** Øverste nivå, og innholdet i hver bolk, i lagret rekkefølge. */
function nivaer(punkter) {
    const { forelder } = analyser(punkter);
    const topp = [];
    const innhold = new Map();
    for (const p of punkter) {
        const b = forelder.get(p.id);
        if (b === undefined) topp.push(p);
        else {
            if (!innhold.has(b)) innhold.set(b, []);
            innhold.get(b).push(p);
        }
    }
    return { topp, innhold, forelder };
}

/** Flat liste av id-er: øverste nivå i rekkefølge, hver bolk fulgt av sitt innhold. */
function flat(toppIder, innholdIder) {
    const ut = [];
    for (const id of toppIder) {
        ut.push(id);
        for (const barn of innholdIder.get(id) || []) ut.push(barn);
    }
    return ut;
}

function idKart(innhold) {
    const kart = new Map();
    for (const [b, barn] of innhold) kart.set(b, barn.map((p) => p.id));
    return kart;
}

/** Id-ene i riktig orden: hver bolk rett fulgt av sine punkter. */
function ordne(punkter) {
    const { topp, innhold } = nivaer(punkter);
    return flat(topp.map((p) => p.id), idKart(innhold));
}

/** Punkter med `bolkId` som ikke peker på en gyldig bolk (skal få `forelder_id = NULL`). */
function foreldreloseIder(punkter) {
    return analyser(punkter).foreldrelose;
}

/**
 * Punktene som kjøres live: en bolk med innhold er tatt ut, og punktene inni har `bolk: { id, tittel, nr, antall }`.
 * En tom bolk kjøres som et vanlig punkt.
 */
function kjorbare(punkter) {
    const { innhold, forelder } = nivaer(punkter);
    const bolker = new Map(punkter.filter(erBolk).map((p) => [p.id, p]));
    const ut = [];
    for (const p of punkter) {
        if (erBolk(p) && (innhold.get(p.id) || []).length > 0) continue;
        const b = forelder.get(p.id);
        if (b === undefined) {
            ut.push({ ...p });
            continue;
        }
        const soesken = innhold.get(b);
        ut.push({ ...p, bolk: { id: b, tittel: bolker.get(b).tittel, nr: soesken.indexOf(p) + 1, antall: soesken.length } });
    }
    return ut;
}

const varighet = (p) => (p.varighetMin > 0 ? p.varighetMin : 0);

/** Hver bolk får `innhold: { antall, minutter }` (minuttene er summen av punktene inni). */
function berik(punkter) {
    const { innhold } = nivaer(punkter);
    return punkter.map((p) => {
        if (!erBolk(p)) return { ...p };
        const barn = innhold.get(p.id) || [];
        return { ...p, innhold: { antall: barn.length, minutter: barn.reduce((s, b) => s + varighet(b), 0) } };
    });
}

/** Minuttene det som kjøres, tar: en bolk med innhold teller punktene, en tom bolk sin egen tid. */
function minutter(punkter) {
    return kjorbare(punkter).reduce((s, p) => s + varighet(p), 0);
}

/**
 * Dra-og-slipp: `ider` er søsken på ett nivå (øverste nivå, eller punktene i én bolk). Gir hele lista i riktig orden,
 * eller null når id-ene blander nivåer eller bolker, eller ingen er kjent. Søsken som mangler, står bakerst (en gammel
 * fane kan ikke stokke om noe den ikke visste om). Ukjente id-er hoppes over.
 */
function nyRekkefolge(punkter, ider) {
    const { topp, innhold, forelder } = nivaer(punkter);
    const kjente = new Set(punkter.map((p) => p.id));
    const valgte = [...new Set(ider.map(Number).filter((id) => kjente.has(id)))];
    if (valgte.length === 0) return null;
    const nivaa = new Set(valgte.map((id) => (forelder.has(id) ? forelder.get(id) : 'topp')));
    if (nivaa.size !== 1) return null;
    const [hvor] = nivaa;
    const sortert = (soesken) => [...valgte, ...soesken.filter((id) => !valgte.includes(id))];
    const toppIder = topp.map((p) => p.id);
    const innholdIder = idKart(innhold);
    if (hvor === 'topp') return flat(sortert(toppIder), innholdIder);
    innholdIder.set(hvor, sortert(innholdIder.get(hvor)));
    return flat(toppIder, innholdIder);
}

/** Opp eller ned ett hakk blant søsknene (en bolk flyttes med innholdet). Null når det ikke går. */
function flytt(punkter, id, retning) {
    if (retning !== 'opp' && retning !== 'ned') return null;
    const { topp, innhold, forelder } = nivaer(punkter);
    const toppIder = topp.map((p) => p.id);
    const innholdIder = idKart(innhold);
    const n = Number(id);
    const soesken = forelder.has(n) ? innholdIder.get(forelder.get(n)) : toppIder;
    const i = soesken.indexOf(n);
    if (i === -1) return null;
    const j = retning === 'opp' ? i - 1 : i + 1;
    if (j < 0 || j >= soesken.length) return null;
    [soesken[i], soesken[j]] = [soesken[j], soesken[i]];
    return flat(toppIder, innholdIder);
}

/** For kopiering: indeksen til punktets bolk i den samme lista, ellers null. */
function forelderIndekser(punkter) {
    const { forelder } = analyser(punkter);
    const indeks = new Map(punkter.map((p, i) => [p.id, i]));
    return punkter.map((p) => (forelder.has(p.id) ? indeks.get(forelder.get(p.id)) : null));
}

/** Punktet og, er det en bolk, punktene inni. */
function medInnhold(punkter, id) {
    const n = Number(id);
    const punkt = punkter.find((p) => p.id === n);
    if (!punkt) return [];
    if (!erBolk(punkt)) return [punkt];
    const { forelder } = analyser(punkter);
    return [punkt, ...punkter.filter((p) => forelder.get(p.id) === n)];
}

/**
 * Det aktive punktet er en bolk med innhold (den fikk innhold mens den gikk): `{ bolk, forsteId }`, ellers null. Den står
 * foran sitt første punkt, så «Neste» går dit. `punkter` er hele lista, i riktig orden.
 */
function aktivBolk(punkter, id) {
    if (id === null || id === undefined) return null;
    const [bolk, forste] = medInnhold(punkter, id);
    return erBolk(bolk) && forste ? { bolk, forsteId: forste.id } : null;
}

/**
 * ÉN regel for hvem som kan endre en bolk eller punktene i den: admin, ansatt og møteleder alt; den som har tilgangen
 * Lovsang, bare innholdet i en bolk merket «Lovsang kan fylle denne». Brukt av både rutene og malene.
 */
function kanEndre({ rolle, lovsang } = {}, bolk) {
    if (REDIGERERE.includes(rolle)) return true;
    return !!lovsang && erBolk(bolk) && !!bolk.lovsangFyller;
}

module.exports = {
    REDIGERERE, erBolk, ordne, foreldreloseIder, kjorbare, berik, minutter, nyRekkefolge, flytt, forelderIndekser, medInnhold, aktivBolk, kanEndre,
};
