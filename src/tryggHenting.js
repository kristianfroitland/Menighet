/**
 * Henter en adresse en KUNDE har skrevet inn — med harde grenser.
 *
 * Brukt av kalenderimporten (src/kalenderimport.js). Før v1.44 hentet den
 * adressen med `fetch()` uten noen grenser, og sikkerhetsgjennomgangen 21.
 * sept 2026 beviste med en sonde mot en scratch-server:
 *  - en adresse på det interne nettverket (`http://127.0.0.1:…`) ble godtatt
 *    og hentet — serveren kunne brukes til å nå tjenester som bare skal være
 *    tilgjengelige lokalt;
 *  - ett svar på 120 MB løftet HELE serverprosessen fra 115 til 709 MB minne,
 *    og alle kundene fikk 1,6 s svartid mens det pågikk;
 *  - en tjeneste som aldri svarer holdt synkroniseringen i live i minutter.
 * Appen er ÉN delt prosess for alle kunder, så én organisasjons kalenderlenke
 * skal aldri kunne gjøre appen treg for de andre.
 *
 * Tre ting verdt å vite før du endrer noe her:
 *
 * 1. **Adressesjekken skjer i DNS-oppslaget, ved hver tilkobling** — ikke én
 *    gang på den innskrevne adressen. Ellers kunne en offentlig adresse
 *    omdirigere til `http://127.0.0.1`, eller et vertsnavn peke dit (eller
 *    bytte IP mellom sjekk og tilkobling). `tryggLookup` gis til
 *    http/https-modulen, som bruker den for HVER forespørsel, også etter en
 *    omdirigering. En IP-adresse skrevet rett inn går ikke via DNS, og
 *    sjekkes derfor for seg.
 * 2. **Omdirigeringer følges for hånd** (maks `maksOmdirigeringer`), med én
 *    felles frist for hele kjeden — ellers kunne fem omdirigeringer på 14 s
 *    hver holdt forbindelsen i over et minutt.
 * 3. `tillatPrivat` finnes KUN for testene (som må kunne kjøre en falsk
 *    kalender på 127.0.0.1 for å måle størrelses- og tidsgrensen). `true`
 *    slipper alt, en liste med `vert:port` slipper bare dem — slik kan en test
 *    bevise at en omdirigering fra en TILLATT adresse til en annen intern
 *    adresse stoppes. Ingen produksjonskode sender den med.
 */
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');

const STANDARD = {
    maksBytes: 10 * 1024 * 1024,
    tidsavbruddMs: 15000,
    maksOmdirigeringer: 5,
};

class HentingFeil extends Error {
    constructor(kode, melding) {
        super(melding);
        this.kode = kode;
    }
}

function ipv4TilTall(ip) {
    return ip.split('.').reduce((sum, del) => sum * 256 + Number(del), 0);
}

// [nettverk, prefikslengde] — adresser som aldri er en offentlig kalendertjeneste.
const PRIVATE_IPV4 = [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
    ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16],
    ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([nett, prefiks]) => [ipv4TilTall(nett), prefiks]);

/**
 * Utvider en IPv6-adresse til 8 tall à 16 bit. Håndterer «::» og en innebygd
 * IPv4-del til slutt (::ffff:127.0.0.1). Returnerer null for noe som ikke er
 * gyldig IPv6.
 */
function utvidIpv6(ip) {
    let a = ip.toLowerCase().split('%')[0];
    const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
    if (v4) {
        if (net.isIP(v4[1]) !== 4) return null;
        const t = ipv4TilTall(v4[1]);
        a = a.slice(0, -v4[1].length) + ((t >>> 16) & 0xffff).toString(16) + ':' + (t & 0xffff).toString(16);
    }
    const halvdeler = a.split('::');
    if (halvdeler.length > 2) return null;
    const venstre = halvdeler[0] ? halvdeler[0].split(':') : [];
    const hoyre = halvdeler.length === 2 && halvdeler[1] ? halvdeler[1].split(':') : [];
    const mangler = 8 - venstre.length - hoyre.length;
    if (halvdeler.length === 1 ? mangler !== 0 : mangler < 1) return null;
    const grupper = [...venstre, ...Array(halvdeler.length === 2 ? mangler : 0).fill('0'), ...hoyre].map((g) => parseInt(g, 16));
    return grupper.length === 8 && grupper.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? grupper : null;
}

