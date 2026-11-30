-- v1.99: Lys i Showflow, trinn 1 (ROADMAP Fase 7). src/repos/appEnheter.js, src/routes/appInnlogging.js, src/routes/apiApp.js.
--
-- app_innlogginger: «Logg inn med Showflow» fra Lys. Lys ber om en innlogging og får en hemmelig enhetskode (bare hashen
-- lagres) og en kort brukerkode som vises i Lys og på godkjenningssiden. Personen godkjenner i nettleseren, og Lys henter
-- en nøkkel med enhetskoden. Gyldig i noen minutter; ryddes av timesjobben.
CREATE TABLE IF NOT EXISTS app_innlogginger (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  enhetskode_hash CHAR(64) NOT NULL,
  brukerkode      CHAR(8) NOT NULL,
  navn            VARCHAR(80) NOT NULL,
  plattform       VARCHAR(20) NOT NULL,
  versjon         VARCHAR(20) NOT NULL DEFAULT '',
  status          ENUM('venter', 'godkjent', 'avvist', 'hentet') NOT NULL DEFAULT 'venter',
  tenant_id       INT NULL,
  user_id         INT NULL,
  laget           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  utloper         DATETIME NOT NULL,
  CONSTRAINT uq_app_innlogginger_enhetskode UNIQUE (enhetskode_hash),
  CONSTRAINT uq_app_innlogginger_brukerkode UNIQUE (brukerkode),
  CONSTRAINT fk_app_innlogginger_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  CONSTRAINT fk_app_innlogginger_bruker FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_app_innlogginger_utloper (utloper)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- app_enheter: en maskin med Lys, logget inn som én person i én organisasjon. Nøkkelen lagres bare som sha256. Personens
-- rolle og status leses ved hver forespørsel, så en deaktivert person eller en som mister rollen, er ute med én gang.
CREATE TABLE IF NOT EXISTS app_enheter (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  user_id     INT NOT NULL,
  navn        VARCHAR(80) NOT NULL,
  plattform   VARCHAR(20) NOT NULL,
  versjon     VARCHAR(20) NOT NULL DEFAULT '',
  token_hash  CHAR(64) NOT NULL,
  laget       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sist_brukt  DATETIME NULL,
  CONSTRAINT uq_app_enheter_token UNIQUE (token_hash),
  CONSTRAINT fk_app_enheter_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  CONSTRAINT fk_app_enheter_bruker FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_app_enheter_bruker (tenant_id, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Det felles sangbiblioteket: Lys henter det som er endret siden sist. Eksisterende sanger får tidspunktet for migreringen.
ALTER TABLE sanger ADD COLUMN IF NOT EXISTS oppdatert DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP;
CREATE INDEX IF NOT EXISTS idx_sanger_oppdatert ON sanger (tenant_id, oppdatert);

-- Modulen «Lys» er et tillegg som MSP-admin slår på per menighet (valgt av brukeren). Fravær av rad betyr «på», så den
-- slås av for alle som finnes; nye organisasjoner får den av i tenantsRepo.opprett (moduler.STANDARD_AV).
INSERT IGNORE INTO tenant_moduler_av (tenant_id, modul, niva) SELECT id, 'lys', 'master' FROM tenants;
