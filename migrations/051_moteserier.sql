-- Gjentakende møter (v1.45): «hver søndag kl. 11».
--
-- Et møte i en serie er et HELT VANLIG møte (egen rad i `meetings`, egen
-- bemanning, kjøreplan, chat osv.) — serien er bare oppskriften som lager dem.
-- Alt annet i appen (ICS, matrise, påminnelser, notestativ) virker derfor
-- uendret. Se src/repos/moteserier.js.

CREATE TABLE IF NOT EXISTS moteserier (
  id                INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id         INT NOT NULL,
  tittel            VARCHAR(255) NULL,
  tid               TIME NOT NULL,
  notat             TEXT NULL,
  -- 'uke': hver `intervall`. uke. 'maaned': `uke_i_maaned`. ukedag i
  -- måneden (1–4, eller -1 = siste). Ukedagen tas fra startdatoen.
  monster           ENUM('uke','maaned') NOT NULL DEFAULT 'uke',
  intervall         TINYINT NOT NULL DEFAULT 1,
  uke_i_maaned      TINYINT NULL,
  ukedag            TINYINT NOT NULL,           -- 0 = søndag … 6 = lørdag
  start_dato        DATE NOT NULL,
  slutt_dato        DATE NULL,                  -- NULL = uten slutt
  kjoreplan_mal_id  INT NULL,
  -- Siste dato det er laget møter FOR. Nye møter lages bare etter denne, så
  -- et møte admin har slettet (en sommerpause, en avlyst søndag) kommer
  -- aldri tilbake av seg selv.
  generert_til      DATE NULL,
  opprettet_av      INT NULL,
  opprettet         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (kjoreplan_mal_id) REFERENCES kjoreplan_maler(id) ON DELETE SET NULL,
  FOREIGN KEY (opprettet_av) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;
CREATE INDEX IF NOT EXISTS idx_moteserier_tenant ON moteserier (tenant_id);

-- SET NULL: stoppes serien, blir møtene som allerede finnes stående som
-- vanlige møter. Bevisst INGEN unik (serie_id, dato): flytter admin ett møte
-- til en dag der serien allerede har et, skal det gå — ikke gi en feilside.
-- Duplikater hindres i stedet av en radlås på serien under utfyllingen.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS serie_id INT NULL;
ALTER TABLE meetings ADD FOREIGN KEY IF NOT EXISTS fk_meetings_serie (serie_id)
  REFERENCES moteserier(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_meetings_serie_dato ON meetings (serie_id, dato);
