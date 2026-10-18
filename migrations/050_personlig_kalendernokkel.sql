-- Personlige kalenderlenker (v1.44). Før dette delte hele organisasjonen ÉN
-- nøkkel (tenant_settings.feed_nokkel), og den personlige lenken var bare den
-- nøkkelen pluss `person=<id>` — hvem som helst med én lenke kunne bytte id-en
-- og se andres vakter, eller fjerne den og få ut ALLE møtene med navn, roller
-- og kjøreplan. Og ingen enkeltlenke kunne trekkes tilbake.
--
-- Nå: egen, tilfeldig nøkkel per person. Den gir BARE den personens egne
-- møter, kan byttes av personen selv («Lag ny lenke»), og slutter å virke når
-- kontoen deaktiveres eller slettes. Lages første gang den trengs
-- (src/repos/users.js#hentEllerLagKalenderNokkel), så ingen tilbakefylling her.
ALTER TABLE users ADD COLUMN IF NOT EXISTS kalender_nokkel VARCHAR(64) NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_kalender_nokkel ON users (kalender_nokkel);
