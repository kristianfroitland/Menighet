const dns = require('dns').promises;
const net = require('net');
const nodemailer = require('nodemailer');
const { erPrivatAdresse } = require('./tryggHenting');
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

function avsender(smtp) {
    return smtp.fraNavn ? `"${smtp.fraNavn}" <${smtp.fraEpost || smtp.brukernavn}>` : (smtp.fraEpost || smtp.brukernavn);
}

function escapeHtml(tekst) {
    return String(tekst)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * Portene e-post faktisk leveres på. SMTP-oppsettet er kundens eget, og uten
 * denne lista kunne en admin peke «Send test-e-post» mot en hvilken som helst
 * port — og feilteksten skilte åpne porter fra lukkede (og viste de første
 * bytene fra tjenesten, f.eks. MySQL sin hilsen). Funnet 21. sept 2026.
 */
const SMTP_PORTER = [25, 26, 465, 587, 2525, 8025, 8465];

class SmtpFeil extends Error {
    constructor(kode) {
        super(kode);
        this.kode = kode;
    }
}

/**
 * Hvor skal vi koble til? Sjekker porten og at ingen av adressene vertsnavnet
 * peker til er intern — ved HVER sending, ikke bare ved lagring, siden DNS kan
 * endres etterpå. Vi kobler så til nøyaktig den adressen som ble sjekket
 * (sertifikatet kontrolleres fortsatt mot vertsnavnet via `servername`).
 *
 * En installasjon med egen e-posttjener på samme maskin kan slå sjekken av med
 * SMTP_TILLAT_INTERNE=1 i .env — det er et valg for den som drifter, ikke for
 * en kunde.
 */
async function smtpMaal(smtp, { tillatInterne = config.smtpTillatInterne } = {}) {
    const port = Number(smtp.port) || (smtp.sikker ? 465 : 587);
    if (!SMTP_PORTER.includes(port)) throw new SmtpFeil('port');
    const vert = String(smtp.host || '').trim().replace(/^\[(.*)\]$/, '$1');
    if (!vert) throw new SmtpFeil('vert');
    let adresser;
    if (net.isIP(vert)) {
        adresser = [vert];
    } else {
        try {
            adresser = (await dns.lookup(vert, { all: true })).map((a) => a.address);
        } catch {
            throw new SmtpFeil('kontakt');
        }
    }
    if (!tillatInterne && adresser.some(erPrivatAdresse)) throw new SmtpFeil('intern');
    return { ip: adresser[0], port, servername: net.isIP(vert) ? undefined : vert };
}

async function byggTransport(smtp, valg) {
    const maal = await smtpMaal(smtp, valg);
    return nodemailer.createTransport({
        host: maal.ip,
        port: maal.port,
        servername: maal.servername,
        secure: smtp.sikker,
        auth: smtp.brukernavn ? { user: smtp.brukernavn, pass: smtp.passord } : undefined,
        // Standarden er 2 minutter på å koble til — da hang «Send test-e-post»
        // like lenge mot en adresse som aldri svarer.
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 20000,
    });
}

/**
 * Nodemailers feil gjort om til noe admin kan handle på — uten å vise selve
 * teksten fra tjeneren. Alt som handler om tilkoblingen blir ÉN kode, så et
 * forsøk ikke kan skille en lukket port fra en åpen.
 */
function feilKode(feil) {
    if (feil instanceof SmtpFeil) return feil.kode;
    // 530 «Authentication Required» kommer ved MAIL FROM når innlogging mangler.
    if (feil && (feil.code === 'EAUTH' || feil.responseCode === 530 || feil.responseCode === 535)) return 'innlogging';
    if (feil && feil.code === 'EENVELOPE') return 'mottaker';
    if (feil && (feil.code === 'ETLS' || /certificate|ssl|tls|wrong version/i.test(feil.message || ''))) return 'tls';
    return 'kontakt';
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
 *   paaminnelse  { mottakerNavn, lenke, moteNavn, emneNavn, tidspunkt, roller }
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
        return {
            subject: t('epost.paEmne', { mote: data.emneNavn || data.moteNavn }),
            text: `${hei}\n\n${t('epost.paTekst', verdier)}\n\n${t('epost.paBe')}\n\n${data.lenke}\n`,
            // Ingen «gyldig i 7 dager» her: lenken går til møtet og utløper ikke.
            html: byggEpostHtml(tenant, {
                ...felles, utloper: false,
                innledning: `${htmlMedFet(t, 'epost.paTekst', verdier)}<br><br>${escapeHtml(t('epost.paBe'))}`,
                knappetekst: t('epost.paKnapp'),
            }),
        };
    }
    if (type === 'test') {
        return { subject: t('epost.testEmne', { site }), text: t('epost.testTekst') };
    }
    throw new Error(`Ukjent e-posttype: ${type}`);
}

