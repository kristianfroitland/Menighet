# Veikart

Status per 7. november 2026, v1.72.0. Erstatter `MANGLER.md` (sist oppdatert
i v1.7.0, og full av ting som er bygget for lenge siden).

Alt her er kontrollert mot koden, ikke skrevet etter hukommelsen. Står noe som
«mangler», finnes det ikke. Står noe under «Allerede gjort», er det bygget.

**Rekkefølgen følger én regel:** først det som kan ramme ALLE kunder på den
delte installasjonen, så det brukerne merker i dag, så det som trengs for å
selge til flere menigheter, og til slutt nye funksjoner.

**Størrelse:** S = under én arbeidsøkt · M = én til to økter · L = flere økter.
**⚑** = trenger en beslutning fra deg før det bygges.

---

## Fase 0 — Gjør nå (drift, ingen ny kode)

| | Hva | Hvorfor |
|---|---|---|
| ✓ | ~~**Deploy 1.55.1**~~ — **gjort 3. okt 2026** (migrering 047–056 kjørt i produksjonen) | 047 stoppet først på serverens eldre MariaDB; rettet i 1.55.1 |
| ✓ | ~~**`X-Forwarded-Proto` for hvert egendomene**~~ — Nodedash sender den for alle domener (fra flyttingen 17. okt) | |
| S | **Showflow inn i Vaktbikkja:** `Showflow=https://showflow.church/healthz` i `CHECKS` (Nodedash → vaktbikkje → Miljø) | Fra 1.61 svarer `/healthz` 503 når databasen er nede, ikke bare når prosessen er det. Nodedash melder selv fra når appen krasjer |
| ✓ | ~~**Én prøvegjenoppretting av en ekte dump**~~ — **gjort 31. okt 2026** med en dump lastet ned fra Nodedash rett før 1.64 (5 organisasjoner, 30 personer) | En sikkerhetskopi er ikke bevist før den er lest inn igjen |

---

## Fase 1 — Sikkerhet og stabilitet

Funnene fra sikkerhetsgjennomgangen 21. september. **Alle fire er rettet**
(1.43.1, 1.43.2, 1.44.0 og 1.46.0).

1. ~~**Kalenderimport uten grenser**~~ — **gjort i 1.44.0** (`src/tryggHenting.js`).
2. ~~**SMTP-testen som portskanner**~~ — **gjort i 1.46.0** (bare e-postporter,
   ingen interne adresser, koder i stedet for tjenerens tekst, grense på tester).
3. ~~**Personlige kalenderlenker som kan trekkes tilbake**~~ — **gjort i
   1.44.0** (egen nøkkel per person, «Lag ny lenke», admin slår av de gamle).
4. ~~**https for alle lenker på egendomener**~~ — **gjort i 1.46.0** (ekte domene
   uten `X-Forwarded-Proto` → https).
5. ~~**Feil som faktisk blir sett**~~ — **gjort i 1.47.0** (egen feillogg i
   master-panelet; ingen data ut av Norge). Mulig senere: feil fra nettleseren
   (JavaScript i notestativ/chat), og e-post til master-admin ved nye feil.
6. ~~**Master-admin: sesjon-revalidering**~~ — **gjort i 1.46.0**.

---

## Fase 2 — Det brukerne merker

1. ~~**Gjentakende møter**~~ — **gjort i 1.45.0** (faste møter: ukentlig,
   annenhver, månedlig; endre ett eller hele serien; stopp).
2. ~~**Søk**~~ — **gjort i 1.48.0** (møter, personer, sanger; datoer som «17. mai»).
3. ~~**Varsler på mottakerens språk**~~ — **gjort i 1.49.0** (bjelle, push og
   e-post).
4. ~~**Tilgjengelighet**~~ — **gjort i 1.50.0** (landemerker, hopp-lenke,
   ledetekster, knappenavn, kontrast, trykkflater, «?» forklart — med automatisk
   sjekk i `test-crawl`). Gjenstår: kontrast og trykkflater sjekkes ikke
   automatisk (krever at siden tegnes).
5. ~~**Mobil-finpuss**~~ — **gjort i 1.51.0** (bunnmeny med høyst fire faner +
   «Mer», møtets faner på én linje som kan dras, notestativet med sangen høyere
   opp).
   Fant på veien at «du er her»-markeringen og styringens rulling til aktivt
   punkt aldri hadde virket.
