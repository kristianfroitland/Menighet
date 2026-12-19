# Veikart

Status per 30. november 2026, v1.98.0. Erstatter `MANGLER.md` (sist oppdatert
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
| ✓ | ~~**Showflow inn i Vaktbikkja**~~ — `Showflow=https://showflow.church/healthz` har stått i `CHECKS` siden domeneflyttingen i oktober (bekreftet 13. nov 2026) | Fra 1.61 svarer `/healthz` 503 når databasen er nede, ikke bare når prosessen er det. Nodedash melder selv fra når appen krasjer |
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
   master-panelet). Nye og gjenåpnede feil samles i e-postvarsler til master-admin (migrering 083).
   Notestativet og chatten rapporterer også ufangede JavaScript-feil med feiltype og kodeplassering.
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
    1.67.0–1.68.0** (øvelsen med egne punkter og egen kalenderoppføring, og som egen PDF). Maler, faste møter og
    påminnelsen på e-post tar den med fra **1.74.0**, og live-visningen, styringen, sceneklokka og kontrollrommet fra **1.75.0**
    (bryteren «Møtet | Øvelsen»), og «Start <møtet> →» på det siste punktet i øvelsen går rett over fra **1.76.0**. Notestativet viser øvelsens sanger fra **1.87.0**.
11. ~~**Livestyringen**~~ — **gjort i 1.69.0** (klokke og tid igjen, kjapp endring, bare én styrer
    om gangen, sceneklokke, roller på ett møte, «Informasjon til alle som er med», og kalendersynken
    skriver ikke lenger over det som er endret i appen).
12. ~~**Valg under toppbildet og egen tekst på siste linje**~~ — **gjort i 1.71.0**.
13. ~~**Færre knapper på møtet og ingen blindveier som app på telefonen**~~ — **gjort i 1.71.1**
    («Under møtet»-meny; kryss og «Lukk» der menyen mangler; filer i eget vindu; sjekket av test-crawl).
    Ikke prøvd på en ekte iPhone, bare i nettleseren på 375 px.
14. **Emoji i PDF-en blir en firkant** (S–M) — fonten i PDF-en (Liberation Sans fra 1.66.1) har ingen emoji,
    så «Julefest 🎄» i en møtetittel blir en tittel med en tom firkant bak. Det gjelder alt brukerne skriver som
    havner i PDF-en: menighetens navn, tittelen, punktene, informasjonsboksen, personer og roller. Programsiden,
    utskriften fra nettleseren og live-visningen viser emojien som før. To veier: **a)** ta bort tegnene fonten
    mangler før teksten tegnes (S, ingen ny fil), eller **b)** en egen emojifont i svart-hvitt ved siden av (M:
    pdfkit bytter ikke font midt i en tekst av seg selv, så teksten må deles i biter, og linjebrytingen må
    fortsatt stemme; fargeemoji kan ikke pdfkit tegne). Kinesisk og arabisk gir også firkanter, men er ikke blant
    appens åtte språk. test-redigering sjekker i dag at en tittel med «中文 🎵» gir en PDF med firkanter og ikke
    en feil, så den sjekken må endres med det som velges.

---

## Fase 3 — For å selge til flere menigheter

1. **Personvernerklæring, vilkår og databehandleravtale** ⚑ (juss, ikke kode) —
   menigheter som kjøper vil be om en databehandleravtale. Dere behandler navn,
   e-post og telefon på deres vegne. **Skrevet og bygget i 1.90.0** (14. nov 2026): de tre dokumentene på norsk og
   engelsk i `juss/`, som sider på showflow.church, med lenker fra salgssiden, demoen, bunnteksten og kontaktskjemaet,
   og godkjenning ført på organisasjonen når prøveperioden startes. **De er utkast** og vises ikke før de publiseres
   (status og dato øverst i hver fil). **Gjenstår før publisering:** gjennomlesing av en jurist; hvor lenge serverloggene
   beholdes (ett åpent punkt i personvernerklæringen); betalingsfrist og fakturering når prismodellen er bestemt (ett åpent
   punkt i vilkårene); databehandleravtale med SMTP2GO; og eventuelt «Keep Yearly» = 0 i Proxmox, så slettede opplysninger
   er ute av sikkerhetskopiene etter tre måneder i stedet for 14. **Gjenstår etterpå:** eksisterende kunder (laget for
   hånd) har ikke godtatt i appen, så de må få avtalen på e-post, eller appen må få en «godta vilkårene»-side for admin.
