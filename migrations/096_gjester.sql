-- Gjester (v1.109, src/routes/gjester.js, src/gjestelenke.js).
--
-- En gjest er en person uten konto: en rad i `users` med status 'gjest' og uten e-post. Den kan settes på bemanningen og
-- huskes under Personer, der den kan inviteres senere (da får raden e-post og blir 'invited' med samme id). Alt som krever
-- status = 'active' (innlogging, kalender, varsler, API-nøkler, design, intercom), holder gjestene ute av seg selv.
--
-- Kolonnene endres med sorteringen de HAR (slått opp, ikke skrevet inn): produksjonens `users` er utf8mb4_general_ci
-- (dumpet fra aaPanel), mens en ny tabell i den databasen får utf8mb4_uca1400_ai_ci. En MODIFY uten sortering ville tatt
-- tabellens standard, og den kan være en annen enn kolonnens.
SET @sortering := (SELECT COLLATION_NAME FROM information_schema.COLUMNS
                    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'status');
SET @tegnsett := (SELECT CHARACTER_SET_NAME FROM information_schema.COLUMNS
                   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'status');
SET @endre := CONCAT("ALTER TABLE users MODIFY COLUMN status ENUM('invited','active','disabled','gjest') CHARACTER SET ",
                     @tegnsett, ' COLLATE ', @sortering, " NOT NULL DEFAULT 'invited'");
PREPARE endre_status FROM @endre;
EXECUTE endre_status;
DEALLOCATE PREPARE endre_status;

SET @sortering := (SELECT COLLATION_NAME FROM information_schema.COLUMNS
                    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'epost');
SET @tegnsett := (SELECT CHARACTER_SET_NAME FROM information_schema.COLUMNS
                   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'epost');
SET @endre := CONCAT('ALTER TABLE users MODIFY COLUMN epost VARCHAR(255) CHARACTER SET ', @tegnsett, ' COLLATE ', @sortering, ' NULL');
PREPARE endre_epost FROM @endre;
EXECUTE endre_epost;
DEALLOCATE PREPARE endre_epost;

-- Bare en gjest er uten e-post, og en gjest har aldri e-post. `uniq_tenant_epost` slipper flere NULL gjennom.
ALTER TABLE users ADD CONSTRAINT IF NOT EXISTS chk_users_gjest_epost CHECK ((status = 'gjest') = (epost IS NULL));

-- Lenken til gjestene (én per møte, «Del med gjester»). Klartekst, som kalenderlenkene: den må kunne vises og kopieres
-- igjen. NULL = ingen lenke. Bytte = ny nøkkel (den gamle slutter å virke), slå av = NULL.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS gjest_nokkel VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_meetings_gjest_nokkel ON meetings (gjest_nokkel);