6. ~~**Mørk modus i hele appen**~~ — **gjort i 1.55.0** (automatisk etter
   telefonen, eller eget valg per person; merkefargen virker; negativ logo; utskrift
   alltid lys; kontrasten sjekkes automatisk i test-crawl).
7. ~~**Feilsider og 403/404 på brukerens språk**~~ — **gjort i 1.51.0** (én
   feilside, et slettet møte sier fra i stedet for en stum omdirigering, og
   innloggings-/SSO-/aaPanel-meldingene er oversatt). aaPanel-feilen lekket
   kontrollpanelets adresse til organisasjonens admin — lukket.
8. ~~**Sideinndeling i møtelista**~~ — **gjort i 1.51.0** (30 kommende og 20
   tidligere, «Vis flere»).
9. ~~**Klokkeslett i programmet og PDF-en på brukerens språk**~~ — **gjort i 1.66.0–1.66.1**
   (når hvert punkt begynner og «Ferdig ca.»; PDF-en følger språket, med en font som har polske og
   ukrainske tegn).
10. ~~**Øvelse før møtet, toppbilde og logo, flere tilganger på samme person**~~ — **gjort i
    1.67.0–1.68.0** (øvelsen med egne punkter og egen kalenderoppføring, og som egen PDF).
    **Gjenstår for øvelsen:** maler, faste møter, påminnelser og live-visningen.
11. ~~**Livestyringen**~~ — **gjort i 1.69.0** (klokke og tid igjen, kjapp endring, bare én styrer
    om gangen, sceneklokke, roller på ett møte, «Informasjon til alle som er med», og kalendersynken
    skriver ikke lenger over det som er endret i appen).
12. ~~**Valg under toppbildet og egen tekst på siste linje**~~ — **gjort i 1.71.0**.
13. ~~**Færre knapper på møtet og ingen blindveier som app på telefonen**~~ — **gjort i 1.71.1**
    («Under møtet»-meny; kryss og «Lukk» der menyen mangler; filer i eget vindu; sjekket av test-crawl).
    Ikke prøvd på en ekte iPhone, bare i nettleseren på 375 px.

---

## Fase 3 — For å selge til flere menigheter

1. **Personvernerklæring, vilkår og databehandleravtale** ⚑ (juss, ikke kode) —
   menigheter som kjøper vil be om en databehandleravtale. Dere behandler navn,
   e-post og telefon på deres vegne.
2. ~~**Avslutte en organisasjon: utlevering + sletting**~~ — **gjort i 1.53.0**
   (alle data som zip med filene, uten private samtaler/notater, designbestillinger
   og hemmeligheter; slett for godt når suspendert og adressen er skrevet inn).
   ⚑ Vil dere at utleveringen også skal ha designbestillinger eller private
   samtaler, er det en beslutning — i dag er grensen den samme som i admins
   CSV-eksport.
3. ~~**Master-admin: redigere en organisasjon etter opprettelse**~~ — **gjort i
   1.52.0** (navn, adresse, visningsnavn, kalenderdomene, møtelengde; gamle
   adresser sendes videre og kan ikke tas av andre; visningsnavnet også under
   Merkevare).
4. ~~**Aktivitetslogg**~~ — **gjort i 1.54.0** (møter, bemanning med navn,
   personer, roller/sanger/maler, innstillinger og dataeksport; på leserens språk;
   ett år). Mulig senere: endringer i selve kjøreplanen, og designbestillinger (de er
   private — ta det opp først).
5. **Selvbetjent oppstart og prøveperiode** (L) ⚑ — i dag oppretter du hver
   organisasjon for hånd i `/master`.
6. **Abonnement og fakturering** (L) ⚑ — egen samtale først. Ikke det samme som
   Giving (innsamling), men det er betaling, og valget (Stripe, faktura,
   Vipps) styrer mye.
7. ~~**Oppdatere salgssiden**~~ — **gjort i 1.57.0** (salgssiden er flyttet inn i appen, med
   alle funksjonene og integrasjonene, og prismodellen uten tall).
