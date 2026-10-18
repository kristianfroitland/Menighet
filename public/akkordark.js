/**
 * Akkordark: tegning, transponering, Nashville, grep og øvingsspor.
 *
 * Trukket ut av views/moteStand.ejs da det frittstående Notestativet kom, slik
 * at de to sidene deler ÉN tegnerutine. To kopier ville før eller siden vist
 * «Bm7» ett sted og «A#m7» et annet, midt i en sang.
 *
 * Filen vet ingenting om møter. Alt den trenger står i data-attributter på
 * hvert [data-akkordark]-element, og all musikkteori ligger i akkordteori.js.
 */
(function () {

    /* Kopi av hjelperen med samme navn i moteStand.ejs. Den brukes begge
       steder og er fire linjer uten tilstand; å tre den inn som argument
       gjennom hele tegnerutinen ville kostet mer enn den er verdt. */
    function escapeHtmlStand(tekst) {
        var div = document.createElement('div');
        div.textContent = tekst;
        return div.innerHTML;
    }

    var TONEARTER = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

    document.querySelectorAll('[data-akkordark]').forEach(function (boks) {
        var ark;
        try { ark = JSON.parse(boks.dataset.akkordark); } catch (e) { return; }
        if (!ark) return;

        // Tonearten akkordene STÅR i i teksten — alt regnes fra denne.
        var kildeToneart = (boks.dataset.kildeToneart || '').trim();
        // Tonearten bandet faktisk spiller i — fasit for capo-utregningen,
        // uavhengig av hva DU velger å lese i.
        var bandToneart = (boks.dataset.bandToneart || '').trim() || kildeToneart;
        // Har du lagret en egen lesetoneart for denne sangen, åpnes arket i
        // den; ellers i den bandet spiller.
        var egenToneart = (boks.dataset.egenToneart || '').trim();
        var minToneartUrl = boks.dataset.minToneartUrl || '';
        var standardVisning = egenToneart || (boks.dataset.visToneart || '').trim() || kildeToneart;
        var moll = Akkordteori.erMoll(kildeToneart);
        var valgtToneart = standardVisning;
        var modus = 'akkorder';

        var velger = boks.querySelector('[data-toneart-velger]');
        var tilbakestill = boks.querySelector('[data-tilbakestill]');
        var grepStripe = boks.querySelector('[data-grep-stripe]');
        var ut = boks.querySelector('[data-akkordark-ut]');
        var visGrep = false;

        // Uten en toneart å regne fra gir verken transponering eller
        // Nashville mening — da vises arket som det er skrevet.
        if (!Akkordteori.tonika(kildeToneart)) {
            velger.closest('label').hidden = true;
            boks.querySelector('[data-modus="nashville"]').hidden = true;
        } else {
            TONEARTER.forEach(function (t) {
                var navn = moll ? t + 'm' : t;
                var o = document.createElement('option');
                o.value = navn;
                o.textContent = navn;
                velger.appendChild(o);
            });
            velger.value = normalisertNavn(standardVisning);
        }

        /** Tonearten skrevet slik den står i nedtrekket (Db, ikke C#). */
        function normalisertNavn(toneart) {
            var halv = Akkordteori.tilHalvtone(Akkordteori.tonika(toneart));
            if (halv === null) return toneart;
            return TONEARTER[halv] + (moll ? 'm' : '');
        }

        function omformer() {
            if (modus === 'nashville') {
                // Tallene regnes fra kilde-tonearten, siden det er den de rå
                // akkordene i teksten står i. Resultatet er uansett det samme
                // uavhengig av hvilken toneart man spiller i — det er hele
                // poenget med tallsystemet.
                return function (a) { return Akkordteori.tilNashville(a, kildeToneart); };
            }
            var halvtoner = Akkordteori.avstand(kildeToneart, valgtToneart);
            if (!halvtoner) return null;
            return function (a) { return Akkordteori.transponerAkkord(a, halvtoner, valgtToneart); };
        }

        function tegn() {
            var omform = omformer();
            var biter = [];

            ark.linjer.forEach(function (linje) {
                if (linje.type === 'tom') { biter.push(''); return; }
                if (linje.type === 'kommentar') {
                    biter.push('<span class="stand-akkord-kommentar">' + escapeHtmlStand(linje.tekst) + '</span>');
                    return;
                }
                var rader = Akkordteori.tilRader(linje.segmenter, omform);
                if (modus !== 'tekst' && rader.akkorder) {
                    biter.push('<span class="stand-akkord-rad">' + escapeHtmlStand(rader.akkorder) + '</span>');
                }
                biter.push(escapeHtmlStand(rader.tekst));
            });

            ut.innerHTML = biter.join('\n');
            skalerTilBredde();
            tegnGrep(omform);

            tilbakestill.hidden = valgtToneart === standardVisning;
            // Teksten kommer fra malen via data-attributt: denne filen deles
            // med det frittstående Notestativet, og kan ikke inneholde EJS.
            tilbakestill.textContent = (boks.dataset.tilbakestillTekst || '')
                .replace('{toneart}', standardVisning);
            oppdaterCapo();
            oppdaterMinToneartKnapp();
        }

        /**
         * Velger én skriftstørrelse slik at den lengste linjen får plass uten
         * å brytes. Brytes en tekstlinje, glir akkordraden over den ut av
         * stilling og hele to-rads-oppsettet blir feil — og på et nettbrett
         * på notestativet er det nettopp smale skjermer som er normalen.
         */
        function skalerTilBredde() {
            var lengste = 0;
            ut.textContent.split('\n').forEach(function (l) { lengste = Math.max(lengste, l.length); });
            if (!lengste) return;
            var tilgjengelig = ut.clientWidth || boks.clientWidth || 320;
            // 0.6em er omtrentlig tegnbredde i en monospace-skrift.
            var storrelse = Math.min(16, Math.max(8, (tilgjengelig / lengste) / 0.6));
            ut.style.fontSize = storrelse.toFixed(2) + 'px';
        }
        window.addEventListener('resize', skalerTilBredde);

        function tegnGrep(omform) {
            if (!visGrep) { grepStripe.hidden = true; return; }
            grepStripe.hidden = false;
            grepStripe.innerHTML = '';
            Akkordteori.akkorderIBruk(ark).forEach(function (akkord) {
                // I Nashville-modus gir grep ingen mening (tallet er ikke en
                // bestemt akkord), så vi viser grepene for tonearten man
                // faktisk spiller i.
                var vist = modus === 'nashville'
                    ? Akkordteori.transponerAkkord(akkord, Akkordteori.avstand(kildeToneart, valgtToneart), valgtToneart)
                    : (omform ? omform(akkord) : akkord);
                var deler = Akkordteori.delOpp(vist);
                if (!deler) return;
                var diagram = Akkorddiagrammer.finn(deler.grunntone, deler.kvalitet);
                if (!diagram) return;
                grepStripe.appendChild(lagGrepSvg(vist, diagram));
            });
            if (!grepStripe.children.length) grepStripe.hidden = true;
        }

        /**
         * Leser du i en annen toneart enn bandet spiller i, må det være helt
         * tydelig — ellers er funksjonen en felle. For en gitarist er
         * differansen samtidig nøyaktig hvilket bånd capoen skal på: leser du
         * i G mens bandet spiller i A, gir capo på 2. bånd riktig klang.
         * Leser du HØYERE enn bandet kan capo ikke hjelpe, og da sier vi bare
         * hva bandet spiller i.
         */
        function oppdaterCapo() {
            var hint = boks.querySelector('[data-capo-hint]');
            if (!hint) return;
            if (modus === 'nashville' || !Akkordteori.tonika(bandToneart) || valgtToneart === bandToneart) {
                hint.hidden = true;
                return;
            }
            var opp = Akkordteori.avstand(valgtToneart, bandToneart); // 0-11 oppover
            var tekst = TEKST.bandetSpiller.replace('{toneart}', bandToneart);
            // Over 7 bånd er capo i praksis ubrukelig — da er det tydeligere
            // bare å si hva bandet spiller i.
            if (opp >= 1 && opp <= 7) tekst = TEKST.capo.replace('{n}', opp) + ' · ' + tekst;
            hint.textContent = '🎸 ' + tekst;
            hint.hidden = false;
        }

        function oppdaterMinToneartKnapp() {
            var knapp = boks.querySelector('[data-min-toneart]');
            if (!knapp) return;
            if (egenToneart) {
                knapp.hidden = false;
                knapp.classList.add('aktiv');
                knapp.textContent = TEKST.minToneartFjern;
            } else if (valgtToneart !== bandToneart) {
                // Tilby å huske valget først når man faktisk har valgt noe annet.
                knapp.hidden = false;
                knapp.classList.remove('aktiv');
                knapp.textContent = TEKST.minToneart;
            } else {
                knapp.hidden = true;
            }
        }

        var minToneartKnapp = boks.querySelector('[data-min-toneart]');
        if (minToneartKnapp && minToneartUrl) {
            minToneartKnapp.addEventListener('click', function () {
                var ny = egenToneart ? '' : valgtToneart;
                fetch(minToneartUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    credentials: 'same-origin',
                    body: 'csrf=' + encodeURIComponent(CSRF) + '&toneart=' + encodeURIComponent(ny),
                }).then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
                    if (!data) return;
                    egenToneart = data.toneart || '';
                    // Standardvisningen følger preferansen: «tilbakestill» skal
                    // ta deg til DIN toneart når du har en, ellers til bandets.
                    standardVisning = egenToneart || bandToneart;
                    if (!egenToneart) { valgtToneart = bandToneart; velger.value = normalisertNavn(bandToneart); }
                    tegn();
                }).catch(function () { /* uendret ved nettverksfeil */ });
            });
        }

        boks.querySelectorAll('[data-modus]').forEach(function (knapp) {
            knapp.addEventListener('click', function () {
                boks.querySelectorAll('[data-modus]').forEach(function (k) { k.classList.remove('aktiv'); });
                knapp.classList.add('aktiv');
                modus = knapp.dataset.modus;
                tegn();
            });
        });
        velger.addEventListener('change', function () { valgtToneart = velger.value; tegn(); });
        tilbakestill.addEventListener('click', function () {
            valgtToneart = standardVisning;
            velger.value = normalisertNavn(standardVisning);
            tegn();
        });
        boks.querySelector('[data-vis-grep]').addEventListener('click', function (e) {
            visGrep = !visGrep;
            e.currentTarget.classList.toggle('aktiv', visGrep);
            tegn();
        });

        tegn();
    });

    /** Lite gripebrett-diagram som SVG. */
    function lagGrepSvg(navn, diagram) {
        var BAND = 5, BREDDE = 62, HOYDE = 78, X0 = 11, Y0 = 26, DX = 8, DY = 9;
        var svgNS = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('viewBox', '0 0 ' + BREDDE + ' ' + HOYDE);
        svg.setAttribute('class', 'stand-grep');

        function el(navn, attr) {
            var e = document.createElementNS(svgNS, navn);
            Object.keys(attr).forEach(function (k) { e.setAttribute(k, attr[k]); });
            return e;
        }

        var tittel = el('text', { x: BREDDE / 2, y: 10, 'text-anchor': 'middle', class: 'stand-grep-navn' });
        tittel.textContent = navn;
        svg.appendChild(tittel);

        // Barré-grep starter ikke på båndstav 0 — vis hvilket bånd vi er på.
        var start = diagram.barre || 1;
        if (start > 1) {
            var merke = el('text', { x: 2, y: Y0 + 7, class: 'stand-grep-band' });
            merke.textContent = start;
            svg.appendChild(merke);
        }

        for (var s = 0; s < 6; s++) {
            svg.appendChild(el('line', { x1: X0 + s * DX, y1: Y0, x2: X0 + s * DX, y2: Y0 + BAND * DY, class: 'stand-grep-strek' }));
        }
        for (var b = 0; b <= BAND; b++) {
            svg.appendChild(el('line', { x1: X0, y1: Y0 + b * DY, x2: X0 + 5 * DX, y2: Y0 + b * DY, class: 'stand-grep-strek' }));
        }

        diagram.posisjoner.forEach(function (band, i) {
            var x = X0 + i * DX;
            if (band === -1 || band === 0) {
                var tegn = el('text', { x: x, y: Y0 - 3, 'text-anchor': 'middle', class: 'stand-grep-apen' });
                tegn.textContent = band === -1 ? '×' : '○';
                svg.appendChild(tegn);
                return;
            }
            var rel = band - start + 1;
            if (rel < 1 || rel > BAND) return;
            svg.appendChild(el('circle', { cx: x, cy: Y0 + rel * DY - DY / 2, r: 3, class: 'stand-grep-prikk' }));
        });

        if (diagram.barre) {
            svg.appendChild(el('rect', {
                x: X0 + diagram.barreFra * DX - 3, y: Y0 + DY / 2 - 2.5,
                width: (5 - diagram.barreFra) * DX + 6, height: 5, rx: 2.5, class: 'stand-grep-barre',
            }));
        }
        return svg;
    }
})();

