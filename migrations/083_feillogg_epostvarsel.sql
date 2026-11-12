-- Telleren før siste åpning av feilen. NULL betyr at den ikke venter på varsel,
-- også for feil som lå i loggen før denne migreringen.
ALTER TABLE feillogg ADD COLUMN IF NOT EXISTS varsel_fra_antall INT NULL;
