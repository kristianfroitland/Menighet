-- Varselsenter: bjella oppe til høyre. Ett varsel = én rad, alltid rettet mot
-- ÉN bruker (skal fem personer varsles, blir det fem rader) — det gjør
-- «lest»-status per person triviell, og unngår en koblingstabell.
--
-- tenant_id ligger på raden i tillegg til user_id, selv om brukeren allerede
-- hører til én tenant. Det holder samme mønster som resten av basen: alle
-- spørringer kan filtrere på tenant_id direkte, uten en join for å bevise
-- isolasjonen.
CREATE TABLE IF NOT EXISTS varsler (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  user_id     INT NOT NULL,
  type        VARCHAR(32) NOT NULL,
  tekst       VARCHAR(500) NOT NULL,
  lenke       VARCHAR(500) NULL,
  -- Hvem som utløste varselet. NULL for systemgenererte (kalendersynk).
  fra_user_id INT NULL,
  lest        BOOLEAN NOT NULL DEFAULT FALSE,
  opprettet   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (fra_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Bjella spør «hvor mange uleste har jeg?» på hver eneste sidevisning, og
-- lista sorterer nyest først. Denne indeksen dekker begge.
CREATE INDEX IF NOT EXISTS idx_varsler_bruker ON varsler (user_id, lest, opprettet);
