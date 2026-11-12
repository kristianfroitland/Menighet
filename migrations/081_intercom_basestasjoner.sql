-- Intercom (v1.86): basestasjonens oppsett lagret på organisasjonen, med et navn. Før sto det bare i nettleseren
-- (localStorage), og var borte hvis PC-en ble byttet eller nettleseren tømt. `oppsett` er portene som JSON
-- (kanal, lydkort og kanal på kortet, terskel, forsterkning, volum, retninger), renset av repos/intercom.js#rensPorter
-- både ved lagring og lesing. Ett navn per organisasjon: lagrer du med et navn som finnes, erstattes det.
CREATE TABLE IF NOT EXISTS intercom_basestasjoner (
    id INT AUTO_INCREMENT PRIMARY KEY,
    tenant_id INT NOT NULL,
    navn VARCHAR(40) NOT NULL,
    oppsett TEXT NOT NULL,
    oppdatert TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_intercom_basestasjoner_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT uq_intercom_basestasjoner_navn UNIQUE (tenant_id, navn)
);
