-- Per-tenant SMTP-konfigurasjon for å faktisk sende invitasjonslenker på
-- e-post (i stedet for at admin må kopiere/lime inn manuelt). Speiler
-- tenant_sso_config-mønsteret: én rad per tenant, tom ved opprettelse,
-- fylles inn av tenant-admin selv under en egen admin-side.
CREATE TABLE IF NOT EXISTS tenant_smtp_config (
  tenant_id     INT PRIMARY KEY,
  aktivert      BOOLEAN NOT NULL DEFAULT FALSE,
  host          VARCHAR(255) NULL,
  port          INT NULL,
  sikker        BOOLEAN NOT NULL DEFAULT TRUE,
  brukernavn    VARCHAR(255) NULL,
  passord       VARCHAR(255) NULL,
  fra_epost     VARCHAR(255) NULL,
  fra_navn      VARCHAR(255) NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

INSERT IGNORE INTO tenant_smtp_config (tenant_id) SELECT id FROM tenants;
