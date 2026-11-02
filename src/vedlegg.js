const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');

/**
 * Filvedlegg på kjøreplanpunkter: akkordark/noter og øvingsspor for
 * musikerne (Music Stand-lignende funksjonalitet).
 *
 * Lagres UTENFOR public/ — filene serveres via en egen, autentisert rute
 * (se moteVisning.js) som slår opp banen fra databasen. Uten det ville
 * express.static gjort mappen direkte nettleselig for hvem som helst som
 * gjettet et filnavn, og notearkiv/øvingsspor er ofte opphavsrettsbeskyttet
 * materiale kunden ikke ønsker offentlig.
 */

const LAGRINGSROT = process.env.UPLOADS_MAPPE
    ? path.resolve(process.env.UPLOADS_MAPPE)
    : path.join(__dirname, '..', 'uploads');

const MAKS_MB = parseInt(process.env.UPLOADS_MAKS_MB || '20', 10);

const TILLATT = {
    node: {
        ext: ['.pdf', '.png', '.jpg', '.jpeg'],
        mime: ['application/pdf', 'image/png', 'image/jpeg'],
    },
    lydspor: {
        ext: ['.mp3', '.m4a', '.wav', '.ogg', '.aac'],
        mime: [
            'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a',
            'audio/wav', 'audio/x-wav', 'audio/vnd.wave', 'audio/ogg', 'audio/aac',
        ],
    },
};
// Bare det PDF-generatoren kan bygge inn (src/planbilder.js).
TILLATT.bilde = { ext: ['.png', '.jpg', '.jpeg'], mime: ['image/png', 'image/jpeg'] };
TILLATT.annet = {
    ext: [...new Set([...TILLATT.node.ext, ...TILLATT.lydspor.ext])],
    mime: [...new Set([...TILLATT.node.mime, ...TILLATT.lydspor.mime])],
};

/**
 * Ekte lagret Content-Type, utledet fra FILENDELSEN — aldri fra det klienten
 * oppga. Klientens mimetype-header er bare brukt som én av flere sjekker i
 * valider() under; den skal ikke bli stående som sannheten i databasen.
 *
 * Uten dette fant jeg (ved faktisk testing) at en fil med gyldig .pdf-
 * innhold, men en klient som av en eller annen grunn oppga
 * Content-Type: image/png, ble lagret med image/png som type — filen ble
 * så servert med feil Content-Type og forsøkt vist som et ødelagt bilde i
 * stedet for en PDF.
 */
const KANONISK_MIMETYPE = {
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.aac': 'audio/aac',
};

function kanoniskMimetype(ext) {
    return KANONISK_MIMETYPE[ext] || 'application/octet-stream';
}

// Minnelagring, ikke disk: filene er små nok (maks-grensen under), og da kan
// vi validere HELE innholdet (også de første bytene, se magiskSignaturOk)
// før noe som helst skrives til disk — i stedet for å måtte rydde opp en
// halvferdig/ugyldig fil i etterkant.
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAKS_MB * 1024 * 1024, files: 1 },
    // Filnavn er UTF-8 (det er det nettleserne sender), men uten dette valget leser
    // multer dem som latin1: «Høstfest.png» ble lagret som «HÃ¸stfest.png». Ikke
    // synlig i tester med ASCII-navn, men det første en norsk bruker ser.
    defParamCharset: 'utf8',
}).single('fil');

function tilFilendelse(originalNavn) {
    return path.extname(originalNavn || '').toLowerCase();
}

/**
 * Sjekker at innholdet faktisk starter slik filtypen sier — en ondsinnet
 * fil kan hete «noter.pdf» men inneholde noe helt annet. Kun for PDF/bilde:
 * det er de typene som vises innebygd i nettleseren og derfor er interessante
 * å forfalske. Lyd kan ikke kjøre som skript, så der er signatursjekk mindre
 * kritisk og formatvariasjonen for stor til å dekke pålitelig.
 */
function magiskSignaturOk(buffer, ext) {
    if (ext === '.pdf') return buffer.length >= 5 && buffer.slice(0, 5).toString('latin1') === '%PDF-';
    if (ext === '.png') {
        return buffer.length >= 8 && buffer.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }
    if (ext === '.jpg' || ext === '.jpeg') {
        return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    }
    return true;
}

/**
 * Hvorfor en fil ikke kan godtas, som en KODE (null = godtatt). Rutene sender koden videre i
 * adressen (`?vedleggFeil=filtype`), og siden viser den oversatte teksten
 * (partials/vedleggFeil.ejs). Før v1.62 gikk en norsk setning i adressen, og siden viste
 * hva som helst som stod der.
 */
function valider(type, fil) {
    if (!fil) return 'ingen';
    const regel = TILLATT[type] || TILLATT.annet;
    const ext = tilFilendelse(fil.originalname);
    if (!regel.ext.includes(ext)) return 'filtype';
    if (!regel.mime.includes(fil.mimetype)) return 'mimetype';
    if (!magiskSignaturOk(fil.buffer, ext)) return 'signatur';
    return null;
}

/** Kodene over, pluss feilene fra selve opplastingen (`stor`, `opplasting`). Alt annet vises ikke. */
const FEILKODER = ['ingen', 'filtype', 'mimetype', 'signatur', 'stor', 'opplasting', 'bilde'];
const feilkode = (verdi) => (FEILKODER.includes(verdi) ? verdi : '');
/** Koden for en feil fra multer (for stor fil, avbrutt opplasting). */
const opplastingsfeil = (feil) => (feil && feil.code === 'LIMIT_FILE_SIZE' ? 'stor' : 'opplasting');

