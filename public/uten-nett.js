/**
 * Notater i kjøreplanen uten nett (v1.107). Lastes på sidene i organisasjonen (views/partials/head.ejs) og i skallet
 * (views/utenNett.ejs); hva det gjør, står i `data-modus` på skript-taggen. Se src/routes/utenNett.js.
 *
 *  - `aktiv` (innlogget i organisasjonen, modulen Kjøreplan på): registrerer service workeren, henter møtene til
 *    personen (`/uten-nett/data`) og lagrer dem i localStorage, og legger skallet (`/uten-nett`) og filene det bruker i
 *    lageret `uten-nett-1`. På møtesiden står «Klar uten nett» når alt dette er gjort. Sender notatene som venter.
 *  - `rydd` (en side i organisasjonen uten innlogget person, som innloggingen etter «Logg ut»): sletter alt som er lagret
 *    for uten nett, unntatt notater som ikke er sendt ennå (de sendes neste gang samme person logger inn).
 *  - `skall`: tegner møtet eller lista over lagrede møter fra lagringen, med tekstfelt for notatene. Service workeren
 *    sender en side i organisasjonen hit når nettet er borte. Svarer serveren igjen, sendes notatene og den ekte siden lastes.
 *
 * Lagringen (P = 'showflow-uten-nett:' + base + ':'): `P+'sist'` = personens id, `P+id+':moter'` = svaret fra
 * /uten-nett/data med `hentetMs` (enhetens klokke), `P+id+':apnet'` = møter åpnet på møtesiden (høyst 10, nyeste først),
 * `P+id+':ko'` = notatene som venter ([{ moteId, punktId|null, fra, tekst, skrevet }], ett per notat, med den FØRSTE
 * `fra`), `P+id+':ikkeLagret'` = notater serveren ikke tok imot (punktet er borte, for lang tekst), og `P+id+':skall'` =
 * { ms, versjon } for skallet i lageret. Det lagrede møtet har serverens tekst; det som venter, legges oppå når skallet tegnes.
 *
 * Ingen tekst her: alt som vises, kommer fra `data-tekster` (skallet, møtesiden) eller `data-tekst` (møtesiden).
 */
