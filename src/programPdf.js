const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');

/**
 * Lager møteprogrammet som PDF direkte, uten nettleser.
 *
 * Tidligere gjorde vi dette ved å starte en headless Chromium (puppeteer) og
 * «skrive ut» HTML-siden. Det fungerte, men dro med seg en ~300 MB
 * Chromium-nedlasting, fire kjente sårbarheter i nedlastingskjeden, et eget
 * PUPPETEER_CACHE_DIR-steg ved deploy, og en hard kobling til Node-versjonen.
 * For et program som i praksis er «overskrift + to lister» er en ren
 * PDF-generator både lettere, raskere og langt mindre å vedlikeholde.
 *
 * Utseendet følger samme oppsett som utskriftssiden (moteProgram.ejs), og
 * bruker kundens egne merkevarefarger når de er satt.
 *
 * Fontene er innebygd. pdfkits egen Helvetica har bare vesteuropeiske tegn: «Paweł» og
 * alt på ukrainsk ble stille til søppeltegn, også i titler og navn brukerne skriver selv.
 * Emoji og andre symboler fonten ikke har, tas bort (se utenManglendeTegn). Bokstaver den ikke har
 * (kinesisk, arabisk), blir en firkant. Utskriftssiden viser alt.
 */

// Liberation Sans 2.1.5 (SIL OFL 1.1, src/fonter/LICENSE), filene urørt: samme bokstavbredder
// som Helvetica, så sidene brytes som før. Bare tegnene som brukes, havner i PDF-en.
const FONTFILER = {
    vanlig: 'LiberationSans-Regular.ttf',
    fet: 'LiberationSans-Bold.ttf',
    kursiv: 'LiberationSans-Italic.ttf',
};

const STANDARD_PRIMAER = '#1f3a2e'; // --grantre
const STANDARD_AKSENT = '#e8a33d'; // --lampe
const HEX_FARGE_REGEX = /^#[0-9a-fA-F]{6}$/;

const GRA = '#666054';
const LYSGRA = '#d8d2c4';
const BOKS = '#f6f1e4';

function farge(verdi, standard) {
    return HEX_FARGE_REGEX.test(verdi || '') ? verdi : standard;
}

// Leses første gang de trengs: en manglende fil skal gi feilsiden for PDF-en, ikke stoppe hele serveren.
let fontdata = null;
function hentFonter() {
    if (!fontdata) {
        fontdata = Object.entries(FONTFILER).map(([navn, fil]) => [navn, fs.readFileSync(path.join(__dirname, 'fonter', fil))]);
    }
    return fontdata;
}

