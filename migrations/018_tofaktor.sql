-- Tofaktor med autentiseringsapp (TOTP) for brukere som logger inn med
-- passord. SSO-brukere trenger det ikke — der håndteres tofaktor av Google
-- eller Microsoft, og å kreve det to ganger er bare til bry.
--
-- Hemmeligheten er nøkkelen til å generere gyldige koder, og lagres derfor
-- kryptert (samme mekanisme som SMTP-passord, se src/krypto.js) — ikke i
-- klartekst der en databasekopi ville gitt full tilgang til alles andrefaktor.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_hemmelighet TEXT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_aktivert BOOLEAN NOT NULL DEFAULT FALSE;

-- Reservekoder for den som mister telefonen. Lagres som bcrypt-hasher (én per
-- linje) — de fungerer som engangspassord, og skal derfor ikke kunne leses ut
-- av databasen, kun sammenlignes mot.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_reservekoder TEXT NULL;

-- Samme for master-admin: den kontoen styrer alle organisasjonene, og bør
-- kunne sikres minst like godt som brukerne under.
ALTER TABLE master_admins ADD COLUMN IF NOT EXISTS totp_hemmelighet TEXT NULL;
ALTER TABLE master_admins ADD COLUMN IF NOT EXISTS totp_aktivert BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE master_admins ADD COLUMN IF NOT EXISTS totp_reservekoder TEXT NULL;
