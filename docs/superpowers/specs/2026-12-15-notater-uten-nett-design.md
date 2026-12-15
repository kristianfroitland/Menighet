# Notater i kjøreplanen uten nett

Kort design. Godkjent av brukeren 15. des 2026 («kjør på») med forslaget slik det ble beskrevet i samtalen.

## Hvorfor

Ønske fra en kunde (sak 1, betesdaeiken, meldt 29. nov 2026, rolle medlem): iPaden med lydmiksen står på miksepultens
trådløse nett, og det nettet har ikke internett. Teknikeren vil likevel se kjøreplanen og skrive egne notater på punktene
(«mikrofon 3 på», «ton ned musikken») uten å bytte nett midt i møtet.

**Bekreftet av brukeren 15. des 2026:** iPaden kobles til et nett med internett for å hente kjøreplanen. Under møtet er
den på lydmikserens nett, som ikke har internett. Den skal altså kunne «laste inn» kjøreplanen på forhånd og skrive
notater uten nett.

## Mål

- Et møte kan åpnes på en enhet uten nett når enheten har vært på nett etter at det ble hentet: kjøreplanen (med bolker og
  øvelsen), notatene mine og notatene andre har delt med meg, slik de var da det ble hentet.
- Jeg kan skrive notater på hvert punkt og for hele møtet uten nett. De lagres på enheten med én gang og sendes når nettet
  er tilbake, uten at jeg må gjøre noe.
- Ingenting jeg har skrevet, forsvinner: har det samme notatet blitt endret et annet sted i mellomtiden, beholdes begge.
- Det står alltid hvor gammel kjøreplanen er («Uten nett – kjøreplanen er fra lørdag 18.40»).
- For alle som kan se møtet, også medlemmer.

## Ikke mål

- Hvor langt møtet har kommet (live) uten nett: den beskjeden kommer fra serveren.
- Endre kjøreplanen, svare ja/nei, dele et notat eller endre delingen uten nett.
- Noter, vedlegg og notestativet uten nett.
- Synk i bakgrunnen mens appen er lukket (Safari har ikke Background Sync): køen sendes når appen er åpen og har nett.

## Anti-mål (feil selv om det «virker»)

- Personlige notater som ligger igjen på en delt iPad etter at personen har logget ut.
- En kjøreplan som er utkast, lagret på enheten til noen som ikke får se den.
- Et notat som stille blir borte eller overskriver et nyere.
- En gammel kjøreplan som ser fersk ut.

## Tilnærminger

1. **Mønsteret fra kontrollrommet (valgt).** En skallside uten noe personlig i seg ligger i service workerens lager. Møtene
   ligger i nettleserens lagring, hentet fra en JSON-rute når enheten har nett. Notater skrevet uten nett ligger i en kø og
   sendes til en JSON-rute. Kontrollrommet virker slik på Mac fra 1.72.
2. Lagre selve møtesiden i service workerens lager. Avvist: personlige sider med CSRF-token i lageret, og skjemaene på siden
   virker ikke uten nett.
3. Background Sync / IndexedDB-kø i service workeren. Avvist: Safari på iPad har ikke Background Sync, og det er iPad det
   gjelder.

## Slik det skal virke (valgt i samtalen)

- Møter du står på de neste 14 dagene (bemanning eller øvelse), og møter du har åpnet selv, lagres på enheten når du
  åpner Showflow med nett.
- Uten nett åpner appen likevel: en liste over de lagrede møtene, og møtet med kjøreplanen, notatene og linja om hvor gammel
  kjøreplanen er.
- Notater skrevet uten nett sendes når nettet er tilbake. Har notatet blitt endret et annet sted, beholdes begge tekstene.
- Delte notater fra andre vises slik de var da planen ble hentet.
- En kjøreplan som er utkast og skjult for deg, lagres ikke.
- Sikrest når Showflow er lagt til på hjemskjermen (Safari kan slette lagringen til et nettsted etter sju dager uten bruk).

## Mine valg (kan endres)

1. **Service workeren registreres for alle innloggede.** I dag registreres den bare fra «Min konto» når push slås på, og
   fra kontrollrommet, så en vanlig frivillig har ingen service worker og appen kan ikke åpnes uten nett i det hele tatt.