// ---------- Flere lydspor i takt (klikkespor + stems) ----------
(function () {
    document.querySelectorAll('[data-lydgruppe]').forEach(function (gruppe) {
        var spor = Array.from(gruppe.querySelectorAll('[data-lydspor]'));
        var knapp = gruppe.querySelector('[data-spill-alle]');
        if (spor.length < 2 || !knapp) return;

        var tidEl = gruppe.querySelector('[data-flerspor-tid]');
        var master = spor[0]; // fasit for posisjon; de andre justeres mot denne
        var spiller = false;

        function settTid(sek) {
            var m = Math.floor(sek / 60), s = Math.floor(sek % 60);
            tidEl.textContent = m + ':' + String(s).padStart(2, '0');
        }

        function start() {
            spiller = true;
            knapp.textContent = TEKST.lydStopp;
            knapp.classList.add('aktiv');
            // Alle settes til samme posisjon FØR de startes — ellers spriker de
            // med det de tilfeldigvis sto på fra før.
            spor.forEach(function (a) { a.currentTime = master.currentTime; a.play(); });
        }
        function stopp() {
            spiller = false;
            knapp.textContent = TEKST.lydSpillAlle;
            knapp.classList.remove('aktiv');
            spor.forEach(function (a) { a.pause(); });
        }
        knapp.addEventListener('click', function () { spiller ? stopp() : start(); });

        /**
         * Nettleseren garanterer ikke at flere <audio> holder følge — de
         * driver fra hverandre med titalls millisekunder over tid, og et
         * klikkespor som ligger etter bassen er verre enn ikke noe klikkespor.
         * Derfor dras sporene tilbake til master hvis avviket blir hørbart.
         */
        setInterval(function () {
            if (!spiller) return;
            settTid(master.currentTime);
            spor.forEach(function (a) {
                if (a === master || a.paused) return;
                if (Math.abs(a.currentTime - master.currentTime) > 0.08) {
                    a.currentTime = master.currentTime;
                }
            });
        }, 500);

        // Demping per spor. Volum 0 framfor `muted`, slik at sporet fortsatt
        // spilles av og holder seg i takt — en pauset lyd ville sakket akterut.
        gruppe.querySelectorAll('[data-demp]').forEach(function (dempKnapp) {
            var rad = dempKnapp.closest('.stand-fil-rad');
            var lyd = rad.querySelector('[data-lydspor]');
            dempKnapp.addEventListener('click', function () {
                var dempet = lyd.volume === 0;
                lyd.volume = dempet ? 1 : 0;
                dempKnapp.classList.toggle('aktiv', !dempet);
            });
        });

        // Spoler man i ett spor, følger de andre etter.
        master.addEventListener('seeked', function () {
            spor.forEach(function (a) { if (a !== master) a.currentTime = master.currentTime; });
        });
    });
})();
