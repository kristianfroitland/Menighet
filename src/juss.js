/**
 * Personvernerklæringen, vilkårene og databehandleravtalen (v1.90).
 *
 * Tekstene står som Markdown i juss/<språk>/<dokument>.md, på norsk og engelsk. Den norske er den som gjelder;
 * den engelske er en oversettelse. Øverst i hver fil står noen linjer om dokumentet:
 *
 *     ---
 *     tittel: Vilkår for Showflow
 *     versjon: 1.0
 *     gjelder-fra: 2026-12-01
 *     status: utkast
 *     ---
 *
 * Et dokument er PUBLISERT bare når status er «publisert», datoen er en ekte dato, og teksten ikke har noe igjen i
 * [KLAMMER] (noe som skal fylles inn eller avklares). Ellers er det et utkast: siden finnes ikke for besøkende, og
 * ingen lenker peker dit. Slik kan koden legges ut før en jurist har lest teksten, uten at et utkast vises som om
 * det gjaldt. Master-admin ser utkastet på den samme adressen, merket som utkast.
 *
 * Markdown leses av en liten egen leser (som endringsloggen): overskrifter, avsnitt, lister, tabeller, **fet**,
 * `kode` og lenker til egne sider, https og mailto. Alt annet escapes. Tekstene er våre egne, men et dokument skal
 * ikke kunne legge inn et skript ved et uhell.
 */
const fs = require('fs');
const path = require('path');
const { config } = require('./config');

/**
 * Mappa med dokumentene. Testene peker den til sine egne (JUSS_MAPPE), så de ikke avhenger av hva som er publisert.
 * Leses ved hvert oppslag, så en test kan bytte mappe i sin egen prosess.
 */
const mappe = () => process.env.JUSS_MAPPE || path.join(__dirname, '..', 'juss');
const SPRAK = ['nb', 'en'];
/** Dokumentene i den rekkefølgen de vises, med adressen på hvert språk. */
const DOKUMENTER = [
    { nokkel: 'personvern', sti: { nb: '/personvern', en: '/privacy' } },
    { nokkel: 'vilkar', sti: { nb: '/vilkar', en: '/terms' } },
    { nokkel: 'databehandleravtale', sti: { nb: '/databehandleravtale', en: '/dpa' } },
    // API-dokumentasjonen (v1.91): ingen avtale, men samme slags side, på de samme to språkene.
    { nokkel: 'api', sti: { nb: '/api-dokumentasjon', en: '/api-docs' } },
];
/** Noe i klammer med store bokstaver: [AVKLARES: …], [FYLL INN: …], [DATO], [TO BE DECIDED: …]. */
const APEN = /\[[A-ZÆØÅ][A-ZÆØÅ -]{2,}(?::[^\]]*)?\]/g;

