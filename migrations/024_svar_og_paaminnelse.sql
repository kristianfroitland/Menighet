-- Bekreft eller meld avbud på en tildeling.
--
-- Svaret ligger på selve tildelingen, ikke i en egen tabell: det er alltid
-- nøyaktig ett svar per (møte, rolle, person), og en egen tabell ville bare
-- lagt en join i veien for hver eneste visning av bemanningen.
ALTER TABLE tildelinger ADD COLUMN IF NOT EXISTS svar ENUM('venter','bekreftet','avslatt') NOT NULL DEFAULT 'venter';
ALTER TABLE tildelinger ADD COLUMN IF NOT EXISTS svar_tidspunkt DATETIME NULL;
ALTER TABLE tildelinger ADD COLUMN IF NOT EXISTS svar_notat VARCHAR(500) NULL;

-- Påminnelser sendt på e-post. Uten denne ville en time-basert jobb sendt
-- samme påminnelse på nytt hver gang den kjørte.
CREATE TABLE IF NOT EXISTS sendte_paaminnelser (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  meeting_id  INT NOT NULL,
  user_id     INT NOT NULL,
  sendt       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_paaminnelse (meeting_id, user_id)
) ENGINE=InnoDB;

-- Hvor mange dager før møtet påminnelsen skal gå, per organisasjon.
-- 0 = slått av. Standard 3 dager: tidsnok til å skaffe en vikar.
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS paaminnelse_dager INT NOT NULL DEFAULT 3;
