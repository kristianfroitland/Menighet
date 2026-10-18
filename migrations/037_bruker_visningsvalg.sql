-- Den enkeltes egne visningsvalg, som et lag OPPÅ organisasjonens.
--
-- Migrering 036 ga admin brytere for hele organisasjonen. Det løser «vi
-- bruker ikke dette i det hele tatt», men ikke «jeg vil ikke ha det på MIN
-- skjerm»: vokalisten trenger ikke tegneverktøyene, teknikeren trenger ikke
-- akkordarkene.
--
-- Modellen er bevisst enveis: admin bestemmer hva som er TILGJENGELIG, den
-- enkelte kan bare skjule mer for seg selv — aldri slå på igjen noe
-- organisasjonen har skrudd av. Ellers ville en admin som skrur av noe
-- oppdaget at det fortsatt dukket opp hos folk.
--
-- Én rad = «denne brukeren har skjult dette». Fravær av rad = vis, altså
-- samme standard som organisasjonen. Det slipper unna NULL-semantikken en
-- speiling av de åtte kolonnene ville krevd.
CREATE TABLE IF NOT EXISTS bruker_visningsvalg (
  user_id  INT NOT NULL,
  nokkel   VARCHAR(40) NOT NULL,
  PRIMARY KEY (user_id, nokkel),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
