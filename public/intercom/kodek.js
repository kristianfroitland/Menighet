/**
 * Intercom (v1.81): lydformatet, delt av nettleseren (hovedtråden og begge AudioWorklet-ene) og testene i Node.
 *
 * 16 kHz mono, rammer på 20 ms (320 prøver), kodet med IMA ADPCM (4 bit per prøve) = 64 kbit/s. Valgt fordi det er
 * enkelt nok til å skrives her, virker i alle nettlesere (WebCodecs/Opus gjør ikke det ennå), og er godt nok for tale.
 *
 * Hver ramme er 164 byte: forrige verdi (int16, little-endian), trinnet (0–88), én byte som alltid er 0, så 160 byte
 * med to prøver hver (den laveste halvdelen først). Hodet gjør hver ramme selvstendig: en ramme som ble kastet
 * underveis (se src/intercom.js), ødelegger ikke de neste.
 *
 * Ingen import/export: filen lastes både som vanlig skript, som AudioWorklet-modul (der alle moduler deler globalThis)
 * og med require() i Node.
 */
(function (rot) {
    const RATE = 16000;
    const RAMME = 320;
    const BYTES = 4 + RAMME / 2;

    const INDEKS = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
    const STEG = [
        7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107,
        118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
        1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894,
        6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794,
        32767,
    ];

    const klemt = (v, min, maks) => (v < min ? min : v > maks ? maks : v);

    /** Koderens tilstand, som fortsetter fra ramme til ramme. */
    function lagKoder() {
        return { forrige: 0, trinn: 0 };
    }

    /** `prover`: 320 tall mellom -1 og 1. Gir en ny Uint8Array på 164 byte. */
    function kod(tilstand, prover) {
        const ut = new Uint8Array(BYTES);
        let forrige = tilstand.forrige;
        let trinn = tilstand.trinn;
        ut[0] = forrige & 0xff;
        ut[1] = (forrige >> 8) & 0xff;
        ut[2] = trinn;
        ut[3] = 0;
        for (let i = 0; i < RAMME; i++) {
            const s = Math.round(klemt(prover[i] || 0, -1, 1) * 32767);
            let diff = s - forrige;
            let kode = 0;
            if (diff < 0) { kode = 8; diff = -diff; }
            let steg = STEG[trinn];
            let endring = steg >> 3;
            if (diff >= steg) { kode |= 4; diff -= steg; endring += steg; }
            steg >>= 1;
            if (diff >= steg) { kode |= 2; diff -= steg; endring += steg; }
            steg >>= 1;
            if (diff >= steg) { kode |= 1; endring += steg; }
            forrige = klemt(kode & 8 ? forrige - endring : forrige + endring, -32768, 32767);
            trinn = klemt(trinn + INDEKS[kode], 0, 88);
            const b = 4 + (i >> 1);
            if (i & 1) ut[b] |= kode << 4;
            else ut[b] = kode;
        }
        tilstand.forrige = forrige;
        tilstand.trinn = trinn;
        return ut;
    }

    /** Pakker ut én ramme til `ut` (Float32Array på 320, lages hvis den mangler). Tåler hva som helst i hodet. */
    function dekod(bytes, ut) {
        const prover = ut || new Float32Array(RAMME);
        let forrige = (bytes[0] | (bytes[1] << 8)) << 16 >> 16;
        let trinn = klemt(bytes[2] | 0, 0, 88);
        for (let i = 0; i < RAMME; i++) {
            const b = bytes[4 + (i >> 1)] | 0;
            const kode = i & 1 ? b >> 4 : b & 0x0f;
            const steg = STEG[trinn];
            let endring = steg >> 3;
            if (kode & 4) endring += steg;
            if (kode & 2) endring += steg >> 1;
            if (kode & 1) endring += steg >> 2;
            forrige = klemt(kode & 8 ? forrige - endring : forrige + endring, -32768, 32767);
            trinn = klemt(trinn + INDEKS[kode], 0, 88);
            prover[i] = forrige / 32768;
        }
        return prover;
    }

    /** Lavpass (RBJ-biquad). To etter hverandre med disse Q-ene gir et fjerdeordens Butterworth-filter. */
    function lagLavpass(rate, grense, q) {
        const w = (2 * Math.PI * grense) / rate;
        const a = Math.sin(w) / (2 * q);
        const c = Math.cos(w);
        const a0 = 1 + a;
        const f = { b0: (1 - c) / 2 / a0, b1: (1 - c) / a0, b2: (1 - c) / 2 / a0, a1: (-2 * c) / a0, a2: (1 - a) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
        return function (x) {
            const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
            f.x2 = f.x1; f.x1 = x; f.y2 = f.y1; f.y1 = y;
            return y;
        };
    }

    /**
     * Fra lydkortets rate (48 000, 44 100 …) til 16 000: lavpass ved 7 kHz, så lineær interpolasjon.
     * `prosesser(blokk)` gir de nye prøvene for blokken (et vanlig array, varierende lengde).
     */
    function lagNedsampler(fra) {
        if (fra === RATE) return { prosesser: (blokk) => Array.from(blokk) };
        const f1 = lagLavpass(fra, 7000, 0.5412);
        const f2 = lagLavpass(fra, 7000, 1.3066);
        const steg = fra / RATE;
        let pos = 0; // neste utprøve, målt i innprøver fra starten av gjeldende blokk
        let forrige = 0;
        return {
            prosesser(blokk) {
                const ut = [];
                const n = blokk.length;
                const filtrert = new Float32Array(n);
                for (let i = 0; i < n; i++) filtrert[i] = f2(f1(blokk[i]));
                while (pos < n) {
                    const i = Math.floor(pos);
                    const frac = pos - i;
                    const a = i === 0 ? forrige : filtrert[i - 1];
                    const b = filtrert[i];
                    // pos er mellom innprøve i-1 og i (forrige blokks siste prøve er «-1»).
                    ut.push(a + (b - a) * frac);
                    pos += steg;
                }
                pos -= n;
                forrige = filtrert[n - 1];
                return ut;
            },
        };
    }

    function rms(prover) {
        let sum = 0;
        for (let i = 0; i < prover.length; i++) sum += prover[i] * prover[i];
        return Math.sqrt(sum / (prover.length || 1));
    }

    const api = { RATE, RAMME, BYTES, lagKoder, kod, dekod, lagLavpass, lagNedsampler, rms };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else rot.IntercomKodek = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
