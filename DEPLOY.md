# Deploy til produksjon

Produksjon kjører i **Nodedash** (dash.wlg.no) på `teknikker.wlg.no` siden 17. oktober 2026. aaPanel er avviklet.

## Ny versjon i Nodedash

1. Commit, og kjør `git push nodedash main`. Testene kjører først (git-kroken fra 1.61), og feiler de,
   stoppes pushen.
2. Nodedash henter koden, kjører `npm ci` og så `npm run migrate` (satt som «Kommando før start» på appen), og starter
   appen på nytt. Feiler migreringen, startes ikke den nye versjonen, og prosessen som kjører, fortsetter. Koden på
   disken er likevel den nye, så rett feilen og push på nytt før appen startes på nytt.
3. Følg med under **Apper → teknikker → Jobber**, og gå gjennom «Etter oppgraderingen» under.

Nodedash tar backup av databasen hver natt. Kommer det en stor skjemaendring, ta en ekstra dump først under
**Databaser → mariadb → teknikker → Last ned**.

Merknadene per versjon under gjelder fortsatt. Kommandoene for aaPanel (`unzip`, `kill`, `chown`) gjør du ikke lenger.

## Flere prosesser med Redis (nytt i 1.95.0)

**502 i noen sekunder (29. nov 2026, rettet i 1.102.1 og Nodedash 1.35.2):** Showflow lukket en avvist WebSocket-oppkobling
(et utgått live-token) uten å svare, og nginx tok da ut begge prosessene («upstream prematurely closed connection», så
«no live upstreams», også på /healthz). Fra 1.102.1 svarer appen med en kort HTTP-kode (400/401/403/404/503) før den lukker, og
Nodedash 1.35.2 setter `max_fails=0` på prosessene. Ingenting å gjøre ved utrullingen. Etterpå skal feilloggen til nginx ikke lenger
vise «upstream prematurely closed connection while reading response header» på `/ws/…`.

Uten `REDIS_URL` er alt som før: appen kjører i én prosess, og det trengs ingenting. Vil du kjøre den i flere prosesser
(plass til flere samtidig, og en ny versjon uten at appen er nede noen sekunder), trengs Redis og Nodedash med valget
«Prosesser».

1. **Redis på den samme maskinen som appen.** teknikker står på arbeidsserveren arbeider-2 (siden 26. okt 2026), så Redis
   skal stå der, bare på maskinen selv. Som root på arbeider-2:

   ```bash
   apt install redis-server
   ```

   I `/etc/redis/redis.conf`: la `bind 127.0.0.1 -::1` og `protected-mode yes` stå, skriv `save ""` (og fjern de andre
   `save`-linjene), la `appendonly no` stå, og sett `requirepass` til et langt, tilfeldig passord (`openssl rand -hex 24`).
   Så `systemctl restart redis-server`, og `redis-cli -a '<passordet>' ping` skal svare `PONG`.

   Står appen på hovedserveren i stedet: Docker → ny stack fra malen **Redis**, med kommandoen endret til
   `["redis-server", "--save", "", "--appendonly", "no", "--requirepass", "${REDIS_PASSWORD}"]` og porten
   `"127.0.0.1:6379:6379"`.

   Alt Showflow har i Redis, er kortlivet (hvem som er inne i intercomen, takstgrenser med IP-adresser i høyst ett døgn,
   låser). Lagres det på disk, havner det i de nattlige sikkerhetskopiene, og personvernerklæringen lover høyst ett døgn.
2. **Miljø på appen** (Apper → teknikker → Miljø): `REDIS_URL=redis://:<passordet>@127.0.0.1:6379`. Valgfritt:
   `REDIS_PREFIKS` (standard `showflow`) hvis flere apper deler den samme Redis.
3. **Lagre og start på nytt.** Loggen skal si «Showflow kjører på … (prosess …, delt med Redis)». Svarer ikke Redis, starter
   appen likevel og prøver igjen hvert 15. sekund (det står i feilloggen).
4. **Antall prosesser:** Apper → teknikker → Innstillinger → **Prosesser** (krever Nodedash 1.34 eller nyere, som også
   kan gjøre det på en arbeidsserver). Start med 2. Hver prosess får sin egen port, nginx fordeler trafikken på dem og prøver
   den neste hvis én ikke svarer, og en ny versjon startes én prosess om gangen. Minnegrensen gjelder hver prosess, så sjekk at
   arbeider-2 har minne nok til to ganger grensen. Appens side viser prosessene under «Prosesser».

   Ta trinnene i denne rekkefølgen. Skrus «Prosesser» på før `REDIS_URL` er satt, kjører tidsjobbene likevel bare i én
   prosess (Nodedash sier fra med `NODEDASH_INSTANCES`), men live, chatten, notestativet og intercomen virker ikke på tvers av
   prosessene, og feilloggen (og e-posten om feil) sier «Appen kjører i 2 prosesser uten REDIS_URL».

