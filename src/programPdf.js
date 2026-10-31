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
 */

const STANDARD_PRIMAER = '#1f3a2e'; // --grantre
const STANDARD_AKSENT = '#e8a33d'; // --lampe
const HEX_FARGE_REGEX = /^#[0-9a-fA-F]{6}$/;

const GRA = '#666054';
const LYSGRA = '#d8d2c4';

function farge(verdi, standard) {
    return HEX_FARGE_REGEX.test(verdi || '') ? verdi : standard;
}

/**
 * Bygger PDF-en og returnerer den som én Buffer. Vi samler opp i minnet i
 * stedet for å strømme rett til responsen, slik at en feil underveis kan
 * håndteres med en skikkelig feilmelding — strømmer vi, er statuskoden
 * allerede sendt når feilen oppstår.
 */
function lagProgramPdf({ mote, roller, personer, tenant, formaterDato, kjoreplanTypeNavn, finnPerson, tider, ferdigTekst }) {
    return new Promise((resolve, reject) => {
        const primaer = farge(tenant.settings.fargePrimaer, STANDARD_PRIMAER);
        const aksent = farge(tenant.settings.fargeAksent, STANDARD_AKSENT);

        const doc = new PDFDocument({ size: 'A4', margin: 42 });
        const biter = [];
        doc.on('data', (b) => biter.push(b));
        doc.on('end', () => resolve(Buffer.concat(biter)));
        doc.on('error', reject);

        const bredde = doc.page.width - doc.options.margin * 2;

        // ---------- Topp ----------
        doc.fillColor(GRA).font('Helvetica').fontSize(9);
        doc.text((tenant.settings.siteNavn || '').toUpperCase(), { align: 'center', characterSpacing: 1 });
        doc.moveDown(0.35);
        doc.fillColor(primaer).font('Helvetica-Bold').fontSize(22);
        doc.text(mote.tittel || formaterDato(mote.dato), { align: 'center' });
        doc.moveDown(0.2);
        doc.fillColor(GRA).font('Helvetica').fontSize(11);
        // Har møtet en tittel, blir datoen underteksten — ellers stod datoen
        // både som overskrift og undertekst.
        const undertekst = mote.tittel
            ? `${formaterDato(mote.dato)} · ${mote.tid}`
            : mote.tid;
        doc.text(undertekst + (mote.notat ? ' · ' + mote.notat : ''), { align: 'center' });

        doc.moveDown(0.9);
        doc.strokeColor(primaer).lineWidth(1.5)
            .moveTo(doc.options.margin, doc.y).lineTo(doc.options.margin + bredde, doc.y).stroke();
        doc.moveDown(1.2);

        // ---------- Medvirkende ----------
        const perRolle = {};
        mote.tildelinger.forEach((t) => {
            (perRolle[t.roleId] = perRolle[t.roleId] || []).push(t.userId);
        });
        const bemannede = roller.filter((r) => perRolle[r.id] && perRolle[r.id].length > 0);

        if (bemannede.length > 0) {
            seksjonstittel(doc, 'Medvirkende', primaer, bredde);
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
                        return p ? p.navn : 'Ikke satt';
                    })
                    .join(', ');

                doc.fillColor(GRA).font('Helvetica').fontSize(8);
                doc.text(rolle.navn.toUpperCase(), x, startY, { width: kolonneBredde, characterSpacing: 0.5 });
                doc.fillColor('#24221d').font('Helvetica').fontSize(10.5);
                doc.text(navn, x, doc.y + 1, { width: kolonneBredde });
                maksY = Math.max(maksY, doc.y);
            });
            doc.y = maksY;
            doc.moveDown(1.4);
        }

        // ---------- Program ----------
        seksjonstittel(doc, 'Program', primaer, bredde);

        if (mote.kjoreplan.length === 0) {
            doc.fillColor(GRA).font('Helvetica-Oblique').fontSize(10).text('Ingen punkter lagt til ennå.');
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

                doc.fillColor(aksent).font('Helvetica-Bold').fontSize(12);
                doc.text(String(i + 1), doc.options.margin, topp + 7, { width: nrBredde });

                if (tider) {
                    doc.fillColor(primaer).font('Helvetica-Bold').fontSize(12);
                    doc.text(tider.starter[i], doc.options.margin + nrBredde, topp + 7, { width: tidBredde, lineBreak: false });
                }

                doc.fillColor(GRA).font('Helvetica').fontSize(7.5);
                doc.text(kjoreplanTypeNavn(punkt.type).toUpperCase(), tekstX, topp + 6, {
                    width: tekstBredde,
                    characterSpacing: 0.5,
                });

                doc.fillColor('#24221d').font('Helvetica-Bold').fontSize(11.5);
                doc.text(punkt.tittel + (punkt.varighetMin ? `  (${punkt.varighetMin} min)` : ''), tekstX, doc.y + 1, {
                    width: tekstBredde,
                });

                if (punkt.notat) {
                    doc.fillColor(GRA).font('Helvetica-Oblique').fontSize(9.5);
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
                doc.fillColor(primaer).font('Helvetica-Bold').fontSize(12);
                doc.text(tider.slutt, doc.options.margin + 26, topp, { width: 42, lineBreak: false });
                doc.fillColor(GRA).font('Helvetica').fontSize(11.5);
                doc.text(ferdigTekst, doc.options.margin + 68, topp, { width: bredde - 68 });
            }
        }

        doc.end();
    });
}

function seksjonstittel(doc, tekst, primaer, bredde) {
    doc.fillColor(primaer).font('Helvetica-Bold').fontSize(12);
    doc.text(tekst, doc.options.margin, doc.y);
    doc.moveDown(0.25);
    doc.strokeColor(LYSGRA).lineWidth(0.5)
        .moveTo(doc.options.margin, doc.y).lineTo(doc.options.margin + bredde, doc.y).stroke();
    doc.moveDown(0.6);
}

module.exports = { lagProgramPdf };
