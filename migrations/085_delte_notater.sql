-- Delte notater på punktene i kjøreplanen (v1.88). Den som skriver notatet, velger hvem som ser det:
-- en eller flere av rollene på møtet (alle som står i rollen der), eller alle som ser møtet.
-- Uten noe valg er notatet privat, som før.
ALTER TABLE punkt_notater ADD COLUMN IF NOT EXISTS delt_alle BOOLEAN NOT NULL DEFAULT FALSE;

-- Rollene et notat er delt med. Slettes notatet eller rollen, er delingen borte.
CREATE TABLE IF NOT EXISTS punkt_notat_roller (
  notat_id INT NOT NULL,
  role_id  INT NOT NULL,
  PRIMARY KEY (notat_id, role_id),
  KEY idx_punkt_notat_roller_rolle (role_id),
  CONSTRAINT fk_punkt_notat_roller_notat FOREIGN KEY (notat_id) REFERENCES punkt_notater(id) ON DELETE CASCADE,
  CONSTRAINT fk_punkt_notat_roller_rolle FOREIGN KEY (role_id) REFERENCES staffing_roles(id) ON DELETE CASCADE
) ENGINE=InnoDB;
