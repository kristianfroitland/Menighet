-- Retter opp en skjemadrift mellom gamle og nye installasjoner.
--
-- Bakgrunn: `idx_meetings_ekstern` skal dekke (tenant_id, ekstern_nokkel), og
-- gjør det på en frisk installasjon. Men på installasjoner som kjørte
-- migrering 016 i en TIDLIGERE utgave — der indeksen bare dekket tenant_id —
-- ble den aldri rettet, fordi 016 senere ble endret. Migreringer spores på
-- FILNAVN, så en endring i en allerede kjørt fil er en stille no-op.
-- (Dette er nøyaktig fallgruven som står beskrevet i CLAUDE.md.)
--
-- Funnet ved å kjøre alle migreringene mot en tom database og sammenligne
-- resultatet med en base som hadde vokst gradvis. Kun ytelse er berørt —
-- kalenderimportens oppslag ga fortsatt riktige svar, men leste flere rader
-- enn nødvendig innenfor hver organisasjon.
--
-- Drop + create framfor et betinget oppsett: begge utfall ender i nøyaktig
-- samme indeks, og det er trygt å kjøre om igjen.
DROP INDEX IF EXISTS idx_meetings_ekstern ON meetings;
CREATE INDEX idx_meetings_ekstern ON meetings (tenant_id, ekstern_nokkel);
