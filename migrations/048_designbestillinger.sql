-- Designbestillinger: en enkel bestillingsflyt for grafikk til menigheten.
--
-- Erstatter «send en melding i Planner»: utvalgte personer bestiller (plakat,
-- lysbilde, innlegg til sosiale medier ...), designeren jobber med det og
-- leverer ferdige filer, og hver bestilling kan knyttes til et møte.
--
-- TILGANG ER TO KRYSS PÅ PERSONEN, ikke en ny tilgangsrolle. Det er bevisst:
-- «kan bestille» og «er designer» er uavhengige av om noen er admin, møteleder
-- eller vanlig bruker. En barneleder trenger å bestille en plakat uten å få
-- redigeringstilgang til møter, og designeren kan være en helt vanlig bruker.
-- Standard FALSE = ingen eksisterende menighet merker noe før noen krysser av.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS kan_bestille_design BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS er_designer         BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS design_bestillinger (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  -- SET NULL, ikke CASCADE: slettes en person, skal bestillingen og de
  -- leverte filene bli stående. De tilhører menigheten, ikke bestilleren.
  bestilt_av  INT NULL,
  -- Kobling til møtet. Også SET NULL: sletter noen møtet, er ikke grafikken
  -- laget for det plutselig borte.
  meeting_id  INT NULL,
  -- Validert i koden (src/repos/design.js), ikke som ENUM: en ny type skal
  -- kunne legges til uten en skjemaendring.
  type        VARCHAR(30) NOT NULL DEFAULT 'annet',
  tittel      VARCHAR(200) NOT NULL,
  beskrivelse TEXT NULL,
  -- Ønsket ferdig-dato. NULL betyr «bruk møtets dato hvis bestillingen er
  -- koblet til et møte» — se effektiv_frist i repoet.
  frist       DATE NULL,
  status      ENUM('ny','pagar','levert','avbrutt') NOT NULL DEFAULT 'ny',
  opprettet   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Endres av databasen ved hver statusendring; brukes til å sortere ferdige
  -- bestillinger på når de ble ferdige.
  endret      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id)  REFERENCES tenants(id)  ON DELETE CASCADE,
  FOREIGN KEY (bestilt_av) REFERENCES users(id)    ON DELETE SET NULL,
  FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Listen spør «åpne bestillinger i denne organisasjonen, etter frist».
CREATE INDEX IF NOT EXISTS idx_design_liste ON design_bestillinger (tenant_id, status, frist);
-- «Mine bestillinger» og «bestillinger til dette møtet».
CREATE INDEX IF NOT EXISTS idx_design_bestiller ON design_bestillinger (bestilt_av);
CREATE INDEX IF NOT EXISTS idx_design_mote ON design_bestillinger (meeting_id);

-- Tråden på en bestilling: kommentarer OG hendelser («startet», «leverte»).
-- Én tabell i stedet for to, slik at historikken leses i riktig rekkefølge
-- uten å flette to lister.
CREATE TABLE IF NOT EXISTS design_kommentarer (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id     INT NOT NULL,
  bestilling_id INT NOT NULL,
  user_id       INT NULL,
  -- NULL = vanlig kommentar. Ellers hva som skjedde: start, levert, endring,
  -- avbrutt, apnet. Teksten i hendelsen oversettes ved visning; `tekst`
  -- bærer bare brukerens egen melding (f.eks. hva som skal endres).
  hendelse      VARCHAR(20) NULL,
  tekst         TEXT NULL,
  opprettet     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id)     REFERENCES tenants(id)             ON DELETE CASCADE,
  FOREIGN KEY (bestilling_id) REFERENCES design_bestillinger(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id)       REFERENCES users(id)               ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE INDEX IF NOT EXISTS idx_design_trad ON design_kommentarer (bestilling_id, id);

-- Filene. `rolle` skiller bestillerens referansemateriale (logo, tekst,
-- skisse) fra designerens leverte filer. Egen tabell, ikke gjenbruk av
-- kjoreplan_vedlegg: den har en CHECK-constraint om at en fil eies av ENTEN et
-- punkt ELLER en sang, og en tredje eier ville gjort den regelen uleselig
-- (samme begrunnelse som samtale_vedlegg i migrering 038).
-- Filene lagres på uploads/<tenant>/design/<bestilling>/.
CREATE TABLE IF NOT EXISTS design_filer (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id        INT NOT NULL,
  bestilling_id    INT NOT NULL,
  rolle            ENUM('referanse','levert') NOT NULL,
  opprinnelig_navn VARCHAR(255) NOT NULL,
  lagret_filnavn   VARCHAR(255) NOT NULL,
  mimetype         VARCHAR(100) NOT NULL,
  storrelse_bytes  BIGINT NOT NULL,
  lastet_opp_av    INT NULL,
  opprettet        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id)     REFERENCES tenants(id)             ON DELETE CASCADE,
  FOREIGN KEY (bestilling_id) REFERENCES design_bestillinger(id) ON DELETE CASCADE,
  FOREIGN KEY (lastet_opp_av) REFERENCES users(id)               ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE INDEX IF NOT EXISTS idx_design_filer ON design_filer (bestilling_id, rolle, id);
