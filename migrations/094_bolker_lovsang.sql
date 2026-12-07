-- v1.104: bolker i kjøreplanen og tilgangen Lovsang (src/bolker.js).
--
-- En bolk er et punkt med type 'bolk' (for eksempel «Lovsang, 15 min»); punktene inni har `forelder_id`. Bare ett nivå,
-- og punktene i en bolk står alltid rett etter den i `rekkefolge` (meetingsRepo holder regelen ved like). Slettes bolken,
-- slettes punktene inni. `lovsang_fyller`: den som har tilgangen Lovsang, får fylle bolken (bare på en bolk).
-- Det samme i malene, så en mal kan ha bolker.

ALTER TABLE kjoreplan_items MODIFY COLUMN type ENUM('sang','tale','bonn','nadverd','pause','annonsering','annet','bolk') NOT NULL;
ALTER TABLE kjoreplan_items ADD COLUMN IF NOT EXISTS forelder_id INT NULL;
ALTER TABLE kjoreplan_items ADD COLUMN IF NOT EXISTS lovsang_fyller BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE kjoreplan_items ADD INDEX IF NOT EXISTS idx_kjoreplan_forelder (forelder_id);
ALTER TABLE kjoreplan_items ADD CONSTRAINT fk_kjoreplan_forelder FOREIGN KEY IF NOT EXISTS (forelder_id)
  REFERENCES kjoreplan_items(id) ON DELETE CASCADE;

ALTER TABLE kjoreplan_mal_items MODIFY COLUMN type ENUM('sang','tale','bonn','nadverd','pause','annonsering','annet','bolk') NOT NULL DEFAULT 'annet';
ALTER TABLE kjoreplan_mal_items ADD COLUMN IF NOT EXISTS forelder_id INT NULL;
ALTER TABLE kjoreplan_mal_items ADD COLUMN IF NOT EXISTS lovsang_fyller BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE kjoreplan_mal_items ADD INDEX IF NOT EXISTS idx_mal_forelder (forelder_id);
ALTER TABLE kjoreplan_mal_items ADD CONSTRAINT fk_mal_forelder FOREIGN KEY IF NOT EXISTS (forelder_id)
  REFERENCES kjoreplan_mal_items(id) ON DELETE CASCADE;

-- Lovsang ligger utenfor kjeden av tilganger (src/tilganger.js): den gir noe de sterkere ikke har, bare på bolker og sanger.
ALTER TABLE users MODIFY COLUMN ekstra_tilganger SET('ansatt','moteleder','sondagsskoleleder','lovsang') NOT NULL DEFAULT '';
