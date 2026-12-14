#!/usr/bin/env node
/**
 * Regresjonstest for akkordteorien (public/akkordteori.js).
 *
 * Dette er den ene delen av appen der en feil er både lett å innføre og
 * vanskelig å oppdage: et akkordark som viser «A#m7» der det skulle stått
 * «Bm7» ser helt normalt ut helt til en musiker står midt i en sang. Resten
 * av kodebasen fanges opp av manuell testing i nettleseren; musikkteori gjør
 * det ikke. Derfor ligger den her, kjørbar med `npm run test-chordpro`.
 */
const zlib = require('zlib');
const teori = require('../public/akkordteori');
const diagrammer = require('../public/akkorddiagrammer');
const ew = require('../src/easyworship');

let feil = 0;
let kjort = 0;

function sjekk(beskrivelse, faktisk, forventet) {
    kjort++;
    const a = JSON.stringify(faktisk);
    const b = JSON.stringify(forventet);
    if (a !== b) {
        feil++;
        console.error(`  FEIL: ${beskrivelse}\n        fikk      ${a}\n        forventet ${b}`);
    }
}

console.log('Transponering');
sjekk('D/F# opp 2 → E/G#', teori.transponerAkkord('D/F#', 2, 'E'), 'E/G#');
sjekk('G opp 2 → A', teori.transponerAkkord('G', 2, 'A'), 'A');
sjekk('G ned 2 → F', teori.transponerAkkord('G', -2, 'F'), 'F');
// b5 er kvalitet, ikke et fortegn på grunntonen — dette var hele grunnen til
// at grunntone-regexen kun fanger tegnet RETT etter bokstaven.
sjekk('Fm7b5 opp 1 → F#m7b5', teori.transponerAkkord('Fm7b5', 1, 'F#'), 'F#m7b5');
sjekk('C7#9 opp 2 → D7#9', teori.transponerAkkord('C7#9', 2, 'D'), 'D7#9');
sjekk('Cmaj7 opp 3 → Ebmaj7 (flat toneart)', teori.transponerAkkord('Cmaj7', 3, 'Eb'), 'Ebmaj7');
sjekk('Cmaj7 opp 3 → D#maj7 (skarp toneart)', teori.transponerAkkord('Cmaj7', 3, 'E'), 'D#maj7');
sjekk('over oktavgrensen: B opp 2 → C#', teori.transponerAkkord('B', 2, 'C#'), 'C#');
sjekk('unicode ♭ leses som b', teori.transponerAkkord('B♭', 1, 'B'), 'B');
sjekk('ugyldig akkord returneres urørt', teori.transponerAkkord('N.C.', 2, 'D'), 'N.C.');
sjekk('transponering 0 endrer ingenting', teori.transponerAkkord('Am7', 0, 'A'), 'Am7');

console.log('Avstand mellom tonearter');
sjekk('G → A er 2', teori.avstand('G', 'A'), 2);
sjekk('G → F er 10 (opp, ikke -2)', teori.avstand('G', 'F'), 10);
sjekk('Am → Cm er 3', teori.avstand('Am', 'Cm'), 3);

console.log('Nashville');
sjekk('G i G → 1', teori.tilNashville('G', 'G'), '1');
sjekk('C i G → 4', teori.tilNashville('C', 'G'), '4');
sjekk('Em i G → 6m', teori.tilNashville('Em', 'G'), '6m');
sjekk('B7 i G → 37 (B er 3. trinn, diatonisk)', teori.tilNashville('B7', 'G'), '37');
// Ikke-diatonisk: G-dur har F#, så en F blir b7. Et diatonisk 7-trinns
// oppslag ville ikke hatt noe svar her; den kromatiske tabellen gir «b7».
sjekk('F i G → b7 (ikke-diatonisk)', teori.tilNashville('F', 'G'), 'b7');
sjekk('Bb i G → b3 (lånt akkord)', teori.tilNashville('Bb', 'G'), 'b3');
sjekk('slash-bass omregnes også: D/F# i G → 5/7', teori.tilNashville('D/F#', 'G'), '5/7');
// Moll nummereres fra sangens egen grunntone, ikke relativ dur — men
// intervallene er dur-referert, så mollskalaen gir naturlig b3/b6/b7.
sjekk('Am i Am → 1m', teori.tilNashville('Am', 'Am'), '1m');
sjekk('Dm i Am → 4m', teori.tilNashville('Dm', 'Am'), '4m');
sjekk('E7 i Am → 57', teori.tilNashville('E7', 'Am'), '57');
sjekk('F i Am → b6 (dur-referert)', teori.tilNashville('F', 'Am'), 'b6');
sjekk('C i Am → b3', teori.tilNashville('C', 'Am'), 'b3');

