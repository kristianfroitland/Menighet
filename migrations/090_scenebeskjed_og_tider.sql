-- v1.97: beskjed til sceneklokka og tidene fra et møte som er kjørt live.

-- Beskjeden som står på sceneklokka akkurat nå (src/sceneBeskjed.js): JSON med tekst, størrelse, farge og plassering.
-- NULL = ingen beskjed. Sendes fra kontrollrommet og går ut over sanntidskanalen som resten av live.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS scene_beskjed TEXT NULL;

-- Når hvert punkt faktisk startet og sluttet (src/repos/liveTider.js), skrevet der det aktive punktet settes
-- (meetingsRepo.settAktivtPunkt), så kontrollrommet, Stream Deck og API-et gir de samme tallene. Ett punkt kan ha flere
-- rader (Forrige og så Neste igjen). `planlagt_min` er varigheten da punktet startet: tidsbruken måles mot planen slik den
-- var FØR noen la til eller trakk fra minutter underveis (valgt av brukeren). Tittelen tas vare på, så et punkt som
-- slettes etterpå, fortsatt står i oversikten. Ingen personopplysninger: hvem som trykket, lagres ikke.
CREATE TABLE IF NOT EXISTS live_tider (
  id                BIGINT AUTO_INCREMENT PRIMARY KEY,
  tenant_id         INT NOT NULL,
  meeting_id        INT NOT NULL,
  kjoreplan_item_id INT NULL,
  er_ovelse         BOOLEAN NOT NULL DEFAULT FALSE,
  tittel            VARCHAR(255) NOT NULL,
  planlagt_min      SMALLINT NULL,
  startet_at        DATETIME NOT NULL,
  sluttet_at        DATETIME NULL,
  KEY idx_live_tider_mote (meeting_id, startet_at),
  KEY idx_live_tider_apen (meeting_id, sluttet_at),
  CONSTRAINT fk_live_tider_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  CONSTRAINT fk_live_tider_mote FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
  CONSTRAINT fk_live_tider_punkt FOREIGN KEY (kjoreplan_item_id) REFERENCES kjoreplan_items(id) ON DELETE SET NULL
) ENGINE=InnoDB;
