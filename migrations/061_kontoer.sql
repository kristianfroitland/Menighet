-- Én konto på tvers av organisasjoner (v1.64). Passord, tofaktor og gjettingssperren flyttes
-- fra hver organisasjons personrad (users) til én konto per e-postadresse (kontoer). Raden
-- beholder alt som hører til organisasjonen: navn, rolle, status, språk, roller osv.
--
-- `bekreftet` = passordet ble sist satt via en lenke som BARE gikk på e-post (ikke vist for
-- en admin). Bare en bekreftet konto legges til i en ny organisasjon med én gang — ellers kunne
-- en admin ha laget kontoen selv og kjent passordet. Se src/repos/users.js.
--
-- Tåler å kjøres på nytt: IF NOT EXISTS, INSERT IGNORE, og fremmednøkkelen lages bare når den
-- mangler (navnet slås opp, aldri gjettes — se 047).
--
-- `epost` er utf8mb4_bin, og alltid lagret med små bokstaver: kontoen er nøkkelen til personens
-- organisasjoner, så to ULIKE adresser må aldri bli samme konto. Med en vanlig sortering er
-- kåri@x.no og kari@x.no like, og den som eier den ene, kunne fått en passordlenke til den andres
-- konto. Sorteringen settes også uttrykkelig fordi tabellene i produksjonen har en annen enn
-- databasens standard (dumpet fra den gamle serveren): 061 stoppet på dette i første utrulling,
-- etter at tabellen var laget, og derfor retter ALTER-en under også en tabell som finnes fra før.
CREATE TABLE IF NOT EXISTS kontoer (
  id                   INT AUTO_INCREMENT PRIMARY KEY,
  epost                VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  passord_hash         VARCHAR(255) NULL,
  bekreftet            BOOLEAN NOT NULL DEFAULT FALSE,
  feilede_innlogginger INT NOT NULL DEFAULT 0,
  laast_ute_til        DATETIME NULL,
  sperret              BOOLEAN NOT NULL DEFAULT FALSE,
  totp_hemmelighet     TEXT NULL,
  totp_aktivert        BOOLEAN NOT NULL DEFAULT FALSE,
  totp_reservekoder    TEXT NULL,
  opprettet            DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_kontoer_epost UNIQUE (epost)
) ENGINE=InnoDB;

ALTER TABLE kontoer MODIFY epost VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL;

ALTER TABLE users ADD COLUMN IF NOT EXISTS konto_id INT NULL;
-- Lenken (invitasjon/nytt passord) gikk bare på e-post — da vises den ikke for admin, og den
-- beviser at personen eier adressen.
ALTER TABLE users ADD COLUMN IF NOT EXISTS lenke_kun_epost BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_users_konto ON users (konto_id);

SET @fk_finnes := (
    SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'
      AND COLUMN_NAME = 'konto_id' AND REFERENCED_TABLE_NAME = 'kontoer'
);
SET @legg_til := IF(@fk_finnes > 0, 'DO 0',
    'ALTER TABLE users ADD CONSTRAINT fk_users_konto FOREIGN KEY (konto_id) REFERENCES kontoer(id) ON DELETE SET NULL');
PREPARE legg_til_fk FROM @legg_til;
EXECUTE legg_til_fk;
DEALLOCATE PREPARE legg_til_fk;

-- Én konto per e-post blant ekte personer: ikke demoene (de deler oppdiktede adresser) og ikke
-- master-adminens skjulte rader. Har flere rader samme e-post (samme person i flere
-- organisasjoner), vinner den ELDSTE raden som har et passord: en rad noen har lagt til senere
-- med samme adresse, skal ikke kunne overta den opprinnelige.
INSERT IGNORE INTO kontoer (epost, passord_hash, feilede_innlogginger, laast_ute_til, totp_hemmelighet, totp_aktivert, totp_reservekoder)
SELECT LOWER(TRIM(u.epost)), u.passord_hash, COALESCE(u.feilede_innlogginger, 0), u.laast_ute_til,
       u.totp_hemmelighet, COALESCE(u.totp_aktivert, FALSE), u.totp_reservekoder
  FROM users u JOIN tenants t ON t.id = u.tenant_id
 WHERE u.skjult = FALSE AND t.demo_utloper IS NULL AND TRIM(COALESCE(u.epost, '')) <> ''
 ORDER BY (u.passord_hash IS NULL), u.opprettet, u.id;

UPDATE users u
  JOIN tenants t ON t.id = u.tenant_id
  JOIN kontoer k ON k.epost = CONVERT(LOWER(TRIM(u.epost)) USING utf8mb4) COLLATE utf8mb4_bin
   SET u.konto_id = k.id
 WHERE u.konto_id IS NULL AND u.skjult = FALSE AND t.demo_utloper IS NULL;

-- Passordene ligger nå på kontoen. Kopiene på radene fjernes, så ingen kode kan lese en
-- gammel verdi ved et uhell.
UPDATE users SET passord_hash = NULL, totp_hemmelighet = NULL, totp_aktivert = FALSE,
                 totp_reservekoder = NULL, feilede_innlogginger = 0, laast_ute_til = NULL
 WHERE konto_id IS NOT NULL;