/**
 * Sender en invitasjons-e-post via tenantens egen SMTP-config. Kaster ALDRI
 * — feiler sendingen (feil creds, SMTP nede, ikke konfigurert) logges og
 * returneres som { sendt: false }, slik at admin uansett får den
 * kopierbare invitasjonslenken i UI-et som fallback.
 */
async function sendInvitasjon(tenant, { til, mottakerNavn, lenke, t }) {
    if (!tenant.smtp || !tenant.smtp.aktivert || !tenant.smtp.host) {
        return { sendt: false, grunn: 'smtp_ikke_aktivert' };
    }
    try {
        const transport = await byggTransport(tenant.smtp);
        await transport.sendMail({ from: avsender(tenant.smtp), to: til, ...lagEpost('invitasjon', tenant, { mottakerNavn, lenke, t }) });
        return { sendt: true };
    } catch (feil) {
        console.error('Klarte ikke sende invitasjons-e-post:', feil.message);
        return { sendt: false, grunn: feil.message };
    }
}

/** «Du er lagt til i <organisasjon>» (v1.64) — se 'lagtTil' i lagEpost. Kaster aldri. */
async function sendLagtTil(tenant, { til, mottakerNavn, lenke, t }) {
    if (!tenant.smtp || !tenant.smtp.aktivert || !tenant.smtp.host) {
        return { sendt: false, grunn: 'smtp_ikke_aktivert' };
    }
    try {
        const transport = await byggTransport(tenant.smtp);
        await transport.sendMail({ from: avsender(tenant.smtp), to: til, ...lagEpost('lagtTil', tenant, { mottakerNavn, lenke, t }) });
        return { sendt: true };
    } catch (feil) {
        console.error('Klarte ikke sende «lagt til»-e-post:', feil.message);
        return { sendt: false, grunn: feil.message };
    }
}

/**
 * Engangslenke for å sette NYTT passord på en eksisterende konto — fra admin
 * («Send nytt passord») eller fra brukeren selv («Glemt passord», `selv`).
 */
async function sendPassordLenke(tenant, { til, mottakerNavn, lenke, t, selv }) {
    if (!tenant.smtp || !tenant.smtp.aktivert || !tenant.smtp.host) {
        return { sendt: false, grunn: 'smtp_ikke_aktivert' };
    }
    try {
        const transport = await byggTransport(tenant.smtp);
        await transport.sendMail({ from: avsender(tenant.smtp), to: til, ...lagEpost('passord', tenant, { mottakerNavn, lenke, t, selv }) });
        return { sendt: true };
    } catch (feil) {
        console.error('Klarte ikke sende passord-lenke:', feil.message);
        return { sendt: false, grunn: feil.message };
    }
}

/**
 * Påminnelse noen dager før møtet: hva du er satt opp på, og en lenke for å
 * bekrefte eller melde avbud.
 *
 * Dette er den ene e-posten som faktisk avgjør om folk møter opp, så den er
 * bevisst kort: rolle, dato, klokkeslett, én knapp.
 */
async function sendPaaminnelse(tenant, { til, mottakerNavn, moteNavn, emneNavn, tidspunkt, roller, lenke, t }) {
    if (!tenant.smtp || !tenant.smtp.aktivert || !tenant.smtp.host) {
        return { sendt: false, grunn: 'smtp_ikke_aktivert' };
    }
    try {
        const transport = await byggTransport(tenant.smtp);
        await transport.sendMail({
            from: avsender(tenant.smtp), to: til,
            ...lagEpost('paaminnelse', tenant, { mottakerNavn, moteNavn, emneNavn, tidspunkt, roller, lenke, t }),
        });
        return { sendt: true };
    } catch (feil) {
        console.error('Klarte ikke sende påminnelse:', feil.message);
        return { sendt: false, grunn: feil.message };
    }
}

/** Sender en enkel test-e-post til en oppgitt adresse — brukt av SMTP-admin-siden til å verifisere oppsettet. */
async function sendTest(tenant, tilEpost, t) {
    if (!tenant.smtp || !tenant.smtp.host) {
        return { sendt: false, kode: 'vert' };
    }
    try {
        const transport = await byggTransport(tenant.smtp);
        await transport.sendMail({ from: avsender(tenant.smtp), to: tilEpost, ...lagEpost('test', tenant, { t }) });
        return { sendt: true };
    } catch (feil) {
        // Den ekte feilteksten til serverloggen (for den som drifter), bare en
        // kode til admin.
        console.error(`SMTP-test feilet (org ${tenant.id}):`, feil.message);
        return { sendt: false, kode: feilKode(feil) };
    }
}

module.exports = { sendInvitasjon, sendPassordLenke, sendLagtTil, sendPaaminnelse, sendTest, lagEpost, smtpMaal, feilKode, byggTransport, SMTP_PORTER };
