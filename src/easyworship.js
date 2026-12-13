/**
 * EasyWorship 7-eksport (v1.56): møtets sanger som en timeplan (.ewsx), i
 * kjøreplanens rekkefølge, med teksten delt i lysbilder.
 *
 * Formatet er ikke dokumentert. Alt her er lest ut av ekte timeplaner lagret av
 * EasyWorship 7.4.1.3 (fem filer fra en menighet, okt. 2026):
 *
 * - .ewsx er en zip med `main.db` (SQLite) og en tom oppføring «media» (merket
 *   som mappe). Bilder og video ligger som «media\xxx» — vi har ingen.
 * - main.db har EWs eget skjema (easyworship-skjema.sql, ordrett), sidestørrelse
 *   1024. EW bruker SQLite 3.7.15, så fila må ikke bruke noe nyere: vi kjører bare
 *   EWs egne CREATE-setninger og vanlige INSERT-er.
 * - Seks tabeller har tekstkolonner med sorteringen UTF8_U_CI, som bare finnes inne
 *   i EW. sql.js kan ikke registrere en sortering, så de tabellene lages uten, og
 *   skjemateksten skrives tilbake ordrett til slutt (writable_schema). Ingen indeks
 *   bruker de kolonnene, så sidene på disk blir de samme som EW selv ville skrevet.
 * - Hver sang er én presentasjon (type 6) med ett lysbilde per strofe, og fem
 *   elementer per lysbilde — slik EW lagrer en sang det har importert. Teksten er
 *   RTF med EWs egne kontrollord; en seksjonsetikett («Verse 1») er et skjult
 *   avsnitt først på lysbildet.
 * - Utseendet: EWs innebygde «Color»-tema (svart bakgrunn, samme id som i EW) og en
 *   «Global» uten egne innstillinger. Menighetens egne fonter og bakgrunner har vi
 *   ikke, så sangene ser ut som EWs standard til teknikeren legger på sitt tema.
 *
 * Sql.js (SQLite kompilert til WebAssembly) er valgt fordi den ikke trenger noe
 * kompilert på serveren. Den lastes først når noen faktisk eksporterer.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Writable } = require('stream');
const chordpro = require('../public/akkordteori');
const { lagZip } = require('./zip');

const SORTERING = ' COLLATE UTF8_U_CI';

const SKJEMA = fs.readFileSync(path.join(__dirname, 'easyworship-skjema.sql'), 'utf8')
    .split('\n').filter((linje) => !linje.startsWith('--')).join('\n')
    .split(/;\n/).map((s) => s.trim()).filter(Boolean)
    .map((s) => s.replace(/\n/g, '\r\n'));

const FORM = fs.readFileSync(path.join(__dirname, 'easyworship-form.xml'), 'utf8').replace(/\r?\n/g, '\r\n');

// ---------- Tekst og lysbilder (ren logikk, testes uten database) ----------

/** Flere linjer enn dette på ett lysbilde blir delt i to (EWs egne sanger har 4–6). */
const MAKS_LINJER = 6;

/**
 * Seksjonsnavn → EasyWorships etiketter. EW kjenner de engelske (Verse 1, Chorus,
 * Bridge …) og bruker dem til hurtigtastene under møtet. Et navn vi ikke kjenner
 * igjen, står som det står.
 */
const ETIKETTER = [
    ['Pre-Chorus', ['pre-chorus', 'prechorus', 'pre chorus', 'pre-refreng', 'forrefreng', 'pre-refräng', 'pre-omkvæd', 'pre-coro', 'pre-refren']],
    ['Verse', ['verse', 'vers', 'strofe', 'strophe', 'verso', 'zwrotka', 'куплет']],
    ['Chorus', ['chorus', 'refreng', 'omkved', 'refräng', 'omkvæd', 'refrain', 'coro', 'estribillo', 'refren', 'приспів']],
    ['Bridge', ['bridge', 'bro', 'brygga', 'brücke', 'puente', 'most', 'бридж', 'міст']],
    ['Tag', ['tag']],
    ['Intro', ['intro']],
    ['Ending', ['ending', 'outro', 'avslutning', 'slutt', 'final', 'schluss']],
];

