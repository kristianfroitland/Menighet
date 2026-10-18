-- Rekkefølge på sider i et flersides notark (flere 'node'-vedlegg på samme
-- punkt, typisk ett bilde per fotograferte side). Standard 0 = original
-- opplastingsrekkefølge; satt eksplisitt når noen drar-og-slipper for å
-- omrokkere.
ALTER TABLE kjoreplan_vedlegg ADD COLUMN IF NOT EXISTS rekkefolge INT NOT NULL DEFAULT 0 AFTER type;
