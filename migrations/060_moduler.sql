-- Moduler per organisasjon (v1.63): det som er SLÅTT AV. Fravær av rad = på, så alle
-- eksisterende organisasjoner har alt som før. `niva` = master (MSP-admin bestemmer hva
-- kunden har) eller org (kundens admin har skjult noe de har). Se src/moduler.js.
CREATE TABLE IF NOT EXISTS tenant_moduler_av (
  tenant_id INT NOT NULL,
  modul     VARCHAR(32) NOT NULL,
  niva      ENUM('master', 'org') NOT NULL,
  PRIMARY KEY (tenant_id, niva, modul),
  CONSTRAINT fk_tenant_moduler_av_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
) ENGINE=InnoDB;
