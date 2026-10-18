-- Egen logo for mørk bakgrunn. En vanlig logo er som regel laget for lyst
-- underlag (mørk tekst, ofte med hvit bakgrunn bakt inn i filen) og blir
-- uleselig i live-visningens mørke modus. Uten dette feltet måtte kunden
-- velge mellom en logo som funker i appen ELLER en som funker på storskjerm.
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS logo_url_negativ VARCHAR(500) NULL;