2. ~~**Avslutte en organisasjon: utlevering + sletting**~~ — **gjort i 1.53.0**
   (alle data som zip med filene, uten private samtaler/notater, designbestillinger
   og hemmeligheter; slett for godt når suspendert og adressen er skrevet inn).
   **Besluttet 14. nov 2026:** designbestillinger og private samtaler skal IKKE være med i
   utleveringen. Grensen er den samme som i admins CSV-eksport.
3. ~~**Master-admin: redigere en organisasjon etter opprettelse**~~ — **gjort i
   1.52.0** (navn, adresse, visningsnavn, kalenderdomene, møtelengde; gamle
   adresser sendes videre og kan ikke tas av andre; visningsnavnet også under
   Merkevare).
4. ~~**Aktivitetslogg**~~ — **gjort i 1.54.0** (møter, bemanning med navn,
   personer, roller/sanger/maler, innstillinger og dataeksport; på leserens språk;
   ett år). Aktivitetsloggen har også et kjøreplanfilter for endringer i møtet og øvelsen.
   Mulig senere: designbestillinger (de er private, så avklar det først).
5. **Selvbetjent oppstart og prøveperiode** (L) — **besluttet 7. nov 2026:** «Bestill en demo» skal lage en
   prøveorganisasjon med det de fyller inn og sende innlogging, som stopper av seg selv etter 30 dager hvis du
   ikke har gjort den om til lisens. Valgt samme dag: organisasjonen lages først når de har bekreftet e-posten
   (lenken setter passordet); etter 30 dager stoppes den, og dataene slettes etter 60 dager til hvis den ikke blir
   lisens; påminnelse på e-post 7 dager og 1 dag før, og varsel i innboksen; alt utenom eget domene. **Gjort i 1.73.0**
   (migrering 072, `src/proveperiode.js`). Betaling er fortsatt manuelt: MSP-admin gjør prøven om til lisens i /master.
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
10. **Språkvask** — **første runde gjort i 1.73.0** (maskinell gjennomgang og rettelser: tysk «du» overalt og ingen
   ugrammatiske «Treffen…»-sammensetninger, dansk «prøve» om øvelsen, polsk uten hankjønnsformer, ukrainsk apostrof,
   eksempeladresser på landets domene). **Gjenstår:** en gjennomlesing av en med språket som morsmål før dere selger i
   de markedene. Tysk «Treffen» om et møte kan være bedre som «Gottesdienst» eller «Veranstaltung», og kirkelige fagord
   («forsanger», «kjøreplan») kan ha en mer naturlig form. Én fil per språk i `locales/`, ingen kodeendring. **1.95.0:** engelsk gjennomgått tekst for tekst (ett ord for hvert begrep: «service», «run sheet», «assignment»), og
   språkark (`scripts/sprakark.js`) for norsk og engelsk ligger klare til en med morsmålet. Kristian leste begge 21. nov uten rettelser,
   og fra 1.95.1 er det «run sheet» også på salgssiden. **Gjenstår:** en med engelsk som morsmål, og de seks andre språkene.

---

## Fase 4 — Integrasjoner og nye funksjoner

1. ~~**EasyWorship-eksport**~~ — gjort i 1.56.0 (knapp på programsiden). Bygget ut
   fra fem ekte timeplaner fra EasyWorship 7.4.1.3. **Importen er prøvd av brukeren i
   EasyWorship på Windows.** Tildelte skjermteknikere kan laste ned fra møtesiden når
   rollen har EasyWorship-tilgang og kjøreplanen er publisert (migrering 084).
   Mulig videre: menighetens eget tema i eksporten.
