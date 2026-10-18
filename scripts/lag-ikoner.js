/**
 * Lager PNG-ikonene appen trenger som hjemskjerm-app.
 *
 * Kjøres bare når ikonet endres — resultatet sjekkes inn i public/.
 *
 * Hvorfor håndrullet i stedet for et bildebibliotek: ikonet er fire sirkler
 * og fire avrundede rektangler på ensfarget bunn. Å dra inn sharp (native
 * binærfiler per plattform) eller puppeteer (~300 MB Chromium, fjernet fra
 * dette prosjektet med vilje) for det ville vært helt ute av proporsjon.
 * Node har zlib innebygd, og resten er nitti linjer geometri.
 *
 * iOS godtar IKKE SVG som apple-touch-icon. Android vil ha en «maskable»
 * variant med luft rundt motivet, slik at systemet kan klippe det til sirkel
 * eller squircle uten å kutte av noe.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROT = path.join(__dirname, '..', 'public');

const GRANTRE = [0x1f, 0x3a, 0x2e];
const LAMPE = [0xe8, 0xa3, 0x3d];
const HVIT = [0xff, 0xff, 0xff];

/* Samme motiv som public/ikon.svg, i et 512×512-rutenett. */
const FIGURER = [
    { type: 'sirkel', x: 160, y: 152, r: 35, farge: HVIT, dekk: 0.45 },
    { type: 'rekt', x: 232, y: 133, b: 176, h: 38, r: 19, farge: HVIT, dekk: 0.45 },
    { type: 'sirkel', x: 160, y: 256, r: 48, farge: LAMPE, dekk: 1 },
    { type: 'rekt', x: 232, y: 237, b: 176, h: 38, r: 19, farge: LAMPE, dekk: 1 },
    { type: 'sirkel', x: 160, y: 360, r: 35, farge: HVIT, dekk: 0.45 },
    { type: 'rekt', x: 232, y: 341, b: 112, h: 38, r: 19, farge: HVIT, dekk: 0.45 },
];

/**
 * Hvor mye motivet må flyttes for å stå midt i 512-rutenettet, regnet ut fra
 * figurenes ytterkanter.
 */
const MOTIV_FORSKYV = (() => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const f of FIGURER) {
        const [a, b, c, d] = f.type === 'sirkel'
            ? [f.x - f.r, f.y - f.r, f.x + f.r, f.y + f.r]
            : [f.x, f.y, f.x + f.b, f.y + f.h];
        x0 = Math.min(x0, a); y0 = Math.min(y0, b);
        x1 = Math.max(x1, c); y1 = Math.max(y1, d);
    }
    return { x: 256 - (x0 + x1) / 2, y: 256 - (y0 + y1) / 2 };
})();

/** Er punktet inni et rektangel med avrundede hjørner? */
function iAvrundetRekt(px, py, x, y, b, h, r) {
    if (px < x || py < y || px > x + b || py > y + h) return false;
    const nx = Math.min(Math.max(px, x + r), x + b - r);
    const ny = Math.min(Math.max(py, y + r), y + h - r);
    if (px >= x + r && px <= x + b - r) return true;
    if (py >= y + r && py <= y + h - r) return true;
    return (px - nx) ** 2 + (py - ny) ** 2 <= r * r;
}

function iSirkel(px, py, x, y, r) {
    return (px - x) ** 2 + (py - y) ** 2 <= r * r;
}

/**
 * Tegner ikonet i oppgitt størrelse. `innhold` < 1 krymper motivet og gir luft
 * rundt (maskable). Kantene glattes med 3×3 oversampling — uten det blir
 * sirklene trappetrinn på små størrelser.
 */