console.log('Tonearts-hjelpere');
sjekk('tonika(Am) → A', teori.tonika('Am'), 'A');
sjekk('tonika(F#m) → F#', teori.tonika('F#m'), 'F#');
sjekk('erMoll(Am)', teori.erMoll('Am'), true);
sjekk('erMoll(Amaj7) er false', teori.erMoll('Amaj7'), false);
sjekk('erMoll(A) er false', teori.erMoll('A'), false);
sjekk('brukerFlate(Eb)', teori.brukerFlate('Eb'), true);
sjekk('brukerFlate(E) er false', teori.brukerFlate('E'), false);

console.log('ChordPro-parsing');
const parset = teori.parse(
    '{title: Testsang}\n' +
    '{key: G}\n' +
    '{start_of_chorus}\n' +
    '{comment: Rolig}\n' +
    '\n' +
    '[G]Amazing [C]grace\n'
);
sjekk('tittel leses', parset.tittel, 'Testsang');
sjekk('toneart leses', parset.toneart, 'G');
// Ukjente direktiver skal forsvinne helt, ikke vises som tekst.
sjekk('ukjent direktiv strippes', JSON.stringify(parset).indexOf('start_of_chorus'), -1);
sjekk('kommentar beholdes', parset.linjer[0], { type: 'kommentar', tekst: 'Rolig' });
sjekk('tom linje beholdes', parset.linjer[1].type, 'tom');
sjekk('segmenter', parset.linjer[2].segmenter, [
    { akkord: 'G', tekst: 'Amazing ' },
    { akkord: 'C', tekst: 'grace' },
]);

const foranTekst = teori.parse('Amazing [C]grace');
sjekk('tekst før første akkord', foranTekst.linjer[0].segmenter[0], { akkord: null, tekst: 'Amazing ' });

sjekk('akkorderIBruk er unike', teori.akkorderIBruk(teori.parse('[G]a [C]b [G]c')), ['G', 'C']);

console.log('Oppsett i to rader');
const rader = teori.tilRader(teori.parse('[G]Amazing [C]grace').linjer[0].segmenter);
sjekk('tekstrad', rader.tekst, 'Amazing grace');
sjekk('akkordrad står over riktig stavelse', rader.akkorder, 'G       C');

// Kollisjon: to akkorder rett etter hverandre uten tekst mellom. Uten
// utskyving ville etikettene overlappet og blitt uleselige.
const trangt = teori.tilRader(teori.parse('[G][C]hei').linjer[0].segmenter);
sjekk('kollisjon skyves ut', trangt.akkorder, 'G C');
// «C» står på kolonne 2, og «h» i teksten står på kolonne 2 — altså rett
// under hverandre. «G» har ingen tekst under seg, den kommer før første ord.
sjekk('kollisjon: teksten forskyves tilsvarende', trangt.tekst, '  hei');

// Lang akkordetikett må skyve den neste ut, ikke bli overskrevet.
const lang = teori.tilRader(teori.parse('[Cmaj7]a[G]b').linjer[0].segmenter);
sjekk('lang etikett skyver neste', lang.akkorder, 'Cmaj7 G');

console.log('Import: akkorder over tekst');
// Gjenkjenning. De negative er poenget: vanlige ord som BEGYNNER på en
// tonebokstav må ikke leses som akkorder.
[['G  C  D', true], ['Am7 F Cmaj7 G/B', true], ['| G | C |', true], ['N.C. x2 G', true],
 ['Bad moon rising', false], ['Cause I said so', false], ['Age before beauty', false],
 ['Be still my soul', false], ['A man walked in', false], ['Dad and mum', false],
 ['Amazing how it works', false], ['Add more salt', false], ['', false],
].forEach(([linje, forventet]) => sjekk('erAkkordlinje ' + JSON.stringify(linje), teori.erAkkordlinje(linje), forventet));

