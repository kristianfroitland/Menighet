-- Øvelsen i kjøreplanmalene (v1.74): en mal lagret fra et møte med øvelse tar med øvelsens punkter,
-- klokkeslett og avstanden i dager til møtet (0 = samme dag, -1 = dagen før). Uten klokkeslett er det
-- ingen øvelse i malen. Faste møter bruker malene, så øvelsen følger serien av seg selv.
ALTER TABLE kjoreplan_maler ADD COLUMN IF NOT EXISTS ovelse_tid TIME NULL;
ALTER TABLE kjoreplan_maler ADD COLUMN IF NOT EXISTS ovelse_dager SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE kjoreplan_mal_items ADD COLUMN IF NOT EXISTS er_ovelse BOOLEAN NOT NULL DEFAULT FALSE;