// Står alltid: bokstaver, tall og mellomrom (også linjeskift og tabulator).
const BEHOLD = /[\p{L}\p{N}\s]/u;
// Binder sammen emoji (👨‍👩‍👧). Fonten har den, så den går bare med når den står inni noe som tas bort.
const ZWJ = '\u200D';
// Mellomrommet foran det som tas bort, går med når dette kommer etter: «Julefest 🎄!» blir «Julefest!».
const ETTER_MELLOMROM = /[\s,.;:!?)\]}»”]/;
// Mellomrommet etter går med når teksten (eller linja) begynner med det som tas bort, eller dette står foran: «(🎄 jul)».
const APNER = /[([{«“]/;

/**
 * Emoji og andre symboler fonten ikke har, tas bort før teksten tegnes (v1.110.1). pdfkit tegner dem som en tom firkant,
 * og fargeemoji kan den ikke tegne i det hele tatt, så «Julefest 🎄» ble en tittel med en firkant bak. Mellomrommet de
 * etterlater, går med: «Julefest » ville flyttet en midtstilt overskrift. Bokstaver og tall fonten ikke har (et navn på
 * kinesisk), står som firkanter: da ser man at noe står der, og et navn forsvinner aldri fra «Medvirkende».
 * `harTegn(kodepunkt)` sier om fonten har tegnet. Tekst uten noe å ta bort, gis tilbake urørt.
 */
function utenManglendeTegn(tekst, harTegn) {
    const tegn = Array.from(tekst);
    const tasBort = (c) => !BEHOLD.test(c) && !harTegn(c.codePointAt(0));
    if (!tegn.some(tasBort)) return tekst;
    let ut = '';
    let i = 0;
    while (i < tegn.length) {
        if (!tasBort(tegn[i])) {
            ut += tegn[i];
            i += 1;
            continue;
        }
        let j = i;
        while (j < tegn.length && (tasBort(tegn[j]) || tegn[j] === ZWJ)) j += 1;
        const etter = tegn[j];
        if (ut.endsWith(' ') && (etter === undefined || ETTER_MELLOMROM.test(etter))) ut = ut.slice(0, -1);
        else if ((ut === '' || ut.endsWith('\n') || APNER.test(ut.slice(-1))) && etter === ' ') j += 1;
        i = j;
    }
    return ut;
}

/**
 * Alt som tegnes i PDF-en, går gjennom utenManglendeTegn, med fonten som er valgt akkurat da. heightOfString må gjøre det
 * samme som text, ellers regnes høyden av teksten MED firkantene, og informasjonsboksen blir høyere enn teksten i den.
 * `doc._font.font` er pdfkits egen fontkit-font. Finnes den ikke (en annen utgave av pdfkit), tas ingenting bort, og
 * test-oversettelser feiler.
 */
function utenTegnFontenMangler(doc) {
    const harTegn = (kodepunkt) => {
        const font = doc._font && doc._font.font;
        return font && typeof font.hasGlyphForCodePoint === 'function' ? font.hasGlyphForCodePoint(kodepunkt) : true;
    };
    for (const metode of ['text', 'heightOfString']) {
        const original = doc[metode].bind(doc);
        doc[metode] = (tekst, ...resten) => original(typeof tekst === 'string' ? utenManglendeTegn(tekst, harTegn) : tekst, ...resten);
    }
}

/**
 * `del` = 'ovelse' eller 'mote' lager en fil med bare den delen (v1.68). Øvelsens fil har øvelsens dato og
 * klokkeslett øverst, og ikke «Medvirkende»: det er hele møtets bemanning, også dem øvelsen ikke gjelder.
 *
 * Bygger PDF-en og returnerer den som én Buffer. Vi samler opp i minnet i
 * stedet for å strømme rett til responsen, slik at en feil underveis kan
 * håndteres med en skikkelig feilmelding — strømmer vi, er statuskoden
 * allerede sendt når feilen oppstår.
 */
function lagProgramPdf({ mote, roller, personer, tenant, formaterDato, kjoreplanTypeNavn, finnPerson, tider, ovelseTider, bilder, skjul = {}, del, t }) {
    return new Promise((resolve, reject) => {
        const primaer = farge(tenant.settings.fargePrimaer, STANDARD_PRIMAER);
        const aksent = farge(tenant.settings.fargeAksent, STANDARD_AKSENT);

        const doc = new PDFDocument({ size: 'A4', margin: 42 });
        hentFonter().forEach(([navn, data]) => doc.registerFont(navn, data));
        utenTegnFontenMangler(doc);
        const biter = [];
        doc.on('data', (b) => biter.push(b));
        doc.on('end', () => resolve(Buffer.concat(biter)));
        doc.on('error', reject);

        const bredde = doc.page.width - doc.options.margin * 2;

        // ---------- Topp ----------
        if (bilder && bilder.logo) logoPaHverSide(doc, bilder.logo);
        if (bilder && bilder.toppbilde) tegnBilde(doc, bilder.toppbilde, { bredde, hoyde: 240 });
        // Valgt bort under toppbildet (v1.71, se planbilder.skjulte). Uten tittel er overskriften datoen, og følger den.
        if (!skjul.navn) {
            doc.fillColor(GRA).font('vanlig').fontSize(9);
            doc.text((tenant.settings.siteNavn || '').toUpperCase(), { align: 'center', characterSpacing: 1 });
            doc.moveDown(0.35);
        }
        if (!(mote.tittel ? skjul.tittel : skjul.dato)) {
            doc.fillColor(primaer).font('fet').fontSize(22);
            doc.text(mote.tittel || formaterDato(mote.dato, t), { align: 'center' });
            doc.moveDown(0.2);
        }
        doc.fillColor(GRA).font('vanlig').fontSize(11);
        // Har møtet en tittel, blir datoen underteksten — ellers stod datoen
        // både som overskrift og undertekst.
        const undertekst = mote.tittel
            ? `${formaterDato(mote.dato, t)} · ${mote.tid}`
            : mote.tid;
        const toppLinje = del === 'ovelse'
            ? `${formaterDato(mote.ovelse.dato, t)} · ${mote.ovelse.tid}`
            : undertekst;
        // Øvelsens egen tid står alltid: den er en annen enn møtets, som er det toppbildet viser.
        if (del === 'ovelse' || !skjul.dato) doc.text(toppLinje, { align: 'center' });

        doc.moveDown(0.9);
        doc.strokeColor(primaer).lineWidth(1.5)
            .moveTo(doc.options.margin, doc.y).lineTo(doc.options.margin + bredde, doc.y).stroke();
        doc.moveDown(1.2);

        // ---------- Informasjon til alle som er med ----------
        if (mote.notat) tegnInfo(doc, mote.notat, { primaer, aksent, bredde, t });

        const felles = { primaer, aksent, bredde, kjoreplanTypeNavn, t };

        // ---------- Øvelse før møtet ----------
        if (mote.ovelse && del !== 'mote') {
            const dag = mote.ovelse.dato !== mote.dato ? `${formaterDato(mote.ovelse.dato, t)} · ` : '';
            seksjonstittel(doc, del === 'ovelse' ? t('ovelse.tittel') : `${t('ovelse.tittel')} · ${dag}${mote.ovelse.tid}`, primaer, bredde);
            tegnPunkter(doc, mote.ovelse.punkter, ovelseTider, felles, mote.ovelseSluttTekst);
            doc.moveDown(1.4);
        }

        // ---------- Program ----------
        if (del !== 'ovelse') {
            if (mote.ovelse && doc.y > doc.page.height - 140) doc.addPage();
            seksjonstittel(doc, t('motenav.program'), primaer, bredde);
            tegnPunkter(doc, mote.kjoreplan, tider, felles, mote.sluttTekst);
        }

        // ---------- Medvirkende ----------
        const perRolle = {};
        mote.tildelinger.forEach((tildeling) => {
            (perRolle[tildeling.roleId] = perRolle[tildeling.roleId] || []).push(tildeling.userId);
        });
        const bemannede = del === 'ovelse' ? [] : roller.filter((r) => perRolle[r.id] && perRolle[r.id].length > 0);

        if (bemannede.length > 0) {
            doc.moveDown(1.4);
            if (doc.y > doc.page.height - 140) doc.addPage();
            seksjonstittel(doc, t('program.medvirkende'), primaer, bredde);
            // To kolonner, som i utskriftsvisningen.
            const kolonneBredde = (bredde - 20) / 2;
            let startY = doc.y;
            let maksY = startY;
            const navnFor = (rolle) => perRolle[rolle.id]
                .map((pid) => {
                    const p = finnPerson(personer, pid);
                    return p ? p.navn : t('motevisning.ikkeSatt');
                })
                .join(', ');
            // Høyden på en rad: etiketten og den lengste navnelista av de to kolonnene.
            const radHoyde = (i) => {
                doc.font('vanlig').fontSize(10.5);
                return 14 + Math.max(...bemannede.slice(i, i + 2).map((r) => doc.heightOfString(navnFor(r), { width: kolonneBredde })));
            };
            bemannede.forEach((rolle, i) => {
                const kolonne = i % 2;
                const x = doc.options.margin + kolonne * (kolonneBredde + 20);
                if (kolonne === 0) {
                    if (i > 0) startY = maksY + 8;
                    // En rad deles ikke over to sider: da havner etiketten og navnene hver for seg, og kolonnene kommer ut av takt.
                    if (startY + radHoyde(i) > doc.page.height - doc.page.margins.bottom) {
                        doc.addPage();
                        startY = doc.y;
                        maksY = startY;
                    }
                }

                const navn = navnFor(rolle);

                doc.fillColor(GRA).font('vanlig').fontSize(8);
                doc.text(rolle.navn.toUpperCase(), x, startY, { width: kolonneBredde, characterSpacing: 0.5 });
                doc.fillColor('#24221d').font('vanlig').fontSize(10.5);
                doc.text(navn, x, doc.y + 1, { width: kolonneBredde });
                maksY = Math.max(maksY, doc.y);
            });
            doc.y = maksY;
        }

        doc.end();
    });
}

/**
 * Et bilde øverst på siden, midtstilt. En feil her skal ikke koste hele PDF-en: filen kan være borte
 * fra disken. (Ødelagte PNG-er kaster utenfor denne try-en, og slipper derfor aldri inn: se planbilder.js.)
 */
function tegnBilde(doc, sti, { bredde, hoyde }) {
    try {
        const bilde = doc.openImage(sti);
        const skala = Math.min(bredde / bilde.width, hoyde / bilde.height);
        const b = bilde.width * skala;
        const h = bilde.height * skala;
        const y = doc.y;
        doc.image(bilde, doc.options.margin + (bredde - b) / 2, y, { width: b, height: h });
        doc.x = doc.options.margin;
        doc.y = y + h + 10;
    } catch (feil) {
        console.error('Planbilde kunne ikke bygges inn i PDF-en:', feil.message);
    }
}

/**
 * Informasjonsboksen. Teksten kommer fra et tekstfelt i nettleseren, med \r\n, og en løs \r ville blitt en
 * firkant i PDF-en. Er teksten for lang for siden, går den over på neste uten bakgrunn: pdfkit bryter
 * teksten selv, men bakgrunnen er ett rektangel og kan ikke deles.
 */
function tegnInfo(doc, tekst, { primaer, aksent, bredde, t }) {
    const ren = tekst.replace(/\r\n?/g, '\n').trim();
    const x = doc.options.margin + 12;
    const indre = bredde - 24;
    doc.font('vanlig').fontSize(10.5);
    const hoyde = doc.heightOfString(ren, { width: indre }) + 33;
    const y = doc.y;
    if (y + hoyde < doc.page.height - doc.options.margin) {
        doc.roundedRect(doc.options.margin, y, bredde, hoyde, 4).fillColor(BOKS).fill();
        doc.rect(doc.options.margin, y, 3, hoyde).fillColor(aksent).fill();
    }
    doc.fillColor(primaer).font('fet').fontSize(9.5).text(t('plan.informasjon'), x, y + 9, { width: indre });
    doc.fillColor('#24221d').font('vanlig').fontSize(10.5).text(ren, x, doc.y + 2, { width: indre });
    doc.x = doc.options.margin;
    doc.y += 10;
    doc.moveDown(1);
}

const LOGO_BREDDE = 120;
const LOGO_HOYDE = 40;
const LOGO_TOPP = 14;

/**
 * Logoen i høyre hjørne på hver side. Teksten på siden må begynne under den: toppmargen settes side for side,
 * for det er den pdfkit bruker når en lang tekst brytes over på neste side av seg selv.
 */
function logoPaHverSide(doc, sti) {
    let bilde;
    try {
        bilde = doc.openImage(sti);
    } catch (feil) {
        console.error('Planbilde kunne ikke bygges inn i PDF-en:', feil.message);
        return;
    }
    const skala = Math.min(LOGO_BREDDE / bilde.width, LOGO_HOYDE / bilde.height, 1);
    const b = bilde.width * skala;
    const h = bilde.height * skala;
    const tegn = () => {
        const { x, y } = doc;
        doc.image(bilde, doc.page.width - doc.options.margin - b, LOGO_TOPP, { width: b, height: h });
        doc.page.margins.top = Math.max(doc.page.margins.top, LOGO_TOPP + h + 8);
        doc.x = x;
        doc.y = Math.max(y, doc.page.margins.top);
    };
    doc.on('pageAdded', tegn);
    tegn();
}

// Kolonnene i en plan: nummer, klokkeslett, varighet og teksten.
const NR_BREDDE = 26;
const TID_BREDDE = 42;
const VARIGHET_BREDDE = 46;
// Punktene i en bolk (v1.106) er rykket inn så mye.
const INNRYKK = 14;

function tegnPunkter(doc, punkter, tider, { primaer, aksent, bredde, kjoreplanTypeNavn, t }, sluttTekst = null) {
    if (punkter.length === 0) {
        doc.fillColor(GRA).font('kursiv').fontSize(10).text(t('mote.ingenPunkter'), doc.options.margin, doc.y);
        return;
    }
    const tidX = doc.options.margin + NR_BREDDE;
    const varighetX = tidX + TID_BREDDE;
    const tekstX = tider ? varighetX + VARIGHET_BREDDE : tidX;
    const tekstBredde = doc.options.margin + bredde - tekstX;
    // Bolker (v1.106): en bolk med innhold er en overskrift uten nummer og egen varighet, med klokkeslettet til første punkt
    // (helpers.punktTider gir det). Punktene i den er rykket inn. Bare det som kjøres, får nummer, som i kontrollrommet.
    let nr = 0;

    punkter.forEach((punkt, i) => {
        // Nytt ark hvis punktet ikke får plass — unngår at et punkt
        // deles på midten mellom to sider.
        if (doc.y > doc.page.height - 110) doc.addPage();

        const topp = doc.y;
        const erBolk = !!(punkt.innhold && punkt.innhold.antall);
        const innrykk = punkt.bolkId ? INNRYKK : 0;
        const x = tekstX + innrykk;
        const tekstB = tekstBredde - innrykk;

        if (!erBolk) {
            nr += 1;
            doc.fillColor(aksent).font('fet').fontSize(12);
            doc.text(String(nr), doc.options.margin, topp + 7, { width: NR_BREDDE });
        }

        if (tider) {
            doc.fillColor(primaer).font('fet').fontSize(12);
            doc.text(tider.starter[i], tidX, topp + 7, { width: TID_BREDDE, lineBreak: false });
            if (punkt.varighetMin && !erBolk) {
                doc.fillColor(GRA).font('vanlig').fontSize(10);
                doc.text(t('felles.antallMinutter', { n: punkt.varighetMin }), varighetX, topp + 8, { width: VARIGHET_BREDDE, lineBreak: false });
            }
        }

        if (erBolk) {
            doc.fillColor(primaer).font('fet').fontSize(12.5);
            doc.text(punkt.tittel, x, topp + 7, { width: tekstB });
        } else {
            doc.fillColor(GRA).font('vanlig').fontSize(7.5);
            doc.text(kjoreplanTypeNavn(punkt.type, t).toUpperCase(), x, topp + 6, {
                width: tekstB,
                characterSpacing: 0.5,
            });

            doc.fillColor('#24221d').font('fet').fontSize(11.5);
            doc.text(punkt.tittel, x, doc.y + 1, { width: tekstB });
        }

        if (punkt.notat) {
            doc.fillColor(GRA).font('kursiv').fontSize(9.5);
            doc.text(punkt.notat, x, doc.y + 1, { width: tekstB });
        }
        // Streken til venstre for punktene i en bolk.
        if (innrykk) {
            doc.strokeColor(LYSGRA).lineWidth(1.5).moveTo(tekstX + 2, topp + 4).lineTo(tekstX + 2, doc.y + 2).stroke();
        }

        doc.moveDown(0.5);
        // Ingen strek mellom bolken og dens første punkt: overskriften hører til punktene under.
        if (i < punkter.length - 1 && !erBolk) {
            doc.strokeColor(LYSGRA).lineWidth(0.5)
                .moveTo(doc.options.margin, doc.y).lineTo(doc.options.margin + bredde, doc.y).stroke();
            doc.moveDown(0.5);
        }
    });

    // Samme tid som «Ferdig ca.» i live-visningen før møtet har begynt.
    if (tider) {
        if (doc.y > doc.page.height - 60) doc.addPage();
        doc.moveDown(0.5);
        doc.strokeColor(LYSGRA).lineWidth(0.5)
            .moveTo(doc.options.margin, doc.y).lineTo(doc.options.margin + bredde, doc.y).stroke();
        const topp = doc.y + 7;
        doc.fillColor(primaer).font('fet').fontSize(12);
        doc.text(tider.slutt, tidX, topp, { width: TID_BREDDE, lineBreak: false });
        doc.fillColor(GRA).font('vanlig').fontSize(11.5);
        doc.text(sluttTekst || t('live.ferdigCa'), tekstX, topp, { width: tekstBredde });
    }
}

function seksjonstittel(doc, tekst, primaer, bredde) {
    doc.fillColor(primaer).font('fet').fontSize(12);
    doc.text(tekst, doc.options.margin, doc.y);
    doc.moveDown(0.25);
    doc.strokeColor(LYSGRA).lineWidth(0.5)
        .moveTo(doc.options.margin, doc.y).lineTo(doc.options.margin + bredde, doc.y).stroke();
    doc.moveDown(0.6);
}

/** Kan pdfkit lese bildet? Sjekkes ved opplasting, se src/planbilder.js. */
function kanApneBilde(data) {
    try {
        new PDFDocument({ autoFirstPage: false }).openImage(data);
        return true;
    } catch {
        return false;
    }
}

module.exports = { lagProgramPdf, kanApneBilde, utenManglendeTegn };
