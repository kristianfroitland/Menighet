const { pool } = require('./db');
const { lagOversetter } = require('./i18n');
const tenantsRepo = require('./repos/tenants');
const { sendPaaminnelse, kanSende } = require('./mailer');
const { formaterDato } = require('./helpers');
const { config } = require('./config');
const { ovelsenGjelder } = require('./ics');

/**
 * Sender e-postpåminnelse til alle som er satt opp på et møte som nærmer seg.
 *
 * Kjøres av den samme timesjobben som kalendersynken i server.js. Én
 * påminnelse per person per møte — `sendte_paaminnelser` har en unik nøkkel
 * på (møte, person), så selv om jobben kjører oftere enn planlagt, eller to
 * ganger samtidig, kan ingen få den to ganger.
 *
 * Øvelsen (v1.74): har møtet en øvelse som gjelder personen (samme regel som kalenderen, `ovelsenGjelder`),
 * regnes dagene fra øvelsen, og påminnelsen nevner den. Det er fortsatt én påminnelse per møte.
 */

async function tenantsMedPaaminnelse() {
    const [rader] = await pool.query(
        `SELECT ts.tenant_id FROM tenant_settings ts
         JOIN tenants t ON t.id = ts.tenant_id
         WHERE t.status = 'active' AND t.demo_utloper IS NULL AND ts.paaminnelse_dager > 0`
    );
    return rader.map((r) => r.tenant_id);
}

/**
 * De som skal ha påminnelse nå: satt opp på et møte innenfor vinduet, ikke
 * allerede varslet, og som ikke allerede har meldt avbud (da er beskjeden
 * gitt begge veier).
 */
async function finnMottakere(tenantId, dager) {
    const [rader] = await pool.query(
        `SELECT m.id AS meeting_id, m.dato, m.tid, m.tittel, m.ovelse_dato, m.ovelse_tid,
                m.dato <= DATE_ADD(CURDATE(), INTERVAL ? DAY) AS mote_innen,
                (m.ovelse_tid IS NOT NULL AND m.ovelse_dato >= CURDATE()) AS har_ovelse,
                u.id AS user_id, u.navn, u.epost, u.sprak, r.id AS role_id, r.navn AS rolle
         FROM meetings m
         JOIN tildelinger td ON td.meeting_id = m.id
         JOIN users u ON u.id = td.user_id
         JOIN staffing_roles r ON r.id = td.role_id
         LEFT JOIN sendte_paaminnelser sp ON sp.meeting_id = m.id AND sp.user_id = u.id
         WHERE m.tenant_id = ?
           AND m.kalender_avlyst = FALSE
           AND m.dato >= CURDATE()
           AND LEAST(m.dato, IF(m.ovelse_tid IS NOT NULL AND m.ovelse_dato >= CURDATE(), m.ovelse_dato, m.dato))
               <= DATE_ADD(CURDATE(), INTERVAL ? DAY)
           AND td.svar <> 'avslatt'
           AND u.status = 'active'
           AND u.skjult = FALSE
           AND u.epost IS NOT NULL AND u.epost <> ''
           AND sp.user_id IS NULL
         ORDER BY m.dato, u.id`,
        [Number(dager), tenantId, Number(dager)]
    );
    return rader;
}

/** Øvelsens punkter med rollene, per møte: { møteId: [{ rolleIder }] }. */
async function ovelsePunkter(moteIder) {
    if (moteIder.length === 0) return {};
    const [rader] = await pool.query(
        `SELECT k.meeting_id, k.id, kr.role_id FROM kjoreplan_items k
           LEFT JOIN kjoreplan_item_roller kr ON kr.kjoreplan_item_id = k.id
          WHERE k.er_ovelse = TRUE AND k.meeting_id IN (?)`,
        [moteIder]
    );
    const perMote = {};
    for (const r of rader) {
        const punkter = (perMote[r.meeting_id] = perMote[r.meeting_id] || new Map());
        if (!punkter.has(r.id)) punkter.set(r.id, { rolleIder: [] });
        if (r.role_id) punkter.get(r.id).rolleIder.push(r.role_id);
    }
    return Object.fromEntries(Object.entries(perMote).map(([id, punkter]) => [id, [...punkter.values()]]));
}

/**
 * Hvem som skal ha påminnelse nå, og om øvelsen skal stå i den. En person som bare er innenfor fristen
 * fordi møtet har en øvelse, men som øvelsen ikke gjelder, venter til møtet selv er innenfor.
 */
