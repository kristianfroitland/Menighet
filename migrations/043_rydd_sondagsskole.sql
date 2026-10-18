-- Fjerner en kolonne som aldri ble tatt i bruk.
--
-- `sondagsskole_aktivert` var tenkt som en av/på-bryter, men siden
-- søndagsskolesiden uansett bare vises når menigheten faktisk HAR roller merket
-- som søndagsskole, ble bryteren en ekstra ting å huske å skru på — og en
-- kilde til «hvorfor vises den ikke?».
--
-- Kolonnen har aldri vært lest av noe annet enn tenants-repoet, og aldri
-- skrevet til, så ingen data går tapt.
ALTER TABLE tenant_settings DROP COLUMN IF EXISTS sondagsskole_aktivert;
