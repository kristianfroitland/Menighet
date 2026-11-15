-- v1.90: når og av hvem vilkårene og databehandleravtalen ble godtatt.
--
-- Avtalen inngås elektronisk når prøveperioden startes: siden sier det, med lenker til vilkårene og
-- databehandleravtalen (src/juss.js#forAksept). Her står beviset: tidspunktet, hvilke versjoner som gjaldt,
-- og hvem som trykket. NULL = ikke godtatt i appen (organisasjoner laget for hånd i /master, alle fra før
-- 1.90, og prøveperioder startet før dokumentene var publisert).
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS vilkar_godtatt DATETIME NULL;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS vilkar_versjon VARCHAR(80) NULL;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS vilkar_godtatt_av VARCHAR(400) NULL;
