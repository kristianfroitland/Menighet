-- Privat "løpende" notat per bruker PER MØTE (i motsetning til
-- punkt_notater som er per punkt i kjøreplanen) — for ting man vil skrive
-- ned på forhånd eller live under møtet, uten at det byttes ut eller
-- forsvinner når aktivt punkt endres. To adskilte private notatbokser:
-- denne (hele møtet) og punkt_notater (ett og ett punkt).
CREATE TABLE IF NOT EXISTS mote_notater (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  user_id     INT NOT NULL,
  meeting_id  INT NOT NULL,
  notat       TEXT NOT NULL,
  oppdatert   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_bruker_mote (user_id, meeting_id)
) ENGINE=InnoDB;
