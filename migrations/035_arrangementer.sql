-- Arrangementer: samme sang i flere versjoner.
--
-- «Akustisk», «Full band», «Julevariant» — hver med sin egen toneart, tempo
-- og sitt eget akkordark. Fram til nå hadde en sang nøyaktig én versjon, og
-- menigheter som spiller en sang ulikt til ulike anledninger måtte lage
-- duplikatsanger i biblioteket for å få det til.
--
-- `sekvens` er rekkefølgen seksjonene skal spilles i, som fritekst:
-- «Intro, Vers 1, Refreng, Vers 2, Refreng, Bro, Refreng, Outro».
-- Seksjonene selv kommer fra {comment:}-linjene i akkordarket, så sekvensen
-- er bare en liste med navn — ikke en egen struktur som kan komme i utakt
-- med selve arket.
CREATE TABLE IF NOT EXISTS sang_arrangementer (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id       INT NOT NULL,
  sang_id         INT NOT NULL,
  navn            VARCHAR(120) NOT NULL,
  toneart         VARCHAR(20) NULL,
  tempo_bpm       SMALLINT NULL,
  taktart         VARCHAR(10) NULL,
  chordpro_tekst  LONGTEXT NULL,
  sekvens         VARCHAR(500) NULL,
  er_standard     BOOLEAN NOT NULL DEFAULT FALSE,
  opprettet       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (sang_id) REFERENCES sanger(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE INDEX IF NOT EXISTS idx_arr_sang ON sang_arrangementer (sang_id);

-- Hvilket arrangement dette møtet spiller. NULL = sangens eget akkordark,
-- akkurat som før — arrangementer er et tillegg, ikke et krav.
-- ON DELETE SET NULL: sletter noen et arrangement, skal historiske møter
-- bestå og falle tilbake på sangen, ikke forsvinne.
ALTER TABLE kjoreplan_items
  ADD COLUMN IF NOT EXISTS arrangement_id INT NULL AFTER sang_id;

ALTER TABLE kjoreplan_items
  ADD CONSTRAINT fk_kjoreplan_arrangement
  FOREIGN KEY (arrangement_id) REFERENCES sang_arrangementer(id) ON DELETE SET NULL;
