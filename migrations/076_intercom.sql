-- Intercom (v1.81): kanalene en organisasjon snakker på. Selve lyden lagres aldri; den går gjennom serveren i
-- sanntid (src/intercom.js). Hvem som lytter og snakker på hva, står bare i minnet.
CREATE TABLE IF NOT EXISTS intercom_kanaler (
    id INT AUTO_INCREMENT PRIMARY KEY,
    tenant_id INT NOT NULL,
    navn VARCHAR(40) NOT NULL,
    rekkefolge INT NOT NULL DEFAULT 0,
    opprettet TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_intercom_kanaler_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    INDEX idx_intercom_kanaler_tenant (tenant_id, rekkefolge)
);