const ipv4Fra = (hoy, lav) => [hoy >> 8, hoy & 255, lav >> 8, lav & 255].join('.');

/**
 * Er dette en adresse på et internt, lokalt eller reservert nettverk?
 *
 * IPv6 utvides FØRST til sin fulle form. URL-parseren skriver om
 * `[::ffff:127.0.0.1]` til `::ffff:7f00:1`, og en sjekk som så etter den
 * prikkede formen slapp den gjennom — funnet ved måling, ikke kodelesing.
 * Alle formene som pakker inn en IPv4-adresse (innpakket, kompatibel, NAT64,
 * 6to4) sjekkes mot IPv4-reglene.
 */
function erPrivatAdresse(ip) {
    const type = net.isIP(ip);
    if (type === 4) {
        const tall = ipv4TilTall(ip);
        return PRIVATE_IPV4.some(([nett, prefiks]) => {
            const maske = prefiks === 0 ? 0 : (0xffffffff << (32 - prefiks)) >>> 0;
            return ((tall & maske) >>> 0) === ((nett & maske) >>> 0);
        });
    }
    if (type === 6) {
        const g = utvidIpv6(ip);
        if (!g) return true;
        const nuller = (fra, til) => g.slice(fra, til).every((x) => x === 0);
        if (nuller(0, 8)) return true;                                   // ::
        if (nuller(0, 7) && g[7] === 1) return true;                     // ::1
        if (nuller(0, 5) && g[5] === 0xffff) return erPrivatAdresse(ipv4Fra(g[6], g[7])); // ::ffff:a.b.c.d
        if (nuller(0, 6)) return erPrivatAdresse(ipv4Fra(g[6], g[7]));   // ::a.b.c.d (utgått, men gyldig)
        if (g[0] === 0x64 && g[1] === 0xff9b && nuller(2, 6)) return erPrivatAdresse(ipv4Fra(g[6], g[7])); // NAT64
        if (g[0] === 0x2002) return erPrivatAdresse(ipv4Fra(g[1], g[2])); // 6to4
        if ((g[0] & 0xfe00) === 0xfc00) return true;                     // fc00::/7 — unik lokal
        if ((g[0] & 0xffc0) === 0xfe80) return true;                     // fe80::/10 — lenkelokal
        if ((g[0] & 0xff00) === 0xff00) return true;                     // ff00::/8 — multicast
        return false;
    }
    return true; // ikke en gyldig IP i det hele tatt — slipp den ikke gjennom
}

/**
 * DNS-oppslag som nekter å gi fra seg en privat adresse. Avviser hvis NOEN av
 * adressene vertsnavnet peker til er private — ellers kunne en vert med både en
 * offentlig og en privat adresse brukes til å treffe den private.
 */
function tryggLookup(vertsnavn, valg, callback) {
    if (typeof valg === 'function') { callback = valg; valg = {}; }
    dns.lookup(vertsnavn, { ...valg, all: true }, (feil, adresser) => {
        if (feil) return callback(feil);
        if (adresser.length === 0 || adresser.some((a) => erPrivatAdresse(a.address))) {
            return callback(new HentingFeil('privat',
                'Adressen peker til et internt nettverk og kan ikke brukes. Bruk den offentlige lenken fra Google, iCloud eller Outlook.'));
        }
        if (valg.all) return callback(null, adresser);
        callback(null, adresser[0].address, adresser[0].family);
    });
}

