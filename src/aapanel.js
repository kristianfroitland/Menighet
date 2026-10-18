const crypto = require('crypto');
const { config } = require('./config');

/**
 * Tynn klient mot aaPanel sitt eget HTTP-API — brukes KUN til å automatisere
 * de samme stegene som ellers gjøres manuelt i aaPanel-grensesnittet når en
 * tenant registrerer et egendomene: opprette et omvendt-proxy-nettsted mot
 * denne Node-appen, og hente/installere et Let's Encrypt-sertifikat.
 *
 * Helt inaktiv (alle funksjoner kaster) med mindre AAPANEL_URL og
 * AAPANEL_API_KEY er satt i .env — se config.js.
 *
 * Alle endepunkter/feltnavn under er verifisert direkte mot aaPanel sin
 * egen kildekode (github.com/aaPanel/aaPanel, spesielt
 * mod/project/proxy/comMod.py + class/acme_v2.py) — IKKE mot et tredjeparts
 * wrapper-bibliotek, som viste seg å ha feil metodenavn og feltnavn for
 * nettsted-opprettelsen (kalte en metode som ikke fantes). aaPanel svarer
 * likevel med HTTP 200 og en feilmelding i JSON-kroppen i så fall — se
 * kall()'s status-sjekk, som fanger nettopp denne typen stille feil.
 *
 * Reverse-proxy-prosjekter navngis internt i aaPanel etter DOMENET selv
 * (ikke et fritt valgbart prosjektnavn) — samme streng brukes derfor
 * konsekvent som "site_name" gjennom hele denne filen.
 */

function erKonfigurert() {
    return !!(config.aapanel.url && config.aapanel.apiKey);
}

function lagAuth() {
    const requestTime = Math.floor(Date.now() / 1000);
    const nokkelHash = crypto.createHash('md5').update(config.aapanel.apiKey).digest('hex');
    const requestToken = crypto.createHash('md5').update(String(requestTime) + nokkelHash).digest('hex');
    return { request_time: requestTime, request_token: requestToken };
}

async function kall(endpoint, params) {
    if (!erKonfigurert()) {
        throw new Error('aaPanel-integrasjonen er ikke konfigurert (AAPANEL_URL/AAPANEL_API_KEY mangler i .env).');
    }
    const body = new URLSearchParams({ ...lagAuth(), ...params });
    // aaPanel-panelet på en intern IP bruker så godt som alltid et
    // selvsignert sertifikat (ingen offentlig CA utsteder sertifikater for
    // private IP-adresser) — Node avviser det som standard. Slår derfor av
    // sertifikat-verifisering, men KUN rundt akkurat dette ene kallet mot
    // aaPanel selv (gjenopprettes umiddelbart i finally), ikke globalt for
    // resten av appens nettverkstrafikk.
    const varOppr = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    let res;
    try {
        if (config.aapanel.url.startsWith('https:')) {
            process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
        }
        res = await fetch(`${config.aapanel.url}${endpoint}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString(),
        });
    } catch (feil) {
        // Node sin fetch skjuler den faktiske årsaken bak en generisk
        // "fetch failed" — den ekte grunnen (feil sertifikat, koblingen
        // avvist, feil vert osv.) ligger i .cause. Ta den med eksplisitt
        // slik at feilloggen viser noe faktisk brukbart i stedet for bare "fetch failed".
        // (Admin i organisasjonen ser den ikke — den inneholder AAPANEL_URL, se adminUrl.js.)
        const arsak = feil.cause ? `${feil.cause.code || feil.cause.message || feil.cause}` : feil.message;
        throw new Error(`Klarte ikke koble til aaPanel på ${config.aapanel.url} (${arsak}). Sjekk at AAPANEL_URL er riktig (protokoll+port) og at API-et faktisk er aktivert i aaPanel.`);
    } finally {
        // process.env.X = undefined blir til STRENGEN "undefined" i Node,
        // ikke fraværende — må slette nøkkelen eksplisitt hvis den ikke var
        // satt fra før, ellers etterlater vi et globalt "gift" miljø.
        if (varOppr === undefined) {
            delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
        } else {
            process.env.NODE_TLS_REJECT_UNAUTHORIZED = varOppr;
        }
    }
    const tekst = await res.text();
    let data;
    try {
        data = JSON.parse(tekst);
    } catch {
        throw new Error(`Uventet svar fra aaPanel (ikke gyldig JSON): ${tekst.slice(0, 200)}`);
    }
    if (!res.ok) {
        throw new Error(`aaPanel svarte ${res.status}: ${JSON.stringify(data)}`);
    }
    // aaPanel har (minst) to ulike svarformater internt: {status:true/false,
    // msg} og {status:0/-1, message} — sistnevnte har 0 for suksess, som er
    // "falsy" i JS, så vi kan IKKE bare sjekke "truthy". Sjekker derfor
    // eksplisitt etter de to kjente feil-verdiene, ikke fravær av suksess.
    // Uten denne sjekken svarer aaPanel med HTTP 200 + en feilmelding i
    // JSON-kroppen ved f.eks. ukjent handling eller valideringsfeil — og et
    // kall som IKKE sjekker dette vil feilaktig tro alt gikk bra (nøyaktig
    // det som skjedde med den første versjonen av opprettNettsted her).
    if (data && (data.status === false || data.status === -1)) {
        throw new Error(`aaPanel rapporterte feil: ${data.msg || data.message || JSON.stringify(data)}`);
    }
    return data;
}

/**
 * Oppretter et omvendt-proxy-nettsted i aaPanel for et tenant-egendomene,
 * pekende mot denne Node-appen lokalt på serveren. Trygt å kalle selv om
 * kundens DNS ikke har rukket å peke riktig ennå — påvirker ikke det.
 */
async function opprettNettsted(domene) {
    return kall('/project/proxy/create/1', {
        domains: domene,
        proxy_pass: `http://127.0.0.1:${config.port}`,
        proxy_host: '$http_host',
        proxy_path: '/',
        proxy_type: 'http',
        keepuri: 1,
        remark: 'Showflow – automatisk opprettet for tenant-egendomene',
    });
}

