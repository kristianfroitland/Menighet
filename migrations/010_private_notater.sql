-- Private notater en bruker selv legger på et møteplan-punkt (kun synlig
-- for dem selv, i sin egen møtevisning og live-visning).
CREATE TABLE IF NOT EXISTS punkt_notater (
  id                INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id         INT NOT NULL,
  user_id           INT NOT NULL,
  kjoreplan_item_id INT NOT NULL,
  notat             TEXT NOT NULL,
  oppdatert         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (kjoreplan_item_id) REFERENCES kjoreplan_items(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_bruker_punkt (user_id, kjoreplan_item_id)
) ENGINE=InnoDB;
