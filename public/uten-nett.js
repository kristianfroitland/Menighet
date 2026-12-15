/**
 * Notater i kjøreplanen uten nett (v1.107). Lastes på sidene i organisasjonen (views/partials/head.ejs) og i skallet
 * (views/utenNett.ejs); hva det gjør, står i `data-modus` på skript-taggen. Se src/routes/utenNett.js.
 *
 *  - `aktiv` (innlogget i organisasjonen, modulen Kjøreplan på): registrerer service workeren, henter møtene til
 *    personen (`/uten-nett/data`) og lagrer dem i localStorage, og legger skallet (`/uten-nett`) og filene det bruker i
 *    lageret `uten-nett-1`. På møtesiden står «Klar uten nett» når alt dette er gjort.
 *  - `rydd` (en side i organisasjonen uten innlogget person, som innloggingen etter «Logg ut»): sletter alt som er lagret
 *    for uten nett, unntatt notater som ikke er sendt ennå (de sendes neste gang samme person logger inn).
 *  - `skall`: tegner møtet eller lista over lagrede møter fra lagringen. Service workeren sender en side i organisasjonen
 *    hit når nettet er borte.
 *
 * Lagringen (P = 'showflow-uten-nett:' + base + ':'): `P+'sist'` = personens id, `P+id+':moter'` = svaret fra
 * /uten-nett/data med `hentetMs` (enhetens klokke), `P+id+':apnet'` = møter åpnet på møtesiden (høyst 10, nyeste først),
 * `P+id+':ko'` og `P+id+':ikkeLagret'` = notatene som venter, `P+id+':skall'` = { ms, versjon } for skallet i lageret.
 *
 * Ingen tekst her: alt som vises, kommer fra `data-tekster` (skallet) eller `data-tekst` (møtesiden).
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

    /** Sletter alt med prefikset, unntatt notater som venter og (med `behold`) det som hører til den personen. */
    function rydd(behold) {
        let nokler = [];
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const n = localStorage.key(i);
                if (n && n.indexOf(P) === 0) nokler.push(n);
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

    // ------------------------------------------------------------------ rydd
    if (modus === 'rydd') {
        rydd(null);
        return;
    }

    // ----------------------------------------------------------------- aktiv
    if (modus === 'aktiv') {
        const id = skript.getAttribute('data-bruker');
        if (!id || !('localStorage' in window)) return;
        // En annen person på samme enhet: det de lagret, skal ikke ligge igjen (bare notatene deres som ikke er sendt).
        rydd(id);
        skriv('sist', id);
        const sw = 'serviceWorker' in navigator
            ? navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).catch(() => null)
            : Promise.resolve(null);

        const status = document.getElementById('uten-nett-status');
        const moteId = status ? Number(status.getAttribute('data-mote-id')) : 0;
        if (moteId > 0) {
            const apnet = (les(id + ':apnet') || []).filter((x) => x !== moteId && Number.isInteger(x));
            skriv(id + ':apnet', [moteId].concat(apnet).slice(0, MAKS_APNET));
        }

        let henter = null;
        function hent() {
            if (henter) return henter;
            const apnet = les(id + ':apnet') || [];
            henter = fetch(base + '/uten-nett/data?apnet=' + encodeURIComponent(apnet.join(',')), {
                credentials: 'same-origin',
                headers: { Accept: 'application/json' },
            }).then((svar) => {
                // En utgått innlogging gir innloggingssiden, ikke JSON: da beholdes det som er lagret.
                if (!svar.ok || svar.redirected || !/json/.test(svar.headers.get('content-type') || '')) return null;
                return svar.json();
            }).then((data) => {
                if (!data || String(data.brukerId) !== String(id) || !Array.isArray(data.moter)) return false;
                data.hentetMs = Date.now();
                return skriv(id + ':moter', data);
            }).catch(() => false).finally(() => { henter = null; });
            return henter;
        }

        /** Skallet og filene det bruker. Aldri lenker (a[href]): de kan være personlige sider. */
        async function lagreSkall() {
            if (!('caches' in window)) return false;
            const versjon = skript.src;
            const sist = les(id + ':skall');
            if (sist && sist.versjon === versjon && Date.now() - sist.ms < SKALL_HVER_MS && await caches.has(LAGER)) return true;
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
                for (const gammel of await lager.keys()) {
                    if (nye.indexOf(gammel.url) === -1) await lager.delete(gammel);
                }
                skriv(id + ':skall', { ms: Date.now(), versjon: versjon });
                return true;
            } catch (e) {
                return false;
            }
        }

        function visStatus() {
            if (!status || status.hasAttribute('data-skjult')) return;
            const data = les(id + ':moter');
            const mote = data && data.moter.find((m) => m.id === moteId);
            if (!mote || mote.planSkjult) {
                status.hidden = true;
                return;
            }
            status.textContent = (status.getAttribute('data-tekst') || '').replace('{tid}', tidspunkt(data.hentet));
            status.hidden = false;
        }

        const data = les(id + ':moter');
        const gammel = !data || !(Date.now() - (data.hentetMs || 0) < HENT_HVER_MS);
        const hentet = moteId > 0 || gammel ? hent() : Promise.resolve(true);
        Promise.all([hentet, lagreSkall(), sw]).then((r) => {
            if (r[1] && r[2]) visStatus();
        });
        window.addEventListener('online', () => {
            Promise.all([hent(), lagreSkall()]).then(visStatus);
        });
        return;
    }

    // ----------------------------------------------------------------- skall
    if (modus !== 'skall') return;
    let T = {};
    try { T = JSON.parse(skript.getAttribute('data-tekster') || '{}'); } catch (e) { T = {}; }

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

    const id = les('sist');
    const data = id ? les(id + ':moter') : null;
    const moter = data && Array.isArray(data.moter) ? data.moter : [];
    const innhold = document.getElementById('un-innhold');
    const banner = document.getElementById('un-banner');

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
            const hode = el('div', {},
                p.start ? el('span', { class: 'punkt-klokke', tekst: p.start }) : null,
                p.varighetMin && !bolk ? el('span', { class: 'tag', tekst: minutter(p.varighetMin) }) : null,
                bolk ? null : el('span', { class: 'tag', tekst: p.typeNavn }),
                el('div', { class: 'mote-dato', tekst: p.tittel }),
                p.notat ? el('div', { class: 'hjelpetekst', tekst: p.notat }) : null);
            li.appendChild(hode);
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
            const mitt = (mote.mineNotater || {})[p.id];
            if (mitt) {
                li.appendChild(el('div', { class: 'mitt-notat' },
                    el('div', { class: 'mitt-notat-hode' }, el('span', { class: 'mitt-notat-tittel', tekst: T.mittNotat })),
                    el('p', { class: 'mitt-notat-tekst', tekst: mitt })));
            }
            ul.appendChild(li);
        }
        return ul;
    }

    function planKort(mote, tittel, tid, punkter) {
        const kort = el('div', { class: 'kort' }, el('h2', {}, document.createTextNode(tittel + ' '), tid ? el('span', { class: 'mote-tid', tekst: tid }) : null));
        if (mote.planSkjult) kort.appendChild(el('div', { class: 'tom-tilstand', tekst: T.ikkePublisert }));
        else if (!punkter.length) kort.appendChild(el('div', { class: 'tom-tilstand', tekst: T.ingenPunkter }));
        else kort.appendChild(punktListe(mote, punkter));
        return kort;
    }

    function tegnMote(mote) {
        const topp = el('div', { class: 'kort' },
            el('h2', {}, document.createTextNode((mote.tittel || dato(mote.dato)) + ' '), el('span', { class: 'mote-tid', tekst: mote.tid })),
            mote.tittel ? el('p', { class: 'undertekst', tekst: dato(mote.dato) }) : null,
            mote.info ? el('div', { class: 'plan-info' }, el('strong', { class: 'plan-info-tittel', tekst: T.info }), el('p', { tekst: mote.info })) : null);
        innhold.appendChild(topp);
        if (mote.ovelse) {
            const tid = (mote.ovelse.dato !== mote.dato ? dato(mote.ovelse.dato) + ' · ' : '') + (mote.ovelse.tid || '');
            innhold.appendChild(planKort(mote, T.ovelse, tid, mote.ovelse.punkter || []));
        }
        innhold.appendChild(planKort(mote, T.kjoreplan, '', mote.punkter || []));
        if (mote.mittMoteNotat) {
            innhold.appendChild(el('div', { class: 'kort' }, el('h2', { tekst: T.mineNotater }), el('p', { class: 'mitt-notat-tekst', tekst: mote.mittMoteNotat })));
        }
    }

    function tegnListe() {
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
        innhold.textContent = '';
        if (data && data.hentet) {
            banner.textContent = String(T.banner || '').replace('{tid}', tidspunkt(data.hentet));
            banner.hidden = false;
        }
        const sti = location.pathname.slice(base.length);
        const treff = sti.match(/^\/mote\/(\d+)(\/|$)/);
        const onsket = treff ? Number(treff[1]) : Number(new URLSearchParams(location.search).get('mote')) || 0;
        const mote = onsket ? moter.find((m) => m.id === onsket) : null;
        if (mote) {
            if (mote.tittel) document.title = mote.tittel + ' – ' + (T.tittel || '');
            tegnMote(mote);
            return;
        }
        if (onsket) innhold.appendChild(el('p', { class: 'melding', tekst: T.ikkeLagret }));
        tegnListe();
    }

    tegn();
})();
