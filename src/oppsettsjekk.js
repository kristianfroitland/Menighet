/**
 * Sjekkliste for en fersk organisasjon.
 *
 * En admin som nettopp har fått en tom installasjon vet ikke hva som må på
 * plass før appen er til nytte. Uten roller kan ingen bemannes; uten personer
 * er det ingen å bemanne MED. Resten er nyttig, men ikke nødvendig.
 *
 * Ingen egen tabell: statusen leses av dataene som allerede finnes. Da kan
 * den ikke komme i utakt med virkeligheten, og det finnes ingen «ferdig»-flagg
 * noen må huske å sette. Kortet forsvinner av seg selv når det som MÅ være på
 * plass er på plass — derfor trengs heller ingen «ikke vis igjen»-knapp.
 */

/**
 * @param {object} data — { roller, personer, settings, harKalenderfeed, moduler }
 *   `moduler` (v1.63, `tenant.moduler`): roller er bare et punkt når organisasjonen har noe
 *   som bruker dem (Bemanning, Søndagsskole, Mat) — ellers peker punktet på en side som er
 *   stengt. Uten `moduler` tas alt med.
 * @returns {{ punkter, gjenstaarPaakrevd, ferdig, antallFerdig, antallTotalt }}
 */
function sjekkliste(basePath, t, data) {
    const { roller = [], personer = [], settings = {}, harKalenderfeed = false, moduler = null } = data || {};
    const harRoller = !moduler || ['bemanning', 'sondagsskole', 'mat'].some((m) => moduler.has(m));

    const punkter = [
        harRoller && {
            key: 'roller',
            paakrevd: true,
            ferdig: roller.length > 0,
            tekst: t('oppstart.roller'),
            hjelp: t('oppstart.rollerHjelp'),
            url: `${basePath}/admin-roller`,
        },
        {
            key: 'personer',
            paakrevd: true,
            // Én person er den som satte opp organisasjonen. Først når det
            // finnes flere er det noen å faktisk sette opp på et møte.
            ferdig: personer.length > 1,
            tekst: t('oppstart.personer'),
            hjelp: t('oppstart.personerHjelp'),
            url: `${basePath}/admin-personer`,
        },
        {
            key: 'epost',
            paakrevd: false,
            ferdig: !!(settings.smtp && settings.smtp.aktivert),
            tekst: t('oppstart.epost'),
            hjelp: t('oppstart.epostHjelp'),
            url: `${basePath}/admin-smtp`,
        },
        {
            key: 'merkevare',
            paakrevd: false,
            ferdig: !!(settings.logoUrl || settings.fargePrimaer),
            tekst: t('oppstart.merkevare'),
            hjelp: t('oppstart.merkevareHjelp'),
            url: `${basePath}/admin-merkevare`,
        },
        {
            key: 'kalender',
            paakrevd: false,
            ferdig: harKalenderfeed,
            tekst: t('oppstart.kalender'),
            hjelp: t('oppstart.kalenderHjelp'),
            url: `${basePath}/admin-kalender`,
        },
    ].filter(Boolean);

    const gjenstaarPaakrevd = punkter.filter((p) => p.paakrevd && !p.ferdig).length;
    return {
        punkter,
        gjenstaarPaakrevd,
        // «Ferdig» betyr at kortet kan forsvinne — altså at det påkrevde er
        // gjort. De valgfrie punktene skal aldri holde kortet i live for evig.
        ferdig: gjenstaarPaakrevd === 0,
        antallFerdig: punkter.filter((p) => p.ferdig).length,
        antallTotalt: punkter.length,
    };
}

module.exports = { sjekkliste };
