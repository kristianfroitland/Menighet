/**
 * Kilden lovsang.no (v1.105). Nettstedet er laget i Webflow: `sitemap.xml` har hver sang som `/sang/<navn>` med
 * `lastmod`, og sangsiden kaller `initializeSongPage("<tekstfil>")`. Tekstfilen har tittel og artist, så et hode
 * («Key: A», «Tempo: 84», «T/m: …») og delene («Vers 1:») med akkordene i hakeparentes inni teksten.
 *
 * Leseren er porten av mini-prosjektet `sanger` (sang.py), prøvd mot alle 332 sangene 7. des 2026. Filene er skrevet for
 * hånd og har særtilfeller; hvert av dem har en sjekk i test-sangkilder: hardt mellomrom i akkorder, «T/m» over flere
 * linjer, delnavn uten kolon («INTRO») og forkortet («Ref»), tittel og artist gjentatt før første del, en fil uten
 * tittel, feil tittel i filen eller på siden (adressen avgjør), og søppel over det riktige hodet.
 */
const { renTittel, tittelNokkel } = require('./felles');

const NETTSTED = 'https://www.lovsang.no';
// Tekstfilene ligger på Webflows CDN. Bare disse vertene hentes fra, også når siden peker et annet sted.
const TILLATTE_VERTER = new Set(['www.lovsang.no', 'lovsang.no', 'cdn.prod.website-files.com']);

// Overskriftene øverst i filene, og feltet de hører til.
const FELT = {
    key: 'toneart', toneart: 'toneart',
    tempo: 'tempoBpm', bpm: 'tempoBpm',
    time: 'taktart', taktart: 'taktart',
    album: 'album',
    published: 'aar', year: 'aar', 'år': 'aar',
    copyright: 'opphavsrett', opphavsrett: 'opphavsrett',
    't/m': 'laatskriver', 'tekst og melodi': 'laatskriver', 'words and music': 'laatskriver',
    ccli: 'ccliNummer',
};
const HODE = /^([^[\]{}:]{1,30}):\s*(.*)$/;
const DELNAVN = /^([^[\]{}]{1,40}?):\s*$/;
// Delnavn som også brukes uten kolon, for eksempel «INTRO» eller «Vers 2».
const KJENT_DEL = /^(vers|verse|refreng|ref|refr|chorus|bro|bridge|intro|outro|outtro|tag|hook|pre-?chorus|pre-?refreng|mellomspill|mellomspel|instrumental|fadein)(\s*\d+)?(\s*x\s*\d+)?$/i;

const harFelt = (navn) => Object.prototype.hasOwnProperty.call(FELT, navn);
const erStoreBokstaver = (t) => t === t.toUpperCase() && t !== t.toLowerCase();

function tomSang() {
    return { tittel: '', artist: '', toneart: '', tempoBpm: null, taktart: '', album: '', aar: '', opphavsrett: '', laatskriver: '', ccliNummer: '', deler: [] };
}

/** Navnet på delen hvis linja er et delnavn, ellers null. «REFR 2:» blir «Refreng 2». */
function delnavn(linje) {
    const treff = linje.match(DELNAVN);
    if (!treff && !KJENT_DEL.test(linje)) return null;
    let navn = (treff ? treff[1] : linje).trim();
    if (erStoreBokstaver(navn)) navn = navn.charAt(0).toUpperCase() + navn.slice(1).toLowerCase();
    return navn.replace(/^(ref|refr)\.?(?=[\s\d]|$)/i, 'Refreng');
}

/** Hardt mellomrom blir vanlig, og mellomrom inne i akkorder fjernes: «[Am ]» blir «[Am]». */
function rydd(linje) {
    return linje.replace(/ /g, ' ').replace(/\[\s*([^[\]]*?)\s*\]/g, '[$1]');
}

/** Setter feltet en overskrift som «Key: A» hører til. Gir feltnavnet, eller null for en ukjent overskrift. */
function sett(sang, navn, verdi) {
    const nokkel = navn.trim().toLowerCase();
    const felt = harFelt(nokkel) ? FELT[nokkel] : null;
    if (felt === 'tempoBpm') {
        const tall = String(verdi).match(/\d+/);
        sang.tempoBpm = tall ? parseInt(tall[0], 10) : null;
    } else if (felt) {
        sang[felt] = String(verdi).trim();
    }
    return felt;
}