Det som skjer i appen (se også CLAUDE.md, «Flere prosesser»):

- Live, chatten, notestativet og intercomen går mellom prosessene gjennom Redis. Den som er koblet til en prosess som
  startes på nytt, får beskjed (kode 1012) og kobler seg til igjen, i en annen prosess.
- Tidsjobbene (påminnelser, kalendersynk, faste møter, rydding, webhookkøen) kjører i bare én av prosessene: den som holder en
  lås i MariaDB. Stopper den, tar en annen over innen ti sekunder.
- Takstgrensene og samtidig bruk gjelder alle prosessene sammen.
- Prosessene må være på samme maskin: de deler `uploads/`.

Faller Redis ut mens appen kjører, fortsetter hver prosess for seg: siden virker, men en endring i én prosess når ikke dem som
er koblet til en annen, før Redis er tilbake. Tidsjobbene kjører fortsatt i bare én prosess (låsen er i MariaDB).

## Stoppet utrullingen på migrering 061? (rettet i 1.64.3)

Første utrulling av 1.64 stoppet på 061 med «Illegal mix of collations». Da kjører den gamle versjonen videre, og
passordene ligger urørt på personradene. **Ikke trykk Restart før den rettede versjonen er ute:** koden på disken er
den nye, og den kan ikke logge inn noen før 061 er ferdig. Push 1.64.3 (eller nyere). 061 tåler å kjøres på nytt, også
med den halvferdige tabellen. Ta en dump først: det er dette steget som flytter passordene.

## All e-post gjennom smtp2go (nytt i 1.65.0)

Organisasjonene har ikke egen SMTP lenger. Alt går gjennom én konto hos smtp2go. Migrering **062** kjøres av Nodedash.

**Gjør dette FØR du pusher.** Uten nøkkelen sendes ingen e-post: admin får invitasjonslenker å kopiere, «Glemt passord» sier
at det ikke går, og påminnelsene står stille.

1. **I smtp2go:** verifiser avsenderdomenet (Sending → Verified Senders), og lag en API-nøkkel (Sending → API Keys) som bare har
   lov til å sende. Bruker du Cloudflare DNS: postene smtp2go ber om, må stå som **DNS only (grå sky)**, ellers feiler verifiseringen.
2. **I Nodedash** (Apper → teknikker → Miljø):
   - `SMTP2GO_API_KEY=` nøkkelen
   - `EPOST_FRA=noreply@showflow.church` (må være på det verifiserte domenet)
   - `KONTAKT_TIL` beholdes. Disse kan fjernes, de leses ikke lenger: `KONTAKT_SMTP_HOST`, `KONTAKT_SMTP_PORT`,
     `KONTAKT_SMTP_BRUKER`, `KONTAKT_SMTP_PASSORD`, `KONTAKT_FRA`, `KONTAKT_SMTP_UTEN_TLS`, `SMTP_TILLAT_INTERNE`.
   - Valgfritt: `SMTP2GO_API_URL=https://eu-api.smtp2go.com/v3/email/send` for EU-regionen, `EPOST_PER_TIME` (grense per
     organisasjon i timen, standard 500).

**Etter utrullingen:**
1. `/master` → E-post viser avsenderen. Trykk «Send test-e-post til meg». Går den ikke, står koden der og svaret fra smtp2go i `/master/feil`.
2. **Inviter noen i en organisasjon med æøå i navnet**, og se at avsendernavnet ser riktig ut. Det er ikke dokumentert hos
   smtp2go, så det må prøves med ekte e-post.
3. Svar går til `EPOST_FRA`. Er det `noreply@`, forsvinner de hvis ingen leser den adressen.

**DMARC på showflow.church:** `p=reject` med streng justering (`adkim=s; aspf=s`), og rapportene går til `post@wlg.no`. smtp2go sender fra `em521137.showflow.church`, så SPF står som
«fail» under `policy_evaluated` i rapportene. Det er forventet: e-posten kommer fram på DKIM alene. **`s521137._domainkey` må aldri slettes i Cloudflare**, for da blir all e-post avvist.

**Påminnelser:** gikk bare fra dem som hadde egen e-post på, og slik er det fortsatt etter 062. De andre står på «ikke send», og
kan slå det på under Innstillinger → Oppsett → Påminnelser på e-post. Nye organisasjoner starter med 3 dager.

Migrering 082 fjerner `tenant_smtp_config` med de gamle SMTP-innstillingene og passordene. E-post sendes fra
`EPOST_FRA` med organisasjonens navn som avsendernavn.

