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
    // Uten internett (v1.89, se lokal.js): hvor ofte serveren spørres om den svarer, og hvor ofte statusen for dem som
    // bare nås direkte, regnes ut på nytt.
    const PULS_MS = 2000;
    const LOKAL_STATUS_MS = 300;
    const SNAKKER_MS = 600;
    // Tidsfrister (v1.97.0). Uten dem ble intercomen stående til siden ble lastet på nytt: en henting av tokenet eller en
    // tilkobling som henger etter at telefonen har sovet, gir aldri svar, og da ble det aldri prøvd igjen.
    const TOKEN_FRIST_MS = 8000;
    const APNE_FRIST_MS = 10000;
    // «For mange tilkoblinger» (4009) går over av seg selv: en tilkobling fra før telefonen sov, står hos serveren til
    // hjerteslaget fanger den (høyst et minutt). Da prøves det igjen etter en stund, i stedet for å gi opp.
    const FULLT_PAUSE_MS = 15000;
    // Har serveren vært stille så lenge når siden blir synlig igjen, er tilkoblingen død uten at nettleseren vet det.
    const STILLE_MS = 8000;

    function tilfeldigNokkel() {
        const b = new Uint8Array(16);
        (window.crypto || window.msCrypto).getRandomValues(b);
        return Array.from(b, (x) => (x < 16 ? '0' : '') + x.toString(16)).join('');
    }

    class IntercomForbindelse {
        constructor({ tokenUrl, vedApen, vedMelding, vedLyd, vedTilstand, vedLokal }) {
            Object.assign(this, { tokenUrl, vedApen, vedMelding, vedLyd, vedTilstand, vedLokal });
            this.ws = null;
            this.stoppet = true;
            this.forsok = 0;
            this.seq = 0;
            // Reserven uten internett (v1.89). Nøkkelen gir tilkoblingen samme id hos serveren etter en ny oppkobling.
            this.nokkel = tilfeldigNokkel();
            this.lokal = null;
            this.lokalPa = false;
            this.erBase = false;
            this.sisteStatus = null;
            this.sistLokalStatus = '';
            this.hort = new Map();
            this.sistMottatt = 0;
            this.sistSendt = 0;
            // Serveren har svart på denne tilkoblingen. En tilkobling som åpnes uten at noe kommer (et nett som slipper
            // gjennom oppkoblingen og ikke mer), regnes ikke som kontakt med serveren.
            this.bekreftet = false;
        }

        /** Tilkoblingen er åpen OG serveren har svart på den. */
        serverOk() {
            return this.apen() && this.bekreftet;
        }

        start() {
            this.stoppet = false;
            // Nettet er tilbake: koble opp med én gang, ikke når den neste pausen er over (v1.97.0).
            if (!this.lytterPaNett) {
                this.lytterPaNett = true;
                window.addEventListener('online', () => this.kobleNa());
            }
            if (!this.lokal && window.IntercomLokal && window.IntercomLokal.stottet()) {
                this.lokal = new window.IntercomLokal({
                    signal: (til, data) => this.sendRaa({ type: 'rtc', til, data }),
                    vedLyd: (lyd) => this.lever(lyd),
                    vedKall: (m) => this.vedMelding(m),
                    vedEndring: () => this.lokaltEndret(),
                });
            }
            clearInterval(this.statusTimer);
            this.statusTimer = setInterval(() => this.lokalStatus(), LOKAL_STATUS_MS);
            this.koble();
        }

        /** Reserven legges ned: ved «Koble fra», og når serveren har sagt at tilkoblingen ikke skal være her. */
        stoppLokal() {
            clearInterval(this.pulsTimer);
            clearInterval(this.statusTimer);
            if (this.lokal) {
                this.lokal.stopp();
                this.lokal = null;
            }
            this.lokalPa = false;
            if (this.vedLokal) this.vedLokal({ apne: 0, mulige: 0 });
        }

        /** Har ikke serveren, men når noen direkte. */
        iLokalModus() {
            return !this.serverOk() && !!this.lokal && this.lokal.utenServer && this.lokal.antall() > 0;
        }

        lokaltEndret() {
            if (!this.lokal) return;
            if (this.vedLokal) this.vedLokal({ apne: this.lokal.antall(), mulige: this.lokal.mulige.size });
            if (!this.stoppet && !this.serverOk() && this.lokal.utenServer) this.vedTilstand(this.lokal.antall() > 0 ? 'lokal' : 'borte');
        }

        /** Samme ramme kan komme to veier (gjennom serveren og direkte): den andre kastes. */
        erNy(kilde, seq) {
            let s = this.hort.get(kilde);
            if (!s) {
                s = { sett: new Set(), ko: [] };
                this.hort.set(kilde, s);
                if (this.hort.size > 256) this.hort.delete(this.hort.keys().next().value);
            }
            if (s.sett.has(seq)) return false;
            s.sett.add(seq);
            s.ko.push(seq);
            if (s.ko.length > 96) s.sett.delete(s.ko.shift());
            return true;
        }

        lever({ kilde, kanaler, ramme, seq }) {
            if (!this.erNy(kilde, seq)) return;
            this.vedLyd({ kilde, kanaler, ramme });
        }

        /**
         * Statusen slik siden skal se den: serverens, pluss dem som bare nås direkte (de har mistet serveren, så
         * serveren nevner dem ikke). Hvem av dem som snakker, vet vi av rammene som kommer.
         */
        medLokale(status) {
            if (!this.lokal) return status;
            const har = new Set((status.personer || []).map((p) => p.lokalId).filter(Boolean));
            const ekstra = [];
            const naa = Date.now();
            for (const id of this.lokal.apne()) {
                if (har.has(id)) continue;
                const b = this.lokal.kjent.get(id);
                if (!b) continue;
                for (const o of b.oppforinger) {
                    const s = this.lokal.snakker.get(o.kilde);
                    const aktiv = !!s && naa - s.tid < SNAKKER_MS;
                    const direkte = aktiv && !b.base && s.kanaler.length === 0;
                    ekstra.push({
                        kilde: o.kilde, userId: b.base ? undefined : b.userId, navn: b.navn, base: b.base, port: b.base ? o.port : undefined,
                        lokalId: id, lokal: true, lytter: o.lytter,
                        snakker: direkte ? [] : aktiv && !b.base ? s.kanaler : o.snakker,
                        ptt: aktiv && !direkte, direkte: direkte ? true : undefined,
                    });
                }
            }
            return ekstra.length ? Object.assign({}, status, { personer: (status.personer || []).concat(ekstra) }) : status;
        }

        /** Mens serveren er borte, eller noen bare nås direkte: statusen regnes ut her og gis til siden når den endres. */
        lokalStatus() {
            if (this.stoppet || !this.lokal || !this.sisteStatus) return;
            let status;
            if (this.serverOk()) {
                status = this.medLokale(this.sisteStatus);
                if (status === this.sisteStatus) { this.sistLokalStatus = ''; return; }
            } else {
                if (!this.lokal.utenServer) return;
                const meg = this.lokal.meg;
                const sender = Date.now() - this.sistSendt < SNAKKER_MS;
                const egne = (this.sisteStatus.personer || []).filter((p) => p.lokalId && p.lokalId === meg)
                    .map((p) => Object.assign({}, p, { ptt: !this.erBase && sender && !this.lokal.tilstand.direkteTil, snakker: this.erBase ? p.snakker : this.lokal.tilstand.snakk }));
                status = this.medLokale({ type: 'status', personer: egne });
            }
            const tekst = JSON.stringify(status.personer);
            if (tekst === this.sistLokalStatus) return;
            this.sistLokalStatus = tekst;
            this.vedMelding(status);
        }

        /** Spør serveren om den svarer. To pulser uten svar: nettet er borte, selv om tilkoblingen ikke er lukket ennå. */
        startPuls(ws) {
            clearInterval(this.pulsTimer);
            let sendt = 0;
            let misser = 0;
            this.pulsTimer = setInterval(() => {
                if (this.ws !== ws || ws.readyState !== 1) return;
                if (sendt && this.sistMottatt < sendt) {
                    if (++misser >= 2) { this.mistet(ws); return; }
                } else {
                    misser = 0;
                }
                sendt = Date.now();
                try { ws.send('{"type":"puls"}'); } catch (e) { /* på vei ned */ }
            }, PULS_MS);
        }

        mistet(ws) {
            if (this.ws !== ws) return;
            this.ws = null;
            clearInterval(this.pulsTimer);
            try { ws.close(); } catch (e) { /* lukket */ }
            if (!this.stoppet) this.igjen();
        }

        /** Rett til serveren, uten at reserven ser meldingen (oppkoblingen av reserven selv). */
        sendRaa(m) {
            if (!this.apen()) return false;
            try { this.ws.send(JSON.stringify(m)); } catch (e) { return false; }
            return true;
        }

        stopp() {
            this.stoppet = true;
            clearTimeout(this.timer);
            this.stoppLokal();
            if (this.ws) {
                try { this.ws.close(1000); } catch (e) { /* lukket */ }
            }
            this.ws = null;
        }

        apen() {
            return !!this.ws && this.ws.readyState === 1;
        }

        /**
         * Kobler til med én gang hvis den ikke er koblet til eller på vei (når siden blir synlig igjen, eller nettet er
         * tilbake). En tilkobling som står åpen, men der serveren har vært stille lenge (telefonen sov), er død: den
         * lukkes og kobles opp på nytt med én gang.
         */
        kobleNa() {
            if (this.stoppet || this.henter) return;
            if (this.ws && this.ws.readyState === 1 && this.sistMottatt && Date.now() - this.sistMottatt > STILLE_MS) {
                this.forsok = 0;
                this.mistet(this.ws);
                return;
            }
            if (this.ws && this.ws.readyState <= 1) return;
            clearTimeout(this.timer);
            this.forsok = 0;
            this.koble();
        }

        async koble() {
            if (this.stoppet || this.henter) return;
            // I lokal modus står det at lyden går direkte; forsøkene på å nå serveren skjer i bakgrunnen.
            if (!this.iLokalModus()) this.vedTilstand('kobler');
            let wsUrl;
            this.henter = true;
            try {
                const svar = await fetch(this.tokenUrl, {
                    credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store',
                    signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(TOKEN_FRIST_MS) : undefined,
                });
                if (svar.status === 403 || svar.status === 404 || svar.redirected) {
                    this.stoppet = true;
                    this.stoppLokal();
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
            this.bekreftet = false;
            // En tilkobling som aldri blir åpen, sperret for et nytt forsøk (kobleNa venter på den).
            const frist = setTimeout(() => { if (this.ws === ws && ws.readyState === 0) this.mistet(ws); }, APNE_FRIST_MS);
            ws.onopen = () => {
                clearTimeout(frist);
                this.forsok = 0;
                this.sistMottatt = Date.now();
                this.startPuls(ws);
                this.vedApen();
            };
            ws.onmessage = (e) => {
                this.sistMottatt = Date.now();
                if (!this.bekreftet && this.ws === ws) {
                    // Første svar fra serveren: nå er den her, og de andre trenger ikke sende direkte til meg lenger.
                    this.bekreftet = true;
                    if (this.lokal) this.lokal.settUtenServer(false);
                    this.vedTilstand('tilkoblet');
                }
                if (typeof e.data === 'string') {
                    let m;
                    try { m = JSON.parse(e.data); } catch (feil) { return; }
                    if (m.type === 'puls') return;
                    if (m.type === 'rtc') {
                        if (this.lokal && this.lokalPa) this.lokal.mottaSignal(m.fra, m.data);
                        return;
                    }
                    if (m.type === 'velkommen') {
                        // Serveren sier om reserven er på (INTERCOM_LOKAL=0 slår den av).
                        this.erBase = !!m.base;
                        this.lokalPa = m.lokal === true && !!this.lokal;
                        if (this.lokal) this.lokal.erBase = this.erBase;
                        if (this.lokalPa) this.sendRaa({ type: 'lokal', nokkel: this.nokkel });
                    } else if (m.type === 'status') {
                        this.sisteStatus = m;
                        if (this.lokal && this.lokalPa) {
                            this.lokal.oppdater(m);
                            if (this.vedLokal) this.vedLokal({ apne: this.lokal.antall(), mulige: this.lokal.mulige.size });
                        }
                        m = this.medLokale(m);
                        this.sistLokalStatus = m === this.sisteStatus ? '' : JSON.stringify(m.personer);
                    }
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
                this.lever({ kilde: v.getUint16(1), kanaler, ramme: b.slice(start), seq: v.getUint16(3) });
            };
            ws.onclose = (e) => {
                clearTimeout(frist);
                if (this.ws !== ws) return;
                this.ws = null;
                clearInterval(this.pulsTimer);
                if (this.stoppet) return;
                if (e.code === 4009) {
                    // For mange tilkoblinger: går over når serveren har ryddet en gammel (se FULLT_PAUSE_MS).
                    this.vedTilstand('fullt');
                    clearTimeout(this.timer);
                    this.timer = setTimeout(() => this.koble(), FULLT_PAUSE_MS);
                    return;
                }
                if (e.code === 4001 || e.code === 4003) {
                    // Serveren har sagt nei: da skal heller ikke de direkte forbindelsene stå.
                    this.stoppet = true;
                    this.stoppLokal();
                    this.vedTilstand(e.code === 4001 ? 'tilgang' : 'stengt');
                    return;
                }
                this.igjen();
            };
        }

        igjen() {
            if (this.stoppet) return;
            // Nettet er borte (ikke et nei fra serveren): de andre får vite det, og lyden går direkte til dem som nås.
            if (this.lokal) this.lokal.settUtenServer(true);
            this.vedTilstand(this.iLokalModus() ? 'lokal' : 'borte');
            const pause = [1000, 2000, 4000, 8000, 15000][Math.min(this.forsok++, 4)];
            clearTimeout(this.timer);
            this.timer = setTimeout(() => this.koble(), pause);
        }

        sendJson(m) {
            if (this.lokal) {
                // Reserven følger med på hva jeg snakker og lytter på, også mens serveren er borte.
                this.lokal.sett(m);
                if (m && m.type === 'kall' && !this.serverOk()) this.lokal.kall(m);
            }
            if (!this.apen()) return false;
            this.ws.send(JSON.stringify(m));
            return true;
        }

        /**
         * Én ramme (Uint8Array på 164 byte) fra `port` (0 for en person). Gjennom serveren når den svarer, og direkte
         * til dem som ikke har den (v1.89). Uten serveren: direkte til alle som nås. Samme sekvensnummer begge veier.
         */
        sendLyd(port, ramme) {
            this.seq = (this.seq + 1) & 0xffff;
            const viaServer = this.apen() && this.ws.bufferedAmount <= 64 * 1024;
            if (viaServer) {
                const ut = new Uint8Array(4 + ramme.length);
                ut[0] = 1;
                ut[1] = port;
                ut[2] = this.seq >> 8;
                ut[3] = this.seq & 0xff;
                ut.set(ramme, 4);
                this.ws.send(ut);
            }
            const direkte = this.lokal && this.lokalPa ? this.lokal.sendLyd(port, this.seq, ramme, !this.serverOk()) : 0;
            if (viaServer || direkte > 0) this.sistSendt = Date.now();
            return viaServer || direkte > 0;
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
