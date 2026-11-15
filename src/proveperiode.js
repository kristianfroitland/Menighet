/**
 * Prøveperioden fra «Bestill en demo» på salgssiden (v1.73, migrering 072). Valgt av brukeren 7. nov 2026:
 *
 *  1. Skjemaet lagres i innboksen som før, og i tillegg går en lenke på e-post (`registrer`). Ingen organisasjon ennå:
 *     skjemaet er åpent for alle, og en organisasjon lages bare for den som eier adressen.
 *  2. Lenken (`/prov/<token>`, src/routes/prov.js) lager organisasjonen med navnet på menigheten, gjør personen til
 *     admin med passordet de velger (bekreftet, siden lenken bare gikk på e-post), og logger dem inn (`start`).
 *  3. Den varer i PROVE_DAGER. Alt utenom eget domene (middleware/tenant.js#proveSperre).
 *  4. Påminnelse på e-post 7 dager og 1 dag før, til administratorene, og henvendelsen i innboksen merkes ulest
 *     (`kjor`, timesjobben i server.js).
 *  5. Når tiden er ute, stenges den (proveSperre viser en side), og etter SLETT_ETTER_DAGER slettes den med filene.
 *     MSP-admin gjør den om til lisens, eller forlenger, på /master/tenants/:id.
 *
 * Alt som sletter, har vilkåret i spørringen (repos/tenants.js), og `bare` avgrenser til testens egne id-er.
 */
const bcrypt = require('bcryptjs');
const tenantsRepo = require('./repos/tenants');
const usersRepo = require('./repos/users');
const staffingRolesRepo = require('./repos/staffingRoles');
const registreringer = require('./repos/proveregistreringer');
const henvendelserRepo = require('./repos/henvendelser');
const mailer = require('./mailer');
const vedlegg = require('./vedlegg');
const { config } = require('./config');
const { lagOversetter } = require('./i18n');
const { datoISetning } = require('./helpers');
const juss = require('./juss');

const PROVE_DAGER = 30;
const SLETT_ETTER_DAGER = 60;
const FORLENG_DAGER = 14;
// Så mange lenker en adresse kan få i døgnet. Skjemaet har sine egne grenser per IP og samlet.
const MAKS_PER_EPOST_DOGN = 3;
const MIN_PASSORD = 8;
const PAAMINNELSER = [['sju', 7], ['en', 1]];

/** Adressen til organisasjonen, laget av navnet på menigheten. Aldri «demo-» (reservert for /demo). */
function lagSlug(navn) {
    const grunn = String(navn || '').toLowerCase()
        .replace(/æ/g, 'ae').replace(/ø/g, 'o').replace(/å/g, 'a')
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
        .slice(0, 48).replace(/-+$/, '');
    const slug = grunn || 'menighet';
    return slug === 'demo' || slug.startsWith('demo-') ? `m-${slug}` : slug;
}

/** Fra skjemaet: en lenke på e-post, med mindre adressen har fått nok lenker i dag. Kaster aldri. */
async function registrer({ navn, kirke, epost }, sprak, henvendelseId, grunnUrl) {
    try {
        if ((await registreringer.antallSiste(epost, 24)) >= MAKS_PER_EPOST_DOGN) return { sendt: false, grunn: 'grense' };
        const token = await registreringer.opprett({ navn, kirke, epost, sprak, henvendelseId });
        const svar = await mailer.sendProveStart({
            til: epost, mottakerNavn: navn, kirke, lenke: `${grunnUrl}/prov/${token}`, svarTil: config.kontakt.til, t: lagOversetter(sprak),
        });
        return { sendt: !!svar.sendt, grunn: svar.grunn };
    } catch (feil) {
        console.error('Prøveperiode: registreringen feilet:', feil.message);
        return { sendt: false, grunn: 'feil' };
    }
}

/** Har adressen en konto med et passord personen satte selv? Da brukes det, og det trengs ikke noe nytt. */
async function harEgenKonto(epost) {
    const konto = await usersRepo.finnKontoVedEpost(epost);
    return !!(konto && konto.bekreftet && konto.passord_hash && !konto.sperret) ? konto : null;
}

/**
 * Lenken brukes: organisasjonen lages, og personen blir admin. Svarer { feil } ('ugyldig', 'passord') eller
 * { tenantId, userId }. Lenken tas i bruk før noe lages, så den aldri lager to; feiler noe etter det, kan den brukes igjen.
 */