**Feilvarsler.** Med smtp2go satt opp sjekker appen hvert femte minutt om det er nye eller gjenåpnede feil i feilloggen
(migrering 083). Appen sender én oppsummering til master-admin-kontoen i `MASTER_ADMIN_EPOST`, med antall per feil.
`BASE_URL` gir klikkbare lenker til feilloggen. Ved avvist sending beholdes de ventende varslene til neste forsøk.

## Cloudflare foran showflow.church (1.64.5 eller nyere)

Appen tåler den oransje skyen fra 1.64.5. **Ikke slå den på med en eldre versjon:** da kunne Cloudflare lagret
dataeksporter og programark og gitt dem til neste besøkende. Ingen miljøvariabel trengs. Cloudflares adresser er
innebygd i `TRUST_PROXY`-listen. Står det `TRUST_PROXY` under Miljø, beholder du den.

Innstillinger i Cloudflare:

| Hvor | Sett til | Hvorfor |
|---|---|---|
| SSL/TLS → Overview | **Full (strict)** | «Flexible» gir en evig omdirigering: nginx sender http til https. Sertifikatet fra Nodedash er gyldig. |
| Security → Bots | **Bot Fight Mode av** (eller et unntak for `/t/*/feed.ics` og `/healthz`) | Google og Apple henter kalenderfeeden med roboter. Blir de stoppet, slutter kalenderne å oppdatere seg, uten feilmelding. Det samme gjelder Vaktbikkja. |
| Speed → Optimization | **Rocket Loader av** | Den skriver om skriptene, og innholdssikkerhetspolicyen stopper dem. |
| Scrape Shield | **Email Address Obfuscation av** | Skriver om e-postadresser på sidene med et skript som policyen stopper. |
| Caching → Configuration | **Browser Cache TTL: Respect Existing Headers** | Appen bestemmer selv. |
| Rules | **Ingen «Cache Everything»-regel** | Den kan overstyre det som hindrer at innloggede sider lagres. |

WebSockets er på som standard. Maks opplasting er 100 MB på gratisplanen, mer enn de 50 MB appen tillater.

Sjekk etterpå:
1. `curl -sI https://showflow.church/healthz` gir 200 og `server: cloudflare`.
2. Fire demoer fra samme nett gir avslag på den fjerde, og én fra mobilen på 4G går. Da ser appen ekte adresser.
3. Abonnerte kalendere oppdaterer seg, og live-visningen virker.
4. **Sertifikatet:** Nodedash fornyer med HTTP-01 på `/.well-known/acme-challenge/`, som begge nginx-blokkene svarer på, så det skal
   gå gjennom Cloudflare. Det er ikke prøvd i praksis, så sjekk utløpsdatoen under Domener etter neste fornyelse.

Kundenes egne domener går utenom, med mindre kunden selv setter Cloudflare foran. Da gjelder den samme tabellen for dem.

## SSO krever bekreftet e-post (1.64.1)

Ingen migrering. **Sjekk dette før du pusher:** en organisasjon med Microsoft-innlogging på «common» slutter
å slippe folk inn, inntil appregistreringen deres sender `xms_edov`. Slik ser du hvem det gjelder (Databaser →
mariadb → teknikker → SQL):

```sql
SELECT t.slug, c.microsoft_tenant
  FROM tenant_sso_config c JOIN tenants t ON t.id = c.tenant_id
 WHERE c.microsoft_aktivert = TRUE;
```

Står `microsoft_tenant` tom eller som `common`, `organizations` eller `consumers`, må organisasjonen gjøre én
av to ting (forklart på Innstillinger → SSO):
- legge til de valgfrie kravene `email` og `xms_edov` for ID-tokenet i appregistreringen (Token configuration →
  Add optional claim), eller
- skrive inn sin egen Directory ID i feltet.

Google-innlogging trenger ingen endring. Har du en organisasjon med Microsoft, prøv en ekte innlogging etter
utrullingen: dette er ikke testet mot Microsoft selv.

## Én konto på tvers av organisasjoner (nytt i 1.64.0)

Migrering **061** kjøres av Nodedash. Den flytter passord, tofaktor og gjettingssperren fra hver
personrad til én konto per e-postadresse (tabellen `kontoer`). Ta en ekstra dump først (stor
endring i innloggingen).

**Sjekk dette FØR du pusher.** Har noen samme e-post i flere organisasjoner, får de én konto, og
passordet (og tofaktor) fra den ELDSTE raden med passord gjelder. Passordene på de andre radene
slutter å virke, og de må bruke «Glemt passord» der. Slik ser du hvem det gjelder (Databaser →
mariadb → teknikker → SQL):

