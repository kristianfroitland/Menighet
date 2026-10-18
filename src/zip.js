/**
 * En liten ZIP-skriver (v1.53), til utleveringen av en organisasjons data.
 *
 * Håndrullet av samme grunn som ICS-en: formatet er lite og stabilt, og en
 * avhengighet for dette ene ville vært mer å holde oppdatert enn koden selv.
 *
 * - Skriver RETT til en strøm (svaret til nettleseren), én oppføring om gangen,
 *   så hele arkivet aldri ligger i minnet — bare den ene fila som skrives (et
 *   vedlegg er maks 20 MB). Venter på `drain`, så en treg mottaker ikke fyller
 *   minnet heller.
 * - Tekst (JSON, CSV) komprimeres (deflate). Filer lagres som de er («store»):
 *   PDF, bilder og lyd er komprimert fra før.
 * - Filnavn merkes som UTF-8 (bit 11), så æøå vises riktig i Windows og macOS.
 * - Ingen ZIP64: over 4 GB eller 65 535 oppføringer kaster den i stedet for å lage
 *   en ødelagt fil. En menighet er langt unna begge.
 * - Navnene må være trygge fra før (ingen «..», ingen ledende «/»); se
 *   `trygtFilnavn`. zip() godtar ingen annen form, så ingen kan pakke ut utenfor mappa.
 */
const zlib = require('zlib');

const CRC_TABELL = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});

function crc32(buffer) {
    let c = 0xffffffff;
    for (let i = 0; i < buffer.length; i++) c = CRC_TABELL[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function dosTid(dato) {
    return {
        tid: (dato.getHours() << 11) | (dato.getMinutes() << 5) | Math.floor(dato.getSeconds() / 2),
        dato: ((Math.max(dato.getFullYear(), 1980) - 1980) << 9) | ((dato.getMonth() + 1) << 5) | dato.getDate(),
    };
}

/** Et filnavn som trygt kan stå i et arkiv: ingen skråstreker, styretegn eller tegn Windows nekter. */
function trygtFilnavn(navn) {
    const rent = String(navn || '')
        .normalize('NFC')
        .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '_')
        .replace(/^\.+/, '_')
        .trim();
    return (rent || 'fil').slice(0, 120);
}

const GYLDIG_NAVN = /^(?!\/)(?!.*(^|\/)\.\.?(\/|$))[^\\\u0000]+$/;
const MAKS = 0xffffffff;

function lagZip(ut) {
    const sentral = [];
    let posisjon = 0;
    const naa = dosTid(new Date());

    const skriv = (buffer) => new Promise((ok, feil) => {
        if (ut.destroyed) return feil(new Error('Mottakeren lukket forbindelsen'));
        posisjon += buffer.length;
        if (posisjon > MAKS) return feil(new Error('Arkivet blir større enn 4 GB (ZIP64 støttes ikke)'));
        if (ut.write(buffer)) return ok();
        const ferdig = (e) => {
            ut.off('drain', ferdig);
            ut.off('error', ferdig);
            if (e) feil(e); else ok();
        };
        ut.on('drain', ferdig);
        ut.on('error', ferdig);
    });

    /**
     * Legger til én oppføring. `komprimer` = deflate (for tekst); ellers lagres
     * innholdet som det er. `dosAttributter`: 0x10 = mappe, 0x20 = arkiv — det
     * EasyWorship skriver i sine .ewsx-filer (v1.56); ellers 0 som før.
     */
    async function leggTil(navn, innhold, { komprimer = false, dosAttributter = 0 } = {}) {
        if (!GYLDIG_NAVN.test(navn)) throw new Error(`Ugyldig navn i arkivet: ${navn}`);
        if (sentral.length >= 0xffff) throw new Error('For mange oppføringer (ZIP64 støttes ikke)');
        const data = Buffer.isBuffer(innhold) ? innhold : Buffer.from(String(innhold), 'utf8');
        const pakket = komprimer ? zlib.deflateRawSync(data) : data;
        const metode = komprimer ? 8 : 0;
        const crc = crc32(data);
        const navnBytes = Buffer.from(navn, 'utf8');
        const offset = posisjon;

        const hode = Buffer.alloc(30);
        hode.writeUInt32LE(0x04034b50, 0);
        hode.writeUInt16LE(20, 4);          // versjon som trengs
        hode.writeUInt16LE(0x0800, 6);      // bit 11: filnavnet er UTF-8
        hode.writeUInt16LE(metode, 8);
        hode.writeUInt16LE(naa.tid, 10);
        hode.writeUInt16LE(naa.dato, 12);
        hode.writeUInt32LE(crc, 14);
        hode.writeUInt32LE(pakket.length, 18);
        hode.writeUInt32LE(data.length, 22);
        hode.writeUInt16LE(navnBytes.length, 26);
        hode.writeUInt16LE(0, 28);
        await skriv(Buffer.concat([hode, navnBytes]));
        await skriv(pakket);
        sentral.push({ navnBytes, metode, crc, pakket: pakket.length, rå: data.length, offset, dosAttributter });
    }

    /** Skriver innholdsfortegnelsen. Uten den er arkivet ubrukelig. */
    async function avslutt() {
        const start = posisjon;
        for (const o of sentral) {
            const h = Buffer.alloc(46);
            h.writeUInt32LE(0x02014b50, 0);
            h.writeUInt16LE(20, 4);         // laget av
            h.writeUInt16LE(20, 6);         // versjon som trengs
            h.writeUInt16LE(0x0800, 8);
            h.writeUInt16LE(o.metode, 10);
            h.writeUInt16LE(naa.tid, 12);
            h.writeUInt16LE(naa.dato, 14);
            h.writeUInt32LE(o.crc, 16);
            h.writeUInt32LE(o.pakket, 20);
            h.writeUInt32LE(o.rå, 24);
            h.writeUInt16LE(o.navnBytes.length, 28);
            // 30–37: ekstrafelt, kommentar, disk, interne attributter = 0
            h.writeUInt32LE(o.dosAttributter, 38);
            h.writeUInt32LE(o.offset, 42);
            await skriv(Buffer.concat([h, o.navnBytes]));
        }
        const slutt = Buffer.alloc(22);
        slutt.writeUInt32LE(0x06054b50, 0);
        slutt.writeUInt16LE(sentral.length, 8);
        slutt.writeUInt16LE(sentral.length, 10);
        slutt.writeUInt32LE(posisjon - start, 12);
        slutt.writeUInt32LE(start, 16);
        await skriv(slutt);
        await new Promise((ok) => ut.end(ok));
    }

    return { leggTil, avslutt };
}

module.exports = { lagZip, trygtFilnavn, crc32 };
