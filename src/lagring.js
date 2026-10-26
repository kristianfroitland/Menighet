/**
 * Lagring per organisasjon (v1.60): størrelsen på uploads/<organisasjon>/ — alle
 * opplastede filer (vedlegg, noter og øvingsspor, designfiler, chatfiler) ligger der.
 * Grunnlaget for prisen etter lagring (se /master/ressursbruk).
 *
 * BARE LESING: denne modulen sletter aldri noe. Symlenker følges ikke, så en lenke
 * ut av mappa kan ikke telle andres filer.
 */
const fsp = require('fs').promises;
const path = require('path');
const { LAGRINGSROT } = require('./vedlegg');

/** → { bytes, filer } for alt under `mappe`. En mappe som ikke finnes, er tom. */
async function malMappe(mappe) {
    let oppforinger;
    try {
        oppforinger = await fsp.readdir(mappe, { withFileTypes: true });
    } catch (feil) {
        if (feil.code === 'ENOENT') return { bytes: 0, filer: 0 };
        throw feil;
    }
    let bytes = 0;
    let filer = 0;
    for (const o of oppforinger) {
        const sti = path.join(mappe, o.name);
        if (o.isSymbolicLink()) continue;
        if (o.isDirectory()) {
            const under = await malMappe(sti);
            bytes += under.bytes;
            filer += under.filer;
        } else if (o.isFile()) {
            bytes += (await fsp.stat(sti)).size;
            filer++;
        }
    }
    return { bytes, filer };
}

function mappeFor(tenantId) {
    const id = Number(tenantId);
    // Aldri hele uploads-mappa: en tom eller ugyldig id ville ellers målt alle.
    if (!Number.isInteger(id) || id <= 0) throw new Error(`Ugyldig organisasjons-id: ${tenantId}`);
    return path.join(LAGRINGSROT, String(id));
}

async function malOrganisasjon(tenantId) {
    return malMappe(mappeFor(tenantId));
}

/** Måler alle ekte organisasjoner (ikke demoer) og lagrer resultatet. → antall målt */
async function malAlle() {
    const tenantsRepo = require('./repos/tenants');
    const ressursRepo = require('./repos/ressursbruk');
    let antall = 0;
    for (const t of await tenantsRepo.listAlle()) {
        await ressursRepo.lagreLagring(t.id, await malOrganisasjon(t.id));
        antall++;
    }
    return antall;
}

module.exports = { malMappe, malOrganisasjon, malAlle, mappeFor };
