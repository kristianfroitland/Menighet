/**
 * Kontrollrommet (v1.72): styringen som en app på PC eller Mac, med sceneklokka på skjerm 2, og som virker uten nett.
 * Se src/routes/kontrollrom.js.
 *
 * Det som vises, er en TILSTAND: punktet som går, når det startet, og varigheten på det. Hvert trykk regnes ut her og
 * sendes som «dette punktet, startet da» til /styring/synk. Uten nett lagres tilstanden på maskinen (localStorage)
 * og sendes når nettet er tilbake, med tiden trykket faktisk ble gjort. Styrte noen andre møtet i mellomtiden, sendes
 * den ikke, og serverens tilstand gjelder. Sceneklokka i et annet vindu på samme maskin får tilstanden over en
 * BroadcastChannel, så den følger med uten nett.
 *
 * Startsiden (lista over møter) bruker bare det nederste: service workeren, installeringen og merkingen av møtene
 * som er lagret på maskinen.
 */
(function () {
    'use strict';

    const PREFIKS = 'showflow-kontrollrom:';
    const PULS_MS = 2500;
    // Så lenge et møte ligger på maskinen etter dagen det var.
    const BEHOLD_DAGER = 2;

    function lesLager(nokkel) {
        try { return JSON.parse(localStorage.getItem(nokkel)); } catch (e) { return null; }
    }
    function skrivLager(nokkel, verdi) {
        try { localStorage.setItem(nokkel, JSON.stringify(verdi)); } catch (e) { /* fullt eller sperret: virker likevel, bare ikke etter omstart */ }
    }

    // Gamle møter ryddes bort, så maskinen ikke samler på planer.
    function ryddLager() {
        const grense = new Date(Date.now() - BEHOLD_DAGER * 86400000).toISOString().slice(0, 10);
        try {
            for (let i = localStorage.length - 1; i >= 0; i--) {
                const nokkel = localStorage.key(i);
                if (!nokkel || nokkel.indexOf(PREFIKS) !== 0) continue;
                const lagret = lesLager(nokkel);
                const dato = lagret && lagret.data && lagret.data.mote && lagret.data.mote.dato;
                if (!dato || dato < grense) localStorage.removeItem(nokkel);
            }
        } catch (e) { /* sperret lager */ }
    }

    // ---------- Felles for begge sidene: service worker og installering ----------

    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    ryddLager();

    const installer = document.getElementById('kr-installer');
    let installering = null;
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        installering = e;
        if (installer) installer.hidden = false;
    });
    window.addEventListener('appinstalled', () => { if (installer) installer.hidden = true; });
    if (installer) {
        installer.addEventListener('click', () => {
            if (!installering) return;
            installering.prompt();
            installering.userChoice.finally(() => { installering = null; installer.hidden = true; });
        });
    }

    if (!KR.moteId) {
        document.querySelectorAll('[data-mote-id]').forEach((lenke) => {
            if (lesLager(PREFIKS + KR.base + ':' + lenke.dataset.moteId)) lenke.querySelector('.kontrollrom-lagret-merke').hidden = false;
        });
        return;
    }

    // ---------- Kontrollrommet for ett møte ----------

    const NOKKEL = PREFIKS + KR.base + ':' + KR.moteId;
    const $ = (id) => document.getElementById(id);
    const el = {
        nett: $('kr-nett'), utkast: $('kr-utkast'), tom: $('kr-tom'), kontroll: $('kr-kontroll'),
        klokke: $('kr-klokke'), igjen: $('kr-igjen'), igjenEtikett: $('kr-igjen-etikett'), ferdig: $('kr-ferdig'),
        naaEtikett: $('kr-naa-etikett'), naaBolk: $('kr-naa-bolk'), naaTittel: $('kr-naa-tittel'), naaNeste: $('kr-naa-neste'), notat: $('kr-notat'),
        juster: $('kr-juster'), liste: $('kr-liste'), stopp: $('kr-stopp'), scene: $('kr-scene'), del: $('kr-del'), neste: $('kr-neste'),
        nytt: $('kr-nytt-skjema'), nyttTittel: $('kr-nytt-tittel'), nyttMin: $('kr-nytt-min'),
        endre: $('kr-endre'), endreSkjema: $('kr-endre-skjema'), endreNavn: $('kr-endre-navn'), endreSang: $('kr-endre-sang'),
        endreMin: $('kr-endre-min'), endreNotat: $('kr-endre-notat'),
        status: $('styring-status'), statusTekst: $('styring-status-tekst'), be: $('styring-be'),
        varsel: $('styring-varsel'), varselTekst: $('styring-varsel-tekst'),
    };

    const nesteTekst = el.neste.textContent;
    let data = null;          // det siste fra serveren (eller fra lageret): møtet, punktene, signatur og csrf
    let avvik = 0;            // serverens klokke minus maskinens
    let lokal = null;         // det som vises: { punktId, startet (ms, UTC), varigheter: { punktId: minutter } endret her }
    let ventende = false;     // `lokal` er ikke bekreftet av serveren
    let lagretTid = null;     // når `data` sist kom fra serveren
    let nett = true;
    let utlogget = false;
    let min = false;          // denne personen styrer
    let varUtenNett = false;  // så meldingen etterpå kan si om det som ble gjort imens, kom fram
    let sender = false;
    let versjon = 0;          // telles opp for hver endring her, så et gammelt svar ikke overskriver en nyere endring
    let forstePuls = true;
    let sistAktiv;            // så lista bare ruller når et nytt punkt går, ikke når noen ser lenger ned i den
    let fikkPuls = false;     // pulsen vet mer om hvem som styrer enn /data, så den går foran

    const naa = () => Date.now() + avvik;
    const toSiffer = (n) => String(n).padStart(2, '0');
    const hhmm = (ms) => { const d = new Date(ms); return toSiffer(d.getHours()) + ':' + toSiffer(d.getMinutes()); };
    const fraUtc = (s) => (s ? Date.parse(s.replace(' ', 'T') + 'Z') : null);
    const tilUtc = (ms) => (ms === null ? null : new Date(ms).toISOString().slice(0, 19).replace('T', ' '));
    const sett = (tekst, verdier) => Object.keys(verdier).reduce((t, k) => t.split('{' + k + '}').join(verdier[k]), tekst);

    function minSek(sekunder) {
        const abs = Math.abs(Math.round(sekunder));
        const timer = Math.floor(abs / 3600);
        const tekst = (timer > 0 ? timer + ':' + toSiffer(Math.floor((abs % 3600) / 60)) : Math.floor(abs / 60)) + ':' + toSiffer(abs % 60);
        return (sekunder < 0 ? '−' : '') + tekst;
    }

    const punkter = () => (data ? data.punkter : []);
    const indeks = () => (lokal ? punkter().findIndex((p) => p.id === lokal.punktId) : -1);
    // En bolk som fikk innhold mens den gikk (v1.104, `aktivBolk` fra serveren) står foran sitt første punkt: «Neste» går
    // dit, «Forrige» til punktet før. Indeksen til det første punktet, ellers -1. Samme regel i src/styringHandling.js.
    const forBolk = () => {
        const b = data && data.aktivBolk;
        if (!b || !lokal || lokal.punktId !== b.id || indeks() !== -1) return -1;
        return punkter().findIndex((p) => p.id === b.forsteId);
    };
    const bolkTekst = (b) => sett(TEKST.bolkPlass, { bolk: b.tittel, nr: b.nr, antall: b.antall });
    const kanStyre = () => !!data && punkter().length > 0 && (min || !nett || utlogget);

    function fraServer(d) {
        return { punktId: d.aktivtPunktId, startet: d.aktivtPunktId === null ? null : fraUtc(d.startet) };
    }

    function lagre() {
        skrivLager(NOKKEL, { data, avvik, lokal, ventende, lagret: lagretTid });
    }

    // ---------- Tegning ----------

    function tegn() {
        if (!data) return;
        // Kjøreplanen som utkast (v1.82). Et møte lagret før 1.82 har ikke feltet: da er den publisert.
        if (el.utkast) el.utkast.hidden = data.planPublisert !== false;
        el.tom.hidden = punkter().length > 0;
        if (punkter().length === 0) el.tom.textContent = TEKST.ingenPunkter;
        el.kontroll.hidden = punkter().length === 0;

        const p = punkter();
        const i = indeks();
        const f = forBolk();
        const aktivt = i === -1 ? null : p[i];
        el.naaEtikett.textContent = aktivt ? sett(TEKST.naaPunkt, { i: i + 1, n: p.length }) : f !== -1 ? '' : TEKST.ikkeStartet;
        el.naaTittel.textContent = aktivt ? aktivt.tittel : f !== -1 ? data.aktivBolk.tittel : TEKST.trykkNeste;
        el.naaBolk.hidden = !(aktivt && aktivt.bolk);
        el.naaBolk.textContent = aktivt && aktivt.bolk ? bolkTekst(aktivt.bolk) : '';
        const etterOvelsen = data.videre && data.videre.punkter[0];
        // På det siste punktet i øvelsen starter «Neste» møtet, og knappen sier det (v1.75).
        const startMote = !!(aktivt && !p[i + 1] && etterOvelsen);
        el.neste.textContent = startMote
            ? (data.mote && data.mote.tittel ? sett(TEKST.startMote, { tittel: data.mote.tittel }) : TEKST.startMoteUten)
            : nesteTekst;
        el.naaNeste.textContent = aktivt
            ? (p[i + 1] ? sett(TEKST.neste, { tittel: p[i + 1].tittel }) : etterOvelsen ? sett(TEKST.nesteMotet, { tittel: etterOvelsen.tittel }) : TEKST.sistePunkt)
            : f !== -1 ? sett(TEKST.neste, { tittel: p[f].tittel }) : '';
        el.notat.textContent = aktivt ? aktivt.notat : '';
        el.notat.hidden = !(aktivt && aktivt.notat);
        el.juster.hidden = !aktivt;
        el.stopp.hidden = !aktivt && f === -1;

        el.liste.textContent = '';
        const ferdigFor = i !== -1 ? i : f;
        let forrigeBolk = null;
        p.forEach((punkt, n) => {
            // Bolken som overskrift over punktene i den (v1.104). Ikke en knapp: bolken kjøres gjennom punktene.
            const bolkId = punkt.bolk ? punkt.bolk.id : null;
            if (bolkId !== null && bolkId !== forrigeBolk) {
                const overskrift = document.createElement('li');
                overskrift.className = 'styring-bolk';
                overskrift.textContent = punkt.bolk.tittel;
                el.liste.appendChild(overskrift);
            }
            forrigeBolk = bolkId;
            const li = document.createElement('li');
            const knapp = document.createElement('button');
            knapp.type = 'button';
            knapp.className = 'styring-punkt' + (n === i ? ' aktiv' : '') + (ferdigFor !== -1 && n < ferdigFor ? ' ferdig' : '');
            if (n === i) knapp.setAttribute('aria-current', 'step');
            const del = (klasse, tekst) => {
                const span = document.createElement('span');
                span.className = klasse;
                span.textContent = tekst;
                knapp.appendChild(span);
            };
            del('styring-punkt-nr', String(n + 1));
            del('styring-punkt-type', punkt.type);
            del('styring-punkt-tittel', punkt.tittel);
            if (data.tider) del('styring-punkt-klokke', data.tider.starter[n]);
            if (punkt.varighetMin) del('styring-punkt-tid', sett(TEKST.minutter, { n: punkt.varighetMin }));
            knapp.addEventListener('click', () => { knapp.blur(); handling('sett', punkt.id); });
            li.appendChild(knapp);
            // «Endre» (v1.79): tittel, varighet og notat, med nett.
            const endre = document.createElement('button');
            endre.type = 'button';
            endre.className = 'kontrollrom-endre-knapp';
            endre.textContent = '✎';
            endre.setAttribute('aria-label', TEKST.endre + ': ' + punkt.tittel);
            endre.title = TEKST.endre;
            endre.dataset.redigering = '1';
            endre.addEventListener('click', () => apneEndre(punkt));
            li.appendChild(endre);
            el.liste.appendChild(li);
        });
        const aktivRad = el.liste.querySelector('.aktiv');
        if (aktivRad && sistAktiv !== lokal.punktId) aktivRad.scrollIntoView({ block: 'nearest' });
        sistAktiv = lokal.punktId;

        oppdaterKontroll();
        tikk();
    }

    function tikk() {
        const tid = naa();
        el.klokke.textContent = hhmm(tid) + ':' + toSiffer(new Date(tid).getSeconds());
        if (!data) return;
        const p = punkter();
        const i = indeks();
        if (i === -1 || !lokal.startet) {
            el.igjenEtikett.textContent = TEKST.tidIgjen;
            el.igjen.textContent = '–';
            el.igjen.classList.remove('over-tid');
            el.ferdig.textContent = data.tider ? data.tider.slutt : '–';
            return;
        }
        const varighet = p[i].varighetMin;
        if (!varighet) {
            el.igjenEtikett.textContent = TEKST.brukt;
            el.igjen.textContent = minSek((tid - lokal.startet) / 1000);
            el.igjen.classList.remove('over-tid');
            return;
        }
        const sekunder = (lokal.startet + varighet * 60000 - tid) / 1000;
        el.igjenEtikett.textContent = TEKST.tidIgjen;
        el.igjen.textContent = minSek(sekunder);
        el.igjen.classList.toggle('over-tid', sekunder < 0);
        const etter = p.slice(i + 1).reduce((sum, punkt) => sum + (punkt.varighetMin || 0), 0);
        el.ferdig.textContent = hhmm(tid + (Math.max(0, sekunder) + etter * 60) * 1000);
    }

    // Endringer i punktene går rett til serveren: bare med nett, for den som styrer, og ikke midt i en sending.
    const kanEndre = () => !!data && min && nett && !utlogget && !sender;

    function oppdaterKontroll() {
        el.kontroll.disabled = !kanStyre();
        const endreAv = !kanEndre();
        document.querySelectorAll('[data-redigering]').forEach((k) => { k.disabled = endreAv; });
        if (el.nytt) el.nytt.querySelector('button[type=submit]').disabled = endreAv;
        // Møtet eller øvelsen (v1.75): bare med nett og for den som styrer, for den andre lista hentes fra serveren.
        if (!el.del) return;
        el.del.hidden = !(data && data.harOvelse);
        el.del.querySelectorAll('button[data-del]').forEach((knapp) => {
            knapp.setAttribute('aria-pressed', String(!!data && (data.del || 'mote') === knapp.dataset.del));
            knapp.disabled = !(min && nett && !utlogget) || sender;
        });
    }

    async function byttDel(del) {
        if (!data || (data.del || 'mote') === del || !min || !nett || utlogget || sender) return;
        if (lokal && lokal.punktId !== null && !window.confirm(TEKST.delBekreft)) return;
        sender = true;
        oppdaterKontroll();
        try {
            const r = await post('synk', { del, punktId: '', startet: '' });
            if (r.status === 409) {
                forkast(r.json.styring);
            } else if (r.ok) {
                ventende = false;
                versjon++;
                lokal = fraServer(r.json);
                mottaData(r.json);
                visStyring(r.json.styring);
            } else {
                await hentData();
            }
        } catch (feil) {
            if (!(feil instanceof Utlogget)) settNett(false);
        } finally {
            sender = false;
            oppdaterKontroll();
        }
    }
    if (el.del) el.del.querySelectorAll('button[data-del]').forEach((knapp) => knapp.addEventListener('click', () => byttDel(knapp.dataset.del)));

    let meldingTimer = null;
    let melding = '';
    function visMelding(tekst) {
        melding = tekst;
        clearTimeout(meldingTimer);
        meldingTimer = setTimeout(() => { melding = ''; tegnNett(); }, 8000);
        tegnNett();
    }

    function tegnNett() {
        el.nett.textContent = '';
        let tekst = melding;
        if (!nett) tekst = TEKST.utenNett + (lagretTid ? ' ' + sett(TEKST.lagret, { tid: hhmm(lagretTid) }) : '');
        else if (utlogget) tekst = TEKST.utlogget;
        el.nett.hidden = !tekst;
        el.nett.classList.toggle('feil', !nett || utlogget);
        el.nett.appendChild(document.createTextNode(tekst));
        if (nett && utlogget) {
            const lenke = document.createElement('a');
            lenke.href = KR.loggInnUrl;
            lenke.target = '_blank';
            lenke.rel = 'noopener';
            lenke.textContent = TEKST.loggInn;
            el.nett.appendChild(document.createTextNode(' '));
            el.nett.appendChild(lenke);
        }
    }

    function settNett(paa) {
        if (nett === paa) return;
        nett = paa;
        // Bare det som ble gjort uten nett, gir en melding etterpå.
        if (!paa) varUtenNett = true;
        else if (!ventende) varUtenNett = false;
        tegnNett();
        oppdaterKontroll();
        kringkast();
    }

    function settUtlogget(ja) {
        if (utlogget === ja) return;
        utlogget = ja;
        tegnNett();
        oppdaterKontroll();
    }

    // ---------- Hvem som styrer (samme som på styringssiden) ----------

    function visStyring(d) {
        if (!d) return;
        // Fra /data (bare lesing): bare om noen andre styrer, og bare før den første pulsen har svart.
        if (d.status === undefined && fikkPuls) return;
        min = !!d.min;
        oppdaterKontroll();
        if (d.status === undefined) {
            el.status.hidden = d.min;
            el.statusTekst.textContent = d.min ? '' : sett(TEKST.annen, { navn: d.styrer || '' });
            el.be.hidden = true;
            return;
        }
        fikkPuls = true;
        const f = d.foresporsel;
        el.varsel.hidden = !f;
        if (f) {
            if (el.varsel.dataset.navn !== f.navn && navigator.vibrate) navigator.vibrate([200, 100, 200]);
            el.varsel.dataset.navn = f.navn;
            el.varselTekst.textContent = sett(TEKST.foresporsel, { navn: f.navn, s: f.sekunder });
        } else {
            delete el.varsel.dataset.navn;
        }
        el.status.hidden = d.min;
        el.be.hidden = !(d.status === 'avslatt' || (d.status === 'annen' && !d.onsker));
        if (d.status === 'venter') el.statusTekst.textContent = sett(TEKST.venter, { navn: d.styrer, s: d.sekunder });
        else if (d.status === 'avslatt') el.statusTekst.textContent = sett(TEKST.avslatt, { navn: d.styrer });
        else if (d.status === 'annen') el.statusTekst.textContent = d.onsker ? sett(TEKST.venterAnnen, { navn: d.styrer, annen: d.onsker }) : sett(TEKST.annen, { navn: d.styrer });
    }

    // ---------- Serveren ----------

    function Utlogget() {}

    // Sendt til innloggingen (økten er borte): ikke det samme som uten nett. Maskinen styrer videre, men kan ikke sende.
    async function lesSvar(svar) {
        const type = svar.headers.get('content-type') || '';
        if (svar.redirected || (svar.ok && type.indexOf('json') === -1)) {
            settUtlogget(true);
            throw new Utlogget();
        }
        if (svar.status >= 500) throw new Error('server');
        let json = null;
        try { json = await svar.json(); } catch (e) { json = null; }
        settUtlogget(false);
        return { ok: svar.ok, status: svar.status, json: json || {} };
    }

    async function post(sti, felter) {
        const svar = await fetch(KR.rot + '/' + sti, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: new URLSearchParams(Object.assign({ csrf: data ? data.csrf : '' }, felter)),
            credentials: 'same-origin',
        });
        return lesSvar(svar);
    }

    function mottaData(d) {
        data = d;
        avvik = d.serverNaa - Date.now();
        lagretTid = Date.now();
        if (!ventende) lokal = fraServer(d);
        lagre();
        tegn();
        tegnBeskjed();
        kringkast();
    }

    async function hentData() {
        try {
            const r = await lesSvar(await fetch(KR.rot + '/data', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } }));
            if (!r.ok) return;
            settNett(true);
            mottaData(r.json);
            visStyring(r.json.styring);
        } catch (feil) {
            if (!(feil instanceof Utlogget)) settNett(false);
        }
    }

    // Det som er gjort her, kom ikke fram: noen andre styrer. Serverens tilstand gjelder.
    function forkast(styring) {
        const hadde = ventende;
        ventende = false;
        if (hadde && varUtenNett) visMelding(sett(TEKST.ikkeSendt, { navn: (styring && styring.styrer) || '' }));
        varUtenNett = false;
        visStyring(styring);
        hentData();
    }

    async function send() {
        if (sender || !ventende || !nett || utlogget) return;
        sender = true;
        const v = versjon;
        const felter = { punktId: lokal.punktId === null ? '' : lokal.punktId, startet: lokal.startet === null ? '' : Math.round(lokal.startet) };
        // Lista punktet hører til, så tilstanden er hel også om noen har byttet et annet sted imens (v1.75).
        if (data && data.del) felter.del = data.del;
        if (lokal.varigheter && Object.keys(lokal.varigheter).length) felter.varigheter = JSON.stringify(lokal.varigheter);
        try {
            const r = await post('synk', felter);
            if (r.status === 409) {
                forkast(r.json.styring);
            } else if (r.status === 403) {
                // Ny økt, så nytt CSRF-token. Prøves igjen ved neste puls.
                await hentData();
            } else if (r.status === 400 || r.status === 404) {
                // Punktet finnes ikke lenger (slettet et annet sted): serverens tilstand gjelder.
                ventende = false;
                await hentData();
            } else if (r.ok && versjon === v) {
                ventende = false;
                if (varUtenNett) visMelding(TEKST.sendt);
                varUtenNett = false;
                mottaData(r.json);
                visStyring(r.json.styring);
            }
        } catch (feil) {
            if (!(feil instanceof Utlogget)) settNett(false);
        } finally {
            sender = false;
            if (ventende && versjon !== v && nett) send();
        }
    }

    async function puls() {
        try {
            const r = await post('puls', forstePuls ? { be: 'auto' } : {});
            if (!r.ok) {
                if (r.status === 403) await hentData();
                return;
            }
            forstePuls = false;
            settNett(true);
            visStyring(r.json);
            if (beskjedVentende) sendBeskjed();
            if (ventende) {
                if (r.json.min) send();
                else forkast(r.json);
            } else if (!data || (r.json.signatur && r.json.signatur !== data.signatur)) {
                await hentData();
            }
        } catch (feil) {
            if (!(feil instanceof Utlogget)) settNett(false);
        }
    }

    // ---------- Trykkene ----------

    function endret() {
        ventende = true;
        versjon++;
        lagre();
        tegn();
        kringkast();
        send();
    }

    function handling(hva, punktId) {
        if (!kanStyre()) return;
        const p = punkter();
        const i = indeks();
        let ny = lokal.punktId;
        if (hva === 'neste' && i === p.length - 1 && data.videre && data.videre.punkter.length) {
            // Etter det siste punktet i øvelsen: rett over til møtet, med det første punktet i gang (v1.75). Lista for
            // møtet kom med fra serveren, så det virker uten nett; `del` sendes med tilstanden.
            const v = data.videre;
            data = Object.assign({}, data, { del: v.del, start: v.start, punkter: v.punkter, tider: v.tider, videre: null });
            lokal = { punktId: v.punkter[0].id, startet: naa(), varigheter: lokal.varigheter };
            endret();
            return;
        }
        const f = forBolk();
        if (hva === 'neste') ny = f !== -1 ? p[f].id : i === -1 ? p[0].id : (i < p.length - 1 ? p[i + 1].id : ny);
        else if (hva === 'forrige') ny = f > 0 ? p[f - 1].id : i > 0 ? p[i - 1].id : ny;
        else if (hva === 'sett') ny = punktId;
        else if (hva === 'stopp') ny = null;
        // Neste på siste punkt og forrige på første gjør ingenting (klokka startes ikke på nytt). Et trykk på punktet
        // som går, starter det på nytt, som i styringen.
        if (ny === lokal.punktId && hva !== 'sett') return;
        lokal = { punktId: ny, startet: ny === null ? null : naa(), varigheter: lokal.varigheter };
        endret();
    }

    function juster(endring) {
        if (!kanStyre()) return;
        const punkt = punkter()[indeks()];
        if (!punkt) return;
        // Som i styringen: endrer varigheten på punktet som går, aldri under ett minutt.
        const ny = (punkt.varighetMin || 0) + endring;
        if (ny < 1 || ny > 1440) return;
        punkt.varighetMin = ny;
        // Alle endringene huskes til serveren har dem, også når et nytt punkt startes før de er sendt.
        lokal = { punktId: lokal.punktId, startet: lokal.startet, varigheter: Object.assign({}, lokal.varigheter, { [punkt.id]: ny }) };
        endret();
    }

    $('kr-neste').addEventListener('click', () => handling('neste'));
    $('kr-forrige').addEventListener('click', () => handling('forrige'));
    el.stopp.addEventListener('click', () => handling('stopp'));
    el.juster.querySelectorAll('[data-endring]').forEach((knapp) => knapp.addEventListener('click', () => juster(Number(knapp.dataset.endring))));
    el.be.addEventListener('click', () => post('puls', { be: 'ja' }).then((r) => visStyring(r.json)).catch(() => {}));
    $('styring-varsel-ja').addEventListener('click', () => post('svar', { svar: 'ja' }).then((r) => visStyring(r.json)).catch(() => {}));
    $('styring-varsel-nei').addEventListener('click', () => post('svar', { svar: 'nei' }).then((r) => visStyring(r.json)).catch(() => {}));

    // Tastene: piltastene, mellomrom og Page Up/Down, som en fjernkontroll for presentasjoner sender.
    // ---------- Endre og legge til punkter (v1.79) ----------

    let endrer = null;
    function apneEndre(punkt) {
        if (!kanEndre()) { visMelding(TEKST.endreUtenNett); return; }
        endrer = punkt;
        el.endreNavn.value = punkt.tittel;
        el.endreNavn.disabled = !!punkt.sang;
        el.endreSang.hidden = !punkt.sang;
        el.endreMin.value = punkt.varighetMin || '';
        el.endreNotat.value = punkt.notat || '';
        el.endre.showModal();
        (punkt.sang ? el.endreMin : el.endreNavn).focus();
    }

    async function sendEndring(sti, felter) {
        if (!kanEndre()) { visMelding(TEKST.endreUtenNett); return false; }
        sender = true;
        oppdaterKontroll();
        try {
            const r = await post(sti, felter);
            if (r.status === 409) { forkast(r.json.styring); return false; }
            if (r.status === 403) { await hentData(); return false; }
            if (!r.ok) { await hentData(); return false; }
            mottaData(r.json);
            visStyring(r.json.styring);
            return true;
        } catch (feil) {
            if (!(feil instanceof Utlogget)) settNett(false);
            return false;
        } finally {
            sender = false;
            oppdaterKontroll();
        }
    }

    el.endreSkjema.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!endrer) return;
        const ok = await sendEndring('punkt', {
            punktId: endrer.id, tittel: el.endreNavn.value.trim(), varighetMin: el.endreMin.value, punktNotat: el.endreNotat.value.trim(),
        });
        if (ok) { el.endre.close(); endrer = null; }
    });
    $('kr-endre-avbryt').addEventListener('click', () => { el.endre.close(); endrer = null; });

    el.nytt.addEventListener('submit', async (e) => {
        e.preventDefault();
        const tittel = el.nyttTittel.value.trim();
        if (!tittel) return;
        if (await sendEndring('nytt-punkt', { tittel, varighetMin: el.nyttMin.value })) {
            el.nyttTittel.value = '';
            el.nyttMin.value = '';
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
        // Ikke mens «Endre» er åpent: mellomrom på en knapp der skal trykke knappen, ikke gå til neste punkt.
        if (el.endre.open) return;
        if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) return;
        if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
            e.preventDefault();
            handling('neste');
        } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
            e.preventDefault();
            handling('forrige');
        }
    });

    // ---------- Beskjed til sceneklokka (v1.97) ----------
    // Alle i kontrollrommet kan sende, også når en annen styrer (ruta sjekker ikke hvem som styrer). Sceneklokka på DENNE
    // maskinen får beskjeden med én gang over kanalen, også uten nett; de andre når serveren har den. Uten nett sendes den
    // når pulsen kommer gjennom igjen. Stilen (størrelse, farge, plassering) huskes på maskinen.
    const b = {
        panel: $('kr-beskjed'), skjema: $('kr-beskjed-skjema'), tekst: $('kr-beskjed-tekst'), fjern: $('kr-beskjed-fjern'),
        status: $('kr-beskjed-status'), aktiv: $('kr-beskjed-aktiv'),
    };
    // Ikke med PREFIKS: ryddLager sletter alt med det som ikke er et møte.
    const STIL_NOKKEL = 'showflow-beskjedstil';
    const STIL_STANDARD = { storrelse: 'stor', farge: 'gul', plassering: 'nede' };
    let beskjedVentende = null;   // { beskjed } som ikke er hos serveren ennå (beskjed null = fjern den)
    let beskjedSender = false;

    const gjeldendeBeskjed = () => (beskjedVentende ? beskjedVentende.beskjed : (data && data.sceneBeskjed) || null);
    const valgt = (navn) => {
        const r = b.skjema.querySelector('input[name="' + navn + '"]:checked');
        return r ? r.value : STIL_STANDARD[navn];
    };
    function settValg(stil) {
        Object.keys(STIL_STANDARD).forEach((navn) => {
            const r = b.skjema.querySelector('input[name="' + navn + '"][value="' + (stil && stil[navn]) + '"]')
                || b.skjema.querySelector('input[name="' + navn + '"][value="' + STIL_STANDARD[navn] + '"]');
            if (r) r.checked = true;
        });
    }
    function tegnBeskjed(melding) {
        b.aktiv.hidden = !gjeldendeBeskjed();
        if (melding !== undefined) b.status.textContent = melding;
    }

    async function sendBeskjed() {
        if (!beskjedVentende || beskjedSender || !nett || utlogget) return;
        beskjedSender = true;
        const onsket = beskjedVentende;
        const bj = onsket.beskjed;
        try {
            const r = await post('beskjed', bj ? { tekst: bj.tekst, storrelse: bj.storrelse, farge: bj.farge, plassering: bj.plassering, id: bj.id } : { tekst: '' });
            if (beskjedVentende === onsket) beskjedVentende = null;
            if (r.ok) {
                if (data) {
                    data.sceneBeskjed = r.json.sceneBeskjed || null;
                    lagre();
                }
                tegnBeskjed(bj ? TEKST.beskjedSendt : TEKST.beskjedFjernet);
            } else {
                tegnBeskjed(TEKST.beskjedFeil);
            }
        } catch (feil) {
            if (!(feil instanceof Utlogget)) settNett(false);
            tegnBeskjed(TEKST.beskjedLokal);
        } finally {
            beskjedSender = false;
            kringkast();
        }
    }

    function nyBeskjed(beskjed) {
        beskjedVentende = { beskjed };
        kringkast();
        if (nett) sendBeskjed();
        else tegnBeskjed(TEKST.beskjedLokal);
    }

    b.skjema.addEventListener('submit', (e) => {
        e.preventDefault();
        const tekst = b.tekst.value.trim().slice(0, 200);
        if (!tekst) {
            b.tekst.focus();
            return;
        }
        const stil = { storrelse: valgt('storrelse'), farge: valgt('farge'), plassering: valgt('plassering') };
        skrivLager(STIL_NOKKEL, stil);
        nyBeskjed(Object.assign({ tekst, id: 'k' + Date.now().toString(36) }, stil));
    });
    b.fjern.addEventListener('click', () => nyBeskjed(null));
    // Åpnes panelet, står beskjeden som vises nå i feltet, ellers stilen som ble brukt sist på maskinen.
    b.panel.addEventListener('toggle', () => {
        if (!b.panel.open) return;
        const g = gjeldendeBeskjed();
        if (g) b.tekst.value = g.tekst;
        settValg(g || lesLager(STIL_NOKKEL) || STIL_STANDARD);
        tegnBeskjed(g ? undefined : TEKST.beskjedIngen);
    });
    settValg(lesLager(STIL_NOKKEL) || STIL_STANDARD);

    // ---------- Sceneklokka ----------

    const kanal = 'BroadcastChannel' in window ? new BroadcastChannel('showflow-mote-' + KR.moteId) : null;

    function kringkast() {
        if (!kanal || !data || !lokal) return;
        const p = punkter();
        const i = indeks();
        const f = forBolk();
        // Bolken over punktet (v1.104), og en bolk som går selv (den fikk innhold mens den gikk).
        const aktivt = i !== -1 ? { tittel: p[i].tittel, varighetMin: p[i].varighetMin || null, startetAt: tilUtc(lokal.startet), bolk: p[i].bolk || null }
            : f !== -1 ? { tittel: data.aktivBolk.tittel, varighetMin: null, startetAt: tilUtc(lokal.startet), bolk: null } : null;
        // Etter det siste punktet i øvelsen kommer møtet (v1.75).
        const neste = f !== -1 ? p[f] : i === -1 ? (p[0] || null) : (p[i + 1] || (data.videre && data.videre.punkter[0]) || null);
        // `lokal`: noe herfra er ikke hos serveren, så sceneklokka skal bruke dette og ikke det den får over nettet.
        // `beskjedLokal` (v1.97): beskjeden herfra er ikke hos serveren ennå, så sceneklokka skal vise denne.
        kanal.postMessage({
            type: 'kontrollrom', lokal: ventende || !nett, avvik, aktivt, neste: neste ? { tittel: neste.tittel } : null,
            del: data.del || 'mote', start: data.start || null, beskjed: gjeldendeBeskjed(), beskjedLokal: !!beskjedVentende,
        });
    }
    if (kanal) kanal.addEventListener('message', (e) => { if (e.data && e.data.type === 'scene-klar') kringkast(); });

    // På skjerm 2 der nettleseren lar oss vite om den (Chrome og Edge spør om lov første gang). Ellers et vanlig vindu
    // som dras dit. Fullskjerm må trykkes i selve vinduet: nettleseren tillater det bare fra et trykk der.
    let sceneVindu = null;
    el.scene.addEventListener('click', async () => {
        let mal = 'popup,width=960,height=540';
        if ('getScreenDetails' in window) {
            try {
                const skjermer = await window.getScreenDetails();
                const annen = skjermer.screens.find((s) => s !== skjermer.currentScreen);
                if (annen) mal = 'popup,left=' + annen.availLeft + ',top=' + annen.availTop + ',width=' + annen.availWidth + ',height=' + annen.availHeight;
            } catch (e) { /* nei til tillatelsen: vanlig vindu */ }
        }
        sceneVindu = window.open(KR.sceneUrl, 'showflow-scene-' + KR.moteId, mal);
        if (!sceneVindu) visMelding(TEKST.sceneBlokkert);
    });

    // ---------- Skjermen ----------

    function holdVaken() {
        if ('wakeLock' in navigator && document.visibilityState === 'visible') navigator.wakeLock.request('screen').catch(() => {});
    }
    document.addEventListener('visibilitychange', holdVaken);
    holdVaken();

    // ---------- Oppstart ----------

    // Det som ligger på maskinen, vises med én gang, så appen kan åpnes og brukes uten nett.
    const lagret = lesLager(NOKKEL);
    if (lagret && lagret.data && lagret.data.ok) {
        data = lagret.data;
        avvik = typeof lagret.avvik === 'number' ? lagret.avvik : 0;
        lagretTid = lagret.lagret || null;
        ventende = !!lagret.ventende;
        varUtenNett = ventende;
        lokal = lagret.lokal || fraServer(data);
        tegn();
    }

    setInterval(tikk, 500);
    setInterval(kringkast, 2000);
    setInterval(puls, PULS_MS);
    hentData().then(() => {
        if (!data) el.tom.textContent = TEKST.ikkeLagret;
        puls();
    });
})();
