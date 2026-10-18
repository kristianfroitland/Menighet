-- Estimert varighet per møteplan-punkt (minutter), til nedtelling i live-visningen.
ALTER TABLE kjoreplan_items ADD COLUMN IF NOT EXISTS varighet_min INT NULL AFTER type;

-- Tidspunktet det aktive punktet ble satt — nedtellingen i live-visningen
-- regnes fra dette tidspunktet + punktets varighet.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS aktivt_punkt_startet_at DATETIME NULL AFTER aktivt_punkt_id;
