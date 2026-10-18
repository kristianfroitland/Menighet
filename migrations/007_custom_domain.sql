-- Egendomene per tenant (f.eks. "betesda-eiken.no") — når satt, kan
-- organisasjonen nås direkte på det domenet uten /t/<slug>/-prefiks.
-- Krever at kunden selv peker DNS-en sin mot serveren, og at det finnes et
-- gyldig SSL-sertifikat for domenet i reverse-proxyen (utenfor appens ansvar).
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS custom_domain VARCHAR(255) NULL UNIQUE;
