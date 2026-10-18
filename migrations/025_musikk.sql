-- Music Stand-lignende funksjonalitet: toneart per sang, og vedlegg
-- (akkordark/noter, øvingsspor) på et hvilket som helst kjøreplanpunkt.
--
-- Toneart står direkte på punktet — det er en egenskap ved SANGEN i DETTE
-- møtet (samme sang kan synges i ulik toneart fra gang til gang), ikke noe
-- som hører hjemme på en gjenbrukbar mal-tabell.
ALTER TABLE kjoreplan_items ADD COLUMN IF NOT EXISTS toneart VARCHAR(20) NULL AFTER type;

-- Malpunkter kan også ha toneart, slik at en gjenbrukt sang tar den med seg.
ALTER TABLE kjoreplan_mal_items ADD COLUMN IF NOT EXISTS toneart VARCHAR(20) NULL AFTER type;

CREATE TABLE IF NOT EXISTS kjoreplan_vedlegg (
  id                INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id         INT NOT NULL,
  kjoreplan_item_id INT NOT NULL,
  type              ENUM('node','lydspor','annet') NOT NULL DEFAULT 'annet',
  opprinnelig_navn  VARCHAR(255) NOT NULL,
  lagret_filnavn    VARCHAR(255) NOT NULL,   -- tilfeldig navn på disk, ikke brukerstyrt
  mimetype          VARCHAR(100) NOT NULL,
  storrelse_bytes   INT NOT NULL,
  lastet_opp_av     INT NULL,
  opprettet         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (kjoreplan_item_id) REFERENCES kjoreplan_items(id) ON DELETE CASCADE,
  FOREIGN KEY (lastet_opp_av) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE INDEX IF NOT EXISTS idx_vedlegg_punkt ON kjoreplan_vedlegg (kjoreplan_item_id);
