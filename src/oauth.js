const crypto = require('crypto');
const { grunnUrlFraForesporsel } = require('./helpers');

// Microsofts felles innganger: her kan hvem som helst med en egen Entra-katalog logge inn, og
// administratoren av en katalog kan skrive hvilken e-postadresse som helst på sine brukere.
const MICROSOFT_FELLES = ['common', 'organizations', 'consumers'];
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Leverandørene skriver «sant» på flere måter (Google dokumenterer både true og "true").
const erSant = (verdi) => verdi === true || verdi === 'true' || verdi === 1 || verdi === '1';

/**
 * Innholdet i et ID-token, eller null. Signaturen sjekkes ikke: tokenet kommer direkte fra
 * leverandørens token-adresse over TLS, hentet med vår client secret, og da er TLS nok (OpenID
 * Connect Core 3.1.3.7, punkt 6). Bruk den ALDRI på et token som har vært innom nettleseren.
 */
function lesIdToken(idToken) {
    const deler = String(idToken || '').split('.');
    if (deler.length !== 3) return null;
    try {
        const innhold = JSON.parse(Buffer.from(deler[1], 'base64url').toString('utf8'));
        return innhold && typeof innhold === 'object' && !Array.isArray(innhold) ? innhold : null;
    } catch {
        return null;
    }
}

/**
 * Personen fra Googles userinfo. En Google-konto kan ha en adresse som ikke er bekreftet.
 * Svarer { id, epost, navn }, { feil: 'ubekreftet' }, eller null når svaret ikke kan brukes.
 */
function googleBruker(info) {
    if (!info || !info.email || !info.sub) return null;
    if (!erSant(info.email_verified)) return { feil: 'ubekreftet' };
    // `sub` er Googles faste id for kontoen (v1.72): den endres ikke, og brukes aldri om igjen.
    return { id: String(info.sub), epost: info.email, navn: info.name || info.email };
}

/**
 * Personen fra Microsofts ID-token. E-postkravet kan administratoren av en hvilken som helst
 * katalog sette selv, så det godtas bare når
 *  - Microsoft sier at domenet er bekreftet (`xms_edov`, må legges til i appregistreringen), eller
 *  - kravet mangler, og organisasjonen har valgt sin EGEN katalog: da er det ingen andre enn
 *    deres egne som kommer inn hit, og innloggingen gjelder bare denne organisasjonen.
 * Sier `xms_edov` nei, gjelder det uansett. `preferred_username` brukes aldri: det kan også settes fritt.
 * Svarer { id, epost, navn }, { feil: 'ubekreftet' }, eller null når tokenet ikke kan brukes. `id` er katalogen og
 * brukeren (`tid:oid`), Microsofts faste id: `oid` alene er bare unik innenfor én katalog (v1.72).
 */
function microsoftBruker(krav, { clientId, tenant }, naa = Date.now()) {
    // Det OpenID Connect krever også uten signatursjekk: riktig mottaker, og ikke utløpt.
    if (!krav || !clientId || krav.aud !== clientId) return null;
    if (!(Number(krav.exp) * 1000 > naa)) return null;

    const valgt = String(tenant || '').trim().toLowerCase();
    const egenKatalog = !!valgt && !MICROSOFT_FELLES.includes(valgt);
    // En Directory ID må stemme. Et domenenavn kan ikke sammenlignes med `tid`, men da er både
    // innloggingen og tokenet allerede hentet fra den katalogens egen adresse.
    if (GUID.test(valgt) && String(krav.tid || '').toLowerCase() !== valgt) return { feil: 'ubekreftet' };

    const epost = typeof krav.email === 'string' ? krav.email.trim() : '';
    if (!epost) return { feil: 'ubekreftet' };
    const manglerKrav = krav.xms_edov === undefined || krav.xms_edov === null;
    if (!(manglerKrav ? egenKatalog : erSant(krav.xms_edov))) return { feil: 'ubekreftet' };
    if (!krav.tid || !krav.oid) return null;
    return { id: `${String(krav.tid).toLowerCase()}:${String(krav.oid).toLowerCase()}`, epost, navn: krav.name || epost };
}

