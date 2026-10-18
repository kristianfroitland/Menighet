-- Beskyttelse mot passordgjetting (brute force). Telleren lagres i databasen,
-- ikke i minnet, slik at en angriper ikke kan nullstille den ved å vente på
-- (eller framprovosere) en omstart av appen.
--
-- To nivåer: noen få feil gir en kort, automatisk utestengelse; fortsetter
-- forsøkene, deaktiveres kontoen helt og må låses opp av en admin.
ALTER TABLE users ADD COLUMN IF NOT EXISTS feilede_innlogginger INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS laast_ute_til DATETIME NULL;

-- Samme beskyttelse for master-admin — den kontoen er den mest verdifulle i
-- hele installasjonen, så den skal ikke være svakere beskyttet enn kundenes.
ALTER TABLE master_admins ADD COLUMN IF NOT EXISTS feilede_innlogginger INT NOT NULL DEFAULT 0;
ALTER TABLE master_admins ADD COLUMN IF NOT EXISTS laast_ute_til DATETIME NULL;
