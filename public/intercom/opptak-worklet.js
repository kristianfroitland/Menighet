/**
 * Intercom (v1.81): fra mikrofonen eller én inngang på lydkortet til rammer på 20 ms (public/intercom/kodek.js).
 * Lastes etter kodek.js med audioWorklet.addModule (modulene deler globalThis).
 *
 * Sender hver ramme til hovedtråden med lydnivået (RMS og topp, etter forsterkningen). Det er hovedtråden som
 * bestemmer om rammen sendes: knappen for en person, stemmestyringen (VOX) for en port på basestasjonen.
 */
class IntercomOpptak extends AudioWorkletProcessor {
    constructor() {
        super();
        const K = globalThis.IntercomKodek;
        this.K = K;
        this.ned = K.lagNedsampler(sampleRate);
        this.koder = K.lagKoder();
        this.ramme = new Float32Array(K.RAMME);
        this.n = 0;
        this.forsterkning = 1;
        this.stoppet = false;
        this.port.onmessage = (e) => {
            const d = e.data || {};
            if (typeof d.forsterkning === 'number' && isFinite(d.forsterkning)) this.forsterkning = Math.max(0, Math.min(d.forsterkning, 16));
            if (d.stopp) this.stoppet = true;
        };
    }

    process(inputs) {
        if (this.stoppet) return false;
        const inn = inputs[0] && inputs[0][0];
        if (!inn) return true;
        const nye = this.ned.prosesser(inn);
        for (let i = 0; i < nye.length; i++) {
            this.ramme[this.n++] = nye[i] * this.forsterkning;
            if (this.n === this.K.RAMME) {
                this.n = 0;
                let topp = 0;
                for (let j = 0; j < this.K.RAMME; j++) {
                    const a = Math.abs(this.ramme[j]);
                    if (a > topp) topp = a;
                }
                const bytes = this.K.kod(this.koder, this.ramme);
                this.port.postMessage({ ramme: bytes, niva: this.K.rms(this.ramme), topp }, [bytes.buffer]);
            }
        }
        return true;
    }
}

registerProcessor('intercom-opptak', IntercomOpptak);
