/**
 * Klient mot Nodedash sitt API for egne domener — brukes til å koble en
 * tenants egendomene til appen med SSL, automatisk, når domenet lagres.
 *
 * Aktiv bare når NODEDASH_URL og NODEDASH_DOMAINS_TOKEN er satt. Nodedash
 * setter begge selv i appens miljø når «La appen legge til egne domener» er
 * slått på (Innstillinger i Nodedash); ingenting å konfigurere her.
 *
 * Nodedash godtar bare domener som peker til appen i offentlig DNS (samme
 * adresse som appens eget domene, en CNAME til det, eller Cloudflare), og
 * appen kan bare fjerne domener den har lagt til selv. Feilmeldingene fra
 * Nodedash kan nevne adresser og IP-er — vis dem aldri rått til tenant-admin.
 */
const { config } = require('./config');

function erKonfigurert() {
    return !!(config.nodedash.url && config.nodedash.token);
}

async function kall(metode, sti, body) {
    if (!erKonfigurert()) {
        throw new Error('Nodedash-integrasjonen er ikke konfigurert (NODEDASH_URL/NODEDASH_DOMAINS_TOKEN mangler).');
    }
    const res = await fetch(`${config.nodedash.url}/api/self${sti}`, {
        method: metode,
        headers: {
            Authorization: `Bearer ${config.nodedash.token}`,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const feil = new Error(data.error || `Nodedash svarte ${res.status}`);
        feil.status = res.status;
        throw feil;
    }
    return data;
}

// { domains: [{ domain, ssl }] } — domenene appen selv har lagt til
const status = () => kall('GET', '/domains');
const leggTil = (domene) => kall('POST', '/domains', { domain: domene });
const fjern = (domene) => kall('DELETE', `/domains/${encodeURIComponent(domene)}`);

module.exports = { erKonfigurert, status, leggTil, fjern };
