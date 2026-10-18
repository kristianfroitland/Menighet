-- Skjult systembruker for master-admin, én per tenant den besøker — gir
-- master-admin en ekte users-rad (og dermed en ekte id) å knytte fravær,
-- private notater og live-token til, uten å dukke opp i Personer-lista
-- eller være valgbar i bemanningssøket.
ALTER TABLE users ADD COLUMN IF NOT EXISTS skjult BOOLEAN NOT NULL DEFAULT FALSE;
