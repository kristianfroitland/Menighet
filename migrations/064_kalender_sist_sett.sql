-- Hva kalenderen sa sist, for importerte møter (v1.69). Synken skrev over møtets klokkeslett og tittel
-- hver gang de var ulike kalenderens, også når noen hadde endret dem her med vilje. Nå endres et felt bare
-- når kalenderens EGEN verdi er endret siden sist. NULL = ikke sett ennå: den første synken etter dette
-- bare husker verdiene og rører ikke møtet, siden en forskjell der kan være en endring gjort for hånd.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS kalender_dato DATE NULL;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS kalender_tid TIME NULL;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS kalender_tittel VARCHAR(255) NULL;
