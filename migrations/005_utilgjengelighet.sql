-- Datoperioder en bruker selv har meldt at de ikke kan stille — brukes til
-- å nekte bemanning av dem på møter som faller i perioden.
CREATE TABLE IF NOT EXISTS utilgjengelighet (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  user_id     INT NOT NULL,
  dato_fra    DATE NOT NULL,
  dato_til    DATE NOT NULL,
  notat       VARCHAR(255) NULL,
  opprettet   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE INDEX IF NOT EXISTS idx_utilgjengelighet_tenant_dato ON utilgjengelighet(tenant_id, dato_fra, dato_til);
