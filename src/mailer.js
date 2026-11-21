const smtp2go = require('./smtp2go');
const { innenfor } = require('./ratelimit');
const { config } = require('./config');
const { lagOversetter } = require('./i18n');

/**
 * E-postene skrives på mottakerens språk (v1.49): kallstedet sender med `t`
 * for mottakeren (påminnelser, nytt passord), eller for den som sender når
 * mottakeren ikke har valgt språk ennå (invitasjoner). Uten `t`: norsk.
 */
function tFor(t) {
    return typeof t === 'function' ? t : lagOversetter(null);
}

/** En oversatt setning som HTML, med verdiene i fet skrift. Både teksten og verdiene escapes. */
function htmlMedFet(t, nokkel, verdier) {
    return escapeHtml(t(nokkel)).replace(/\{(\w+)\}/g, (treff, navn) =>
        (verdier[navn] !== undefined ? `<strong>${escapeHtml(verdier[navn])}</strong>` : treff));
}

function escapeHtml(tekst) {
    return String(tekst)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

const STANDARD_PRIMAER = '#1f3a2e'; // samme som --grantre i public/style.css
const STANDARD_AKSENT = '#e8a33d'; // samme som --lampe i public/style.css
const HEX_FARGE_REGEX = /^#[0-9a-fA-F]{6}$/;

/**
 * Bygger en merkevare-tilpasset HTML-e-post (logo, primær-/aksentfarge fra
 * tenantens Merkevare-innstillinger, med fornuftige standardfarger fra
 * appens egen palett når tenanten ikke har satt egne). Tabellbasert layout
 * og kun inline CSS — nødvendig for at det skal se riktig ut i e-postklienter
 * som Outlook, ikke bare i nettlesere.
 */
function byggEpostHtml(tenant, { t, mottakerNavn, lenke, innledning, knappetekst, utloper }) {
    const primaer = HEX_FARGE_REGEX.test(tenant.settings.fargePrimaer || '') ? tenant.settings.fargePrimaer : STANDARD_PRIMAER;
    const aksent = HEX_FARGE_REGEX.test(tenant.settings.fargeAksent || '') ? tenant.settings.fargeAksent : STANDARD_AKSENT;
    const siteNavn = escapeHtml(tenant.settings.siteNavn);

    const topptekst = tenant.settings.logoUrl
        ? `<img src="${tenant.settings.logoUrl}" alt="${siteNavn}" style="max-height:56px; max-width:220px;">`
        : `<span style="font-family:Georgia,'Times New Roman',serif; font-size:22px; font-weight:bold; color:${primaer};">${siteNavn}</span>`;

    return `
<div style="background:#f4f2ec; padding:32px 16px; font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px; margin:0 auto;">
    <tr><td style="text-align:center; padding-bottom:24px;">${topptekst}</td></tr>
    <tr><td style="background:#ffffff; border-radius:10px; padding:32px; color:#24221d; font-size:15px; line-height:1.6;">
      <p style="margin:0 0 16px;">${escapeHtml(t('epost.hei', { navn: mottakerNavn }))}</p>
      <p style="margin:0 0 16px;">${innledning}</p>
      <div style="text-align:center; margin:28px 0;">
        <a href="${lenke}" style="background:${primaer}; color:#ffffff; text-decoration:none; padding:13px 30px; border-radius:8px; font-weight:bold; font-size:15px; display:inline-block;">${escapeHtml(knappetekst)}</a>
      </div>
      <p style="font-size:13px; color:#767267; margin:0 0 8px;">${escapeHtml(t('epost.fallback'))}</p>
      <p style="font-size:13px; margin:0 0 20px; word-break:break-all;"><a href="${lenke}" style="color:${aksent};">${lenke}</a></p>
      ${utloper ? `<p style="font-size:13px; color:#767267; margin:0;">${escapeHtml(t('epost.gyldig'))}</p>` : ''}
    </td></tr>
    <tr><td style="text-align:center; padding-top:20px; font-size:12px; color:#9a9585;">
      ${escapeHtml(t('bunn.enTjenesteLevertAv'))} <a href="https://wlg.no" style="color:#9a9585;">WLG Media</a>
    </td></tr>
  </table>
</div>`.trim();
}

/**
 * Innholdet i hver e-post — emne, ren tekst og HTML — uten å sende noe. Ren
 * funksjon, så språk og innhold kan testes uten en e-posttjener.
 *
 *   invitasjon   { mottakerNavn, lenke }
 *   passord      { mottakerNavn, lenke, selv } — selv: brukeren ba om det selv
 *                («Glemt passord»), ikke en administrator
 *   paaminnelse  { mottakerNavn, lenke, moteNavn, emneNavn, tidspunkt, roller, ovelse }
 *   henvendelseSvar { mottakerNavn, svar, lenke } — svar fra innboksen hos MSP-admin (v1.70)
 *   proveStart   { mottakerNavn, kirke, lenke } — lenken som starter prøveperioden (v1.73)
 *   provePaaminnelse { mottakerNavn, kirke, dato, lenke } — prøveperioden går snart ut (v1.73)
 *   test         {}
 */
function lagEpost(type, tenant, data = {}) {
    const t = tFor(data.t);
    const site = tenant.settings.siteNavn;
    const hei = t('epost.hei', { navn: data.mottakerNavn });
    const felles = { t, mottakerNavn: data.mottakerNavn, lenke: data.lenke };
    if (type === 'invitasjon') {
        return {
            subject: t('epost.invEmne', { site }),
            text: `${hei}\n\n${t('epost.invInnledning', { site })}\n\n${data.lenke}\n\n${t('epost.gyldig')}`,
            html: byggEpostHtml(tenant, {
                ...felles, utloper: true,
                innledning: htmlMedFet(t, 'epost.invInnledning', { site }),
                knappetekst: t('epost.invKnapp'),
            }),
        };
    }
    if (type === 'passord') {
        // Ordlyden må være tydelig på at kontoen allerede finnes — ellers ser den
        // ut som en phishing-e-post. Og den må si hvem som ba om den: «En
        // administrator» var feil når brukeren selv trykket «Glemt passord».
        const nokkel = data.selv ? 'epost.pwSelvInnledning' : 'epost.pwInnledning';
        return {
            subject: t('epost.pwEmne', { site }),
            text: `${hei}\n\n${t(nokkel, { site })}\n\n${data.lenke}\n\n${t('epost.gyldig')} ${t('epost.pwIkkeBedt')}`,
            html: byggEpostHtml(tenant, {
                ...felles, utloper: true,
                innledning: `${htmlMedFet(t, nokkel, { site })} ${escapeHtml(t('epost.pwIkkeBedt'))}`,
                knappetekst: t('epost.pwKnapp'),
            }),
        };
    }
    if (type === 'lagtTil') {
        // Personen har allerede en konto (v1.64) og er lagt til i en ny organisasjon uten
        // invitasjon. Ingen lenke som setter noe — bare til innloggingen, med passordet de har.
        return {
            subject: t('epost.lagtTilEmne', { site }),
            text: `${hei}\n\n${t('epost.lagtTilTekst', { site })}\n\n${data.lenke}\n`,
            html: byggEpostHtml(tenant, {
                ...felles, utloper: false,
                innledning: htmlMedFet(t, 'epost.lagtTilTekst', { site }),
                knappetekst: t('epost.lagtTilKnapp'),
            }),
        };
    }
    if (type === 'paaminnelse') {
        const verdier = { roller: (data.roller || []).join(', '), mote: data.moteNavn, tidspunkt: data.tidspunkt };
        // Øvelsen før møtet (v1.74), når den gjelder mottakeren.
        const ovelse = data.ovelse ? { tidspunkt: data.ovelse } : null;
        return {
            subject: t('epost.paEmne', { mote: data.emneNavn || data.moteNavn }),
            text: `${hei}\n\n${t('epost.paTekst', verdier)}${ovelse ? `\n\n${t('epost.paOvelse', ovelse)}` : ''}\n\n${t('epost.paBe')}\n\n${data.lenke}\n`,
            // Ingen «gyldig i 7 dager» her: lenken går til møtet og utløper ikke.
            html: byggEpostHtml(tenant, {
                ...felles, utloper: false,
                innledning: `${htmlMedFet(t, 'epost.paTekst', verdier)}${ovelse ? `<br><br>${htmlMedFet(t, 'epost.paOvelse', ovelse)}` : ''}<br><br>${escapeHtml(t('epost.paBe'))}`,
                knappetekst: t('epost.paKnapp'),
            }),
        };
    }
    if (type === 'proveStart') {
        return {
            subject: t('epost.proveEmne', { kirke: data.kirke }),
            text: `${hei}\n\n${t('epost.proveTekst', { kirke: data.kirke })}\n\n${data.lenke}\n`,
            html: byggEpostHtml(tenant, {
                ...felles, utloper: false,
                innledning: htmlMedFet(t, 'epost.proveTekst', { kirke: data.kirke }),
                knappetekst: t('epost.proveKnapp'),
            }),
        };
    }
    if (type === 'provePaaminnelse') {
        return {
            subject: t('epost.provePaaminnelseEmne', { kirke: data.kirke, dato: data.dato }),
            text: `${hei}\n\n${t('epost.provePaaminnelseTekst', { kirke: data.kirke, dato: data.dato })}\n\n${data.lenke}\n`,
            html: byggEpostHtml(tenant, {
                ...felles, utloper: false,
                innledning: htmlMedFet(t, 'epost.provePaaminnelseTekst', { kirke: data.kirke, dato: data.dato }),
                knappetekst: t('epost.provePaaminnelseKnapp'),
            }),
        };
    }
    if (type === 'henvendelseSvar') {
        return {
            subject: t('epost.svarEmne', { site }),
            text: `${hei}\n\n${data.svar}\n\n${t('epost.svarBe')}\n\n${data.lenke}\n`,
            html: byggEpostHtml(tenant, {
                ...felles, utloper: false,
                innledning: `${escapeHtml(data.svar).replace(/\n/g, '<br>')}<br><br>${escapeHtml(t('epost.svarBe'))}`,
                knappetekst: t('epost.svarKnapp'),
            }),
        };
    }
    if (type === 'test') {
        return { subject: t('epost.testEmne', { site }), text: t('epost.testTekst') };
    }
    throw new Error(`Ukjent e-posttype: ${type}`);
}

// Standardnavnet en ny organisasjon får (migrering 057) sier ingenting om hvem e-posten er fra.
const STANDARD_VISNINGSNAVN = 'Showflow';

/** Kan det sendes e-post for denne organisasjonen? Bestemmer også hva sidene sier og viser. */
function kanSende(tenant) {
    return smtp2go.erPaa() && !(tenant && tenant.demo);
}

/**
 * Sender én e-post for en organisasjon (v1.65). Kaster ALDRI: feiler sendingen, svares det { sendt: false },
 * slik at admin uansett får den kopierbare invitasjonslenken.
 *
 * En demo sender aldri: den er åpen for hvem som helst, og kunne ellers brukt vår konto til å sende e-post
 * til hvem som helst. Grensen per organisasjon er av samme grunn: kontoen og avsenderdomenet er felles, så én
 * organisasjon skal ikke kunne ødelegge leveringen for de andre.
 */
async function sendFor(tenant, til, type, data) {
    if (!kanSende(tenant)) return { sendt: false, grunn: tenant && tenant.demo ? 'demo' : 'av' };
    if (!await innenfor(`epost:${tenant.id}`, config.epost.perTime, 60 * 60 * 1000)) {
        console.warn(`E-post stoppet: organisasjon ${tenant.id} har nådd grensen på ${config.epost.perTime} i timen`);
        return { sendt: false, grunn: 'grense' };
    }
    const innhold = lagEpost(type, tenant, data);
    const siteNavn = tenant.settings && tenant.settings.siteNavn;
    return smtp2go.send({
        fraNavn: siteNavn && siteNavn !== STANDARD_VISNINGSNAVN ? siteNavn : tenant.navn,
        til,
        emne: innhold.subject,
        tekst: innhold.text,
        html: innhold.html,
    });
}

function sendInvitasjon(tenant, { til, mottakerNavn, lenke, t }) {
    return sendFor(tenant, til, 'invitasjon', { mottakerNavn, lenke, t });
}

/** «Du er lagt til i <organisasjon>» (v1.64) — se 'lagtTil' i lagEpost. */
function sendLagtTil(tenant, { til, mottakerNavn, lenke, t }) {
    return sendFor(tenant, til, 'lagtTil', { mottakerNavn, lenke, t });
}

/**
 * Engangslenke for å sette NYTT passord på en eksisterende konto — fra admin
 * («Send nytt passord») eller fra brukeren selv («Glemt passord», `selv`).
 */
function sendPassordLenke(tenant, { til, mottakerNavn, lenke, t, selv }) {
    return sendFor(tenant, til, 'passord', { mottakerNavn, lenke, t, selv });
}

function sendPaaminnelse(tenant, { til, mottakerNavn, moteNavn, emneNavn, tidspunkt, roller, ovelse, lenke, t }) {
    return sendFor(tenant, til, 'paaminnelse', { mottakerNavn, moteNavn, emneNavn, tidspunkt, roller, ovelse, lenke, t });
}

/**
 * Svar fra innboksen (v1.70). Fra Showflow, ikke organisasjonen: det er vi som svarer, også på en feilmelding fra en
 * av deres folk. `tenant` er null for kontaktskjemaet. Bare MSP-admin kan utløse dette, så grensen per organisasjon
 * trengs ikke, men en demo sender likevel aldri.
 */
async function sendHenvendelseSvar(tenant, { til, mottakerNavn, svar, lenke, svarTil, t }) {
    if (!kanSende(tenant)) return { sendt: false, grunn: tenant && tenant.demo ? 'demo' : 'av' };
    const innhold = lagEpost('henvendelseSvar', { settings: { siteNavn: STANDARD_VISNINGSNAVN } }, { t, mottakerNavn, svar, lenke });
    return smtp2go.send({ fraNavn: STANDARD_VISNINGSNAVN, til, emne: innhold.subject, tekst: innhold.text, html: innhold.html, svarTil });
}

/**
 * Prøveperioden (v1.73): fra Showflow, ikke fra en organisasjon, med svar til KONTAKT_TIL. Lenken til start går til
 * en adresse hvem som helst kan ha skrevet inn, så grensene ligger i src/proveperiode.js (per adresse) og i skjemaet.
 */
function sendProveStart({ til, mottakerNavn, kirke, lenke, svarTil, t }) {
    if (!kanSende(null)) return Promise.resolve({ sendt: false, grunn: 'av' });
    const innhold = lagEpost('proveStart', { settings: { siteNavn: STANDARD_VISNINGSNAVN } }, { t, mottakerNavn, kirke, lenke });
    return smtp2go.send({ fraNavn: STANDARD_VISNINGSNAVN, til, emne: innhold.subject, tekst: innhold.text, html: innhold.html, svarTil });
}

function sendProvePaaminnelse({ til, mottakerNavn, kirke, dato, lenke, svarTil, t }) {
    if (!kanSende(null)) return Promise.resolve({ sendt: false, grunn: 'av' });
    const innhold = lagEpost('provePaaminnelse', { settings: { siteNavn: STANDARD_VISNINGSNAVN } }, { t, mottakerNavn, kirke, dato, lenke });
    return smtp2go.send({ fraNavn: STANDARD_VISNINGSNAVN, til, emne: innhold.subject, tekst: innhold.text, html: innhold.html, svarTil });
}

/** Test-e-post fra master-panelet, for å se at nøkkelen og avsenderen virker. Går ikke via noen organisasjon. */
function sendTest(til, t) {
    const innhold = lagEpost('test', { settings: { siteNavn: STANDARD_VISNINGSNAVN } }, { t });
    return smtp2go.send({ fraNavn: STANDARD_VISNINGSNAVN, til, emne: innhold.subject, tekst: innhold.text });
}

module.exports = { kanSende, sendInvitasjon, sendPassordLenke, sendLagtTil, sendPaaminnelse, sendHenvendelseSvar, sendProveStart, sendProvePaaminnelse, sendTest, lagEpost };
