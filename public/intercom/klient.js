/**
 * Intercom (v1.81): det som er felles for siden og basestasjonen. Tilkoblingen (`IntercomForbindelse`) og lyden
 * (`IntercomLyd`). Protokollen er beskrevet i src/intercom.js.
 */
(function () {
    'use strict';

    /**
     * Tilkoblingen. Henter et nytt token før hvert forsøk (det varer i ti minutter), og prøver igjen med økende pause
     * når nettet faller ut. Stopper ved en lukkekode som betyr at det ikke hjelper å prøve igjen.
     */
    class IntercomForbindelse {
        constructor({ tokenUrl, vedApen, vedMelding, vedLyd, vedTilstand }) {
            Object.assign(this, { tokenUrl, vedApen, vedMelding, vedLyd, vedTilstand });
            this.ws = null;
            this.stoppet = true;
            this.forsok = 0;
            this.seq = 0;
        }

        start() {
            this.stoppet = false;
            this.koble();
        }

        stopp() {
            this.stoppet = true;
            clearTimeout(this.timer);
            if (this.ws) {
                try { this.ws.close(1000); } catch (e) { /* lukket */ }
            }
            this.ws = null;
        }

        apen() {
            return !!this.ws && this.ws.readyState === 1;
        }

        /** Kobler til med én gang hvis den ikke er koblet til eller på vei (når siden blir synlig igjen). */
        kobleNa() {
            if (this.stoppet || this.henter || (this.ws && this.ws.readyState <= 1)) return;
            clearTimeout(this.timer);
            this.koble();
        }

        async koble() {
            if (this.stoppet || this.henter) return;
            this.vedTilstand('kobler');
            let wsUrl;
            this.henter = true;
            try {
                const svar = await fetch(this.tokenUrl, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
                if (svar.status === 403 || svar.status === 404 || svar.redirected) {
                    this.stoppet = true;
                    this.vedTilstand('utlogget');
                    return;
                }
                const data = await svar.json();
                wsUrl = data && data.wsUrl;
            } catch (e) {
                wsUrl = null;
            } finally {
                this.henter = false;
            }
            if (this.stoppet) return;
            if (!wsUrl) return this.igjen();
            const ws = new WebSocket((location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + wsUrl);
            ws.binaryType = 'arraybuffer';
            this.ws = ws;
            ws.onopen = () => {
                this.forsok = 0;
                this.vedTilstand('tilkoblet');
                this.vedApen();
            };
            ws.onmessage = (e) => {
                if (typeof e.data === 'string') {
                    let m;
                    try { m = JSON.parse(e.data); } catch (feil) { return; }
                    this.vedMelding(m);
                    return;
                }
                const b = new Uint8Array(e.data);
                if (b.length < 6 || b[0] !== 1) return;
                const antall = b[5];
                const start = 6 + 4 * antall;
                if (b.length !== start + 164) return;
                const v = new DataView(e.data);
                const kanaler = [];
                for (let i = 0; i < antall; i++) kanaler.push(v.getUint32(6 + 4 * i));
                this.vedLyd({ kilde: v.getUint16(1), kanaler, ramme: b.slice(start) });
            };
            ws.onclose = (e) => {
                if (this.ws !== ws) return;
                this.ws = null;
                if (this.stoppet) return;
                if (e.code === 4001 || e.code === 4003 || e.code === 4009) {
                    this.stoppet = true;
                    this.vedTilstand(e.code === 4001 ? 'tilgang' : e.code === 4003 ? 'stengt' : 'fullt');
                    return;
                }
                this.igjen();
            };
        }

        igjen() {
            if (this.stoppet) return;
            this.vedTilstand('borte');
            const pause = [1000, 2000, 4000, 8000, 15000][Math.min(this.forsok++, 4)];
            clearTimeout(this.timer);
            this.timer = setTimeout(() => this.koble(), pause);
        }

        sendJson(m) {
            if (!this.apen()) return false;
            this.ws.send(JSON.stringify(m));
            return true;
        }

        /** Én ramme (Uint8Array på 164 byte) fra `port` (0 for en person). */
        sendLyd(port, ramme) {
            if (!this.apen() || this.ws.bufferedAmount > 64 * 1024) return false;
            const ut = new Uint8Array(4 + ramme.length);
            ut[0] = 1;
            ut[1] = port;
            this.seq = (this.seq + 1) & 0xffff;
            ut[2] = this.seq >> 8;
            ut[3] = this.seq & 0xff;
            ut.set(ramme, 4);
            this.ws.send(ut);
            return true;
        }
    }

    /**
     * Lyden: kontekster, opptak og avspilling. Adressene til worklet-filene står i data-attributter på skript-taggen
     * (med filas avtrykk, se src/eiendeler.js).
     */
    const skript = document.currentScript;
    const FILER = {
        kodek: skript.dataset.kodek,
        opptak: skript.dataset.opptak,
        avspilling: skript.dataset.avspilling,
    };

    const IntercomLyd = {
        stottet() {
            return !!(window.AudioContext && window.AudioWorkletNode && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
        },

        kanVelgeUtgang() {
            return !!(window.AudioContext && AudioContext.prototype.setSinkId);
        },

        /** En kontekst med worklet-ene lastet. `utgang` er en enhets-id (bare der nettleseren kan velge). */
        async lagKontekst(utgang) {
            const ctx = new AudioContext({ latencyHint: 'interactive' });
            // Med én gang, mens trykket som startet dette fortsatt gjelder: Safari på iPhone starter ikke lyden etterpå.
            ctx.resume().catch(() => {});
            if (utgang && ctx.setSinkId) {
                try { await ctx.setSinkId(utgang); } catch (e) { /* standardutgangen */ }
            }
            await ctx.audioWorklet.addModule(FILER.kodek);
            await ctx.audioWorklet.addModule(FILER.opptak);
            await ctx.audioWorklet.addModule(FILER.avspilling);
            if (ctx.state === 'suspended') await ctx.resume();
            return ctx;
        },

        /** Avspillingen: én node som blander alle som snakker. `vedNiva(topp, aktive)` omtrent ti ganger i sekundet. */
        lagAvspilling(ctx, vedNiva) {
            const node = new AudioWorkletNode(ctx, 'intercom-avspilling', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
            node.port.onmessage = (e) => { if (vedNiva && e.data) vedNiva(e.data.niva, e.data.aktive); };
            return {
                node,
                spill(kilde, ramme, gain) {
                    node.port.postMessage({ kilde, ramme, gain }, [ramme.buffer]);
                },
                nullstill() { node.port.postMessage({ nullstill: true }); },
            };
        },

        /**
         * Opptaket fra en lydnode (blandes ned til mono). `vedRamme({ramme, niva, topp})` for hver ramme på 20 ms. Worklet-en kobles
         * til en stum utgang, for en node som ikke henger sammen med utgangen, blir ikke kjørt i alle nettlesere.
         */
        lagOpptak(ctx, kilde, vedRamme, utgang) {
            const node = new AudioWorkletNode(ctx, 'intercom-opptak', {
                numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
                channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers',
            });
            node.port.onmessage = (e) => vedRamme(e.data);
            // `utgang`: hvilken utgang på kilden (en kanal fra en ChannelSplitter på basestasjonen).
            kilde.connect(node, utgang || 0);
            const stum = ctx.createGain();
            stum.gain.value = 0;
            node.connect(stum).connect(ctx.destination);
            return {
                node,
                forsterkning(v) { node.port.postMessage({ forsterkning: v }); },
                stopp() {
                    node.port.postMessage({ stopp: true });
                    try { kilde.disconnect(node); } catch (e) { /* frakoblet */ }
                    try { node.disconnect(); } catch (e) { /* frakoblet */ }
                },
            };
        },

        /**
         * Starter en lydmotor som står stille (v1.84.1). iOS stopper den når mikrofonen åpnes, når appen har vært i
         * bakgrunnen, eller ved et avbrudd («interrupted», ikke en standard tilstand). Kaster aldri.
         */
        async vekk(ctx) {
            if (!ctx || ctx.state === 'running' || ctx.state === 'closed') return;
            try { await ctx.resume(); } catch (e) { /* krever et trykk; prøves igjen ved neste */ }
        },

        /**
         * Opptak uten lydtråd (ScriptProcessorNode, på hovedtråden), som reserve når AudioWorklet-en ikke gir noe (v1.84.1:
         * iPhone som app på hjemskjermen). Samme rammer og samme `vedRamme` som lagOpptak. Trenger kodek.js lastet på siden.
         */
        lagOpptakSkript(ctx, kilde, vedRamme) {
            const K = window.IntercomKodek;
            const node = ctx.createScriptProcessor(1024, 1, 1);
            const ned = K.lagNedsampler(ctx.sampleRate);
            const koder = K.lagKoder();
            const ramme = new Float32Array(K.RAMME);
            let n = 0;
            let forsterkning = 1;
            node.onaudioprocess = (e) => {
                const nye = ned.prosesser(e.inputBuffer.getChannelData(0));
                for (let i = 0; i < nye.length; i++) {
                    ramme[n++] = nye[i] * forsterkning;
                    if (n === K.RAMME) {
                        n = 0;
                        let topp = 0;
                        for (let j = 0; j < K.RAMME; j++) {
                            const a = Math.abs(ramme[j]);
                            if (a > topp) topp = a;
                        }
                        vedRamme({ ramme: K.kod(koder, ramme), niva: K.rms(ramme), topp });
                    }
                }
            };
            kilde.connect(node);
            const stum = ctx.createGain();
            stum.gain.value = 0;
            node.connect(stum).connect(ctx.destination);
            return {
                node,
                forsterkning(v) { forsterkning = Math.max(0, Math.min(Number(v) || 0, 16)); },
                stopp() {
                    node.onaudioprocess = null;
                    try { kilde.disconnect(node); } catch (e) { /* frakoblet */ }
                    try { node.disconnect(); } catch (e) { /* frakoblet */ }
                },
            };
        },

        /** Et kort pip (kall), laget her, uten lydfil. */
        pip(ctx) {
            if (!ctx) return;
            const o = ctx.createOscillator();
            const g = ctx.createGain();
            o.frequency.value = 880;
            g.gain.setValueAtTime(0.0001, ctx.currentTime);
            g.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + 0.02);
            g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
            o.connect(g).connect(ctx.destination);
            o.start();
            o.stop(ctx.currentTime + 0.4);
        },

        /** Holder skjermen på mens intercomen er i bruk, der nettleseren kan. */
        async holdVaken() {
            try {
                if (navigator.wakeLock) return await navigator.wakeLock.request('screen');
            } catch (e) { /* ikke tillatt nå */ }
            return null;
        },
    };

    window.IntercomForbindelse = IntercomForbindelse;
    window.IntercomLyd = IntercomLyd;
})();