function ewEtikett(navn) {
    const rent = String(navn || '').replace(/\s+/g, ' ').trim();
    const liten = rent.toLowerCase();
    for (const [ew, ord] of ETIKETTER) {
        for (const o of ord) {
            if (liten === o) return ew;
            const rest = liten.slice(o.length);
            if (liten.startsWith(o) && /^ ?\d+$/.test(rest)) return `${ew} ${rest.trim()}`;
        }
    }
    return rent.slice(0, 60);
}

/**
 * ChordPro-tekst → lysbilder `[{ etikett, linjer }]`, uten akkorder.
 *
 * Følger arrangementets spillerekkefølge (samme `iSekvens` som Notestativet), så
 * refrenget står der det synges. Én strofe (avgrenset av tomme linjer) per
 * lysbilde; bare det første lysbildet i en seksjon får etiketten, som i EW.
 */
function lagLysbilder(tekst, sekvens) {
    const parset = chordpro.iSekvens(chordpro.parse(tekst || ''), sekvens);
    const lysbilder = [];
    for (const seksjon of chordpro.tilSeksjoner(parset)) {
        const strofer = [[]];
        for (const linje of seksjon.linjer) {
            if (linje.type === 'tom') {
                if (strofer[strofer.length - 1].length) strofer.push([]);
                continue;
            }
            if (linje.type !== 'akkordlinje') continue;
            const ren = linje.segmenter.map((s) => s.tekst).join('').replace(/\s+/g, ' ').trim();
            if (ren) strofer[strofer.length - 1].push(ren);
        }
        let etikett = seksjon.navn ? ewEtikett(seksjon.navn) : '';
        for (const strofe of strofer) {
            if (!strofe.length) continue;
            const storrelse = Math.ceil(strofe.length / Math.ceil(strofe.length / MAKS_LINJER));
            for (let i = 0; i < strofe.length; i += storrelse) {
                lysbilder.push({ etikett, linjer: strofe.slice(i, i + storrelse) });
                etikett = '';
            }
        }
    }
    return lysbilder;
}

/** Tekst inn i RTF: \ { } escapes, alt utenfor ASCII som \uN? (16-bits, med fortegn). */
function rtfTekst(tekst) {
    let ut = '';
    for (const tegn of String(tekst)) {
        const kode = tegn.codePointAt(0);
        if (tegn === '\\' || tegn === '{' || tegn === '}') ut += '\\' + tegn;
        else if (kode < 0x20 || kode === 0x7f) ut += ' ';
        else if (kode < 0x80) ut += tegn;
        else {
            for (let i = 0; i < tegn.length; i++) {
                const enhet = tegn.charCodeAt(i);
                ut += `\\u${enhet > 0x7fff ? enhet - 0x10000 : enhet}?`;
            }
        }
    }
    return ut;
}

const RTF_HODE = '{\\rtf1\\ansi\\deff0\\sdeasyworship2\r\n{\\fonttbl{\\f0 Tahoma;}}\r\n{\\colortbl ;}\r\n';
const RTF_ETIKETT = '{\\pard\\sdparawysiwghidden\\qc\\qdef\\sdewparatemplatestyle102\\plain\\sdewtemplatestyle102\\fs40{\\*\\sdfsreal 20}{\\*\\sdfsdef 20}\\sdfsauto ';
const RTF_LINJE = '{\\pard\\qc\\qdef\\sdewparatemplatestyle101\\plain\\sdewtemplatestyle101\\fs40{\\*\\sdfsreal 20}{\\*\\sdfsdef 20}\\sdfsauto ';
const RTF_AVSNITT_SLUTT = '\\par}\r\n';
// De to tomme tekstfeltene EW legger på hvert sanglysbilde (opphavsrett og skriftsted).
const RTF_TOM_OPPHAVSRETT = RTF_HODE + '{\\pard\\sdlistlevel0\\ql\\qdef\\plain\\fs48{\\*\\sdfsreal 24.2999992370605}{\\*\\sdfsdef 24.2999992370605}\\sdfsauto\\par}\r\n}';
const RTF_TOM_SKRIFTSTED = RTF_HODE + '{\\pard\\sdlistlevel0\\qc\\qdef\\plain\\fs40{\\*\\sdfsreal 20}{\\*\\sdfsdef 20}\\sdfsauto\\par}\r\n}';