```sql
SELECT LOWER(TRIM(u.epost)) AS epost, COUNT(*) AS rader, SUM(u.passord_hash IS NOT NULL) AS med_passord,
       GROUP_CONCAT(t.slug ORDER BY u.opprettet) AS organisasjoner
  FROM users u JOIN tenants t ON t.id = u.tenant_id
 WHERE u.skjult = FALSE AND t.demo_utloper IS NULL
 GROUP BY 1 HAVING COUNT(*) > 1;
```

Rader med `med_passord` på 2 eller mer er de som kan merke det. Den første organisasjonen i lista er
den som vinner.

Etter utrullingen:
1. Logg inn på https://showflow.church/logg-inn med e-post og passord. Er du med i flere
   organisasjoner, får du et valg. «Bytt organisasjon» ligger i profilmenyen.
2. Ingen kontoer er bekreftet etter oppgraderingen. Første gang noen legges til i en ny
   organisasjon, får de derfor en invitasjon og velger et nytt passord via e-postlenken. Etter det
   legges de til med én gang. Organisasjoner uten e-postoppsett: se CHANGELOG 1.64.0.

## Moduler (nytt i 1.63.0)

Migrering **060** (én ny tabell) kjøres av Nodedash. Ingenting endrer seg for eksisterende organisasjoner:
alt er på. Slå funksjoner av og på per kunde under `/master/tenants/<id>` → «Funksjoner». Kundens admin
kan skjule mer under Innstillinger → Oppsett.

## Helsesjekk, gjenoppretting og tester før push (nytt i 1.61.0)

Ingen migrering. Etter utrullingen:

1. **Vaktbikkja:** legg `Showflow=https://showflow.church/healthz` til i `CHECKS` (Apper → vaktbikkje
   → Miljø). `/healthz` svarer nå 503 når databasen er nede.
2. **Prøv en gjenoppretting én gang:** last ned under Databaser → mariadb → teknikker → Last ned, og
   kjør `npm run prov-gjenoppretting -- <fila>` på Macen. Se `GJENOPPRETTING.md`. Slett fila etterpå.

`git push nodedash main` kjører nå hele testpakken først (git-kroken, ~25 s). På en ny maskin slås
den på med `npm run installer-git-kroker`.

## Flytte appen til en arbeidsserver (f.eks. arbeider-2)

Står appen på en annen maskin enn nginx, kommer forespørslene fra revproxy (10.0.11.101), ikke fra
loopback. Med standardverdien `TRUST_PROXY=loopback` blir da alle besøkende én IP. Demogrensene
(3 i timen og 10 i døgnet per IP) og grensen på demoskjemaet blir felles for hele verden, og `req.secure`
blir usann (ingen HSTS, sesjonskaken uten `Secure`).

**Sett `TRUST_PROXY=loopback, 10.0.11.101` under Miljø før appen startes på den nye maskinen.** Sjekk
etterpå: fire demoer fra samme nett gir avslag på den fjerde, og én fra mobilen på 4G går.

## Ressursbruk (nytt i 1.60.0)

Migrering **059** (to nye tabeller) kjøres av Nodedash. Ingenting å stille inn. Lagringen
måles første gang noen minutter etter oppstart; vil du se tall med en gang, trykk «Mål
lagring nå» på `/master/ressursbruk`. Samtidig bruk begynner å telle fra oppstart.

## Flyttingen til showflow.church (1.59.0)

Appen tar over showflow.church fra den gamle salgssiden (appen `showflow` i Nodedash, port 4100). teknikker.wlg.no
sender videre dit, unntatt kalenderfeeden. Ta det på dagtid, og pause varslene først:
`nodedash varsler pause 60 teknikker flytting til showflow.church` (og det samme for `showflow`).

1. **Rull ut 1.59** (`git push nodedash main`). Ingenting endrer seg ennå.
2. **Domenene i Nodedash:** fjern `showflow.church` og `www.showflow.church` fra appen `showflow`, og stopp den.
   Legg dem til på `teknikker` med `showflow.church` **først** (hoveddomenet). `teknikker.wlg.no` og
   `moteplan.betesdaeiken.no` blir stående. Nodedash henter ett sertifikat for alle.
3. **Miljø på `teknikker`:**
   - `BASE_URL=https://showflow.church`
   - `GAMLE_DOMENER=teknikker.wlg.no,www.showflow.church`
   - Demoskjemaet: `KONTAKT_SMTP_HOST`, `KONTAKT_SMTP_PORT`, `KONTAKT_SMTP_BRUKER`, `KONTAKT_SMTP_PASSORD`,
     `KONTAKT_FRA` og `KONTAKT_TIL`, med verdiene fra `SMTP_*`/`MAIL_*` på appen `showflow` (tabellen under
     «Showflow og salgssiden i appen»).

   Lagre, så starter appen på nytt.
