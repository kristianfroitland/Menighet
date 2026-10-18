-- Mørk modus i hele appen (v1.55): hver persons eget valg av utseende.
-- NULL = automatisk (følger telefonens eller maskinens innstilling), ellers
-- 'lys' eller 'mork'. Settes fra profilmenyen (POST /min-konto/tema).
ALTER TABLE users ADD COLUMN IF NOT EXISTS tema VARCHAR(8) NULL;
