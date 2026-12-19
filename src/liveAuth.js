const crypto = require('crypto');
const { config } = require('./config');

const GYLDIGHET_MS = 6 * 60 * 60 * 1000; // 6 timer — nok til å dekke ett langt møte

/**
 * Kortlevd, signert token som knytter én bruker til ett møte for
 * WebSocket-tilkoblingen til live-visningen. Erstatter den gamle delte
 * nøkkelen (config.liveNokkel) — live-visningen er nå innlogget/personlig,
 * ikke offentlig, så vi må vite HVEM som kobler til (for å vise deres egne
 * private notater), ikke bare at de har en riktig nøkkel.
 *
 * Håndrullet med egen HMAC i stedet for å gjenskape cookie-session sin
 * signeringslogikk inni den rå WebSocket-oppgraderingen (som uansett ikke
 * har tilgang til Express' cookie-parsing) — enklere å verifisere korrekt.
 */
function lagLiveToken(userId, meetingId) {
    const utlop = Date.now() + GYLDIGHET_MS;
    const nyttelast = `${userId}.${meetingId}.${utlop}`;
    const sig = crypto.createHmac('sha256', config.sessionSecret).update('live:' + nyttelast).digest('hex');
    return Buffer.from(`${nyttelast}.${sig}`).toString('base64url');
}

/** Returnerer { userId } hvis tokenet er gyldig for akkurat dette møtet, ellers null. */
function verifiserLiveToken(token, meetingId) {
    try {
        const dekodet = Buffer.from(token, 'base64url').toString('utf8');
        const deler = dekodet.split('.');
        if (deler.length !== 4) return null;
        const [userIdStr, meetingIdStr, utlopStr, sig] = deler;

        if (Number(meetingIdStr) !== Number(meetingId)) return null;
        if (Date.now() > Number(utlopStr)) return null;

        const nyttelast = `${userIdStr}.${meetingIdStr}.${utlopStr}`;
        const forventet = crypto.createHmac('sha256', config.sessionSecret).update('live:' + nyttelast).digest('hex');
        const a = Buffer.from(sig);
        const b = Buffer.from(forventet);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

        return { userId: Number(userIdStr) };
    } catch {
        return null;
    }
}

/**
 * Samme mønster for chatten, men bundet til BRUKER + ORGANISASJON i stedet
 * for bruker + møte: chat-tilkoblingen er én per person, ikke én per samtale.
 * Hvilke samtaler man får lov å lese avgjøres ikke av tokenet, men av
 * `samtale_deltakere` ved hver eneste utsending — tokenet sier bare hvem du er.
 */
function lagChatToken(userId, tenantId) {
    const utlop = Date.now() + GYLDIGHET_MS;
    const nyttelast = `${userId}.${tenantId}.${utlop}`;
    const sig = crypto.createHmac('sha256', config.sessionSecret).update('chat:' + nyttelast).digest('hex');
    return Buffer.from(`${nyttelast}.${sig}`).toString('base64url');
}

/** Returnerer { userId, tenantId } hvis tokenet er gyldig, ellers null. */
function verifiserChatToken(token) {
    try {
        const deler = Buffer.from(token, 'base64url').toString('utf8').split('.');
        if (deler.length !== 4) return null;
        const [userIdStr, tenantIdStr, utlopStr, sig] = deler;
        if (Date.now() > Number(utlopStr)) return null;

        const nyttelast = `${userIdStr}.${tenantIdStr}.${utlopStr}`;
        const forventet = crypto.createHmac('sha256', config.sessionSecret).update('chat:' + nyttelast).digest('hex');
        const a = Buffer.from(sig);
        const b = Buffer.from(forventet);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

        return { userId: Number(userIdStr), tenantId: Number(tenantIdStr) };
    } catch {
        return null;
    }
}

/**
 * Intercom (v1.81): bundet til person + organisasjon + modus («bruker» eller «base»). Kort levetid, for tokenet står
 * i adressen og brukes bare idet tilkoblingen åpnes; siden henter et nytt før hvert nytt forsøk. Hva personen får
 * gjøre etterpå, sjekkes mot databasen (src/intercom.js), ikke av tokenet.
 */
