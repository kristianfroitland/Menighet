const crypto = require('crypto');
const { grunnUrlFraForesporsel } = require('./helpers');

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

/** Bytter engangskoden fra leverandøren mot brukerens e-post og navn. Returnerer null hvis noe feiler. */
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
            const bruker = await brukerSvar.json();
            if (!bruker.email) return null;
            return { epost: bruker.email, navn: bruker.name || bruker.email };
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
            const token = await tokenSvar.json();
            if (!token.access_token) return null;

            const brukerSvar = await fetch('https://graph.microsoft.com/oidc/userinfo', {
                headers: { Authorization: 'Bearer ' + token.access_token },
            });
            const bruker = await brukerSvar.json();
            if (!bruker.email) return null;
            return { epost: bruker.email, navn: bruker.name || bruker.email };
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

module.exports = { redirectUri, innloggingsUrl, hentBruker, tilgangOk };
