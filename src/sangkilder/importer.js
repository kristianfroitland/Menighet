/**
 * Importen fra sangkatalogen til en organisasjons sangbibliotek (v1.105, /admin-sanger/hent).
 *
 * For hver sang i katalogen finnes menighetens sang i denne rekkefølgen:
 *  1. en sang som er lagt inn eller koblet fra den samme sangen i katalogen før (`sanger.kilde` og `kilde_id`);
 *  2. samme CCLI-nummer (bare sifrene);
 *  3. samme tittel (uten «(Live …)», små bokstaver, NFC), der artisten i Showflow er tom eller deler et ord med artisten
 *     eller låtskriveren i katalogen. To sanger med samme tittel og forskjellig artist er to sanger.
 * Arkiverte sanger er med, så en import aldri lager en kopi av en sang menigheten har lagt bort. Flere treff er tvetydig
 * og hoppes over.
 *
 * Det som skjer med en sang menigheten har: tomme felt fylles, akkordarket byttes bare når sangen ikke har akkorder, og
 * notatet fylles bare når det er tomt. Ingenting menigheten har skrevet ellers, endres.
 */
const { pool } = require('../db');
const sangerRepo = require('../repos/sanger');
const { renTittel, tittelNokkel, sammeOpphav, harAkkorder } = require('./felles');

const sifre = (t) => String(t || '').replace(/\D/g, '');
const tom = (v) => v === null || v === undefined || String(v).trim() === '';
const nokkel = (tittel) => tittelNokkel(renTittel(tittel));

/** Hele biblioteket til organisasjonen, også arkiverte sanger. */
async function hentBiblioteket(tenantId) {
    const [rader] = await pool.query('SELECT * FROM sanger WHERE tenant_id = ? ORDER BY id', [tenantId]);
    return rader;
}

function lagIndeks(bibliotek) {
    const indeks = { etterKilde: new Map(), etterCcli: new Map(), etterTittel: new Map() };
    const leggTil = (kart, k, rad) => {
        if (!k) return;
        if (!kart.has(k)) kart.set(k, []);
        if (!kart.get(k).includes(rad)) kart.get(k).push(rad);
    };
    indeks.leggTil = (rad) => {
        if (rad.kilde && rad.kilde_id) leggTil(indeks.etterKilde, `${rad.kilde}|${rad.kilde_id}`, rad);
        leggTil(indeks.etterCcli, sifre(rad.ccli_nummer), rad);
        leggTil(indeks.etterTittel, nokkel(rad.tittel), rad);
    };
    bibliotek.forEach(indeks.leggTil);
    return indeks;
}

/** Menighetens sang for en sang i katalogen: { rad } eller { tvetydig: true } eller {} (ny). */
function finnIBiblioteket(sang, indeks) {
    const fraKilden = indeks.etterKilde.get(`${sang.kilde}|${sang.kildeId}`);
    if (fraKilden) return { rad: fraKilden[0] };
    const ccli = sifre(sang.ccliNummer);
    const medCcli = ccli ? indeks.etterCcli.get(ccli) || [] : [];
    if (medCcli.length === 1) return { rad: medCcli[0] };
    if (medCcli.length > 1) return { tvetydig: true };
    const opphav = `${sang.artist} ${sang.laatskriver}`;
    const treff = (indeks.etterTittel.get(nokkel(sang.tittel)) || []).filter((rad) => sammeOpphav(rad.artist, opphav));
    if (treff.length === 1) return { rad: treff[0] };
    return treff.length ? { tvetydig: true } : {};
}

/**
 * Hva som skjer med én sang fra katalogen: { status, rad, endringer } der status er «ny», «akkorder» (får akkordarket),
 * «felt» (får bare felt), «har» (ingenting å legge til) eller «tvetydig». `endringer` er feltene til `sangerRepo`
 * (som `lesSkjema` i adminSanger.js). `notat` er notatet en ny sang (eller en uten notat) får.
 */
function vurder(sang, indeks, notat) {
    const { rad, tvetydig } = finnIBiblioteket(sang, indeks);
    if (tvetydig) return { status: 'tvetydig', rad: null, endringer: {} };
    const harKatalogark = sang.chordpro !== undefined ? !tom(sang.chordpro) : Boolean(sang.harChordpro);
    if (!rad) {
        return {
            status: 'ny', rad: null, endringer: {
                tittel: renTittel(sang.tittel) || sang.tittel, artist: sang.artist, ccliNummer: sang.ccliNummer, standardToneart: sang.toneart,
                standardTempoBpm: sang.tempoBpm, standardTaktart: sang.taktart, chordproTekst: sang.chordpro, notat,
            },
        };
    }
    const endringer = {};
    const fyll = (felt, kolonne, verdi) => {
        if (tom(rad[kolonne]) && !tom(verdi)) endringer[felt] = verdi;
    };
    fyll('artist', 'artist', sang.artist);
    fyll('ccliNummer', 'ccli_nummer', sang.ccliNummer);
    fyll('standardToneart', 'standard_toneart', sang.toneart);
    fyll('standardTempoBpm', 'standard_tempo_bpm', sang.tempoBpm);
    fyll('standardTaktart', 'standard_taktart', sang.taktart);
    fyll('notat', 'notat', notat);
    if (harKatalogark && !harAkkorder(rad.chordpro_tekst)) endringer.chordproTekst = sang.chordpro;
    const status = 'chordproTekst' in endringer ? 'akkorder' : Object.keys(endringer).length ? 'felt' : 'har';
    return { status, rad, endringer };
}

