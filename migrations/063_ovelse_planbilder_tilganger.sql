-- Øvelse før møtet (v1.67): egen starttid og egne punkter i samme møte. Uten klokkeslett er
-- det ingen øvelse. Datoen er med fordi øvelsen ofte er dagen før.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS ovelse_dato DATE NULL;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS ovelse_tid TIME NULL;
ALTER TABLE kjoreplan_items ADD COLUMN IF NOT EXISTS er_ovelse BOOLEAN NOT NULL DEFAULT FALSE;

-- Toppbilde og logo på planene (v1.67): filnavn i uploads/<organisasjon>/planbilder/. For hele
-- organisasjonen, eller for ett møte, som da går foran.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS plan_toppbilde VARCHAR(64) NULL;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS plan_logo VARCHAR(64) NULL;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS plan_toppbilde VARCHAR(64) NULL;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS plan_logo VARCHAR(64) NULL;

-- Flere tilganger på samme person (v1.67). `rolle` er fortsatt den sterkeste og det alle
-- tilgangssjekker leser; her står de svakere personen også er krysset av for. Se tilganger.js.
ALTER TABLE users ADD COLUMN IF NOT EXISTS ekstra_tilganger SET('ansatt','moteleder','sondagsskoleleder') NOT NULL DEFAULT '';