2. ~~**Kontrollrommet**~~ — **gjort i 1.72.0** (styringen som app på PC eller Mac, sceneklokka i eget
   vindu på skjerm 2, og videre styring uten nett, sendt med riktig tid når nettet er tilbake; tastene og en
   fjernkontroll for presentasjoner virker). Installert og med sceneklokka på skjerm 2 virket det på Mac
   (7. november). Fra **1.79.0** er kontrollrommet den eneste styringen (den gamle styringssiden sender dit), med «Endre» og «Nytt punkt».
   **Gjenstår:** prøve det samme på Windows. Planen ligger i localStorage
   på maskinen til to dager etter møtet, også etter utlogging.
3. **ProPresenter / OBS / Bitfocus Companion** (M) — ~~Stream Deck via Companion~~ **gjort i 1.77.0** (personlig nøkkel
   under Min konto, `/t/<navn>/api/v1/live`: status og Neste/Forrige/Stopp/±tid). ~~OBS-kilde~~ **gjort i 1.80.0**
   (`/api/v1/obs?nokkel=…`, gjennomsiktig felt med punktet og tiden). **Gjenstår:** ProPresenter (via Companion, som har en egen modul
   for det). Ikke prøvd i ekte Companion eller OBS. **1.96.0:** live-API-et er dokumentert (`/api-docs`), og en egen
   Showflow-modul til Companion ligger klar i `../companion-module-wlgmedia-showflow/` (knapper, variabler, farger, ferdige
   knapper; testet mot en ekte lokal Showflow). ⚑ **Gjenstår:** prøve den i ekte Companion, og om den skal publiseres hos
   Bitfocus (eget GitHub-repo og deres gjennomgang) eller deles som fil.
4. ~~**API og webhooks**~~ — **gjort i 1.91.0** (organisasjonens nøkler med omfang, lese-API for møter, bemanning, personer og
   sanger, og signerte webhooks med nye forsøk; dokumentasjon på `/api-docs`). ~~Skriving gjennom API-et~~ **gjort i 1.98.0**
   (lage og endre møter, bemanning, kjøreplanens punkter og sangbiblioteket med tekst; valgt av brukeren 30. nov 2026 for Lys).
   **Gjenstår:** knappen i Lys som sender sangene og kjøreplanen (venter på at den andre økten i Lys er ferdig), hendelser for
   kjøreplanendringer og personer, og å prøve det mot en ekte mottaker på nett.
5. **Varsler til Slack/Teams** (M) — bygger på webhookene fra 1.91: Slack og Teams vil ha sitt eget format, så det
   trengs et valg av format per webhook.
6. **SMS-varsler** (M) ⚑ — for dem som ikke bruker appen eller e-post. Koster per
   melding.
7. **Import fra Planning Center** (M) — senker terskelen for menigheter som
   bytter.
8. **Ekte DNS-verifisering av egendomener** (M) — 1.43.1 hindrer at noen tar
   installasjonens eget navn, men ikke at noen skriver inn et domene de ikke rår
   over (ufarlig til DNS for det faktisk peker hit).
9. **Tidsbruk over flere møter** (M) — ~~tidsbruken per møte~~ er **gjort i 1.97.0** (når hvert punkt startet og sluttet,
   mot planen da punktet startet, siden «Tidsbruk» under «Under møtet»). Valgt av brukeren 29. nov 2026: oversikten over
   flere møter kommer senere, f.eks. hvilke punkter som pleier å sprekke, og snittet for samme slags møte. Tidene finnes
   bare for møter kjørt fra 1.97.0.
10. ~~**Beskjed til scenen**~~ — **gjort i 1.97.0** (fra kontrollrommet til sceneklokka, med størrelse, farge og plassering,
   også uten nett). Ikke prøvd på en ekte sceneskjerm.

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

## Fase 6 — Fra bug- og UX-testen 9. november 2026 (v1.83.0)

Funnet ved å gå gjennom appen i nettleseren som admin og som frivillig, på mobil (375 px) og PC, i en demo med
realistiske data, og ved å lese gjennom koden fra 1.81–1.83. Størrelse som over (S/M/L).

**A. Feil som bør rettes nå**