async function hvemNaa(personer) {
    const medOvelse = [...new Set(personer.filter((p) => p.har_ovelse).map((p) => p.meeting_id))];
    const punkter = await ovelsePunkter(medOvelse);
    const ut = [];
    for (const p of personer) {
        const gjelder = !!p.har_ovelse && ovelsenGjelder({
            ovelse: { punkter: punkter[p.meeting_id] || [] },
            tildelinger: p.rolleIder.map((roleId) => ({ userId: p.user_id, roleId })),
        }, p.user_id);
        if (!p.mote_innen && !gjelder) continue;
        ut.push({ ...p, ovelseGjelder: gjelder });
    }
    return ut;
}

/** Én person kan ha flere roller på samme møte — det skal bli én e-post. */
function grupper(rader) {
    const kart = new Map();
    for (const r of rader) {
        const nokkel = `${r.meeting_id}:${r.user_id}`;
        if (!kart.has(nokkel)) kart.set(nokkel, { ...r, roller: [], rolleIder: [] });
        kart.get(nokkel).roller.push(r.rolle);
        kart.get(nokkel).rolleIder.push(r.role_id);
    }
    return [...kart.values()];
}

/**
 * Full nettadresse til organisasjonen.
 *
 * Resten av appen bygger lenker ut fra forespørselen man står i, men denne
 * jobben kjøres av en timer og har ingen forespørsel. Har kunden et eget
 * domene, er det riktig vert; ellers hovedinstallasjonens BASE_URL. Finnes
 * ingen av delene, kan vi ikke lage en lenke som virker i en e-post — da er
 * det bedre å la være å sende enn å sende en påminnelse ingen kan trykke på.
 */
function grunnUrlFor(tenant) {
    if (tenant.customDomain) return `https://${tenant.customDomain}`;
    return (config.baseUrlOverride || '').replace(/\/+$/, '');
}

/** Det som går inn i påminnelsen til én person — på personens språk, også datoen og «kl.». */
function paaminnelseFor(p, tenant, grunnUrl) {
    const t = lagOversetter(p.sprak);
    return {
        til: p.epost,
        mottakerNavn: p.navn,
        // Uten tittel: «møtet» i teksten (datoen står rett etter), datoen i emnet.
        moteNavn: p.tittel || t('epost.motet'),
        emneNavn: p.tittel || formaterDato(p.dato, t),
        tidspunkt: t('epost.tidspunkt', { dato: formaterDato(p.dato, t), tid: (p.tid || '').slice(0, 5) }),
        roller: p.roller,
        ovelse: p.ovelseGjelder
            ? t('epost.tidspunkt', { dato: formaterDato(p.ovelse_dato, t), tid: String(p.ovelse_tid).slice(0, 5) })
            : null,
        lenke: `${grunnUrl}${tenant.basePath}/mote/${p.meeting_id}`,
        t,
    };
}

async function kjorForTenant(tenantId) {
    const tenant = await tenantsRepo.hentTenantVedId(tenantId);
    if (!tenant) return 0;
    // Påminnelser er om vakter — uten Bemanning (v1.63) sendes ingen, heller ikke om gamle.
    if (!require('./moduler').harModul(tenant, 'bemanning')) return 0;
    // Uten e-post står jobben stille: påminnelsen merkes som sendt FØR utsending (under), så ellers var
    // alle påminnelsene brukt opp den dagen e-posten kom tilbake.
    if (!kanSende(tenant)) return 0;

    const grunnUrl = grunnUrlFor(tenant);
    if (!grunnUrl) {
        console.warn(
            `Hopper over påminnelser for «${tenant.navn}»: mangler adresse å lenke til. ` +
                'Sett BASE_URL i .env, eller gi organisasjonen et eget domene under URL.'
        );
        return 0;
    }

    const rader = await finnMottakere(tenantId, tenant.settings.paaminnelseDager);
    let sendt = 0;

    for (const p of await hvemNaa(grupper(rader))) {
        // Merkes som sendt FØR utsending. Feiler e-posten, er det bedre at én
        // påminnelse uteblir enn at samme person får den hver time til
        // e-postserveren svarer igjen.
        try {
            await pool.query(
                'INSERT INTO sendte_paaminnelser (tenant_id, meeting_id, user_id) VALUES (?, ?, ?)',
                [tenantId, p.meeting_id, p.user_id]
            );
        } catch (feil) {
            if (feil.code === 'ER_DUP_ENTRY') continue; // en annen kjøring rakk det først
            throw feil;
        }

        const resultat = await sendPaaminnelse(tenant, paaminnelseFor(p, tenant, grunnUrl));
        if (resultat.sendt) sendt++;
    }
    return sendt;
}

async function kjorAlle() {
    let total = 0;
    for (const id of await tenantsMedPaaminnelse()) {
        try {
            total += await kjorForTenant(id);
        } catch (feil) {
            // Én organisasjons feil skal ikke stoppe påminnelsene for de andre.
            console.error(`Påminnelser feilet for tenant ${id}:`, feil.message);
        }
    }
    return total;
}

module.exports = { kjorAlle, kjorForTenant, paaminnelseFor };
