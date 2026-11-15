-- v1.91: API og webhooks for organisasjonen (src/webhooks.js, src/routes/apiData.js, src/routes/adminIntegrasjoner.js).
--
-- api_nokler: organisasjonens nøkler til lese-API-et, laget av admin. Bare en hash lagres; nøkkelen vises én gang.
-- `omfang` er det nøkkelen får lese. En nøkkel hører til organisasjonen, ikke til personen som laget den, så den
-- virker også etter at personen har sluttet (laget_av blir NULL).
CREATE TABLE IF NOT EXISTS api_nokler (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  navn        VARCHAR(80) NOT NULL,
  nokkel_hash CHAR(64) NOT NULL,
  prefiks     VARCHAR(16) NOT NULL,
  omfang      SET('moter', 'personer', 'sanger') NOT NULL DEFAULT '',
  laget_av    INT NULL,
  laget       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sist_brukt  DATETIME NULL,
  CONSTRAINT uq_api_nokler_hash UNIQUE (nokkel_hash),
  CONSTRAINT fk_api_nokler_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  CONSTRAINT fk_api_nokler_bruker FOREIGN KEY (laget_av) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_api_nokler_tenant (tenant_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- webhooks: adresser Showflow sender hendelser til. Adressen kan selv være en hemmelighet (Slack og Zapier har
-- nøkkelen i adressen), så den lagres kryptert som signeringsnøkkelen; `vert` står i klartekst til visning.
-- `hendelser` er en kommaliste kontrollert mot src/webhooks.js#HENDELSER, så nye hendelser ikke krever en migrering.
CREATE TABLE IF NOT EXISTS webhooks (
  id                   INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id            INT NOT NULL,
  navn                 VARCHAR(80) NOT NULL,
  url_kryptert         TEXT NOT NULL,
  vert                 VARCHAR(255) NOT NULL,
  hemmelighet_kryptert TEXT NOT NULL,
  hendelser            VARCHAR(500) NOT NULL DEFAULT '',
  aktiv                BOOLEAN NOT NULL DEFAULT TRUE,
  stoppet_grunn        VARCHAR(20) NULL,
  feil_pa_rad          INT NOT NULL DEFAULT 0,
  laget_av             INT NULL,
  laget                DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_webhooks_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  CONSTRAINT fk_webhooks_bruker FOREIGN KEY (laget_av) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_webhooks_tenant (tenant_id, aktiv)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- webhook_leveringer: køen og loggen. Én rad per hendelse per webhook; `innhold` er det som sendes (med navn på
-- møter, roller og personer), og ryddes etter 30 dager.
CREATE TABLE IF NOT EXISTS webhook_leveringer (
  id           BIGINT AUTO_INCREMENT PRIMARY KEY,
  webhook_id   INT NOT NULL,
  hendelse_id  CHAR(36) NOT NULL,
  type         VARCHAR(40) NOT NULL,
  innhold      MEDIUMTEXT NOT NULL,
  status       ENUM('venter', 'sender', 'levert', 'feilet', 'avbrutt') NOT NULL DEFAULT 'venter',
  forsok       INT NOT NULL DEFAULT 0,
  neste_forsok DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  http_status  INT NULL,
  feilkode     VARCHAR(20) NULL,
  laget        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sist_forsok  DATETIME NULL,
  CONSTRAINT fk_webhook_leveringer FOREIGN KEY (webhook_id) REFERENCES webhooks(id) ON DELETE CASCADE,
  INDEX idx_webhook_leveringer_ko (status, neste_forsok),
  INDEX idx_webhook_leveringer_webhook (webhook_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