const INTERCOM_GYLDIGHET_MS = 10 * 60 * 1000;

function lagIntercomToken(userId, tenantId, modus) {
    const utlop = Date.now() + INTERCOM_GYLDIGHET_MS;
    const m = modus === 'base' ? 'base' : 'bruker';
    const nyttelast = `${userId}.${tenantId}.${m}.${utlop}`;
    const sig = crypto.createHmac('sha256', config.sessionSecret).update('intercom:' + nyttelast).digest('hex');
    return Buffer.from(`${nyttelast}.${sig}`).toString('base64url');
}

/** Returnerer { userId, tenantId, base } hvis tokenet er gyldig, ellers null. */
function verifiserIntercomToken(token) {
    try {
        const deler = Buffer.from(token, 'base64url').toString('utf8').split('.');
        if (deler.length !== 5) return null;
        const [userIdStr, tenantIdStr, modus, utlopStr, sig] = deler;
        if (modus !== 'base' && modus !== 'bruker') return null;
        if (!(Date.now() <= Number(utlopStr))) return null;
        const nyttelast = `${userIdStr}.${tenantIdStr}.${modus}.${utlopStr}`;
        const forventet = crypto.createHmac('sha256', config.sessionSecret).update('intercom:' + nyttelast).digest('hex');
        const a = Buffer.from(sig);
        const b = Buffer.from(forventet);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
        const userId = Number(userIdStr);
        const tenantId = Number(tenantIdStr);
        if (!Number.isInteger(userId) || !Number.isInteger(tenantId)) return null;
        return { userId, tenantId, base: modus === 'base' };
    } catch {
        return null;
    }
}

/**
 * Gjestens live (v1.109, src/gjestelenke.js): bundet til MØTET og AVTRYKKET av lenkens nøkkel, ikke til en person (gjesten
 * har ingen konto). Byttes eller slås lenken av, stemmer ikke avtrykket lenger, og ws.js avviser tokenet (og lukker en åpen
 * tilkobling ved minuttsjekken). Egen forstavelse i signaturen og fem deler, så et gjestetoken aldri er et live-token, og
 * omvendt. `sprak` er sidens språk, for typenavnene i statusen.
 */
function lagGjesteToken(meetingId, nokkel, sprak) {
    const { avtrykk } = require('./gjestelenke');
    const kode = require('./i18n').erGyldig(sprak) ? sprak : 'nb';
    const utlop = Date.now() + GYLDIGHET_MS;
    const nyttelast = `${Number(meetingId)}.${avtrykk(nokkel)}.${kode}.${utlop}`;
    const sig = crypto.createHmac('sha256', config.sessionSecret).update('gjest:' + nyttelast).digest('hex');
    return Buffer.from(`${nyttelast}.${sig}`).toString('base64url');
}

/** { avtrykk, sprak } hvis tokenet er gyldig for akkurat dette møtet, ellers null. Lenken sjekkes av kallstedet. */
function verifiserGjesteToken(token, meetingId) {
    try {
        const deler = Buffer.from(String(token), 'base64url').toString('utf8').split('.');
        if (deler.length !== 5) return null;
        const [moteIdStr, avtrykk, sprak, utlopStr, sig] = deler;
        if (Number(moteIdStr) !== Number(meetingId)) return null;
        if (!(Date.now() <= Number(utlopStr))) return null;
        if (!/^[a-f0-9]{32}$/.test(avtrykk) || !require('./i18n').erGyldig(sprak)) return null;
        const nyttelast = `${moteIdStr}.${avtrykk}.${sprak}.${utlopStr}`;
        const forventet = crypto.createHmac('sha256', config.sessionSecret).update('gjest:' + nyttelast).digest('hex');
        const a = Buffer.from(sig);
        const b = Buffer.from(forventet);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
        return { avtrykk, sprak };
    } catch {
        return null;
    }
}

module.exports = { lagLiveToken, verifiserLiveToken, lagGjesteToken, verifiserGjesteToken, lagChatToken, verifiserChatToken, lagIntercomToken, verifiserIntercomToken };