4. **Sjekk:**
   - https://showflow.church viser salgssiden, og `/demo` virker.
   - https://teknikker.wlg.no/master går til showflow.church/master.
   - En kalenderlenke på teknikker.wlg.no (`/t/<navn>/feed.ics?…`) svarer fortsatt.
   - Moteplan.betesdaeiken.no er som før.
   - En forespørsel fra demoskjemaet kommer fram til innboksen i `/master`.
5. **Si fra til brukerne på teknikker.wlg.no** at de må logge inn én gang til på showflow.church: innloggingen
   (cookien) hører til adressen.
   - Kalenderne fortsetter som før.
   - Push må slås på igjen der (ingen hadde det på den gamle adressen 26. oktober).
   - Organisasjoner med eget domene merker ingenting.
   - Har en organisasjon på den gamle adressen Google- eller Microsoft-innlogging, må den nye adressen inn i
     appregistreringen hos Google/Microsoft. Den står under *Admin → SSO*. Ingen hadde det 26. oktober.
6. Etter en uke uten problemer kan appen `showflow` og repoet `kristian/showflow` slettes.

**Tilbake:** fjern `GAMLE_DOMENER` (og sett `BASE_URL` til `https://teknikker.wlg.no`), flytt showflow-domenene
tilbake og start `showflow`.

---

# Tidligere: deploy til aaPanel-serveren

Kort huskeliste for å sette en ny versjon i drift på `teknikker.wlg.no`.
Skrevet fordi oppgraderingen fra 1.9.x til 1.16.x tar med seg **sju
skjemaendringer** (migrering 026–032), og det er første gang så mange
kommer samtidig.

## Før du starter

**Ta backup av databasen.** Migreringene er skrevet for å tåle å kjøres om
igjen, men en skjemaendring kan ikke rulles tilbake automatisk.

```
mysqldump -u <bruker> -p <database> > ~/backup-$(date +%F).sql
```

## Selve oppgraderingen

```
cd /www/wwwroot/teknikker.wlg.no
unzip -o ~/teknikerkalender-node.zip -d /tmp/tk
cp -r /tmp/tk/teknikerkalender-node/* .
npm install
npm run migrate
chown -R www:www .
kill $(pgrep -f "teknikker.wlg.no/server.js")
```

Prosessen startes automatisk igjen av aaPanels egen `node_monitor` innen
omtrent ett minutt. **Det er ingen pm2 på denne serveren** — `pm2 restart`
finnes ikke, og `kill` er den riktige måten.

## Migreringene i dette hoppet

Alle migreringene er kjørt mot en tom database, og skjemaet som kommer ut er
verifisert identisk med en base som har vokst gradvis — så en eksisterende kunde
og en ny installasjon ender likt.

**Hvor mange du får, avhenger av hvor du står** — jo eldre versjon du oppgraderer
fra, jo flere migreringer mangler. Du trenger ikke vite tallet på forhånd:
skriptet kjører kun det som mangler, og sier fra hva det gjorde:

```
Kjører migrering: 041_sondagsskole.sql
…
Ferdig — 4 migrering(er) kjørt.
```

Har du deployet noe underveis, kjøres bare de som mangler — skriptet hopper
over det som alt er gjort. Feiler én av dem, stopper skriptet og sier
hvilken. Rett årsaken og kjør `npm run migrate` på nytt — det er trygt.

## Det som er nytt i dette hoppet

**Sangbiblioteket og arrangementer er nye datamodeller.** Ingenting av det
gamle røres, men første gang du åpner Sanger er biblioteket tomt — møtene og
kjøreplanene deres er uendret.

**`uploads/`-mappen må være skrivbar for `www`.** Sangbiblioteket skriver nå
til `uploads/<tenant>/sang/<id>/` i tillegg til den gamle
`uploads/<tenant>/<punktId>/`. `chown -R www:www .` over dekker dette, men
sjekk at mappen faktisk finnes og ikke ble utelatt fra pakken:

```
ls -ld uploads && sudo -u www touch uploads/.skrivetest && rm uploads/.skrivetest
```

## Push-varsler (nytt i 1.24.0)

Kjøres ÉN gang. Uten dette er push bare avslått; resten av appen virker som før.

```
npm run push-nokler
```

Lim de tre linjene inn i `.env` og start appen på nytt.

**Ta vare på nøklene sammen med databasepassordet.** Byttes de ut, slutter alle
registrerte telefoner å få varsler, og hver bruker må skru dem på igjen.

**Krever HTTPS.** Både service worker og push nekter å virke over vanlig http.
Det er allerede på plass på `teknikker.wlg.no`, men verdt å vite hvis appen
noen gang kjøres et annet sted.

## Designbestillinger (nytt i 1.41.0)

Migrering **048** legger til tabellene og to kolonner på `users`. Ingen får se
funksjonen før noen krysser av for den under Innstillinger → Personer
(«Kan bestille design» / «Designer»), så oppgraderingen endrer ingenting for
eksisterende brukere.

