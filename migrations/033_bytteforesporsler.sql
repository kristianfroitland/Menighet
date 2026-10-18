-- Bytteforespørsler: «jeg kan ikke denne søndagen — kan noen overta?»
--
-- I dag ender et avbud med at admin må finne en erstatter manuelt. Her kan
-- den frivillige selv legge vakten ut, og andre som har rollen kan ta den.
--
-- `status` er nøkkelen til at to personer ikke kan ta samme vakt: overtakelse
-- skjer med én UPDATE som krever at raden fortsatt står som 'apen', og taper
-- man kappløpet treffer man null rader i stedet for å overskrive noen andres
-- overtakelse. Se bytteforesporsler.taOver().
--
-- Ingen unik nøkkel på (meeting, role, fra_user): trekker man en forespørsel
-- skal man kunne be om bytte igjen senere. At det bare finnes ÉN åpen om
-- gangen håndheves i koden, siden MySQL ikke har delvise indekser.
CREATE TABLE IF NOT EXISTS bytteforesporsler (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id       INT NOT NULL,
  meeting_id      INT NOT NULL,
  role_id         INT NOT NULL,
  fra_user_id     INT NOT NULL,
  til_user_id     INT NULL,
  status          ENUM('apen','tatt','trukket') NOT NULL DEFAULT 'apen',
  begrunnelse     VARCHAR(500) NULL,
  opprettet       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lost_tidspunkt  DATETIME NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
  FOREIGN KEY (role_id) REFERENCES staffing_roles(id) ON DELETE CASCADE,
  FOREIGN KEY (fra_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (til_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Oppslaget «hvilke åpne forespørsler finnes for denne organisasjonen?» er
-- det som kjøres oftest — det skjer på hver møteside.
CREATE INDEX IF NOT EXISTS idx_bytte_apen ON bytteforesporsler (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_bytte_mote ON bytteforesporsler (meeting_id, status);
