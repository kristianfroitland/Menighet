-- Import av møter fra en ekstern kalender (Google Calendar, iCloud, Outlook —
-- alt som tilbyr en ICS-feed). Nye hendelser havner som FORSLAG som admin må
-- godta; først da blir de ekte møter. Godkjente møter holdes deretter i synk
-- med kalenderen (dato/klokkeslett), men slettes aldri automatisk — de
-- markeres som avlyst, slik at bemanning, kjøreplan og private notater
-- aldri går tapt på grunn av et feilklikk i Google.

CREATE TABLE IF NOT EXISTS tenant_kalender_feed (
  tenant_id          INT PRIMARY KEY,
  url                TEXT NULL,
  aktivert           BOOLEAN NOT NULL DEFAULT FALSE,
  sist_synkronisert  DATETIME NULL,
  siste_feil         TEXT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

INSERT IGNORE INTO tenant_kalender_feed (tenant_id) SELECT id FROM tenants;

-- Hendelser som er sett i kalenderen, men ikke godtatt (eller aktivt avvist).
-- ekstern_nokkel er en SHA-256 av hendelsens UID + dato: fast lengde (trygt å
-- indeksere) og unik per forekomst, slik at HVER gjentakelse av en ukentlig
-- gudstjeneste blir sitt eget møte med egen bemanning og kjøreplan.
CREATE TABLE IF NOT EXISTS kalender_forslag (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id       INT NOT NULL,
  ekstern_nokkel  CHAR(64) NOT NULL,
  tittel          VARCHAR(255) NULL,
  dato            DATE NOT NULL,
  tid             TIME NOT NULL,
  avvist          BOOLEAN NOT NULL DEFAULT FALSE,
  opprettet       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_tenant_nokkel (tenant_id, ekstern_nokkel)
) ENGINE=InnoDB;

-- Kobler et godkjent møte tilbake til kalenderhendelsen det kom fra.
-- NULL = møtet er opprettet manuelt og røres aldri av synkroniseringen.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS ekstern_nokkel CHAR(64) NULL;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS kalender_avlyst BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_meetings_ekstern ON meetings(tenant_id, ekstern_nokkel);