async function start(token, { passord = '', passordIgjen = '', kalenderDomene }) {
    const reg = await registreringer.finnGyldig(token);
    if (!reg) return { feil: 'ugyldig' };
    const konto = await harEgenKonto(reg.epost);
    if (!konto && (String(passord).length < MIN_PASSORD || passord !== passordIgjen)) return { feil: 'passord' };
    if (!(await registreringer.taIBruk(token))) return { feil: 'ugyldig' };
    try {
        const grunn = lagSlug(reg.kirke);
        let tenantId = null;
        for (let n = 1; n <= 50 && !tenantId; n++) {
            const slug = n === 1 ? grunn : `${grunn.slice(0, 44)}-${n}`;
            try {
                tenantId = await tenantsRepo.opprett({ slug, navn: reg.kirke, kalenderDomene, opprettetAv: null });
            } catch (feil) {
                if (feil.code !== 'ER_DUP_ENTRY') throw feil;
            }
        }
        if (!tenantId) throw new Error('fant ingen ledig adresse');
        await tenantsRepo.settProve(tenantId, PROVE_DAGER);
        // Siden sa at starten er et ja til vilkårene og databehandleravtalen (v1.90). Uten publiserte dokumenter
        // sto det ingenting der, og da føres ingenting.
        const aksept = juss.forAksept(reg.sprak === 'nb' ? 'nb' : 'en');
        if (aksept) await tenantsRepo.settVilkarGodtatt(tenantId, aksept.tekst, `${reg.navn} <${reg.epost}>`);
        await staffingRolesRepo.seedStandardroller(tenantId, reg.sprak);
        let userId;
        if (konto) {
            userId = await usersRepo.leggTilEksisterende(tenantId, konto.id, { navn: reg.navn, epost: reg.epost, rolle: 'admin' });
        } else {
            ({ id: userId } = await usersRepo.opprettInvitasjon(tenantId, { navn: reg.navn, epost: reg.epost, rolle: 'admin' }));
            // Lenken gikk bare på e-post: personen eier adressen, og passordet er bekreftet (se «Kontoer» i CLAUDE.md).
            await usersRepo.settPassordOgAktiver(userId, bcrypt.hashSync(passord, 10), { bekreftet: true });
        }
        // Språket fra skjemaet (v1.85): en som registrerte seg på engelsk, fikk ellers appen på norsk.
        await usersRepo.settSprak(tenantId, userId, reg.sprak === 'nb' ? 'nb' : 'en');
        await registreringer.settTenant(token, tenantId);
        return { tenantId, userId, harKonto: !!konto };
    } catch (feil) {
        await registreringer.slippIgjen(token);
        throw feil;
    }
}

/** Timesjobben: påminnelser, stenging skjer av seg selv (proveSperre), og sletting 60 dager etter. */
async function kjor({ grunnUrl = config.baseUrlOverride || '', bare = null } = {}) {
    const tillatt = bare ? new Set(bare.map(Number)) : null;
    const med = (id) => !tillatt || tillatt.has(Number(id));
    let sendt = 0;
    let slettet = 0;
    for (const [merke, dager] of PAAMINNELSER) {
        for (const id of await tenantsRepo.proverForPaaminnelse(merke, dager)) {
            if (!med(id) || !(await tenantsRepo.merkProveVarslet(id, merke))) continue;
            const tenant = await tenantsRepo.hentTenantVedId(id);
            if (!tenant || !tenant.prove) continue;
            for (const admin of await registreringer.adminerFor(id)) {
                const t = lagOversetter(admin.sprak);
                const svar = await mailer.sendProvePaaminnelse({
                    til: admin.epost, mottakerNavn: admin.navn, kirke: tenant.navn, dato: datoISetning(tenant.prove.utloper, t),
                    lenke: `${(grunnUrl || '').replace(/\/$/, '')}/t/${tenant.slug}/admin`, svarTil: config.kontakt.til, t,
                });
                if (svar.sendt) sendt++;
            }
            // MSP-admin ser den i innboksen igjen, med prøveperioden øverst (masterHenvendelse.ejs).
            const henvendelseId = await registreringer.henvendelseFor(id);
            if (henvendelseId) await henvendelserRepo.merkUlest(henvendelseId);
        }
    }
    for (const id of await tenantsRepo.proverTilSletting(SLETT_ETTER_DAGER)) {
        if (!med(id)) continue;
        if (await tenantsRepo.slettUtloptProve(id, SLETT_ETTER_DAGER)) {
            slettet++;
            await vedlegg.fjernOrganisasjonensFiler(id).catch((feil) => console.error(`Prøveperiode ${id}: filene ble ikke slettet:`, feil.message));
        }
    }
    if (!bare) await registreringer.rydd();
    return { sendt, slettet };
}

module.exports = { lagSlug, registrer, start, kjor, harEgenKonto, PROVE_DAGER, SLETT_ETTER_DAGER, FORLENG_DAGER, MIN_PASSORD };