function lagRtf({ etikett, linjer }) {
    let rtf = RTF_HODE;
    if (etikett) rtf += RTF_ETIKETT + rtfTekst(etikett) + RTF_AVSNITT_SLUTT;
    for (const linje of linjer) rtf += RTF_LINJE + rtfTekst(linje) + RTF_AVSNITT_SLUTT;
    return rtf + '}';
}

/**
 * Sangene i et møte, i kjøreplanens rekkefølge. Samme utvalg som Notestativet:
 * sangpunkter, og ethvert punkt med et akkordark. En sang uten tekst kommer med
 * som ett lysbilde med tittelen, så rekkefølgen stemmer og teknikeren ser hva som
 * mangler.
 */
function sangerFraMote(mote) {
    // En bolk (v1.104) er ingen sang: den hoppes over, og sangene i den står i rekkefølge.
    return mote.kjoreplan
        .filter((p) => p.type !== 'bolk' && (p.type === 'sang' || p.chordproTekst))
        .map((p) => {
            const lysbilder = p.chordproTekst ? lagLysbilder(p.chordproTekst, p.arrangementSekvens) : [];
            return {
                tittel: p.tittel || '',
                artist: p.artist || '',
                ccli: p.ccliNummer || '',
                lysbilder: lysbilder.length ? lysbilder : [{ etikett: '', linjer: [p.tittel || ''] }],
            };
        });
}

// ---------- Databasen ----------

let sqlLaster = null;
function lastSql() {
    if (!sqlLaster) {
        sqlLaster = require('sql.js')().catch((feil) => {
            sqlLaster = null;
            throw feil;
        });
    }
    return sqlLaster;
}

function nyUid() {
    return '1-' + crypto.randomUUID().toUpperCase();
}

/** EW lagrer et tilfeldig 32-bits tall med fortegn per ressurs (ikke en sjekksum av innholdet). */
function nyHash() {
    return crypto.randomBytes(4).readInt32LE(0);
}

/** Windows FILETIME (100 ns siden 1601) — større enn 2^53, derfor BigInt. */
function filetid(dato) {
    return (BigInt(dato.getTime()) + 11644473600000n) * 10000n;
}

// Elementtypene, som EW nummererer dem. Koordinatene er brøkdeler av skjermen,
// lagret slik EW gjør (en float32 skrevet ut med 15 sifre og lest inn igjen).
const ELEMENT = {
    BACKGROUND: [0, 0],
    AUDIO: [5, 0],
    CONTENT: [6, 1],
    CONTENT_PRESENTATION: [6, 3],
    CONTENT_SONG: [6, 4],
    CONTENT_SCRIPTURE: [6, 5],
    TITLE: [6, 6],
    SUBTITLE: [6, 7],
    COPYRIGHT: [6, 8],
};
const HEL = [0, 0, 1, 1];
const OPPHAVSRETT_PLASS = [0, 0.939999997615814, 1, 0.0599999986588955];

const PAA = [5, '1'];
const TRE_TOMME = { Background: null, Foreground: null, Shape: null };
const TEKSTSTILER = ['0', '100', '101', '102', '103', '201', '202', '203', '300', '301', '302', '303', '304', '305',
    '306', '307', '308', '309', '400', '401', '402', '500', '600'];

/**
 * «Global»: grunnoppsettet alle temaer bygger på. Samme lysbilder, elementer og
 * egenskapsgrupper som EW skriver, men uten egne innstillinger (font, størrelse,
 * plassering) — de er menighetens, og hører ikke hjemme i en fil vi lager.
 */