function escapeHtml(tekst) {
    return String(tekst).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** En lenke slippes bare gjennom til en side hos oss, en https-adresse eller en e-postadresse. */
const TRYGG_LENKE = /^(\/(?!\/)[a-z0-9/#-]*|https:\/\/[a-z0-9.-]+(\/[a-z0-9/._~%#?=&;-]*)?|mailto:[a-z0-9._%+-]+@[a-z0-9.-]+)$/i;

function inline(tekst) {
    return escapeHtml(tekst)
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (hele, navn, adresse) => (TRYGG_LENKE.test(adresse) ? `<a href="${adresse}">${navn}</a>` : hele));
}

const cellene = (linje) => linje.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

/** Markdown til HTML. Gir også overskriftene (##), til innholdslista øverst på siden. */
function tilHtml(markdown) {
    const ut = [];
    const overskrifter = [];
    let avsnitt = null;   // linjene i avsnittet som samles
    let liste = null;     // { type: 'ul' | 'ol', punkter: [tekst] }
    let tabell = null;    // { hode: [celler], rader: [[celler]] }
    let kode = null;      // linjene i en kodeblokk (```), som de står

    const lukk = () => {
        if (avsnitt) ut.push(`<p>${inline(avsnitt.join(' '))}</p>`);
        if (liste) ut.push(`<${liste.type}>${liste.punkter.map((p) => `<li>${inline(p)}</li>`).join('')}</${liste.type}>`);
        if (tabell) {
            ut.push('<div class="juss-tabell"><table><thead><tr>'
                + tabell.hode.map((c) => `<th scope="col">${inline(c)}</th>`).join('')
                + '</tr></thead><tbody>'
                + tabell.rader.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')
                + '</tbody></table></div>');
        }
        avsnitt = null;
        liste = null;
        tabell = null;
    };

    for (const linje of String(markdown).replace(/\r\n?/g, '\n').split('\n')) {
        // Kodeblokker (v1.91, API-dokumentasjonen): alt mellom ``` og ``` står som det er, escapet.
        if (/^```/.test(linje)) {
            if (kode) {
                ut.push(`<pre><code>${escapeHtml(kode.join('\n'))}</code></pre>`);
                kode = null;
            } else {
                lukk();
                kode = [];
            }
            continue;
        }
        if (kode) {
            kode.push(linje);
            continue;
        }
        if (!linje.trim()) {
            lukk();
            continue;
        }
        const overskrift = linje.match(/^(#{2,3})\s+(.+)$/);
        if (overskrift) {
            lukk();
            if (overskrift[1] === '##') {
                const id = `del-${overskrifter.length + 1}`;
                overskrifter.push({ id, tekst: overskrift[2].trim() });
                ut.push(`<h2 id="${id}">${inline(overskrift[2].trim())}</h2>`);
            } else {
                ut.push(`<h3>${inline(overskrift[2].trim())}</h3>`);
            }
            continue;
        }
        if (/^---+\s*$/.test(linje)) {
            lukk();
            ut.push('<hr>');
            continue;
        }
        if (/^\s*\|.*\|\s*$/.test(linje)) {
            if (avsnitt || liste) lukk();
            const celler = cellene(linje);
            if (!tabell) tabell = { hode: celler, rader: [] };
            else if (!celler.every((c) => /^:?-+:?$/.test(c))) tabell.rader.push(celler); // skillelinja under hodet hoppes over
            continue;
        }
        const punkt = linje.match(/^(-|\d+\.)\s+(.+)$/);
        if (punkt) {
            const type = punkt[1] === '-' ? 'ul' : 'ol';
            if (avsnitt || tabell || (liste && liste.type !== type)) lukk();
            if (!liste) liste = { type, punkter: [] };
            liste.punkter.push(punkt[2].trim());
            continue;
        }
        // En linje med innrykk under et punkt hører til punktet.
        if (liste && /^\s+\S/.test(linje)) {
            liste.punkter[liste.punkter.length - 1] += ' ' + linje.trim();
            continue;
        }
        if (liste || tabell) lukk();
        (avsnitt = avsnitt || []).push(linje.trim());
    }
    lukk();
    if (kode) ut.push(`<pre><code>${escapeHtml(kode.join('\n'))}</code></pre>`);
    return { html: ut.join('\n'), overskrifter };
}

/** Deler fila i linjene om dokumentet (mellom de to «---» øverst) og teksten. */
function delOpp(raa) {
    const treff = String(raa).replace(/\r\n?/g, '\n').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
    if (!treff) return { felt: {}, tekst: String(raa) };
    const felt = {};
    for (const linje of treff[1].split('\n')) {
        const i = linje.indexOf(':');
        if (i > 0) felt[linje.slice(0, i).trim()] = linje.slice(i + 1).trim();
    }
    return { felt, tekst: treff[2] };
}

function gyldigDato(dato) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dato))) return false;
    const d = new Date(`${dato}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === dato;
}

/** Et dokument fra teksten i fila. Ren funksjon, så testene kan prøve reglene uten filer. */
function lesTekst(raa) {
    const { felt, tekst } = delOpp(raa);
    const apne = [...new Set(tekst.match(APEN) || [])];
    const tittel = felt.tittel || '';
    const versjon = felt.versjon || '';
    const gjelderFra = gyldigDato(felt['gjelder-fra']) ? felt['gjelder-fra'] : '';
    return {
        tittel,
        versjon,
        gjelderFra,
        status: felt.status === 'publisert' ? 'publisert' : 'utkast',
        apne,
        publisert: felt.status === 'publisert' && !!tittel && !!versjon && !!gjelderFra && apne.length === 0,
        ...tilHtml(tekst),
    };
}

const minne = new Map(); // filsti → { mtimeMs, size, dok }

/** Dokumentet på ett språk, eller null når fila mangler. Leses på nytt når fila endres. */
function les(nokkel, sprak) {
    const oppforing = DOKUMENTER.find((d) => d.nokkel === nokkel);
    if (!oppforing || !SPRAK.includes(sprak)) return null;
    const fil = path.join(mappe(), sprak, `${nokkel}.md`);
    let st;
    try {
        st = fs.statSync(fil);
    } catch {
        return null;
    }
    let m = minne.get(fil);
    if (!m || m.mtimeMs !== st.mtimeMs || m.size !== st.size) {
        m = { mtimeMs: st.mtimeMs, size: st.size, dok: { nokkel, sprak, sti: oppforing.sti[sprak], ...lesTekst(fs.readFileSync(fil, 'utf8')) } };
        minne.set(fil, m);
    }
    return m.dok;
}

/**
 * Adressen til en side. Med BASE_URL satt er den hel, så lenken også virker fra en menighets eget domene,
 * der sidene ikke finnes (de er Showflows, ikke menighetens).
 */
function adresse(sti) {
    return (config.baseUrlOverride || '').replace(/\/$/, '') + sti;
}

/** De publiserte dokumentene på ett språk, til lenkene nederst på salgssiden: [{ nokkel, href }]. */
function publiserte(sprak) {
    return DOKUMENTER.map((d) => les(d.nokkel, sprak)).filter((d) => d && d.publisert).map((d) => ({ nokkel: d.nokkel, href: adresse(d.sti) }));
}

/**
 * Lenken til et dokument for en som bruker appen på `uiSprak` (ett av åtte): norsk for norsk, ellers engelsk.
 * Finnes det bare på det andre språket, brukes det. Null når dokumentet ikke er publisert.
 */
function lenke(nokkel, uiSprak) {
    const forst = uiSprak === 'nb' ? 'nb' : 'en';
    for (const sprak of [forst, forst === 'nb' ? 'en' : 'nb']) {
        const d = les(nokkel, sprak);
        if (d && d.publisert) return { href: adresse(d.sti), sprak, versjon: d.versjon };
    }
    return null;
}

/**
 * Det en ny kunde godtar når prøveperioden startes: vilkårene og databehandleravtalen. Null når ikke begge er
 * publisert, og da står det ingenting om det på siden, og ingenting føres som godtatt.
 */
function forAksept(uiSprak) {
    const vilkar = lenke('vilkar', uiSprak);
    const databehandleravtale = lenke('databehandleravtale', uiSprak);
    if (!vilkar || !databehandleravtale) return null;
    return { vilkar, databehandleravtale, tekst: `vilkår ${vilkar.versjon}, databehandleravtale ${databehandleravtale.versjon}` };
}

/** «1. desember 2026» eller «1 December 2026». */
function datoTekst(dato, sprak) {
    if (!gyldigDato(dato)) return '';
    return new Intl.DateTimeFormat(sprak === 'nb' ? 'nb-NO' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
        .format(new Date(`${dato}T00:00:00Z`));
}

module.exports = { DOKUMENTER, SPRAK, APEN, les, lesTekst, tilHtml, publiserte, lenke, forAksept, datoTekst, gyldigDato };
