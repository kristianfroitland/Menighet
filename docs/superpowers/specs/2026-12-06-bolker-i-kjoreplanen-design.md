# Bolker i kjøreplanen, og tilgangen Lovsang

Dato: 6. desember 2026. Status: til godkjenning hos brukeren.

## Hvorfor

Den som planlegger møtet, vet at det skal være lovsang i 15 minutter, men ikke hvilke sanger.
Det vet lovsangslederen. I dag må planleggeren enten gjette sangene eller vente på en melding,
for bare admin, ansatt og møteleder kan redigere kjøreplanen, og et vanlig medlem ser ikke
planen i det hele tatt mens den er et utkast.

Ønsket (brukeren, 6. des 2026): planleggeren legger inn en **bolk**, en boks med punkter inni,
for eksempel «Lovsang, 15 min». Den som har tilgangen **Lovsang**, fyller bolken med så mange
sanger de vil, og hvilke.

## Mål

1. En bolk i kjøreplanen: en boks med navn og tid, med punkter inni. Gjelder alle slags bolker
   («Lovsang», «Nattverd», «Barnas del»).
2. En bolk kan merkes «Lovsang kan fylle denne».
3. En ny tilgang, **Lovsang**, på personsiden. Den gir
   - lovsangsbolkene: legge til, flytte, endre og fjerne punkter inni dem, på alle møter;
   - sangbiblioteket: legge inn og endre sanger (tekst, akkorder, noter, arrangementer);
   - kjøreplanen og notestativet også mens planen er et utkast.
4. Bolkene vises riktig overalt kjøreplanen vises eller kjøres.

## Ikke mål (ikke i denne runden)

- Bolker inni bolker. Én bolk har punkter, aldri andre bolker.
- Nye varsler (verken når en bolk lages eller fylles).
- Skrive-API-et (`apiSkriv.js`) for bolker: det kan ikke lage en bolk eller flytte et punkt inn
  eller ut av en. Endrer det et punkt som står i en bolk, blir punktet stående i bolken.
- Vedlegg på punktene inni en lovsangsbolk, lagt til av Lovsang (noter legges på sangen i biblioteket).
- At Lovsang sletter eller arkiverer sanger, eller ser CCLI-rapporten.

## Må ikke skje (selv om det ellers virker)

- Lovsang endrer noe utenfor en lovsangsbolk: bolkens navn, tid eller merking, andre punkter,
  andre bolker, bemanning, møtet. Hver rute sjekker dette mot databasen, ikke mot skjemaet.
- Et punkt havner i en bolk i et annet møte, en annen organisasjon eller den andre lista
  (møtet/øvelsen).
- Live, kontrollrommet eller sceneklokka stopper opp på en bolk som har innhold.
- Tilgangen leses fra økta: en Lovsang-tilgang admin tar bort, skal slutte å virke med én gang.
- Lovsang ser private ting: andres notater, designbestillinger, adminens merknader om personer.

## Bestemt av brukeren

- Alle slags bolker. Andre bolker enn lovsang endres bare av admin, ansatt og møteleder.
- Lovsang fyller lovsangsbolkene på **alle** møter (valg a), ikke bare der personen står i bemanningen.
- Tilgangen Lovsang gir sangbiblioteket og notestativet.
- Vei A: bolken er selv et punkt i kjøreplanen, og punktene inni hører til den.
- Godtatt uten innvendinger (foreslått 6. des):
  - en tom bolk teller sin egen tid; med punkter inni teller summen av dem, og en sum over
    budsjettet vises som «18 av 15 min» i rødt;
  - live, kontrollrommet og sceneklokka går punkt for punkt inni bolken, med bolkens navn over
    («Lovsang · 2 av 4»); en tom bolk kjøres som ett punkt;
  - programmet og PDF-en viser bolken som overskrift med punktene rykket inn; notestativet og
    EasyWorship får sangene som før;
  - bolken blir med i malene og de faste møtene;
  - Lovsang kan i bolken legge til sanger og enkle punkter (for eksempel «Bønn»), flytte, fjerne,
    og endre toneart, arrangement, varighet og notat; ikke bolkens navn og tid;
  - i biblioteket: legge inn og endre, ikke slette, arkivere eller se CCLI-rapporten;
  - ingen nye varsler.

## Veiene som ble vurdert