const GLOBAL = [
    ['MASTER', 'Master', 19, '', [
        ['BACKGROUND', HEL, TRE_TOMME],
        ['AUDIO', HEL, TRE_TOMME],
        ['CONTENT', HEL, { ...TRE_TOMME, Overrides: { mofDims: PAA }, Text_Format: null }],
    ]],
    ['SONG', 'Song', 2083, 'MASTER', [
        ['BACKGROUND', HEL, TRE_TOMME],
        ['AUDIO', HEL, TRE_TOMME],
        ['CONTENT_SONG', [0, 0, 1, 0.939999997615814], {
            ...TRE_TOMME, Overrides: { mofText: PAA, mofDims: PAA }, Text: null, Text_Format: null,
            Text_Layout: null, Text_Margins: null,
            ...Object.fromEntries(TEKSTSTILER.map((n) => [`Text_Style_${n}`, null])),
        }],
        ['COPYRIGHT', OPPHAVSRETT_PLASS, {
            ...TRE_TOMME, Overrides: { mofText: PAA, mofDims: PAA }, Song_Copyright_Attributes: null,
            Text_Format: null, Text_Style_103: null,
        }],
    ]],
    ['SCRIPTURE', 'Scripture', 67, 'MASTER', [
        ['BACKGROUND', HEL, TRE_TOMME],
        ['AUDIO', HEL, TRE_TOMME],
        ['CONTENT_SCRIPTURE', HEL, {
            ...TRE_TOMME, Overrides: { mofText: PAA, mofDims: PAA }, Text_Format: null, Text_Layout: null,
            Text_Style_201: null, Text_Style_202: null, Text_Style_203: null,
        }],
    ]],
    ['PRESENTATION', 'Presentation', 143, 'MASTER', [
        ['BACKGROUND', HEL, TRE_TOMME],
        ['AUDIO', HEL, TRE_TOMME],
        ['TITLE', [0.0199999995529652, 0.0266660004854202, 0.959999978542328, 0.150000005960464], {
            ...TRE_TOMME, Overrides: { mofText: PAA, mofDims: PAA }, Text_Format: null, Text_Layout: null, Text_Style_300: null,
        }],
        ['SUBTITLE', [0.0199999995529652, 0.203332006931305, 0.959999978542328, 0.0750000029802322], {
            ...TRE_TOMME, Overrides: { mofText: PAA, mofDims: PAA }, Text_Format: null, Text_Layout: null, Text_Style_301: null,
        }],
        ['CONTENT_PRESENTATION', [0.0199999995529652, 0.304998010396957, 0.959999978542328, 0.668335974216461], {
            ...TRE_TOMME, Overrides: { mofText: PAA, mofDims: PAA }, Text_Format: null, Text_Layout: null, Text_Style_0: null,
        }],
    ]],
];

// EWs innebygde «Color»-tema: identisk (id, revisjoner, dato) i alle timeplanene vi
// har sett, så det er det EW selv kjenner igjen.
const COLOR = {
    uid: '1-61A63BEE-5D72-4071-AFC6-C6F2D1C47095',
    revUid: '1-918685BD-88C6-4DB6-AF49-A3A803A6B6AF',
    revisjoner: [4173307330825289728n, 4173307331152576512n, 4173307330825355264n],
    lysbildeRevisjoner: [4173307331152642048n, 4173307331152707584n, 4173307330825486336n],
    dato: 131884030540350000n,
};
const GLOBAL_DATO = 131884030699880000n;

function lagSkriver(db) {
    const neste = {};
    return function sett(tabell, felt) {
        const rowid = (neste[tabell] = (neste[tabell] || 0) + 1);
        const kolonner = ['rowid', ...Object.keys(felt)];
        db.run(
            `INSERT INTO ${tabell} (${kolonner.map((k) => `"${k}"`).join(', ')}) VALUES (${kolonner.map(() => '?').join(', ')})`,
            [rowid, ...Object.values(felt)]
        );
        return rowid;
    };
}