/** Bygger redirect-URI-en vi oppgir hos Google/Microsoft (må matche eksakt det som er registrert der). */
function redirectUri(req, tenant) {
    return grunnUrlFraForesporsel(req) + `${tenant.basePath}/oauth/callback`;
}

/** Bygger lenken brukeren sendes til for å logge inn hos leverandøren, og lagrer state+leverandør i sesjonen. */
function innloggingsUrl(req, tenant, leverandor) {
    const state = crypto.randomBytes(16).toString('hex');
    req.session.oauthState = state;
    req.session.oauthLeverandor = leverandor;

    const redirect = redirectUri(req, tenant);

    if (leverandor === 'google') {
        const params = new URLSearchParams({
            client_id: tenant.sso.google.clientId,
            redirect_uri: redirect,
            response_type: 'code',
            scope: 'openid email profile',
            state,
            prompt: 'select_account',
        });
        return 'https://accounts.google.com/o/oauth2/v2/auth?' + params.toString();
    }

    if (leverandor === 'microsoft') {
        const params = new URLSearchParams({
            client_id: tenant.sso.microsoft.clientId,
            redirect_uri: redirect,
            response_type: 'code',
            scope: 'openid email profile',
            state,
            response_mode: 'query',
        });
        const msTenant = tenant.sso.microsoft.tenant || 'common';
        return `https://login.microsoftonline.com/${msTenant}/oauth2/v2.0/authorize?` + params.toString();
    }

    throw new Error('Ukjent leverandør: ' + leverandor);
}

/**
 * Bytter engangskoden fra leverandøren mot brukerens faste id, e-post og navn. Svarer { id, epost, navn },
 * { feil: 'ubekreftet' } når leverandøren ikke står inne for adressen, eller null hvis noe feiler.
 */
async function hentBruker(req, tenant, leverandor, code) {
    const redirect = redirectUri(req, tenant);

    try {
        if (leverandor === 'google') {
            const tokenSvar = await fetch('https://oauth2.googleapis.com/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    code,
                    client_id: tenant.sso.google.clientId,
                    client_secret: tenant.sso.google.clientSecret,
                    redirect_uri: redirect,
                    grant_type: 'authorization_code',
                }),
            });
            const token = await tokenSvar.json();
            if (!token.access_token) return null;

            const brukerSvar = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
                headers: { Authorization: 'Bearer ' + token.access_token },
            });
            return googleBruker(await brukerSvar.json());
        }

        if (leverandor === 'microsoft') {
            const msTenant = tenant.sso.microsoft.tenant || 'common';
            const tokenSvar = await fetch(`https://login.microsoftonline.com/${msTenant}/oauth2/v2.0/token`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    code,
                    client_id: tenant.sso.microsoft.clientId,
                    client_secret: tenant.sso.microsoft.clientSecret,
                    redirect_uri: redirect,
                    grant_type: 'authorization_code',
                    scope: 'openid email profile',
                }),
            });
            // Fra ID-tokenet, ikke fra userinfo: `xms_edov` står bare der, og det må gjelde den samme
            // e-posten som vi bruker.
            const token = await tokenSvar.json();
            return microsoftBruker(lesIdToken(token.id_token), { clientId: tenant.sso.microsoft.clientId, tenant: msTenant });
        }
    } catch (feil) {
        return null;
    }

    return null;
}

/**
 * Sjekker en e-post mot en liste med tillatte adresser og domener.
 * Domenesjekken er grense-trygg (@domene, ikke bare suffiks) — "wlg.no"
 * matcher "kari@wlg.no" men IKKE "kari@evilwlg.no".
 */
function tilgangOk(epost, tillatteEposter, tillatteDomener) {
    const e = (epost || '').trim().toLowerCase();
    if (!e) return false;
    if (tillatteEposter.some((x) => x.trim().toLowerCase() === e)) return true;
    return tillatteDomener.some((d) => d.trim() !== '' && e.endsWith('@' + d.trim().toLowerCase()));
}

module.exports = { redirectUri, innloggingsUrl, hentBruker, tilgangOk, lesIdToken, googleBruker, microsoftBruker };