function mappeFor(tenantId, kjoreplanItemId) {
    // String()+tallsjekk et sted lenger opp i kallkjeden sørger for at disse
    // alltid er databaseidentifikatorer, aldri brukerinnsendt tekst — derfor
    // trygt å bruke direkte i en filbane uten videre sanering her.
    return path.join(LAGRINGSROT, String(tenantId), String(kjoreplanItemId));
}

/**
 * Egen mappe for filer som eies av en BIBLIOTEKSANG i stedet for ett
 * kjøreplanpunkt (se migrering 028).
 *
 * Punkt-mappene heter fortsatt bare `<tenant>/<punktId>/` — den banen er
 * bevisst uendret, siden eksisterende installasjoner allerede har filer
 * liggende der og en omlegging ville krevd en filflytting på disk.
 * Den literale mappen `sang` kan aldri kollidere med et numerisk punkt-id.
 */
function mappeForSang(tenantId, sangId) {
    return path.join(LAGRINGSROT, String(tenantId), 'sang', String(sangId));
}

async function lagreIMappe(mappe, fil) {
    const lagretFilnavn = crypto.randomBytes(16).toString('hex') + tilFilendelse(fil.originalname);
    await fsp.mkdir(mappe, { recursive: true });
    await fsp.writeFile(path.join(mappe, lagretFilnavn), fil.buffer);
    return lagretFilnavn;
}

async function slettIMappe(mappe, lagretFilnavn) {
    try {
        await fsp.unlink(path.join(mappe, lagretFilnavn));
    } catch (feil) {
        if (feil.code !== 'ENOENT') throw feil;
    }
}

async function lagre(tenantId, kjoreplanItemId, fil) {
    return lagreIMappe(mappeFor(tenantId, kjoreplanItemId), fil);
}

async function slettFraDisk(tenantId, kjoreplanItemId, lagretFilnavn) {
    return slettIMappe(mappeFor(tenantId, kjoreplanItemId), lagretFilnavn);
}

function stiTil(tenantId, kjoreplanItemId, lagretFilnavn) {
    return path.join(mappeFor(tenantId, kjoreplanItemId), lagretFilnavn);
}

// Samme tre operasjoner for filer som eies av en biblioteksang.
async function lagreForSang(tenantId, sangId, fil) {
    return lagreIMappe(mappeForSang(tenantId, sangId), fil);
}

async function slettFraDiskForSang(tenantId, sangId, lagretFilnavn) {
    return slettIMappe(mappeForSang(tenantId, sangId), lagretFilnavn);
}

function stiTilSang(tenantId, sangId, lagretFilnavn) {
    return path.join(mappeForSang(tenantId, sangId), lagretFilnavn);
}

/**
 * Filer delt i en samtale. Egen mappe av samme grunn som sangmappen: den
 * literale `samtale` kan ikke kollidere med et numerisk punkt-id.
 */
function mappeForSamtale(tenantId, samtaleId) {
    return path.join(LAGRINGSROT, String(tenantId), 'samtale', String(samtaleId));
}

async function lagreForSamtale(tenantId, samtaleId, fil) {
    return lagreIMappe(mappeForSamtale(tenantId, samtaleId), fil);
}

async function slettFraDiskForSamtale(tenantId, samtaleId, lagretFilnavn) {
    return slettIMappe(mappeForSamtale(tenantId, samtaleId), lagretFilnavn);
}

function stiTilSamtale(tenantId, samtaleId, lagretFilnavn) {
    return path.join(mappeForSamtale(tenantId, samtaleId), lagretFilnavn);
}

/** Toppbilder og logoer på planene (v1.67). Den literale mappen kan ikke kollidere med et punkt-id. */
function mappeForPlanbilder(tenantId) {
    return path.join(LAGRINGSROT, String(tenantId), 'planbilder');
}

async function lagrePlanbilde(tenantId, fil) {
    return lagreIMappe(mappeForPlanbilder(tenantId), fil);
}

async function slettPlanbilde(tenantId, lagretFilnavn) {
    return slettIMappe(mappeForPlanbilder(tenantId), lagretFilnavn);
}

function stiTilPlanbilde(tenantId, lagretFilnavn) {
    return path.join(mappeForPlanbilder(tenantId), lagretFilnavn);
}

/**
 * Sletter hele mappa til en organisasjon som slettes (v1.53): vedlegg, sangfiler,
 * designfiler og chatvedlegg ligger alle under uploads/<id>/.
 * Aldri LAGRINGSROT selv — en tom eller ugyldig id ville ellers tatt ALLE
 * organisasjoners filer.
 */
async function fjernOrganisasjonensFiler(tenantId) {
    const id = Number(tenantId);
    if (!Number.isInteger(id) || id <= 0) throw new Error(`Ugyldig organisasjons-id for sletting av filer: ${tenantId}`);
    await fsp.rm(path.join(LAGRINGSROT, String(id)), { recursive: true, force: true });
}

module.exports = {
    LAGRINGSROT,
    fjernOrganisasjonensFiler,
    upload, valider, FEILKODER, feilkode, opplastingsfeil, kanoniskMimetype, tilFilendelse, MAKS_MB, TILLATT,
    lagre, slettFraDisk, stiTil,
    lagreForSang, slettFraDiskForSang, stiTilSang,
    lagreForSamtale, slettFraDiskForSamtale, stiTilSamtale,
    lagrePlanbilde, slettPlanbilde, stiTilPlanbilde,
};
