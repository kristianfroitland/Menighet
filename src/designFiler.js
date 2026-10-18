const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { LAGRINGSROT } = require('./vedlegg');

/**
 * Filer på designbestillinger: referansemateriale fra bestilleren og ferdige
 * leveranser fra designeren.
 *
 * Egen modul og ikke en utvidelse av vedlegg.js, fordi kravene er andre. Noter
 * og øvingsspor er små og av få typer; en designleveranse kan være en PSD, en
 * video eller en zip på flere titalls MB. Derfor lagres opplastingen først på
 * DISK (ikke i minnet, slik vedlegg.js gjør), sjekkes, og flyttes så på plass.
 *
 * Filene lagres UTENFOR public/ og serveres bare gjennom en rute som sjekker
 * tilgangen til bestillingen — en direkte URL til en fil finnes ikke.
 */

const MAKS_MB = parseInt(process.env.DESIGN_MAKS_MB || '50', 10);
const MAKS_FILER = 10;

/**
 * Tillatte filendelser og deres ekte Content-Type. Typen som lagres og serveres
 * utledes ALLTID herfra, aldri fra det nettleseren oppga — en fil som kalte seg
 * image/png men var noe annet skal ikke serveres som bilde.
 *
 * Bevisst en hvitliste, ikke en svarteliste: `.html`, `.js`, `.exe` og alt
 * annet vi ikke har tenkt på er nektet som standard.
 */
const TYPER = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.pdf': 'application/pdf',
    '.svg': 'image/svg+xml',
    '.psd': 'image/vnd.adobe.photoshop',
    '.ai': 'application/postscript',
    '.eps': 'application/postscript',
    '.indd': 'application/octet-stream',
    '.zip': 'application/zip',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.key': 'application/octet-stream',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
};

/**
 * Typene nettleseren får vise direkte. ALT annet — også SVG, som kan bære
 * skript — serveres som nedlasting, så filen aldri kjøres i appens egen
 * opprinnelse. Det er bare disse som er interessante å forfalske, og derfor
 * de eneste vi sjekker de første bytene på.
 */
const VISES_INNEBYGD = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.pdf']);
const ER_BILDE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

const TILLATTE_ENDELSER = Object.keys(TYPER);

function tilFilendelse(navn) {
    return path.extname(String(navn || '')).toLowerCase();
}

function kanoniskMimetype(ext) {
    return TYPER[ext] || 'application/octet-stream';
}

function visesInnebygd(ext) { return VISES_INNEBYGD.has(ext); }
function erBilde(ext) { return ER_BILDE.has(ext); }

/**
 * Filnavnet slik det vises til folk. Bare et visningsnavn — det brukes aldri i
 * en filbane (der brukes et tilfeldig navn) — men det havner i en HTTP-header
 * og i HTML, så linjeskift, tegn som bryter en header og skråstreker fjernes.
 */
