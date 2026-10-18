-- To nye tilgangsnivåer mellom "admin" og "member":
--   ansatt     — alt en admin kan, UNNTATT SSO og Merkevare
--   moteleder  — kun møteinnhold: program (kjøreplan) og bemanning på møter,
--                ikke roller/personer/SSO/merkevare, ikke opprette/slette møter
ALTER TABLE users MODIFY COLUMN rolle ENUM('admin','ansatt','moteleder','member') NOT NULL DEFAULT 'member';
