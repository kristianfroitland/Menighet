/**
 * Intercom (v1.81): spiller av og blander lyden fra alle som snakker. Lastes etter kodek.js.
 *
 * Hver avsender (`kilde`) har sin egen buffer. Avspillingen starter først når 60 ms ligger klart, så små ujevnheter
 * i nettet ikke gir hakking; ligger det mer enn 300 ms (rammer som kom i en klump etter et opphold), hoppes det fram
 * til 100 ms, så forsinkelsen ikke vokser. Fra 16 kHz til lydkortets rate med lineær interpolasjon og et lavpass.
 */
const RING = 16000;
const FORBUFFER = 960;
const MAKS = 4800;
const MAL = 1600;

class IntercomAvspilling extends AudioWorkletProcessor {
    constructor() {
        super();
        const K = globalThis.IntercomKodek;
        this.K = K;
        this.kilder = new Map();
        this.steg = K.RATE / sampleRate;
        this.f1 = K.lagLavpass(sampleRate, Math.min(7500, sampleRate / 2.2), 0.5412);
        this.f2 = K.lagLavpass(sampleRate, Math.min(7500, sampleRate / 2.2), 1.3066);
        this.dekodet = new Float32Array(K.RAMME);
        this.topp = 0;
        this.blokker = 0;
        this.port.onmessage = (e) => this.motta(e.data || {});
    }

    motta(d) {
        if (d.nullstill) { this.kilder.clear(); return; }
        if (!(d.ramme instanceof Uint8Array) || d.ramme.length !== this.K.BYTES) return;
        let k = this.kilder.get(d.kilde);
        if (!k) {
            k = { ring: new Float32Array(RING), skriv: 0, les: 0, igang: false, gain: 1, sist: 0 };
            this.kilder.set(d.kilde, k);
        }
        k.gain = typeof d.gain === 'number' && isFinite(d.gain) ? Math.max(0, Math.min(d.gain, 4)) : 1;
        k.sist = currentTime;
        // En avsender som har vært stille, begynner på nytt: ellers ville den gamle lesestillingen ligge langt bak.
        if (!k.igang && k.skriv - k.les < 0) k.les = k.skriv;
        this.K.dekod(d.ramme, this.dekodet);
        for (let i = 0; i < this.K.RAMME; i++) k.ring[(k.skriv + i) % RING] = this.dekodet[i];
        k.skriv += this.K.RAMME;
        if (k.skriv - k.les > MAKS) k.les = k.skriv - MAL;
    }

    process(_inputs, outputs) {
        const ut = outputs[0];
        const kanal = ut[0];
        const n = kanal.length;
        kanal.fill(0);
        let aktive = 0;
        for (const [id, k] of this.kilder) {
            if (currentTime - k.sist > 5) { this.kilder.delete(id); continue; }
            const tilgjengelig = k.skriv - k.les;
            if (!k.igang) {
                if (tilgjengelig < FORBUFFER) continue;
                k.igang = true;
            }
            if (tilgjengelig < n * this.steg + 2) {
                // Tomt: venter på nye rammer, og bygger opp forbufferen igjen før den spiller videre.
                k.igang = false;
                continue;
            }
            aktive++;
            let p = k.les;
            for (let i = 0; i < n; i++) {
                const heltall = Math.floor(p);
                const frac = p - heltall;
                const a = k.ring[heltall % RING];
                const b = k.ring[(heltall + 1) % RING];
                kanal[i] += (a + (b - a) * frac) * k.gain;
                p += this.steg;
            }
            k.les = p;
        }
        for (let i = 0; i < n; i++) {
            let v = this.f2(this.f1(kanal[i]));
            v = v > 1 ? 1 : v < -1 ? -1 : v;
            kanal[i] = v;
            const a = Math.abs(v);
            if (a > this.topp) this.topp = a;
        }
        for (let c = 1; c < ut.length; c++) ut[c].set(kanal);
        if (++this.blokker * n >= sampleRate / 10) {
            this.port.postMessage({ niva: this.topp, aktive });
            this.topp = 0;
            this.blokker = 0;
        }
        return true;
    }
}

registerProcessor('intercom-avspilling', IntercomAvspilling);