/** Hva som skjer med hver sang i lista (importsiden). `notatFor(sang)` gir notatet. */
function planlegg(sanger, bibliotek, notatFor) {
    const indeks = lagIndeks(bibliotek);
    return sanger.map((sang) => ({ sang, ...vurder(sang, indeks, notatFor(sang)) }));
}

async function settKilde(tenantId, id, kilde, kildeId) {
    await pool.query('UPDATE sanger SET kilde = ?, kilde_id = ? WHERE tenant_id = ? AND id = ?', [kilde, kildeId, tenantId, id]);
}

/**
 * Skriver endringene til en sang menigheten har, og kobler den til sangen i katalogen når den ikke er koblet fra før.
 * `rad` oppdateres i minnet, så den kan brukes videre. Gir true når sangen ble koblet nå.
 */
async function fyllSang(tenantId, sang, rad, endringer) {
    await sangerRepo.oppdater(tenantId, rad.id, { ...sangerRepo.somData(rad), ...endringer });
    Object.assign(rad, {
        artist: endringer.artist ?? rad.artist, ccli_nummer: endringer.ccliNummer ?? rad.ccli_nummer,
        standard_toneart: endringer.standardToneart ?? rad.standard_toneart,
        standard_tempo_bpm: endringer.standardTempoBpm ?? rad.standard_tempo_bpm,
        standard_taktart: endringer.standardTaktart ?? rad.standard_taktart, notat: endringer.notat ?? rad.notat,
        chordpro_tekst: endringer.chordproTekst ?? rad.chordpro_tekst,
    });
    if (rad.kilde_id) return false;
    await settKilde(tenantId, rad.id, sang.kilde, sang.kildeId);
    Object.assign(rad, { kilde: sang.kilde, kilde_id: sang.kildeId });
    return true;
}

/**
 * Legger sangene inn i organisasjonens bibliotek, én om gangen og med biblioteket slik det er etter de forrige (så to
 * versjoner av samme sang i ett valg blir én). Under `sangerRepo.medSynkLaas`, så to importer samtidig ikke lager samme
 * sang to ganger. Gir antallet per status, eller null når låsen ikke kom.
 */
async function utfor(tenantId, sanger, { notatFor, brukerId }) {
    return sangerRepo.medSynkLaas(tenantId, async () => {
        const indeks = lagIndeks(await hentBiblioteket(tenantId));
        const tall = { ny: 0, akkorder: 0, felt: 0, har: 0, tvetydig: 0 };
        for (const sang of sanger) {
            const { status, rad, endringer } = vurder(sang, indeks, notatFor(sang));
            tall[status]++;
            if (status === 'ny') {
                const id = await sangerRepo.opprett(tenantId, endringer, brukerId || null);
                await settKilde(tenantId, id, sang.kilde, sang.kildeId);
                const [[ny]] = await pool.query('SELECT * FROM sanger WHERE tenant_id = ? AND id = ?', [tenantId, id]);
                indeks.leggTil(ny);
            } else if (status === 'akkorder' || status === 'felt') {
                if (await fyllSang(tenantId, sang, rad, endringer)) indeks.leggTil(rad);
            }
        }
        return tall;
    });
}

/**
 * «Fyll ut sangene vi har» (v1.105.1): sangene menigheten har fra før og som kan få noe fra katalogen, med det de får. Nye
 * sanger er aldri med. En sang som flere sanger i katalogen passer (samme tittel og tom artist, som «Hellig» fra to
 * forskjellige band), hoppes over: da vet vi ikke hvilken av dem det er, og feil akkorder er verre enn ingen. Gir
 * { planer: [{ sang, rad, status, endringer }], tvetydige } der `tvetydige` er sangene som ble hoppet over av den grunn.
 */
function planleggUtfylling(katalog, bibliotek, notatFor) {
    const indeks = lagIndeks(bibliotek);
    const perSang = new Map();
    for (const sang of katalog) {
        const plan = vurder(sang, indeks, notatFor(sang));
        if (!plan.rad) continue;
        if (!perSang.has(plan.rad.id)) perSang.set(plan.rad.id, []);
        perSang.get(plan.rad.id).push({ sang, ...plan });
    }
    const planer = [];
    let tvetydige = 0;
    for (const kandidater of perSang.values()) {
        if (kandidater.length > 1) {
            if (kandidater.some((k) => k.status !== 'har')) tvetydige++;
        } else if (kandidater[0].status !== 'har') {
            planer.push(kandidater[0]);
        }
    }
    return { planer, tvetydige };
}

/** Fyller ut sangene menigheten har, fra hele katalogen, under låsen. Gir { akkorder, felt, tvetydig }, eller null uten lås. */
async function fyllUt(tenantId, katalog, { notatFor }) {
    return sangerRepo.medSynkLaas(tenantId, async () => {
        const { planer, tvetydige } = planleggUtfylling(katalog, await hentBiblioteket(tenantId), notatFor);
        const tall = { akkorder: 0, felt: 0, tvetydig: tvetydige };
        for (const { sang, rad, status, endringer } of planer) {
            await fyllSang(tenantId, sang, rad, endringer);
            tall[status]++;
        }
        return tall;
    });
}

module.exports = { hentBiblioteket, planlegg, planleggUtfylling, utfor, fyllUt, vurder, lagIndeks };
