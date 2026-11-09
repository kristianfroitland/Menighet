-- Intercom (v1.81): gruppen «Basestasjoner». Den som er med, kan sette opp basestasjonen (en PC med lydkort mot et kablet
-- intercomanlegg). Admin kan det alltid. Krysses av på personen av admin, og leses fra databasen ved hver forespørsel.
ALTER TABLE users ADD COLUMN IF NOT EXISTS intercom_base BOOLEAN NOT NULL DEFAULT FALSE;