// Fletting: akkorden skal havne foran stavelsen den sto over.
//            0123456  -> «C» står på kolonne 6, som er «t» i «tre»
sjekk('fletter akkorder inn i teksten',
    teori.konverterTilChordPro('G     C\nen to tre fire'),
    '[G]en to [C]tre fire');

// Står akkorden midt i et ord i kilden, skal den bli stående der — vi skal
// ikke gjette oss til nærmeste ordgrense og flytte den.
sjekk('akkord midt i et ord beholder posisjonen',
    teori.konverterTilChordPro('G       C\nen to tre fire'),
    '[G]en to tr[C]e fire');

sjekk('seksjonsoverskrift blir kommentar',
    teori.konverterTilChordPro('[Verse 1]\nG\nen to'),
    '{comment: Verse 1}\n[G]en to');

sjekk('overskrift med kolon blir kommentar',
    teori.konverterTilChordPro('Chorus:\nG\nen to'),
    '{comment: Chorus}\n[G]en to');

// Akkordlinje uten tekst under = mellomspill, akkordene står alene.
sjekk('mellomspill beholdes uten tekst',
    teori.konverterTilChordPro('G C D\n\nen to'),
    '[G] [C] [D]\n\nen to');

// Akkorder som står tettere enn ordet under er langt skal ikke hoppe bakover.
sjekk('tette akkorder legges etter hverandre',
    teori.konverterTilChordPro('G C\nen'),
    '[G]en[C]');

sjekk('ren tekst uten akkorder er urørt',
    teori.konverterTilChordPro('bare en vanlig linje'),
    'bare en vanlig linje');

// Selve poenget: resultatet skal kunne transponeres som alt annet.
const importert = teori.konverterTilChordPro('G     C\nen to tre fire');
const somRader = teori.tilRader(teori.parse(importert).linjer[0].segmenter,
    (a) => teori.transponerAkkord(a, 2, 'A'));
sjekk('importert ark lar seg transponere', somRader.akkorder, 'A     D');
sjekk('… og teksten står uendret under', somRader.tekst, 'en to tre fire');

sjekk('gjenkjenner at ChordPro IKKE trenger konvertering',
    teori.serUtSomAkkorderOverTekst('[G]en to [C]tre'), false);
sjekk('gjenkjenner at akkorder-over-tekst trenger konvertering',
    teori.serUtSomAkkorderOverTekst('G   C\nen to'), true);

console.log('Seksjoner og sekvens');
const medSeksjoner = teori.parse(
    '{comment: Intro}\n[G]\n{comment: Vers 1}\nen to\n{comment: Refreng}\ntre fire'
);
sjekk('deler i navngitte seksjoner',
    teori.tilSeksjoner(medSeksjoner).map((s) => s.navn), ['Intro', 'Vers 1', 'Refreng']);

// Linjer før første overskrift skal ikke forsvinne.
sjekk('umerket start blir en seksjon uten navn',
    teori.tilSeksjoner(teori.parse('en to\n{comment: Vers}\ntre')).map((s) => s.navn), [null, 'Vers']);

// Refrenget kommer som regel flere ganger — seksjoner må kunne gjentas.
const sekvensert = teori.iSekvens(medSeksjoner, 'Vers 1, Refreng, Refreng');
sjekk('sekvensen styrer rekkefølgen og gjentar',
    sekvensert.linjer.filter((l) => l.type === 'kommentar').map((l) => l.tekst),
    ['Vers 1', 'Refreng', 'Refreng']);

sjekk('ulik skrivemåte treffer likevel',
    teori.iSekvens(medSeksjoner, 'vers  1').linjer.filter((l) => l.type === 'kommentar').map((l) => l.tekst),
    ['Vers 1']);

// En skrivefeil i sekvensen skal ikke tømme skjermen midt i en sang.
sjekk('ukjent navn hoppes over',
    teori.iSekvens(medSeksjoner, 'Vers 1, Finnesikke').linjer.filter((l) => l.type === 'kommentar').map((l) => l.tekst),
    ['Vers 1']);
sjekk('treffer sekvensen ingenting, brukes arket som det er',
    teori.iSekvens(medSeksjoner, 'Bare tull').linjer.length, medSeksjoner.linjer.length);
