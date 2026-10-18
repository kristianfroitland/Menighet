-- Retter fremmednøkkelen fra 046.
--
-- `besokstall.kategori_id` sto som ON DELETE RESTRICT, som skulle hindre at
-- noen slettet en kategori og tok historikken med seg. Men den sperret også
-- noe viktigere: å slette en HEL ORGANISASJON. Sletter man en tenant, cascader
-- kategoriene bort, mens besokstall-radene fortsatt peker på dem — og RESTRICT
-- avviser hele slettingen. Master-admin kunne altså ikke fjerne en kunde som
-- hadde registrert ett eneste besøkstall.
--
-- Vernet av historikken hører hjemme i koden, ikke i skjemaet: slettKategori()
-- i repos/besokstall.js arkiverer i stedet for å slette når kategorien er i
-- bruk, og det er dekket av en automatisk test.
--
-- Navnet på den gamle fremmednøkkelen SLÅS OPP, det skrives ikke inn: 046 ga den
-- ikke noe navn, og da velger databasen selv — «2» i MariaDB 12, men
-- «besokstall_ibfk_2» i eldre versjoner. Første versjon av denne filen brukte «2»
-- og feilet i produksjon (v1.55.1). Oppslaget går på kolonnen, så filen tåler
-- også å kjøres på nytt etter at den nye nøkkelen er lagt inn.
SET @fk_navn := (
    SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'besokstall'
      AND COLUMN_NAME = 'kategori_id' AND REFERENCED_TABLE_NAME = 'besok_kategorier'
    LIMIT 1
);
SET @fjern := IF(@fk_navn IS NULL, 'DO 0',
    CONCAT('ALTER TABLE besokstall DROP FOREIGN KEY `', REPLACE(@fk_navn, '`', '``'), '`'));
PREPARE fjern_fk FROM @fjern;
EXECUTE fjern_fk;
DEALLOCATE PREPARE fjern_fk;

ALTER TABLE besokstall
    ADD CONSTRAINT fk_besokstall_kategori FOREIGN KEY (kategori_id)
    REFERENCES besok_kategorier(id) ON DELETE CASCADE;
