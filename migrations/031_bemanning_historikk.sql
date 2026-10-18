-- Indeks for «hvor ofte og hvor nylig har denne personen stått oppført?».
--
-- tildelinger har fra før kun en unik nøkkel på (meeting_id, role_id, user_id)
-- og en fremmednøkkel-indeks på role_id — ingenting som hjelper et oppslag
-- som starter fra user_id. Auto-planleggingen slår opp historikken for hele
-- staben på én gang, og uten denne indeksen ville den full-skannet tabellen
-- hver gang noen ba om et forslag.
CREATE INDEX IF NOT EXISTS idx_tildelinger_bruker ON tildelinger (user_id);