2. **Egen skallside**, `/t/<organisasjon>/uten-nett` (og `?mote=<id>`), i et eget lager i service workeren, på samme måte
   som kontrollrommet. Uten nett sendes en sidenavigasjon i organisasjonen dit (i stedet for «Ingen forbindelse») når
   skallet finnes. Med nett sender skallet til den vanlige møtesiden, så det aldri brukes to versjoner samtidig.
3. **Henting:** en JSON-rute gir de lagrede møtene for den innloggede (høyst hvert 5. minutt fra en vilkårlig side, og alltid
   for møtet når møtesiden åpnes). Innholdet går gjennom de samme reglene som møtesiden: `planUtkast.forLeser` (bolker med),
   `hentDelteForLeser` og modulen Kjøreplan. Notatene følger møtesidens regel (alltid for den innloggede når planen ikke er
   skjult), ikke live-visningens bryter `visLiveNotater`. Aldri e-post eller telefon. Lagret per organisasjon og person;
   gamle møter ryddes (som `ryddLager` i kontrollrommet).
4. **Skriving:** lagres i nettleseren for hvert tastetrykk (med litt forsinkelse), med status «Lagret på enheten – sendes når
   nettet er tilbake». Køen sendes når siden er åpen og serveren svarer (ved `online`, ved åpning og med jevne mellomrom).
5. **Konflikt:** klienten sender teksten den startet fra. Er den lik det serveren har, lagres den nye. Er den ulik, beholdes
   begge: serverens tekst, så en linje «Skrevet uten nett <dato kl.>:» og den nye. Gjelder både punktnotater og notatet for
   hele møtet.
6. **Deling:** som i live-visningen: et notat som finnes, beholder delingen, og et nytt får det huskede valget
   (`settNotat` uten `deling`). Kringkasting til live som i dag når et delt notat endres.
7. **Utlogging sletter** alt som er lagret for uten nett på den enheten, **unntatt notater som ikke er sendt ennå**: de
   sendes neste gang samme person logger inn på enheten (ellers ville en utløpt innlogging slettet det teknikeren skrev
   under møtet). Unntaket gjelder bare køen, aldri de lagrede møtene. CSRF-tokenet lagres med møtene (som i
   kontrollrommet).
8. **Språk:** norsk og engelsk ordentlig; de seks andre kort.
9. **Personvernerklæringen** (begge språk) får med at møtene og notatene kan lagres på enheten for bruk uten nett, i punkt 4
   «Informasjonskapsler og lagring i nettleseren». Dokumentene er fortsatt utkast.
10. **Demoen:** virker (ingenting går ut av sandkassen).
11. **Synlig at det er lastet inn:** møtesiden viser en liten linje «Klar uten nett · hentet 18.40» når møtet er lagret på
    enheten, så teknikeren vet at det er trygt å bytte til pultnettet.

## Overlatt til den som bygger

Navn på rutene og nøklene i lagringen, hvor ofte det hentes, hvor mange åpnede møter som huskes, hvordan skallet ser ut
(det skal ligne møtesiden), og om skallet bruker et eget skript (`public/uten-nett.js`). Reglene i CLAUDE.md gjelder: ny side
med `<main>`, hopp-lenke og `data-tilbake`, engangskode på innebygde skript, tekster i alle åtte språkfiler, `kreverModul`
og `harModul`, demosperren hvis noe når ut av sandkassen, id-er i adressen gjennom `TALLPARAMETRE`.

## Testing

- test-nettleser (Chrome med `setOffline`): åpne appen med nett, ta bort nettet, åpne appen → skallet med møtet; skriv et
  notat; nettet tilbake → notatet er i databasen. Konflikten, utloggingen og en kjøreplan som er utkast for et medlem.
- HTTP: JSON-rutene (annen organisasjon, andres private notater aldri med, utkast skjult for medlem, modul av, menighetens
  notatvalg av, CSRF, punkt fra et annet møte, for lang tekst, konflikten).
- test-crawl når skallsiden.
- Ikke mulig her: en ekte iPad. Brukeren eller kunden må prøve det i kirken.
