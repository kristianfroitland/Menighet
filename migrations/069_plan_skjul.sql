-- Hva som skjules under toppbildet i PDF-en og på programsiden (v1.71): navnet, møtets tittel, dato og klokkeslett,
-- som ofte står i selve bildet. På møtet betyr NULL at det følger valget under Merkevare, og '' at det er valgt å vise alt.
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS plan_skjul SET('navn', 'tittel', 'dato') NULL;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS plan_skjul SET('navn', 'tittel', 'dato') NULL;