- **A (valgt): bolken er et punkt, punktene inni peker på den.** Kjøreplanen er fortsatt én liste i
  rekkefølge. Det som bare ser på sangene (notestativet, EasyWorship, CCLI, søket, kalenderen),
  virker nesten som før. En tom bolk kjøres og teller tid uten noe ekstra.
- **B: bolken som egen ting i en egen tabell.** Renere skille, men en tom bolk er da ikke et punkt,
  så live, klokkeslettene, tidsbruken, malene og kontrollrommet må håndtere to slags ting.
- **C: en ønskeliste med sanger på bolken, utenfor kjøreplanen.** Raskest, men live kan ikke gå sang
  for sang, og notestativet ser ikke sangene. Lagt bort.

## Hvordan (det som er bestemt)

### Datamodellen (migrering 094)

- `kjoreplan_items.type` får verdien `'bolk'`.
- `kjoreplan_items.forelder_id` INT NULL, fremmednøkkel til `kjoreplan_items(id)` med navn
  (`fk_kjoreplan_forelder`, se regelen om navngitte nøkler i CLAUDE.md), `ON DELETE CASCADE`.
  Satt bare på punkter inni en bolk, og bare til en bolk i samme møte og samme liste (`er_ovelse`),
  som selv ikke har forelder. Sjekket i repoet, ikke bare i skjemaet.
- `kjoreplan_items.lovsang_fyller` BOOLEAN NOT NULL DEFAULT FALSE. Betyr noe bare på en bolk.
- Det samme i `kjoreplan_mal_items` (type, forelder, merking), så malene kan ha bolker.
- `users.ekstra_tilganger` SET får `'lovsang'`.
- Utleveringens hviteliste (`DATASETT` i `src/utlevering.js`) får de nye kolonnene.

### Rekkefølgen

Én rekkefølge som i dag (`rekkefolge`), med én regel: **punktene i en bolk står alltid rett etter
bolken.** Da gir alle spørringene som i dag sorterer på `rekkefolge`, riktig liste uten å endres.
Alle som skriver (legge til, flytte, dra-og-slipp, slette, sette inn mal, kopiere fra et annet møte,
fylle en serie, «nytt punkt etter det aktive» i styringen) avslutter med én felles funksjon i
`meetings.js` som legger listen i riktig orden og nummererer på nytt, i samme transaksjon:
punktene øverst etter sin rekkefølge, hver bolk fulgt av sine punkter etter deres rekkefølge.
Dra-og-slipp flytter innenfor ett nivå: en bolk flyttes med alt inni, et punkt i en bolk flyttes
innenfor bolken. Planleggeren flytter et punkt inn i eller ut av en bolk fra punktets skjema
(«Bolk: ingen / Lovsang / …»).

### Det som kjøres live

`meetingsRepo.livePunkter(mote)` gir punktene som **kjøres**: en bolk med innhold er tatt ut, punktene
inni står igjen, og hvert har `bolk: { id, tittel, nr, antall }`. En tom bolk står som et vanlig punkt.
Alt som i dag bruker `livePunkter` (styringen, kontrollrommet, live, sceneklokka, API-et, `styringHandling`),
får dermed bolkene uten egen logikk. WS-statusen (`hentForWs`) og `styringData` må gi det samme.
Klokkeslettene (`punktTider`), «Ferdig ca.», kalenderens lengde (`ics.moteMinutter`) og øvelsens
overlapp regnes på den samme lista.
Hvis det aktive punktet er en bolk som har fått innhold mens den kjørte, viser live bolken, og «Neste»
går til det første punktet inni.

### Visningen

- Kjøreplanens side (`moteKjoreplan.ejs`/`kjoreplanListe.ejs`): bolken som en boks med punktene rykket
  inn, «12 av 15 min» (rødt over), «+ Legg til sang» og «+ Legg til punkt» inni.
- Møtesiden, programmet, PDF-en, planboksene og kalenderens beskrivelse: bolken som overskrift med
  punktene rykket inn. Bolkens klokkeslett er det første punktets.
- Notestativet og EasyWorship: sangene i rekkefølge; bolken selv er ingen sang og hoppes over.

### Lovsang

