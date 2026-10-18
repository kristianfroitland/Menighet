-- Sangbibliotek: en sang blir et gjenbrukbart objekt i organisasjonen, ikke
-- bare en fritekst-tittel på ETT møte.
--
-- Bakgrunn: fram til nå har hvert kjøreplanpunkt av type 'sang' vært ren
-- fritekst. Det gjorde at akkordark og øvingsspor måtte lastes opp på nytt
-- hver eneste gang samme sang ble satt opp, og at spørsmål som «når sang vi
-- denne sist?» eller en CCLI-rapport var umulige å svare på.

CREATE TABLE IF NOT EXISTS sanger (
  id                    INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id             INT NOT NULL,
  tittel                VARCHAR(255) NOT NULL,
  artist                VARCHAR(255) NULL,
  ccli_nummer           VARCHAR(32) NULL,
  standard_toneart      VARCHAR(20) NULL,
  standard_tempo_bpm    SMALLINT NULL,
  standard_taktart      VARCHAR(10) NULL,
  chordpro_tekst        LONGTEXT NULL,   -- fylles i fase 2 (tekstbasert akkordark)
  notat                 TEXT NULL,
  arkivert              BOOLEAN NOT NULL DEFAULT FALSE,
  opprettet             DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  opprettet_av          INT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (opprettet_av) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE INDEX IF NOT EXISTS idx_sanger_tenant_tittel ON sanger (tenant_id, tittel);

-- Kobling fra et kjøreplanpunkt til biblioteksangen det gjelder.
--
-- VIKTIG om arv: punktet har allerede toneart/tempo_bpm/taktart fra migrering
-- 025/026. Når sang_id er satt, tolkes disse som OVERSTYRING for akkurat dette
-- møtet (NULL = arv fra sangens standardverdi). Er sang_id NULL, er de verdien
-- selv, nøyaktig som før. Dermed trenger ingen eksisterende rader å migreres,
-- og «samme sang, annen toneart denne søndagen» faller ut gratis.
ALTER TABLE kjoreplan_items ADD COLUMN IF NOT EXISTS sang_id INT NULL AFTER type;

-- ON DELETE SET NULL, ikke CASCADE: å slette en sang fra biblioteket skal
-- ALDRI rive bort historiske kjøreplaner. Punktet blir stående med tittelen
-- sin som fritekst, slik det var før biblioteket fantes.
ALTER TABLE kjoreplan_items ADD FOREIGN KEY IF NOT EXISTS fk_kjoreplan_sang (sang_id)
  REFERENCES sanger(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_kjoreplan_sang ON kjoreplan_items (sang_id);

-- Samme kobling på malpunkter, slik at en mal husker hvilken biblioteksang
-- den peker på (og ikke bare tittelteksten).
ALTER TABLE kjoreplan_mal_items ADD COLUMN IF NOT EXISTS sang_id INT NULL AFTER type;

ALTER TABLE kjoreplan_mal_items ADD FOREIGN KEY IF NOT EXISTS fk_mal_sang (sang_id)
  REFERENCES sanger(id) ON DELETE SET NULL;

-- Vedlegg kan nå eies av ENTEN en biblioteksang (akkordarket lastes opp én
-- gang og følger sangen hver gang den settes opp) ELLER av ett enkelt
-- kjøreplanpunkt (engangsvedlegg som bare gjelder det møtet).
ALTER TABLE kjoreplan_vedlegg ADD COLUMN IF NOT EXISTS sang_id INT NULL AFTER kjoreplan_item_id;

ALTER TABLE kjoreplan_vedlegg MODIFY COLUMN kjoreplan_item_id INT NULL;

ALTER TABLE kjoreplan_vedlegg ADD FOREIGN KEY IF NOT EXISTS fk_vedlegg_sang (sang_id)
  REFERENCES sanger(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_vedlegg_sang ON kjoreplan_vedlegg (sang_id);

-- Nøyaktig én eier: enten punkt eller sang, aldri begge og aldri ingen.
-- Eksisterende rader har alle kjoreplan_item_id satt og sang_id NULL, så de
-- tilfredsstiller denne allerede.
ALTER TABLE kjoreplan_vedlegg ADD CONSTRAINT IF NOT EXISTS chk_vedlegg_en_eier
  CHECK ((kjoreplan_item_id IS NULL) <> (sang_id IS NULL));
