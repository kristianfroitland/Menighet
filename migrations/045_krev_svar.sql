-- Om menigheten i det hele tatt bruker ja/nei-svar på bemanning.
--
-- Standard TRUE = dagens oppførsel, så ingen eksisterende menighet merker
-- noe. Små menigheter som ikke har kapasitet til å jage svar kan slå det av;
-- da opprettes nye tildelinger direkte som 'bekreftet' og hele svar-delen av
-- grensesnittet forsvinner.
ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS krev_svar BOOLEAN NOT NULL DEFAULT TRUE;
