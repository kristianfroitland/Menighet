-- All e-post har gått gjennom smtp2go siden 1.65. Migrering 062
-- overførte påminnelsesvalgene før det gamle SMTP-oppsettet ble overflødig.
DROP TABLE IF EXISTS tenant_smtp_config;
