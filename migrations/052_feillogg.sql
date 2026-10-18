-- Feillogg (v1.47): uventede feil blir synlige for den som drifter, i
-- master-panelet — ikke bare i en serverlogg ingen leser. Se src/feillogg.js.
--
-- ÉN rad per ulik feil (fingeravtrykk), med antall og første/siste gang. Den
-- samme feilen 500 ganger er én rad, så en feilstorm fyller ikke tabellen.
-- Meldingen er vasket for e-postadresser og nøkler før den lagres, og stien
-- lagres uten spørreparametre.
CREATE TABLE IF NOT EXISTS feillogg (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  fingeravtrykk    CHAR(40) NOT NULL,
  kilde            VARCHAR(20) NOT NULL,       -- feilside | logget | prosess
  melding          TEXT NOT NULL,
  stack            TEXT NULL,
  metode           VARCHAR(10) NULL,
  sti              VARCHAR(500) NULL,
  -- Organisasjonen der den skjedde SIST. SET NULL: en feil som også har
  -- rammet andre skal ikke forsvinne fordi én kunde slettes.
  siste_tenant_id  INT NULL,
  antall           INT NOT NULL DEFAULT 1,
  forste_gang      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sist_sett        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Markert som løst. Skjer den igjen etterpå, nullstilles den og feilen er
  -- tilbake på lista.
  lost_tid         DATETIME NULL,
  UNIQUE KEY uniq_feillogg_fingeravtrykk (fingeravtrykk),
  FOREIGN KEY (siste_tenant_id) REFERENCES tenants(id) ON DELETE SET NULL
) ENGINE=InnoDB;
CREATE INDEX IF NOT EXISTS idx_feillogg_sist_sett ON feillogg (sist_sett);
