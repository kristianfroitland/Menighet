-- Øvelsen i live-visningen og styringen (v1.75): hva som kjøres live, møtet eller øvelsen før det. Styreren bytter
-- i styringen eller kontrollrommet, og det aktive punktet hører alltid til den lista. Uten øvelse er det alltid møtet.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS live_ovelse BOOLEAN NOT NULL DEFAULT FALSE;
