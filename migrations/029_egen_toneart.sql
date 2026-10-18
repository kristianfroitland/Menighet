-- Egen toneart per person per sang.
--
-- Brukstilfellet er ikke «jeg vil at bandet skal spille i en annen toneart»
-- (det settes på møtet), men «jeg vil LESE arket i en annen toneart enn den
-- som spilles»: en gitarist som bruker capo, eller et transponerende
-- instrument. Alle spiller fortsatt samme sang i samme toneart — det er kun
-- notasjonen den enkelte ser som endres.
--
-- Derfor er dette bevisst en preferanse per (bruker, sang), ikke per møte:
-- capoen din står på samme sted hver gang dere synger den sangen.
CREATE TABLE IF NOT EXISTS bruker_sang_toneart (
  tenant_id   INT NOT NULL,
  user_id     INT NOT NULL,
  sang_id     INT NOT NULL,
  toneart     VARCHAR(20) NOT NULL,
  oppdatert   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, sang_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (sang_id) REFERENCES sanger(id) ON DELETE CASCADE
) ENGINE=InnoDB;
