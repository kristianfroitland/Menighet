-- Grunnskjema for multi-tenant Teknikerkalender.
-- Kjøres via `npm run migrate` (se scripts/migrate.js). Kun fremover, ingen
-- "down"-migrering — se README/plan for begrunnelse.

CREATE TABLE IF NOT EXISTS master_admins (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  epost         VARCHAR(255) NOT NULL UNIQUE,
  passord_hash  VARCHAR(255) NOT NULL,
  navn          VARCHAR(255) NOT NULL,
  opprettet     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS tenants (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  slug            VARCHAR(64) NOT NULL UNIQUE,
  navn            VARCHAR(255) NOT NULL,
  status          ENUM('active','suspended') NOT NULL DEFAULT 'active',
  opprettet       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  opprettet_av    INT NULL,
  FOREIGN KEY (opprettet_av) REFERENCES master_admins(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS tenant_settings (
  tenant_id         INT PRIMARY KEY,
  site_navn         VARCHAR(255) NOT NULL DEFAULT 'Teknikeransvar',
  site_undertekst   VARCHAR(255) NOT NULL DEFAULT '',
  mote_varighet_min INT NOT NULL DEFAULT 120,
  kalender_domene   VARCHAR(255) NOT NULL,
  feed_nokkel       VARCHAR(64) NOT NULL,
  live_nokkel       VARCHAR(64) NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS tenant_sso_config (
  tenant_id                 INT PRIMARY KEY,
  google_aktivert           BOOLEAN NOT NULL DEFAULT FALSE,
  google_client_id          VARCHAR(255) NULL,
  google_client_secret      VARCHAR(255) NULL,
  microsoft_aktivert        BOOLEAN NOT NULL DEFAULT FALSE,
  microsoft_client_id       VARCHAR(255) NULL,
  microsoft_client_secret   VARCHAR(255) NULL,
  microsoft_tenant          VARCHAR(255) NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS tenant_sso_allowed_domains (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  domene      VARCHAR(255) NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_tenant_domene (tenant_id, domene)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS tenant_sso_allowed_emails (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  epost       VARCHAR(255) NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_tenant_epost (tenant_id, epost)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS users (
  id                   INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id            INT NOT NULL,
  navn                 VARCHAR(255) NOT NULL,
  epost                VARCHAR(255) NOT NULL,
  telefon              VARCHAR(64) NULL,
  notat                TEXT NULL,
  rolle                ENUM('admin','member') NOT NULL DEFAULT 'member',
  passord_hash         VARCHAR(255) NULL,
  status               ENUM('invited','active','disabled') NOT NULL DEFAULT 'invited',
  invite_token         VARCHAR(64) NULL,
  invite_expires_at    DATETIME NULL,
  opprettet            DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_tenant_epost (tenant_id, epost)
) ENGINE=InnoDB;
CREATE INDEX IF NOT EXISTS idx_users_invite_token ON users(invite_token);

CREATE TABLE IF NOT EXISTS staffing_roles (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  navn        VARCHAR(255) NOT NULL,
  rekkefolge  INT NOT NULL DEFAULT 0,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS meetings (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id        INT NOT NULL,
  dato             DATE NOT NULL,
  tid              TIME NOT NULL,
  notat            TEXT NULL,
  aktivt_punkt_id  INT NULL,
  opprettet        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE INDEX IF NOT EXISTS idx_meetings_tenant_dato ON meetings(tenant_id, dato);

CREATE TABLE IF NOT EXISTS kjoreplan_items (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  meeting_id  INT NOT NULL,
  tittel      VARCHAR(255) NOT NULL,
  type        ENUM('sang','tale','bonn','nadverd','pause','annonsering','annet') NOT NULL,
  notat       TEXT NULL,
  rekkefolge  INT NOT NULL DEFAULT 0,
  FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Legges til etterpå fordi meetings og kjoreplan_items peker på hverandre:
-- kjoreplan_items må finnes før denne fremmednøkkelen kan opprettes.
-- IF NOT EXISTS gjør at migreringen tåler å kjøres på nytt (se scripts/migrate.js
-- om hvorfor skjemaendringer ikke kan rulles tilbake).
ALTER TABLE meetings
  ADD CONSTRAINT fk_meetings_aktivt_punkt
  FOREIGN KEY IF NOT EXISTS (aktivt_punkt_id) REFERENCES kjoreplan_items(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS tildelinger (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  meeting_id  INT NOT NULL,
  role_id     INT NOT NULL,
  user_id     INT NOT NULL,
  FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
  FOREIGN KEY (role_id) REFERENCES staffing_roles(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_meeting_role_user (meeting_id, role_id, user_id)
) ENGINE=InnoDB;