function oversettNettverksfeil(feil) {
    if (feil instanceof HentingFeil) return feil;
    if (feil && (feil.code === 'ENOTFOUND' || feil.code === 'EAI_AGAIN')) {
        return new HentingFeil('dns', 'Fant ikke adressen. Sjekk at lenken er riktig.');
    }
    if (feil && (feil.code === 'ECONNREFUSED' || feil.code === 'ECONNRESET' || feil.code === 'EHOSTUNREACH')) {
        return new HentingFeil('tilkobling', 'Fikk ikke kontakt med kalenderen. Sjekk lenken, eller prøv igjen senere.');
    }
    if (feil && /certificate|CERT_|SSL/i.test(`${feil.code} ${feil.message}`)) {
        return new HentingFeil('sertifikat', 'Kalenderens sikkerhetssertifikat er ikke gyldig.');
    }
    return new HentingFeil('ukjent', 'Klarte ikke hente kalenderen. Sjekk lenken, eller prøv igjen senere.');
}

/**
 * Henter `adresse` og gir tilbake `{ status, tekst }`. Kaster en `HentingFeil`
 * med en melding som kan vises til admin (se `kode` for hvilken grense).
 */
function hentTrygt(adresse, valg = {}) {
    const { maksBytes, tidsavbruddMs, maksOmdirigeringer } = { ...STANDARD, ...valg };
    const frist = Date.now() + tidsavbruddMs;
    return hentEn(adresse, { maksBytes, tidsavbruddMs, frist, igjen: maksOmdirigeringer, tillatPrivat: valg.tillatPrivat || false, headers: valg.headers || {} });
}

function hentEn(adresse, o) {
    return new Promise((resolve, reject) => {
        let url;
        try {
            url = new URL(adresse);
        } catch {
            return reject(new HentingFeil('adresse', 'Lenken er ikke en gyldig adresse.'));
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            return reject(new HentingFeil('adresse', 'Lenken må begynne med https://, http:// eller webcal://.'));
        }
        const vert = url.hostname.replace(/^\[|\]$/g, '');
        const tillat = o.tillatPrivat === true || (Array.isArray(o.tillatPrivat) && o.tillatPrivat.includes(url.host));
        if (!tillat && net.isIP(vert) && erPrivatAdresse(vert)) {
            return reject(new HentingFeil('privat',
                'Adressen peker til et internt nettverk og kan ikke brukes. Bruk den offentlige lenken fra Google, iCloud eller Outlook.'));
        }
        const gjenstaar = o.frist - Date.now();
        if (gjenstaar <= 0) return reject(tidsavbrudd(o));

        const modul = url.protocol === 'https:' ? https : http;
        let ferdig = false;
        let timer = null;
        const avslutt = (feil, verdi) => {
            if (ferdig) return;
            ferdig = true;
            clearTimeout(timer);
            if (feil) reject(feil); else resolve(verdi);
        };

        const req = modul.request(url, {
            method: 'GET',
            headers: { 'User-Agent': 'Showflow/1.0 (kalenderimport)', Accept: 'text/calendar, */*', ...o.headers },
            lookup: tillat ? dns.lookup : tryggLookup,
        }, (res) => {
            // Omdirigering: følg for hånd, med samme felles frist.
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                if (o.igjen <= 0) return avslutt(new HentingFeil('omdirigering', 'Lenken sendte videre for mange ganger.'));
                let neste;
                try {
                    neste = new URL(res.headers.location, url).toString();
                } catch {
                    res.destroy();
                    return avslutt(new HentingFeil('omdirigering', 'Kalenderen sendte en ugyldig omdirigeringsadresse.'));
                }
                return hentEn(neste, { ...o, igjen: o.igjen - 1 }).then((v) => avslutt(null, v), (f) => avslutt(f));
            }
            const lengde = Number(res.headers['content-length']);
            if (Number.isFinite(lengde) && lengde > o.maksBytes) {
                res.destroy();
                return avslutt(forStor(o));
            }
            const biter = [];
            let totalt = 0;
            res.on('data', (bit) => {
                totalt += bit.length;
                if (totalt > o.maksBytes) {
                    res.destroy();
                    req.destroy();
                    return avslutt(forStor(o));
                }
                biter.push(bit);
            });
            res.on('end', () => avslutt(null, { status: res.statusCode, tekst: Buffer.concat(biter).toString('utf8') }));
            res.on('error', (feil) => avslutt(oversettNettverksfeil(feil)));
        });
        timer = setTimeout(() => {
            avslutt(tidsavbrudd(o));
            req.destroy();
        }, gjenstaar);
        req.on('error', (feil) => avslutt(oversettNettverksfeil(feil)));
        req.end();
    });
}