/**
 * Slår opp det numeriske nettsted-id-en aaPanel selv bruker internt for et
 * reverse-proxy-prosjekt (aaPanel-databasen kjenner det kun på dette
 * tallet — apply_cert_api under krever et ekte id fra "sites"-tabellen).
 * Reverse-proxy-prosjekter vises IKKE i den generelle
 * "/data?action=getData&table=sites"-listen (den filtrerer dem bort) — må
 * derfor bruke proxy-modulens EGEN liste-metode, som svarer i formatet
 * {status, message:{data:[...]}} (aaPanel sin "return_message"-konvensjon,
 * forskjellig fra den flate formen den generelle nettsted-listen bruker).
 */
async function hentNettstedId(domene) {
    const svar = await kall('/project/proxy/get_list/1', {
        p: 1,
        limit: 50,
        search: domene,
    });
    const data = svar && svar.message && svar.message.data;
    const rad = Array.isArray(data) && data.find((r) => r.name === domene);
    if (!rad) {
        throw new Error(`Fant ikke nettstedet "${domene}" i aaPanel sin nettsted-liste — opprett nettstedet på nytt først.`);
    }
    return rad.id;
}

/**
 * Ber om og installerer et Let's Encrypt-sertifikat for domenet. Krever at
 * domenets DNS FAKTISK peker til denne serveren allerede (HTTP-01-
 * utfordringen slår feil ellers) — kalles derfor som et eget, manuelt steg
 * i UI-et, ikke automatisk rett etter opprettNettsted, for å unngå
 * mislykkede forsøk som teller mot Let's Encrypt sin rate-begrensning.
 *
 * Reverse-proxy-prosjekter har SIN EGEN apply_cert_api/set_ssl (under
 * /project/proxy/...) — atskilt fra den generelle /acme- og
 * /site?action=SetSSL-flyten som gjelder for vanlige nettsteder.
 */
async function hentSSL(domene) {
    const nettstedId = await hentNettstedId(domene);

    const sertifikat = await kall('/project/proxy/apply_cert_api/1', {
        site_name: domene,
        domains: JSON.stringify([domene]),
        id: nettstedId,
        auth_to: nettstedId,
        auth_type: 'http',
        auto_wildcard: 0,
    });
    if (!sertifikat || !sertifikat.private_key || !sertifikat.cert) {
        throw new Error(`Klarte ikke hente sertifikat: ${JSON.stringify(sertifikat)}`);
    }
    const fullKjede = sertifikat.root ? `${sertifikat.cert}\n${sertifikat.root}` : sertifikat.cert;

    return kall('/project/proxy/set_ssl/1', {
        site_name: domene,
        key: sertifikat.private_key,
        csr: fullKjede,
    });
}

module.exports = { erKonfigurert, opprettNettsted, hentSSL };
