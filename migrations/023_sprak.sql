-- Språkvalg per bruker. Ligger på brukeren, ikke på organisasjonen: et team
-- kan godt ha både norske og engelsktalende frivillige, og da skal hver enkelt
-- kunne velge selv. NULL = ikke valgt, appen bruker standardspråket.
ALTER TABLE users ADD COLUMN IF NOT EXISTS sprak VARCHAR(5) NULL;
ALTER TABLE master_admins ADD COLUMN IF NOT EXISTS sprak VARCHAR(5) NULL;