8. **App Store og Google Play** (M) ⚑ — Capacitor-skallet
   (`../moteplanlegger-app`) er klart, med ekte push. Apple kan avvise en app som
   bare pakker inn en nettside (retningslinje 4.2), så den bør ha noe
   nettsiden ikke har.
9. ~~**Innboks for kundehenvendelser og feilmeldinger**~~ — **gjort i 1.70.0** (kontaktskjemaet og
   «Rapporter en feil» som samtaler i `/master/innboks`, med en ferdig tekst til Claude). Ikke prøvd: ekte
   e-post ut fra innboksen.
10. **Språkvask** (ikke kode) — norsk og engelsk er skrevet med omhu. Dansk,
   svensk, tysk, spansk, polsk og ukrainsk bør leses av en med språket som
   morsmål før dere selger i de markedene. Kirkelige fagord («nattverd»,
   «forsanger», «kjøreplan») kan ha en mer naturlig form. Én fil per språk i
   `locales/`, ingen kodeendring.

---

## Fase 4 — Integrasjoner og nye funksjoner

1. ~~**EasyWorship-eksport**~~ — gjort i 1.56.0 (knapp på programsiden). Bygget ut
   fra fem ekte timeplaner fra EasyWorship 7.4.1.3. **Gjenstår: å åpne en fil i ekte
   EasyWorship på Windows** — kan ikke testes her. Mulig videre: knappen også for
   tekst-/skjermteknikeren (i dag bare admin/ansatt/møteleder, som programsiden),
   og menighetens eget tema i stedet for EWs standard.
2. ~~**Kontrollrommet**~~ — **gjort i 1.72.0** (styringen som app på PC eller Mac, sceneklokka i eget
   vindu på skjerm 2, og videre styring uten nett, sendt med riktig tid når nettet er tilbake; tastene og en
   fjernkontroll for presentasjoner virker). **Gjenstår:** prøve med ekte skjerm 2 og installering på Windows
   og Mac, og å endre punkter fra kontrollrommet (i dag i den vanlige styringen). Planen ligger i localStorage
   på maskinen til to dager etter møtet, også etter utlogging.
3. **ProPresenter / OBS / Bitfocus Companion** (M) — live-status inn i strømmen, eller «neste punkt» fra en
   Stream Deck. En Stream Deck som sender tastetrykk, virker allerede mot kontrollrommet.
4. **API og webhooks** (L) — grunnlaget for alt av integrasjoner fra andre.
5. **Varsler til Slack/Teams** (M).
6. **SMS-varsler** (M) ⚑ — for dem som ikke bruker appen eller e-post. Koster per
   melding.
7. **Import fra Planning Center** (M) — senker terskelen for menigheter som
   bytter.
8. **Ekte DNS-verifisering av egendomener** (M) — 1.43.1 hindrer at noen tar
   installasjonens eget navn, men ikke at noen skriver inn et domene de ikke rår
   over (ufarlig til DNS for det faktisk peker hit).

---

## Fase 5 — Showflow.church (besluttet 10. okt 2026)

Hele appen flyttes til **https://showflow.church**: salgssiden på `/`, en demo alle kan
prøve på `/demo`, og de ekte organisasjonene på `/t/<navn>` — også de som ligger på
teknikker.wlg.no i dag. Appen heter **Showflow** overalt. Leveres i trinn som hver kan
legges i drift for seg; ingenting flyttes før trinn 3.

1. ~~**Navnet Showflow og salgssiden i appen**~~ — gjort i 1.57.0. Salgssiden på `/`
   (engelsk) og `/no` (norsk), demoskjemaet på `/api/contact`, innloggingen med kontoen
   på `/logg-inn` (fra 1.64: e-post og passord, så organisasjonen — var «finn organisasjonen din»). Det gamle nettstedet (port 8787) kan slås av når showflow.church
   peker på appen (trinn 3).
2. ~~**Demo per besøkende**~~ — gjort i 1.58.0 (`/demo`, fire roller, sperrer, sletting
   etter 24 t, grenser per IP og totalt). `trust proxy` er strammet inn til `loopback`.
3. ~~**Flyttingen**~~ — gjort i 1.59.0 (`GAMLE_DOMENER` → `BASE_URL`, kalenderfeeden svarer
   fortsatt på den gamle adressen). Fremgangsmåten i Nodedash står i DEPLOY.md. Den er i drift når
   domenene er flyttet.