1. ~~**«Prøv som …» på den engelske demosiden ga en feilside**~~ — **rettet i 1.83.1:** språklista
   (`tilgjengeligeSprak()` gir `{kode, navn}`) gikk inn i `acceptsLanguages` som objekter. Gjaldt alle som ikke kom fra den
   norske siden, **siden 1.58** (18. okt). Ny test i test-sikkerhet (engelsk demo, tysk nettleser). Sjekk /master/feil i
   produksjonen for hvor mange som har truffet den. (S)
2. ~~**«@navn» står på norsk i alle språk**~~ — **rettet i 1.83.1** (`mote.omtaleEksempel`, og test-oversettelser feiler på et
   hardkodet «@navn»).
3. ~~**Flertall**~~ — `t(nøkkel, { n })` velger entall og flertall i de ni tellemeldingene. Polsk og ukrainsk
   bruker også språkenes egne tallformer («3 spotkania», «21 зустріч»). **Gjenstår:** flere tekster har fortsatt «(er)».
4. ~~**En åpen live-tilkobling får ikke vite om en ny rolle**~~ — **rettet i 1.83.1** (`sjekkTilkoblede` i ws.js hvert
   minutt). Gjennomgangen fant også at live og chat ikke sjekket om personen fortsatt var aktiv: en deaktivert person kunne
   koble til igjen med et token som varer i seks timer. Rettet samtidig.

**B. Det den frivillige merker (størst verdi)** — **gjort i 1.84.0** (migrering 080):

5. ~~**Forsiden: rolle og svar rett i lista**~~ — rollen og svaret på hver rad, «Ja» og «Kan ikke» (spør først) rett der
   (`POST /mote/:id/svar` med `tilbake=forside`).
6. ~~**«I dag»-kort på møtedagen**~~ — møtet eller øvelsen i dag, rollen, og knapper til live, notestativet (musikere),
   intercomen (når personen har en kanal) og kontrollrommet (den som styrer).
7. ~~**Hovedknappen etter rolle**~~ — `staffing_roles.er_musikerrolle`, krysses av under Roller (med modulen Sanger).
8. ~~**Møtesiden er lang på mobil**~~ — notatet per punkt bak «Mitt notat», åpent når det står noe der.
9. ~~**Svarstatus som ord**~~ — «Ikke svart» og «Avbud» ved navnene; bekreftet er fortsatt ✓.
10. ~~**«Datoer» er fravær**~~ — heter nå «Fravær» og viser de fem neste vaktene øverst.
11. ~~**Kalenderlenken er gjemt nederst**~~ — kortet står øverst til kalenderen har hentet feeden (`users.kalender_hentet`),
    med «Ikke nå» (huskes i nettleseren).

**C. Den som planlegger og styrer** — **gjort i 1.85.0:**

12. ~~**Kjøreplanen på mobil**~~ — én rad per punkt (håndtak, punktet, pilene oppå hverandre), «Slett punktet» under «Endre» og
    spør først (`.punkt-slett`).
13. ~~**Møtemenyen bryter over to linjer**~~ — alltid én rad under 600 px; bare «Under møtet» brytes inni knappen. Tysk heter «Im Treffen».
14. ~~**Overskriften på redigeringssiden er «Admin»**~~ — organisasjonens navn på alle åtte admin-sidene.
15. ~~**Matrisen på telefon**~~ — kort per møte under 600 px, ren CSS (`data-rolle` på cellene).
16. ~~**Live før start**~~ — starttiden, nedtelling de siste 12 timene, og det første punktet (`visForStart` i moteLive.ejs).

**D. Intercom videre**

17. **Prøv på ekte utstyr** — første prøve på iPhone som app (9. nov) ga ingen lyd fra mikrofonen; 1.84.1 tar opp på en måte iPhone
    tåler. **Virket på to iPhoner som app 15. nov** (under prøven uten internett). **Gjenstår:** Android, iPhone i Safari-fanen, med
    skjermen låst, push-varsel ved aktivitet, og basestasjonen med lydkort mot det kablede anlegget. Mål forsinkelsen. Og fra
    1.97.0: at intercomen kobler seg opp igjen av seg selv etter at telefonen har sovet (brukeren måtte «av og til refreshe siden»;
    rettet og prøvd i Chrome, ikke på en ekte telefon).
