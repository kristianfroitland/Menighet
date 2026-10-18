-- Hemmeligheter som må kunne leses tilbake (SMTP-passord, SSO client secrets)
-- krypteres nå med AES-256-GCM før lagring, se src/krypto.js. Krypterte
-- verdier er vesentlig lengre enn klarteksten (IV + autentiseringstag +
-- base64), så kolonnene må utvides fra VARCHAR(255) til TEXT.
--
-- Eksisterende klartekst-verdier beholdes som de er og fungerer fortsatt
-- (dekrypteringen slipper gjennom verdier uten "v1:"-prefiks) — de blir
-- automatisk kryptert neste gang de lagres på nytt fra admin-sidene.
ALTER TABLE tenant_smtp_config MODIFY passord TEXT NULL;
ALTER TABLE tenant_sso_config MODIFY google_client_secret TEXT NULL;
ALTER TABLE tenant_sso_config MODIFY microsoft_client_secret TEXT NULL;