**nginx må tillate store opplastinger.** Designfiler kan være opptil 50 MB
(`DESIGN_MAKS_MB`). nginx sin standardgrense er 1 MB, og aaPanel setter ofte
50 MB — sjekk hva som gjelder for domenet:

```
grep -rn client_max_body_size /www/server/panel/vhost/nginx/ /www/server/nginx/conf/nginx.conf
```

Er grensen lavere enn `DESIGN_MAKS_MB`, får brukeren en feilside fra nginx
(ikke fra appen) når en stor fil sendes. Enten øk `client_max_body_size`, eller
sett `DESIGN_MAKS_MB` lavere.

**`uploads/` må være skrivbar for `www`** — designfiler ligger under
`uploads/<tenant>/design/<bestilling>/`, og midlertidige opplastinger under
`uploads/<tenant>/design/_tmp/`. Etter en oppgradering kan du bekrefte at alt
henger sammen med:

```
npm run sjekk-vedlegg
```

Den sjekker nå noter, chatfiler og designfiler.

**Filnavn med æøå.** Opplastinger fra og med 1.41.0 beholder norske tegn i
filnavnet. Filer som ble lastet opp før har fått ødelagt visningsnavn
(«HÃ¸stfest») — selve filene virker.

## Matplanlegging (nytt i 1.43.0)

Migrering **049** legger til én kolonne på `staffing_roles` og tre nye
tabeller. Ingen infrastrukturendring nødvendig — ingen ny fil-mappe, ingen
nginx-innstilling. Funksjonen er usynlig for alle eksisterende organisasjoner
til noen krysser av en rolle som «kjøkkenrolle» under Innstillinger → Roller,
så oppgraderingen endrer ingenting for eksisterende brukere.

## Personlige kalenderlenker (nytt i 1.44.0)

Migrering **050** legger til én kolonne på `users`. Ingen
infrastrukturendring.

- **Eksisterende abonnementer virker fortsatt.** Lenker laget før 1.44
  (menighetens felles nøkkel + `person=`) gir fortsatt den personens møter,
  så ingen mister kalenderen ved oppgraderingen.
- **Unntak:** en lenke til HELE menighetens møter (`type=alle`, fantes i den
  aller første versjonen av appen) virker ikke lenger. Den ga alles møter til
  hvem som helst med lenken.
- **Anbefalt etterpå:** be alle åpne forsiden og legge inn «Din personlige
  lenke» på nytt (og fjerne det gamle abonnementet, ellers kommer møtene to
  ganger). Når det er gjort, slå av de gamle lenkene under
  **Innstillinger → Oppsett → Gamle kalenderlenker**. Det må gjøres per
  organisasjon, av dens admin.

## Demoen (nytt i 1.58.0)

Migrering **058** legger til `tenants.demo_utloper`. Etter oppgraderingen kan hvem som helst
lage en demo på `/demo`; den slettes automatisk etter 24 timer.

**Sjekk `TRUST_PROXY`.** Appen stoler nå bare på proxyer på samme maskin (`loopback`) når
den leser klientens IP og protokoll. Det passer når aaPanel/nginx sender videre til
`127.0.0.1:3000`, som her. Etter omstart: logg inn og sjekk at innloggingen fortsatt henger
med. Står det noe annet foran nginx (f.eks.
Cloudflare), legg det til i `.env`: `TRUST_PROXY=loopback, <adresseområdet>`.

Valgfritt i `.env`: `DEMO_MAKS` (høyst så mange levende demoer, standard 200) og
`DEMO_PER_TIME` (høyst så mange nye i timen, standard 60).

## Showflow og salgssiden i appen (nytt i 1.57.0)

Migrering **057** (`npm run migrate`): standardnavnet blir «Showflow», og organisasjoner
som fortsatt het «Møteplanlegger», får det nye navnet.

**Forsiden endrer seg.** `https://teknikker.wlg.no/` viser nå salgssiden (til flyttingen
til showflow.church). «Skriv inn e-posten din for å finne organisasjonen» ligger på
`/logg-inn`, og salgssiden har en «Logg inn»-lenke øverst. Den som allerede er logget inn,
sendes rett til sin organisasjon som før.

**Demoskjemaet trenger e-post i `.env`.** Kopier verdiene fra salgssidens gamle
`server/.env` på serveren (de samme verdiene, nye navn):

| Gammel (`salgsside/server/.env`) | Ny (appens `.env`) |
|---|---|
| `SMTP_HOST` | `KONTAKT_SMTP_HOST` |
| `SMTP_PORT` | `KONTAKT_SMTP_PORT` |
| `SMTP_USER` | `KONTAKT_SMTP_BRUKER` |
| `SMTP_PASS` | `KONTAKT_SMTP_PASSORD` |
| `MAIL_FROM` | `KONTAKT_FRA` |
| `MAIL_TO` | `KONTAKT_TIL` |