18. ~~**iPhone: lyden stopper når skjermen låses**~~ — **gjort i 1.86.0:** på telefon står det hva som gjelder (skjermen holdes
    på, eller «Hold skjermen på» når telefonen ikke tillater det), og «Lyden var av …» når du kommer tilbake etter at lydmotoren
    har stått. **Gjenstår (⚑ App Store):** en app-innpakning, hvis låst skjerm blir et problem i praksis. En nettside kan ikke
    spille lyd med låst skjerm på iPhone.
19. ~~**Basestasjonens oppsett lagres bare i nettleseren**~~ — **gjort i 1.86.0** (migrering 081): navngitte oppsett på
    organisasjonen, hentet av seg selv på en ny maskin, og lydkortet funnet igjen på navnet.
20b. ~~**Intercom uten internett**~~ — **gjort i 1.89.0** (valgt av brukeren 13. nov 2026: direkte mellom enhetene): enhetene
    lenker seg til hverandre mens nettet virker, og lyden går direkte på lokalnettet når serveren ikke svarer. Også
    basestasjonen. **Prøvd av brukeren 15. nov 2026** med to iPhoner som app på kirkens wifi: virket. **Gjenstår:** Android og
    basestasjonen på et ekte nett, og eventuelt en lokal sentral i kirken (⚑) hvis reserven ikke holder: den ville også latt nye
    koble seg til uten internett.

20c. ~~**Tilgang til kanaler med roller**~~ — **gjort i 1.92.0** (ønsket av brukeren 16. nov 2026): roller på en kanal gir tilgang til
    dem som har rollen som vanlig rolle eller står i den i dag. Samtidig rettet: ny tilgang synes med én gang, og en ny kanal lyttes på.
20d. ~~**Egne intercomkanaler på et møte**~~ — **gjort i 1.93.0** (ønsket av brukeren 16. nov 2026): kanaler laget under «Rediger» på
    møtet, med rollene på møtet, synlige for bemanningen på møtedagen og øvelsesdagen. De faste kanalene står som før.
20e. ~~**Redigeringen av et møte er lang å bla i**~~ — **gjort i 1.94.0** (ønsket av brukeren 16. nov 2026): kjøreplanen og øvelsen er
    bokser på redigeringen, med hver sin side. Neste steg hvis den fortsatt er lang: bemanningen på samme måte.

**E. Salg og demo** — **gjort i 1.85.0:**

20. ~~**Demoen har ingen intercomkanaler**~~ — tre kanaler (to bare for dem som er lagt til) og én kjøreplan som utkast, nevnt i
    rollebeskrivelsene på /demo.
21. ~~**Knappene på /demo står skjevt**~~ — like høye i fire kolonner.

**F. Teknisk** — **gjort i 1.85.0:**

22. ~~**Søkets «sist brukt» røper en sang i et utkast**~~ — bare publiserte for dem som ikke redigerer møter.
23. ~~**Test salgssiden og demoen på flere språk**~~ — test-crawl: salgssiden, /demo med ulike nettlesere, en engelsk demo fra en
    tysk nettleser (hver side) og prøvelenken. Fant to feil: prøveperioden var norsk også for den som registrerte seg på engelsk
    (siden, appen og standardrollene), og en nettleser uten språkønske (`*`) fikk en dansk demo. Begge rettet.

## Fase 7 — Lys i Showflow (besluttet 30. november 2026)

Lys (presentasjons- og avspillingsprogrammet, eget repo i `../../presentasjonsprogram mac:windows/`) og Showflow skal bli
én pakke som virker sømløst. Lys heter fortsatt Lys. Valgt av brukeren 30. nov 2026:

- **Sangene:** ett felles bibliotek i Showflow. Lys har en kopi på maskinen (virker uten nett), og endringer går begge veier.
  Siste endring vinner, med sikkerhetskopi. En innlogget Lys får sangtekstene (lese-API-et gir dem fortsatt aldri ut).
- **Kjøreplanen:** Showflow er fasit. Lys åpner møtet fra Showflow, og en endring i den ene vises i den andre med én gang.
  Det Lys trenger og Showflow ikke har (video, bilder, PowerPoint, bakgrunner), lagres på punktet som Lys-oppsett. Uten nett
  jobber Lys videre og sender når nettet er tilbake.
