-- Hvilke bemanningsroller et kjøreplanpunkt angår ("cues").
--
-- Fram til nå har live-visningen sendt HELE kjøreplanen til alle: lydteknikeren
-- ser bønnen, ProPresenter-operatøren ser lydsjekken, og alle må lete etter
-- sine egne punkter i en lang liste. Med denne koblingen kan hver enkelt slå
-- på «vis kun mine punkter».
--
-- Mange-til-mange med vilje: et punkt involverer ofte flere roller samtidig
-- (en sang trenger både lyd og tekst på skjerm).
--
-- Et punkt UTEN rader her angår alle. Det er det viktige standardvalget: en
-- menighet som aldri merker punktene sine, skal oppleve at alt fungerer som
-- før i stedet for at «vis kun mine» plutselig gir en tom skjerm.
CREATE TABLE IF NOT EXISTS kjoreplan_item_roller (
  kjoreplan_item_id INT NOT NULL,
  role_id           INT NOT NULL,
  PRIMARY KEY (kjoreplan_item_id, role_id),
  FOREIGN KEY (kjoreplan_item_id) REFERENCES kjoreplan_items(id) ON DELETE CASCADE,
  FOREIGN KEY (role_id) REFERENCES staffing_roles(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE INDEX IF NOT EXISTS idx_punktroller_rolle ON kjoreplan_item_roller (role_id);

-- Malpunkter husker også rollemerkingen, slik at en gjenbrukt kjøreplan ikke
-- må merkes på nytt hver gang.
CREATE TABLE IF NOT EXISTS kjoreplan_mal_item_roller (
  mal_item_id INT NOT NULL,
  role_id     INT NOT NULL,
  PRIMARY KEY (mal_item_id, role_id),
  FOREIGN KEY (mal_item_id) REFERENCES kjoreplan_mal_items(id) ON DELETE CASCADE,
  FOREIGN KEY (role_id) REFERENCES staffing_roles(id) ON DELETE CASCADE
) ENGINE=InnoDB;
