-- Kjøreplanen som utkast (v1.82): skjult for vanlige brukere til noen trykker «Publiser». Admin, ansatt og møteleder ser
-- den hele tiden. Møtene som finnes, er publisert (DEFAULT TRUE), så ingen ser noe forsvinne.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS plan_publisert BOOLEAN NOT NULL DEFAULT TRUE;
-- Menighetens valg (Oppsett): starter en ny kjøreplan som utkast? Av som standard, så andre menigheter merker ingenting.
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS nye_planer_utkast BOOLEAN NOT NULL DEFAULT FALSE;
