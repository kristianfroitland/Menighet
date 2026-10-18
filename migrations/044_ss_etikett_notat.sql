-- Etikett også for notat-kolonnen fra regnearket.
ALTER TABLE tenant_settings
  ADD COLUMN IF NOT EXISTS ss_etikett_notat VARCHAR(80) NOT NULL DEFAULT 'Notat';
