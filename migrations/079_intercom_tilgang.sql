-- Intercom (v1.83): tilgang per kanal, og hvem som er lagt til (og får varsel når det er aktivitet på kanalen).
-- tilgang = 'alle': alle innloggede kan bruke kanalen (som før); 'medlemmer': bare de som er lagt til (admin alltid).
ALTER TABLE intercom_kanaler ADD COLUMN IF NOT EXISTS tilgang ENUM('alle', 'medlemmer') NOT NULL DEFAULT 'alle';

-- De som er lagt til i en kanal. `varsle`: personens eget valg om varsel ved aktivitet (på som standard).
CREATE TABLE IF NOT EXISTS intercom_medlemmer (
    kanal_id INT NOT NULL,
    user_id INT NOT NULL,
    varsle BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (kanal_id, user_id),
    CONSTRAINT fk_intercom_medlemmer_kanal FOREIGN KEY (kanal_id) REFERENCES intercom_kanaler(id) ON DELETE CASCADE,
    CONSTRAINT fk_intercom_medlemmer_bruker FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_intercom_medlemmer_bruker (user_id)
);
