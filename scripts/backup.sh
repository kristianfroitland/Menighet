#!/usr/bin/env bash
#
# Sikkerhetskopi av hele databasen.
#
# Databasen ER tjenesten — mister du den, mister du alle kundene samtidig.
# Dette skriptet tar en full dump, komprimerer den, og sletter kopier eldre
# enn det du setter i BEHOLD_DAGER.
#
# Sett den opp i cron, f.eks. hver natt klokka 03:
#   crontab -e
#   0 3 * * * /www/wwwroot/teknikker.wlg.no/scripts/backup.sh >> /var/log/tk-backup.log 2>&1
#
# VIKTIG: en sikkerhetskopi du aldri har gjenopprettet fra, er ikke en
# sikkerhetskopi. Test den (se nederst) minst én gang, og etter hver
# større endring i oppsettet.

set -euo pipefail

SKRIPT_MAPPE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_MAPPE="$(dirname "$SKRIPT_MAPPE")"
BACKUP_MAPPE="${BACKUP_MAPPE:-$APP_MAPPE/backup}"
BEHOLD_DAGER="${BEHOLD_DAGER:-14}"

# Leser DB-oppsettet fra samme .env som appen, så det finnes bare ett sted.
if [ ! -f "$APP_MAPPE/.env" ]; then
  echo "Fant ikke $APP_MAPPE/.env — kan ikke lese databaseoppsettet." >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
. "$APP_MAPPE/.env"
set +a

: "${DB_NAVN:?DB_NAVN mangler i .env}"
DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-3306}"

# Dumpen inneholder SMTP-passord og SSO-nøkler i KRYPTERT form. Nøkkelen som
# låser dem opp ligger i .env, ikke i dumpen — gjenoppretter du på en maskin
# med en annen nøkkel, blir de stille lest som «ikke satt» (verifisert: koden
# returnerer null, den krasjer ikke). Uten en egen KRYPTERINGSNOKKEL er det
# SESSION_SECRET som er nøkkelen, og den er lett å bytte uten å tenke over det.
if [ -z "${KRYPTERINGSNOKKEL:-}" ]; then
  echo "ADVARSEL: KRYPTERINGSNOKKEL er ikke satt — SESSION_SECRET brukes som" >&2
  echo "          krypteringsnøkkel. Bytter du den, kan ikke lagrede SMTP- og" >&2
  echo "          SSO-hemmeligheter gjenopprettes fra denne kopien." >&2
fi

mkdir -p "$BACKUP_MAPPE"
FIL="$BACKUP_MAPPE/${DB_NAVN}-$(date +%Y%m%d-%H%M%S).sql.gz"

# Passordet sendes via miljøvariabel, ikke som argument: alt som står i
# kommandolinjen er synlig for alle brukere på serveren via `ps`.
MYSQL_PWD="${DB_PASSORD:-}" mysqldump \
  --host="$DB_HOST" --port="$DB_PORT" --user="${DB_BRUKER:-root}" \
  --single-transaction --quick --routines --events \
  --default-character-set=utf8mb4 \
  "$DB_NAVN" | gzip -9 > "$FIL"

STORRELSE=$(du -h "$FIL" | cut -f1)
echo "$(date '+%F %T')  Sikkerhetskopi: $FIL ($STORRELSE)"

# En dump som er mistenkelig liten betyr som regel at noe gikk galt uten at
# mysqldump sa fra. Bedre å rope her enn å oppdage det når du trenger den.
BYTES=$(wc -c < "$FIL")
if [ "$BYTES" -lt 1024 ]; then
  echo "ADVARSEL: kopien er bare $BYTES byte. Sjekk at dumpen faktisk virket." >&2
  exit 1
fi

SLETTET=$(find "$BACKUP_MAPPE" -name "${DB_NAVN}-*.sql.gz" -mtime "+$BEHOLD_DAGER" -print -delete | wc -l | tr -d ' ')
[ "$SLETTET" -gt 0 ] && echo "Slettet $SLETTET kopi(er) eldre enn $BEHOLD_DAGER dager."

cat <<'HJELP'

GJENOPPRETTING — se GJENOPPRETTING.md for den fulle, utprøvde oppskriften.
Kort versjon, mot en TOM database:

  gunzip -c backup/DINFIL.sql.gz | mysql -u BRUKER -p TOMDATABASE

DU TRENGER TO TING, IKKE BARE DENNE FILEN:
  1. denne dumpen
  2. KRYPTERINGSNOKKEL fra .env  (eller SESSION_SECRET hvis den ikke er satt)

Uten nøkkelen kommer alle data tilbake, men lagrede SMTP-passord og
SSO-nøkler leses som «ikke satt» og må legges inn på nytt. Ingen feilmelding
varsler om det. Oppbevar nøkkelen et ANNET sted enn dumpen.

Kopier dumpene bort fra serveren også — en kopi som ligger på samme maskin
som databasen, forsvinner sammen med den.
HJELP