- **Mediene:** blir på Lys-maskinen. Showflow vet hvilke filer et punkt bruker, og Lys sier fra før møtet når en fil mangler.
- **Produktet:** Lys er en modul (tillegg) som MSP-admin slår på per menighet, lastes ned fra showflow.church/lys, og virker
  uten innlogging som et enkelt presentasjonsprogram. Det felles kommer bare med Showflow.
- **Helt uten nett** (krav fra brukeren): Lys skal virke fullt ut om nettet forsvinner, også midt i et møte. Alt Lys trenger
  for å vise (sangene med tekst, kjøreplanen for møtet, Lys-oppsettet og mediene), ligger på maskinen. Innloggingen husker
  Lys, så den kan åpnes uten nett. Endringer gjort uten nett står i kø og sendes når nettet er tilbake. Nettet brukes bare
  til å synkronisere, aldri til å vise. Hvert trinn prøves med nettet tatt bort.
- **Innloggingen** (valgt av meg, kan endres): «Logg inn med Showflow» i Lys. Nettleseren åpnes, personen godkjenner der, og
  maskinen står under Min konto, der den kan kobles fra. API-nøklene forsvinner fra Lys. Lys får det personen får i
  kontrollrommet: admin, ansatt og møteleder (sangene kan bare admin og ansatt endre, som i appen).

Trinn (hvert er en utgave som kan legges ut for seg):

1. ~~**Showflow 1.99:**~~ **gjort i 1.99.0:** modulen «Lys» (av som standard), «Logg inn med Showflow» for apper
   (godkjenning i nettleseren, maskinene under Min konto), og app-API-et: møtene, kjøreplanen, sangene med tekst og
   endringer siden sist, og de samme skriverutene som skrive-API-et med personens tilgang.
2. **Lys 0.8:** «Logg inn med Showflow», velg møte fra lista, og det felles sangbiblioteket (kopi på maskinen, begge veier).
3. **Showflow 1.100 + Lys 0.9:** kjøreplanen live begge veier (WebSocket), Lys-oppsett på punktene, og kø uten nett.
4. **Mediene:** Showflow viser hvilke filer et punkt bruker; Lys sjekker dem før møtet.
5. **Pakken:** ~~nedlasting på showflow.church/lys og Lys på salgssiden~~ **gjort i 1.100.0** (filene og oppdateringene ligger
   fortsatt på lys.wlg.no; showflow.church sender videre). **Gjenstår:** «Åpne i Lys» på møtesiden, og å nevne «Logg inn med
   Showflow» og det felles biblioteket på sidene når Lys 0.8 er ute (sidene lover bare det Lys 0.7.8 gjør).
6. **Windows** følger Mac i hvert trinn så langt Windows-utgaven er kommet.

## Teknisk gjeld (flettes inn underveis)

- ~~**Fjerne `tenant_smtp_config`**~~ — migrering 082 fjerner tabellen med de gamle SMTP-innstillingene,
  inkludert passord. E-post har gått gjennom smtp2go siden 1.65.
- ~~**SSO kjenner igjen folk på e-posten**~~ — **gjort i 1.73.0** (migrering 071, `user_sso_koblinger`: Googles
  `sub` og Microsofts `tid:oid`, koblet ved første innlogging; admin kan fjerne koblingen).
- ~~**Flere sider henter ALLE møtene**~~ — **gjort i 1.73.0** (`hentKommende`, `hentForPerson`, `hentKopierbare`).
- **Testdekning:** ~~`mote.js` og `adminSanger.js`~~ — **gjort i 1.62.0** (`test-redigering`); ~~personsiden, oppsettet og
  møtesiden~~ — **gjort i 1.73.0** (`test-skjema`); ~~skriptene i nettleseren~~ — **gjort i 1.73.0** (`test-nettleser`, Chrome via
  playwright-core); ~~påminnelsene, kalenderimporten og tofaktor~~ — **gjort i 1.74.0** (`test-bakgrunn`); ~~skjemaene for
  søndagsskolen, roller, maler og design~~ — **gjort i 1.88.0** (`test-skjema`, som også sender hvert skjema med for lange tekster,
  for store tall og id-er som ikke er tall: runden fant at feilsiden ikke kom fram). ~~Nettlesertester for samtalene i innboksen og
  mer av notestativet~~ — **gjort i 1.89.0** (fant to feil i notestativet). (`ws` prøves av test-sikkerhet, test-redigering og
  test-skjema med ekte tilkoblinger.)
