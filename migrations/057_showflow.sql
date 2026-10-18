-- Produktet heter Showflow (v1.57). Standard visningsnavn for nye organisasjoner
-- endres fra "Møteplanlegger", og eksisterende organisasjoner som fortsatt har det
-- gamle standardnavnet får det nye — samme mønster som 008. Organisasjoner som har
-- valgt et eget navn, røres ikke.
ALTER TABLE tenant_settings ALTER COLUMN site_navn SET DEFAULT 'Showflow';

UPDATE tenant_settings SET site_navn = 'Showflow' WHERE site_navn = 'Møteplanlegger';
