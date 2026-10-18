-- Hvilke roller en person VANLIGVIS fyller — rent informativt/søkbart i
-- bemanningsskjemaet, håndhever ingenting (en person kan fortsatt settes på
-- en annen rolle enn sine vanlige ved behov).
CREATE TABLE IF NOT EXISTS user_vanlige_roller (
  id        INT AUTO_INCREMENT PRIMARY KEY,
  user_id   INT NOT NULL,
  role_id   INT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (role_id) REFERENCES staffing_roles(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_user_role (user_id, role_id)
) ENGINE=InnoDB;
