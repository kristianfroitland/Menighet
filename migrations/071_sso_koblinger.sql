-- v1.72: SSO kjenner igjen folk på leverandørens faste id, ikke bare på e-posten.
--
-- Første innlogging med SSO finner raden på den bekreftede e-posten, som før, og kobler den til leverandørens
-- id (Google `sub`, Microsoft `tid:oid`). Etter det avgjør id-en: får en annen konto hos leverandøren den samme
-- e-posten senere, kommer den ikke inn på denne raden. Én kobling per leverandør per rad.
--
-- Navngitte nøkler (se scripts/migrate.js), og ekstern_id med binær sortering: id-ene er ikke tekst som skal
-- sammenlignes uten hensyn til store og små bokstaver.
CREATE TABLE IF NOT EXISTS user_sso_koblinger (
  user_id     INT NOT NULL,
  tenant_id   INT NOT NULL,
  leverandor  VARCHAR(16) NOT NULL,
  ekstern_id  VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  koblet      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, leverandor),
  UNIQUE KEY uniq_sso_ekstern (tenant_id, leverandor, ekstern_id),
  CONSTRAINT fk_sso_kobling_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_sso_kobling_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
