/**
 * Søk — den rene delen: tolke det som er skrevet, og vise hvor det traff.
 * Spørringene står i src/repos/sok.js.
 *
 * Et søk er ord pluss eventuelt en dato. «dåp mai 2026» er ordet «dåp» i møter
 * i mai 2026. Datoer kan skrives «17. mai», «17.05», «17.05.2026», «2026-05-17»,
 * «mai», «mai 2026» eller bare «2026». Månedsnavn gjenkjennes på brukerens språk
 * og på norsk og engelsk.
 */

const MIN_LENGDE = 2;

function manedsnavn(sprak) {
    const navn = new Map();
    for (const kode of new Set([sprak || 'nb', 'nb', 'en'])) {
        for (let m = 0; m < 12; m++) {
            // Bare fulle navn: den korte formen av juli er «jul», og det er nettopp
            // det en menighet søker etter i desember.
            const tekst = new Date(Date.UTC(2026, m, 15))
                .toLocaleDateString(kode === 'en' ? 'en-GB' : kode, { month: 'long', timeZone: 'UTC' }).toLowerCase();
            navn.set(tekst, m + 1);
        }
    }
    return navn;
}

/**
 * «17. mai 2026 dåp» → { ord: ['dåp'], dato: { dag: 17, maaned: 5, aar: 2026 } }.
 * Alt som ikke er en dato, er ord. Ord kortere enn to tegn tas ikke med.
 */
function tolkSok(q, sprak) {
    const maaneder = manedsnavn(sprak);
    const biter = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 12);
    const dato = {};
    const ord = [];
    for (let i = 0; i < biter.length; i++) {
        const bit = biter[i].replace(/^[,;:!?()«»"']+|[,;:!?()«»"']+$/g, '');
        let m;
        if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(bit))) {
            Object.assign(dato, { aar: +m[1], maaned: +m[2], dag: +m[3] });
        } else if ((m = /^(\d{1,2})\.(\d{1,2})\.?(\d{2}|\d{4})?$/.exec(bit)) && +m[2] >= 1 && +m[2] <= 12) {
            Object.assign(dato, { dag: +m[1], maaned: +m[2] });
            if (m[3]) dato.aar = m[3].length === 2 ? 2000 + +m[3] : +m[3];
        } else if ((m = /^(\d{1,2})\.$/.exec(bit)) && maaneder.has((biter[i + 1] || '').replace(/[,.]$/, ''))) {
            dato.dag = +m[1]; // «17.» foran et månedsnavn
        } else if (maaneder.has(bit.replace(/\.$/, ''))) {
            dato.maaned = maaneder.get(bit.replace(/\.$/, ''));
        } else if (/^(19|20)\d{2}$/.test(bit)) {
            dato.aar = +bit;
        } else if (bit.length >= MIN_LENGDE) {
            ord.push(bit);
        }
    }
    return { ord: [...new Set(ord)], dato: Object.keys(dato).length ? dato : null };
}

/** For LIKE: % og _ er vanlige tegn i et søk, ikke jokertegn. */
function likeMonster(ord) {
    return '%' + String(ord).replace(/[\\%_]/g, '\\$&') + '%';
}

function escapeHtml(tekst) {
    return String(tekst == null ? '' : tekst)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function ordRegex(ord) {
    const deler = ord.filter(Boolean).map((o) => o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return deler.length ? new RegExp(`(${deler.join('|')})`, 'gi') : null;
}

/**
 * Teksten som trygg HTML, med ordene merket <mark>. Teksten deles opp FØR den
 * escapes, og hver bit escapes for seg — så et ord kan aldri treffe midt i
 * en HTML-entitet, og ingenting fra teksten kan bli til en tag.
 */
function markerTreff(tekst, ord) {
    const re = ordRegex(ord || []);
    if (!re) return escapeHtml(tekst);
    return String(tekst == null ? '' : tekst).split(re)
        .map((bit, i) => (i % 2 === 1 ? `<mark>${escapeHtml(bit)}</mark>` : escapeHtml(bit)))
        .join('');
}

/** Et utdrag rundt første treff i en lang tekst (beskrivelsen). */
function utdrag(tekst, ord, bredde = 70) {
    const t = String(tekst || '').replace(/\s+/g, ' ').trim();
    const re = ordRegex(ord || []);
    const treff = re ? t.search(re) : -1;
    if (t.length <= bredde * 2 || treff < 0) return t.length > bredde * 2 ? t.slice(0, bredde * 2) + '…' : t;
    const start = Math.max(0, treff - bredde);
    const slutt = Math.min(t.length, treff + bredde);
    return (start > 0 ? '…' : '') + t.slice(start, slutt) + (slutt < t.length ? '…' : '');
}

/** Treffer alle ordene (hvert et sted) i en av tekstene? Uten hensyn til store/små bokstaver. */
function inneholderOrd(tekst, ord) {
    const t = String(tekst || '').toLowerCase();
    return ord.some((o) => t.includes(o.toLowerCase()));
}

module.exports = { tolkSok, likeMonster, markerTreff, utdrag, inneholderOrd, escapeHtml, MIN_LENGDE };
