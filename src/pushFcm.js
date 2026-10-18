const crypto = require('crypto');
const { config } = require('./config');

/**
 * Firebase Cloud Messaging (HTTP v1) — push til den nedlastbare appen.
 *
 * Hvorfor FCM og ikke Apples APNs direkte: FCM leverer til Android selv OG
 * videresender til APNs for iPhone. Med én integrasjon dekker vi begge
 * butikkene, i stedet for å implementere Apples HTTP/2-protokoll og egen
 * nøkkelrotasjon i tillegg.
 *
 * Håndrullet i stedet for firebase-admin: vi trenger nøyaktig to ting —
 * en OAuth2-token fra et tjenestekonto-JWT, og ett POST-kall. firebase-admin
 * drar med seg gRPC og et helt SDK for det. Signeringen er RS256, som Node
 * gjør selv.
 *
 * Er tjenestekontoen ikke satt opp, er native push bare avslått; Web Push og
 * resten av appen virker som før.
 */

const OMFANG = 'https://www.googleapis.com/auth/firebase.messaging';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

function tjenestekonto() {
    const raa = config.push.fcmTjenestekonto;
    if (!raa) return null;
    try {
        // Enten en JSON-streng rett i .env, eller en filsti.
        const tekst = raa.trim().startsWith('{') ? raa : require('fs').readFileSync(raa, 'utf8');
        const k = JSON.parse(tekst);
        if (!k.client_email || !k.private_key || !k.project_id) return null;
        return k;
    } catch (feil) {
        console.error('FCM: klarte ikke lese tjenestekontoen:', feil.message);
        return null;
    }
}

const KONTO = tjenestekonto();

function erPaa() {
    return Boolean(KONTO);
}

function base64url(buf) {
    return Buffer.from(buf).toString('base64url');
}

/**
 * Tilgangstoken fra Google, hentet med et signert JWT. Huskes til like før
 * det utløper — Google gir én time, og et nytt token per varsel ville vært
 * et unødvendig nettverkskall hver gang.
 */
let bufretToken = null;
let bufretTil = 0;

async function tilgangstoken() {
    if (bufretToken && Date.now() < bufretTil) return bufretToken;

    const naa = Math.floor(Date.now() / 1000);
    const hode = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const krav = base64url(JSON.stringify({
        iss: KONTO.client_email,
        scope: OMFANG,
        aud: TOKEN_URL,
        iat: naa,
        exp: naa + 3600,
    }));
    const signatur = base64url(
        crypto.createSign('RSA-SHA256').update(`${hode}.${krav}`).sign(KONTO.private_key)
    );

    const svar = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion: `${hode}.${krav}.${signatur}`,
        }),
    });
    if (!svar.ok) {
        throw new Error(`FCM-tokenbytte feilet: ${svar.status} ${(await svar.text()).slice(0, 200)}`);
    }
    const data = await svar.json();
    bufretToken = data.access_token;
    // Ett minutts margin, så et token ikke rekker å utløpe midt i en utsending.
    bufretTil = Date.now() + (data.expires_in - 60) * 1000;
    return bufretToken;
}

/**
 * Sender ett varsel til én enhet.
 *
 * @returns {'ok'|'borte'|'feil'} — «borte» betyr at tokenet ikke lenger er
 *   gyldig (appen avinstallert), og at raden skal slettes.
 */
async function send(token, { tittel, tekst, lenke, merke }) {
    if (!KONTO) return 'feil';
    const url = `https://fcm.googleapis.com/v1/projects/${KONTO.project_id}/messages:send`;

    const melding = {
        message: {
            token,
            notification: { title: tittel, body: tekst },
            // Klienten leser denne for å vite hvor trykket skal lande.
            data: { lenke: String(lenke || '/') },
            android: {
                priority: 'high',
                notification: { icon: 'ic_notification', default_sound: true },
            },
            apns: {
                headers: { 'apns-priority': '10' },
                payload: { aps: Object.assign({ sound: 'default' },
                    typeof merke === 'number' ? { badge: merke } : {}) },
            },
        },
    };

    const svar = await fetch(url, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${await tilgangstoken()}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(melding),
    });

    if (svar.ok) return 'ok';

    const kropp = await svar.text();
    // 404 = tokenet finnes ikke. 400 med UNREGISTERED = appen er avinstallert.
    // Begge betyr at raden vår er død og skal bort.
    if (svar.status === 404 || (svar.status === 400 && kropp.includes('UNREGISTERED'))) {
        return 'borte';
    }
    console.error(`FCM svarte ${svar.status}: ${kropp.slice(0, 200)}`);
    return 'feil';
}

module.exports = { erPaa, send, _tilgangstoken: tilgangstoken };
