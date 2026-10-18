/**
 * @-omtaler i tekstfelt: skriv @, få en liste over folk i organisasjonen,
 * velg med piltaster eller klikk.
 *
 * Bakgrunnen: serveren har alltid tålt @navn, men det fantes ingen måte å se
 * HVEM man kunne tagge eller om taggen traff. Bommet man på navnet, skjedde
 * det ingenting — uten feilmelding. Denne velgeren setter inn navnet nøyaktig
 * slik serveren kjenner det, så taggen treffer hver gang.
 *
 * Serveren tolker teksten på nytt uansett (src/omtaler.js) — denne filen er
 * ren hjelp til å skrive, ikke noe man kan omgå for å tagge feil person.
 */
(function () {
    var LISTE_ID = 'omtale-forslag';

    function personerFra(el) {
        try {
            return JSON.parse(el.dataset.personer || '[]');
        } catch (e) {
            return [];
        }
    }

    function lagBoks() {
        var boks = document.getElementById(LISTE_ID);
        if (boks) return boks;
        boks = document.createElement('ul');
        boks.id = LISTE_ID;
        boks.className = 'omtale-forslag';
        boks.hidden = true;
        document.body.appendChild(boks);
        return boks;
    }

    function koble(felt) {
        var personer = personerFra(felt);
        if (personer.length === 0) return;

        var boks = lagBoks();
        var treff = [];
        var valgt = 0;
        var startPos = -1;

        function lukk() {
            boks.hidden = true;
            startPos = -1;
            treff = [];
        }

        function tegn() {
            boks.innerHTML = '';
            treff.forEach(function (p, i) {
                var li = document.createElement('li');
                li.textContent = p.navn;
                li.className = i === valgt ? 'aktiv' : '';
                // mousedown, ikke click: click kommer etter blur, og da har
                // feltet allerede mistet fokus og markørposisjonen.
                li.addEventListener('mousedown', function (e) {
                    e.preventDefault();
                    settInn(p);
                });
                boks.appendChild(li);
            });
            var r = felt.getBoundingClientRect();
            boks.style.left = window.scrollX + r.left + 'px';
            boks.style.top = window.scrollY + r.bottom + 4 + 'px';
            boks.style.minWidth = Math.min(r.width, 320) + 'px';
            boks.hidden = treff.length === 0;
        }

        function settInn(person) {
            var verdi = felt.value;
            var slutt = felt.selectionStart;
            felt.value = verdi.slice(0, startPos) + '@' + person.navn + ' ' + verdi.slice(slutt);
            var ny = startPos + person.navn.length + 2;
            felt.setSelectionRange(ny, ny);
            lukk();
            felt.focus();
        }

        /** Finner en pågående @-skriving rett før markøren. */
        function sokeord() {
            var pos = felt.selectionStart;
            var tekst = felt.value.slice(0, pos);
            var at = tekst.lastIndexOf('@');
            if (at === -1) return null;
            // @ må stå først eller etter et skilletegn — ikke midt i en e-post.
            if (at > 0 && /[\w.@-]/.test(tekst[at - 1])) return null;
            var etter = tekst.slice(at + 1);
            // Navn kan ha ett mellomrom (fornavn etternavn); mer enn det er
            // vanlig tekst, ikke et navn man holder på å skrive.
            if (etter.split(' ').length > 2 || etter.indexOf('\n') !== -1) return null;
            return { at: at, ord: etter };
        }

        felt.addEventListener('input', function () {
            var s = sokeord();
            if (!s) return lukk();
            startPos = s.at;
            var q = s.ord.toLowerCase();
            treff = personer
                .filter(function (p) {
                    return q === '' || p.navn.toLowerCase().indexOf(q) !== -1;
                })
                .slice(0, 6);
            valgt = 0;
            tegn();
        });

        felt.addEventListener('keydown', function (e) {
            if (boks.hidden || treff.length === 0) return;
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                valgt = (valgt + 1) % treff.length;
                tegn();
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                valgt = (valgt - 1 + treff.length) % treff.length;
                tegn();
            } else if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                settInn(treff[valgt]);
            } else if (e.key === 'Escape') {
                lukk();
            }
        });

        felt.addEventListener('blur', function () {
            setTimeout(lukk, 120);
        });
    }

    document.querySelectorAll('[data-omtale]').forEach(koble);
})();