Uten disse virker siden, men «Send forespørselen» åpner besøkerens e-postprogram i stedet
for å sende. Etter omstart: send en forespørsel fra forsiden og sjekk at den kommer til
post@wlg.no, og at «Svar» går til adressen du skrev inn.

Det gamle salgsnettstedet (eget Node-prosjekt på port 8787) skal stå urørt til
showflow.church flyttes over til appen (trinn 3 i veikartets Fase 5).

## EasyWorship-eksport og nye pakker (nytt i 1.56.0)

Ingen migrering. **To pakkeendringer, så `npm install` MÅ kjøres** (står allerede i
oppskriften over):

- **sql.js** (ny) — SQLite som WebAssembly, til EasyWorship-fila. Ingenting som
  kompileres på serveren.
- **nodemailer 9 → 10** — retter fem sårbarheter, blant dem én der SMTP-innloggingen
  til én organisasjon kunne lekke til en annen på samme server. Nodemailer 10 krever
  **Node 20**. Det gjør appen i praksis allerede (kalenderimporten virker ikke på
  eldre), men sjekk før du legger inn: `node -v` i nettstedsmappa skal si v20 eller
  høyere. Send en test-e-post fra Innstillinger → E-post etter oppgraderingen.

`npm audit` viste i tillegg en kritisk feil i `proxy-addr` (Express sin lesing av
`X-Forwarded-For` bak proxy) og en i `brace-expansion`; begge er oppdatert. 0 kjente
sårbarheter per 10. okt 2026.

## Stoppet migreringen på 047? (rettet i 1.55.1)

1.55.0 stoppet med «Can't DROP FOREIGN KEY `2`; check that it exists» på servere med
eldre MariaDB. Legg inn 1.55.1 og kjør `npm run migrate` igjen — den fortsetter fra
047. Ingenting ble endret av den mislykkede kjøringen.

## Mørk modus (nytt i 1.55.0)

Migrering **056** legger til kolonnen `users.tema`. Ingen infrastrukturendring. Etter
oppgraderingen følger appen telefonens/maskinens innstilling (lys eller mørk) for alle;
hver person kan velge selv i profilmenyen (Utseende). Har en organisasjon en logo som
blir borte på mørk bakgrunn, kan admin legge inn en negativ logo under Merkevare.

## Aktivitetslogg (nytt i 1.54.0)

Migrering **055** legger til tabellen `aktivitetslogg`. Ingen infrastrukturendring.
Loggen starter tom ved oppgraderingen — det som skjedde før, står ikke der. Den
finnes under **Innstillinger → Aktivitetslogg** (bare admin), og rader eldre enn ett
år slettes automatisk.

## Avslutte en organisasjon (nytt i 1.53.0)

Ingen migrering. Når en menighet sier opp: master-panelet → **Rediger** på
organisasjonen → **Last ned alle data (zip)** og gi fila til dem, **Suspender**,
og til slutt **Slett for godt** (skriv adressen for å bekrefte). Slettingen tar
også filene i `uploads/<id>/`, men ikke:

- **sikkerhetskopiene** — de har dataene til de byttes ut (`BEHOLD_DAGER` i
  `scripts/backup.sh`, 14 som standard);
- **nettstedet i aaPanel** for et eget domene — fjern det for hånd.

Nedlasting og sletting står i serverloggen («Utlevering: …», «Organisasjon … slettet
av master-admin …»).

## Redigere en organisasjon (nytt i 1.52.0)

Migrering **054** legger til tabellen `tenant_slug_historikk`. Ingen
infrastrukturendring. I master-panelet har hver organisasjon nå **Rediger**:
navn, adresse, visningsnavn, undertittel, kalenderdomene og møtelengde.

- **Bytter du adressen**, sendes lenker med den gamle videre til den nye (307) —
  også kalenderabonnementer og appen på hjemskjermen. Den gamle adressen kan aldri
  tas av en annen organisasjon.
- **Bruker organisasjonen SSO**, må den nye omdirigeringsadressen
  (`…/t/<ny adresse>/oauth/callback`) registreres hos Google/Microsoft etter
  byttet. Siden viser adressen. Organisasjoner med eget domene påvirkes ikke.
- **Visningsnavnet** (det brukerne ser) kan organisasjonens egen admin nå også
  endre under **Innstillinger → Merkevare**.

## Varsler på mottakerens språk (nytt i 1.49.0)

Migrering **053** legger til to kolonner på `varsler`. Ingen infrastrukturendring.
Varsler laget før oppgraderingen vises fortsatt på norsk; nye følger leserens
språk (Min konto → Språk).

