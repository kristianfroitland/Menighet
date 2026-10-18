-- Standard visningsnavn for nye organisasjoner endret fra "Teknikeransvar"
-- til "Møteplanlegger". Oppdaterer også eksisterende organisasjoner som
-- fortsatt har det gamle standardnavnet (dvs. IKKE egne som allerede har
-- valgt et eget navn — de røres ikke).
ALTER TABLE tenant_settings ALTER COLUMN site_navn SET DEFAULT 'Møteplanlegger';

UPDATE tenant_settings SET site_navn = 'Møteplanlegger' WHERE site_navn = 'Teknikeransvar';
