require('dotenv').config();

// Cloudflares adresser, fra https://www.cloudflare.com/ips-v4 og /ips-v6 (hentet 31. okt 2026). De endres
// sjelden. Kommer det en ny, blir besøkende bak den behandlet som den ene adressen til den er lagt til.
const CLOUDFLARE_ADRESSER = [
    '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
    '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
    '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
    '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
    '2a06:98c0::/29', '2c0f:f248::/32',
];

const config = {
    port: parseInt(process.env.PORT || '3000', 10),

    sessionSecret: process.env.SESSION_SECRET || '',
    baseUrlOverride: process.env.BASE_URL || '',

    // Adresser appen har flyttet fra (v1.59, se src/flytting.js): alt der sendes
    // videre til BASE_URL, unntatt kalenderfeeden. Kommaseparert, f.eks.
    // «teknikker.wlg.no,www.showflow.church».
    gamleDomener: String(process.env.GAMLE_DOMENER || '')
        .split(',')
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean),

    // Hvilke proxyer appen stoler på når den leser X-Forwarded-For/-Proto/-Host
    // (Express «trust proxy»). Var `true` (alle) til 1.58 — da kunne hvem som helst
    // skrive sin egen IP i X-Forwarded-For og komme rundt grensene per IP (demoen,
    // demoskjemaet). `loopback` = nginx på samme maskin, som på aaPanel. Står det en
    // proxy til foran, legg den til her. Cloudflares adresser er alltid med (v1.64.5), så den oransje
    // skyen kan slås av og på uten å endre noe: uten dem ble hele verden Cloudflares IP, og grensene
    // per IP felles. Det er trygt også uten Cloudflare: Express leser kjeden fra høyre, og nginx legger
    // alltid til den ekte motparten bakerst, så en forfalsket adresse i kjeden hjelper ingen.
    trustProxy: (() => {
        const v = String(process.env.TRUST_PROXY || 'loopback').trim();
        if (v === 'true') return true;
        if (v === 'false') return false;
        if (/^\d+$/.test(v)) return Number(v);
        return [...v.split(',').map((d) => d.trim()).filter(Boolean), ...CLOUDFLARE_ADRESSER];
    })(),

    // All e-post fra appen går gjennom smtp2go (v1.65, src/smtp2go.js). Uten nøkkel og avsender sendes ingenting:
    // admin får invitasjonslenken å kopiere, og påminnelsene står stille. `fra` må være på et domene som er
    // verifisert i smtp2go. `perTime` er grensen per organisasjon: kontoen og avsenderdomenet er felles.
    epost: {
        apiNokkel: process.env.SMTP2GO_API_KEY || '',
        fra: process.env.EPOST_FRA || '',
        apiUrl: process.env.SMTP2GO_API_URL || 'https://api.smtp2go.com/v3/email/send',
        perTime: parseInt(process.env.EPOST_PER_TIME || '500', 10),
    },

    // Demoene på /demo (v1.58): høyst så mange levende om gangen, og høyst så mange
    // nye i timen totalt (i tillegg til grensen per IP i src/routes/salg.js).
    demo: {
        maksAktive: parseInt(process.env.DEMO_MAKS || '200', 10),
        maksPerTime: parseInt(process.env.DEMO_PER_TIME || '60', 10),
    },

    // Demoskjemaet på salgssiden (v1.57, POST /api/contact): hit går forespørslene. Er e-post ikke satt opp,
    // svarer skjemaet 503, og siden åpner besøkerens e-postprogram med forespørselen ferdig utfylt.
    kontakt: {
        til: process.env.KONTAKT_TIL || 'post@wlg.no',
    },

    // Nedlastingen av Lys (v1.100, src/lysUtgaver.js): utgavene leses fra Lys' egen oppdateringsside. Tom = ingen henting
    // (testene), og siden lenker da bare dit. Filene lastes ned derfra; showflow.church sender bare videre.
    lysUtgaverUrl: process.env.LYS_UTGAVER_URL === undefined ? 'https://lys.wlg.no/api/utgaver' : process.env.LYS_UTGAVER_URL,

    // Nøkkelen som krypterer hemmeligheter som må kunne leses tilbake
    // (SSO client secrets — se src/krypto.js). Faller tilbake
    // på SESSION_SECRET hvis den ikke er satt, slik at eksisterende
    // installasjoner ikke stopper ved oppgradering. MERK: bytter du denne
    // (eller SESSION_SECRET når den brukes som reserve), kan lagrede
    // hemmeligheter ikke lenger dekrypteres og må legges inn på nytt.
    krypteringsnokkel: process.env.KRYPTERINGSNOKKEL || process.env.SESSION_SECRET || '',

    /**
     * Web Push. Nøkkelparet (VAPID) identifiserer DENNE installasjonen overfor
     * Apple/Google/Mozilla sine push-tjenester. Genereres én gang med
     * `npm run push-nokler` og legges i .env.
     *
     * Byttes de ut, slutter alle eksisterende abonnementer å virke og hver
     * bruker må skru på varsler igjen — samme type enveisdør som
     * KRYPTERINGSNOKKEL. Er de ikke satt, er push bare avslått; appen fungerer
     * ellers som før.
     */
    push: {
        offentligNokkel: process.env.VAPID_OFFENTLIG_NOKKEL || '',
        privatNokkel: process.env.VAPID_PRIVAT_NOKKEL || '',
        // Push-tjenestene krever en kontaktadresse i VAPID-tokenet, slik at de
        // kan si fra hvis noe er galt med utsendingen vår.
        kontakt: process.env.VAPID_KONTAKT || 'mailto:post@wlg.no',
        /**
         * Tjenestekonto for Firebase Cloud Messaging — push til den
         * nedlastbare appen (App Store / Google Play). Enten hele JSON-en
         * som én linje, eller en sti til filen.
         *
         * FCM dekker BÅDE Android og iPhone: Firebase videresender til Apples
         * APNs. Er den ikke satt, er native push bare avslått, og Web Push
         * virker som før.
         */
        fcmTjenestekonto: process.env.FCM_TJENESTEKONTO || '',
    },

    db: {
        // '127.0.0.1' i stedet for 'localhost' som standard — unngår at Node
        // noen ganger løser 'localhost' til IPv6 (::1) når MySQL kun lytter
        // på IPv4, som gir sporadiske ECONNREFUSED-feil.
        host: process.env.DB_HOST || '127.0.0.1',
        port: parseInt(process.env.DB_PORT || '3306', 10),
        bruker: process.env.DB_BRUKER || '',
        passord: process.env.DB_PASSORD || '',
        navn: process.env.DB_NAVN || '',
    },

    masterAdmin: {
        epost: process.env.MASTER_ADMIN_EPOST || '',
        passord: process.env.MASTER_ADMIN_PASSORD || '',
        passordHash: process.env.MASTER_ADMIN_PASSORD_HASH || '',
        navn: process.env.MASTER_ADMIN_NAVN || 'Master-admin',
    },

    // Valgfritt — kun for automatisk opprettelse av nettsted/SSL for
    // tenant-egendomener via aaPanel sitt API (se src/aapanel.js). Stå tomt
    // for å holde den funksjonen helt av (ingen automatikk kjører da, kun
    // de manuelle instruksjonene i admin-url-siden).
    aapanel: {
        url: (process.env.AAPANEL_URL || '').replace(/\/$/, ''),
        apiKey: process.env.AAPANEL_API_KEY || '',
    },

    // Satt av Nodedash når «La appen legge til egne domener» er på (se
    // src/nodedash.js): egendomener kobles da til med SSL automatisk.
    nodedash: {
        url: (process.env.NODEDASH_URL || '').replace(/\/$/, ''),
        token: process.env.NODEDASH_DOMAINS_TOKEN || '',
    },
};

