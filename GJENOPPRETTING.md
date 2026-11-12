# Gjenoppretting fra sikkerhetskopi

Produksjonen kjører i Nodedash (fra 17. okt 2026), og det er Nodedash som tar sikkerhetskopiene.
Denne oppskriften erstatter den fra aaPanel-tiden (`npm run backup`), som ble prøvd 5. september
2026 og virket.

**Hva er prøvd:** `npm run prov-gjenoppretting` er kjørt 26. okt 2026 på en dump i samme
form som Nodedash lager, av utviklingsdatabasen med en demo-organisasjon i. Alle 55 tabellene
var like i kopien og originalen (`CHECKSUM TABLE`). **Ikke prøvd ennå:** en ekte nattlig dump
fra produksjonen. Gjør det én gang (se «Prøven» under), og så hver måned eller etter store
endringer.

## Hvor kopiene ligger

Nodedash tar kopi hver natt (**System → Backup**), i `/var/backups/nodedash/<dato>/` på
serveren (bare root kan lese den):

| Fil | Hva for oss |
|---|---|
| `databases/mariadb.sql.gz` | **Alle** databasene i stacken `mariadb` — vår (`teknikker`) og de andre appenes |
| `apps.tar.gz` | Appmappene, også `teknikker/uploads/` (noter, øvingsspor, vedlegg, designfiler) og `.env` |

Er **Kopi til en annen maskin** slått på, ligger de samme kopiene der også. En ekstra dump av
bare vår database får du når som helst under **Databaser → mariadb → teknikker → Last ned**.

## To ting du trenger, ikke én

1. **Dumpen** av databasen.
2. **Krypteringsnøkkelen**: `KRYPTERINGSNOKKEL` fra miljøet (eller `SESSION_SECRET` hvis den
   ikke er satt).

SSO-nøklene ligger kryptert i databasen. Med feil krypteringsnøkkel leses de som
«ikke satt». E-post bruker `SMTP2GO_API_KEY` fra miljøet.

`.env` ligger i `apps.tar.gz`, altså i **samme** kopi som dumpen. Den som får tak i kopien, har
da begge deler. Legg derfor nøkkelen også i passordhvelvet ditt. Da har du den selv om hele
serveren med kopiene er borte.

## ⚠ Les aldri en dump fra Nodedash rett inn med `mysql`

Begge formene, både den nattlige og «Last ned», har `CREATE DATABASE` og `` USE `teknikker` `` før
tabellene. `mysql tom_database < dump.sql` bytter da selv over til `teknikker`. På serveren betyr
det rett over den **levende** databasen, tabell for tabell (`DROP TABLE IF EXISTS`). Den gamle
oppskriften her gjorde nettopp det.

Bruk i stedet `npm run prov-gjenoppretting` (på din egen maskin) eller importen i Nodedash. Begge
fjerner `USE`-linjene. Importen i Nodedash tar likevel med **alle** databasene i en nattlig dump,
så ta ut vår først med `--lagre` (se under).

## Prøven, på din egen maskin

```bash
npm run prov-gjenoppretting -- ~/Downloads/teknikker-2026-10-26.sql.gz
```

Skriptet leser dumpen inn i en ny, midlertidig database (`test_gjenoppretting_<tid>_<tilfeldig>`)
på databasetjeneren i `.env`. Deretter sjekker det kopien og sletter den igjen. Ingen annen
database blir rørt:

- bare seksjonen for den valgte databasen tas med;
- bare setningene en dump av tabeller består av, slippes gjennom. Pekes det mot en annen
  database, eller står det brukere, rettigheter eller rutiner i fila, stopper alt før noe er kjørt;
- kopien får et navn skriptet lager selv. Finnes navnet fra før, stopper det, og bare det
  mønsteret kan slettes.

Valg:

| | |
|---|---|
| `--database teknikker` | For den nattlige `mariadb.sql.gz`, som har alle databasene i stacken |
| `--uploads <mappe>` | Kjører `sjekk-vedlegg` mot kopien: hvilke vedlegg mangler fil? (Pakk ut `teknikker/uploads/` fra `apps.tar.gz` først) |
| `--lagre <ut.sql.gz>` | Skriver vår database alene, sjekket og uten `USE`, til en ny fil. Den kan importeres i Nodedash (se under) |
| `--behold` | Lar kopien stå, så du kan se i den. Skriptet skriver hvordan den slettes |

Les rapporten:

- **Siste aktivitet** viser hvor fersk kopien er.
- **Migreringer**: «nyere enn dumpen» er greit (`npm run migrate` tar dem). «Finnes ikke i denne
  koden» betyr at dumpen er nyere enn koden du står i.
- **Dobbeltkodet tekst** må være 0. Ellers er æøå ødelagt («Ã¸»). Den feilen ser ut som gyldig
  tekst og oppdages ellers ikke før noen leser navnene.

Dumpen inneholder personopplysninger. **Slett fila** når du er ferdig.

Skriptet starter aldri appen. Mot en kopi av produksjonen ville bakgrunnsjobbene sendt påminnelser
og push til ekte personer. Det gjelder også for hånd: start ikke en ekstra kopi av appen mot en
gjenopprettet database.

## Gjenopprette i produksjonen

Ta aldri en gjenoppretting rett over databasen som kjører. Går noe galt midtveis, har du da
ingenting å gå tilbake til.

1. **Pause varslene:** `nodedash varsler pause 60 teknikker gjenoppretting`.
2. **Lag en fil med bare vår database.**
   - Fra «Last ned»: fila er klar som den er.
   - Fra den nattlige: `npm run prov-gjenoppretting -- mariadb.sql.gz --database teknikker --lagre teknikker-gjenopprettet.sql.gz`.
     Fila skrives bare når prøven går bra.
3. **Ny database ved siden av** under **Databaser → mariadb**, og **Importer** fila der.
4. **Pek appen dit:** under **Apper → teknikker → Miljø** settes `DB_NAVN` (og `DB_BRUKER`/`DB_PASSORD`
   hvis den nye databasen fikk egen bruker). Start appen på nytt. Behold den gamle databasen til
   alt er sjekket.
5. **Filene:** mangler vedlegg, hentes `teknikker/uploads/` fra `apps.tar.gz`. Kjør
   `npm run sjekk-vedlegg` i appmappa etterpå. Den lister rader som mangler fil, altså det brukerne
   ser som «Fant ikke filen på disk».
6. **Sjekk e-post og SSO** (se under).

**Er hele serveren borte,** gjenopprettes alt med `nodedash restore` (se Nodedash' README): appene
med `uploads` og `.env`, og kommandoene for å lese inn databasedumpene skrives ut.

## Etterpå: sjekk e-post og SSO

- **E-post.** Send en testmelding fra E-post i master-panelet. Ved feil, kontroller
  `SMTP2GO_API_KEY` og `EPOST_FRA` i miljøet.
- **SSO.** Prøv en innlogging med Google eller Microsoft hvis organisasjonen bruker det.
  Hvis den gjenopprettede krypteringsnøkkelen avviker fra den som ble brukt da SSO-nøklene
  ble lagret, legg inn SSO-nøklene på nytt i skjemaene.
