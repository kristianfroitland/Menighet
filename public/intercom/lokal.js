/**
 * Intercom uten internett (v1.89): direkte forbindelser mellom enhetene på samme nett.
 *
 * Mens serveren svarer, kobler hver enhet seg til de andre med WebRTC (en datakanal, ingen lyd- eller videospor), og
 * serveren formidler bare oppkoblingen. Lyden går fortsatt gjennom serveren. Faller internett ut, står de direkte
 * forbindelsene så lenge enhetene når hverandre på lokalnettet, og de samme lydrammene sendes der i stedet.
 *
 * Det den IKKE gjør: ingen ny kan koble seg til før serveren svarer igjen (oppkoblingen går gjennom den), og en side som
 * lastes på nytt, er ute. Et gjestenett som skiller enhetene fra hverandre, gir ingen direkte forbindelser. Det brukes
 * ingen STUN- eller TURN-tjener: bare adresser på lokalnettet, så reserven gjelder dem som er på samme nett.
 *
 * Reglene (de samme som serveren håndhever ellers):
 *  1. Hvem jeg lenker meg til, og hvilke kanaler vi har felles, kommer fra serveren (`lokalt` i statusen). Den med lavest
 *     id tar kontakt. Et tilbud fra noen serveren ikke har nevnt, kastes.
 *  2. Jeg sender en ramme til en annen bare på kanaler den har tilgang til (personer) eller lytter på (basestasjonens porter).
 *  3. Det jeg tar imot, får avsender (`kilde`) og kanaler fra det serveren sa om den lenken, ikke fra rammen: en person
 *     kan ikke gi seg ut for en annen eller snakke på en kanal den ikke har.
 *  4. Den som er kastet ut (`ute`), lukkes. Den som forsvinner fra serverens liste uten å være kastet ut, beholdes:
 *     det er nettopp den som har mistet nettet.
 *
 * Lenken sier fra hvert sekund at den lever, og om enheten har serveren (`u`). En som har serveren, sender i tillegg
 * direkte til dem som ikke har den. Samme ramme kan da komme to veier: IntercomForbindelse kaster den andre (sekvensnummeret).
 */
