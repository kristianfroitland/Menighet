# Hent sanger fra sangbibliotek (lovsang.no) – design

Godkjent av brukeren 7. des 2026 («Ja, bygg det», «Ja, for alle», «Velge selv»).

## Hvorfor

Menighetene skal få sanger med akkorder inn i Showflow uten å skrive dem selv. Første kilde er lovsang.no (332 sanger
med akkorder, toneart, tempo, taktart og låtskriver). Brukeren ville ikke ha et eget skript i terminalen: det skal ligge
inne i Showflow, for alle menighetene. Flere sangbibliotek skal kunne kobles til senere.

## Mål

- En knapp i Sangbiblioteket, «Hent sanger fra sangbibliotek», til en side der menigheten søker, filtrerer på tema,
  huker av sanger (eller «Velg alle») og legger dem inn.
- Hver rad sier hva som skjer: Ny, Har den – får akkorder, Har den – får mer informasjon, Har den allerede, eller
  Flere sanger med samme navn (hoppes over).
- Nye sanger får tittel, artist, toneart, tempo, taktart, CCLI-nummer, akkordark (ChordPro) og et notat med låtskriver,
  opphavsrett, album og lenken til sangen.
- Sanger menigheten har, får bare det som mangler: tomme felt fylles. Akkordarket byttes bare når sangen ikke har
  akkorder. Notatet fylles bare når det er tomt.
- Showflow henter lovsang.no én gang for alle, rolig, i bakgrunnen, inn i en felles katalog. Menighetenes import leser
  bare katalogen og går fort.

## Ikke mål

- Ingen automatisk oppdatering av sanger en menighet allerede har lagt inn når lovsang.no endrer noe.
- Ingen import av alt automatisk uten valg.
- Ingen visning av katalogen for MSP-admin utover det importsiden viser.

## Anti-mål

- En import som overskriver noe menigheten har skrevet selv (bortsett fra en tekst uten akkorder, som er avtalt).
- Flere kopier av samme sang ved en ny import eller to klikk samtidig.
- Henting fra lovsang.no én gang per menighet, eller fort nok til å belaste nettstedet.
- Vernede sangtekster i demoene eller i Git.

## Valgt løsning

Tre tilnærminger ble vurdert:

1. **Felles katalog i databasen, fylt av en bakgrunnsjobb (valgt).** Én henting for alle. Importen går fort og virker
   selv om lovsang.no er nede. Koster en tabell og en tidsjobb.
2. Hente direkte fra lovsang.no når menigheten trykker. Enklere, men treg (rundt 4 sekunder per sang) og henter det
   samme én gang per menighet.
3. Skript i terminalen som sender via API-et (mini-prosjektet). Avvist av brukeren.

## Slik er det bygget

- **Kilder** i `src/sangkilder/`: `index.js` har listen over kilder. Hver kilde (`lovsang.js`) har `navn`,
  `visningsnavn`, `nettsted`, `liste(hent)` (sangene i sitemap med `endret`) og `hentSang(punkt, { hent, vent })`
  (sangen som felt og ChordPro). En ny kilde er én fil til.
- **Leseren** for lovsang.no er porten av mini-prosjektets `sang.py` med alle særtilfellene: hardt mellomrom i akkorder,
  T/m over flere linjer, delnavn uten kolon og forkortet, tittel og artist gjentatt før første del, manglende tittel i
  filen, feil tittel i filen eller på siden (adressen avgjør), og søppel over det riktige hodet.
- **Katalogen** (migrering 095): `sangkatalog` (kilde, kilde_id, lenke, felt, tema, chordpro, endret hos kilden, hentet,
  borte, feil) og `sangkilder` (sist sjekket, sist feil). `sanger` får `kilde` og `kilde_id`.
- **Bakgrunnsjobben** (`src/sangkilder/katalog.js`, `somLeder`, hver time, men gjør noe bare når det er over 20 timer
  siden sist): henter bare sanger som er nye eller endret ifølge sitemap, 1,5 sekunder mellom forespørslene, stopper ved
  429 eller 503. En sang som er borte fra sitemap merkes `borte`, men bare hvis sitemap har minst halvparten av sangene.
- **Henting** går gjennom `tryggHenting.hentTrygt` (ingen interne adresser, frist, største størrelse) og bare til
  lovsang.no og Webflows CDN.
- **Importen** (`src/sangkilder/importer.js`, ruter i `src/routes/adminSangkilder.js` på `/admin-sanger/hent`):
  finner menighetens sang i denne rekkefølgen: samme kilde og kilde_id, så CCLI-nummer, så tittel (uten «(Live …)»,
  små bokstaver, NFC). En tittel passer bare når artisten i Showflow er tom eller deler et ord med artisten eller
  låtskriveren på lovsang.no. Flere treff er tvetydig og hoppes over. Alt skjer under `sangerRepo.medSynkLaas`.
- **Tilgang**: admin og ansatt (som Sangbiblioteket), modulen Sanger. Stengt i demoene (`DEMO_SPERRET`, knappen skjult).
- **Nødbryter**: `SANGKILDER_AV` (kildenavn med komma, eller `alle`) stopper hentingen og skjuler kilden. Testene
  starter serveren med `SANGKATALOG_HENTING=av`, så ingen test henter fra lovsang.no.
- **Aktivitetsloggen**: én linje per import (`sang.importert`, { kilde, ny, endret }).
- **Tekstene** på alle åtte språk. Teksten om opphavsrett står på importsiden.

## Overlatt til den som bygger

- Utseendet på siden, innenfor stilarket som finnes.
- Nøyaktig rekkefølge og ordlyd i notatet, så lenge det har låtskriver, opphavsrett, album og lenke.
