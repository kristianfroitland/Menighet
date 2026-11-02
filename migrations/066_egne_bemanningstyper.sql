-- Egne bemanningstyper på ett møte (v1.69): for eksempel en kameraoperatør bare på én konsert.
-- Vanlige rader i staffing_roles, så svar, varsler, kalender, bytte og påminnelser virker av seg selv.
-- NULL = organisasjonens rolle, som før. Slettes møtet, følger typen med.
ALTER TABLE staffing_roles ADD COLUMN IF NOT EXISTS meeting_id INT NULL;
ALTER TABLE staffing_roles ADD CONSTRAINT fk_staffing_roles_mote FOREIGN KEY IF NOT EXISTS (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE;
