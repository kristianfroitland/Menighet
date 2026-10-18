-- Utvider Notestativ: tempo/taktart som sang-metadata, og private
-- merknader (tegning + tekstpunkter) på akkordark/noter.

ALTER TABLE kjoreplan_items ADD COLUMN IF NOT EXISTS tempo_bpm SMALLINT NULL AFTER toneart;
ALTER TABLE kjoreplan_items ADD COLUMN IF NOT EXISTS taktart VARCHAR(10) NULL AFTER tempo_bpm;
ALTER TABLE kjoreplan_mal_items ADD COLUMN IF NOT EXISTS tempo_bpm SMALLINT NULL AFTER toneart;
ALTER TABLE kjoreplan_mal_items ADD COLUMN IF NOT EXISTS taktart VARCHAR(10) NULL AFTER tempo_bpm;

-- Merknader på et vedlegg (akkordark/bilde): frihåndsstreker + tekstpunkter,
-- lagret som JSON. PRIVAT per bruker — samme prinsipp som de private
-- møtenotatene ellers i appen: ulike musikere markerer forskjellige ting på
-- samme ark (bassisten sirkler noe helt annet enn vokalisten), og skal ikke
-- se hverandres merknader eller kunne overskrive dem.
CREATE TABLE IF NOT EXISTS vedlegg_merknader (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id    INT NOT NULL,
  vedlegg_id   INT NOT NULL,
  user_id      INT NOT NULL,
  data         LONGTEXT NOT NULL,
  oppdatert    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (vedlegg_id) REFERENCES kjoreplan_vedlegg(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_merknad (vedlegg_id, user_id)
) ENGINE=InnoDB;