sjekk('tom sekvens endrer ingenting',
    teori.iSekvens(medSeksjoner, '').linjer.length, medSeksjoner.linjer.length);

console.log('Akkorddiagrammer');
const g = diagrammer.finn('G', '');
sjekk('G finnes', Array.isArray(g && g.posisjoner), true);
sjekk('G har 6 strenger', g.posisjoner.length, 6);
const fm = diagrammer.finn('F', 'm');
sjekk('Fm finnes (barré-fallback)', Array.isArray(fm && fm.posisjoner), true);
sjekk('Fm har barré', typeof fm.barre, 'number');
sjekk('ukjent kvalitet gir null', diagrammer.finn('C', 'add9#11'), null);
sjekk('ugyldig grunntone gir null', diagrammer.finn('H', ''), null);
diagrammer.KVALITETER.forEach(function (kv) {
    ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'].forEach(function (rot) {
        const d = diagrammer.finn(rot, kv === 'dur' ? '' : kv);
        sjekk(`diagram finnes for ${rot}${kv}`, !!(d && d.posisjoner.length === 6), true);
    });
});

console.log('EasyWorship: lysbilder fra ChordPro');
sjekk('seksjonsnavn blir EWs etiketter (hurtigtastene virker bare med dem)',
    ['Vers 1', 'refreng', 'Refreng 2', 'Bro', 'Pre-chorus', 'Forrefreng', 'Outro', 'Приспів', 'Verse  3'].map(ew.ewEtikett),
    ['Verse 1', 'Chorus', 'Chorus 2', 'Bridge', 'Pre-Chorus', 'Pre-Chorus', 'Ending', 'Chorus', 'Verse 3']);
sjekk('et ord som bare BEGYNNER likt, står som det står',
    ['Versjon', 'Brother', 'Mellomspill', 'Vers 1 (alle)'].map(ew.ewEtikett), ['Versjon', 'Brother', 'Mellomspill', 'Vers 1 (alle)']);

const ewArk = [
    '{title: Prøvesang}', '{start_of_verse}', '{comment: Vers 1}', '[G]Første [C]linje', 'Ama[D]zing', '[G] [C] [D]', '{end_of_verse}',
    '{comment: Refreng}', 'R1', 'R2', '', 'R3',
    '{comment: Bro}', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8',
].join('\n');
const lysbilder = ew.lagLysbilder(ewArk, '');
sjekk('akkorder bort, ord som var delt av en akkord blir hele, ren akkordlinje og direktiver forsvinner',
    lysbilder[0], { etikett: 'Verse 1', linjer: ['Første linje', 'Amazing'] });
sjekk('én strofe per lysbilde (tom linje deler), etiketten bare på det første',
    lysbilder.slice(1, 3), [{ etikett: 'Chorus', linjer: ['R1', 'R2'] }, { etikett: '', linjer: ['R3'] }]);
sjekk(`over ${ew.MAKS_LINJER} linjer deles strofen jevnt (8 → 4 + 4)`,
    lysbilder.slice(3).map((l) => [l.etikett, l.linjer.length]), [['Bridge', 4], ['', 4]]);
sjekk('7 linjer → 4 + 3, 6 linjer står samlet',
    [ew.lagLysbilder('1\n2\n3\n4\n5\n6\n7').map((l) => l.linjer.length), ew.lagLysbilder('1\n2\n3\n4\n5\n6').map((l) => l.linjer.length)], [[4, 3], [6]]);
sjekk('arrangementets spillerekkefølge følges, refrenget gjentas',
    ew.lagLysbilder(ewArk, 'Refreng, Vers 1, Refreng').map((l) => l.etikett), ['Chorus', '', 'Verse 1', 'Chorus', '']);
sjekk('umerket tekst får ingen etikett; tom tekst gir ingen lysbilder',
    [ew.lagLysbilder('en\nto'), ew.lagLysbilder(''), ew.lagLysbilder(null)], [[{ etikett: '', linjer: ['en', 'to'] }], [], []]);

console.log('EasyWorship: RTF');
sjekk('\\ { } escapes, æøå som \\uN?, utenfor BMP som to negative, styretegn blir mellomrom',
    ew.rtfTekst('a\\b{c}d æøÅ 😀\tx'), 'a\\\\b\\{c\\}d \\u230?\\u248?\\u197? \\u-10179?\\u-8704? x');
