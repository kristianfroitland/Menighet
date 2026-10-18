# Gjenoppretting fra sikkerhetskopi

Denne oppskriften er **faktisk gjennomført**, ikke bare skrevet ned:
5. september 2026 ble en kopi tatt med `npm run backup`, gjenopprettet til en
tom database, og appen startet mot den. Alle 41 tabeller kom tilbake med
identisk radtall, norske tegn intakt, og innlogging + alle sider svarte 200.

## Du trenger TO ting, ikke bare dumpen

1. **Dumpen** — `backup/<database>-<dato>.sql.gz`
2. **Krypteringsnøkkelen** — `KRYPTERINGSNOKKEL` fra `.env`
   (eller `SESSION_SECRET` hvis den ikke er satt)

SMTP-passord og SSO-nøkler ligger **kryptert** i dumpen. Uten riktig nøkkel
kommer alt annet tilbake, men de leses som «ikke satt» — e-post og SSO slutter
å virke, og **ingen feilmelding varsler om det** (koden returnerer `null` i
stedet for å krasje, med én linje i serverloggen).

Oppbevar nøkkelen et **annet sted enn dumpen**. Ligger de sammen, er
krypteringen uten verdi for den som får tak i filen.

## Slik gjør du det

Gjenopprett alltid til en **tom** database først. Aldri rett over den som
kjører — går noe galt midtveis, har du da ingenting igjen å gå tilbake til.

```bash
# 1. Lag en tom database ved siden av
mysql -u BRUKER -p -e "CREATE DATABASE tk_gjenoppretting CHARACTER SET utf8mb4;"

# 2. Les inn dumpen
gunzip -c backup/DINFIL.sql.gz | mysql -u BRUKER -p tk_gjenoppretting

# 3. Sjekk at alt kom med — skal være samme tall som i den levende basen
mysql -u BRUKER -p -N -e \
  "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='tk_gjenoppretting';"

# 4. Start appen mot den, på en annen port, FØR du bytter noe
DB_NAVN=tk_gjenoppretting PORT=3999 node server.js
```

Logg inn på `http://localhost:3999/t/<organisasjon>/` og se at møter, personer
og bemanning faktisk er der. Først når det stemmer, peker du `.env` mot den
gjenopprettede basen (eller gir den navnet til den gamle) og starter på nytt.

## Etterpå — sjekk disse to

Begge feiler stille, så de må sjekkes for hånd:

- **E-post**: send en testmelding fra Innstillinger → SMTP.
- **SSO**: prøv en innlogging med Google/Microsoft hvis organisasjonen bruker det.

Virker de ikke, er krypteringsnøkkelen en annen enn den som lagret dem.
Legg inn SMTP-passordet og SSO-nøklene på nytt i skjemaene.

## Filer, ikke bare database

`uploads/` er **ikke** med i databasedumpen. Der ligger akkordark, øvingsspor
og andre vedlegg. Kopier den mappa separat.

Mangler den etter en gjenoppretting, ser du det slik:

```bash
npm run sjekk-vedlegg
```

Den lister rader som mangler fil på disk — det er nøyaktig det brukerne møter
som «Fant ikke filen på disk» i Notestativet.