/**
 * Enkel oppstartssjekk for det som fortsatt er ekte global config (ikke
 * tenant-data — det valideres per-tenant i UI, ikke her, siden én
 * feilkonfigurert tenant ikke skal ta ned hele den delte installasjonen).
 */
// Verdiene som står i .env.example. Blir de stående, er de offentlig kjent
// (malen ligger i kildekoden) — og en «hemmelighet» alle kan lese er ingen
// hemmelighet. Lengdesjekken alene fanger ikke dette, siden malverdiene er
// lange nok til å se legitime ut.
const MALVERDIER = ['bytt-denne-til-noe-tilfeldig-og-langt'];

function sjekkOppsett() {
    const feil = [];
    if (!config.sessionSecret || config.sessionSecret.length < 16) {
        feil.push('SESSION_SECRET mangler eller er for kort (minst 16 tegn) — sett en lang, tilfeldig verdi i .env');
    } else if (MALVERDIER.includes(config.sessionSecret)) {
        feil.push(
            'SESSION_SECRET er fortsatt eksempelverdien fra .env.example. Den er offentlig kjent, og med den kan\n' +
                '    hvem som helst forfalske en innlogging som en hvilken som helst bruker — også master-admin.\n' +
                '    Lag en ny med: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
        );
    }
    if (config.krypteringsnokkel && MALVERDIER.includes(config.krypteringsnokkel)) {
        feil.push('KRYPTERINGSNOKKEL er fortsatt eksempelverdien fra .env.example — sett en egen, tilfeldig verdi.');
    }
    if (!config.db.navn) {
        feil.push('DB_NAVN mangler — se .env.example');
    }
    // Kun e-posten er påkrevd. Passordet brukes BARE til å opprette
    // master-admin-raden første gang (se repos/masterAdmins.sikreBootstrap,
    // som aldri overskriver en konto som allerede finnes) — og et
    // klartekstpassord som ikke lenger trengs, bør kunne fjernes fra .env.
    // Finnes det ingen master-admin i databasen ennå, sier oppstarten fra om
    // det der i stedet, hvor vi faktisk kan sjekke sannheten.
    if (!config.masterAdmin.epost) {
        feil.push('MASTER_ADMIN_EPOST må være satt — se .env.example');
    }
    return feil;
}

