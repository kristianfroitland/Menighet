-- Hvem som styrer et møte akkurat nå (v1.69), se src/repos/styring.js. Bare én om gangen: en annen som
-- kommer inn, ber om styringen, og den som styrer har ett minutt på å si nei. Raden er bare «nå-tilstand»,
-- og er ikke med i eksporter. Tidene settes alltid med databasens NOW().
CREATE TABLE IF NOT EXISTS mote_styring (
  meeting_id        INT PRIMARY KEY,
  user_id           INT NOT NULL,
  sist_sett         DATETIME NOT NULL,
  onsker_user_id    INT NULL,
  onsket_tid        DATETIME NULL,
  onsker_sist_sett  DATETIME NULL,
  avslatt_user_id   INT NULL,
  avslatt_tid       DATETIME NULL,
  mistet_user_id    INT NULL,
  mistet_tid        DATETIME NULL,
  CONSTRAINT fk_mote_styring_mote FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
  CONSTRAINT fk_mote_styring_bruker FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_mote_styring_onsker FOREIGN KEY (onsker_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_mote_styring_avslatt FOREIGN KEY (avslatt_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_mote_styring_mistet FOREIGN KEY (mistet_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;
