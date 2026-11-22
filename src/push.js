const webpush = require('web-push');
const { config } = require('./config');
const { pool } = require('./db');
const fcm = require('./pushFcm');

/**
 * Push-varsler til telefonen (Web Push, RFC 8030/8291).
 *
 * Dette er den eneste kanalen som når fram når appen er LUKKET. Bjella krever
 * at man åpner appen; et avbud søndag morgen gjør ikke det.
 *
 * Hvorfor bibliotek her, når ICS og alt annet er håndrullet: Web Push krever
 * ECDH-nøkkelutveksling, HKDF og AES128GCM-kryptering av nyttelasten, pluss
 * signerte VAPID-JWT-er per push-tjeneste. Det er akkurat den typen kryptografi
 * man ikke skal skrive selv. `web-push` er referanseimplementasjonen.
 *
 * TO kanaler, samme utsending:
 *  - `web`: Web Push. Virker i nettleseren og på hjemskjerm-appen. På iPhone
 *    kreves iOS 16.4+ OG at appen er lagt til på hjemskjermen — Safari gir
 *    ikke push til en vanlig fane.
 *  - `fcm`: den nedlastbare appen fra App Store/Google Play. WKWebView støtter
 *    ikke Web Push, så Capacitor-appen må gå via Firebase, som leverer til
 *    Android selv og videresender til Apples APNs.
 *
 * Kallstedet vet ikke om noe av dette: `send()` henter alle enhetene til
 * personen og bruker riktig kanal for hver.
 */

const PAA = Boolean(config.push.offentligNokkel && config.push.privatNokkel);

if (PAA) {
    webpush.setVapidDetails(
        config.push.kontakt,
        config.push.offentligNokkel,
        config.push.privatNokkel
    );
}

/** Er MINST én kanal satt opp? */
function erPaa() {
    return PAA || fcm.erPaa();
}

/** Er Web Push spesifikt satt opp? Avgjør om nettleser-kortet vises. */
function webErPaa() {
    return PAA;
}

function offentligNokkel() {
    return config.push.offentligNokkel || null;
}

/** Lagrer (eller oppdaterer) abonnementet for én enhet. */
async function abonner(tenantId, userId, abonnement, enhet) {
    if (!PAA || !abonnement || !abonnement.endpoint) return false;
    const { endpoint, keys } = abonnement;
    if (!keys || !keys.p256dh || !keys.auth) return false;

    // Samme enhet kan registrere seg på nytt (nøkler roteres, appen
    // installeres om). ON DUPLICATE gjør det til en oppdatering — og flytter
    // abonnementet til riktig bruker hvis noen andre logger inn på telefonen.
    await pool.query(
        `INSERT INTO push_abonnementer (tenant_id, user_id, endpoint, p256dh, auth, enhet)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
            tenant_id = VALUES(tenant_id), user_id = VALUES(user_id),
            p256dh = VALUES(p256dh), auth = VALUES(auth), enhet = VALUES(enhet)`,
        [tenantId, userId, endpoint.slice(0, 500), keys.p256dh.slice(0, 255),
         keys.auth.slice(0, 255), (enhet || '').slice(0, 120) || null]
    );
    return true;
}

async function avslutt(endpoint) {
    if (!endpoint) return;
    await pool.query('DELETE FROM push_abonnementer WHERE endpoint = ?', [endpoint]);
}

/** Har denne brukeren minst én enhet registrert? */
async function harAbonnement(userId) {
    const [[rad]] = await pool.query(
        'SELECT COUNT(*) AS antall FROM push_abonnementer WHERE user_id = ?', [userId]
    );
    return rad.antall > 0;
}

/**
 * Sender ett varsel til alle enhetene til de oppgitte brukerne.
 *
 * Feiler ALDRI oppover: et varsel som ikke kom fram skal aldri rulle tilbake
 * handlingen som utløste det. Kalles derfor uten await fra rutene.
 */
/** Registrerer en enhet fra den nedlastbare appen (FCM-token). */
async function abonnerNative(tenantId, userId, token, plattform, enhet) {
    if (!fcm.erPaa() || !token || typeof token !== 'string') return false;
    await pool.query(
        `INSERT INTO push_abonnementer (tenant_id, user_id, kanal, token, plattform, enhet)
         VALUES (?, ?, 'fcm', ?, ?, ?)
         ON DUPLICATE KEY UPDATE
            tenant_id = VALUES(tenant_id), user_id = VALUES(user_id),
            plattform = VALUES(plattform), enhet = VALUES(enhet)`,
        [tenantId, userId, token.slice(0, 512), (plattform || '').slice(0, 20) || null,
         (enhet || '').slice(0, 120) || null]
    );
    return true;
}

async function avsluttNative(token) {
    if (!token) return;
    await pool.query('DELETE FROM push_abonnementer WHERE token = ?', [token]);
}

async function send(tenantId, userIder, { tittel, tekst, lenke, sak, merke }) {
    if (!erPaa()) return { sendt: 0, fjernet: 0 };
    const unike = [...new Set((userIder || []).map(Number).filter(Boolean))];
    if (unike.length === 0) return { sendt: 0, fjernet: 0 };

    // Én spørring henter BÅDE nettleser- og app-enheter. Kallstedet trenger
    // ikke vite at det finnes to kanaler.
    const [abonnementer] = await pool.query(
        'SELECT * FROM push_abonnementer WHERE tenant_id = ? AND user_id IN (?)',
        [tenantId, unike]
    );
    if (abonnementer.length === 0) return { sendt: 0, fjernet: 0 };

    const innhold = {
        tittel: String(tittel || '').slice(0, 120),
        tekst: String(tekst || '').slice(0, 300),
        lenke: lenke || '/',
        sak: sak || lenke || '/',
        merke: merke || 0,
    };
    const nyttelast = JSON.stringify(innhold);

    let sendt = 0;
    let fjernet = 0;
    const fjern = async (id) => {
        await pool.query('DELETE FROM push_abonnementer WHERE id = ?', [id]);
        fjernet++;
    };
    const brukt = async (id) => {
        sendt++;
        await pool.query('UPDATE push_abonnementer SET sist_brukt = NOW() WHERE id = ?', [id]);
    };

    await Promise.all(abonnementer.map(async (a) => {
        if (a.kanal === 'fcm') {
            if (!fcm.erPaa()) return;
            try {
                const utfall = await fcm.send(a.token, innhold);
                if (utfall === 'ok') await brukt(a.id);
                else if (utfall === 'borte') await fjern(a.id);
            } catch (feil) {
                console.error(`FCM-push til enhet ${a.id} feilet: ${feil.message}`);
            }
            return;
        }

        if (!PAA) return;
        try {
            await webpush.sendNotification(
                { endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } },
                nyttelast,
                { TTL: 12 * 60 * 60 } // et møtevarsel er verdiløst dagen etter
            );
            await brukt(a.id);
        } catch (feil) {
            // 404/410 = enheten finnes ikke lenger (appen avinstallert,
            // nettleserdata slettet). Da skal raden bort, ellers prøver vi
            // igjen for alltid.
            if (feil.statusCode === 404 || feil.statusCode === 410) {
                await fjern(a.id);
            } else {
                console.error(`Push til enhet ${a.id} feilet (${feil.statusCode || feil.message})`);
            }
        }
    }));
    return { sendt, fjernet };
}

module.exports = {
    erPaa, webErPaa, offentligNokkel, harAbonnement, send,
    abonner, avslutt,
    abonnerNative, avsluttNative,
};
