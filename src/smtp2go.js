/**
 * All e-post fra appen går gjennom API-et til smtp2go (v1.65): invitasjoner, passordlenker, påminnelser
 * og svar fra innboksen. Nøkkelen og avsenderadressen er installasjonens (SMTP2GO_API_KEY og EPOST_FRA i miljøet),
 * ikke en organisasjons. Organisasjonens navn står som avsendernavn (se mailer.js).
 *
 * `send` kaster aldri: den svarer { sendt: true } eller { sendt: false, grunn }. Kallstedene har sin egen
 * reserve (admin får den kopierbare invitasjonslenken), så en e-post som ikke gikk, skal ikke velte siden.
 *
 * Grunnene: av (ikke satt opp), mottaker (ugyldig adresse), kontakt (fikk ikke svar), avvist (smtp2go sa nei).
 * Hva smtp2go faktisk svarte, går til feilloggen. Nøkkelen skrives aldri ut.
 */
const { config } = require('./config');

const TIDSFRIST_MS = 15000;

function erPaa() {
    return !!(config.epost.apiNokkel && config.epost.fra);
}

/**
 * «Navn» <adresse>. Navnet er organisasjonens eget og kan inneholde hva som helst, så alt som ville
 * endret formatet, fjernes (komma og lignende er trygt inne i anførselstegnene).
 */
function medNavn(navn, adresse) {
    const rent = String(navn || '').replace(/[\r\n"<>\\]/g, ' ').replace(/\s+/g, ' ').trim();
    return rent ? `"${rent}" <${adresse}>` : adresse;
}

/**
 * Én adresse og ikke noe annet. Adressene skriver en admin eller en besøkende inn selv, og uten denne kunne
 * «a@x.no, b@y.no» eller «Navn <a@x.no>» sendt til flere enn den ene, gjennom vår konto.
 */
function gyldigMottaker(adresse) {
    return typeof adresse === 'string' && adresse.length <= 254 && /^[^\s<>,;:"'()\\@]+@[^\s<>,;:"'()\\@]+$/.test(adresse);
}

async function send({ fraNavn, til, emne, tekst, html, svarTil }) {
    if (!erPaa()) return { sendt: false, grunn: 'av' };
    if (!gyldigMottaker(til)) return { sendt: false, grunn: 'mottaker' };

    const kropp = { sender: medNavn(fraNavn, config.epost.fra), to: [til], subject: emne, text_body: tekst };
    if (html) kropp.html_body = html;
    if (svarTil && gyldigMottaker(svarTil)) kropp.custom_headers = [{ header: 'Reply-To', value: svarTil }];

    let svar;
    let data = null;
    try {
        svar = await fetch(config.epost.apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Smtp2go-Api-Key': config.epost.apiNokkel },
            body: JSON.stringify(kropp),
            signal: AbortSignal.timeout(TIDSFRIST_MS),
        });
        data = await svar.json().catch(() => null);
    } catch (feil) {
        console.error('E-post ble ikke sendt (smtp2go svarer ikke):', feil.name);
        return { sendt: false, grunn: 'kontakt' };
    }

    // API-et svarer 200 også når en e-post feiler, så det er tallene som teller.
    const d = (data && data.data) || {};
    if (svar.ok && Number(d.succeeded) >= 1 && !Number(d.failed)) return { sendt: true };

    const kode = d.error_code || (data && data.error_code) || (Array.isArray(d.failures) && d.failures[0]) || 'ukjent';
    console.error(`E-post ble ikke sendt (smtp2go ${svar.status}):`, String(kode).slice(0, 200));
    return { sendt: false, grunn: 'avvist' };
}

module.exports = { erPaa, send, medNavn, gyldigMottaker };
