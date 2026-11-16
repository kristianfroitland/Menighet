-- v1.92: tilgang til en intercomkanal med roller (src/repos/intercom.js#hentRolletilgang).
--
-- En kanal med «bare de som er lagt til» kan også ha bemanningsroller. Da får alle som har rollen som vanlig rolle, eller
-- står i den på et møte i dag (og ikke har takket nei), bruke kanalen. Rollen slettes, eller kanalen: raden følger med.
CREATE TABLE IF NOT EXISTS intercom_kanal_roller (
  kanal_id INT NOT NULL,
  role_id  INT NOT NULL,
  PRIMARY KEY (kanal_id, role_id),
  CONSTRAINT fk_intercom_kanal_roller_kanal FOREIGN KEY (kanal_id) REFERENCES intercom_kanaler(id) ON DELETE CASCADE,
  CONSTRAINT fk_intercom_kanal_roller_rolle FOREIGN KEY (role_id) REFERENCES staffing_roles(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
