-- Push-varsler til telefonen.
--
-- Bjella i appen krever at man ÅPNER appen for å se at noe har skjedd. Et
-- avbud søndag morgen, eller «noen trenger avløser», når ikke fram før det er
-- for sent. Dette er den delen som faktisk banker på.
--
-- Én rad per ENHET, ikke per bruker: samme person har gjerne både telefon og
-- nettbrett, og begge skal få varselet. `endpoint` er nettleserens egen
-- adresse hos push-tjenesten (Apple, Google, Mozilla) og er unik per enhet og
-- installasjon — den er derfor nøkkelen, ikke bruker-id.
--
-- Abonnementer dør av seg selv: avinstallerer noen appen eller nullstiller
-- nettleseren, svarer tjenesten 404/410 ved neste utsending, og raden slettes
-- (se src/push.js). Derfor trengs ingen opprydningsjobb.
CREATE TABLE IF NOT EXISTS push_abonnementer (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  user_id     INT NOT NULL,
  endpoint    VARCHAR(500) NOT NULL,
  -- Nøklene nettleseren gir oss for å kryptere innholdet. Uten dem kan vi
  -- bare sende et tomt «noe skjedde»-signal.
  p256dh      VARCHAR(255) NOT NULL,
  auth        VARCHAR(255) NOT NULL,
  -- Til feilsøking når én bestemt telefon ikke får varsler.
  enhet       VARCHAR(120) NULL,
  opprettet   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sist_brukt  DATETIME NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_endpoint (endpoint)
) ENGINE=InnoDB;

CREATE INDEX IF NOT EXISTS idx_push_bruker ON push_abonnementer (user_id);
