/**
 * Intercom (v1.81): basestasjonen. En PC med lydkort kobler kanalene i appen til et kablet intercomanlegg.
 *
 * Hver port er én kanal: det som kommer inn på én inngang på lydkortet, sendes til appen (når det er lyd over
 * terskelen, så anlegget ikke sender sus hele tiden), og det som snakkes i appen på kanalen, spilles ut på én utgang.
 *
 * Ekko: på et kablet anlegg hører den som snakker, ofte seg selv igjen (utgangen lekker inn på inngangen). «Demp
 * mens appen snakker» stenger porten mens det spilles noe fra appen, så ingen får sin egen stemme tilbake. Med et
 * godt 4-trådsgrensesnitt kan den slås av, så begge veier går samtidig.
 *
 * Velge utgang krever Chrome eller Edge (AudioContext.setSinkId). Valgene huskes på maskinen.
 *
 * Fra 1.86 kan oppsettet også lagres på organisasjonen med et navn og hentes på en annen maskin. Nettleserens id for et
 * lydkort gjelder bare den nettleseren, så hver port husker også kortets NAVN, og kortet letes opp på navnet når id-en
 * ikke finnes (`avstem`). Et kort som ikke finnes, står som «ikke funnet» til det kobles til eller et annet velges.
 */
(function () {
    'use strict';
    const C = window.INTERCOM_BASE;
    const T = C.tekst;
    const $ = (id) => document.getElementById(id);
    const tilgangKnapp = $('bs-tilgang');
    if (!tilgangKnapp) return; // ingen kanaler

    const HOLD_MS = 500;      // porten står åpen så lenge etter siste lyd over terskelen
    const DEMP_MS = 300;      // og stenges så lenge etter siste lyd fra appen
    const FORLOP = 2;         // rammer (40 ms) som sendes med når porten åpner, så første stavelse ikke kuttes

    // ---------- Valgene ----------
    const standardPort = () => ({ kanal: 0, inn: '', innNavn: '', innKanal: 1, ut: '', utNavn: '', utKanal: 1, send: true, motta: true, terskel: -45, forsterkning: 100, volum: 100, demp: true });
    function les() {
        try { return JSON.parse(localStorage.getItem(C.lagring) || 'null'); } catch (e) { return null; }
    }
    function lagre() {
        try { localStorage.setItem(C.lagring, JSON.stringify({ porter: oppsett, navn: oppsettNavn })); } catch (e) { /* privat vindu */ }
    }
    const lagret = les();
    // Har denne nettleseren et oppsett fra før? Hvis ikke, hentes organisasjonens (når den har nøyaktig ett).
    const harLokalt = !!(lagret && Array.isArray(lagret.porter) && lagret.porter.length);
    let oppsett = harLokalt
        ? lagret.porter.slice(0, C.maksPorter).map((p) => Object.assign(standardPort(), p))
        : [Object.assign(standardPort(), { kanal: C.kanaler[0].id })];
    // Oppsettene på organisasjonen (v1.86), og navnet på det som sist ble hentet eller lagret her.
    let baser = Array.isArray(C.baser) ? C.baser : [];
    let oppsettNavn = lagret && typeof lagret.navn === 'string' ? lagret.navn : '';
    const MANGLER = '?'; // verdien i nedtrekkslista for et lydkort som ikke finnes på maskinen

    let kanaler = C.kanaler;
    let enheter = [];
    let personer = [];
    let kjorer = false;
    let vaken = null;
    // Det som lever mens basestasjonen kjører: én per port (eller null), og kontekstene/strømmene.
    let porter = [];
    let kontekster = [];
    let strommer = [];

    const forbindelse = new IntercomForbindelse({
        tokenUrl: C.tokenUrl,
        vedTilstand(tilstand) {
            const el = $('bs-tilstand');
            el.textContent = T[tilstand] || T.ikkeTilkoblet;
            el.dataset.tilstand = tilstand;
            if (['utlogget', 'tilgang', 'stengt', 'fullt'].includes(tilstand)) stopp(true);
        },
        vedApen() {
            sendPorter();
            porter.forEach((p, i) => { if (p) p.ptt = false; });
        },
        vedMelding(m) {
            if (m.type !== 'status') return;
            personer = Array.isArray(m.personer) ? m.personer : [];
            if (Array.isArray(m.kanaler)) {
                const ider = new Set(m.kanaler.map((k) => k.id));
                const borte = oppsett.some((p) => p.kanal && !ider.has(p.kanal));
                const endret = borte || m.kanaler.length !== kanaler.length || m.kanaler.some((k, i) => !kanaler[i] || kanaler[i].id !== k.id || kanaler[i].navn !== k.navn);
                kanaler = m.kanaler;
                if (borte) {
                    oppsett.forEach((p) => { if (p.kanal && !ider.has(p.kanal)) p.kanal = 0; });
                    lagre();
                }
                if (endret) tegnPorter();
            }
            tegnInne();
        },
        vedLyd({ kilde, kanaler: paa, ramme }) {
            const naa = performance.now();
            let forste = true;
            porter.forEach((p, i) => {
                if (!p || !oppsett[i].motta || !paa.includes(oppsett[i].kanal)) return;
                p.sistMottatt = naa;
                p.avspilling.spill(kilde, forste ? ramme : ramme.slice(), 1);
                forste = false;
            });
        },
    });

    function sendPorter() {
        forbindelse.sendJson({
            type: 'porter',
            porter: oppsett.map((p, i) => (porter[i] ? { kanal: p.kanal, send: p.send, motta: p.motta } : { kanal: 0 })),
        });
    }

    // ---------- Skjemaet ----------
    function felt(etikett, kontroll) {
        const label = document.createElement('label');
        label.className = 'intercom-felt';
        const span = document.createElement('span');
        span.textContent = etikett;
        label.append(span, kontroll);
        return label;
    }
    function velger(valg, verdi, vedEndring) {
        const s = document.createElement('select');
        for (const [v, tekst] of valg) {
            const o = document.createElement('option');
            o.value = String(v);
            o.textContent = tekst;
            s.append(o);
        }
        s.value = String(verdi);
        if (s.value !== String(verdi)) s.selectedIndex = 0;
        s.addEventListener('change', () => vedEndring(s.value));
        return s;
    }
    function boks(pa, vedEndring) {
        const b = document.createElement('input');
        b.type = 'checkbox';
        b.checked = pa;
        b.addEventListener('change', () => vedEndring(b.checked));
        return b;
    }
    function glider(min, maks, steg, verdi, vedEndring) {
        const g = document.createElement('input');
        g.type = 'range';
        g.min = String(min);
        g.max = String(maks);
        g.step = String(steg);
        g.value = String(verdi);
        g.addEventListener('input', () => vedEndring(Number(g.value)));
        return g;
    }
    function maaler() {
        const m = document.createElement('meter');
        m.min = 0;
        m.max = 1;
        m.value = 0;
        return m;
    }

    const enhetValg = (type, merkelapp) => [['', T.standard]].concat(
        enheter.filter((d) => d.kind === type && d.deviceId && d.deviceId !== 'default')
            .map((d, i) => [d.deviceId, d.label || merkelapp.replace('{n}', i + 1)])
    );
    const kanalNr = () => Array.from({ length: 8 }, (_, i) => [i + 1, String(i + 1)]);

    function tegnPorter() {
        const rot = $('bs-porter');
        rot.textContent = '';
        oppsett.forEach((p, i) => {
            const fs = document.createElement('fieldset');
            fs.className = 'intercom-port';
            fs.dataset.port = i;
            const legend = document.createElement('legend');
            legend.textContent = T.port.replace('{n}', i + 1);
            fs.append(legend);

            const endre = (felt) => (v) => { p[felt] = v; lagre(); };
            const brukteAndre = new Set(oppsett.filter((_, j) => j !== i).map((q) => q.kanal));
            const kanalValg = [[0, T.ikkeIBruk]].concat(kanaler.map((k) => [k.id, brukteAndre.has(k.id) ? `${k.navn} (${T.sammeKanal})` : k.navn]));
            const kanalVelger = velger(kanalValg, p.kanal, (v) => {
                const ny = Number(v);
                // To porter på samme kanal gir lyden tilbake til anlegget: den andre porten slipper kanalen.
                oppsett.forEach((q, j) => { if (j !== i && q.kanal === ny) q.kanal = 0; });
                p.kanal = ny;
                lagre();
                tegnPorter();
            });

            const rad1 = document.createElement('div');
            rad1.className = 'intercom-port-rad';
            rad1.append(felt(T.kanal, kanalVelger));

            const rad2 = document.createElement('div');
            rad2.className = 'intercom-port-rad';
            // Lydkortet: id-en og navnet lagres sammen. Et kort som ikke finnes her, står nederst som «ikke funnet».
            const enhetVelger = (hva, type, merkelapp) => {
                const borte = manglerEnhet(p, hva);
                const liste = enhetValg(type, merkelapp);
                if (borte) liste.push([MANGLER, `${p[hva + 'Navn']} – ${T.ikkeFunnet}`]);
                const s = velger(liste, borte ? MANGLER : p[hva], (v) => {
                    if (v === MANGLER) return;
                    const enhet = enheter.find((d) => d.kind === type && d.deviceId === v);
                    p[hva] = v;
                    p[hva + 'Navn'] = v && enhet ? enhet.label || '' : '';
                    lagre();
                    if (borte) { tegnPorter(); visMelding(''); }
                });
                s.dataset.enhet = hva;
                if (borte) s.dataset.mangler = '';
                return s;
            };
            rad2.append(
                felt(T.inngang, enhetVelger('inn', 'audioinput', T.mikrofonNr)),
                felt(T.kanalPaKortet, velger(kanalNr(), p.innKanal, (v) => { p.innKanal = Number(v); lagre(); })),
            );
            const rad3 = document.createElement('div');
            rad3.className = 'intercom-port-rad';
            if (IntercomLyd.kanVelgeUtgang()) rad3.append(felt(T.utgang, enhetVelger('ut', 'audiooutput', T.utgangNr)));
            rad3.append(felt(T.kanalPaKortet, velger(kanalNr(), p.utKanal, (v) => { p.utKanal = Number(v); lagre(); })));

            const rad4 = document.createElement('div');
            rad4.className = 'intercom-port-rad';
            const terskelTekst = document.createElement('output');
            terskelTekst.textContent = `${p.terskel} dB`;
            const terskel = glider(-80, -10, 1, p.terskel, (v) => { p.terskel = v; terskelTekst.textContent = `${v} dB`; lagre(); });
            const terskelFelt = felt(T.terskel, terskel);
            terskelFelt.append(terskelTekst);
            rad4.append(
                terskelFelt,
                felt(T.forsterkning, glider(0, 400, 10, p.forsterkning, (v) => {
                    p.forsterkning = v;
                    lagre();
                    if (porter[i]) porter[i].opptak.forsterkning(v / 100);
                })),
                felt(T.volum, glider(0, 150, 5, p.volum, (v) => {
                    p.volum = v;
                    lagre();
                    if (porter[i]) porter[i].volum.gain.value = v / 100;
                })),
            );

            const rad5 = document.createElement('div');
            rad5.className = 'intercom-port-rad intercom-port-bokser';
            // Send og spill av kan endres mens basestasjonen kjører; serveren får beskjed med én gang.
            const endreRetning = (felt) => (v) => { p[felt] = v; lagre(); if (kjorer) sendPorter(); };
            rad5.append(
                felt(T.send, boks(p.send, endreRetning('send'))),
                felt(T.motta, boks(p.motta, endreRetning('motta'))),
                felt(T.demp, boks(p.demp, endre('demp'))),
            );

            const status = document.createElement('div');
            status.className = 'intercom-port-status';
            const inn = maaler();
            inn.dataset.inn = '';
            const ut = maaler();
            ut.dataset.ut = '';
            const tilstand = document.createElement('span');
            tilstand.className = 'intercom-port-tilstand';
            tilstand.dataset.tilstand = '';
            status.append(felt(T.lydInn, inn), felt(T.lydUt, ut), tilstand);

            const inne = document.createElement('p');
            inne.className = 'intercom-inne';
            inne.dataset.inne = '';

            const fjern = document.createElement('button');
            fjern.type = 'button';
            fjern.className = 'knapp liten sekundaer';
            fjern.textContent = T.fjern;
            fjern.hidden = oppsett.length < 2 || kjorer;
            // Kanal og enheter ligger fast mens den kjører (lyden er koblet opp etter dem); stopp for å endre.
            if (kjorer) for (const r of [rad1, rad2, rad3]) r.querySelectorAll('select').forEach((s) => { s.disabled = true; });
            fjern.addEventListener('click', () => {
                oppsett.splice(i, 1);
                lagre();
                tegnPorter();
            });

            fs.append(rad1, rad2, rad3, rad4, rad5, status, inne, fjern);
            rot.append(fs);
        });
        $('bs-ny-port').hidden = oppsett.length >= C.maksPorter || kjorer;
        document.querySelectorAll('#bs-lagrede-liste [data-hent]').forEach((k) => { k.disabled = kjorer; });
        tegnInne();
    }

    function tegnInne() {
        document.querySelectorAll('.intercom-port').forEach((fs) => {
            const p = oppsett[Number(fs.dataset.port)];
            const el = fs.querySelector('[data-inne]');
            if (!el) return;
            const navn = personer.filter((q) => !q.base && p && p.kanal && (q.lytter.includes(p.kanal) || q.snakker.includes(p.kanal))).map((q) => q.navn);
            el.textContent = navn.length ? `${T.inne}: ${navn.join(', ')}` : '';
        });
    }

    function portElement(i, hva) {
        const fs = document.querySelector(`.intercom-port[data-port="${i}"]`);
        return fs && fs.querySelector(`[data-${hva}]`);
    }

    // ---------- Lydkortene mot dem som finnes på maskinen ----------
    const enhetFelt = () => (IntercomLyd.kanVelgeUtgang() ? [['inn', 'audioinput'], ['ut', 'audiooutput']] : [['inn', 'audioinput']]);

    /** Porten peker på et lydkort (navnet) som ikke finnes på maskinen nå. */
    function manglerEnhet(p, hva) {
        return !p[hva] && !!p[hva + 'Navn'] && (hva === 'inn' || IntercomLyd.kanVelgeUtgang());
    }

    /**
     * Lydkortene i oppsettet mot dem maskinen har nå (etter at siden har fått navnene). Finnes id-en, huskes navnet.
     * Finnes den ikke (oppsettet er hentet fra organisasjonen, nettleseren er tømt, eller kortet er koblet fra), letes
     * kortet opp på navnet. Ellers står navnet igjen uten id: «ikke funnet». Gir numrene på portene i bruk som mangler et kort.
     */
    function avstem() {
        for (const p of oppsett) {
            for (const [hva, type] of enhetFelt()) {
                const finnes = enheter.filter((d) => d.kind === type && d.deviceId && d.deviceId !== 'default');
                const medId = p[hva] && finnes.find((d) => d.deviceId === p[hva]);
                if (medId) {
                    if (medId.label) p[hva + 'Navn'] = medId.label;
                    continue;
                }
                const medNavn = p[hva + 'Navn'] && finnes.find((d) => d.label === p[hva + 'Navn']);
                if (medNavn) {
                    p[hva] = medNavn.deviceId;
                } else if (p[hva]) {
                    // En id uten navn er fra før 1.86: vi vet bare at et kort var valgt.
                    if (!p[hva + 'Navn']) p[hva + 'Navn'] = T.ukjentLydkort;
                    p[hva] = '';
                }
            }
        }
        return oppsett.map((p, i) => [p, i + 1]).filter(([p]) => p.kanal && (manglerEnhet(p, 'inn') || manglerEnhet(p, 'ut'))).map(([, n]) => n);
    }

    /** Beskjeden over knappene (et lydkort som mangler). Tom tekst skjuler den. */
    function visMelding(tekst) {
        const el = $('bs-melding');
        el.textContent = tekst || '';
        el.hidden = !tekst;
    }

    function meldMangler(porter) {
        visMelding(porter.length ? T.enhetMangler.replace('{porter}', porter.join(', ')) : '');
        return porter.length > 0;
    }

    // ---------- Oppsett lagret på organisasjonen (v1.86) ----------
    function lagreMelding(tekst) {
        $('bs-lagre-melding').textContent = tekst || '';
    }

    function tegnBaser() {
        const liste = $('bs-lagrede-liste');
        liste.textContent = '';
        for (const b of baser) {
            const li = document.createElement('li');
            li.dataset.base = b.id;
            const navn = document.createElement('span');
            navn.className = 'intercom-lagrede-navn';
            navn.textContent = b.navn;
            const hent = document.createElement('button');
            hent.type = 'button';
            hent.className = 'knapp liten';
            hent.textContent = T.hent;
            hent.dataset.hent = '';
            // Kanal og lydkort ligger fast mens basestasjonen kjører: stopp for å hente et annet oppsett.
            hent.disabled = kjorer;
            hent.addEventListener('click', () => brukBase(b));
            const slett = document.createElement('button');
            slett.type = 'button';
            slett.className = 'knapp liten sekundaer';
            slett.textContent = T.slett;
            slett.dataset.slett = '';
            slett.addEventListener('click', () => slettBase(b));
            li.append(navn, hent, slett);
            liste.append(li);
        }
        $('bs-lagrede').hidden = !baser.length || $('bs-porter').hidden;
    }

    /** Tar i bruk et lagret oppsett på denne maskinen. */
    function brukBase(b) {
        if (kjorer) return;
        oppsett = b.porter.slice(0, C.maksPorter).map((p) => Object.assign(standardPort(), p));
        oppsettNavn = b.navn;
        $('bs-navn').value = oppsettNavn;
        const mangler = avstem();
        lagre();
        tegnPorter();
        meldMangler(mangler);
        lagreMelding(T.hentet.replace('{navn}', b.navn));
    }

    async function sendOppsett(url, data) {
        try {
            const svar = await fetch(url, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify(Object.assign({ csrf: C.csrf }, data)),
            });
            const ut = await svar.json();
            if (ut && Array.isArray(ut.baser)) baser = ut.baser;
            return ut || { ok: false };
        } catch (e) {
            return { ok: false };
        }
    }

    $('bs-lagre').addEventListener('click', async () => {
        const navn = $('bs-navn').value.replace(/\s+/g, ' ').trim();
        if (!navn) { lagreMelding(T.navnMangler); $('bs-navn').focus(); return; }
        $('bs-lagre').disabled = true;
        const svar = await sendOppsett(C.oppsettUrl, { navn, porter: oppsett });
        $('bs-lagre').disabled = false;
        if (svar.ok) {
            oppsettNavn = navn;
            lagre();
            tegnBaser();
        }
        lagreMelding(svar.ok ? T.lagret.replace('{navn}', navn) : svar.feil === 'fullt' ? T.fullt : svar.feil === 'navn' ? T.navnMangler : T.lagreFeil);
    });

    async function slettBase(b) {
        if (!confirm(T.slettBekreft.replace('{navn}', b.navn))) return;
        const svar = await sendOppsett(`${C.oppsettUrl}/${b.id}/slett`, {});
        tegnBaser();
        lagreMelding(svar.ok ? T.slettet.replace('{navn}', b.navn) : T.lagreFeil);
    }

    // ---------- Lyden ----------
    async function hentEnheter() {
        enheter = navigator.mediaDevices.enumerateDevices ? await navigator.mediaDevices.enumerateDevices() : [];
    }

    tilgangKnapp.addEventListener('click', async () => {
        if (!IntercomLyd.stottet()) { $('bs-stotte').hidden = false; return; }
        tilgangKnapp.disabled = true;
        try {
            // Navnene på enhetene vises først når siden har fått lov til å bruke en mikrofon.
            const s = await navigator.mediaDevices.getUserMedia({ audio: true });
            s.getTracks().forEach((spor) => spor.stop());
        } catch (e) {
            $('bs-stotte').textContent = T.lydkortNei;
            $('bs-stotte').hidden = false;
            tilgangKnapp.disabled = false;
            return;
        }
        await hentEnheter();
        tilgangKnapp.closest('section').hidden = true;
        $('bs-porter').hidden = false;
        $('bs-knapper').hidden = false;
        $('bs-lagre-del').hidden = false;
        $('bs-navn').value = oppsettNavn;
        // En maskin uten eget oppsett (ny PC, eller nettleseren er tømt) henter organisasjonens når det bare er ett.
        if (!harLokalt && baser.length === 1) {
            brukBase(baser[0]);
        } else {
            const mangler = avstem();
            lagre();
            tegnPorter();
            meldMangler(mangler);
            if (!harLokalt && baser.length > 1) lagreMelding(T.velgLagret);
        }
        tegnBaser();
    });

    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
        navigator.mediaDevices.addEventListener('devicechange', async () => {
            if (kjorer || $('bs-porter').hidden) return;
            await hentEnheter();
            // Et kort som ble koblet til, finnes igjen på navnet; et som ble koblet fra, står som «ikke funnet».
            const mangler = avstem();
            lagre();
            tegnPorter();
            meldMangler(mangler);
        });
    }

    $('bs-ny-port').addEventListener('click', () => {
        if (oppsett.length >= C.maksPorter) return;
        const brukt = new Set(oppsett.map((p) => p.kanal));
        const ledig = kanaler.find((k) => !brukt.has(k.id));
        oppsett.push(Object.assign(standardPort(), { kanal: ledig ? ledig.id : 0, innKanal: oppsett.length + 1, utKanal: oppsett.length + 1 }));
        lagre();
        tegnPorter();
    });

    function vedRamme(i, { ramme, niva }) {
        const p = porter[i];
        const valg = oppsett[i];
        if (!p) return;
        const naa = performance.now();
        const db = 20 * Math.log10(niva + 1e-9);
        const dempet = valg.demp && naa - p.sistMottatt < DEMP_MS;
        if (db > valg.terskel) p.aapenTil = naa + HOLD_MS;
        const aktiv = valg.send && !dempet && naa < p.aapenTil;
        if (aktiv && !p.ptt) {
            p.ptt = true;
            forbindelse.sendJson({ type: 'ptt', port: i, paa: true });
            for (const gammel of p.forlop) forbindelse.sendLyd(i, gammel);
            p.forlop = [];
        } else if (!aktiv && p.ptt) {
            p.ptt = false;
            forbindelse.sendJson({ type: 'ptt', port: i, paa: false });
        }
        if (aktiv) forbindelse.sendLyd(i, ramme);
        else {
            p.forlop.push(ramme);
            if (p.forlop.length > FORLOP) p.forlop.shift();
        }
        const inn = portElement(i, 'inn');
        if (inn) inn.value = Math.min(1, niva * 4);
        const tilstand = portElement(i, 'tilstand');
        if (tilstand) {
            const tekst = aktiv ? T.sender : dempet ? T.dempet : T.stille;
            if (tilstand.textContent !== tekst) {
                tilstand.textContent = tekst;
                tilstand.dataset.tilstand = aktiv ? 'sender' : dempet ? 'dempet' : 'stille';
            }
        }
    }

    async function start() {
        if (kjorer) return;
        const brukte = oppsett.map((p, i) => [p, i]).filter(([p]) => p.kanal);
        if (!brukte.length) return;
        // Et lydkort som ikke finnes: start ikke på standardkortet i stedet, det ville sendt lyden et annet sted.
        if (meldMangler(avstem())) { tegnPorter(); return; }
        $('bs-start').disabled = true;
        try {
            // Opptaket i én kontekst; avspillingen i én per utgang (setSinkId gjelder hele konteksten).
            const innCtx = await IntercomLyd.lagKontekst('');
            kontekster.push(innCtx);
            const innganger = new Map(); // enhet -> { splitter, kanaler }
            for (const [p] of brukte) {
                if (innganger.has(p.inn)) continue;
                const strom = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        deviceId: p.inn ? { exact: p.inn } : undefined,
                        channelCount: { ideal: 8 },
                        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
                    },
                });
                strommer.push(strom);
                const antall = (strom.getAudioTracks()[0].getSettings().channelCount) || 2;
                const kilde = innCtx.createMediaStreamSource(strom);
                const splitter = innCtx.createChannelSplitter(Math.max(antall, 1));
                kilde.connect(splitter);
                innganger.set(p.inn, { splitter, kanaler: antall });
            }
            const utganger = new Map(); // enhet -> { ctx, merger, kanaler }
            for (const [p] of brukte) {
                if (utganger.has(p.ut)) continue;
                const ctx = await IntercomLyd.lagKontekst(p.ut);
                kontekster.push(ctx);
                const antall = Math.max(1, ctx.destination.maxChannelCount || 2);
                ctx.destination.channelCount = antall;
                ctx.destination.channelCountMode = 'explicit';
                ctx.destination.channelInterpretation = 'discrete';
                const merger = ctx.createChannelMerger(antall);
                merger.connect(ctx.destination);
                utganger.set(p.ut, { ctx, merger, kanaler: antall });
            }
            porter = oppsett.map(() => null);
            const advarsler = [];
            for (const [p, i] of brukte) {
                const inn = innganger.get(p.inn);
                const ut = utganger.get(p.ut);
                if (p.innKanal > inn.kanaler || p.utKanal > ut.kanaler) advarsler.push(i + 1);
                const port = { ptt: false, aapenTil: 0, sistMottatt: -1e9, forlop: [] };
                port.opptak = IntercomLyd.lagOpptak(innCtx, inn.splitter, (d) => vedRamme(i, d), Math.min(p.innKanal, inn.kanaler) - 1);
                port.opptak.forsterkning(p.forsterkning / 100);
                port.avspilling = IntercomLyd.lagAvspilling(ut.ctx, (niva) => {
                    const m = portElement(i, 'ut');
                    if (m) m.value = Math.min(1, niva);
                });
                port.volum = ut.ctx.createGain();
                port.volum.gain.value = p.volum / 100;
                port.avspilling.node.connect(port.volum).connect(ut.merger, 0, Math.min(p.utKanal, ut.kanaler) - 1);
                porter[i] = port;
            }
            kjorer = true;
            tegnPorter();
            if (advarsler.length) {
                const el = $('bs-stotte');
                el.textContent = T.forFaKanaler.replace('{porter}', advarsler.join(', '));
                el.hidden = false;
                el.closest('section').hidden = false;
                tilgangKnapp.hidden = true;
            }
            $('bs-start').hidden = true;
            $('bs-stopp').hidden = false;
            forbindelse.start();
            vaken = await IntercomLyd.holdVaken();
        } catch (e) {
            stopp(true);
            const el = $('bs-stotte');
            el.textContent = T.lydkortNei;
            el.hidden = false;
            el.closest('section').hidden = false;
            tilgangKnapp.hidden = true;
        } finally {
            $('bs-start').disabled = false;
        }
    }

    function stopp(utenTilstand) {
        forbindelse.stopp();
        porter.forEach((p) => { if (p) p.opptak.stopp(); });
        porter = [];
        strommer.forEach((s) => s.getTracks().forEach((spor) => spor.stop()));
        strommer = [];
        kontekster.forEach((c) => c.close().catch(() => {}));
        kontekster = [];
        if (vaken) { vaken.release().catch(() => {}); vaken = null; }
        kjorer = false;
        $('bs-start').hidden = false;
        $('bs-stopp').hidden = true;
        if (!utenTilstand) {
            $('bs-tilstand').textContent = T.ikkeTilkoblet;
            $('bs-tilstand').dataset.tilstand = 'ikkeTilkoblet';
        }
        tegnPorter();
    }

    $('bs-start').addEventListener('click', start);
    $('bs-stopp').addEventListener('click', () => stopp(false));

    window.addEventListener('beforeunload', (e) => {
        if (!kjorer) return;
        e.preventDefault();
        e.returnValue = T.lukkAdvarsel;
        return T.lukkAdvarsel;
    });
    document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState !== 'visible' || !kjorer) return;
        if (!vaken || vaken.released) vaken = await IntercomLyd.holdVaken();
        forbindelse.kobleNa();
    });
})();