/** Bygger main.db. `sanger`: [{ tittel, artist, ccli, lysbilder: [{ etikett, linjer }] }]. */
async function lagDatabase(sanger, { naa = new Date() } = {}) {
    const SQL = await lastSql();
    const db = new SQL.Database();
    try {
        db.run('PRAGMA page_size = 1024');
        const originaler = [];
        for (const setning of SKJEMA) {
            if (!setning.includes(SORTERING)) {
                db.run(setning);
                continue;
            }
            originaler.push([setning.match(/^CREATE TABLE "?(\w+)"?/)[1], setning]);
            db.run(setning.split(SORTERING).join(''));
        }

        const sett = lagSkriver(db);
        const presentasjon = (felt) => sett('presentation', {
            presentation_global_uid: null, aspect_ratio: '', thumbnail_slide_id: null, thumbnail: null,
            looping: 0, author: '', copyright: '', administrator: '', description: '', tags: '',
            reference_number: '', provider_id: -1, vendor_id: null, notes: '', ready: 1, error_no: 0,
            ...felt,
        });
        const ressurs = (type, uid = nyUid(), hash = nyHash()) => sett('resource', {
            resource_hash: hash, resource_uid: uid, resource_type: type,
            title: '', author: '', copyright: '', description: '', tags: '',
        });
        const form = () => {
            const id = ressurs(13);
            sett('resource_shape', { resource_id: id, shape_data: FORM });
            return id;
        };
        const tekst = (rtf) => {
            const id = ressurs(6);
            sett('resource_text', { resource_id: id, rtf });
            return id;
        };
        const element = (lysbildeId, rekkefolge, uid, [x, y, bredde, hoyde], grupper = {}, valg = {}) => {
            const [type, stil] = ELEMENT[uid];
            const id = sett('element', {
                slide_id: lysbildeId, element_uid: uid, element_type: type, element_style_type: stil,
                order_index: rekkefolge, x, y, width: bredde, height: hoyde,
                background_resource_id: null,
                foreground_resource_id: valg.forgrunn || null,
                // Alle tekstelementer har en form (avrundet rektangel), også i temaene.
                shape_resource_id: type === 6 ? form() : null,
                internal_mute: 0,
                from_master: valg.fraMaster ? 1 : 0,
            });
            for (const [gruppe, egenskaper] of Object.entries(grupper)) {
                const gruppeId = sett('element_property_group', { link_id: id, group_name: gruppe });
                for (const [nokkel, [verditype, verdi]] of Object.entries(egenskaper || {})) {
                    sett('element_property', { group_id: gruppeId, value_type: verditype, key: nokkel, value: verdi });
                }
            }
            return id;
        };

        sett('info', { version: '7.4.1.3', version_min: '6.5.1.0' });

        const globalId = presentasjon({
            presentation_uid: 'GLOBAL', presentation_rev_uid: nyUid(), presentation_type: 11,
            group_level: 2, order_index: 0, auto_theme: 0, title: 'Global', modified_date: GLOBAL_DATO,
        });
        GLOBAL.forEach(([uid, tittel, flagg, tema, elementer], i) => {
            const lysbildeId = sett('slide', {
                presentation_id: globalId, title: tittel, slide_uid: uid, slide_rev_uid: null, order_index: i,
                layout_flag: flagg, theme_id: null, theme_slide_uid: tema,
                modified_theme_id: null, modified_theme_layout_revision: null, thumbnail: null,
            });
            elementer.forEach(([elUid, plass, grupper], j) => element(lysbildeId, j, elUid, plass, grupper));
        });

        const svart = ressurs(8, 'COLOR', 2016608113);
        sett('resource_color', { resource_id: svart, color: 0 });
        const colorId = presentasjon({
            presentation_uid: COLOR.uid, presentation_rev_uid: COLOR.revUid, presentation_type: 13,
            group_level: 1, order_index: 0, auto_theme: 1, title: 'Color', modified_date: COLOR.dato,
            layout_revision: COLOR.revisjoner[0], thumbnail_desired_rev: COLOR.revisjoner[1], thumbnail_rev: COLOR.revisjoner[2],
        });
        const colorMaster = sett('slide', {
            presentation_id: colorId, title: 'Master', slide_uid: 'MASTER', slide_rev_uid: null, order_index: 0,
            layout_flag: 2083, theme_id: null, theme_slide_uid: 'SONG',
            modified_theme_id: null, modified_theme_layout_revision: null,
            layout_revision: COLOR.lysbildeRevisjoner[0], thumbnail_desired_rev: COLOR.lysbildeRevisjoner[1],
            thumbnail_rev: COLOR.lysbildeRevisjoner[2], thumbnail: null,
        });
        element(colorMaster, 0, 'BACKGROUND', HEL,
            { Foreground: { '@mofChanged': PAA, '@changed': PAA }, Overrides: { mofForeground: PAA } }, { forgrunn: svart });
        element(colorMaster, 1, 'AUDIO', HEL);
        element(colorMaster, 2, 'CONTENT_SONG', HEL, { Overrides: { mofText: PAA, mofDims: PAA }, Text_Format: null });
        element(colorMaster, 3, 'COPYRIGHT', OPPHAVSRETT_PLASS, { Overrides: { mofText: PAA }, Text_Format: null });
        element(colorMaster, 4, 'CONTENT_SCRIPTURE', HEL,
            { Element: { Hidden: PAA }, Overrides: { mofText: PAA, mofDims: PAA }, Text_Format: null });

        const endret = filetid(naa);
        sanger.forEach((sang, i) => {
            const sangId = presentasjon({
                presentation_uid: nyUid(), presentation_rev_uid: nyUid(), presentation_type: 6,
                group_level: 0, order_index: i, auto_theme: 0,
                title: String(sang.tittel || '').slice(0, 200),
                author: String(sang.artist || '').slice(0, 200),
                reference_number: String(sang.ccli || '').slice(0, 50),
                modified_date: endret,
            });
            sang.lysbilder.forEach((lysbilde, j) => {
                const lysbildeId = sett('slide', {
                    presentation_id: sangId, title: '', slide_uid: nyUid(), slide_rev_uid: null, order_index: j,
                    layout_flag: 2083, theme_id: colorId, theme_slide_uid: 'MASTER',
                    modified_theme_id: null, modified_theme_layout_revision: null, thumbnail: null,
                });
                element(lysbildeId, 0, 'BACKGROUND', HEL);
                element(lysbildeId, 1, 'AUDIO', HEL);
                element(lysbildeId, 2, 'CONTENT_SONG', HEL,
                    { Overrides: { mofText: PAA }, Text_Format: null, Text_Margins: null }, { forgrunn: tekst(lagRtf(lysbilde)) });
                element(lysbildeId, 3, 'COPYRIGHT', OPPHAVSRETT_PLASS,
                    { Overrides: { mofText: PAA } }, { forgrunn: tekst(RTF_TOM_OPPHAVSRETT) });
                element(lysbildeId, 4, 'CONTENT_SCRIPTURE', HEL, {}, { forgrunn: tekst(RTF_TOM_SKRIFTSTED), fraMaster: true });
            });
        });

        // Skjemateksten tilbake slik EW skrev den, med sorteringen (se toppen av fila).
        // Etter dette kan ikke denne tilkoblingen lese skjemaet igjen — bare eksportere.
        db.run('PRAGMA writable_schema = ON');
        for (const [navn, sql] of originaler) {
            db.run("UPDATE sqlite_master SET sql = ? WHERE type = 'table' AND name = ?", [sql, navn]);
        }
        return Buffer.from(db.export());
    } finally {
        db.close();
    }
}

/** Hele .ewsx-fila som en Buffer (noen hundre kB — sanger er bare tekst). */
async function lagEwsx(sanger, valg = {}) {
    const mainDb = await lagDatabase(sanger, valg);
    const biter = [];
    const ut = new Writable({
        write(bit, _koding, ferdig) {
            biter.push(bit);
            ferdig();
        },
    });
    const zip = lagZip(ut);
    await zip.leggTil('main.db', mainDb, { komprimer: true, dosAttributter: 0x20 });
    await zip.leggTil('media', Buffer.alloc(0), { komprimer: true, dosAttributter: 0x10 });
    await zip.avslutt();
    return Buffer.concat(biter);
}

module.exports = {
    lagEwsx,
    lagDatabase,
    sangerFraMote,
    lagLysbilder,
    lagRtf,
    rtfTekst,
    ewEtikett,
    MAKS_LINJER,
};