const rtf = ew.lagRtf({ etikett: 'Verse 1', linjer: ['Hei {du}', 'Blå'] });
sjekk('etiketten er et skjult avsnitt først, så én linje per avsnitt, CRLF som EW',
    rtf.split('\r\n'), [
        '{\\rtf1\\ansi\\deff0\\sdeasyworship2', '{\\fonttbl{\\f0 Tahoma;}}', '{\\colortbl ;}',
        '{\\pard\\sdparawysiwghidden\\qc\\qdef\\sdewparatemplatestyle102\\plain\\sdewtemplatestyle102\\fs40{\\*\\sdfsreal 20}{\\*\\sdfsdef 20}\\sdfsauto Verse 1\\par}',
        '{\\pard\\qc\\qdef\\sdewparatemplatestyle101\\plain\\sdewtemplatestyle101\\fs40{\\*\\sdfsreal 20}{\\*\\sdfsdef 20}\\sdfsauto Hei \\{du\\}\\par}',
        '{\\pard\\qc\\qdef\\sdewparatemplatestyle101\\plain\\sdewtemplatestyle101\\fs40{\\*\\sdfsreal 20}{\\*\\sdfsdef 20}\\sdfsauto Bl\\u229?\\par}',
        '}']);
sjekk('uten etikett: ikke noe skjult avsnitt', ew.lagRtf({ etikett: '', linjer: ['x'] }).includes('sdparawysiwghidden'), false);

console.log('EasyWorship: sangene i et møte');
const ewMote = { kjoreplan: [
    { type: 'velkomst', tittel: 'Velkommen' },
    { type: 'sang', tittel: 'Med tekst', artist: 'Ærlig Ørn', ccliNummer: '7654321', chordproTekst: '{comment: Vers}\nen', arrangementSekvens: '' },
    { type: 'annet', tittel: 'Spesialnummer', chordproTekst: 'linje' },
    { type: 'sang', tittel: 'Uten tekst', chordproTekst: '' },
] };
const ewSanger = ew.sangerFraMote(ewMote);
sjekk('sangpunkter og punkter med akkordark, i kjøreplanens rekkefølge',
    ewSanger.map((s) => s.tittel), ['Med tekst', 'Spesialnummer', 'Uten tekst']);
sjekk('artist og CCLI følger med', [ewSanger[0].artist, ewSanger[0].ccli], ['Ærlig Ørn', '7654321']);
sjekk('en sang uten tekst får ett lysbilde med tittelen', ewSanger[2].lysbilder, [{ etikett: '', linjer: ['Uten tekst'] }]);
// Bolker (v1.106): bolken selv er ingen sang og hoppes over, sangene i den står i rekkefølge.
sjekk('en bolk hoppes over, sangene i den er med', ew.sangerFraMote({ kjoreplan: [
    { type: 'bolk', tittel: 'Lovsang', chordproTekst: '', innhold: { antall: 2, minutter: 12 } },
    { type: 'sang', tittel: 'Store Gud', chordproTekst: 'a', bolkId: 1 },
    { type: 'sang', tittel: 'Hosianna', chordproTekst: '', bolkId: 1 },
    { type: 'bolk', tittel: 'Tom bolk med tekst', chordproTekst: 'skal ikke med' },
] }).map((s) => s.tittel), ['Store Gud', 'Hosianna']);

/** Pakker ut én oppføring fra en zip (lokale hoder, slik zip.js skriver dem). */
function fraZip(buffer) {
    const oppforinger = {};
    let pos = 0;
    while (buffer.readUInt32LE(pos) === 0x04034b50) {
        const metode = buffer.readUInt16LE(pos + 8);
        const crc = buffer.readUInt32LE(pos + 14);
        const pakket = buffer.readUInt32LE(pos + 18);
        const navnLengde = buffer.readUInt16LE(pos + 26);
        const ekstra = buffer.readUInt16LE(pos + 28);
        const navn = buffer.slice(pos + 30, pos + 30 + navnLengde).toString('utf8');
        const start = pos + 30 + navnLengde + ekstra;
        const data = buffer.slice(start, start + pakket);
        oppforinger[navn] = { metode, crc, data: metode === 8 ? zlib.inflateRawSync(data) : data };
        pos = start + pakket;
    }
    const attributter = {};
    for (let i = pos; i < buffer.length - 4; i++) {
        if (buffer.readUInt32LE(i) !== 0x02014b50) continue;
        const navnLengde = buffer.readUInt16LE(i + 28);
        attributter[buffer.slice(i + 46, i + 46 + navnLengde).toString('utf8')] = buffer.readUInt32LE(i + 38);
    }
    return { oppforinger, attributter };
}