- ~~**Crawleren inn i repoet**~~ — **gjort i 1.46.0** (`npm run test-crawl`, med i
  `npm test`; fant to feil på første kjøring). Sikkerhetssondene er skrevet om til
  tester i `test-tilgang`/`test-sikkerhet` etter hvert som funnene ble rettet.
- ~~**Git og CI**~~ — **gjort i 1.61.0.** Git er i bruk (en push til Nodedash er utrullingen),
  og `npm test` kjører før hver push dit (git-kroken `scripts/git-hooks/pre-push`, på
  nøyaktig commiten som skal ut). En egen CI-tjener trengs ikke så lenge alle pusher kommer
  fra samme maskin; kommer det flere utviklere, flytt kroken til Gitea Actions.
- ~~**Strengere innholdssikkerhetspolicy**~~ — **gjort i 1.73.0** med en engangskode per side i stedet for å flytte
  skriptene: bare filer fra appen og skript med kode kjøres, og onclick og lignende i attributtene er skrevet om
  (`public/handlinger.js`). Skriptene ligger fortsatt i malene, så de caches ikke; å flytte dem er nå bare ytelse.
- ~~**Statiske filer har `max-age=0` og komprimeres ikke**~~ — **gjort i 1.61.0**
  (komprimering i appen, siden nginx i Nodedash bare komprimerer HTML; CSS og JS med avtrykk
  i adressen og et år i nettleseren).
- ~~**`Dockerfile`/`docker-compose.yml` er utdaterte**~~ — **skrevet om i 1.73.0** (Node 20, MariaDB 11.8, migreringer ved
  oppstart, volum for uploads). **Ikke bygget:** Docker finnes ikke på utviklingsmaskinen.
- ~~**Express 4 → 5**~~ — **gjort i 1.73.0** (5.3.0; `req.body` er et tomt objekt når ingen parser tok forespørselen, som før). (Nodemailer 9 → 10 er
  gjort i 1.56.0, på grunn av fem sårbarheter.)
- ~~**Appen antar én prosess**~~ — **gjort i 1.95.0** (ønsket av brukeren 21. nov 2026): med Redis (`REDIS_URL`) kjører den i flere
  prosesser på samme maskin, og Nodedash har fått valget «Prosesser» (nginx fordeler, ny versjon én prosess om gangen). **Gjenstår:**
  prøve det i Nodedash med ekte trafikk, og flere maskiner (krever delt lagring av `uploads/`).
- **SSO er aldri testet mot ekte Google/Microsoft** — krever at noen setter opp en
  ekte app-registrering.
