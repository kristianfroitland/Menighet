-- Teksten på siste linje under punktene (v1.71), i stedet for «Ferdig ca.»: for eksempel «Kirkekaffe».
-- For møtet og øvelsen hver for seg. NULL = standardteksten, så ingenting endres for møtene som finnes.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS slutt_tekst VARCHAR(80) NULL;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS ovelse_slutt_tekst VARCHAR(80) NULL;
