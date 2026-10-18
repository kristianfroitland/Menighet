/**
 * Finner uoverensstemmelser mellom vedlegg i databasen og filer på disk.
 *
 * Bakgrunnen: «Fant ikke filen på disk» i produksjon. Feilen ser ut som en
 * kodefeil, men er nesten alltid at radene overlevde en utrulling mens
 * `uploads/` ikke gjorde det — databasen husker en fil ingen har lenger.
 *
 * Rapporterer begge retninger:
 *  - RAD UTEN FIL: det brukeren møter som en 404 i Notestativet.
 *  - FIL UTEN RAD: opptar plass, men er ufarlig. Slettes ikke automatisk;
 *    en fil er billig, og et skript som sletter uten å bli bedt om det er
 *    ikke noe man vil ha stående på en produksjonsserver.
 *
 * Kjøres med:  node scripts/sjekk-vedlegg.js
 */
const fs = require('fs');
const path = require('path');
const { pool } = require('../src/db');
const vedlegg = require('../src/vedlegg');
const designFiler = require('../src/designFiler');

// Samme rot som selve appen bruker, så UPLOADS_MAPPE respekteres. Den var tidligere
// hardkodet, og sjekken lette da på feil sted på en server med egen lagringsmappe.
const LAGRINGSROT = vedlegg.LAGRINGSROT;

function alleFilerUnder(rot) {
    const funnet = [];
    if (!fs.existsSync(rot)) return funnet;
    for (const oppf of fs.readdirSync(rot, { withFileTypes: true })) {
        const full = path.join(rot, oppf.name);
        if (oppf.isDirectory()) funnet.push(...alleFilerUnder(full));
        else funnet.push(full);
    }
    return funnet;
}

(async () => {
    const [rader] = await pool.query(
        `SELECT v.id, v.tenant_id, v.kjoreplan_item_id, v.sang_id,
                v.opprinnelig_navn, v.lagret_filnavn, t.slug
           FROM kjoreplan_vedlegg v
           JOIN tenants t ON t.id = v.tenant_id
          ORDER BY v.tenant_id, v.id`
    );

    // Filer finnes i tre tabeller, hver med sin egen mappe: kjøreplanvedlegg (noter og
    // øvingsspor), samtalevedlegg (chat) og designfiler (bestillinger). Alle tre må
    // regnes med, ellers meldes de to andre som «filer uten rad».
    const [samtaleRader] = await pool.query(
        `SELECT v.id, v.tenant_id, v.samtale_id, v.opprinnelig_navn, v.lagret_filnavn, t.slug
           FROM samtale_vedlegg v JOIN tenants t ON t.id = v.tenant_id
          ORDER BY v.tenant_id, v.id`
    );
    const [designRader] = await pool.query(
        `SELECT v.id, v.tenant_id, v.bestilling_id, v.opprinnelig_navn, v.lagret_filnavn, t.slug
           FROM design_filer v JOIN tenants t ON t.id = v.tenant_id
          ORDER BY v.tenant_id, v.id`
    );

    const forventet = new Set();
    const utenFil = [];

    const sjekkRad = (r, eier, sti) => {
        forventet.add(path.resolve(sti));
        if (!fs.existsSync(sti)) utenFil.push({ ...r, eier, sti });
    };

    for (const r of rader) {
        // Samme valg som serveringsruten gjør: en sang-eid fil ligger under
        // <tenant>/sang/<sangId>/, en punkt-eid under <tenant>/<punktId>/.
        if (r.sang_id) sjekkRad(r, `sang ${r.sang_id}`, vedlegg.stiTilSang(r.tenant_id, r.sang_id, r.lagret_filnavn));
        else sjekkRad(r, `punkt ${r.kjoreplan_item_id}`, vedlegg.stiTil(r.tenant_id, r.kjoreplan_item_id, r.lagret_filnavn));
    }
    for (const r of samtaleRader) {
        sjekkRad(r, `samtale ${r.samtale_id}`, vedlegg.stiTilSamtale(r.tenant_id, r.samtale_id, r.lagret_filnavn));
    }
    for (const r of designRader) {
        sjekkRad(r, `designbestilling ${r.bestilling_id}`, designFiler.stiTil(r.tenant_id, r.bestilling_id, r.lagret_filnavn));
    }

    const paaDisk = alleFilerUnder(LAGRINGSROT).map((f) => path.resolve(f));
    const utenRad = paaDisk.filter((f) => !forventet.has(f));

    const antallRader = rader.length + samtaleRader.length + designRader.length;
    console.log(`\n${antallRader} vedlegg i databasen (${rader.length} noter/spor, ${samtaleRader.length} chat, ${designRader.length} design), ${paaDisk.length} filer på disk.\n`);

    if (utenFil.length === 0) {
        console.log('  Ingen rader mangler fil. Alt som er registrert kan hentes.');
    } else {
        console.log(`  ${utenFil.length} RAD(ER) UTEN FIL — disse gir «Fant ikke filen på disk»:\n`);
        for (const r of utenFil) {
            console.log(`    [${r.slug}] vedlegg ${r.id} · ${r.eier} · «${r.opprinnelig_navn}»`);
            console.log(`      lette etter: ${r.sti}`);
        }
        console.log('\n  Er dette mange på én gang, er `uploads/` mest sannsynlig');
        console.log('  ikke bevart gjennom en utrulling eller en gjenoppretting.');
    }

    console.log('');
    if (utenRad.length === 0) {
        console.log('  Ingen filer uten rad.');
    } else {
        console.log(`  ${utenRad.length} fil(er) uten rad i databasen (opptar plass, ufarlig):`);
        for (const f of utenRad.slice(0, 20)) console.log('    ' + path.relative(LAGRINGSROT, f));
        if (utenRad.length > 20) console.log(`    … og ${utenRad.length - 20} til`);
    }
    console.log('');

    await pool.end();
    process.exit(utenFil.length > 0 ? 1 : 0);
})();