4. ~~**Ressursbruk per organisasjon i master-panelet**~~ — gjort i 1.60.0
   (`/master/ressursbruk`: lagring, høyest samtidig per måned og siste 30 dager, tillegg,
   CSV til fakturering). Neste naturlige steg er priser og betaling (⚑).

5. ~~**Moduler per organisasjon**~~ — gjort i 1.63.0 (åtte moduler som MSP-admin slår av og på i
   `/master`, og kundens admin kan skjule mer; av = skjult og stengt, dataene beholdes). Grunnlaget for
   å selge deler av Showflow, f.eks. bare Design eller bare Bemanning.

**Prismodell** (besluttet): ikke per bruker — ubegrenset antall personer. Betales etter
lagring, samtidig bruk/ytelse og tillegg (eget domene, SSO). Ingen tall på siden ennå.

⚑ Fortsatt beslutninger: selvbetjent registrering, betaling, vilkår/personvern/
databehandleravtale (Fase 3).

---

## Teknisk gjeld (flettes inn underveis)

- **`tenant_smtp_config` er ubrukt fra 1.65** og har kundenes gamle innstillinger, også krypterte passord. Fjern
  tabellen med en migrering når ingen savner dem.
- **SSO kjenner igjen folk på e-posten.** 1.64.1 krever at adressen er bekreftet, men Microsoft sier at
  e-posten ikke bør avgjøre tilgang i det hele tatt: den kan endres og brukes om igjen. Neste steg er å knytte
  raden i `users` til leverandørens faste id (`tid`+`oid`, Googles `sub`) ved første innlogging, og bare bruke
  e-posten til den første koblingen. Krever en migrering.
- **Flere sider henter ALLE møtene** med kjøreplan og bemanning
  (`meetingsRepo.hentAlle`): forsiden, kalenderfeeden, søndagsskolen og
  møteredigeringen («kopier fra»). Møtelista er gjort om i 1.51; de andre merkes
  først når en menighet har flere hundre møter.
- **Testdekning:** ~~`mote.js` og `adminSanger.js`~~ — **gjort i 1.62.0** (`test-redigering`,
  hvert skjema; fant fem feil; fra 1.69–1.72 også styringen og kontrollrommets synk). Fortsatt uten egne tester: `ws`, `oauth`, `mailer`,
  `paaminnelser`, `kalenderimport` og `tofaktor`. Neste kandidater med mange
  skjemaer: `adminUsers.js`, `adminOppsett.js`, `moteVisning.js`, `adminSondagsskole`/matsidene.
- ~~**Crawleren inn i repoet**~~ — **gjort i 1.46.0** (`npm run test-crawl`, med i
  `npm test`; fant to feil på første kjøring). Sikkerhetssondene er skrevet om til
  tester i `test-tilgang`/`test-sikkerhet` etter hvert som funnene ble rettet.
- ~~**Git og CI**~~ — **gjort i 1.61.0.** Git er i bruk (en push til Nodedash er utrullingen),
  og `npm test` kjører før hver push dit (git-kroken `scripts/git-hooks/pre-push`, på
  nøyaktig commiten som skal ut). En egen CI-tjener trengs ikke så lenge alle pusher kommer
  fra samme maskin; kommer det flere utviklere, flytt kroken til Gitea Actions.
- **146 000 tegn JavaScript inne i malene** → egne filer i `public/`, som kan
  caches og gir en strengere innholdssikkerhetspolicy.
- ~~**Statiske filer har `max-age=0` og komprimeres ikke**~~ — **gjort i 1.61.0**
  (komprimering i appen, siden nginx i Nodedash bare komprimerer HTML; CSS og JS med avtrykk
  i adressen og et år i nettleseren).
- **`Dockerfile`/`docker-compose.yml` er utdaterte** (fra før MySQL).
- **Express 4 → 5** — ikke akutt, 0 kjente sårbarheter i dag. (Nodemailer 9 → 10 er
  gjort i 1.56.0, på grunn av fem sårbarheter.)
- **Appen antar én prosess** (live-visningens klientliste, takstgrensen,
  notestativ-synk). Greit nå, men må løses før flere instanser.
- **SSO er aldri testet mot ekte Google/Microsoft** — krever at noen setter opp en
  ekte app-registrering.
