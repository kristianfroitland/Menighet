-- Møter får et ekte tittelfelt («Gudstjeneste», «Kveldsmøte», «Dåpssamling»).
-- Ved kalenderimport ble hendelsens navn tidligere lagt i notat-feltet
-- («Generell beskrivelse»), som egentlig er ment for praktisk info til de
-- som deltar. Det ga en tittel som gjemte seg som liten gråtekst nederst i
-- møtelisten, og en beskrivelse man ikke kunne bruke til det den var ment for.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS tittel VARCHAR(255) NULL AFTER tid;

-- Flytt titler som allerede er importert inn i notat-feltet over til tittel,
-- slik at møter som er hentet inn før denne endringen ser riktige ut med én
-- gang. Kun importerte møter røres — manuelt skrevne beskrivelser på egne
-- møter skal stå urørt.
UPDATE meetings
SET tittel = notat, notat = NULL
WHERE ekstern_nokkel IS NOT NULL AND tittel IS NULL AND notat IS NOT NULL AND notat <> '';
