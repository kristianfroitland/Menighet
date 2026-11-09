-- Fase 6 B (v1.84): det den frivillige merker.
-- Musikerrolle: notestativet er hovedknappen på møtesiden og på «I dag»-kortet for dem som står i en slik rolle.
ALTER TABLE staffing_roles ADD COLUMN IF NOT EXISTS er_musikerrolle BOOLEAN NOT NULL DEFAULT FALSE;
-- Når kalenderen til personen sist hentet den personlige feeden. Før det står kalenderkortet øverst på forsiden.
ALTER TABLE users ADD COLUMN IF NOT EXISTS kalender_hentet DATETIME NULL;
