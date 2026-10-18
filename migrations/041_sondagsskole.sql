-- Søndagsskole som en egen del av planleggingen.
--
-- Menigheten kjører et barneopplegg parallelt med hovedmøtet, med sine egne
-- roller (Tweenssamling, Tweensaktivitet, Søndagsskole, Hobby) og sine egne
-- faste tekstfelt (tema for hver aldersgruppe, og hva som serveres).
--
-- Rollene er VANLIGE bemanningsroller — de skal vises i matrisen og på møtet
-- som alt annet. `gruppe` sier bare hvilken del av opplegget de hører til,
-- slik at søndagsskolesiden kan vise sine egne uten å bli en egen datamodell.
-- NULL = hovedmøtet, som er alt som finnes fra før.
ALTER TABLE staffing_roles
  ADD COLUMN IF NOT EXISTS gruppe VARCHAR(40) NULL AFTER navn;

CREATE INDEX IF NOT EXISTS idx_roller_gruppe ON staffing_roles (tenant_id, gruppe);

-- Tekstfeltene fra regnearket. Egen tabell i stedet for kolonner på
-- `meetings`: de angår kun menigheter som kjører søndagsskole, og har ingenting
-- å gjøre på hvert eneste møte hos hver eneste kunde.
--
-- Én rad per møte, opprettes først når noe faktisk fylles ut.
CREATE TABLE IF NOT EXISTS mote_sondagsskole (
  meeting_id   INT PRIMARY KEY,
  -- «Tema stein på stein 5.-7.» og «... 3-5 år» i arket. Navnene er bevisst
  -- generiske her; etikettene kunden ser settes i søndagsskoleinnstillingene.
  tema_eldre   VARCHAR(255) NULL,
  tema_yngre   VARCHAR(255) NULL,
  mat          VARCHAR(255) NULL,
  notat        TEXT NULL,
  FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Etikettene på de tre feltene, slik at «Tema stein på stein 5.-7.» kan hete
-- det den heter hos kunden i stedet for noe vi har funnet på.
ALTER TABLE tenant_settings
  ADD COLUMN IF NOT EXISTS sondagsskole_aktivert BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS ss_etikett_eldre VARCHAR(80) NOT NULL DEFAULT 'Tema eldre',
  ADD COLUMN IF NOT EXISTS ss_etikett_yngre VARCHAR(80) NOT NULL DEFAULT 'Tema yngre',
  ADD COLUMN IF NOT EXISTS ss_etikett_mat   VARCHAR(80) NOT NULL DEFAULT 'Mat';
