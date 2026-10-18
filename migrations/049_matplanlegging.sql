-- Matplanlegging: kjøkkentjeneste (v1.43). Bygger på tre avklaringer med
-- brukeren 22. sept 2026: (1) sjekklisten er ÉN gjenbrukbar liste per
-- organisasjon som kopieres inn i hvert møte og redigeres fritt derfra —
-- ikke navngitte varianter som kjøreplan-maler, matlaget har typisk én fast
-- rutine; (2) forventet antall er et manuelt tall, men UI-et foreslår et
-- basert på besøkstall-historikken; (3) synlig KUN for admin/ansatt og de
-- som er tildelt en matrolle på nettopp dette møtet — usynlig for resten av
-- teamet, samme tanke som designbestillinger.

-- Hvilke bemanningsroller som teller som «mat» (Kjøkken, Kaffe, …). Egen
-- boolsk kolonne, ikke `gruppe` — en rolle kan være en vanlig hovedmøterolle
-- OG en matrolle samtidig, mens `gruppe` er gjensidig utelukkende
-- (søndagsskole ELLER hovedmøte).
ALTER TABLE staffing_roles ADD COLUMN IF NOT EXISTS er_matrolle BOOLEAN NOT NULL DEFAULT FALSE;

-- Malen: én flat, ordnet liste per organisasjon. Sanntidshistorikk trenger
-- den ikke å bevares for — se `mat_oppgaver` under, som er møtets EGEN kopi.
-- Derfor ekte DELETE her, ikke arkivering som besøkskategoriene.
CREATE TABLE IF NOT EXISTS mat_oppgave_maler (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tenant_id   INT NOT NULL,
  tekst       VARCHAR(255) NOT NULL,
  rekkefolge  INT NOT NULL DEFAULT 0,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE INDEX IF NOT EXISTS idx_mat_mal_tenant ON mat_oppgave_maler (tenant_id, rekkefolge);

-- Møtets egen kopi av oppgavene — kopiert fra malen ved møteopprettelse
-- (se src/routes/admin.js), deretter fritt redigerbar per møte uten at det
-- endrer malen selve. Bevisst NOT NULL user_id-fritt: en oppgave er ikke
-- tildelt én person, hele matlaget kan hake av hvem som helst.
CREATE TABLE IF NOT EXISTS mat_oppgaver (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  meeting_id    INT NOT NULL,
  tekst         VARCHAR(255) NOT NULL,
  rekkefolge    INT NOT NULL DEFAULT 0,
  fullfort      BOOLEAN NOT NULL DEFAULT FALSE,
  fullfort_av   INT NULL,
  fullfort_tid  DATETIME NULL,
  FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
  FOREIGN KEY (fullfort_av) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;
CREATE INDEX IF NOT EXISTS idx_mat_oppgaver_mote ON mat_oppgaver (meeting_id, rekkefolge);

-- Meny og forventet antall — én rad per møte, opprettet først når noen
-- faktisk fyller ut noe (som besøkstall, ikke som en kolonne på `meetings`
-- alle møter ville fått uansett om menigheten bruker funksjonen eller ikke).
CREATE TABLE IF NOT EXISTS mat_mote (
  meeting_id        INT PRIMARY KEY,
  meny              TEXT NULL,
  forventet_antall  INT NULL,
  oppdatert_av      INT NULL,
  oppdatert         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (meeting_id) REFERENCES meetings(id) ON DELETE CASCADE,
  FOREIGN KEY (oppdatert_av) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;