(function () {
    'use strict';

    const HEI_MS = 1000;
    const STILLE_MS = 6000;
    const OPPKOBLING_MS = 15000;
    const NYTT_FORSOK_MS = 8000;
    const ICE_VENT_MS = 1500;
    const SDP_MAKS = 6000;
    const BUFFER_GRENSE = 64 * 1024;
    const KALL_PAUSE_MS = 2000;
    const RAMME = 164;

    class IntercomLokal {
        /**
         * `signal(til, data)` sender oppkoblingen gjennom serveren. `vedLyd({ kilde, kanaler, ramme, seq })` og
         * `vedKall(melding)` får det som kommer direkte. `vedEndring()` når antall åpne lenker endres.
         */
        constructor({ signal, vedLyd, vedKall, vedEndring }) {
            Object.assign(this, { signal, vedLyd, vedKall, vedEndring });
            this.meg = null;
            this.mulige = new Map(); // id -> beskrivelsen fra serverens siste liste (dem jeg kan lenke meg til nå)
            this.kjent = new Map(); // id -> { id, userId, navn, base, tilgang:Set, oppforinger:[{kilde, port, lytter, snakker}] }
            this.lenker = new Map(); // id -> { id, pc, dc, apen, utenServer, sistHort, startet, sistKall }
            this.utenServer = false;
            this.snakker = new Map(); // kilde -> { tid, kanaler } for det som er hørt direkte
            this.egne = []; // mine egne oppføringer i serverens siste liste (kilden min, portene på en basestasjon)
            this.tilstand = { snakk: [], lytt: [], direkteTil: null };
            this.sistForsok = new Map();
            // Settes av tilkoblingen når serveren har sagt hva dette er (en person eller en basestasjon).
            this.erBase = false;
            this.stoppet = false;
            this.timer = setInterval(() => this.tikk(), HEI_MS);
        }

        static stottet() {
            return typeof window.RTCPeerConnection === 'function';
        }

        /** Antall åpne lenker, og hvor mange det kunne vært etter serverens liste. */
        antall() {
            let n = 0;
            for (const l of this.lenker.values()) if (l.apen) n++;
            return n;
        }

        /** Id-ene det er en åpen lenke til. */
        apne() {
            const ut = new Set();
            for (const l of this.lenker.values()) if (l.apen) ut.add(l.id);
            return ut;
        }

        // ---------- Det serveren sier ----------

        /** Statusen fra serveren: hvem som er hvem, hvem jeg kan lenke meg til, og hvem som er kastet ut. */
        oppdater(status) {
            if (this.stoppet || !status || !status.lokalt) return;
            const lokalt = status.lokalt;
            this.meg = lokalt.meg || null;
            for (const id of lokalt.ute || []) this.lukk(id, true);

            // Oppføringene per tilkobling: kilden til en person, og kilde og kanal for hver port på en basestasjon.
            const oppforinger = new Map();
            for (const p of status.personer || []) {
                if (!p.lokalId) continue;
                if (!oppforinger.has(p.lokalId)) oppforinger.set(p.lokalId, []);
                oppforinger.get(p.lokalId).push({ kilde: p.kilde, port: p.port || 0, lytter: p.lytter || [], snakker: p.snakker || [] });
            }
            this.egne = this.meg ? oppforinger.get(this.meg) || [] : [];

            this.mulige = new Map();
            for (const a of lokalt.andre || []) {
                if (!a || typeof a.id !== 'string' || a.id === this.meg) continue;
                const b = {
                    id: a.id, userId: a.userId, navn: String(a.navn || ''), base: !!a.base,
                    tilgang: new Set(a.tilgang || []), oppforinger: oppforinger.get(a.id) || [],
                };
                this.mulige.set(a.id, b);
                this.kjent.set(a.id, b);
            }
            // En jeg ikke har lenke til og som serveren ikke lenger nevner, trengs ikke mer.
            for (const id of [...this.kjent.keys()]) {
                if (!this.mulige.has(id) && !this.lenker.has(id)) this.kjent.delete(id);
            }
            this.kobleManglende();
        }

        /** Tar kontakt med dem serveren har nevnt og som jeg ikke har en lenke til (den med lavest id tar kontakt). */
        kobleManglende() {
            if (this.stoppet || !this.meg || this.utenServer) return;
            const naa = Date.now();
            for (const id of this.mulige.keys()) {
                if (this.lenker.has(id) || !(this.meg < id)) continue;
                if (naa - (this.sistForsok.get(id) || 0) < NYTT_FORSOK_MS) continue;
                this.sistForsok.set(id, naa);
                this.taKontakt(id).catch(() => this.lukk(id));
            }
        }

        // ---------- Oppkoblingen ----------

        nyLenke(id) {
            const pc = new RTCPeerConnection({ iceServers: [] });
            const lenke = { id, pc, dc: null, apen: false, utenServer: false, sistHort: Date.now(), startet: Date.now(), sistKall: 0 };
            pc.onconnectionstatechange = () => {
                if ((pc.connectionState === 'failed' || pc.connectionState === 'closed') && this.lenker.get(id) === lenke) this.lukk(id);
            };
            this.lenker.set(id, lenke);
            return lenke;
        }

        kobleKanal(lenke, dc) {
            lenke.dc = dc;
            dc.binaryType = 'arraybuffer';
            dc.onopen = () => {
                if (this.lenker.get(lenke.id) !== lenke) return;
                lenke.apen = true;
                lenke.sistHort = Date.now();
                this.hei(lenke);
                this.vedEndring();
            };
            dc.onclose = () => { if (this.lenker.get(lenke.id) === lenke) this.lukk(lenke.id); };
            dc.onmessage = (e) => {
                if (this.lenker.get(lenke.id) !== lenke) return;
                lenke.sistHort = Date.now();
                if (typeof e.data === 'string') this.mottaStyring(lenke, e.data);
                else this.mottaLyd(lenke, e.data);
            };
        }

        /** Venter til adressene er samlet (bare lokale, så det går fort), og gir beskrivelsen som skal sendes. */
        async ferdigBeskrivelse(pc) {
            if (pc.iceGatheringState !== 'complete') {
                await new Promise((ferdig) => {
                    const t = setTimeout(ferdig, ICE_VENT_MS);
                    pc.addEventListener('icegatheringstatechange', () => {
                        if (pc.iceGatheringState === 'complete') { clearTimeout(t); ferdig(); }
                    });
                });
            }
            const d = pc.localDescription;
            return d && d.sdp.length <= SDP_MAKS ? { type: d.type, sdp: d.sdp } : null;
        }

        async taKontakt(id) {
            const lenke = this.nyLenke(id);
            this.kobleKanal(lenke, lenke.pc.createDataChannel('ic', { ordered: false, maxRetransmits: 0 }));
            await lenke.pc.setLocalDescription(await lenke.pc.createOffer());
            const sdp = await this.ferdigBeskrivelse(lenke.pc);
            if (!sdp || this.lenker.get(id) !== lenke) { this.lukk(id); return; }
            this.signal(id, { sdp });
        }

        /** Oppkoblingen fra en annen, formidlet av serveren (som har satt `fra`). */
        async mottaSignal(fra, data) {
            if (this.stoppet || !this.meg || typeof fra !== 'string' || !data || !data.sdp) return;
            const sdp = data.sdp;
            if (sdp.type === 'offer') {
                // Bare fra en serveren har sagt jeg kan lenke meg til, og bare fra den som skal ta kontakt.
                if (!this.mulige.has(fra) || !(fra < this.meg)) return;
                this.lukk(fra);
                const lenke = this.nyLenke(fra);
                lenke.pc.ondatachannel = (e) => this.kobleKanal(lenke, e.channel);
                try {
                    await lenke.pc.setRemoteDescription(sdp);
                    await lenke.pc.setLocalDescription(await lenke.pc.createAnswer());
                    const svar = await this.ferdigBeskrivelse(lenke.pc);
                    if (!svar || this.lenker.get(fra) !== lenke) { this.lukk(fra); return; }
                    this.signal(fra, { sdp: svar });
                } catch (e) {
                    this.lukk(fra);
                }
            } else if (sdp.type === 'answer') {
                const lenke = this.lenker.get(fra);
                if (!lenke || lenke.apen || lenke.pc.signalingState !== 'have-local-offer') return;
                try { await lenke.pc.setRemoteDescription(sdp); } catch (e) { this.lukk(fra); }
            }
        }

        lukk(id, farvel) {
            const lenke = this.lenker.get(id);
            if (!lenke) return;
            this.lenker.delete(id);
            if (farvel && lenke.apen) this.styr(lenke, { t: 'farvel' });
            try { if (lenke.dc) lenke.dc.close(); } catch (e) { /* lukket */ }
            try { lenke.pc.close(); } catch (e) { /* lukket */ }
            if (!this.mulige.has(id)) this.kjent.delete(id);
            if (lenke.apen) this.vedEndring();
        }

        // ---------- Tilstanden min ----------

        /** Meldingene siden sender serveren, sett herfra: hva jeg snakker og lytter på, og hvem jeg snakker direkte med. */
        sett(m) {
            if (!m) return;
            if (m.type === 'snakk' && Array.isArray(m.kanaler)) this.tilstand.snakk = m.kanaler.map(Number);
            else if (m.type === 'lytt' && Array.isArray(m.kanaler)) this.tilstand.lytt = m.kanaler.map(Number);
            else if (m.type === 'direkte') this.tilstand.direkteTil = m.til === null || m.til === undefined || m.til === '' ? null : Number(m.til);
        }

        /** Serveren svarer (eller ikke): de andre får vite det med én gang, så de vet om de må sende direkte til meg. */
        settUtenServer(uten) {
            uten = !!uten;
            if (this.utenServer === uten) return;
            this.utenServer = uten;
            for (const l of this.lenker.values()) if (l.apen) this.hei(l);
        }

        tikk() {
            if (this.stoppet) return;
            const naa = Date.now();
            for (const l of [...this.lenker.values()]) {
                if (l.apen) {
                    if (naa - l.sistHort > STILLE_MS) this.lukk(l.id);
                    else this.hei(l);
                } else if (naa - l.startet > OPPKOBLING_MS) {
                    this.lukk(l.id);
                }
            }
            for (const [kilde, s] of this.snakker) if (naa - s.tid > 2000) this.snakker.delete(kilde);
            this.kobleManglende();
        }

        hei(lenke) {
            this.styr(lenke, { t: 'p', u: this.utenServer });
        }

        styr(lenke, melding) {
            try {
                if (lenke.dc && lenke.dc.readyState === 'open') lenke.dc.send(JSON.stringify(melding));
            } catch (e) { /* på vei ned */ }
        }

        // ---------- Lyden ----------

        /**
         * Én ramme fra `port` (0 for en person). `alle`: jeg har ikke serveren, så rammen går til alle lenkene; ellers
         * bare til dem som har sagt at de ikke har den. Gir antall lenker rammen ble sendt på.
         */
        sendLyd(port, seq, ramme, alle) {
            if (this.stoppet || this.lenker.size === 0) return 0;
            const egen = this.egne.find((o) => o.port === port);
            if (!egen || !egen.kilde) return 0;
            // En basestasjons port snakker på sin ene kanal. En person på kanalene den har valgt, eller direkte til én.
            const direkteTil = this.erBase ? null : this.tilstand.direkteTil;
            const mine = this.erBase ? egen.snakker : this.tilstand.snakk;
            let sendt = 0;
            for (const l of this.lenker.values()) {
                if (!l.apen || (!alle && !l.utenServer) || l.dc.bufferedAmount > BUFFER_GRENSE) continue;
                const b = this.kjent.get(l.id);
                if (!b) continue;
                let treff;
                if (direkteTil) {
                    if (b.base || b.userId !== direkteTil) continue;
                    treff = [];
                } else {
                    // Regel 2: en person får det den har tilgang til, en basestasjon det portene dens lytter på.
                    const mottar = b.base ? new Set(b.oppforinger.flatMap((o) => o.lytter)) : b.tilgang;
                    treff = mine.filter((k) => mottar.has(k));
                    if (treff.length === 0) continue;
                }
                const ut = new Uint8Array(6 + 4 * treff.length + ramme.length);
                const v = new DataView(ut.buffer);
                ut[0] = 1;
                v.setUint16(1, egen.kilde);
                v.setUint16(3, seq);
                ut[5] = treff.length;
                treff.forEach((k, i) => v.setUint32(6 + 4 * i, k));
                ut.set(ramme, 6 + 4 * treff.length);
                try { l.dc.send(ut); sendt++; } catch (e) { /* på vei ned */ }
            }
            return sendt;
        }

        mottaLyd(lenke, data) {
            const b = this.kjent.get(lenke.id);
            const bytes = new Uint8Array(data);
            if (!b || bytes.length < 6 || bytes[0] !== 1) return;
            const antall = bytes[5];
            const start = 6 + 4 * antall;
            if (bytes.length !== start + RAMME) return;
            const v = new DataView(data);
            const pastatt = v.getUint16(1);
            let kilde;
            let kanaler;
            // Regel 3: avsender og kanaler fra det serveren sa om lenken.
            if (b.base) {
                const port = b.oppforinger.find((o) => o.kilde === pastatt);
                if (!port || port.snakker.length === 0) return;
                kilde = port.kilde;
                kanaler = port.snakker.slice();
            } else {
                if (!b.oppforinger[0]) return;
                kilde = b.oppforinger[0].kilde;
                kanaler = [];
                for (let i = 0; i < antall; i++) {
                    const k = v.getUint32(6 + 4 * i);
                    if (b.tilgang.has(k)) kanaler.push(k);
                }
                // Ingen kanaler i rammen er en direkte samtale. Kanaler som alle ble silt bort, er ingenting.
                if (antall > 0 && kanaler.length === 0) return;
                if (antall === 0 && this.erBase) return;
            }
            this.snakker.set(kilde, { tid: Date.now(), kanaler });
            this.vedLyd({ kilde, kanaler, ramme: bytes.slice(start), seq: v.getUint16(3) });
        }

        // ---------- Styringen på lenken ----------

        mottaStyring(lenke, tekst) {
            let m;
            try { m = JSON.parse(tekst); } catch (e) { return; }
            if (!m || typeof m !== 'object') return;
            if (m.t === 'p') {
                lenke.utenServer = m.u === true;
            } else if (m.t === 'farvel') {
                this.lukk(lenke.id);
            } else if (m.t === 'kall') {
                const b = this.kjent.get(lenke.id);
                const naa = Date.now();
                if (!b || naa - lenke.sistKall < KALL_PAUSE_MS) return;
                const kilde = b.oppforinger[0] ? b.oppforinger[0].kilde : null;
                // Pausen regnes fra et kall som ble vist: et kall som ble avvist, skal ikke stenge for det neste.
                if (m.direkte === true) {
                    if (!b.base && !this.erBase) {
                        lenke.sistKall = naa;
                        this.vedKall({ type: 'kall', direkte: true, navn: b.navn, kilde, userId: b.userId });
                    }
                } else {
                    const kanal = Number(m.kanal);
                    // Som serveren: bare til den som lytter på kanalen, og bare fra en som har den.
                    if (b.tilgang.has(kanal) && this.tilstand.lytt.includes(kanal)) {
                        lenke.sistKall = naa;
                        this.vedKall({ type: 'kall', kanal, navn: b.navn, kilde: b.base ? null : kilde });
                    }
                }
            }
        }

        /** «Kall» mens serveren er borte: direkte til dem som har kanalen, eller til den ene personen. */
        kall(m) {
            for (const l of this.lenker.values()) {
                if (!l.apen) continue;
                const b = this.kjent.get(l.id);
                if (!b) continue;
                if (m.til !== undefined) {
                    if (!b.base && b.userId === Number(m.til)) this.styr(l, { t: 'kall', direkte: true });
                } else if (b.tilgang.has(Number(m.kanal))) {
                    this.styr(l, { t: 'kall', kanal: Number(m.kanal) });
                }
            }
        }

        stopp() {
            this.stoppet = true;
            clearInterval(this.timer);
            for (const id of [...this.lenker.keys()]) this.lukk(id, true);
            this.kjent.clear();
            this.mulige.clear();
        }
    }

    window.IntercomLokal = IntercomLokal;
})();
