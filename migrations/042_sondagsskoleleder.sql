-- Egen tilgangsrolle for den som har ansvaret for barneopplegget.
--
-- Uten denne måtte søndagsskolelederen enten få 'moteleder' (og dermed kunne
-- redigere hele hovedmøtet) eller ingenting. Nå kan de bemanne søndagsskolen
-- og fylle ut tema og mat, uten å røre resten.
--
-- Rekkefølgen i ENUM-en har ingen betydning for logikken — tilgangen avgjøres
-- av eksplisitte lister i middleware/tenant.js, ikke av rangering.
ALTER TABLE users
  MODIFY COLUMN rolle ENUM('admin','ansatt','moteleder','sondagsskoleleder','member')
  NOT NULL DEFAULT 'member';