/**
 * Ting som ikke skal stoppe oppstart, men som du bør vite om. Skrives ut én
 * gang ved start.
 */
function oppstartsAdvarsler() {
    const advarsler = [];

    // Uten egen KRYPTERINGSNOKKEL brukes SESSION_SECRET til å kryptere lagrede
    // hemmeligheter. Det VIRKER, men binder to uavhengige ting sammen: bytter
    // du SESSION_SECRET for å logge ut alle (helt legitimt), blir samtidig
    // alle SSO-nøkler uleselige. Verdt en advarsel FØR det
    // skjer, ikke en feilsøkingsrunde etterpå.
    if (!process.env.KRYPTERINGSNOKKEL) {
        advarsler.push(
            'KRYPTERINGSNOKKEL er ikke satt — lagrede hemmeligheter (SSO-nøkler) krypteres da med\n' +
                '    SESSION_SECRET. Bytter du SESSION_SECRET senere, blir de uleselige og må legges inn på nytt.\n' +
                '    Sett en egen nøkkel NÅ, mens det er få hemmeligheter lagret:\n' +
                '    node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
        );
    }

    // Uten en gyldig BASE_URL vet ikke appen hvor den skal sende de gamle
    // adressene, og gjør ingenting med dem — si fra i stedet for å tie.
    if (config.gamleDomener.length) {
        let gyldig = false;
        try {
            gyldig = /^https?:$/.test(new URL(config.baseUrlOverride).protocol);
        } catch { /* tom eller ugyldig */ }
        if (!gyldig) {
            advarsler.push(
                'GAMLE_DOMENER er satt, men BASE_URL mangler eller er ugyldig — de gamle adressene sendes ikke videre.\n' +
                    '    Sett BASE_URL til den nye adressen, f.eks. BASE_URL=https://showflow.church'
            );
        }
    }
    return advarsler;
}

// Leses fra package.json slik at versjonen finnes ÉTT sted — bumpes den ved
// utgivelse, følger bunnteksten og endringsloggen automatisk etter.
const appVersjon = require('../package.json').version;

module.exports = {
    appVersjon, config, sjekkOppsett, oppstartsAdvarsler };
