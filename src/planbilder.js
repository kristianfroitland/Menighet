const zlib = require('zlib');
const vedlegg = require('./vedlegg');
const { kanApneBilde } = require('./programPdf');
const { visFeil } = require('./feilside');

/**
 * Toppbilde og logo på planene (v1.67): for hele organisasjonen (Merkevare) eller for ett
 * spesielt møte (møteredigeringen), som da går foran. Vises på møtesiden, utskriftssiden og i
 * PDF-en. Bare PNG og JPEG, for det er det PDF-generatoren kan bygge inn. Filene ligger i
 * uploads/<organisasjon>/planbilder/ og serveres bare til innloggede, som vedleggene.
 *
 * **Bildene MÅ sjekkes ved opplasting.** pdfkit pakker ut PNG-er med gjennomsiktighet i et
 * tilbakekall og kaster derfra. En fil med riktig filhode og ødelagt innhold gir da en ufanget
 * feil som tar ned HELE serveren, for alle organisasjoner, første gang noen lager PDF-en (prøvd).
 * Derfor pakker `pngOk` ut bildet og går gjennom linjene selv, før det slipper inn.
 */
const TYPER = ['toppbilde', 'logo'];
const gyldigType = (type) => TYPER.includes(type);
const MAKS_BYTES = parseInt(process.env.PLANBILDE_MAKS_KB || String(5 * 1024), 10) * 1024;
const MAKS_MB = Math.round((MAKS_BYTES / (1024 * 1024)) * 10) / 10;
const ENDELSER = vedlegg.TILLATT.bilde.ext.join(', ');
const MAKS_PIKSLER = 40 * 1000 * 1000;

// Antall kanaler per PNG-fargetype.
const KANALER = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/**
 * Går gjennom en PNG slik pdfkit vil gjøre det: pakker ut hele bildet og sjekker filteret på hver
 * linje. Flettede PNG-er (Adam7) avvises: de er sjeldne, og har en annen linjeoppbygging.
 * Grensen på utpakket størrelse stopper en liten fil som pakkes ut til flere gigabyte.
 */
function pngOk(buffer) {
    let pos = 8;
    let hode = null;
    const data = [];
    while (pos + 8 <= buffer.length) {
        const lengde = buffer.readUInt32BE(pos);
        const navn = buffer.toString('latin1', pos + 4, pos + 8);
        const start = pos + 8;
        if (start + lengde > buffer.length) return false;
        if (navn === 'IHDR' && lengde >= 13) {
            hode = {
                bredde: buffer.readUInt32BE(start), hoyde: buffer.readUInt32BE(start + 4),
                dybde: buffer[start + 8], farge: buffer[start + 9], flettet: buffer[start + 12],
            };
        }
        if (navn === 'IDAT') data.push(buffer.subarray(start, start + lengde));
        if (navn === 'IEND') break;
        pos = start + lengde + 4;
    }
    if (!hode || data.length === 0 || !KANALER[hode.farge] || hode.flettet !== 0) return false;
    if (hode.bredde === 0 || hode.hoyde === 0 || hode.bredde * hode.hoyde > MAKS_PIKSLER) return false;

    const linje = Math.ceil((hode.bredde * KANALER[hode.farge] * hode.dybde) / 8);
    const forventet = (linje + 1) * hode.hoyde;
    const piksler = zlib.inflateSync(Buffer.concat(data), { maxOutputLength: forventet + 64 * 1024 });
    if (piksler.length < forventet) return false;
    for (let y = 0; y < hode.hoyde; y++) {
        if (piksler[y * (linje + 1)] > 4) return false;
    }
    return true;
}

function kanBygges(fil) {
    try {
        if (vedlegg.tilFilendelse(fil.originalname) === '.png' && !pngOk(fil.buffer)) return false;
    } catch {
        return false;
    }
    return kanApneBilde(fil.buffer);
}

/** Hvorfor et bilde ikke kan godtas, som en kode (null = godtatt). Se partials/vedleggFeil. */
function sjekk(fil) {
    const kode = vedlegg.valider('bilde', fil);
    if (kode) return kode;
    if (fil.size > MAKS_BYTES) return 'stor';
    return kanBygges(fil) ? null : 'bilde';
}

/** Filene som gjelder: møtets egne, ellers organisasjonens. */
function hvilke(tenant, mote) {
    return {
        toppbilde: (mote && mote.planToppbilde) || tenant.settings.planToppbilde || null,
        logo: (mote && mote.planLogo) || tenant.settings.planLogo || null,
    };
}

/**
 * Hva som kan skjules under toppbildet (v1.71): navnet, møtets tittel og dato med klokkeslett, som ofte står i bildet.
 * Lagret som SET i `plan_skjul`. Hvitelisten står her, for verdien kommer rett fra skjemaet.
 */
const SKJUL = ['navn', 'tittel', 'dato'];

/** Verdiene som er lov, fra en kommaliste (databasen) eller avkryssingene i et skjema. */
function lesSkjul(verdi) {
    const liste = Array.isArray(verdi) ? verdi : String(verdi || '').split(',');
    return SKJUL.filter((s) => liste.includes(s));
}

/** Valget som gjelder: møtets, ellers organisasjonens. NULL på møtet = ikke valgt der, '' = valgt å vise alt. */
function valgteSkjul(tenant, mote) {
    return lesSkjul(mote && mote.planSkjul !== null && mote.planSkjul !== undefined ? mote.planSkjul : tenant.settings.planSkjul);
}

/** Det som faktisk skjules i PDF-en og på programsiden: ingenting uten et toppbilde, for da står ingenting annet der. */
function skjulte(tenant, mote) {
    const valgt = hvilke(tenant, mote).toppbilde ? valgteSkjul(tenant, mote) : [];
    return { navn: valgt.includes('navn'), tittel: valgt.includes('tittel'), dato: valgt.includes('dato') };
}

/** Adressene til bildene. `?v=` er en del av filnavnet, så et nytt bilde vises med én gang. */
function adresser(rot, filer) {
    const adresse = (type) => (filer[type] ? `${rot}/${type}?v=${filer[type].slice(0, 8)}` : null);
    return { toppbilde: adresse('toppbilde'), logo: adresse('logo') };
}

/** Stien til filene, til PDF-en. */
function stier(tenantId, filer) {
    const sti = (fil) => (fil ? vedlegg.stiTilPlanbilde(tenantId, fil) : null);
    return { toppbilde: sti(filer.toppbilde), logo: sti(filer.logo) };
}

function sendBilde(res, tenantId, fil) {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'private, max-age=86400');
    res.type(vedlegg.kanoniskMimetype(vedlegg.tilFilendelse(fil)));
    res.sendFile(vedlegg.stiTilPlanbilde(tenantId, fil), (feil) => {
        if (feil && !res.headersSent) {
            console.error(`Planbilde mangler på disk: ${fil} (${feil.code || feil.message})`);
            res.set('Cache-Control', 'no-store');
            visFeil(res, 404, 'feilside.vedlegg');
        }
    });
}

module.exports = { TYPER, gyldigType, MAKS_MB, ENDELSER, pngOk, sjekk, hvilke, adresser, stier, sendBilde, lesSkjul, valgteSkjul, skjulte };
