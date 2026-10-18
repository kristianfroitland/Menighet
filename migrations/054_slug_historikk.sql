-- Tidligere adresser (slug) for en organisasjon (v1.52). Master-admin kan nå
-- bytte adressen etter opprettelse; da skal gamle lenker fortsatt virke —
-- kalenderabonnementer (/t/<slug>/feed.ics?k=…), appen på hjemskjermen, lenker
-- i gamle varsler og e-poster. En forespørsel til en gammel adresse sendes videre
-- til den nye (se resolveTenant i src/middleware/tenant.js).
--
-- slug er PRIMÆRNØKKEL: en gammel adresse tilhører én organisasjon for alltid,
-- og kan heller ikke tas av en NY organisasjon (sjekkes i tenants.opprett) —
-- ellers ville de gamle lenkene plutselig ført til en annen menighets innlogging.
CREATE TABLE IF NOT EXISTS tenant_slug_historikk (
  slug        VARCHAR(64) NOT NULL PRIMARY KEY,
  tenant_id   INT NOT NULL,
  endret      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  KEY idx_tenant (tenant_id)
) ENGINE=InnoDB;
