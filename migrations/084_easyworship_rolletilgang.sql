-- En bemanningsrolle kan gi tilgang til EasyWorship for møtet den er tildelt på.
ALTER TABLE staffing_roles ADD COLUMN IF NOT EXISTS kan_eksportere_easyworship BOOLEAN NOT NULL DEFAULT FALSE;
