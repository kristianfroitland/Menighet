-- En av organisasjonens roller fjernet fra ett møte (v1.69), for eksempel Lys på et møte uten lys.
-- Rollen består for alle andre møter. Fravær = rollen gjelder, så ingenting endres for de som finnes.
CREATE TABLE IF NOT EXISTS mote_roller_av (
    meeting_id INT NOT NULL,
    role_id INT NOT NULL,
    opprettet TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (meeting_id, role_id),
    CONSTRAINT fk_mote_roller_av_mote FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
    CONSTRAINT fk_mote_roller_av_rolle FOREIGN KEY (role_id) REFERENCES staffing_roles(id) ON DELETE CASCADE
);
