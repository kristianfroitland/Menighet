-- v1.73: prøveperiode fra «Bestill en demo» på salgssiden.
--
-- Skjemaet lager en registrering og sender en lenke på e-post. Først når lenken brukes (og passordet er satt),
-- lages organisasjonen, med prove_utloper 30 dager fram. NULL = ingen prøveperiode (en vanlig kunde, eller en
-- prøveperiode MSP-admin har gjort om til lisens). Når tiden er ute, stenges organisasjonen; 60 dager etter
-- slettes den (src/proveperiode.js). prove_varslet husker hvilke påminnelser som er sendt.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS prove_utloper DATETIME NULL;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS prove_varslet SET('sju', 'en') NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS proveregistreringer (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  token          CHAR(64) NOT NULL,
  navn           VARCHAR(120) NOT NULL,
  kirke          VARCHAR(160) NOT NULL,
  epost          VARCHAR(254) NOT NULL,
  sprak          VARCHAR(8) NOT NULL DEFAULT 'en',
  henvendelse_id INT NULL,
  tenant_id      INT NULL,
  opprettet      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  brukt          TIMESTAMP NULL,
  CONSTRAINT uq_proveregistreringer_token UNIQUE (token),
  CONSTRAINT fk_proveregistrering_henvendelse FOREIGN KEY (henvendelse_id) REFERENCES henvendelser(id) ON DELETE SET NULL,
  CONSTRAINT fk_proveregistrering_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE SET NULL,
  INDEX idx_proveregistreringer_epost (epost, opprettet)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
