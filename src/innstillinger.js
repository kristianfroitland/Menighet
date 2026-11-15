/**
 * Lista over innstillingssider — ÉN definisjon, brukt to steder.
 *
 * Menyen og innstillingssiden viste tidligere hver sin kopi. To lister som
 * skal si det samme kommer før eller siden i utakt: en ny side legges til på
 * det ene stedet, og blir usynlig på det andre.
 *
 * `beskrivelse` finnes bare fordi siden trenger den. Menyen bruker den ikke —
 * der er det plassen som teller, ikke forklaringen.
 */

/**
 * @param {string} basePath — tenantens `/t/<slug>`
 * @param {function} t — oversetteren for DENNE brukerens språk
 * @param {string|null} rolle — auth-rollen, eller null
 * @param {boolean} erMasterAdmin
 * @param {boolean} erDemo — en demo (v1.58): sidene som er sperret der, vises ikke
 *   (middleware/tenant.js#DEMO_SPERRET)
 * @param {boolean} kanIntercomBase — med i gruppen «Basestasjoner» (v1.81, `res.locals.kanIntercomBase`); admin får siden uansett
 * @param {Set|null} moduler — organisasjonens moduler (v1.63, `tenant.moduler`); null = alle.
 *   En side for en modul de ikke har, vises ikke (og gir 404, se server.js).
 */
function innstillingssider(basePath, t, rolle, erMasterAdmin = false, erDemo = false, moduler = null, erProve = false, kanIntercomBase = false) {
    const har = (...m) => !moduler || m.some((x) => moduler.has(x));
    const erAdmin = rolle === 'admin' || erMasterAdmin;
    const ansattEllerHoyere = erAdmin || rolle === 'ansatt';
    const moteredigerer = ansattEllerHoyere || rolle === 'moteleder';

    return [
        { key: 'roller',    url: `${basePath}/admin-roller`,    tekst: t('nav.roller'),
          beskrivelse: t('innst.roller'),    vis: ansattEllerHoyere && har('bemanning', 'sondagsskole', 'mat') },
        { key: 'personer',  url: `${basePath}/admin-personer`,  tekst: t('nav.personer'),
          beskrivelse: t('innst.personer'),  vis: ansattEllerHoyere },
        { key: 'maler',     url: `${basePath}/admin-maler`,     tekst: t('nav.maler'),
          beskrivelse: t('innst.maler'),     vis: ansattEllerHoyere && har('kjoreplan') },
        { key: 'kalender',  url: `${basePath}/admin-kalender`,  tekst: t('nav.import'),
          beskrivelse: t('innst.kalender'),  vis: ansattEllerHoyere && !erDemo && har('moter') },
        // Møteleder skal med her: det er ofte de som teller og registrerer.
        { key: 'besok',     url: `${basePath}/admin-besok`,     tekst: t('nav.besok'),
          beskrivelse: t('innst.besok'),     vis: moteredigerer && har('besok') },
        // Intercom (v1.81): kanalene. Selve intercomen er i hovedmenyen.
        { key: 'intercom-kanaler', url: `${basePath}/intercom/kanaler`, tekst: t('nav.intercomKanaler'),
          beskrivelse: t('innst.intercom'),  vis: ansattEllerHoyere && har('intercom') },
        // Basestasjonen: egen knapp, for admin og dem i gruppen «Basestasjoner» (som ellers ikke har noe her).
        { key: 'intercom-base', url: `${basePath}/intercom/base`, tekst: t('nav.intercomBase'),
          beskrivelse: t('innst.intercomBase'), vis: har('intercom') && (erAdmin || kanIntercomBase) },
        { key: 'oppsett',   url: `${basePath}/admin-oppsett`,   tekst: t('nav.oppsett'),
          beskrivelse: t('innst.oppsett'),   vis: ansattEllerHoyere },
        { key: 'merkevare', url: `${basePath}/admin-merkevare`, tekst: t('nav.merkevare'),
          beskrivelse: t('innst.merkevare'), vis: erAdmin },
        { key: 'sso',       url: `${basePath}/admin-sso`,       tekst: t('nav.sso'),
          beskrivelse: t('innst.sso'),       vis: erAdmin && !erDemo },
        { key: 'url',       url: `${basePath}/admin-url`,       tekst: t('nav.url'),
          beskrivelse: t('innst.url'),       vis: erAdmin && !erDemo && !erProve },
        { key: 'eksport',   url: `${basePath}/admin-eksport`,   tekst: t('nav.eksport'),
          beskrivelse: t('innst.eksport'),   vis: erAdmin },
        // API-nøkler og webhooks (v1.91): bare admin, og ikke i en demo (de når ut av sandkassen).
        { key: 'integrasjoner', url: `${basePath}/admin-integrasjoner`, tekst: t('nav.integrasjoner'),
          beskrivelse: t('innst.integrasjoner'), vis: erAdmin && !erDemo && har('integrasjoner') },
        // Bare admin: loggen viser hva alle andre har gjort, også med personer.
        { key: 'aktivitet', url: `${basePath}/admin-aktivitet`, tekst: t('nav.aktivitet'),
          beskrivelse: t('innst.aktivitet'), vis: erAdmin },
    ].filter((p) => p.vis);
}

module.exports = { innstillingssider };