- ~~**Nettlesertestene:**~~ dra-og-slipp i kjøreplanen sjekkes også etter ny innlasting, og notestativet og innboksens
  samtaler har egne tester i `test-nettleser` fra 1.89.0.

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
Cloudflare foran appen · all e-post gjennom smtp2go · salgssiden med alt fra 1.66–1.72 · sider som bare henter møtene de viser ·
skript bare med engangskode (CSP) · SSO på leverandørens faste id · PDF-ark på iPhone som app · skjema- og nettlesertester ·
prøveperiode fra «Bestill en demo» · Express 5 · første språkvask · øvelsen i maler, faste møter og påminnelser · øvelsen live · Stream Deck via Companion · video fra capture card i sceneklokka · styringen og kontrollrommet slått sammen · OBS-kilde · intercom med kanaler og basestasjon · tilgang per intercomkanal, varsler og direkte samtale · kjøreplanen som utkast · forsiden for den frivillige («I dag», rolle og svar i lista, kalenderkortet, musikerroller) · kjøreplanen, møtemenyen og matrisen på telefon · live før start · intercom og utkast i demoen · prøveperioden på engelsk · basestasjonens oppsett lagret på organisasjonen · beskjed om skjermen på telefon i intercomen · tester for påminnelser, kalenderimport og tofaktor · klokkeslett i programmet · PDF-en på brukerens språk ·
øvelse før møtet · toppbilde og logo på planene · flere tilganger på samme person · bare én styrer om gangen ·
sceneklokke · roller på ett møte · informasjon til alle som er med · innboks for henvendelser og feilmeldinger ·
valg under toppbildet · egen tekst på siste linje · «Under møtet»-meny · ingen blindveier som app på telefonen ·
kontrollrommet (skjerm 2 og uten nett) · live-API-et dokumentert og en egen Companion-modul (ikke publisert) ·
notatet som tekst i punktet, med «Del notatet» · push-varsler som merkes lest og tallet på app-ikonet · bjella med bare uleste ·
beskjed til scenen · tidsbruk per møte · intercomen kobler seg opp igjen av seg selv · skrive-API for møter, bemanning,
kjøreplaner og sanger · notater i kjøreplanen uten nett · gjester uten konto i bemanningen, og en lenke til
kjøreplanen og live for gjestene (1.109).

---

## Beslutninger som trengs fra deg

1. **Betaling:** hvordan skal kundene betale, og hvor mye? (egen samtale)
2. **Oppstart:** selvbetjent registrering, eller fortsatt manuelt via `/master`?
3. **App Store:** satse nå, eller vente?
4. ~~**Feillogging**~~ — egen løsning valgt (1.47.0).
5. **SMS:** verdt kostnaden?
6. ~~**Git**~~ — i bruk fra flyttingen til Nodedash, med testene før hver push (1.61).
7. ~~**Utleveringen**~~ — besluttet 14. nov 2026: designbestillinger og private samtaler er ikke med
   når en menighet sier opp.

## Anbefalt neste

Fase 0–2 og Fase 5 er ferdige. Det som gjenstår uten en beslutning fra deg:

0. **Fase 6 D, punkt 17:** intercomen på ekte telefoner (prøv 1.84.1 og 1.86 på iPhone) og basestasjonen med et ekte lydkort.
   Resten av Fase 6 er gjort i 1.83.1–1.86.0.
1. ~~**Drift:** Showflow inn i Vaktbikkja~~ — sto der alt (Fase 0).
2. **Prøve for hånd:** intercomen på Android og basestasjonen med et ekte lydkort mot det kablede anlegget (1.81; iPhone som app og
   reserven uten internett virket 15. nov), prøveperioden fra start til slutt med din egen e-post,
   PDF-arket på en ekte iPhone som app (1.73), og kontrollrommet på Windows (Mac virket). Fra 1.96–1.97: «Merk alle som lest»
   i bjella på iPhone som app, at tallet på app-ikonet forsvinner, intercomen etter at telefonen har sovet, beskjeden på en
   ekte sceneskjerm, og Companion-modulen i ekte Companion.
2b. ~~**Delte notater på punktene**~~ — **gjort i 1.88.0** (ønsket av brukeren 12. nov): del med roller på møtet eller alle,
   valget huskes, og live-visningen får notatet med én gang.
2c. ~~**Notater i kjøreplanen uten nett**~~ — **gjort i 1.107.0** (ønsket av en kunde, betesdaeiken, 29. nov): møtene lagres på
   enheten, kjøreplanen og notatene kan åpnes og skrives uten nett, og notatene sendes når nettet er tilbake. Må prøves på en
   ekte iPad på miksepultens nett.
3. ~~**Notestativet under øvelsen**~~ — **gjort i 1.87.0:** viser øvelsens sanger når styreren kjører øvelsen (faner for å bytte,
   beskjed når styreren bytter), og merknader på noter fra sangbiblioteket blir lagret.
4. **Integrasjoner (Fase 4):** ProPresenter (Companion og OBS er gjort i 1.77 og 1.80), Slack/Teams (bygger på webhookene
   fra 1.91), import fra Planning Center, DNS-verifisering av egendomener.

Det neste store steget for salg er **priser og betaling** — det trenger en egen samtale (⚑).
