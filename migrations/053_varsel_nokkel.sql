-- Varsler på mottakerens språk (v1.49). Før ble teksten lagret som ferdig norsk
-- setning da varselet ble laget. Nå lagres en tekstnøkkel og verdiene (rolle,
-- møte, navn …), og setningen lages når varselet vises — på språket til den som
-- leser. Se src/varseltekst.js.
--
-- `tekst` beholdes: gamle varsler har bare den, og den fylles fortsatt (på norsk)
-- for nye, som reserve og for sammenligningen i finnesNylig().
ALTER TABLE varsler ADD COLUMN IF NOT EXISTS nokkel VARCHAR(64) NULL;
ALTER TABLE varsler ADD COLUMN IF NOT EXISTS verdier TEXT NULL;
