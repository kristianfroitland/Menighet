-- v1.98: skrive-API-et (src/routes/apiSkriv.js). To nye omfang på organisasjonens nøkler:
--   moter-skriv   lage og endre møter, sette bemanning og endre kjøreplanens punkter
--   sanger-skriv  legge inn og endre sanger i sangbiblioteket, også teksten
-- Et skriveomfang gir ikke lesing: en nøkkel som skal begge deler, har begge omfangene.
-- MODIFY med den samme lista pluss de nye er trygt å kjøre flere ganger, og rører ikke verdiene som står.
ALTER TABLE api_nokler
  MODIFY omfang SET('moter', 'personer', 'sanger', 'moter-skriv', 'sanger-skriv') NOT NULL DEFAULT '';