- **Skriptene i nettleseren har ingen automatiske tester:** styringens og kontrollrommets skript, dra-og-slipp i
  kjøreplanen og innboksens samtaler er prøvd for hånd. Et verktøy som kjører en ekte nettleser i testene
  (for eksempel Playwright) ville dekket dem.

---

## Allerede gjort

Står her så det ikke dukker opp på nytt i en liste over hva som mangler:
bytteforespørsler · legg til på hjemskjerm · kom-i-gang-sjekkliste for nye
menigheter · invitasjoner på e-post · glemt passord · egen logo og farger ·
egendomener med automatisk nettsted/SSL · CSV-eksport · e-postpåminnelser · push
på telefon · tofaktor · svar ja/nei på vakter · bemanningsmatrise · foreslå
bemanning · sangbibliotek med arrangementer · ChordPro-akkordark, transponering og
Nashville-tall · notestativ med leder/følger og presentasjonsvisning · egen
toneart per person · CCLI-rapport · chat per møte og direkte · søndagsskole ·
besøkstall · designbestillinger · matplanlegging · åtte språk · kalenderknapper
per tjeneste · personlige kalenderlenker · faste møter · søk · varsler og e-post på
mottakerens språk · tilgjengelighet · mobil-finpuss · feilsider på brukerens språk
· møtelista i biter · master-admin redigerer organisasjoner (med videresending fra
gamle adresser) · utlevering og sletting av en organisasjon · aktivitetslogg · mørk modus · alle fire sikkerhetsfunn
(egendomene, sesjon, kalenderimport, SMTP) · master-admin-revalidering · https på
egendomener · `test-crawl` · EasyWorship-eksport · navnet Showflow og salgssiden i appen ·
demo per besøkende · flyttingen til showflow.church · ressursbruk per organisasjon · helsesjekk
som ser databasen · prøvegjenoppretting · testene før hver push · komprimering og hurtigbuffer
for statiske filer · skjematester for møteredigeringen og sangbiblioteket · moduler per organisasjon ·
én konto på tvers av organisasjoner (innlogging og valg på showflow.church) · SSO krever bekreftet e-post ·
Cloudflare foran appen · all e-post gjennom smtp2go · klokkeslett i programmet · PDF-en på brukerens språk ·
øvelse før møtet · toppbilde og logo på planene · flere tilganger på samme person · bare én styrer om gangen ·
sceneklokke · roller på ett møte · informasjon til alle som er med · innboks for henvendelser og feilmeldinger ·
valg under toppbildet · egen tekst på siste linje · «Under møtet»-meny · ingen blindveier som app på telefonen ·
kontrollrommet (skjerm 2 og uten nett).

---

## Beslutninger som trengs fra deg

1. **Betaling:** hvordan skal kundene betale, og hvor mye? (egen samtale)
2. **Oppstart:** selvbetjent registrering, eller fortsatt manuelt via `/master`?
3. **App Store:** satse nå, eller vente?
4. ~~**Feillogging**~~ — egen løsning valgt (1.47.0).
5. **SMS:** verdt kostnaden?
6. ~~**Git**~~ — i bruk fra flyttingen til Nodedash, med testene før hver push (1.61).
7. **Utleveringen:** skal designbestillinger og private samtaler være med når en menighet
   sier opp? (I dag ikke.)

## Anbefalt neste

Fase 0–2 og Fase 5 er ferdige. Det som gjenstår uten en beslutning fra deg:

1. **Drift (5 minutter, ingen kode):** Showflow inn i Vaktbikkja (Fase 0).
2. **Prøve for hånd:** kontrollrommet med ekte skjerm 2 og installert på Windows og Mac, EasyWorship-fila i
   ekte EasyWorship, og app-modus på en ekte iPhone.
3. **Teknisk gjeld:** sidene som henter alle møtene, JavaScript ut av malene (strengere
   innholdssikkerhetspolicy), og de samme skjematestene for personer, oppsett og møtesiden.
4. **Integrasjoner (Fase 4):** Bitfocus Companion/ProPresenter/OBS, API og webhooks,
   Slack/Teams, import fra Planning Center, DNS-verifisering av egendomener.

Det neste store steget for salg er **priser og betaling** — det trenger en egen samtale (⚑).