/** Som adressene på lovsang.no: «All ære til deg» blir «all-aere-til-deg». */
function slug(tekst) {
    return String(tekst || '').toLowerCase().replace(/æ/g, 'ae').replace(/ø/g, 'o').replace(/å/g, 'a')
        .normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Samme tittel, uten hensyn til «(Live)», «- Live», «&» og «og», store bokstaver og mellomrom. */
function lik(a, b) {
    const nokkel = (t) => tittelNokkel(renTittel(String(t || '').replace(/\s+-\s+live\s*$/i, ''))).replace(/&/g, 'og');
    return nokkel(a) === nokkel(b);
}

/** Leser overskrifter fra linje `i` til første tomme linje, og gir linja etter. */
function lesHode(sang, linjer, i) {
    let forrige = null;
    while (i < linjer.length && linjer[i].trim()) {
        const treff = linjer[i].trim().match(HODE);
        const navn = treff ? treff[1].trim().toLowerCase() : '';
        if (!treff || (!treff[2].trim() && !harFelt(navn))) {
            // En overskrift som fortsetter på neste linje, for eksempel en lang «T/m:».
            if (forrige && forrige !== 'tempoBpm') sang[forrige] = `${sang[forrige]} ${linjer[i].trim()}`.trim();
        } else {
            forrige = sett(sang, navn, treff[2]);
        }
        i++;
    }
    return i;
}

/** Tittelen, artisten (hvis linja etter ikke er en overskrift) og linja etter dem. */
function tittelOgArtist(linjer, i) {
    while (i < linjer.length && !linjer[i].trim()) i++;
    const tittel = i < linjer.length ? linjer[i].trim() : '';
    i++;
    if (i < linjer.length && linjer[i].trim() && !HODE.test(linjer[i].trim())) return [tittel, linjer[i].trim(), i + 1];
    return [tittel, '', i];
}

/**
 * En sang fra tekstfilen: tittel, artist, hodet og delene med akkordene urørt. `tittel` er tittelen fra sangsiden og
 * `slug` adressen. Er siden og filen uenige om tittelen, avgjør adressen hvilken som er riktig.
 */
function lesTekst(tekst, { slug: adresse = '', tittel: sidetittel = '' } = {}) {
    const linjer = String(tekst || '').replace(/﻿/g, '').replace(/\r\n?/g, '\n').split('\n').map(rydd);
    let sang = tomSang();
    let [filtittel, artist, i] = tittelOgArtist(linjer, 0);
    sang.tittel = filtittel;
    sang.artist = artist;
    if (sidetittel && !lik(filtittel, sidetittel)) {
        const sidePasser = Boolean(adresse) && adresse.startsWith(slug(renTittel(sidetittel)));
        const filPasser = Boolean(adresse) && adresse.startsWith(slug(renTittel(filtittel)));
        if (!sang.artist && !filPasser) {
            // Filen har bare artisten øverst.
            sang.artist = filtittel;
            sang.tittel = sidetittel.trim();
        } else if (sidePasser && !filPasser) {
            sang.tittel = sidetittel.trim();
        }
    }
    i = lesHode(sang, linjer, i);
    let neste = i;
    while (neste < linjer.length && !linjer[neste].trim()) neste++;
    if (sang.tittel !== filtittel && neste < linjer.length && lik(linjer[neste], sang.tittel)) {
        // Øverst lå noe annet enn sangen, og det riktige hodet kommer etterpå. Les det i stedet.
        const riktig = { ...tomSang(), tittel: sang.tittel };
        [, riktig.artist, i] = tittelOgArtist(linjer, neste);
        sang = riktig;
        i = lesHode(sang, linjer, i);
    }

    let gjeldende = null;
    for (const linje of linjer.slice(i)) {
        const ren = linje.replace(/\s+$/, '');
        const navn = delnavn(ren.trim());
        if (navn !== null) {
            gjeldende = { navn, linjer: [] };
            sang.deler.push(gjeldende);
        } else if (ren.trim() || (gjeldende && gjeldende.linjer.length)) {
            if (!gjeldende) {
                gjeldende = { navn: '', linjer: [] };
                sang.deler.push(gjeldende);
            }
            gjeldende.linjer.push(ren);
        }
    }
    if (sang.deler.length && !sang.deler[0].navn) {
        // Noen filer gjentar tittel, artist og «T/M:» før første del. Det er sanginformasjon, ikke sangtekst.
        const kjente = new Set([tittelNokkel(sang.tittel), tittelNokkel(sang.artist)]);
        const forste = sang.deler[0].linjer;
        while (forste.length) {
            const treff = forste[0].trim().match(HODE);
            const navn = treff ? treff[1].trim().toLowerCase() : '';
            if (treff && harFelt(navn)) {
                if (!sang[FELT[navn]]) sett(sang, navn, treff[2]);
            } else if (forste[0].trim() && !kjente.has(tittelNokkel(forste[0]))) {
                break; // første linje med sangtekst
            }
            forste.shift();
        }
    }
    for (const del of sang.deler) {
        while (del.linjer.length && !del.linjer[del.linjer.length - 1].trim()) del.linjer.pop();
        // Flere tomme linjer etter hverandre blir én.
        del.linjer = del.linjer.filter((l, n, alle) => l.trim() || (n > 0 && alle[n - 1].trim()));
    }
    sang.deler = sang.deler.filter((d) => d.linjer.length || d.navn);
    return sang;
}

/**
 * ChordPro til `sanger.chordpro_tekst`: `{key}` øverst (akkordarket transponerer fra den, også når sangens standardtoneart
 * er en annen) og hver del som `{comment: Navn}`. Tittel, artist og resten står i sangens egne felt og notatet.
 */
function chordpro(sang) {
    const ut = sang.toneart ? [`{key: ${sang.toneart}}`] : [];
    for (const del of sang.deler) {
        if (ut.length) ut.push('');
        if (del.navn) ut.push(`{comment: ${del.navn.replace(/[{}]/g, '')}}`);
        ut.push(...del.linjer);
    }
    return ut.join('\n') + '\n';
}

function avHtml(tekst) {
    return String(tekst).replace(/<[^>]+>/g, '')
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
        .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .trim();
}

/** Adressen til tekstfilen, temaene og tittelen fra en sangside. */
function lesSide(html) {
    const side = String(html || '');
    const url = side.match(/initializeSongPage\(\s*"([^"]*)"/);
    const tittel = side.match(/<h1 class="dm-page-title">([\s\S]*?)<\/h1>/);
    let tema = [];
    const start = side.indexOf('Tema:</div>');
    if (start >= 0) {
        const etter = start + 'Tema:</div>'.length;
        const neste = side.slice(etter).search(/<div[^>]*>[^<]{1,40}:<\/div>/);
        const del = side.slice(start, neste >= 0 ? etter + neste : side.length);
        tema = [...del.matchAll(/<a href="\/sanger\/[^"]*"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => avHtml(m[1])).filter(Boolean);
    }
    return { chordproUrl: url ? url[1] : '', tema, tittel: tittel ? avHtml(tittel[1]) : '' };
}

/** Sangene i sitemap.xml, sortert og én gang hver, med `lastmod` som `endret` (tom når den mangler). */
function lesSitemap(xml) {
    const sanger = new Map();
    for (const [, url] of String(xml || '').matchAll(/<url>([\s\S]*?)<\/url>/g)) {
        const loc = url.match(/<loc>\s*https?:\/\/[^<]*?\/sang\/([^/<\s]+)\s*<\/loc>/);
        if (!loc) continue;
        const endret = (url.match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/) || [])[1] || '';
        const kildeId = loc[1];
        if (!sanger.has(kildeId) || endret > sanger.get(kildeId).endret) {
            sanger.set(kildeId, { kildeId, lenke: `${NETTSTED}/sang/${kildeId}`, endret });
        }
    }
    return [...sanger.values()].sort((a, b) => (a.kildeId < b.kildeId ? -1 : a.kildeId > b.kildeId ? 1 : 0));
}

function sjekkVert(adresse) {
    let url;
    try {
        url = new URL(adresse);
    } catch {
        throw new Error(`ugyldig adresse til sangteksten: ${adresse}`);
    }
    if (url.protocol !== 'https:' || !TILLATTE_VERTER.has(url.hostname)) throw new Error(`sangteksten ligger utenfor lovsang.no: ${url.hostname}`);
    return url.toString();
}

/** Sangene på nettstedet. `hent(adresse)` gir teksten (kaster ved feil). */
async function liste(hent) {
    return lesSitemap(await hent(`${NETTSTED}/sitemap.xml`));
}

const kort = (tekst, lengde) => String(tekst || '').trim().slice(0, lengde);

/**
 * Henter én sang (sangsiden og tekstfilen, med `vent()` etter hver forespørsel) og gir raden til katalogen.
 * Kaster når siden ikke har noen tekstfil, tekstfilen ligger et annet sted eller er tom.
 */
async function hentSang({ kildeId, lenke }, { hent, vent }) {
    const side = lesSide(await hent(sjekkVert(lenke || `${NETTSTED}/sang/${kildeId}`)));
    await vent();
    if (!side.chordproUrl) throw new Error('fant ingen sangtekst på siden');
    const tekst = await hent(sjekkVert(side.chordproUrl));
    await vent();
    if (!String(tekst || '').trim()) throw new Error('sangteksten er tom');
    const sang = lesTekst(tekst, { slug: kildeId, tittel: side.tittel });
    if (!sang.tittel) throw new Error('sangen har ingen tittel');
    return {
        tittel: kort(sang.tittel, 255),
        artist: kort(sang.artist, 255),
        toneart: kort(sang.toneart, 20),
        tempoBpm: sang.tempoBpm > 0 && sang.tempoBpm <= 400 ? sang.tempoBpm : null,
        taktart: kort(sang.taktart, 10),
        ccliNummer: kort(sang.ccliNummer, 32),
        album: kort(sang.album, 255),
        aar: kort(sang.aar, 20),
        opphavsrett: kort(sang.opphavsrett, 500),
        laatskriver: kort(sang.laatskriver, 1000),
        tema: side.tema.map((t) => kort(t, 60)).slice(0, 20),
        chordpro: chordpro(sang),
    };
}

module.exports = {
    navn: 'lovsang',
    visningsnavn: 'lovsang.no',
    nettsted: NETTSTED,
    liste,
    hentSang,
    // Til testene.
    lesTekst,
    chordpro,
    lesSide,
    lesSitemap,
};
