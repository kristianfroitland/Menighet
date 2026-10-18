-- Aktivitetslogg (v1.54): hvem gjorde hva i organisasjonen — «hvem slettet
-- møtet?», «hvem tok meg av vakten?». Vises for admin under Innstillinger.
--
-- Som varslene (053) lagres HVA som skjedde (`handling` + `verdier` som JSON),
-- ikke en ferdig setning; teksten lages når loggen vises, på leserens språk.
-- `bruker_navn` er navnet slik det var: en slettet person skal fortsatt stå i
-- loggen (user_id blir NULL). Ryddes etter ett år (se aktivitetRepo.rydd).
CREATE TABLE IF NOT EXISTS aktivitetslogg (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id    INT NOT NULL,
  user_id      INT NULL,
  bruker_navn  VARCHAR(255) NOT NULL DEFAULT '',
  handling     VARCHAR(64) NOT NULL,
  verdier      TEXT NULL,
  opprettet    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  KEY idx_tenant_tid (tenant_id, opprettet),
  KEY idx_tenant_handling (tenant_id, handling)
) ENGINE=InnoDB;
