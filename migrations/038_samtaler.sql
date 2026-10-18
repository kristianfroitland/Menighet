-- Chat mellom personer og grupper, uavhengig av ett bestemt møte.
--
-- Møtechatten (migrering 022) dekker «samtalen om DETTE møtet». Den dekker
-- ikke «lovsangsteamet snakker sammen» eller «jeg spør Sander om én ting»,
-- og det er de to samtalene folk ellers tar i Messenger — utenfor appen, der
-- ingen finner dem igjen. Dette er den delen.
--
-- Møtechatten beholdes som den er. Den hører hjemme ved siden av kjøreplanen,
-- og å slå dem sammen ville tvunget folk til å lete etter møtepraten inne i
-- en generell innboks.

CREATE TABLE IF NOT EXISTS samtaler (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id     INT NOT NULL,
  type          ENUM('direkte','gruppe') NOT NULL,
  navn          VARCHAR(120) NULL,        -- kun grupper; direktesamtaler navngis av motparten
  -- Settes når gruppen opprettes fra en bemanningsrolle («Lovsang»). Kun et
  -- utgangspunkt for hvem som ble lagt til — medlemskapet lever sitt eget liv
  -- etterpå, så rollen kan endres uten at gruppen endrer seg under føttene.
  fra_rolle_id  INT NULL,
  opprettet_av  INT NULL,
  -- To personer skal ha ÉN direktesamtale, ikke en ny for hver gang noen
  -- trykker «send melding». Nøkkelen er «laveste-høyeste bruker-id», og
  -- unikhetskravet gjør dubletter umulige selv om to trykker samtidig.
  direkte_nokkel VARCHAR(40) NULL,
  sist_aktiv    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  opprettet     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (fra_rolle_id) REFERENCES staffing_roles(id) ON DELETE SET NULL,
  FOREIGN KEY (opprettet_av) REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE KEY uniq_direkte (tenant_id, direkte_nokkel)
) ENGINE=InnoDB;

CREATE INDEX IF NOT EXISTS idx_samtaler_aktiv ON samtaler (tenant_id, sist_aktiv);

CREATE TABLE IF NOT EXISTS samtale_deltakere (
  samtale_id    INT NOT NULL,
  user_id       INT NOT NULL,
  eier          BOOLEAN NOT NULL DEFAULT FALSE,
  siste_lest_id INT NOT NULL DEFAULT 0,
  varsler_av    BOOLEAN NOT NULL DEFAULT FALSE,
  blitt_med     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (samtale_id, user_id),
  FOREIGN KEY (samtale_id) REFERENCES samtaler(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- «Hvilke samtaler er jeg med i» er spørringen innboksen bygger på.
CREATE INDEX IF NOT EXISTS idx_deltakere_bruker ON samtale_deltakere (user_id);

CREATE TABLE IF NOT EXISTS samtale_meldinger (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  samtale_id  INT NOT NULL,
  user_id     INT NULL,                 -- NULL hvis avsenderen er slettet
  tekst       TEXT NULL,                -- NULL når meldingen bare er et vedlegg
  -- Svar på en tidligere melding. SET NULL, ikke CASCADE: slettes den det
  -- svares på, skal svaret bli stående — det er som regel svaret som bærer
  -- informasjonen.
  svar_til_id INT NULL,
  redigert    DATETIME NULL,
  -- Slettede meldinger beholdes som rad og vises som «meldingen er slettet»,
  -- slik at svar og rekkefølge i tråden fortsatt gir mening.
  slettet     BOOLEAN NOT NULL DEFAULT FALSE,
  opprettet   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (samtale_id) REFERENCES samtaler(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (svar_til_id) REFERENCES samtale_meldinger(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE INDEX IF NOT EXISTS idx_smeldinger_samtale ON samtale_meldinger (samtale_id, id);

CREATE TABLE IF NOT EXISTS samtale_reaksjoner (
  melding_id INT NOT NULL,
  user_id    INT NOT NULL,
  emoji      VARCHAR(16) NOT NULL,
  PRIMARY KEY (melding_id, user_id, emoji),
  FOREIGN KEY (melding_id) REFERENCES samtale_meldinger(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Egen tabell, ikke gjenbruk av kjoreplan_vedlegg: den har en CHECK-constraint
-- om at filen eies av ENTEN et punkt ELLER en sang, og en tredje eier ville
-- gjort den regelen uleselig. Filene lagres på uploads/<tenant>/samtale/<id>/.
CREATE TABLE IF NOT EXISTS samtale_vedlegg (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id        INT NOT NULL,
  samtale_id       INT NOT NULL,
  melding_id       INT NULL,
  opprinnelig_navn VARCHAR(255) NOT NULL,
  lagret_filnavn   VARCHAR(255) NOT NULL,
  mimetype         VARCHAR(100) NOT NULL,
  storrelse_bytes  INT NOT NULL,
  opprettet        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (samtale_id) REFERENCES samtaler(id) ON DELETE CASCADE,
  FOREIGN KEY (melding_id) REFERENCES samtale_meldinger(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE INDEX IF NOT EXISTS idx_svedlegg_melding ON samtale_vedlegg (melding_id);
