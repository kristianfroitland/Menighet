/**
 * Intercom (v1.81): siden for en person. Lytt og snakk på kanalene, med én knapp.
 *
 * Knappen: hold inne for å snakke, eller trykk kort for å låse den på (et nytt trykk slipper). Mellomrom på
 * tastaturet: hold inne for å snakke. Mikrofonen åpnes første gang du snakker, ikke før; den som bare lytter, blir aldri spurt.
 *
 * Valgene (kanaler, volum, enheter) huskes i nettleseren, per organisasjon.
 */
(function () {
    'use strict';
    const C = window.INTERCOM;
    // Uten kanaler, eller uten klient.js (kontrollrommet åpnet uten nett fra lageret: intercomen krever nett uansett).
    if (!C || !window.IntercomForbindelse || !window.IntercomLyd) return;
    const T = C.tekst;
    const $ = (id) => document.getElementById(id);
    const koble = $('ic-koble');
    if (!koble) return; // ingen kanaler

    const LAAS_MS = 350; // kortere trykk enn dette låser knappen

    // ---------- Valgene ----------
    function les() {
        try { return JSON.parse(localStorage.getItem(C.lagring) || 'null'); } catch (e) { return null; }
    }
    function lagre() {
        try {
            localStorage.setItem(C.lagring, JSON.stringify({
                lytt: [...valg.lytt], snakk: [...valg.snakk], volum: valg.volum, mik: valg.mik, utgang: valg.utgang, kjente: [...kjente],
            }));
        } catch (e) { /* privat vindu */ }
    }
    const lagret = les();
    const valg = {
        // Første gang: lytt på alle, snakk på den første.
        lytt: new Set(lagret ? lagret.lytt : C.kanaler.map((k) => k.id)),
        snakk: new Set(lagret ? lagret.snakk : C.kanaler.slice(0, 1).map((k) => k.id)),
        volum: (lagret && lagret.volum) || {},
        mik: (lagret && lagret.mik) || '',
        utgang: (lagret && lagret.utgang) || '',
    };
    // Kanalene personen hadde sist (v1.92). En kanal som er ny siden da (personen er lagt til, eller den er laget), lyttes det
    // på med én gang: valgene over husker bare det som ble valgt, så en ny kanal sto ellers av, og ingen hørte noe der.
    // Lagret fra før 1.92 (uten `kjente`): kanalene som er der nå, regnes som kjente, så ingen valg endres.
    const kjente = new Set(lagret && Array.isArray(lagret.kjente) ? lagret.kjente : C.kanaler.map((k) => k.id));
    let nyeVedStart = false;
    for (const k of C.kanaler) {
        if (!kjente.has(k.id)) { valg.lytt.add(k.id); nyeVedStart = true; }
        kjente.add(k.id);
    }
    if (nyeVedStart) lagre();

    // ---------- Tilstand ----------
    let kanaler = C.kanaler;
    let personer = [];
    let meg = null;
    let ctx = null;
    let avspilling = null;
    let mikStrom = null;
    let opptak = null;
    let mikStarter = null;
    // Opptakets egen lydmotor, laget etter at mikrofonen er åpnet (v1.84.1), og tellere til vakten og lydstatusen.
    let mikCtx = null;
    let opptakModus = '';
    let rammerInn = 0;
    let rammerSendt = 0;
    let rammerMottatt = 0;
    // Hvorfor mikrofonen ikke virket sist (v1.84.1): står under knappen til neste forsøk, også etter at knappen er sluppet.
    let mikMelding = null;
    let snakkerNa = false;
    let laast = false;
    let trykkStart = 0;
    let vaken = null;
    // Direkte (v1.83): personen du snakker med alene (bare denne økta), og hvem som er inne nå.
    let direkteTil = null;
    let inneNa = new Set();
    const kallTimere = new Map();

    // Reserven uten internett (v1.89): «klar (n)» når noen nås direkte. At ingen nås, sies først etter en stund:
    // lenkene trenger et sekund eller to på å komme opp.
    let lokalTimer = null;
    function visLokal({ apne, mulige }) {
        const el = $('ic-lokal');
        if (!el) return;
        clearTimeout(lokalTimer);
        const vis = (tekst, klar) => {
            el.textContent = tekst;
            el.dataset.klar = klar ? '1' : '0';
            el.hidden = false;
        };
        if (forbindelse.stoppet || (apne === 0 && mulige === 0)) { el.hidden = true; return; }
        if (apne > 0) { vis(T.lokalKlar.replace('{n}', apne), true); return; }
        if (el.dataset.klar === '1') el.hidden = true;
        lokalTimer = setTimeout(() => vis(T.lokalIngen, false), 6000);
    }

    const forbindelse = new IntercomForbindelse({
        tokenUrl: C.tokenUrl,
        vedTilstand: visTilstand,
        vedLokal: visLokal,
        vedApen() {
            forbindelse.sendJson({ type: 'lytt', kanaler: [...valg.lytt] });
            forbindelse.sendJson({ type: 'snakk', kanaler: [...valg.snakk] });
            // Serveren slipper knappen når direkte settes, så den sendes etter.
            if (direkteTil) forbindelse.sendJson({ type: 'direkte', til: direkteTil });
            if (snakkerNa) forbindelse.sendJson({ type: 'ptt', paa: true });
        },
        vedMelding(m) {
            if (m.type === 'velkommen') meg = m.kilde;
            else if (m.type === 'status') {
                personer = Array.isArray(m.personer) ? m.personer : [];
                inneNa = new Set(personer.filter((p) => !p.base && p.userId).map((p) => p.userId));
                if (Array.isArray(m.kanaler)) oppdaterKanaler(m.kanaler);
                tegnStatus();
                tegnDirekte();
            } else if (m.type === 'kall') visKall(m);
        },
        vedLyd({ kilde, kanaler: paa, ramme }) {
            rammerMottatt++;
            if (!avspilling) return;
            // Direkte til deg (v1.83): ingen kanaler, full styrke.
            if (paa.length === 0) { avspilling.spill(kilde, ramme, 1); return; }
            let gain = 0;
            for (const k of paa) {
                if (valg.lytt.has(k)) gain = Math.max(gain, volum(k));
            }
            if (gain > 0) avspilling.spill(kilde, ramme, gain);
        },
    });

    function visTilstand(tilstand) {
        const el = $('ic-tilstand');
        el.textContent = T[tilstand] || T.ikkeTilkoblet;
        el.dataset.tilstand = tilstand;
        if (['utlogget', 'tilgang', 'stengt', 'fullt'].includes(tilstand)) {
            slippKnappen(true);
            koble.hidden = false;
            $('ic-start').hidden = false;
            skjulSkjerm();
        }
    }

    const volum = (k) => (valg.volum[k] === undefined ? 100 : Number(valg.volum[k])) / 100;

    // ---------- Kanallista ----------
    function oppdaterKanaler(nye) {
        const ider = new Set(nye.map((k) => k.id));
        const endret = nye.length !== kanaler.length || nye.some((k, i) => !kanaler[i] || kanaler[i].id !== k.id || kanaler[i].navn !== k.navn
            || !!kanaler[i].medlem !== !!k.medlem || !!kanaler[i].varsle !== !!k.varsle);
        kanaler = nye;
        for (const sett of [valg.lytt, valg.snakk]) for (const k of [...sett]) if (!ider.has(k)) sett.delete(k);
        // En kanal personen nettopp har fått: lytt på den (v1.92). En som forsvant, glemmes, så den lyttes på igjen om den kommer tilbake.
        const nyLytting = nye.filter((k) => !kjente.has(k.id));
        for (const k of nyLytting) valg.lytt.add(k.id);
        kjente.clear();
        for (const id of ider) kjente.add(id);
        if (nyLytting.length) forbindelse.sendJson({ type: 'lytt', kanaler: [...valg.lytt] });
        if (nyLytting.length || endret) lagre();
        if (endret) tegnKanaler();
    }

    function lagBryter(tekst, pa, vedEndring) {
        const label = document.createElement('label');
        label.className = 'intercom-bryter';
        const boks = document.createElement('input');
        boks.type = 'checkbox';
        boks.checked = pa;
        boks.addEventListener('change', () => vedEndring(boks.checked));
        label.append(boks, ' ', tekst);
        return { label, boks };
    }

    function tegnKanaler() {
        const liste = $('ic-kanaler');
        liste.textContent = '';
        for (const k of kanaler) {
            const li = document.createElement('li');
            li.className = 'intercom-kanal';
            li.dataset.kanal = k.id;

            const topp = document.createElement('div');
            topp.className = 'intercom-kanal-topp';
            const navn = document.createElement('span');
            navn.className = 'intercom-kanal-navn';
            navn.textContent = k.navn;
            const snakker = document.createElement('span');
            snakker.className = 'intercom-snakker';
            snakker.dataset.snakker = '';
            topp.append(navn, snakker);

            const rad = document.createElement('div');
            rad.className = 'intercom-kanal-valg';
            const lytt = lagBryter(T.lytt, valg.lytt.has(k.id), (pa) => {
                if (pa) valg.lytt.add(k.id); else valg.lytt.delete(k.id);
                li.classList.toggle('lytter', pa);
                forbindelse.sendJson({ type: 'lytt', kanaler: [...valg.lytt] });
                lagre();
            });
            lytt.boks.dataset.lytt = '';
            const snakk = lagBryter(T.snakk, valg.snakk.has(k.id), (pa) => {
                if (pa) valg.snakk.add(k.id); else valg.snakk.delete(k.id);
                li.classList.toggle('snakk-valgt', pa);
                forbindelse.sendJson({ type: 'snakk', kanaler: [...valg.snakk] });
                lagre();
                tegnKnapp();
            });
            snakk.boks.dataset.snakk = '';

            const volumLabel = document.createElement('label');
            volumLabel.className = 'intercom-volum';
            const glider = document.createElement('input');
            glider.type = 'range';
            glider.min = '0';
            glider.max = '150';
            glider.step = '5';
            glider.value = String(Math.round(volum(k.id) * 100));
            glider.dataset.volum = '';
            glider.addEventListener('input', () => {
                valg.volum[k.id] = Number(glider.value);
                lagre();
            });
            volumLabel.append(T.volum, ' ', glider);

            const kall = document.createElement('button');
            kall.type = 'button';
            kall.className = 'intercom-kall-knapp';
            kall.textContent = T.kall;
            kall.dataset.kall = '';
            kall.addEventListener('click', () => forbindelse.sendJson({ type: 'kall', kanal: k.id }));

            rad.append(lytt.label, snakk.label, volumLabel, kall);
            // Lagt til i kanalen (v1.83): varsel når noen snakker eller kaller der og du ikke er inne. Ditt eget valg.
            if (k.medlem) {
                const varsle = lagBryter(T.varsleMeg, !!k.varsle, (pa) => {
                    k.varsle = pa;
                    forbindelse.sendJson({ type: 'varsle', kanal: k.id, paa: pa });
                });
                varsle.label.classList.add('intercom-varsle');
                varsle.boks.dataset.varsle = '';
                rad.append(varsle.label);
            }

            const inne = document.createElement('p');
            inne.className = 'intercom-inne';
            inne.dataset.inne = '';

            li.append(topp, rad, inne);
            li.classList.toggle('lytter', valg.lytt.has(k.id));
            li.classList.toggle('snakk-valgt', valg.snakk.has(k.id));
            liste.append(li);
        }
        tegnStatus();
        tegnKnapp();
    }

    const navnPa = (p) => (p.base ? `${p.navn} (${T.kablet})` : p.navn);

    function tegnStatus() {
        for (const li of document.querySelectorAll('.intercom-kanal')) {
            const id = Number(li.dataset.kanal);
            const snakkere = personer.filter((p) => p.ptt && p.kilde !== meg && p.snakker.includes(id)).map(navnPa);
            const inne = personer.filter((p) => p.lytter.includes(id) || p.snakker.includes(id)).map(navnPa);
            const s = li.querySelector('[data-snakker]');
            s.textContent = snakkere.length ? `${T.snakker}: ${snakkere.join(', ')}` : '';
            li.classList.toggle('noen-snakker', snakkere.length > 0);
            li.querySelector('[data-inne]').textContent = inne.length ? `${T.inne}: ${inne.join(', ')}` : '';
        }
        // Over knappen: hvem som snakker på kanalene du lytter på (i live-visningen er kanallista ofte lukket).
        const hvem = [];
        for (const p of personer) {
            if (!p.ptt || p.kilde === meg) continue;
            const paa = kanaler.filter((k) => valg.lytt.has(k.id) && p.snakker.includes(k.id)).map((k) => k.navn);
            if (paa.length) hvem.push(`${navnPa(p)} (${paa.join(', ')})`);
        }
        // Direkte til deg (v1.83): bare du ser det.
        const tilDeg = personer.filter((p) => p.direkte && p.kilde !== meg).map((p) => T.snakkerTilDeg.replace(/\{navn\}/g, navnPa(p)));
        const deler = [...(hvem.length ? [`${T.snakker}: ${hvem.join(' · ')}`] : []), ...tilDeg];
        const el = $('ic-hvem');
        el.textContent = deler.join(' · ');
        el.hidden = !deler.length;
    }

    // ---------- Direkte (v1.83) ----------
    const personNavn = (id) => (C.personer.find((p) => p.id === id) || {}).navn || '';

    function tegnDirekte() {
        const boks = $('ic-direkte');
        if (!boks || !C.personer.length) return;
        const velg = $('ic-direkte-velg');
        // Hvem som er inne, står foran navnet (● = inne i intercomen nå).
        for (const o of velg.options) {
            if (!o.value) continue;
            const id = Number(o.value);
            o.textContent = (inneNa.has(id) ? '● ' : '') + personNavn(id);
        }
        boks.classList.toggle('aktiv', !!direkteTil);
        const status = $('ic-direkte-status');
        const kall = $('ic-direkte-kall');
        if (!direkteTil) {
            status.textContent = '';
            kall.hidden = true;
        } else {
            const navn = personNavn(direkteTil);
            status.textContent = (inneNa.has(direkteTil) ? T.erInne : T.ikkeInne).replace(/\{navn\}/g, navn);
            kall.hidden = false;
        }
        tegnKnapp();
    }

    function velgDirekte(id) {
        direkteTil = id || null;
        $('ic-direkte-velg').value = direkteTil ? String(direkteTil) : '';
        slippKnappen(true);
        forbindelse.sendJson({ type: 'direkte', til: direkteTil });
        tegnDirekte();
    }

    function byggDirekte() {
        const velg = $('ic-direkte-velg');
        if (!velg || !C.personer.length) return;
        for (const p of C.personer) {
            const o = document.createElement('option');
            o.value = String(p.id);
            o.textContent = p.navn;
            velg.append(o);
        }
        velg.addEventListener('change', () => velgDirekte(Number(velg.value) || null));
        $('ic-direkte-kall').addEventListener('click', () => {
            if (!direkteTil) return;
            forbindelse.sendJson({ type: 'kall', til: direkteTil });
            if (!inneNa.has(direkteTil)) $('ic-direkte-status').textContent = T.varselSendt.replace(/\{navn\}/g, personNavn(direkteTil));
        });
    }
    byggDirekte();

    // ---------- Knappen ----------
    function tegnKnapp() {
        const knapp = $('ic-ptt');
        knapp.setAttribute('aria-pressed', snakkerNa ? 'true' : 'false');
        knapp.classList.toggle('snakker', snakkerNa);
        knapp.classList.toggle('laast', laast);
        const tilNavn = direkteTil ? personNavn(direkteTil) : '';
        knapp.textContent = snakkerNa ? (laast ? T.laast : T.duSnakker) : mikStarter ? T.starterMikrofon
            : direkteTil ? T.holdDirekte.replace(/\{navn\}/g, tilNavn) : T.hold;
        const sperre = sperreGrunn();
        knapp.disabled = !!sperre && !snakkerNa;
        visHjelp(sperre || mikMelding);
    }

    /** Hvorfor knappen ikke kan brukes nå (en tekst), eller null. */
    function sperreGrunn() {
        if (direkteTil) return inneNa.has(direkteTil) ? null : T.ikkeInne.replace(/\{navn\}/g, personNavn(direkteTil));
        return valg.snakk.size === 0 ? T.velgKanal : null;
    }

    /** Teksten under knappen: hjelpen, eller en beskjed (`null` = hjelpen). En beskjed vises også i live-visningen, der hjelpen er skjult. */
    function visHjelp(beskjed) {
        const el = $('ic-ptt-hjelp');
        el.textContent = beskjed || el.dataset.hjelp;
        el.classList.toggle('viktig', !!beskjed);
    }

    /** Venter til opptaket har levert en ny ramme (true), eller til tiden er ute (false). */
    function kommerRammer(ms) {
        const start = rammerInn;
        const slutt = Date.now() + ms;
        return new Promise((ferdig) => {
            const t = setInterval(() => {
                if (rammerInn > start) { clearInterval(t); ferdig(true); }
                else if (Date.now() > slutt) { clearInterval(t); ferdig(false); }
            }, 20);
        });
    }

    function lukkMikrofon() {
        if (opptak) { opptak.stopp(); opptak = null; }
        if (mikStrom) { mikStrom.getTracks().forEach((s) => s.stop()); mikStrom = null; }
        if (mikCtx) { mikCtx.close().catch(() => {}); mikCtx = null; }
        opptakModus = '';
    }

    /**
     * Mikrofonen, første gang du snakker: 'ok', 'nei' (ikke tillatt) eller 'stille' (åpnet, men ingen lyd kom).
     *
     * Opptaket har sin egen lydmotor, laget ETTER at mikrofonen er åpnet (v1.84.1). På iPhone, særlig som app på
     * hjemskjermen, kan en motor som fantes fra før, stoppe eller gi stillhet når mikrofonen åpnes (lyden byttes til
     * «opptak og avspilling»). Kommer det ingen rammer, startes motoren igjen, og så prøves opptak uten lydtråd
     * (ScriptProcessor) før vi gir opp: AudioWorklet har hatt feil på iPhone.
     */
    /**
     * Lever mikrofonen ennå (v1.97.0)? Etter at telefonen har sovet eller en annen app har tatt mikrofonen, kan sporet
     * være avsluttet eller motoren lukket, mens `opptak` fortsatt finnes. Da sendte snakkeknappen ingenting til siden ble
     * lastet på nytt. Nå lukkes en død mikrofon, så den åpnes på nytt neste gang noen snakker.
     */
    function mikrofonenLever() {
        if (!opptak || !mikStrom) return false;
        const spor = mikStrom.getAudioTracks();
        return spor.length > 0 && spor.every((s) => s.readyState === 'live') && !!mikCtx && mikCtx.state !== 'closed';
    }

    async function apneMikrofon() {
        if (opptak && !mikrofonenLever()) lukkMikrofon();
        if (opptak) return 'ok';
        if (!mikStarter) {
            mikStarter = (async () => {
                try {
                    mikStrom = await navigator.mediaDevices.getUserMedia({
                        audio: { deviceId: valg.mik ? { exact: valg.mik } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
                    });
                } catch (e) {
                    // Den valgte mikrofonen kan være borte; prøv standarden før vi gir opp.
                    try {
                        mikStrom = valg.mik ? await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }) : null;
                    } catch (e2) { mikStrom = null; }
                }
                if (!mikStrom) return 'nei';
                try {
                    // Avspillingen kan ha stoppet da mikrofonen ble åpnet (iOS).
                    IntercomLyd.vekk(ctx);
                    mikCtx = await IntercomLyd.lagKontekst('');
                    await IntercomLyd.vekk(mikCtx);
                    const kilde = mikCtx.createMediaStreamSource(mikStrom);
                    const vedRamme = ({ ramme, niva }) => {
                        rammerInn++;
                        $('ic-mik-niva').value = Math.min(1, niva * 4);
                        if (snakkerNa) { rammerSendt++; forbindelse.sendLyd(0, ramme); }
                    };
                    opptak = IntercomLyd.lagOpptak(mikCtx, kilde, vedRamme);
                    opptakModus = 'aw';
                    if (!(await kommerRammer(1000))) {
                        await IntercomLyd.vekk(mikCtx);
                        if (!(await kommerRammer(800))) {
                            opptak.stopp();
                            opptak = IntercomLyd.lagOpptakSkript(mikCtx, kilde, vedRamme);
                            opptakModus = 'sp';
                            if (!(await kommerRammer(1200))) { lukkMikrofon(); return 'stille'; }
                        }
                    }
                } catch (e) {
                    lukkMikrofon();
                    return 'stille';
                }
                fyllEnheter();
                return 'ok';
            })();
            tegnKnapp();
        }
        const svar = await mikStarter;
        mikStarter = null;
        mikMelding = svar === 'ok' ? null : svar === 'nei' ? T.mikrofonNei : T.mikrofonStille;
        tegnKnapp();
        return svar;
    }

    async function startSnakk() {
        if (sperreGrunn() || snakkerNa) return;
        snakkerNa = true;
        tegnKnapp();
        if ((await apneMikrofon()) !== 'ok') {
            slippKnappen(true);
            return;
        }
        if (!snakkerNa) return; // sluppet mens mikrofonen startet
        forbindelse.sendJson({ type: 'ptt', paa: true });
        tegnKnapp();
    }

    function slippKnappen(ogLaas) {
        if (ogLaas) laast = false;
        if (!snakkerNa) { tegnKnapp(); return; }
        snakkerNa = false;
        forbindelse.sendJson({ type: 'ptt', paa: false });
        tegnKnapp();
    }

    function ned() {
        vekkLyden();
        if (laast) { slippKnappen(true); trykkStart = 0; return; }
        trykkStart = Date.now();
        startSnakk();
    }
    function opp() {
        if (!trykkStart) return;
        const kort = Date.now() - trykkStart < LAAS_MS;
        trykkStart = 0;
        if (kort && snakkerNa) { laast = true; tegnKnapp(); return; }
        slippKnappen(false);
    }

    const knapp = $('ic-ptt');
    $('ic-ptt-hjelp').dataset.hjelp = $('ic-ptt-hjelp').textContent;
    knapp.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        try { knapp.setPointerCapture(e.pointerId); } catch (feil) { /* gammel nettleser */ }
        ned();
    });
    knapp.addEventListener('pointerup', opp);
    knapp.addEventListener('pointercancel', () => { trykkStart = 0; slippKnappen(false); });
    knapp.addEventListener('contextmenu', (e) => e.preventDefault());
    // Tastaturet: Enter/mellomrom på selve knappen gir et klikk; det låser og slipper.
    knapp.addEventListener('click', (e) => {
        if (e.detail !== 0) return; // et ekte trykk er allerede tatt av pointer-hendelsene
        if (snakkerNa) slippKnappen(true);
        else { laast = true; startSnakk(); }
    });

    // Mellomrom: bare hold inne (ingen låsing), så et kort trykk på tastaturet aldri lar mikrofonen stå åpen.
    // Er knappen låst, slipper et trykk den.
    const iSkjema = (el) => el && (el.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'SUMMARY'].includes(el.tagName));
    let tastHoldt = false;
    document.addEventListener('keydown', (e) => {
        if (C.mellomrom === false || e.code !== 'Space' || e.repeat || !ctx || iSkjema(e.target)) return;
        e.preventDefault();
        if (laast) { slippKnappen(true); return; }
        tastHoldt = true;
        startSnakk();
    });
    document.addEventListener('keyup', (e) => {
        if (e.code !== 'Space' || !tastHoldt) return;
        e.preventDefault();
        tastHoldt = false;
        slippKnappen(false);
    });
    // En knapp som er holdt inne når vinduet mister fokus, ville ellers aldri bli sluppet.
    window.addEventListener('blur', () => { if (!laast) { trykkStart = 0; slippKnappen(false); } });

    // ---------- Kall ----------
    function visKall(m) {
        const li = m.direkte ? null : document.querySelector(`.intercom-kanal[data-kanal="${Number(m.kanal)}"]`);
        const kanal = kanaler.find((k) => k.id === m.kanal);
        const boks = $('ic-kall');
        if (m.direkte) {
            // Direkte kall (v1.83): «Svar» gjør knappen din til en direkte samtale med den som kalte.
            boks.textContent = T.vilSnakke.replace(/\{navn\}/g, m.navn || '') + ' ';
            const svar = document.createElement('button');
            svar.type = 'button';
            svar.className = 'intercom-kall-svar';
            svar.textContent = T.svar;
            svar.addEventListener('click', () => { velgDirekte(Number(m.userId)); boks.hidden = true; });
            boks.append(svar);
        } else {
            boks.textContent = T.kallFra.replace(/\{navn\}/g, m.navn || '').replace('{kanal}', kanal ? kanal.navn : '');
        }
        boks.hidden = false;
        if (li) li.classList.add('kalt');
        IntercomLyd.pip(ctx);
        if (navigator.vibrate) navigator.vibrate([150, 80, 150]);
        const nokkel = m.direkte ? 'direkte' : m.kanal;
        clearTimeout(kallTimere.get(nokkel));
        kallTimere.set(nokkel, setTimeout(() => {
            if (li) li.classList.remove('kalt');
            boks.hidden = true;
        }, m.direkte ? 10000 : 4000));
    }

    // ---------- Enhetene ----------
    async function fyllEnheter() {
        if (!navigator.mediaDevices.enumerateDevices) return;
        const enheter = await navigator.mediaDevices.enumerateDevices();
        const fyll = (select, type, merkelapp, valgt) => {
            const liste = enheter.filter((d) => d.kind === type && d.deviceId && d.deviceId !== 'default');
            while (select.options.length > 1) select.remove(1);
            liste.forEach((d, i) => {
                const o = document.createElement('option');
                o.value = d.deviceId;
                o.textContent = d.label || merkelapp.replace('{n}', i + 1);
                select.append(o);
            });
            select.value = liste.some((d) => d.deviceId === valgt) ? valgt : '';
        };
        fyll($('ic-mik'), 'audioinput', T.mikrofonNr, valg.mik);
        if (IntercomLyd.kanVelgeUtgang()) {
            $('ic-utgang-rad').hidden = false;
            fyll($('ic-utgang'), 'audiooutput', T.utgangNr, valg.utgang);
        }
    }

    $('ic-mik').addEventListener('change', async (e) => {
        valg.mik = e.target.value;
        lagre();
        // Neste gang du snakker, åpnes den nye.
        lukkMikrofon();
        if (snakkerNa) { slippKnappen(true); }
    });
    $('ic-utgang').addEventListener('change', async (e) => {
        valg.utgang = e.target.value;
        lagre();
        if (ctx && ctx.setSinkId) {
            try { await ctx.setSinkId(valg.utgang || ''); } catch (feil) { /* beholder den gamle */ }
        }
    });

    // ---------- Lyden som stopper (iOS), og lydstatusen ----------
    // iOS stopper lydmotorene når appen har vært i bakgrunnen, ved en telefonsamtale eller når lyden byttes, og noen ganger
    // starter de ikke igjen av seg selv (v1.84.1). Et trykk hvor som helst på siden starter dem.
    function vekkLyden() {
        IntercomLyd.vekk(ctx);
        IntercomLyd.vekk(mikCtx);
    }
    ['pointerdown', 'touchend', 'click', 'keydown'].forEach((h) => document.addEventListener(h, () => {
        if (ctx && !forbindelse.stoppet) vekkLyden();
    }, true));

    // Lydoppsett → Lydstatus: motorene (tilstand og rate), opptaket (aw = lydtråd, sp = reserven), mikrofonsporet, og
    // rammer per sekund fra mikrofonen, sendt og mottatt. Bare tekniske verdier, til feilsøking på en telefon.
    let forrigeTall = [0, 0, 0];
    setInterval(() => {
        const el = $('ic-lydstatus');
        if (!el || !ctx) return;
        const spor = mikStrom && mikStrom.getAudioTracks()[0];
        const tall = [rammerInn, rammerSendt, rammerMottatt];
        const per = tall.map((v, i) => v - forrigeTall[i]);
        forrigeTall = tall;
        el.textContent = [
            `${ctx.state} ${ctx.sampleRate}`,
            mikCtx ? `${mikCtx.state} ${mikCtx.sampleRate} ${opptakModus}` : '–',
            spor ? spor.readyState + (spor.muted ? ' muted' : '') : '–',
            `${per[0]} ↑${per[1]} ↓${per[2]}`,
        ].join(' · ');
    }, 1000);

    // ---------- Skjermen (v1.86) ----------
    // En telefon stopper lyden når skjermen låses eller appen går i bakgrunnen (iPhone alltid, og nettsider kan ikke
    // gjøre noe med det). Siden holder skjermen på der nettleseren lar den, og sier hva som gjelder.
    const TELEFON = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    const BORTE_MS = 5000;
    let skjultVed = null;
    let borteTimer = null;

    async function holdSkjermen() {
        if (!vaken || vaken.released) vaken = await IntercomLyd.holdVaken();
        const el = $('ic-skjerm');
        if (!el || !TELEFON || forbindelse.stoppet) return;
        el.textContent = vaken && !vaken.released ? T.skjermPa : T.skjermAv;
        el.hidden = false;
    }

    /** Ikke tilkoblet lenger: det som står om skjermen, gjelder ikke. Tåler en eldre side uten feltene. */
    function skjulSkjerm() {
        for (const id of ['ic-skjerm', 'ic-borte', 'ic-lokal']) {
            const el = $(id);
            if (el) el.hidden = true;
        }
    }

    /** Lyden var av mens siden var skjult: si det, så ingen tror de har fått med seg alt. Står i tjue sekunder. */
    function visBorte() {
        const el = $('ic-borte');
        if (!el) return;
        el.textContent = T.varBorte;
        el.hidden = false;
        clearTimeout(borteTimer);
        borteTimer = setTimeout(() => { el.hidden = true; }, 20000);
    }

    // ---------- Start og stopp ----------
    koble.addEventListener('click', async () => {
        if (!IntercomLyd.stottet()) {
            $('ic-stotte').hidden = false;
            return;
        }
        koble.disabled = true;
        try {
            if (!ctx) {
                ctx = await IntercomLyd.lagKontekst(valg.utgang);
                avspilling = IntercomLyd.lagAvspilling(ctx, (niva) => { $('ic-ut-niva').value = Math.min(1, niva); });
                avspilling.node.connect(ctx.destination);
            } else if (ctx.state === 'suspended') {
                await ctx.resume();
            }
        } catch (e) {
            koble.disabled = false;
            $('ic-stotte').hidden = false;
            return;
        }
        koble.disabled = false;
        $('ic-start').hidden = true;
        $('ic-kanaler').hidden = false;
        $('ic-knapper').hidden = false;
        $('ic-oppsett').hidden = false;
        if (C.personer.length) $('ic-direkte').hidden = false;
        // Fra et varsel (`?kanal=`): den kanalen lyttes det på.
        if (C.valgtKanal && kanaler.some((k) => k.id === C.valgtKanal) && !valg.lytt.has(C.valgtKanal)) {
            valg.lytt.add(C.valgtKanal);
            lagre();
        }
        tegnKanaler();
        fyllEnheter();
        forbindelse.start();
        await holdSkjermen();
    });

    $('ic-koble-fra').addEventListener('click', () => {
        slippKnappen(true);
        forbindelse.stopp();
        lukkMikrofon();
        if (avspilling) avspilling.nullstill();
        if (vaken) { vaken.release().catch(() => {}); vaken = null; }
        skjulSkjerm();
        personer = [];
        visTilstand('ikkeTilkoblet');
        $('ic-start').hidden = false;
        $('ic-kanaler').hidden = true;
        $('ic-knapper').hidden = true;
        $('ic-oppsett').hidden = true;
        $('ic-direkte').hidden = true;
        direkteTil = null;
        $('ic-direkte-velg').value = '';
        tegnDirekte();
    });

    document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState !== 'visible') {
            // Husk klokka i lydmotoren: står den stille mens siden er skjult, var lyden av (se under).
            skjultVed = ctx && !forbindelse.stoppet ? { vegg: Date.now(), lyd: ctx.currentTime } : null;
            return;
        }
        if (forbindelse.stoppet) return;
        // Lydmotorens klokke går bare mens den spiller. Gikk den mindre enn halve tiden siden var skjult, stoppet
        // telefonen lyden (låst skjerm, en annen app). På en PC går den videre i en fane i bakgrunnen, og ingenting vises.
        if (skjultVed && ctx) {
            const borte = Date.now() - skjultVed.vegg;
            const spilt = (ctx.currentTime - skjultVed.lyd) * 1000;
            if (borte > BORTE_MS && spilt < borte / 2) visBorte();
        }
        skjultVed = null;
        // En mikrofon som døde mens siden var skjult, åpnes på nytt neste gang noen snakker (v1.97.0).
        if (opptak && !mikrofonenLever() && !snakkerNa) lukkMikrofon();
        // Telefonen kan ha satt lyden på pause, og skjermlåsen slippes når siden skjules.
        vekkLyden();
        await holdSkjermen();
        forbindelse.kobleNa();
    });
})();
