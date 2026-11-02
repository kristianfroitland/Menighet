-- Innboksen hos MSP-admin (v1.70): henvendelser fra kontaktskjemaet og feilmeldinger fra kundene, som samtaler.
-- En kontakthenvendelse har ingen organisasjon. Kunden svarer gjennom en hemmelig lenke (token) i e-posten.
-- En feilmelding hører til personen som skrev den, og følger organisasjonen ved sletting.
CREATE TABLE IF NOT EXISTS henvendelser (
    id INT AUTO_INCREMENT PRIMARY KEY,
    type ENUM('kontakt', 'feil') NOT NULL,
    status ENUM('apen', 'lukket') NOT NULL DEFAULT 'apen',
    ulest BOOLEAN NOT NULL DEFAULT TRUE,
    navn VARCHAR(120) NOT NULL,
    epost VARCHAR(254) NOT NULL,
    sprak VARCHAR(8) NOT NULL DEFAULT 'en',
    token CHAR(64) NULL,
    kirke VARCHAR(160) NULL,
    telefon VARCHAR(60) NULL,
    storrelse VARCHAR(40) NULL,
    tenant_id INT NULL,
    user_id INT NULL,
    rolle VARCHAR(40) NULL,
    side VARCHAR(500) NULL,
    nettleser VARCHAR(300) NULL,
    versjon VARCHAR(20) NULL,
    sist_melding TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    opprettet TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_henvendelser_token UNIQUE (token),
    CONSTRAINT fk_henvendelser_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_henvendelser_bruker FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
    INDEX idx_henvendelser_liste (status, sist_melding),
    INDEX idx_henvendelser_person (tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS henvendelse_meldinger (
    id INT AUTO_INCREMENT PRIMARY KEY,
    henvendelse_id INT NOT NULL,
    fra ENUM('kunde', 'msp') NOT NULL,
    tekst TEXT NOT NULL,
    epost_status ENUM('sendt', 'feilet') NULL,
    opprettet TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_henvendelse_meldinger FOREIGN KEY (henvendelse_id) REFERENCES henvendelser(id) ON DELETE CASCADE
);
