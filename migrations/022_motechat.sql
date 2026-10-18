-- Chat per møte. Erstatter Messenger-tråden som i dag opprettes manuelt for
-- hvert møte: samtalen hører hjemme sammen med kjøreplanen og bemanningen,
-- ikke i en løsrevet tråd ingen finner igjen etterpå.
CREATE TABLE IF NOT EXISTS mote_meldinger (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  meeting_id  INT NOT NULL,
  user_id     INT NULL,             -- NULL hvis avsenderen er slettet
  tekst       TEXT NOT NULL,
  opprettet   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Chatten leses alltid som «alle meldinger i ett møte, eldste først».
CREATE INDEX IF NOT EXISTS idx_meldinger_mote ON mote_meldinger (meeting_id, id);

-- Hvor langt hver person har lest. Uten dette kan vi ikke vise et troverdig
-- «3 nye meldinger» — og da blir chatten enda en ting man må sjekke manuelt.
CREATE TABLE IF NOT EXISTS mote_chat_lest (
  user_id        INT NOT NULL,
  meeting_id     INT NOT NULL,
  siste_lest_id  INT NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, meeting_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE
) ENGINE=InnoDB;