function tegn(px, innhold) {
    const OS = 3;
    const piksler = Buffer.alloc(px * px * 3);

    for (let y = 0; y < px; y++) {
        for (let x = 0; x < px; x++) {
            let r = 0, g = 0, b = 0;
            for (let sy = 0; sy < OS; sy++) {
                for (let sx = 0; sx < OS; sx++) {
                    const fx = x + (sx + 0.5) / OS;
                    const fy = y + (sy + 0.5) / OS;

                    // Bunnen dekker hele flaten. Ikonet får IKKE avrundede
                    // hjørner her: både iOS og Android legger sin egen maske
                    // over, og et ikon som runder hjørnene selv ender med en
                    // synlig dobbeltkant.
                    let farge = GRANTRE;

                    // Motivet, skalert fra 512-rutenettet og evt. krympet.
                    // MIDTSTILLES etter sitt eget omriss, ikke etter
                    // 512-rutenettet: figurene i ikon.svg ligger litt til
                    // venstre for midten, og en maskable-variant som arver
                    // den skjevheten ser feil ut når systemet klipper den rund.
                    const marg = (1 - innhold) / 2;
                    const s = (px * innhold) / 512;
                    const mx = (fx - marg * px) / s - MOTIV_FORSKYV.x;
                    const my = (fy - marg * px) / s - MOTIV_FORSKYV.y;

                    for (const f of FIGURER) {
                        const traff = f.type === 'sirkel'
                            ? iSirkel(mx, my, f.x, f.y, f.r)
                            : iAvrundetRekt(mx, my, f.x, f.y, f.b, f.h, f.r);
                        if (traff) {
                            farge = [
                                Math.round(farge[0] * (1 - f.dekk) + f.farge[0] * f.dekk),
                                Math.round(farge[1] * (1 - f.dekk) + f.farge[1] * f.dekk),
                                Math.round(farge[2] * (1 - f.dekk) + f.farge[2] * f.dekk),
                            ];
                        }
                    }
                    r += farge[0]; g += farge[1]; b += farge[2];
                }
            }
            const n = OS * OS;
            const i = (y * px + x) * 3;
            piksler[i] = Math.round(r / n);
            piksler[i + 1] = Math.round(g / n);
            piksler[i + 2] = Math.round(b / n);
        }
    }
    return piksler;
}

// ---------- Minimal PNG-skriver (RGB, 8 bit, ingen filtrering) ----------

function del(navn, data) {
    const lengde = Buffer.alloc(4);
    lengde.writeUInt32BE(data.length);
    const type = Buffer.from(navn, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([type, data])) >>> 0);
    return Buffer.concat([lengde, type, data, crc]);
}

const CRC_TABELL = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c;
    }
    return t;
})();

function crc32(buf) {
    let c = -1;
    for (let i = 0; i < buf.length; i++) c = CRC_TABELL[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return c ^ -1;
}

function tilPng(piksler, px) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(px, 0);
    ihdr.writeUInt32BE(px, 4);
    ihdr[8] = 8;  // bitdybde
    ihdr[9] = 2;  // fargetype: truecolor RGB
    // Hver rad i PNG innledes med en filterbyte; 0 = ingen filtrering.
    const rader = Buffer.alloc((px * 3 + 1) * px);
    for (let y = 0; y < px; y++) {
        rader[y * (px * 3 + 1)] = 0;
        piksler.copy(rader, y * (px * 3 + 1) + 1, y * px * 3, (y + 1) * px * 3);
    }
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        del('IHDR', ihdr),
        del('IDAT', zlib.deflateSync(rader, { level: 9 })),
        del('IEND', Buffer.alloc(0)),
    ]);
}

const STORRELSER = [
    { fil: 'ikon-180.png', px: 180, innhold: 1 },     // apple-touch-icon
    { fil: 'ikon-192.png', px: 192, innhold: 1 },
    { fil: 'ikon-512.png', px: 512, innhold: 1 },
    { fil: 'ikon-maskable-192.png', px: 192, innhold: 0.62 },
    { fil: 'ikon-maskable-512.png', px: 512, innhold: 0.62 },
];

for (const { fil, px, innhold } of STORRELSER) {
    const png = tilPng(tegn(px, innhold), px);
    fs.writeFileSync(path.join(ROT, fil), png);
    console.log(`  skrev ${fil} — ${px}×${px}${innhold < 1 ? ', maskable' : ''} (${png.length} byte)`);
}
