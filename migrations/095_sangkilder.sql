-- Sanger fra sangbibliotek som lovsang.no (v1.105, src/sangkilder/).
--
-- Katalogen er FELLES for alle organisasjonene: bakgrunnsjobben henter hver kilde én gang for alle, rolig, og
-- menighetene velger fra katalogen. Den har derfor ingen tenant_id. En rad finnes bare for en sang som er hentet.
-- `endret_hos_kilde` er `lastmod` fra kildens sitemap: en sang hentes igjen bare når den er endret der.
-- `borte` er en sang som ikke lenger står i sitemap; den vises ikke, men raden står.
CREATE TABLE IF NOT EXISTS sangkatalog (
  id                INT AUTO_INCREMENT PRIMARY KEY,
  kilde             VARCHAR(32) NOT NULL,
  kilde_id          VARCHAR(191) NOT NULL,
  lenke             VARCHAR(500) NOT NULL,
  tittel            VARCHAR(255) NOT NULL,
  artist            VARCHAR(255) NULL,
  toneart           VARCHAR(20) NULL,
  tempo_bpm         SMALLINT NULL,
  taktart           VARCHAR(10) NULL,
  ccli_nummer       VARCHAR(32) NULL,
  album             VARCHAR(255) NULL,
  aar               VARCHAR(20) NULL,
  opphavsrett       VARCHAR(500) NULL,
  laatskriver       VARCHAR(1000) NULL,
  tema              TEXT NULL,          -- JSON-liste med navnene
  chordpro          MEDIUMTEXT NULL,
  endret_hos_kilde  VARCHAR(40) NULL,
  hentet            DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  borte             BOOLEAN NOT NULL DEFAULT FALSE,
  feil              VARCHAR(500) NULL,  -- siste feil da sangen skulle hentes på nytt (den gamle dataen står)
  UNIQUE KEY uk_sangkatalog_kilde (kilde, kilde_id)
) ENGINE=InnoDB;

-- Når hver kilde sist ble sjekket, og siste feil som stoppet en runde.
CREATE TABLE IF NOT EXISTS sangkilder (
  kilde         VARCHAR(32) PRIMARY KEY,
  sist_sjekket  DATETIME NULL,
  sist_feil     VARCHAR(500) NULL
) ENGINE=InnoDB;

-- Hvilken sang i katalogen en sang i biblioteket kom fra eller ble koblet til, så en ny import aldri lager en kopi.
ALTER TABLE sanger ADD COLUMN IF NOT EXISTS kilde VARCHAR(32) NULL;
ALTER TABLE sanger ADD COLUMN IF NOT EXISTS kilde_id VARCHAR(191) NULL;
CREATE INDEX IF NOT EXISTS idx_sanger_kilde ON sanger (tenant_id, kilde, kilde_id);
