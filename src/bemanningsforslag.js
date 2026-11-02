const { pool } = require('./db');
const usersRepo = require('./repos/users');
const staffingRolesRepo = require('./repos/staffingRoles');
const utilgjengelighetRepo = require('./repos/utilgjengelighet');

/**
 * Foreslår hvem som kan settes opp på de rollene som ennå står tomme.
 *
 * Dette er ALLTID bare et forslag. Ingenting lagres her — admin får det inn i
 * skjemaet, kan endre fritt, og må lagre selv. Automatisk bemanning uten et
 * menneske i loopen ville vært feil for en frivillighetsbasert organisasjon,
 * der «hvem passer det for akkurat nå» handler om mer enn det databasen vet.
 *
 * Rangeringen bygger på tre ting, i denne rekkefølgen:
 *  1. Hvem har ikke stått oppført på lengst tid (den som aldri har stått, først)
 *  2. Hvem har stått færrest ganger i det siste
 *  3. Navn, bare for at samme input alltid gir samme rekkefølge
 *
 * Kandidatene hentes fra «vanlige roller» på personen — tabellen som har
 * ligget der siden migrering 006 uten å bli brukt til noe.
 */

const HISTORIKK_DAGER = 180;

/** { userId: { sist: 'YYYY-MM-DD'|null, antall: n } } for hele staben. */
async function hentHistorikk(tenantId, foerDato) {
    const [rader] = await pool.query(
        `SELECT t.user_id,
                MAX(m.dato) AS sist,
                SUM(CASE WHEN m.dato >= DATE_SUB(?, INTERVAL ? DAY) THEN 1 ELSE 0 END) AS antall
           FROM tildelinger t
           JOIN meetings m ON m.id = t.meeting_id
          WHERE m.tenant_id = ? AND m.dato < ?
          GROUP BY t.user_id`,
        [foerDato, HISTORIKK_DAGER, tenantId, foerDato]
    );
    const kart = {};
    for (const r of rader) kart[r.user_id] = { sist: r.sist, antall: Number(r.antall) || 0 };
    return kart;
}

function tilDatotekst(dato) {
    if (!dato) return null;
    return dato instanceof Date ? dato.toISOString().slice(0, 10) : String(dato).slice(0, 10);
}

/**
 * @returns [{ roleId, rolleNavn, userId, navn, sist, antall }] — ett forslag
 *          per rolle som står tom. Roller som allerede har noen på seg røres
 *          ikke; forslaget fyller hull, det overstyrer aldri et valg noen
 *          allerede har tatt.
 */
async function foreslaa(tenantId, mote) {
    const [roller, personer, vanligeRoller, utilgjengelige] = await Promise.all([
        staffingRolesRepo.hentForMote(tenantId, mote.id),
        usersRepo.hentAlle(tenantId),
        usersRepo.hentVanligeRoller(tenantId),
        utilgjengelighetRepo.hentUtilgjengeligeUserIder(tenantId, mote.dato),
    ]);

    const historikk = await hentHistorikk(tenantId, mote.dato);

    // Alle som allerede er satt opp på møtet er ute av bildet — én person kan
    // kun ha én rolle om gangen, samme regel som skjemaet håndhever.
    const opptatt = new Set(mote.tildelinger.map((t) => t.userId));
    const bemannedeRoller = new Set(mote.tildelinger.map((t) => t.roleId));

    const forslag = [];
    for (const rolle of roller) {
        if (bemannedeRoller.has(rolle.id)) continue;

        const kandidater = personer
            .filter((p) => (vanligeRoller[p.id] || []).includes(rolle.id))
            .filter((p) => !opptatt.has(p.id))
            .filter((p) => !utilgjengelige.includes(p.id))
            .map((p) => {
                const h = historikk[p.id] || { sist: null, antall: 0 };
                return { person: p, sist: tilDatotekst(h.sist), antall: h.antall };
            });

        if (kandidater.length === 0) continue;

        kandidater.sort((a, b) => {
            // Den som aldri har stått oppført går først — ellers ville en ny
            // frivillig aldri blitt foreslått.
            if (a.sist === null && b.sist !== null) return -1;
            if (b.sist === null && a.sist !== null) return 1;
            if (a.sist !== b.sist) return a.sist < b.sist ? -1 : 1;
            if (a.antall !== b.antall) return a.antall - b.antall;
            return a.person.navn.localeCompare(b.person.navn, 'nb');
        });

        const valgt = kandidater[0];
        opptatt.add(valgt.person.id); // ikke foreslå samme person to ganger
        forslag.push({
            roleId: rolle.id,
            rolleNavn: rolle.navn,
            userId: valgt.person.id,
            navn: valgt.person.navn,
            sist: valgt.sist,
            antall: valgt.antall,
        });
    }

    // Roller uten en eneste kandidat er verdt å si fra om — som regel betyr
    // det at ingen har rollen som «vanlig rolle» ennå.
    const utenKandidat = roller
        .filter((r) => !bemannedeRoller.has(r.id) && !forslag.some((f) => f.roleId === r.id))
        .map((r) => r.navn);

    return { forslag, utenKandidat };
}

module.exports = { foreslaa };