(function () {
    'use strict';

    const skript = document.currentScript;
    if (!skript) return;
    const modus = skript.getAttribute('data-modus');
    const base = skript.getAttribute('data-base') || '';
    const P = 'showflow-uten-nett:' + base + ':';
    const LAGER = 'uten-nett-1';
    const HENT_HVER_MS = 5 * 60 * 1000;
    const SKALL_HVER_MS = 6 * 60 * 60 * 1000;
    const SEND_HVER_MS = 15 * 1000;
    const LAGRE_ETTER_MS = 400;
    const LAST_PA_NYTT_MS = 30 * 1000;
    const MAKS_APNET = 10;

    function les(navn) {
        try {
            const v = localStorage.getItem(P + navn);
            return v == null ? null : JSON.parse(v);
        } catch (e) {
            return null;
        }
    }
    function skriv(navn, verdi) {
        try {
            localStorage.setItem(P + navn, JSON.stringify(verdi));
            return true;
        } catch (e) {
            return false;
        }
    }
    /** En liste: tom fjerner nøkkelen, så «Logg ut» ikke tror at noe venter. */
    function skrivListe(navn, liste) {
        if (liste.length) return skriv(navn, liste);
        try { localStorage.removeItem(P + navn); } catch (e) { /* lagringen er stengt */ }
        return true;
    }

    /** Notater som ikke er sendt, slettes aldri her (designet, punkt 7). */
    function venter(nokkel) {
        if (!/:(ko|ikkeLagret)$/.test(nokkel)) return false;
        try {
            const v = JSON.parse(localStorage.getItem(nokkel));
            return Array.isArray(v) && v.length > 0;
        } catch (e) {
            return false;
        }
    }

    /**
     * Sletter alt med prefikset, unntatt notater som venter og (med `behold`) det som hører til den personen. Med `alle`
     * gjelder det alle organisasjonene på enheten («Logg ut» logger ut av alle).
     */
    function rydd(behold, alle) {
        const prefiks = alle ? 'showflow-uten-nett:' : P;
        let nokler = [];
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const n = localStorage.key(i);
                if (n && n.indexOf(prefiks) === 0) nokler.push(n);
            }
        } catch (e) {
            return;
        }
        if (behold) nokler = nokler.filter((n) => n !== P + 'sist' && n.indexOf(P + behold + ':') !== 0);
        for (const n of nokler) {
            if (!venter(n)) {
                try { localStorage.removeItem(n); } catch (e) { /* lagringen er stengt: ingenting å rydde */ }
            }
        }
    }

    function sprak() {
        const kode = (document.documentElement.lang || 'nb').slice(0, 2);
        return kode === 'en' ? 'en-GB' : kode === 'nb' || kode === 'no' ? 'nb-NO' : kode;
    }
    /** Når noe ble hentet: «lørdag 13. des. 18:40». */
    function tidspunkt(iso) {
        const d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        try {
            return d.toLocaleString(sprak(), { weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        } catch (e) {
            return d.toLocaleString();
        }
    }
    /** Et møtes dato (ÅÅÅÅ-MM-DD), uten at tidssonen flytter den. */
    function dato(tekst) {
        const d = new Date(String(tekst || '').slice(0, 10) + 'T12:00:00Z');
        if (isNaN(d.getTime())) return String(tekst || '');
        try {
            return d.toLocaleDateString(sprak(), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
        } catch (e) {
            return String(tekst).slice(0, 10);
        }
    }

    function el(tag, egenskaper, ...barn) {
        const e = document.createElement(tag);
        for (const [n, v] of Object.entries(egenskaper || {})) {
            if (v == null || v === false) continue;
            if (n === 'tekst') e.textContent = v;
            else e.setAttribute(n, v === true ? '' : v);
        }
        for (const b of barn) if (b) e.appendChild(b);
        return e;
    }
    function tekster(e) {
        try { return JSON.parse((e && e.getAttribute('data-tekster')) || '{}'); } catch (feil) { return {}; }
    }

    // --------------------------------------------------------------- henting
    /**
     * Møtene fra serveren. Gir 'ok' (lagret), 'annen' (serveren svarte, men for en annen person: ingenting lagres),
     * 'logginn' (ikke JSON: innloggingen er ute, eller et nett som sender et annet sted) eller 'nett'.
     */
    let henter = null;
    function hentData(id) {
        if (henter) return henter;
        const apnet = id ? les(id + ':apnet') || [] : [];
        henter = (async () => {
            let svar;
            try {
                svar = await fetch(base + '/uten-nett/data?apnet=' + encodeURIComponent(apnet.join(',')), {
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json' },
                });
            } catch (e) {
                return 'nett';
            }
            if (svar.status >= 500) return 'nett';
            if (!svar.ok || svar.redirected || !/json/.test(svar.headers.get('content-type') || '')) return 'logginn';
            const data = await svar.json().catch(() => null);
            if (!data || !Array.isArray(data.moter)) return 'logginn';
            if (!id || String(data.brukerId) !== String(id)) return 'annen';
            data.hentetMs = Date.now();
            return skriv(id + ':moter', data) ? 'ok' : 'nett';
        })().finally(() => { henter = null; });
        return henter;
    }

    // ------------------------------------------------------------------ køen
    function lagretTekst(id, moteId, punktId) {
        const data = les(id + ':moter');
        const mote = data && Array.isArray(data.moter) ? data.moter.find((m) => m.id === moteId) : null;
        if (!mote) return '';
        return punktId == null ? mote.mittMoteNotat || '' : (mote.mineNotater || {})[punktId] || '';
    }
    function iKo(id, moteId, punktId) {
        return (les(id + ':ko') || []).find((e) => e.moteId === moteId && e.punktId === punktId) || null;
    }
    /**
     * Én per notat: en ny endring beholder den første `fra`, så det ikke blir «Skrevet uten nett» når serveren ikke var endret.
     * `fra` for et nytt notat er teksten feltet bygger på (skallet vet det), ellers den som er lagret.
     */
    function leggIKo(id, moteId, punktId, tekst, fra) {
        const ko = les(id + ':ko') || [];
        const e = ko.find((x) => x.moteId === moteId && x.punktId === punktId);
        if (e) {
            e.tekst = tekst;
            e.skrevet = Date.now();
        } else {
            ko.push({ moteId: moteId, punktId: punktId, fra: typeof fra === 'string' ? fra : lagretTekst(id, moteId, punktId), tekst: tekst, skrevet: Date.now() });
        }
        return skriv(id + ':ko', ko);
    }
    function sammeNotat(a, b) {
        return a.moteId === b.moteId && a.punktId === b.punktId;
    }
    function oppdaterLagret(id, moteId, punktId, tekst) {
        const data = les(id + ':moter');
        const mote = data && Array.isArray(data.moter) ? data.moter.find((m) => m.id === moteId) : null;
        if (!mote) return;
        if (punktId == null) mote.mittMoteNotat = tekst;
        else {
            mote.mineNotater = mote.mineNotater || {};
            if (tekst) mote.mineNotater[punktId] = tekst;
            else delete mote.mineNotater[punktId];
        }
        skriv(id + ':moter', data);
    }

    /**
     * Sender køen, ett notat om gangen, med CSRF-tokenet fra lagringen. Gir 'tom' (alt er sendt), 'nett' (stopp, køen
     * står) eller 'logginn' (innloggingen er ute: køen står til personen logger inn). `vedSvar(notat, svar)` for hvert
     * notat som er ferdig (`svar.ikkeLagret` når det ble lagt under «Kunne ikke lagres»).
     */
    let sender = null;
    function sendKo(id, vedSvar) {
        if (sender) return sender;
        sender = sendKoNa(id, vedSvar || function () {}).finally(() => { sender = null; });
        return sender;
    }
    async function sendKoNa(id, vedSvar) {
        let nyttToken = false;
        const fornyToken = async () => {
            if (nyttToken) return 'logginn';
            nyttToken = true;
            const r = await hentData(id);
            return r === 'ok' ? null : r === 'annen' ? 'logginn' : r;
        };
        for (let runde = 0; runde < 100; runde++) {
            const ko = les(id + ':ko') || [];
            if (!ko.length) return 'tom';
            const data = les(id + ':moter');
            if (!data || !data.csrf) {
                const stopp = await fornyToken();
                if (stopp) return stopp;
                continue;
            }
            const e = ko[0];
            let svar;
            try {
                svar = await fetch(base + '/mote/' + e.moteId + '/notat/synk', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify({ csrf: data.csrf, punktId: e.punktId == null ? '' : String(e.punktId), fra: e.fra, tekst: e.tekst, skrevet: e.skrevet }),
                });
            } catch (feil) {
                return 'nett';
            }
            if (svar.redirected) return 'logginn';
            if (svar.status === 403) {
                const stopp = await fornyToken();
                if (stopp) return stopp;
                continue;
            }
            const json = /json/.test(svar.headers.get('content-type') || '') ? await svar.json().catch(() => null) : null;
            // 400/404/413 (også som feilside: modulen er av, eller teksten er for stor for serveren): dette notatet kan ikke
            // lagres, men resten av køen kan. Ellers stoppet ett notat alle de andre.
            const kanIkkeLagres = svar.status === 400 || svar.status === 404 || svar.status === 413 || (svar.ok && !!json && json.ok === false);
            if (!json && !kanIkkeLagres) return svar.status >= 500 ? 'nett' : 'logginn';
            const naa = les(id + ':ko') || [];
            const her = naa.find((x) => sammeNotat(x, e));
            const uendret = !!her && her.tekst === e.tekst && her.skrevet === e.skrevet;
            if (kanIkkeLagres) {
                // Endret mens det ble sendt: den nye teksten prøves i neste runde, og havner her selv.
                if (uendret) {
                    skrivListe(id + ':ko', naa.filter((x) => !sammeNotat(x, e)));
                    skriv(id + ':ikkeLagret', (les(id + ':ikkeLagret') || []).concat([{ moteId: e.moteId, punktId: e.punktId, tekst: e.tekst, skrevet: e.skrevet }]));
                    vedSvar(e, { ikkeLagret: true });
                }
                continue;
            }
            if (svar.ok && json.ok) {
                if (uendret) skrivListe(id + ':ko', naa.filter((x) => !sammeNotat(x, e)));
                else if (her && !json.slattSammen) {
                    // Skrevet videre mens det ble sendt: serveren har nå det som ble sendt, og teksten bygger på det.
                    her.fra = json.tekst;
                    skriv(id + ':ko', naa);
                }
                // Slått sammen: teksten i feltet bygger fortsatt på den gamle `fra` (den andre enhetens tekst er ikke i den),
                // så den beholdes. Neste sending slås da sammen igjen, i stedet for å overskrive den andre teksten.
                oppdaterLagret(id, e.moteId, e.punktId, json.tekst);
                vedSvar(e, json);
                continue;
            }
            return 'nett';
        }
        return 'nett';
    }

    /** «Kunne ikke lagres»: teksten i et skrivebeskyttet felt, så den kan kopieres, og «Fjern». */
    function tegnIkkeLagret(boks, id, T) {
        if (!boks) return;
        const liste = les(id + ':ikkeLagret') || [];
        boks.textContent = '';
        boks.hidden = liste.length === 0;
        for (const e of liste) {
            const felt = el('textarea', { readonly: true, rows: '3', 'aria-label': T.kunneIkkeLagres });
            felt.style.width = '100%';
            felt.value = e.tekst;
            const knapp = el('button', { type: 'button', class: 'knapp liten', tekst: T.fjern });
            knapp.addEventListener('click', () => {
                skrivListe(id + ':ikkeLagret', (les(id + ':ikkeLagret') || []).filter((x) => !(sammeNotat(x, e) && x.skrevet === e.skrevet && x.tekst === e.tekst)));
                tegnIkkeLagret(boks, id, T);
            });
            boks.appendChild(el('div', { class: 'melding feil' }, el('p', { tekst: T.kunneIkkeLagres }), felt, knapp));
        }
    }

    // ------------------------------------------------------------------ rydd
    if (modus === 'rydd') {
        rydd(null, skript.hasAttribute('data-alle'));
        return;
    }

    // ----------------------------------------------------------------- aktiv
    if (modus === 'aktiv') {
        const id = skript.getAttribute('data-bruker');
        if (!id || !('localStorage' in window)) return;
        // En annen person på samme enhet: det de lagret, skal ikke ligge igjen (bare notatene deres som ikke er sendt).
        rydd(id);
        skriv('sist', id);
        // Den ekte siden virker: sperren mot at skallet laster på nytt i en løkke (gaTilEkte) trengs ikke lenger.
        try { sessionStorage.removeItem(P + 'lastet'); } catch (e) { /* ingen sessionStorage */ }
        const sw = 'serviceWorker' in navigator
            ? navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).catch(() => null)
            : Promise.resolve(null);

        const status = document.getElementById('uten-nett-status');
        const moteId = status ? Number(status.getAttribute('data-mote-id')) : 0;
        if (moteId > 0) {
            const apnet = (les(id + ':apnet') || []).filter((x) => x !== moteId && Number.isInteger(x));
            skriv(id + ':apnet', [moteId].concat(apnet).slice(0, MAKS_APNET));
        }
        const ikkeBoks = document.getElementById('uten-nett-ikke-lagret');
        const TA = tekster(ikkeBoks);
        tegnIkkeLagret(ikkeBoks, id, TA);
        const send = () => sendKo(id, () => tegnIkkeLagret(ikkeBoks, id, TA));

        const ET_SKALL = /^(\/t\/[^/]+)?\/uten-nett$/;
        async function harSkall() {
            try {
                return !!(await (await caches.open(LAGER)).match(base + '/uten-nett'));
            } catch (e) {
                return false;
            }
        }

        /** Skallet og filene det bruker. Aldri lenker (a[href]): de kan være personlige sider. */
        async function lagreSkall() {
            if (!('caches' in window)) return false;
            const versjon = skript.src;
            const sist = les(id + ':skall');
            if (sist && sist.versjon === versjon && Date.now() - sist.ms < SKALL_HVER_MS && await harSkall()) return true;
            try {
                const svar = await fetch(base + '/uten-nett', { credentials: 'same-origin' });
                if (!svar.ok || svar.redirected || svar.type !== 'basic') return false;
                const html = await svar.clone().text();
                const dok = new DOMParser().parseFromString(html, 'text/html');
                const filer = [];
                dok.querySelectorAll('script[src], link[rel~="stylesheet"][href], img[src]').forEach((e) => {
                    const a = e.getAttribute('src') || e.getAttribute('href') || '';
                    if (a.charAt(0) === '/' && a.charAt(1) !== '/') filer.push(a);
                });
                const lager = await caches.open(LAGER);
                const nye = [new URL(base + '/uten-nett', location.href).href];
                await lager.put(base + '/uten-nett', svar);
                for (const fil of filer) {
                    try {
                        const f = await fetch(fil, { credentials: 'same-origin' });
                        if (f.ok && !f.redirected && f.type === 'basic') {
                            await lager.put(fil, f);
                            nye.push(new URL(fil, location.href).href);
                        }
                    } catch (e) { /* en fil som mangler: skallet virker uten den */ }
                }
                // Gamle filer ut. Skallene blir stående: en annen organisasjon på samme enhet har sitt eget i det samme lageret.
                for (const gammel of await lager.keys()) {
                    if (nye.indexOf(gammel.url) === -1 && !ET_SKALL.test(new URL(gammel.url).pathname)) await lager.delete(gammel);
                }
                skriv(id + ':skall', { ms: Date.now(), versjon: versjon });
                return true;
            } catch (e) {
                return false;
            }
        }

        function visStatus() {
            if (!status) return;
            const data = les(id + ':moter');
            const mote = data && Array.isArray(data.moter) ? data.moter.find((m) => m.id === moteId) : null;
            if (!mote || mote.planSkjult) {
                status.hidden = true;
                return;
            }
            status.textContent = (status.getAttribute('data-tekst') || '').replace('{tid}', tidspunkt(data.hentet));
            status.hidden = false;
        }

        const data = les(id + ':moter');
        const gammel = !data || !(Date.now() - (data.hentetMs || 0) < HENT_HVER_MS);
        const hentet = moteId > 0 || gammel ? hentData(id) : Promise.resolve('ok');
        hentet.then(send);
        Promise.all([hentet, lagreSkall(), sw]).then((r) => {
            if (r[1] && r[2]) visStatus();
        });
        window.addEventListener('online', () => {
            hentData(id).then(send);
            lagreSkall().then(visStatus);
        });
        return;
    }

    // ----------------------------------------------------------------- skall
    if (modus !== 'skall') return;
    const T = tekster(skript);
    const id = les('sist');
    const innhold = document.getElementById('un-innhold');
    const banner = document.getElementById('un-banner');
    const ikkeBoks = document.getElementById('un-ikke-lagret');
    let visesMote = 0;
    let navigerer = false;
    /** Notater som er skrevet, men ikke lagret i køen ennå (de 400 ms etter siste tastetrykk). */
    const ventende = new Map();
    /**
     * Serverens tekst det som står i feltet, bygger på. Feltet byttes ikke ut mens noen skriver i det, så etter en
     * sammenslåing bygger det fortsatt på den gamle teksten: et nytt notat derfra må slås sammen, ikke overskrive.
     */
    const grunn = new Map();
    const MAKS = Number(skript.getAttribute('data-maks')) || 5000;

    function lagreNa(nokkel) {
        const v = ventende.get(nokkel);
        if (!v) return;
        clearTimeout(v.tidtaker);
        ventende.delete(nokkel);
        if (leggIKo(id, v.moteId, v.punktId, v.felt.value, grunn.get(nokkel))) v.status.textContent = T.lagretLokalt || '';
    }
    function lagreAlle() {
        for (const nokkel of Array.from(ventende.keys())) lagreNa(nokkel);
    }
    window.addEventListener('pagehide', lagreAlle);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') lagreAlle(); });

    /** Et tekstfelt for et notat: det som venter i køen, ellers det som er lagret. */
    function notatFelt(mote, punktId, feltId, plassholder) {
        const venterHer = id ? iKo(id, mote.id, punktId) : null;
        const felt = el('textarea', { id: feltId, rows: '2', maxlength: String(MAKS), placeholder: plassholder, 'data-punkt': punktId == null ? '' : String(punktId) });
        const lagret = punktId == null ? mote.mittMoteNotat || '' : (mote.mineNotater || {})[punktId] || '';
        felt.value = venterHer ? venterHer.tekst : lagret;
        const status = el('p', { class: 'hjelpetekst un-status', 'aria-live': 'polite', tekst: venterHer ? T.lagretLokalt : '' });
        const nokkel = mote.id + ':' + (punktId == null ? '' : punktId);
        grunn.set(nokkel, venterHer ? venterHer.fra : lagret);
        felt.addEventListener('input', () => {
            if (!id) return;
            const forrige = ventende.get(nokkel);
            if (forrige) clearTimeout(forrige.tidtaker);
            ventende.set(nokkel, { moteId: mote.id, punktId: punktId, felt: felt, status: status, tidtaker: setTimeout(() => lagreNa(nokkel), LAGRE_ETTER_MS) });
        });
        return { felt: felt, status: status };
    }

    function minutter(n) {
        return String(T.minutter || '{n}').replace('{n}', n);
    }

    function punktListe(mote, punkter) {
        const ul = el('ul', { class: 'mote-liste plan-punkter' });
        for (const p of punkter) {
            const bolk = p.type === 'bolk' && punkter.some((q) => q.bolkId === p.id);
            const li = el('li', { class: 'mote-rad' + (bolk ? ' punkt-bolk' : p.bolkId ? ' punkt-i-bolk' : ''), id: 'punkt-' + p.id });
            li.style.flexDirection = 'column';
            li.style.alignItems = 'stretch';
            li.appendChild(el('div', {},
                p.start ? el('span', { class: 'punkt-klokke', tekst: p.start }) : null,
                p.varighetMin && !bolk ? el('span', { class: 'tag', tekst: minutter(p.varighetMin) }) : null,
                bolk ? null : el('span', { class: 'tag', tekst: p.typeNavn }),
                el('div', { class: 'mote-dato', tekst: p.tittel }),
                p.notat ? el('div', { class: 'hjelpetekst', tekst: p.notat }) : null));
            const delte = (mote.delteNotater || {})[p.id] || [];
            if (delte.length) {
                const d = el('ul', { class: 'delte-notater', 'aria-label': T.delteMedDeg });
                for (const n of delte) {
                    d.appendChild(el('li', { class: 'delt-notat' },
                        el('span', { class: 'delt-notat-navn', tekst: n.navn }), document.createTextNode(' '),
                        el('span', { class: 'delt-notat-tekst', tekst: n.notat })));
                }
                li.appendChild(d);
            }
            const f = notatFelt(mote, p.id, 'un-notat-' + p.id, T.mittNotatPunkt);
            li.appendChild(el('div', { class: 'mitt-notat punkt-notat-skjema' },
                el('label', { for: 'un-notat-' + p.id, class: 'mitt-notat-tittel', tekst: T.mittNotat }), f.felt, f.status, delingLinje(mote, p.id)));
            ul.appendChild(li);
        }
        return ul;
    }

    /**
     * Hvem notatet deles med, som på møtesiden: notatets eget valg, ellers det et nytt notat får (synk-ruta lagrer uten
     * delingsvalg). Møter lagret før delingen var med i dataene, får ingen linje.
     */
    function delingLinje(mote, punktId) {
        if (!mote.husketDeling) return null;
        const d = (mote.deling || {})[punktId] || mote.husketDeling;
        const roller = Array.isArray(d.roller) ? d.roller : [];
        const tekst = d.alle ? T.delesMedAlle : roller.length ? String(T.delesMed || '').replace('{hvem}', roller.join(', ')) : T.bareDu;
        return el('p', { class: 'hjelpetekst del-status un-deling', tekst: tekst || '' });
    }

    function planKort(mote, tittel, tid, punkter) {
        const kort = el('div', { class: 'kort' }, el('h2', {}, document.createTextNode(tittel + ' '), tid ? el('span', { class: 'mote-tid', tekst: tid }) : null));
        if (mote.planSkjult) kort.appendChild(el('div', { class: 'tom-tilstand', tekst: T.ikkePublisert }));
        else if (!punkter.length) kort.appendChild(el('div', { class: 'tom-tilstand', tekst: T.ingenPunkter }));
        else kort.appendChild(punktListe(mote, punkter));
        return kort;
    }

    function tegnMote(mote) {
        innhold.appendChild(el('div', { class: 'kort' },
            el('h2', {}, document.createTextNode((mote.tittel || dato(mote.dato)) + ' '), el('span', { class: 'mote-tid', tekst: mote.tid })),
            mote.tittel ? el('p', { class: 'undertekst', tekst: dato(mote.dato) }) : null,
            mote.info ? el('div', { class: 'plan-info' }, el('strong', { class: 'plan-info-tittel', tekst: T.info }), el('p', { tekst: mote.info })) : null));
        if (mote.ovelse) {
            const tid = (mote.ovelse.dato !== mote.dato ? dato(mote.ovelse.dato) + ' · ' : '') + (mote.ovelse.tid || '');
            innhold.appendChild(planKort(mote, T.ovelse, tid, mote.ovelse.punkter || []));
        }
        innhold.appendChild(planKort(mote, T.kjoreplan, '', mote.punkter || []));
        if (!mote.planSkjult) {
            const f = notatFelt(mote, null, 'un-mote-notat', T.notatPlassholder);
            f.felt.rows = 4;
            innhold.appendChild(el('div', { class: 'kort punkt-notat-skjema' },
                el('h2', {}, el('label', { for: 'un-mote-notat', tekst: T.mineNotater })), f.felt, f.status));
        }
    }

    function tegnListe(moter) {
        const kort = el('div', { class: 'kort' }, el('h2', { tekst: T.lagredeMoter }));
        if (!moter.length) {
            kort.appendChild(el('div', { class: 'tom-tilstand', tekst: T.ingenMoter }));
        } else {
            const ul = el('ul', { class: 'mote-liste' });
            for (const m of moter) {
                ul.appendChild(el('li', { class: 'mote-rad' },
                    el('a', { href: m.adresse },
                        el('strong', { tekst: m.tittel || dato(m.dato) }), document.createTextNode(' '),
                        el('span', { class: 'undertekst', tekst: (m.tittel ? dato(m.dato) + ' · ' : '') + (m.tid || '') }))));
            }
            kort.appendChild(ul);
        }
        innhold.appendChild(kort);
    }

    function tegn() {
        const data = id ? les(id + ':moter') : null;
        const moter = data && Array.isArray(data.moter) ? data.moter : [];
        innhold.textContent = '';
        if (data && data.hentet) {
            banner.textContent = String(T.banner || '').replace('{tid}', tidspunkt(data.hentet));
            banner.hidden = false;
        }
        if (id) tegnIkkeLagret(ikkeBoks, id, T);
        const sti = location.pathname.slice(base.length);
        const treff = sti.match(/^\/mote\/(\d+)(\/|$)/);
        const onsket = treff ? Number(treff[1]) : Number(new URLSearchParams(location.search).get('mote')) || 0;
        const mote = onsket ? moter.find((m) => m.id === onsket) : null;
        if (mote) {
            visesMote = mote.id;
            if (mote.tittel) document.title = mote.tittel + ' – ' + (T.tittel || '');
            tegnMote(mote);
            return;
        }
        if (onsket) innhold.appendChild(el('p', { class: 'melding', tekst: T.ikkeLagret }));
        tegnListe(moter);
    }

    /** Et notat er sendt: «Sendt», eller at begge tekstene er tatt vare på. Feltet får serverens tekst når ingen skriver i det. */
    function vedSvar(e, svar) {
        if (svar.ikkeLagret) {
            tegnIkkeLagret(ikkeBoks, id, T);
        }
        if (e.moteId !== visesMote) return;
        const felt = document.getElementById(e.punktId == null ? 'un-mote-notat' : 'un-notat-' + e.punktId);
        if (!felt) return;
        const status = felt.parentNode.querySelector('.un-status');
        if (svar.ikkeLagret) {
            if (status) status.textContent = '';
            return;
        }
        if (status) status.textContent = svar.slattSammen ? T.slattSammen : T.sendt;
        const nokkel = e.moteId + ':' + (e.punktId == null ? '' : e.punktId);
        if (document.activeElement !== felt && !ventende.has(nokkel) && !iKo(id, e.moteId, e.punktId)) {
            felt.value = svar.tekst || '';
            grunn.set(nokkel, svar.tekst || '');
        } else if (!svar.slattSammen) {
            // Ikke slått sammen: serveren har det som ble sendt, og feltet bygger på det.
            grunn.set(nokkel, svar.tekst || '');
        }
    }

    function visLoggInn() {
        if (document.getElementById('un-logg-inn')) return;
        const p = el('p', { class: 'melding', id: 'un-logg-inn' }, el('a', { href: base + '/logg-inn', tekst: T.loggInn }));
        banner.parentNode.insertBefore(p, banner.nextSibling);
    }

    /** Den ekte siden, høyst én gang i halvminuttet: en server som svarer på data, men ikke på sider, gir ingen løkke. */
    function gaTilEkte() {
        try {
            if (Date.now() - Number(sessionStorage.getItem(P + 'lastet') || 0) < LAST_PA_NYTT_MS) return;
            sessionStorage.setItem(P + 'lastet', String(Date.now()));
        } catch (e) {
            return;
        }
        lagreAlle();
        navigerer = true;
        if (location.pathname === base + '/uten-nett') {
            const m = Number(new URLSearchParams(location.search).get('mote')) || 0;
            location.replace(m ? base + '/mote/' + m : base + '/');
        } else {
            location.reload();
        }
    }

    let tikker = false;
    async function tikk() {
        if (navigerer || tikker) return;
        tikker = true;
        try {
            if (id) {
                lagreAlle();
                const r = await sendKo(id, vedSvar);
                if (r === 'nett') return;
                if (r === 'logginn') visLoggInn();
            }
            const h = await hentData(id);
            if (h === 'ok' || h === 'annen') gaTilEkte();
            else if (h === 'logginn') visLoggInn();
        } finally {
            tikker = false;
        }
    }

    tegn();
    tikk();
    setInterval(tikk, SEND_HVER_MS);
    window.addEventListener('online', tikk);
})();