## Feilloggen (nytt i 1.47.0)

Migrering **052** legger til tabellen `feillogg`. Ingen infrastrukturendring.
Etter oppgraderingen står uventede feil i **master-panelet → Feillogg** i stedet
for bare i serverloggen. Se innom av og til — og etter hver deploy. En feil du
har rettet, markerer du som løst; kommer den tilbake, er den ikke rettet.

## E-post etter 1.46.0

E-postoppsettet (Innstillinger → E-post) godtar nå bare vanlige e-postporter
(25, 26, 465, 587, 2525, 8025, 8465) og ingen interne adresser (localhost,
10.x, 192.168.x …). Bruker en organisasjon en e-posttjener på samme maskin
eller i samme interne nett, slutter e-posten deres å gå — sett da
`SMTP_TILLAT_INTERNE=1` i `.env` og start appen på nytt. «Send test-e-post»
sier fra om grunnen.

## Faste møter (nytt i 1.45.0)

Migrering **051** legger til tabellen `moteserier` og én kolonne på
`meetings`. Ingen infrastrukturendring. Møtene i en serie legges inn av
appen selv — et halvår fram når serien lages, og deretter av timesjobben
(samme rytme som kalendersynken, ett minutt etter oppstart og så hver time).
Loggen sier «La inn N møte(r) fra faste serier» når den gjør noe.

## Etter oppgraderingen

1. Logg inn og sjekk at versjonsnummeret nederst stemmer med `version` i
   `package.json`.
2. Åpne Innstillinger → Sanger og opprett en testsang med et akkordark.
3. Åpne et møte → Notestativ, og bekreft at akkordarket vises og lar seg
   transponere.
4. Sjekk at ICS-feeden fortsatt svarer (abonnementene til de frivillige
   bruker den).
5. Åpne Innstillinger → Visning og skru av det dere ikke bruker. Alt står på
   fra start. Den enkelte kan skjule mer for seg selv under Min konto.
6. Åpne **Min konto → Varsler på telefonen** og skru dem på. Du skal få et
   test-varsel med én gang. På iPhone må appen først legges til på
   hjemskjermen — kortet viser oppskriften.
7. Åpne Chat og send en melding til deg selv fra en annen konto — bekreft at
   den kommer fram uten å laste siden på nytt. Gjør den ikke det, blokkerer
   nginx trolig WebSocket-oppgraderingen på `/ws/chat` (samme krav som
   `/ws/live` har i dag).
8. **Løs PDF-feilen** hvis den fortsatt er der: last siden på nytt og kjør
   `grep "mangler på disk"` i loggen — appen skriver nå den fulle stien den
   lette i.

## Kjente forhold

- **`X-Forwarded-Proto` må videresendes av nginx.** Uten den tror appen at
  forespørselen er `http`, og innloggingscookien blir ikke satt over HTTPS.
  Dette har vært et reelt problem her før — se `CLAUDE.md`.
- **Gjelder ikke i Nodedash:** Nodedash sender `X-Forwarded-Proto` for alle domener, også egendomener. Punktene
  om `X-Forwarded-Proto` under gjaldt aaPanel.
- **Det samme gjelder HVERT egendomene.** Nettstedene appen lager i aaPanel
  for kundenes egne domener (Innstillinger → URL) setter `Host` riktig, men
  IKKE `X-Forwarded-Proto`. Appen tror da at alt på egendomenet kom over
  http. Kalenderlenkene på forsiden tåler det fra 1.43.3 (de bruker alltid
  https for en ekte vert), men invitasjons- og passordlenker i e-post og
  SSO-innlogging bygges fortsatt med det appen tror — SSO på et egendomene vil
  trolig feile med «redirect_uri mismatch». Rettes slik, per egendomene:
  aaPanel → Website → (domenet) → Reverse proxy → Conf, og legg til denne
  linjen inne i `location /`-blokken, ved siden av de andre
  `proxy_set_header`-linjene:

  ```
  proxy_set_header X-Forwarded-Proto $scheme;
  ```

  Lagre, og sjekk at forsiden på egendomenet viser `https://` i «Din
  personlige lenke».
- **Flere prosesser krever Redis** (fra 1.95). Uten `REDIS_URL` holder hver
  prosess live, chat, notestativet og intercomen i sitt eget minne, og
  tidsjobbene kjører i alle. Skru aldri på flere prosesser (eller PM2 cluster)
  uten `REDIS_URL`; se «Flere prosesser med Redis» øverst.
- **`Dockerfile`/`docker-compose.yml` er utdaterte.** De reflekterer fortsatt
  enkelt-kunde-arkitekturen fra før MySQL. Ikke bruk dem uten å oppdatere
  dem først.
