-- Navn på et lydspor: «Klikk», «Bass», «Full mix», «Kun vokal».
--
-- Uten dette het alle sporene bare det filen tilfeldigvis het da noen lastet
-- den opp. Med flere spor per sang (klikkespor pluss stems) må man kunne se
-- hvilket som er hvilket for å kunne skru dem av og på hver for seg.
--
-- Gjelder alle vedlegg, ikke bare lyd — men brukes foreløpig kun for lyd,
-- der det er flere av samme slag å skille mellom.
ALTER TABLE kjoreplan_vedlegg ADD COLUMN IF NOT EXISTS etikett VARCHAR(60) NULL AFTER type;
