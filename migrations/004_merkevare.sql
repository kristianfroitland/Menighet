-- Enkel merkevare-støtte per tenant: logo-URL og to fargeoverstyringer
-- (erstatter --grantre og --lampe CSS-variablene fra den delte paletten).
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS logo_url VARCHAR(500) NULL;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS farge_primaer VARCHAR(7) NULL;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS farge_aksent VARCHAR(7) NULL;
