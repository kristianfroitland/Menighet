-- Antall besøkende per møte, i kategorier menigheten definerer selv.
--
-- To tabeller, ikke kolonner på `meetings`: kategoriene er per organisasjon
-- og kan endres over tid, og et fast sett kolonner ville låst alle til det
-- samme oppsettet. Samme resonnement som søndagsskolens egne kolonnenavn.

CREATE TABLE IF NOT EXISTS besok_kategorier (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    tenant_id   INT NOT NULL,
    navn        VARCHAR(80) NOT NULL,
    rekkefolge  INT NOT NULL DEFAULT 0,
    -- Arkivering framfor sletting: fjerner du «Digitalt» etter tre år, skal
    -- ikke tre år med tall forsvinne med den. Arkiverte kategorier vises ikke
    -- på nye møter, men gamle tall står igjen i historikk og eksport.
    arkivert    BOOLEAN NOT NULL DEFAULT FALSE,
    opprettet   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    INDEX (tenant_id, rekkefolge)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS besokstall (
    meeting_id     INT NOT NULL,
    kategori_id    INT NOT NULL,
    antall         INT NOT NULL,
    registrert_av  INT NULL,
    registrert     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (meeting_id, kategori_id),
    FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
    -- RESTRICT, ikke CASCADE: en kategori med registrerte tall skal ikke
    -- kunne slettes bort under føttene på historikken. UI-et arkiverer i
    -- stedet, og tillater ekte sletting kun når ingen tall henger på den.
    FOREIGN KEY (kategori_id) REFERENCES besok_kategorier(id) ON DELETE RESTRICT,
    FOREIGN KEY (registrert_av) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Alle eksisterende organisasjoner får et brukbart utgangspunkt, slik at
-- funksjonen virker med én gang uten at noen må sette den opp først.
INSERT INTO besok_kategorier (tenant_id, navn, rekkefolge)
SELECT t.id, 'Voksne', 0 FROM tenants t
WHERE NOT EXISTS (SELECT 1 FROM besok_kategorier b WHERE b.tenant_id = t.id);

INSERT INTO besok_kategorier (tenant_id, navn, rekkefolge)
SELECT t.id, 'Barn', 1 FROM tenants t
WHERE NOT EXISTS (SELECT 1 FROM besok_kategorier b WHERE b.tenant_id = t.id AND b.navn = 'Barn');
