-- Personlige nøkler for Stream Deck / Bitfocus Companion (v1.77). Bare en hash lagres: nøkkelen vises én gang når den
-- lages. Nøkkelen hører til raden i én organisasjon og gir det personen selv kan i styringen (admin, ansatt, møteleder).
ALTER TABLE users ADD COLUMN IF NOT EXISTS api_nokkel_hash CHAR(64) NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS api_nokkel_laget DATETIME NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS api_nokkel_brukt DATETIME NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_users_api_nokkel ON users (api_nokkel_hash);
