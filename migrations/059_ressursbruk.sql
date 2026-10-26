-- Ressursbruk per organisasjon (v1.60, veikartets Fase 5 trinn 4): grunnlaget for å
-- ta betalt etter lagring og samtidig bruk, vist for master-admin på /master/ressursbruk.
--
-- ressursbruk_dag: høyeste antall som var koblet til i sanntid samtidig (live-visning,
-- notestativ, styring og chat over WebSocket), per organisasjon og dag (norsk tid).
-- Skrives av src/samtidig.js hvert minutt, med GREATEST så en dag aldri går ned.
--
-- ressursbruk_lagring: siste opptelling av uploads/<organisasjon>/ (src/lagring.js).
CREATE TABLE IF NOT EXISTS ressursbruk_dag (
  tenant_id       INT NOT NULL,
  dato            DATE NOT NULL,
  maks_samtidige  INT NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, dato),
  CONSTRAINT fk_ressursbruk_dag_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ressursbruk_lagring (
  tenant_id  INT NOT NULL PRIMARY KEY,
  bytes      BIGINT NOT NULL DEFAULT 0,
  filer      INT NOT NULL DEFAULT 0,
  malt_tid   DATETIME NOT NULL,
  CONSTRAINT fk_ressursbruk_lagring_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);