function tidsavbrudd(o) {
    return new HentingFeil('tid', `Kalenderen svarte ikke innen ${Math.round(o.tidsavbruddMs / 1000)} sekunder. Prøv igjen senere, eller sjekk lenken.`);
}

function forStor(o) {
    return new HentingFeil('storrelse', `Kalenderfilen er større enn ${Math.round(o.maksBytes / 1024 / 1024)} MB. Bruk en kalender med færre hendelser.`);
}

/**
 * Sender en POST til en adresse en KUNDE har skrevet inn (webhooks, v1.91). Samme vern som `hentTrygt`: ingen interne
 * adresser (sjekket i DNS ved tilkoblingen), en frist og en grense på hvor mye av svaret som leses. Tre forskjeller:
 *  - bare https (`tillatPrivat`, bare fra testene, slipper også http);
 *  - omdirigeringer følges ALDRI: en POST som sendes videre, kunne ellers havnet et annet sted med innholdet, og
 *    status 3xx gis tilbake som den er (kalleren regner den som en feil);
 *  - svaret leses bare for å tømme forbindelsen (høyst `maksBytes`), og gis ikke tilbake: det er kundens server
 *    som har skrevet det, og det skal ikke lagres eller vises.
 * Gir `{ status }`, eller kaster en `HentingFeil` med en kode (privat, adresse, dns, tilkobling, sertifikat, tid, ukjent).
 */
function sendTrygt(adresse, { body = '', headers = {}, tidsavbruddMs = 10000, maksBytes = 64 * 1024, tillatPrivat = false } = {}) {
    return new Promise((resolve, reject) => {
        let url;
        try {
            url = new URL(adresse);
        } catch {
            return reject(new HentingFeil('adresse', 'Ugyldig adresse.'));
        }
        const tillat = tillatPrivat === true || (Array.isArray(tillatPrivat) && tillatPrivat.includes(url.host));
        if (url.protocol !== 'https:' && !(tillat && url.protocol === 'http:')) {
            return reject(new HentingFeil('adresse', 'Adressen må begynne med https://.'));
        }
        const vert = url.hostname.replace(/^\[|\]$/g, '');
        if (!tillat && net.isIP(vert) && erPrivatAdresse(vert)) {
            return reject(new HentingFeil('privat', 'Adressen peker til et internt nettverk.'));
        }
        const data = Buffer.from(String(body), 'utf8');
        let ferdig = false;
        let timer = null;
        const avslutt = (feil, verdi) => {
            if (ferdig) return;
            ferdig = true;
            clearTimeout(timer);
            if (feil) reject(feil); else resolve(verdi);
        };
        const modul = url.protocol === 'https:' ? https : http;
        const req = modul.request(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers, 'Content-Length': data.length },
            lookup: tillat ? dns.lookup : tryggLookup,
        }, (res) => {
            let lest = 0;
            res.on('data', (bit) => {
                lest += bit.length;
                if (lest > maksBytes) {
                    res.destroy();
                    avslutt(null, { status: res.statusCode });
                }
            });
            res.on('end', () => avslutt(null, { status: res.statusCode }));
            res.on('error', (feil) => avslutt(oversettNettverksfeil(feil)));
        });
        timer = setTimeout(() => {
            avslutt(new HentingFeil('tid', 'Svarte ikke i tide.'));
            req.destroy();
        }, tidsavbruddMs);
        req.on('error', (feil) => avslutt(oversettNettverksfeil(feil)));
        req.end(data);
    });
}

module.exports = { hentTrygt, sendTrygt, erPrivatAdresse, tryggLookup, HentingFeil, STANDARD };