(async () => {
    console.log('EasyWorship: databasen og fila');
    const { crc32 } = require('../src/zip');
    const SQL = await require('sql.js')();
    const naa = new Date();
    const fil = await ew.lagEwsx(ewSanger, { naa });
    const { oppforinger, attributter } = fraZip(fil);
    sjekk('fila: main.db og en tom «media»-oppføring merket som mappe, begge komprimert, riktig CRC',
        [Object.keys(oppforinger), attributter, oppforinger.media.data.length, oppforinger['main.db'].metode,
            oppforinger['main.db'].crc === crc32(oppforinger['main.db'].data)],
        [['main.db', 'media'], { 'main.db': 0x20, media: 0x10 }, 0, 8, true]);
    const fil2 = oppforinger['main.db'].data;
    sjekk('SQLite med sidestørrelse 1024 og gammelt journalformat (EW har SQLite 3.7.15)',
        [fil2.slice(0, 16).toString('latin1'), fil2.readUInt16BE(16), fil2[18], fil2[19], fil2.readUInt32BE(44)],
        ['SQLite format 3\0', 1024, 1, 1, 4]);

    const db = new SQL.Database(fil2);
    const rader = (sql, p) => { const r = db.exec(sql, p)[0]; return r ? r.values : []; };
    sjekk('integritetssjekken er ren', rader('PRAGMA integrity_check'), [['ok']]);
    const fasit = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'easyworship-skjema.sql'), 'utf8')
        .split('\n').filter((l) => !l.startsWith('--')).join('\n').split(/;\n/).map((s) => s.trim()).filter(Boolean)
        .map((s) => s.replace(/\n/g, '\r\n'));
    const lagret = rader("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name <> 'sqlite_sequence' ORDER BY rowid").map((r) => r[0]);
    sjekk('skjemaet er ordrett EWs eget, med CRLF og sorteringen UTF8_U_CI (64 setninger, 6 med sortering)',
        [lagret.length, lagret.filter((s) => s.includes('COLLATE UTF8_U_CI')).length, JSON.stringify(lagret) === JSON.stringify(fasit)], [64, 6, true]);
    let sorteringsfeil = '';
    try { db.exec("SELECT count(*) FROM presentation WHERE title = 'x'"); } catch (e) { sorteringsfeil = e.message; }
    sjekk('...og sorteringen er virkelig der (sql.js kjenner den ikke)', sorteringsfeil, 'no such collation sequence: UTF8_U_CI');
    sjekk('info: versjonen fila er lagret i', rader('SELECT version, version_min FROM info'), [['7.4.1.3', '6.5.1.0']]);
    sjekk('Global, EWs innebygde Color-tema og sangene i rekkefølge',
        rader('SELECT presentation_uid, presentation_type, group_level, order_index, title FROM presentation ORDER BY group_level DESC, order_index')
            .map((r) => r[0] === 'GLOBAL' || r[0] === '1-61A63BEE-5D72-4071-AFC6-C6F2D1C47095' ? r : ['(ny)', ...r.slice(1)]),
        [['GLOBAL', 11, 2, 0, 'Global'], ['1-61A63BEE-5D72-4071-AFC6-C6F2D1C47095', 13, 1, 0, 'Color'],
            ['(ny)', 6, 0, 0, 'Med tekst'], ['(ny)', 6, 0, 1, 'Spesialnummer'], ['(ny)', 6, 0, 2, 'Uten tekst']]);
    const [[uid, forfatter, ccli, endret]] = rader("SELECT presentation_uid, author, reference_number, typeof(modified_date) || ':' || modified_date FROM presentation WHERE order_index = 0 AND group_level = 0");
    const filetid = (BigInt(naa.getTime()) + 11644473600000n) * 10000n;
    sjekk('sangen: ny uid i EWs form, artist og CCLI, endret-tid som Windows FILETIME (heltall)',
        [/^1-[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/.test(uid), forfatter, ccli, endret], [true, 'Ærlig Ørn', '7654321', `integer:${filetid}`]);
    const colorId = rader("SELECT rowid FROM presentation WHERE presentation_type = 13")[0][0];
    sjekk('hvert sanglysbilde: tema Color/MASTER, layout 2083, og de fem elementene i EWs rekkefølge',
        rader(`SELECT s.theme_id = ?, s.theme_slide_uid, s.layout_flag,
                      (SELECT group_concat(element_uid, ',') FROM (SELECT element_uid FROM element WHERE slide_id = s.rowid ORDER BY order_index))
                 FROM slide s JOIN presentation p ON p.rowid = s.presentation_id
                WHERE p.presentation_type = 6 ORDER BY p.order_index, s.order_index`, [colorId]),
        ewSanger.flatMap((s) => s.lysbilder).map(() => [1, 'MASTER', 2083, 'BACKGROUND,AUDIO,CONTENT_SONG,COPYRIGHT,CONTENT_SCRIPTURE']));
    sjekk('teksten på lysbildene er RTF-en fra lagRtf, i rekkefølge',
        rader(`SELECT t.rtf FROM resource_text t JOIN element e ON e.foreground_resource_id = t.resource_id
                 JOIN slide s ON s.rowid = e.slide_id JOIN presentation p ON p.rowid = s.presentation_id
                WHERE e.element_uid = 'CONTENT_SONG' ORDER BY p.order_index, s.order_index`).map((r) => r[0]),
        ewSanger.flatMap((s) => s.lysbilder).map(ew.lagRtf));
    sjekk('Color-temaet: svart bakgrunn (EWs faste COLOR-ressurs)',
        rader(`SELECT r.resource_uid, r.resource_hash, c.color FROM element e JOIN slide s ON s.rowid = e.slide_id
                 JOIN resource r ON r.rowid = e.foreground_resource_id JOIN resource_color c ON c.resource_id = r.rowid
                WHERE s.presentation_id = ? AND e.element_uid = 'BACKGROUND'`, [colorId]), [['COLOR', 2016608113, 0]]);
    sjekk('Global har EWs fire lysbilder, uten egne innstillinger (bare Overrides-flaggene)',
        [rader("SELECT group_concat(slide_uid, ',') FROM (SELECT slide_uid FROM slide WHERE presentation_id = (SELECT rowid FROM presentation WHERE presentation_uid = 'GLOBAL') ORDER BY order_index)"),
            rader(`SELECT DISTINCT g.group_name FROM element_property p JOIN element_property_group g ON g.rowid = p.group_id
                     JOIN element e ON e.rowid = g.link_id JOIN slide s ON s.rowid = e.slide_id
                    WHERE s.presentation_id = (SELECT rowid FROM presentation WHERE presentation_uid = 'GLOBAL')`),
            rader('SELECT count(*) FROM presentation_property_global')],
        [[['MASTER,SONG,SCRIPTURE,PRESENTATION']], [['Overrides']], [[0]]]);
    sjekk('ingen bilder, video eller filer; hver ressurs har sin egen hash',
        [rader('SELECT count(*) FROM file'), rader('SELECT count(*) FROM resource WHERE resource_type NOT IN (6, 8, 13)'),
            rader('SELECT count(*) = count(DISTINCT resource_hash) FROM resource')], [[[0]], [[0]], [[1]]]);
    db.close();

    const tom = fraZip(await ew.lagEwsx([])).oppforinger['main.db'].data;
    const tomDb = new SQL.Database(tom);
    sjekk('et møte uten sanger gir en gyldig, tom timeplan', [tomDb.exec('PRAGMA integrity_check')[0].values, tomDb.exec('SELECT count(*) FROM presentation WHERE group_level = 0')[0].values], [[['ok']], [[0]]]);
    tomDb.close();

    console.log('');
    if (feil === 0) {
        console.log(`Alle ${kjort} sjekker gikk gjennom.`);
    } else {
        console.error(`${feil} av ${kjort} sjekker FEILET.`);
        process.exit(1);
    }
})().catch((e) => {
    console.error('Uventet feil:', e);
    process.exit(1);
});