function visningsnavn(navn) {
    const utenSti = path.basename(String(navn || '').replace(/\\/g, '/'));
    // eslint-disable-next-line no-control-regex
    const rent = utenSti.replace(/[\u0000-\u001f\u007f"]/g, '').trim();
    return (rent || 'fil').slice(0, 255);
}

/**
 * Content-Disposition-headeren for en fil. Navnet er brukerstyrt tekst, så det
 * kodes etter RFC 5987 — og tegnene encodeURIComponent lar stå (' ( ) *) kodes
 * også, siden de ikke er lovlige i verdien og kan forvirre enkelte lesere.
 */
function innholdsDisposisjon(innebygd, navn) {
    const kodet = encodeURIComponent(navn).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    return `${innebygd ? 'inline' : 'attachment'}; filename*=UTF-8''${kodet}`;
}

function mappeFor(tenantId, bestillingId) {
    // Begge er databaseidentifikatorer (tall), aldri brukerinnsendt tekst, så de
    // er trygge i en filbane uten videre sanering — samme resonnement som i
    // vedlegg.js. Den literale `design` kan ikke kollidere med et punkt-id.
    return path.join(LAGRINGSROT, String(tenantId), 'design', String(bestillingId));
}

function stiTil(tenantId, bestillingId, lagretFilnavn) {
    return path.join(mappeFor(tenantId, bestillingId), lagretFilnavn);
}

function tmpMappe(tenantId) {
    return path.join(LAGRINGSROT, String(tenantId), 'design', '_tmp');
}

const opplasting = multer({
    storage: multer.diskStorage({
        destination(req, file, cb) {
            const mappe = tmpMappe(req.tenant.id);
            fs.mkdir(mappe, { recursive: true }, (feil) => cb(feil, mappe));
        },
        filename(req, file, cb) {
            cb(null, crypto.randomBytes(16).toString('hex') + '.tmp');
        },
    }),
    // Filnavn er UTF-8 (det er det nettleserne sender), men uten dette valget leser
    // multer dem som latin1: «Høstfest.png» ble lagret som «HÃ¸stfest.png». Ikke
    // synlig i tester med ASCII-navn, men det første en norsk bruker ser.
    defParamCharset: 'utf8',
    limits: { fileSize: MAKS_MB * 1024 * 1024, files: MAKS_FILER },
    fileFilter(req, file, cb) {
        if (!TYPER[tilFilendelse(file.originalname)]) {
            // Avvises stille her og meldes fra om etterpå: å kaste en feil ville
            // avbrutt hele opplastingen og forkastet de gyldige filene ved siden av.
            (req.avvisteFiler = req.avvisteFiler || []).push(visningsnavn(file.originalname));
            return cb(null, false);
        }
        cb(null, true);
    },
}).array('filer', MAKS_FILER);

/**
 * Middleware rundt selve opplastingen. En opplastingsfeil (for stor fil, for
 * mange filer) stopper IKKE kjeden: handleren må uansett sjekke innlogging og
 * CSRF først, og skal så svare med en forklarende melding — ikke en rå
 * 500-feil midt i et skjema.
 */
function tarImotFiler(req, res, next) {
    opplasting(req, res, (feil) => {
        if (feil) {
            // Multer sletter ALLE filene den allerede hadde skrevet når den avbryter,
            // men lar `req.files` stå og peke på dem. Uten dette forsøkte sjekkene
            // å lese filer som ikke finnes lenger (og ga 500) — for eksempel når én
            // gyldig fil kom før en som var for stor.
            req.files = [];
            req.opplastingsfeil = feil.code === 'LIMIT_FILE_SIZE' ? 'stor'
                : feil.code === 'LIMIT_FILE_COUNT' || feil.code === 'LIMIT_UNEXPECTED_FILE' ? 'antall'
                : 'opplasting';
        }
        next();
    });
}

/** Leser de første bytene av en fil på disk. */
async function lesStart(sti, antall = 16) {
    const fil = await fsp.open(sti, 'r');
    try {
        const buffer = Buffer.alloc(antall);
        const { bytesRead } = await fil.read(buffer, 0, antall, 0);
        return buffer.subarray(0, bytesRead);
    } finally {
        await fil.close();
    }
}

/**
 * Sjekker at innholdet faktisk starter slik endelsen sier. Kun for typene som
 * vises innebygd i nettleseren (se VISES_INNEBYGD): en ondsinnet fil kan hete
 * «plakat.pdf» og inneholde noe annet. De øvrige serveres som nedlasting og
 * kjører aldri i nettleseren, så en signatursjekk ville bare avvist ekte filer
 * med uvanlig oppbygning uten å beskytte mot noe.
 */
function signaturOk(start, ext) {
    if (ext === '.pdf') return start.length >= 5 && start.subarray(0, 5).toString('latin1') === '%PDF-';
    if (ext === '.png') {
        return start.length >= 8 && start.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }
    if (ext === '.jpg' || ext === '.jpeg') {
        return start.length >= 3 && start[0] === 0xff && start[1] === 0xd8 && start[2] === 0xff;
    }
    if (ext === '.gif') {
        const hode = start.subarray(0, 6).toString('latin1');
        return hode === 'GIF87a' || hode === 'GIF89a';
    }
    if (ext === '.webp') {
        return start.length >= 12 && start.subarray(0, 4).toString('latin1') === 'RIFF'
            && start.subarray(8, 12).toString('latin1') === 'WEBP';
    }
    return true;
}

/** Feilmelding hvis den opplastede filen ikke kan godtas, ellers null. */
async function sjekkFil(fil) {
    const ext = tilFilendelse(fil.originalname);
    if (!TYPER[ext]) return 'type';
    if (VISES_INNEBYGD.has(ext) && !signaturOk(await lesStart(fil.path), ext)) return 'innhold';
    return null;
}

/** Flytter en godkjent fil fra tmp til bestillingens mappe. Returnerer det lagrede filnavnet. */
async function lagreFil(tenantId, bestillingId, fil) {
    const lagretFilnavn = crypto.randomBytes(16).toString('hex') + tilFilendelse(fil.originalname);
    const mappe = mappeFor(tenantId, bestillingId);
    await fsp.mkdir(mappe, { recursive: true });
    // Samme filsystem som tmp-mappen (begge under LAGRINGSROT), så rename er
    // atomisk: filen er enten helt på plass eller ikke der.
    await fsp.rename(fil.path, path.join(mappe, lagretFilnavn));
    return lagretFilnavn;
}

async function slettFraDisk(tenantId, bestillingId, lagretFilnavn) {
    try {
        await fsp.unlink(stiTil(tenantId, bestillingId, lagretFilnavn));
    } catch (feil) {
        if (feil.code !== 'ENOENT') throw feil;
    }
}

/**
 * Rydder bort opplastede filer som ikke ble flyttet på plass — fordi en sjekk
 * feilet, eller forespørselen ble avvist. Kalles alltid etter en opplasting,
 * også når alt gikk bra (da er det ingenting igjen å fjerne).
 */
async function ryddTmp(filer) {
    for (const fil of filer || []) {
        try {
            await fsp.unlink(fil.path);
        } catch (feil) {
            if (feil.code !== 'ENOENT') console.error('Klarte ikke rydde tmp-fil:', feil.message);
        }
    }
}

module.exports = {
    MAKS_MB, MAKS_FILER, TILLATTE_ENDELSER,
    tarImotFiler, sjekkFil, lagreFil, slettFraDisk, ryddTmp,
    stiTil, mappeFor, tmpMappe,
    tilFilendelse, kanoniskMimetype, visesInnebygd, erBilde, visningsnavn, innholdsDisposisjon,
};
