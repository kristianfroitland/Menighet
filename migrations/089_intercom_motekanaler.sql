-- v1.93: intercomkanaler på ett møte (src/repos/intercom.js#opprettMoteKanal, satt opp på møtets redigeringsside).
--
-- NULL = en fast kanal (Innstillinger → Intercom-kanaler), som før. En kanal med et møte finnes bare for det møtet: den er
-- med i intercomen på møtedagen og øvelsesdagen, for dem som står på møtet (i rollene kanalen har, eller alle uten roller).
-- Slettes møtet, følger kanalen med, og med den rollene og basestasjonens valg av den.
ALTER TABLE intercom_kanaler ADD COLUMN IF NOT EXISTS meeting_id INT NULL;
ALTER TABLE intercom_kanaler ADD CONSTRAINT fk_intercom_kanaler_mote FOREIGN KEY IF NOT EXISTS (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE;
