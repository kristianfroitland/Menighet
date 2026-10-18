/**
 * Akkordteori: ChordPro-parsing, transponering, Nashville-tall og oppsett av
 * akkordark for visning.
 *
 * Filen kjører BÅDE i nettleseren (som global `Akkordteori`) og i Node
 * (`require`) — med vilje. Transponering er den ene delen av appen der to
 * parallelle implementasjoner ville vært direkte farlig: viste serveren
 * «A#m7» og klienten «Bm7» for samme akkord, ville en musiker midt i en sang
 * ikke ha noen måte å vite hvilken som er riktig. Én implementasjon kan ikke
 * drifte fra seg selv, og med denne pakkingen kan den også testes i Node
 * (se scripts/test-chordpro.js) uten en nettleser.
 */
(function (root, fabrikk) {
    var api = fabrikk();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Akkordteori = api;
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var HALVTONER = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
    var SKARPE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    var FLATE = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

    // Tonearter som tradisjonelt skrives med b-fortegn. Alt annet får #.
    // Uten dette ville en transponering til Eb gitt «D#», som er teknisk
    // samme tone, men noe ingen skriver i et akkordark.
    var FLATE_TONEARTER = ['F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb',
                           'Dm', 'Gm', 'Cm', 'Fm', 'Bbm', 'Ebm', 'Abm'];

    // Kromatisk, ikke diatonisk: en lånt akkord eller mellomdominant (f.eks.
    // B7 i G) må få «#3» og ikke feile. Et 7-trinns oppslag ville ikke hatt
    // noe svar for de fem tonene utenfor skalaen.
    var GRADER = ['1', 'b2', '2', 'b3', '3', '4', 'b5', '5', 'b6', '6', 'b7', '7'];

    /** ♯/♭ fra kopiert tekst (OnSong-eksport o.l.) gjøres om til # og b. */
    function normaliserTegn(tekst) {
        return String(tekst || '').replace(/♯/g, '#').replace(/♭/g, 'b');
    }

    /**
     * Deler en akkord i grunntone, kvalitet og eventuell basstone.
     *
     * Fortegnet fanges KUN rett etter bokstaven. Ellers ville «Fm7b5» blitt
     * lest som om «b5» hørte til grunntonen, og transponering ville ødelagt
     * akkorden. Alt etter grunntonen er kvalitet og røres aldri.
     */
    function delOpp(akkord) {
        var tekst = normaliserTegn(akkord).trim();
        if (!tekst) return null;

        var bass = null;
        var skille = tekst.match(/^(.*)\/([A-G][#b]?)$/);
        if (skille) {
            tekst = skille[1];
            bass = skille[2];
        }

        var treff = tekst.match(/^([A-G])([#b]?)(.*)$/);
        if (!treff) return null;
        return { grunntone: treff[1] + treff[2], kvalitet: treff[3], bass: bass };
    }

    /** Halvtoner over C, eller null hvis dette ikke er en tone. */
    function tilHalvtone(tone) {
        var treff = normaliserTegn(tone).match(/^([A-G])([#b]?)$/);
        if (!treff) return null;
        var verdi = HALVTONER[treff[1]];
        if (treff[2] === '#') verdi++;
        if (treff[2] === 'b') verdi--;
        return ((verdi % 12) + 12) % 12;
    }

    function brukerFlate(toneart) {
        return FLATE_TONEARTER.indexOf(normaliserTegn(toneart).trim()) !== -1;
    }

    function toneNavn(halvtone, flate) {
        return (flate ? FLATE : SKARPE)[((halvtone % 12) + 12) % 12];
    }

    /** Grunntonen i en toneart — «Am» → «A». */
    function tonika(toneart) {
        var t = normaliserTegn(toneart).trim();
        var treff = t.match(/^([A-G][#b]?)/);
        return treff ? treff[1] : null;
    }

    function erMoll(toneart) {
        return /^[A-G][#b]?m(?!aj)/.test(normaliserTegn(toneart).trim());
    }

    /**
     * Flytter én akkord et gitt antall halvtoner. `malToneart` avgjør bare om
     * resultatet skrives med kryss eller b.
     */
    function transponerAkkord(akkord, halvtoner, malToneart) {
        var deler = delOpp(akkord);
        if (!deler) return akkord;

        var flate = brukerFlate(malToneart);
        var grunn = tilHalvtone(deler.grunntone);
        if (grunn === null) return akkord;

        var ut = toneNavn(grunn + halvtoner, flate) + deler.kvalitet;
        if (deler.bass) {
            var bass = tilHalvtone(deler.bass);
            if (bass !== null) ut += '/' + toneNavn(bass + halvtoner, flate);
        }
        return ut;
    }

    /** Antall halvtoner fra én toneart til en annen. */
    function avstand(fraToneart, tilToneart) {
        var fra = tilHalvtone(tonika(fraToneart));
        var til = tilHalvtone(tonika(tilToneart));
        if (fra === null || til === null) return 0;
        return ((til - fra) % 12 + 12) % 12;
    }

    /**
     * Nashville-tall relativt til tonearten.
     *
     * Moll-tonearter nummereres fra sangens EGEN grunntone (Am i Am = «1m»),
     * ikke fra relativ dur («6m»). Den strengt tradisjonelle NNS-konvensjonen
     * er den andre, men for frivillige musikere er «1» = «det sangen står i»
     * langt lettere å lese, og det er de som skal bruke dette.
     */
    function tilNashville(akkord, toneart) {
        var deler = delOpp(akkord);
        var grunnlag = tilHalvtone(tonika(toneart));
        if (!deler || grunnlag === null) return akkord;

        var grunn = tilHalvtone(deler.grunntone);
        if (grunn === null) return akkord;

        var ut = GRADER[((grunn - grunnlag) % 12 + 12) % 12] + deler.kvalitet;
        if (deler.bass) {
            var bass = tilHalvtone(deler.bass);
            if (bass !== null) ut += '/' + GRADER[((bass - grunnlag) % 12 + 12) % 12];
        }
        return ut;
    }

    // ---------- ChordPro-parsing ----------

    var DIREKTIV_TITTEL = ['title', 't'];
    var DIREKTIV_UNDERTITTEL = ['subtitle', 'st'];
    var DIREKTIV_KOMMENTAR = ['comment', 'c', 'comment_italic', 'ci'];
    var DIREKTIV_TONEART = ['key', 'k'];

    /**
     * Leser ChordPro-tekst til en struktur visningen kan tegne.
     *
     * Bevisst et lite utvalg av spesifikasjonen: `{title}`, `{subtitle}`,
     * `{comment}` og `{key}`. Alt annet i krøllparentes STRIPPES stille —
     * folk limer inn ekte eksporter fra OnSong og andre verktøy, og et
     * `{start_of_chorus}` som lekker ut som synlig tekst midt i sangen ser
     * ut som en feil i appen.
     */
    function parse(tekst) {
        var resultat = { tittel: null, undertittel: null, toneart: null, linjer: [] };
        var raa = normaliserTegn(tekst).replace(/\r\n?/g, '\n').split('\n');

        raa.forEach(function (linje) {
            var direktiv = linje.trim().match(/^\{\s*([a-zA-Z_]+)\s*:?\s*([^}]*)\}$/);
            if (direktiv) {
                var navn = direktiv[1].toLowerCase();
                var verdi = (direktiv[2] || '').trim();
                if (DIREKTIV_TITTEL.indexOf(navn) !== -1) resultat.tittel = verdi;
                else if (DIREKTIV_UNDERTITTEL.indexOf(navn) !== -1) resultat.undertittel = verdi;
                else if (DIREKTIV_TONEART.indexOf(navn) !== -1) resultat.toneart = verdi;
                else if (DIREKTIV_KOMMENTAR.indexOf(navn) !== -1) {
                    resultat.linjer.push({ type: 'kommentar', tekst: verdi });
                }
                // Alt annet: stilltiende ignorert (se kommentaren over).
                return;
            }

            if (linje.trim() === '') {
                resultat.linjer.push({ type: 'tom' });
                return;
            }

            resultat.linjer.push({ type: 'akkordlinje', segmenter: delILinjesegmenter(linje) });
        });

        return resultat;
    }

    /** «[G]Amazing [C]grace» → [{akkord:'G',tekst:'Amazing '},{akkord:'C',tekst:'grace'}] */
    function delILinjesegmenter(linje) {
        var segmenter = [];
        var monster = /\[([^\]]*)\]/g;
        var sist = 0;
        var treff;

        while ((treff = monster.exec(linje)) !== null) {
            var foran = linje.slice(sist, treff.index);
            if (foran) {
                // Tekst før den aller første akkorden hører til ingen akkord.
                if (segmenter.length === 0) segmenter.push({ akkord: null, tekst: foran });
                else segmenter[segmenter.length - 1].tekst += foran;
            }
            segmenter.push({ akkord: treff[1].trim(), tekst: '' });
            sist = monster.lastIndex;
        }

        var rest = linje.slice(sist);
        if (rest) {
            if (segmenter.length === 0) segmenter.push({ akkord: null, tekst: rest });
            else segmenter[segmenter.length - 1].tekst += rest;
        }
        return segmenter;
    }

    /**
     * Bygger de to tekstradene (akkorder over tekst) for én linje.
     *
     * Kollisjonshåndtering: står to akkorder tett («[G][C]» eller korte
     * stavelser), ville etikettene overlappet hverandre. Da skyves den neste
     * akkorden mot høyre, og tekstraden fylles med mellomrom slik at de to
     * radene fortsatt står rett under hverandre. Monospace-skrift er
     * forutsetningen for at tegnposisjon = visuell posisjon.
     */
    function tilRader(segmenter, omform) {
        var akkordRad = '';
        var tekstRad = '';

        segmenter.forEach(function (seg) {
            if (seg.akkord) {
                var etikett = omform ? omform(seg.akkord) : seg.akkord;
                // Minst ett mellomrom mellom to akkordetiketter.
                if (akkordRad.length > tekstRad.length) {
                    tekstRad += new Array(akkordRad.length - tekstRad.length + 1).join(' ');
                }
                while (akkordRad.length < tekstRad.length) akkordRad += ' ';
                akkordRad += etikett + ' ';
            }
            tekstRad += seg.tekst;
        });

        return { akkorder: akkordRad.replace(/\s+$/, ''), tekst: tekstRad.replace(/\s+$/, '') };
    }

    // ---------- Import fra «akkorder over tekst» (Ultimate Guitar o.l.) ----------

    /**
     * Er dette en ren akkordlinje?
     *
     * Kvaliteten sjekkes mot en LISTE av kjente byggeklosser, ikke mot en
     * tegnklasse. Ellers ville vanlige ord blitt lest som akkorder: «Bad»
     * begynner på B, «Cause» på C, «Age» på A. Med tokens må resten av ordet
     * bestå utelukkende av ting som faktisk finnes i akkordnavn, og da faller
     * de gjennom slik de skal.
     */
    var KVALITET = /^(?:maj|min|m|M|dim|aug|sus|add|alt|no|°|ø|Δ|\+|-|\d+|#|b|\(|\))*$/;

    function erAkkordOrd(ord) {
        var t = normaliserTegn(ord);
        // Taktstreker, gjentakelser og «no chord» står ofte i akkordlinjer.
        if (/^\|+$/.test(t) || /^x\d+$/i.test(t) || /^N\.?C\.?$/i.test(t)) return 'ekstra';
        var deler = t.match(/^([A-G][#b]?)(.*?)(?:\/([A-G][#b]?))?$/);
        if (!deler) return false;
        return KVALITET.test(deler[2]) ? 'akkord' : false;
    }

    function erAkkordlinje(linje) {
        var ord = String(linje || '').trim().split(/\s+/).filter(Boolean);
        if (ord.length === 0) return false;
        var minstEnEkte = false;
        for (var i = 0; i < ord.length; i++) {
            var type = erAkkordOrd(ord[i]);
            if (!type) return false;
            if (type === 'akkord') minstEnEkte = true;
        }
        return minstEnEkte;
    }

    /** Seksjonsoverskrift à la «[Verse 1]» eller «Chorus:» på egen linje. */
    function erSeksjonsoverskrift(linje) {
        var t = String(linje || '').trim();
        return /^\[[^\]]+\]$/.test(t) || /^[A-Za-zÆØÅæøå0-9 .'-]{1,30}:$/.test(t);
    }

    /**
     * Gjør «akkorder over tekst» om til ChordPro.
     *
     * Resultatet lagres i samme felt som alt annet, slik at transponering,
     * Nashville og grep virker uendret — dette er en KONVERTERER, ikke et
     * andre format å vedlikeholde.
     */
    function konverterTilChordPro(tekst) {
        var linjer = normaliserTegn(tekst).replace(/\r\n?/g, '\n').split('\n');
        var ut = [];

        for (var i = 0; i < linjer.length; i++) {
            var linje = linjer[i];

            if (linje.trim() === '') { ut.push(''); continue; }

            if (erSeksjonsoverskrift(linje)) {
                ut.push('{comment: ' + linje.trim().replace(/^\[|\]$/g, '').replace(/:$/, '') + '}');
                continue;
            }

            if (!erAkkordlinje(linje)) { ut.push(linje.replace(/\s+$/, '')); continue; }

            // Akkordlinje. Har den en tekstlinje under seg, flettes de sammen;
            // ellers er det et mellomspill og akkordene står for seg selv.
            var neste = linjer[i + 1];
            if (neste === undefined || neste.trim() === '' || erAkkordlinje(neste) || erSeksjonsoverskrift(neste)) {
                ut.push(akkorderIPosisjon(linje).map(function (a) { return '[' + a.akkord + ']'; }).join(' '));
                continue;
            }

            ut.push(flett(linje, neste));
            i++; // tekstlinjen er brukt opp
        }

        // Trekk sammen doble tomlinjer som oppstår underveis.
        return ut.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    }

    function akkorderIPosisjon(akkordlinje) {
        var funn = [];
        var monster = /\S+/g;
        var treff;
        while ((treff = monster.exec(akkordlinje)) !== null) {
            if (erAkkordOrd(treff[0]) === 'akkord') funn.push({ akkord: treff[0], kolonne: treff.index });
        }
        return funn;
    }

    /** Setter [akkord] inn i tekstlinjen på kolonnen akkorden sto over. */
    function flett(akkordlinje, tekstlinje) {
        var funn = akkorderIPosisjon(akkordlinje);
        if (funn.length === 0) return tekstlinje.replace(/\s+$/, '');

        var ut = '';
        var lest = 0;
        for (var i = 0; i < funn.length; i++) {
            var kol = Math.min(funn[i].kolonne, tekstlinje.length);
            // Bakoverhopp kan skje når to akkorder står tettere enn ordet
            // under dem er langt; da legges de rett etter hverandre.
            if (kol < lest) kol = lest;
            ut += tekstlinje.slice(lest, kol) + '[' + funn[i].akkord + ']';
            lest = kol;
        }
        ut += tekstlinje.slice(lest);
        return ut.replace(/\s+$/, '');
    }

    /**
     * Ser teksten ut til å være «akkorder over tekst» framfor ChordPro?
     * Brukes til å foreslå konvertering, ikke til å gjøre den automatisk.
     */
    function serUtSomAkkorderOverTekst(tekst) {
        var t = String(tekst || '');
        if (t.indexOf('[') !== -1 && /\[[A-G][#b]?[^\]]{0,10}\][^\s]/.test(t)) return false; // alt ChordPro
        var linjer = t.split(/\r\n?|\n/);
        for (var i = 0; i < linjer.length; i++) {
            if (erAkkordlinje(linjer[i])) return true;
        }
        return false;
    }

    // ---------- Seksjoner og spillerekkefølge ----------

    /**
     * Deler et parset ark i navngitte seksjoner ut fra {comment:}-linjene.
     *
     * Linjer FØR den første kommentaren havner i en seksjon uten navn, slik
     * at ingenting forsvinner i et ark som ikke er merket opp i det hele tatt.
     */
    function tilSeksjoner(parset) {
        var seksjoner = [];
        var naa = { navn: null, linjer: [] };
        parset.linjer.forEach(function (linje) {
            if (linje.type === 'kommentar') {
                if (naa.linjer.length > 0 || naa.navn !== null) seksjoner.push(naa);
                naa = { navn: linje.tekst, linjer: [] };
                return;
            }
            naa.linjer.push(linje);
        });
        if (naa.linjer.length > 0 || naa.navn !== null) seksjoner.push(naa);
        return seksjoner;
    }

    /** «Vers 1» og «vers  1» skal treffe hverandre. */
    function normaliserSeksjonsnavn(navn) {
        return String(navn || '').toLowerCase().replace(/\s+/g, ' ').trim();
    }

    /**
     * Setter arket sammen i den rekkefølgen sekvensen sier.
     *
     * En seksjon kan gjentas (refrenget kommer som regel flere ganger), og
     * navn i sekvensen som ikke finnes i arket hoppes over — en skrivefeil i
     * sekvensen skal ikke tømme skjermen midt i en sang. Er sekvensen tom
     * eller treffer ingenting, brukes arket slik det står.
     */
    function iSekvens(parset, sekvens) {
        var deler = String(sekvens || '').split(',').map(function (d) { return d.trim(); }).filter(Boolean);
        if (deler.length === 0) return parset;

        var seksjoner = tilSeksjoner(parset);
        var kart = {};
        seksjoner.forEach(function (sek) {
            if (sek.navn) kart[normaliserSeksjonsnavn(sek.navn)] = sek;
        });

        var linjer = [];
        var traff = 0;
        deler.forEach(function (navn) {
            var sek = kart[normaliserSeksjonsnavn(navn)];
            if (!sek) return;
            traff++;
            linjer.push({ type: 'kommentar', tekst: sek.navn });
            sek.linjer.forEach(function (l) { linjer.push(l); });
            linjer.push({ type: 'tom' });
        });

        if (traff === 0) return parset;
        return { tittel: parset.tittel, undertittel: parset.undertittel, toneart: parset.toneart, linjer: linjer };
    }

    /** Alle unike akkorder i arket — grunnlag for akkorddiagram-stripen. */
    function akkorderIBruk(parset) {
        var sett = [];
        parset.linjer.forEach(function (linje) {
            if (linje.type !== 'akkordlinje') return;
            linje.segmenter.forEach(function (seg) {
                if (seg.akkord && sett.indexOf(seg.akkord) === -1) sett.push(seg.akkord);
            });
        });
        return sett;
    }

    return {
        parse: parse,
        delOpp: delOpp,
        tilHalvtone: tilHalvtone,
        tonika: tonika,
        erMoll: erMoll,
        brukerFlate: brukerFlate,
        transponerAkkord: transponerAkkord,
        avstand: avstand,
        tilNashville: tilNashville,
        tilRader: tilRader,
        akkorderIBruk: akkorderIBruk,
        erAkkordlinje: erAkkordlinje,
        konverterTilChordPro: konverterTilChordPro,
        serUtSomAkkorderOverTekst: serUtSomAkkorderOverTekst,
        tilSeksjoner: tilSeksjoner,
        iSekvens: iSekvens,
        SKARPE: SKARPE,
        FLATE: FLATE,
    };
});
