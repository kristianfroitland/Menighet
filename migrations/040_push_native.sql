-- Push til den nedlastbare appen (App Store / Google Play).
--
-- Web Push (migrering 039) virker i nettleseren og på hjemskjerm-appen, men
-- IKKE inne i en Capacitor-app på iPhone: WKWebView støtter det ikke. Den
-- appen må gå via Apples APNs.
--
-- Vi snakker likevel bare med ÉN tjeneste: Firebase Cloud Messaging leverer
-- til Android selv og videresender til APNs for iOS. Serveren slipper dermed
-- å implementere Apples HTTP/2-protokoll og nøkkelhåndtering i tillegg.
--
-- Samme tabell som Web Push, med en `kanal`-kolonne, slik at utsendingen kan
-- hente ALLE enhetene til en person i én spørring uansett hvordan de er
-- registrert. Kolonnene som bare gjelder web gjøres derfor valgfrie.
ALTER TABLE push_abonnementer
  ADD COLUMN IF NOT EXISTS kanal ENUM('web','fcm') NOT NULL DEFAULT 'web' AFTER user_id,
  -- FCM-registreringstoken. Lengre enn endpoint-feltet tåler, og har ingen
  -- krypteringsnøkler: FCM krypterer selv mellom oss og enheten.
  ADD COLUMN IF NOT EXISTS token VARCHAR(512) NULL AFTER endpoint,
  ADD COLUMN IF NOT EXISTS plattform VARCHAR(20) NULL AFTER enhet;

-- Web-abonnementer har alltid endpoint; native har alltid token. Ingen har
-- begge. `endpoint` var UNIQUE fra før — den samme rollen har `token` her.
ALTER TABLE push_abonnementer MODIFY endpoint VARCHAR(500) NULL;
ALTER TABLE push_abonnementer MODIFY p256dh VARCHAR(255) NULL;
ALTER TABLE push_abonnementer MODIFY auth VARCHAR(255) NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_token ON push_abonnementer (token);
