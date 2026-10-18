-- Demoer (v1.58): en organisasjon med demo_utloper er en sandkasse laget fra /demo på
-- salgssiden. Timesjobben sletter den når tiden er ute (src/demo.js#ryddUtlopte), og
-- slettingen har `demo_utloper IS NOT NULL` i selve spørringen, så en ekte
-- organisasjon (NULL — alle eksisterende) kan aldri treffes.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS demo_utloper DATETIME NULL;
CREATE INDEX IF NOT EXISTS idx_tenants_demo_utloper ON tenants (demo_utloper);
