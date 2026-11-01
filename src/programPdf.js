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
 * Tegn fonten ikke har (kinesisk, arabisk, emoji), blir en firkant. Utskriftssiden viser dem.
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

/**
 * Bygger PDF-en og returnerer den som én Buffer. Vi samler opp i minnet i
 * stedet for å strømme rett til responsen, slik at en feil underveis kan
 * håndteres med en skikkelig feilmelding — strømmer vi, er statuskoden
 * allerede sendt når feilen oppstår.
 */
function lagProgramPdf({ mote, roller, personer, tenant, formaterDato, kjoreplanTypeNavn, finnPerson, tider, t }) {
    return new Promise((resolve, reject) => {
        const primaer = farge(tenant.settings.fargePrimaer, STANDARD_PRIMAER);
        const aksent = farge(tenant.settings.fargeAksent, STANDARD_AKSENT);

        const doc = new PDFDocument({ size: 'A4', margin: 42 });
        hentFonter().forEach(([navn, data]) => doc.registerFont(navn, data));
        const biter = [];
        doc.on('data', (b) => biter.push(b));
        doc.on('end', () => resolve(Buffer.concat(biter)));
        doc.on('error', reject);

        const bredde = doc.page.width - doc.options.margin * 2;

        // ---------- Topp ----------
        doc.fillColor(GRA).font('vanlig').fontSize(9);
        doc.text((tenant.settings.siteNavn || '').toUpperCase(), { align: 'center', characterSpacing: 1 });
        doc.moveDown(0.35);
        doc.fillColor(primaer).font('fet').fontSize(22);
        doc.text(mote.tittel || formaterDato(mote.dato, t), { align: 'center' });
        doc.moveDown(0.2);
        doc.fillColor(GRA).font('vanlig').fontSize(11);
        // Har møtet en tittel, blir datoen underteksten — ellers stod datoen
        // både som overskrift og undertekst.
        const undertekst = mote.tittel
            ? `${formaterDato(mote.dato, t)} · ${mote.tid}`
            : mote.tid;
        doc.text(undertekst + (mote.notat ? ' · ' + mote.notat : ''), { align: 'center' });

        doc.moveDown(0.9);
        doc.strokeColor(primaer).lineWidth(1.5)
            .moveTo(doc.options.margin, doc.y).lineTo(doc.options.margin + bredde, doc.y).stroke();
        doc.moveDown(1.2);

        // ---------- Medvirkende ----------
        const perRolle = {};
        mote.tildelinger.forEach((tildeling) => {
            (perRolle[tildeling.roleId] = perRolle[tildeling.roleId] || []).push(tildeling.userId);
        });
        const bemannede = roller.filter((r) => perRolle[r.id] && perRolle[r.id].length > 0);

        if (bemannede.length > 0) {
            seksjonstittel(doc, t('program.medvirkende'), primaer, bredde);
            // To kolonner, som i utskriftsvisningen.
            const kolonneBredde = (bredde - 20) / 2;
            let startY = doc.y;
            let maksY = startY;
            bemannede.forEach((rolle, i) => {
                const kolonne = i % 2;
                const x = doc.options.margin + kolonne * (kolonneBredde + 20);
                if (kolonne === 0 && i > 0) startY = maksY + 8;

                const navn = perRolle[rolle.id]
                    .map((pid) => {
                        const p = finnPerson(personer, pid);
                        return p ? p.navn : t('motevisning.ikkeSatt');
                    })
                    .join(', ');

                doc.fillColor(GRA).font('vanlig').fontSize(8);
                doc.text(rolle.navn.toUpperCase(), x, startY, { width: kolonneBredde, characterSpacing: 0.5 });
                doc.fillColor('#24221d').font('vanlig').fontSize(10.5);
                doc.text(navn, x, doc.y + 1, { width: kolonneBredde });
                maksY = Math.max(maksY, doc.y);
            });
            doc.y = maksY;
            doc.moveDown(1.4);
        }

        // ---------- Program ----------
        seksjonstittel(doc, t('motenav.program'), primaer, bredde);

        if (mote.kjoreplan.length === 0) {
            doc.fillColor(GRA).font('kursiv').fontSize(10).text(t('mote.ingenPunkter'));
        } else {
            mote.kjoreplan.forEach((punkt, i) => {
                // Nytt ark hvis punktet ikke får plass — unngår at et punkt
                // deles på midten mellom to sider.
                if (doc.y > doc.page.height - 110) doc.addPage();

                const topp = doc.y;
                const nrBredde = 26;
                const tidBredde = tider ? 42 : 0;
                const tekstX = doc.options.margin + nrBredde + tidBredde;
                const tekstBredde = bredde - nrBredde - tidBredde;

                doc.fillColor(aksent).font('fet').fontSize(12);
                doc.text(String(i + 1), doc.options.margin, topp + 7, { width: nrBredde });

                if (tider) {
                    doc.fillColor(primaer).font('fet').fontSize(12);
                    doc.text(tider.starter[i], doc.options.margin + nrBredde, topp + 7, { width: tidBredde, lineBreak: false });
                }

                doc.fillColor(GRA).font('vanlig').fontSize(7.5);
                doc.text(kjoreplanTypeNavn(punkt.type, t).toUpperCase(), tekstX, topp + 6, {
                    width: tekstBredde,
                    characterSpacing: 0.5,
                });

                doc.fillColor('#24221d').font('fet').fontSize(11.5);
                doc.text(punkt.tittel + (punkt.varighetMin ? `  (${t('felles.antallMinutter', { n: punkt.varighetMin })})` : ''), tekstX, doc.y + 1, {
                    width: tekstBredde,
                });

                if (punkt.notat) {
                    doc.fillColor(GRA).font('kursiv').fontSize(9.5);
                    doc.text(punkt.notat, tekstX, doc.y + 1, { width: tekstBredde });
                }

                doc.moveDown(0.5);
                if (i < mote.kjoreplan.length - 1) {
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
                doc.text(tider.slutt, doc.options.margin + 26, topp, { width: 42, lineBreak: false });
                doc.fillColor(GRA).font('vanlig').fontSize(11.5);
                doc.text(t('live.ferdigCa'), doc.options.margin + 68, topp, { width: bredde - 68 });
            }
        }

        doc.end();
    });
}

function seksjonstittel(doc, tekst, primaer, bredde) {
    doc.fillColor(primaer).font('fet').fontSize(12);
    doc.text(tekst, doc.options.margin, doc.y);
    doc.moveDown(0.25);
    doc.strokeColor(LYSGRA).lineWidth(0.5)
        .moveTo(doc.options.margin, doc.y).lineTo(doc.options.margin + bredde, doc.y).stroke();
    doc.moveDown(0.6);
}

module.exports = { lagProgramPdf };
