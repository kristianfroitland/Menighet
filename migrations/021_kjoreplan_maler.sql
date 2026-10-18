-- Kjøreplanmaler: en gjenbrukbar liste med punkter (f.eks. «Vanlig
-- søndagsgudstjeneste») som kan settes inn i et hvilket som helst møte.
-- Speiler kjoreplan_items bevisst, slik at import blir en ren kopiering
-- felt for felt uten oversettelseslag imellom.
CREATE TABLE IF NOT EXISTS kjoreplan_maler (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  navn        VARCHAR(255) NOT NULL,
  notat       VARCHAR(500) NULL,
  opprettet   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS kjoreplan_mal_items (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  mal_id        INT NOT NULL,
  tittel        VARCHAR(255) NOT NULL,
  type          ENUM('sang','tale','bonn','nadverd','pause','annonsering','annet') NOT NULL DEFAULT 'annet',
  notat         TEXT NULL,
  varighet_min  INT NULL,
  rekkefolge    INT NOT NULL DEFAULT 0,
  FOREIGN KEY (mal_id) REFERENCES kjoreplan_maler(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE INDEX IF NOT EXISTS idx_mal_items_mal ON kjoreplan_mal_items (mal_id, rekkefolge);
CREATE INDEX IF NOT EXISTS idx_maler_tenant ON kjoreplan_maler (tenant_id, navn);