- `src/tilganger.js`: Lovsang er en tilgang **utenfor kjeden**, for den gir sangbiblioteket, som
  møteleder ikke har. Den ligger bare i `ekstra_tilganger`, aldri i `users.rolle`, og krysses av på
  personsiden ved siden av de andre. Vises bare når organisasjonen har modulene Kjøreplan og Sanger.
- Lest fra databasen ved hver forespørsel (`revaliderBruker` har allerede hele raden).
- Én regel for hvem som kan endre en bolk eller et punkt i en: admin, ansatt og møteleder alt;
  Lovsang bare innholdet i en bolk med `lovsang_fyller`. Brukt både av rutene og malene (som
  `designRepo.hva`).
- Lovsang fyller bolken fra en egen side for bolken, med lenke fra møtesiden og kjøreplanen
  («Velg sanger»). Rutene bruker de samme funksjonene i repoet som kjøreplanens skjemaer, med det
  samme etterpå: kringkasting til live, aktivitetsloggen (`plan.*`), @omtaler (ikke mens planen er
  et utkast). En Lovsang-person kommer aldri inn i de andre rutene i `mote.js`.
- Sangbiblioteket: `/admin-sanger` slipper inn Lovsang på visning, søk, ny sang, lagre, arrangementer
  og vedlegg; ikke `arkiver`, `slett`, `rapport`, `rapport.csv`. Menyen og søket viser biblioteket for Lovsang.
- `planUtkast.leser`/`kanSeUtkast` tar med Lovsang, så kjøreplanen og notestativet vises mens planen
  er et utkast (også over WebSocket og i kalenderen).

### API, Lys og Companion

- Lese-API-et viser bolkene (`type: 'bolk'`, `bolkId` på punktene inni, `lovsangFyller`), dokumentert i
  `juss/<nb|en>/api.md` på begge språk.
- Lys leser `type` som en tekst og godtar ukjente felt; en bolk blir et notat-element med bolkens navn
  foran sangene (sjekket i `src/showflow.rs`). Ingen endring i Lys nå.
- Companion leser bare `punkt`/`neste` fra live-statusen, som allerede er punktene som kjøres. Ingen endring.

## Mine valg (rett meg)

- Engelsk: bolk = «section», tilgangen = «Worship».
- Slettes en bolk, slettes punktene inni med den, etter en bekreftelse som sier hvor mange. Filene til
  vedleggene på punktene slettes også.
- «Lagre som mal» tar med alt som står i bolken, også sangene; de kan fjernes i malen.
- Bolker kan også brukes i øvelsen, med de samme reglene.
- Forsiden viser dem med Lovsang en liste over lovsangsbolkene de neste fire ukene, med «Ikke fylt»
  eller «12 av 15 min», så de finner dem uten å lete.
- Demoen får én lovsangsbolk, så salgssiden og test-crawl ser den.

## Overlatt til den som bygger

- Hvordan siden for bolken ser ut i detalj, innenfor designsystemet (mørk modus, `--skille`, 44 px trykkflater).
- Hvor rutene for bolken ligger (`moteVisning.js` eller egen fil), så lenge regelen over holder.
- Navn på nye oversettelsesnøkler og aktivitetshandlinger (alle åtte språk; nb og en grundig).

## Dokumentasjon

CHANGELOG (1.104.0, vist i /endringslogg), en del om bolkene og Lovsang i CLAUDE.md, og API-dokumentasjonen på begge språk.

## Testene

- test-redigering: bolker på kjøreplanens side (lage, fylle, flytte bolken med innhold, flytte inn/ut,
  slette), malene, kopiering, rekkefølgen etter hver skriving, PDF-teksten.
- test-skjema / test-tilgang: Lovsang-reglene over HTTP og i datalaget, med alle nye ruter i rutelistene
  (avvisningsløypa: ikke innlogget, uten CSRF, uten tilgang, en vanlig bolk, et annet møte, en annen
  organisasjon, en tilgang tatt bort mens økta lever).
- test-nettleser: live og kontrollrommet går gjennom en bolk, også uten nett; siden for bolken.
- test-utkast: Lovsang ser utkastet, et vanlig medlem fortsatt ikke.
- test-api: feltene i lese-API-et mot dokumentasjonen.
- test-crawl: demoen og crawl-organisasjonen har en lovsangsbolk og en person med Lovsang.
- Sabotasjerunde med navnet på sjekken som feiler (`SAB_LOGG`), etter en dump av utviklingsdatabasen.
