-- v1.102: besøksstatistikk for de offentlige sidene (src/besok.js, /master/besok). Ingen IP-adresser og ingen
-- informasjonskapsler: siden teller på serveren, og ingenting i nettleseren sporer besøket.
--
-- nettsted_besok: én rad per sidevisning eller hendelse, uten noe som peker på en person. `sti` er et fast navn fra en
-- liste i koden, `kilde` bare vertsnavnet i henvisningen, og `ny` sier om det var første side i dag for den besøkende.
CREATE TABLE IF NOT EXISTS nettsted_besok (
  id        BIGINT AUTO_INCREMENT PRIMARY KEY,
  dag       DATE NOT NULL,
  hendelse  VARCHAR(20) NOT NULL,
  sti       VARCHAR(40) NOT NULL DEFAULT '',
  kilde     VARCHAR(100) NULL,
  enhet     VARCHAR(10) NOT NULL DEFAULT '',
  sprak     CHAR(2) NOT NULL DEFAULT '',
  ny        BOOLEAN NOT NULL DEFAULT FALSE,
  INDEX idx_nettsted_besok_dag (dag, hendelse)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Unike besøkende per dag: en kode av IP-adressen og nettleseren med dagens nøkkel. Både kodene og nøklene slettes
-- dagen etter (timesjobben), så ingen kan koble besøk på tvers av dager.
CREATE TABLE IF NOT EXISTS nettsted_besok_dag (
  dag   DATE NOT NULL,
  kode  CHAR(64) NOT NULL,
  PRIMARY KEY (dag, kode)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS nettsted_besok_salt (
  dag   DATE NOT NULL PRIMARY KEY,
  salt  CHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
