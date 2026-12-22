# Endringslogg

Alle merkbare endringer i Møteplanlegger. Nyeste øverst.

## 1.110.2 – 22. desember 2026

**Feilloggen mister ikke lenger feil når databasen er borte, og Showflow venter ikke på Redis.** Funnet da feilloggen i
MSP-panelet ble gått gjennom: de seks feilene der var alle fra korte omstarter av databasen og Redis, og ingen av dem var
farlige, men to svakheter kom fram.

- Var databasen borte i mer enn fem sekunder (en omstart av maskinen eller MariaDB), kom feilene fra den tiden aldri med i
  feilloggen. Bare de siste sekundene før databasen svarte igjen ble lagret. Nå står feilene i minnet og lagres så snart
  databasen svarer, med riktig antall og med tidene de faktisk skjedde. En annen prosess som skriver en eldre forekomst
  senere, flytter ikke «Sist sett» bakover.
- Mens Redis var borte, ventet hver forespørsel som har en grense (Stream Deck, Lys, chatten, e-posten og flere) i opptil
  15 sekunder per grense før den gikk videre, så en forespørsel kunne ta et halvt minutt. Nå går den videre med en gang, og
  grensene gjelder per prosess til Redis er tilbake, som før. Prosessene finner hverandre igjen av seg selv når Redis svarer.

**Testene:** `test-tilgang` lar feilloggen skrive mot en database som ikke svarer (feilene står igjen, én runde gir ett
forsøk, feil som kommer imens legges sammen, og feilloggen prøver igjen av seg selv med riktige tider), og at en feil som
gjelder bare én rad, ikke stenger for de andre. `test-prosesser` stopper Redis mens to prosesser kjører og krever svar under
ett sekund. 11 sabotasjer, alle fanget av riktig sjekk, tre først etter at testene ble skjerpet (en runde der ingenting nytt
kom, «sist sett» for en feil som gjentok seg, og en forespørsel som hang i stedet for å feile pent). Prøvd i tillegg med en
egen app-prosess og en database som ble slått av i 8 sekunder: feilene fra bruddet sto i feilloggen etterpå (før: ingen).

## 1.110.1 – 22. desember 2026

**Emoji i program-PDF-en.** «Julefest 🎄» ble en tittel med en tom firkant bak, for fonten i PDF-en har ingen emoji.

- Emoji og andre symboler fonten ikke har, tas nå bort før teksten tegnes, sammen med mellomrommet de etterlater:
  «Julefest 🎄» blir «Julefest», og «Kari 👍, Ola» blir «Kari, Ola». Det gjelder alt som står i PDF-en: menighetens navn,
  tittelen, informasjonsboksen, punktene, rollene og navnene.
- Bokstaver fonten ikke har (kinesisk, japansk, arabisk), står fortsatt som firkanter, så et navn aldri forsvinner fra
  «Medvirkende» uten at noen ser det.
- Programsiden, «Skriv ut» og live-visningen viser emojiene som før.

**Testene:** `test-oversettelser` lager PDF-en med emoji i hvert felt og krever at den blir nøyaktig lik PDF-en uten (også
høyden på informasjonsboksen), og `test-redigering` sjekker det samme over HTTP. 15 sabotasjer, alle fanget av riktig sjekk,
én først etter at testen fikk et tall fonten mangler.

## 1.110.0 – 21. desember 2026

**Oversikt.** Et nytt punkt først i menyen for admin, ansatte og møteledere: det som trenger oppmerksomhet de neste fire
ukene, samlet på én side. Forsiden er som før, og det er fortsatt dit dere kommer etter innloggingen.

- **Bemanning:** hvor mange roller som mangler folk, hvor mange av dem som står tomme etter et avbud, og de tre første møtene
  med rollene som mangler (med lenke rett til møtet). I menigheter som bruker ja og nei står også hvor mange vakter som venter
  på svar. En rolle der den eneste som sto der har sagt nei, eller der bare en som er deaktivert står, regnes her som tom.
  Møter tidligere i dag er med hele dagen, som i matrisen.
- **Kjøreplan:** kjøreplaner som fortsatt er utkast, og møter de neste 14 dagene som ikke har noen kjøreplan ennå.
- **Kalenderimport:** møter fra kalenderen som venter på godkjenning, og om kalenderen ikke kunne hentes sist.
- **Design:** nye bestillinger, de som pågår og de som er forsinket, for den som er designer eller bestiller. Tallene gjelder
  bare bestillinger du selv får se, som på forsiden.
- **Besøkstall:** møter de siste fire ukene som mangler besøkstall, for menigheter som teller.
- **Personer:** invitasjoner som ikke er tatt i bruk, og hvor mange av dem som har gått ut.
- **Integrasjoner** (bare admin): webhooker som er stoppet etter feil.
- Hvert kort viser bare det du har tilgang til og det menigheten har slått på. En møteleder ser bemanningen, kjøreplanen og
  besøkstallene. Der ingenting venter, står kortet bare som et navn nederst.
- På telefon ligger Oversikt i bunnmenyen for dem som har den, og «Fravær» har flyttet inn under «Mer».

## 1.109.0 – 19. desember 2026

**Gjester og lenke til kjøreplanen.** Ønsket av en menighet: talere, gjesteband og andre som er med på et møte uten å være
en del av teamet, skal kunne stå i bemanningen og se kjøreplanen uten å ha en konto.

- **Legg til som gjest.** Der dere setter bemanningen (møtets redigering, matrisen og søndagsskolen), kan dere skrive et
  navn som ikke finnes og velge «Legg til «Ola Nordmann» som gjest». Gjesten står på møtet som alle andre: i programmet,
  PDF-en, live og matrisen. På redigeringen velger Enter i søkefeltet valget. Neste gang dere skriver navnet, står gjesten i
  lista, merket «Gjest». Samme navn to ganger (også et dobbeltklikk) blir den samme gjesten.
- En gjest har ingen konto: den logger aldri inn og får ingen e-post, varsler eller påminnelser, og står ikke i chatten. Den
  står som bekreftet med én gang, også i menigheter som bruker ja og nei.
- **Under Personer** står gjestene i en egen del, «Gjester (ikke lagt til som bruker)». Der kan dere endre navnet, slette
  gjesten (den fjernes da fra møtene den står på), eller invitere den med e-post. Da blir gjesten en vanlig bruker med de
  samme møtene, og invitasjonen går som for andre: har personen en konto fra før, er den med med én gang.
- **Del med gjester.** Møtesiden har en boks for den som kan redigere møtet: «Lag lenke», «Kopier», «Lag ny lenke» og «Slå
  av». Lenken viser møtets tittel, tid, informasjonen til alle som er med, kjøreplanen med klokkeslett, punktenes notater og
  tonearten på sangene, og øvelsen, uten innlogging, på gjestens språk. Under møtet viser den hvilket punkt som går nå og hva
  som kommer etter.
- Lenken viser ikke navn på dem som er med (heller ikke gjestens), personlige eller delte notater, sangtekster eller vedlegg,
  og ingen lenker inn i appen. Mens kjøreplanen er et utkast, viser den bare møtet og tiden.
- Lenken slutter å virke av seg selv to dager etter møtet. «Lag ny lenke» og «Slå av» gjør at den gamle slutter å virke med én
  gang, også på en side som står åpen (innen ett minutt). En lenke som ikke virker, sier det uten å si hvilket møte den gjaldt.
- Lenken er stengt i demoene. Gjester kan legges til der.
- API-et gir gjestene med `status: "gjest"` og uten e-post, og skrive-API-et kan sette dem på bemanningen. Lenkens nøkkel er
  aldri med i API-et, webhookene eller utleveringen. Dokumentasjonen og personvernerklæringen (utkast) er oppdatert.

## 1.108.0 – 19. desember 2026

**Fyll ut sangene dere har, med akkorder fra lovsang.no.**

- «Hent sanger fra sangbibliotek» har fått knappen «Fyll ut sangene vi har». Den gir sangene dere har fra før akkorder og
  informasjon fra lovsang.no, uten å legge inn nye sanger. Over knappen står det hvor mange av sangene deres som kan få noe.
- Det dere har skrevet selv, blir stående. Har sangen akkorder, beholder den teksten sin, og notatet deres blir ikke endret.
  Sanger uten akkorder får akkordarket, og tomme felt som toneart, tempo, taktart og artist blir fylt ut.
- Har lovsang.no flere sanger med samme navn, for eksempel to forskjellige sanger som heter «Hellig», og sangen deres har
  ingen artist, hoppes den over, så den ikke får feil akkorder. Da kan dere velge riktig sang i lista selv.

## 1.107.0 – 15. desember 2026

**Notater i kjøreplanen uten nett.** Ønsket av en menighet: iPaden med lydmiksen står på miksepultens trådløse nett, som
ikke har internett.

- Når du åpner Showflow med nett, lagres møtene dine på enheten: de du står på de neste 14 dagene (også øvelsen), og møter
  du har åpnet selv. Møtesiden sier «Klar uten nett · hentet …» når møtet er lagret, så du vet at det er trygt å bytte nett.
- Uten nett åpner appen likevel: en liste over de lagrede møtene, og møtet med kjøreplanen (med bolker og øvelsen),
  informasjonen, notatene dine og notatene andre har delt med deg. Øverst står hvor gammel kjøreplanen er.
- Du kan skrive «Mitt notat» på hvert punkt, og notatet for hele møtet, uten nett. Det lagres på enheten med én gang og
  sendes av seg selv når nettet er tilbake. Under feltet står hvem notatet deles med, som på møtesiden.
- Er det samme notatet endret et annet sted i mellomtiden (for eksempel på telefonen), beholdes begge tekstene, med en
  linje «Skrevet uten nett …» mellom dem. Et notat som ikke kan lagres (punktet er slettet, eller teksten blir for lang),
  står under «Kunne ikke lagres» med teksten, så du kan kopiere den. Det samme gjelder et notat på en kjøreplan som er
  blitt et utkast mens du var uten nett. De andre notatene sendes som vanlig.
- Logger du ut, slettes møtene fra enheten, for alle menighetene du er med i. Notater som ikke er sendt ennå, blir
  liggende og sendes neste gang du logger inn på samme enhet.
- En kjøreplan som er et utkast du ikke får se, lagres ikke, og tas bort fra enheten neste gang møtet hentes.
- Det virker sikrest når Showflow er lagt til på hjemskjermen: Safari kan slette det et nettsted har lagret etter sju dager
  uten bruk.
- Uten nett vises ikke hvor langt møtet har kommet (live), og kjøreplanen, svar og deling kan ikke endres.
- Personvernerklæringen (utkast) sier at møtene og notatene kan lagres på enheten for bruk uten nett.
- Ikke prøvd på en ekte iPad: prøv det i kirken før møtet der det trengs.

## 1.106.1 – 15. desember 2026

**Sangbiblioteket med mange sanger.**

- Når du trykker «Vis/endre» på en sang, står den nå øverst på siden. Før kom den under hele lista, så med over 1000 sanger
  måtte du bla helt til bunnen (meldt av en bruker).
- «Skjul» på sangen som er åpen, og den nye lenken «Lukk», går tilbake til lista. Før åpnet «Skjul» den samme sangen igjen.
- Søket står når du åpner og lukker en sang.
- Bekreftelsen før du sletter en sang hadde en skråstrek på slutten. Den er borte.

## 1.106.0 – 15. desember 2026

**Bolker i kjøreplanen, og tilgangen Lovsang.**

- En kjøreplan kan ha bolker: en boks med punkter inni, for eksempel «Lovsang» satt av til 15 minutter, med sangene inni.
  Bolken flyttes med alt den har, et punkt flyttes inn i eller ut av den med valget «Bolk» når du endrer punktet, og
  bolken viser hvor mye av tiden som er brukt («12 av 15 min», i rødt når det er brukt for mye). Bolker kan også brukes
  i øvelsen og i malene, og følger med når et møte kopieres eller lages fra en mal. Malsiden viser bolken med punktene
  rykket inn under.
- Live-visningen, sceneklokka og kontrollrommet går gjennom punktene inni bolken og viser hvor du er («Lovsang · 2 av 4»),
  også uten nett. Møtesiden, programmet, PDF-en og kalenderen viser bolken som en overskrift med punktene under.
- Slettes en bolk, slettes punktene inni med den, etter en bekreftelse som sier hvor mange.
- Ny tilgang: **Lovsang**. Den krysses av på personen og kommer i tillegg til rollen personen har. Den som har Lovsang, fyller
  bolkene som er merket «Lovsang kan fylle denne», på alle møter: legger til sanger og punkter, endrer toneart, varighet og
  notat, og bestemmer rekkefølgen. Navnet og tiden på bolken, og resten av kjøreplanen, bestemmer den som planlegger møtet.
  Lovsang bruker også sangbiblioteket og ser kjøreplanen mens den er et utkast, men kan ikke slette eller arkivere sanger,
  hente sanger fra lovsang.no eller se CCLI-rapporten.
- «Velg sanger» på møtesiden tar lovsangslederen rett til bolken, og forsiden viser lovsangsbolkene de neste fire ukene med
  hva som mangler («Ikke fylt» eller «12 av 15 min»).
- Demoen har en lovsangsbolk på førstkommende søndag.
- API-et viser bolkene (`bolkId` og `lovsangFyller` på punktene). Skrive-API-et lager ingen bolker og flytter ingenting inn i
  eller ut av en. En rekkefølge med punkter fra to nivåer, eller et nytt punkt «etter» et punkt inni en bolk, gir nå en
  feilmelding i stedet for å bli oversett.
- Dra-og-slipp fra en kjøreplan som var åpnet før noen flyttet et punkt inn i en bolk, sier fra og laster siden på nytt i
  stedet for å se ut som den ble lagret.
- Rettet: en svært lang tittel eller en varighet over et døgn på et punkt i kjøreplanen ga en feilside.

## 1.105.0 – 13. desember 2026

**Hent sanger med akkorder fra lovsang.no.**

- Sangbiblioteket har fått «Hent sanger fra sangbibliotek». Der søker du blant sangene på lovsang.no, velger tema og
  huker av sangene dere vil ha, eller trykker «Velg alle».
- Nye sanger kommer inn med akkorder, toneart, tempo og taktart. Notatet sier hvem som skrev sangen, hvem som har
  opphavsretten, hvilket album den er fra og hvor den er hentet.
- Sanger dere har fra før, får bare det som mangler. Har sangen akkorder, blir teksten deres stående. Har den bare tekst,
  får den akkordarket fra lovsang.no. Felt og notat dere har fylt ut, blir ikke endret.
- Hver sang på lista sier hva som skjer med den. Har biblioteket flere sanger med samme navn, hoppes sangen over, så dere
  kan legge den inn selv. To sanger med samme navn og forskjellig artist regnes som to sanger.
- Å hente de samme sangene en gang til lager ingen kopier.
- Showflow henter sangene fra lovsang.no én gang for alle menighetene, rolig og i bakgrunnen. Første gang tar det omtrent
  en halvtime. Etterpå hentes bare sanger som er nye eller endret på lovsang.no.
- Bare administratorer og ansatte kan hente sanger, og det går ikke i demoene. Aktivitetsloggen viser hvem som hentet
  sanger, og hvor mange.

## 1.103.0 – 5. desember 2026

**Enklere for dem som er med i flere menigheter.**

- Noen som er med i flere menigheter, måtte få passordet nullstilt for å komme inn. Showflow har én konto per e-postadresse,
  så passordet er det samme i alle menighetene. Ble de med i en ny menighet, og passordet de hadde, var satt av en
  administrator, måtte de velge et nytt. Det nye erstattet det gamle overalt, men det sto ikke på siden. Prøvde de det gamle
  i den første menigheten, ble kontoen sperret etter noen forsøk.
- Siden der du velger et nytt passord, sier nå hvilke andre menigheter passordet også gjelder i, og at du blir logget ut der på
  andre enheter.
- «Glemt passord?» på showflow.church/logg-inn. Før fantes lenken bare på hver menighets egen innloggingsside.
- En administrator kan sende «Send nytt passord» også til en som er med i flere menigheter. Lenken går bare på e-post og vises
  aldri for administratoren, så det er personen selv som velger passordet. Går ikke e-posten ut, lages ingen lenke, og
  administratoren får vite hvorfor. Å sette passordet selv, slå av tofaktor eller låse opp en sperret konto kan fortsatt bare
  personen selv og Showflow gjøre for en slik konto.
- En lenke fra «Glemt passord» spør ikke lenger om passordet du har (det du har glemt), men lar deg velge et nytt med én gang,
  og siden sier at det er et nytt passord, ikke en invitasjon.

## 1.102.1 – 5. desember 2026

**Ingen korte brudd når en gammel side kobler til.**

- 29. november (og én gang 22. november) svarte showflow.church med en feilside i omtrent fem sekunder. En nettleser koblet
  til live-visningen med en tilkoblingsnøkkel som var gått ut, og Showflow lukket da tilkoblingen uten å svare. Serveren foran
  appen tolket det som at appen var nede. Nå svarer Showflow alltid med en kort feilkode før tilkoblingen lukkes. Nodedash er
  også rettet, så en slik tilkobling ikke lenger kan ta ned appen.
- Live-visningen, notestativet, presentasjonsvisningen og chatten henter en ny nøkkel før de prøver å koble til igjen, og venter
  litt lenger for hvert forsøk. Før prøvde de den samme nøkkelen igjen og igjen, så en side som hadde stått åpen i mer enn seks
  timer, sluttet å oppdatere seg. Sceneklokka og intercomen gjorde dette riktig fra før.
- Er du logget ut, er møtet slettet, eller har du ikke lenger tilgang, laster siden seg selv på nytt. Da ser du innloggingen
  eller en forklaring, i stedet for en side som står stille.

## 1.102.0 – 1. desember 2026

**Besøk på nettstedet i MSP-panelet.**

- Ny side for MSP-admin, «Besøk på nettstedet» (/master/besok): sidevisninger og besøkende på salgssiden, siden om Lys og
  demoen, per dag, uke eller måned, for de siste 7, 30 eller 90 dagene eller et helt år.
- Siden viser også hvor mange som har lastet ned Lys for Mac og Windows, startet en demo, sendt kontaktskjemaet eller startet
  en prøveperiode, og hvilke sider, nettsteder, enheter og språk besøkene kom fra.
- Besøkene telles på serveren, uten skript, informasjonskapsler eller IP-adresser. En besøkende telles én gang per dag med en
  kode som slettes dagen etter. Roboter, forhåndslasting og MSP-adminens egne besøk telles ikke, og en nettleser som ber om ikke
  å bli sporet, telles ikke som besøkende. Utkastet til personvernerklæring sier det samme.
- Siden om Lys: Windows-utgaven har video, PowerPoint og nettsider nå, og siden sier ikke lenger at de mangler. Den sier at
  Windows-utgaven er en forhåndsversjon som ikke er prøvd med fysisk utstyr ennå, og at Windows kan advare om en ukjent utgiver.
  Den advarselen forsvinner av seg selv når Windows-utgaven er signert.
- Merket «Kommer i neste versjon» på bildene av innloggingen er borte: «Logg inn med Showflow» er med i Lys 0.7.9 og nyere.

## 1.101.0 – 30. november 2026

**Lys vist med bilder.**

- Siden om Lys (showflow.church/lys) viser ekte skjermbilder fra appen: operatørvinduet med kjøreplanen og lysbildene,
  det publikum ser på skjermen, og innloggingen med Showflow og møtene fra menigheten.
- Bildene av innloggingen er merket «Kommer i neste versjon», fordi den ikke er med i utgaven av Lys som lastes ned i dag.
- Delen om Lys på salgssiden har fått bildet av operatørvinduet.

## 1.100.1 – 30. november 2026

- Når du logger ut i Lys, kobles maskinen fra i Showflow også, og den forsvinner fra Min konto.
- Menighetens navn i API-et er navnet folk kjenner den ved, ikke standardnavnet «Showflow».

## 1.100.0 – 30. november 2026

**Last ned Lys fra Showflow.**

- Ny side, showflow.church/lys (/no/lys på norsk): hva Lys gjør, hvordan det henger sammen med Showflow, og knapper
  for å laste ned den nyeste versjonen for Mac og Windows. Siden viser versjon, størrelse, hva som kreves og sjekksummen.
- Windows-utgaven står som forhåndsversjon, og siden sier hva som mangler i den.
- Salgssiden har fått en egen del om Lys, med lenke til nedlastingen.
- «Last ned Lys» under Min konto går til den nye siden.

## 1.99.0 – 30. november 2026

**Lys i Showflow, første trinn.** Lys, presentasjonsprogrammet, skal bli en del av Showflow. Denne utgaven er Showflow-delen
av første trinn. Lys får knappen i en egen utgave av Lys.

- Ny modul: **Lys**. Den er et tillegg og er av til vi slår den på for menigheten.
- **Logg inn med Showflow:** Lys viser en kode og åpner nettleseren. Der logger du inn, sjekker at koden er den samme, og
  velger menigheten. Lys trenger da ingen API-nøkler.
- Lys kan brukes av administratorer, ansatte og møteledere, som kontrollrommet. Det Lys endrer, står i aktivitetsloggen
  med navnet ditt, og du får ikke varsel om dine egne endringer.
- Lys følger og styrer møtet live med den samme innloggingen. Den personlige nøkkelen for Stream Deck trengs ikke lenger
  i Lys.
- Lys henter sangbiblioteket med tekstene, og bare det som er endret siden sist. Slik kan Lys ha en kopi på maskinen og
  virke uten nett.
- Under **Min konto** står maskinene som er koblet til Lys, og du kan koble dem fra.

## 1.98.0 – 30. november 2026

**Skrive gjennom API-et.**

- API-nøklene under Innstillinger → Integrasjoner har to nye valg: «Endre: lage og endre møter, bemanning og kjøreplaner»
  og «Endre: legge inn og endre sanger, også teksten». En nøkkel som skal både lese og endre, krysser av for begge.
- Et annet system kan nå lage og endre møter, sette hvem som står i en rolle, legge til, endre, flytte og slette punkter i
  kjøreplanen (også sanger fra sangbiblioteket), og legge inn og oppdatere sanger med tekst.
- Mange sanger kan sendes på én gang. Sanger som finnes fra før, kjennes igjen på CCLI-nummeret eller tittelen, så de
  oppdateres i stedet for å legges inn to ganger.
- Det som endres gjennom API-et, følger reglene i appen: den som settes på en vakt, får varsel og svarer ja eller nei som
  vanlig, og alt står i aktivitetsloggen med navnet på nøkkelen.
- Møter og sanger kan ikke slettes gjennom API-et.
- Dette er grunnlaget for å sende sanger og kjøreplanen fra presentasjonsprogrammet Lys til Showflow. Knappen i Lys kommer
  i en egen utgave av Lys.
- Dokumentasjonen står under «Skrive» på `/api-dokumentasjon` (`/api-docs` på engelsk).

## 1.97.0 – 29. november 2026

**Beskjed til scenen.**

- I kontrollrommet er det et nytt panel, «Beskjed til scenen». Skriv en beskjed, velg størrelse, farge og plassering
  (øverst, midten eller nederst), og trykk «Vis på scenen». Den står over alt annet på sceneklokka til du fjerner den.
- Alle som kan åpne kontrollrommet, kan sende en beskjed, også når en annen styrer møtet.
- Uten nett vises beskjeden på sceneklokka på samme maskin med én gang, og sendes til de andre når nettet er tilbake.
- Stilen du brukte sist, huskes på maskinen.

**Tidsbruk etter møtet.**

- Når hvert punkt starter og slutter, lagres det når møtet kjøres fra kontrollrommet, med Stream Deck eller fra API-et.
- Den nye siden «Tidsbruk» (under «Under møtet») viser når møtet startet og ble ferdig mot planen, hvilket punkt som
  sprakk mest og hvilket som tok mest inn, og hvert punkt med plan, faktisk tid og avvik.
- Hvert punkt måles mot varigheten det hadde da det startet, så minutter som ble lagt til underveis, ikke skjuler at
  det sprakk. Et punkt som ble kjørt flere ganger, har summen.
- For admin, ansatt og møteleder. Tidene er med i dataene en menighet får ut ved oppsigelse.

**Intercom: ingen side som må lastes på nytt.**

- Etter at telefonen har sovet eller nettet har vært borte, kobler intercomen seg opp igjen av seg selv. Før kunne den
  bli stående og «koble til» til siden ble lastet på nytt: hentingen av tilgangen og selve tilkoblingen hadde ingen
  tidsfrist, og «for mange tilkoblinger» fikk den til å gi opp.
- En tilkobling som ble død mens skjermen var låst, oppdages når siden kommer fram igjen, og byttes ut med én gang.
  Når nettet er tilbake, kobles det opp med én gang.
- En mikrofon som sluttet å virke mens telefonen sov, åpnes på nytt neste gang du snakker.
- Knappen «Kall» heter nå «Varsle medlemmer» på kanalene og «Varsle» for én person.

## 1.96.2 – 22. november 2026

**Bjella viser bare nye varsler.**

- Et varsel du har lest, går bort fra bjella. Alle varsler, også de leste, står fortsatt under «Se alle varsler».
- «Merk alle som lest» er en tydelig knapp nederst i bjella, ved «Se alle varsler». Før var den en liten grå tekst øverst i
  hjørnet, og på iPhone ble den ikke funnet.
- På telefon har bjella fast plass under toppen av skjermen og er aldri høyere enn det som er synlig, så toppen og knappen
  nederst alltid står på skjermen. Lange lister ruller inni bjella.
- Når alt er lest, står det «Ingen nye varsler».

## 1.96.1 – 22. november 2026

**Ditt notat på et punkt i kjøreplanen.**

- Etter «Lagre» står notatet som tekst i punktet, hele teksten og med linjeskift, og skjemaet er borte. «Endre notatet»
  åpner det igjen, og der kan notatet også slettes.
- Notatet skrives i et felt med flere linjer, ikke på én smal linje.
- «Del notatet» er en avkrysningsboks. Først når den er krysset av, kan du velge hvem som skal se notatet (rollene på
  møtet eller alle). Uten kryss er notatet bare ditt.
- Linjeskift i et delt notat vises også hos dem det er delt med, på møtesiden og i live-visningen.

**Varsler som ikke gikk bort.**

- Et trykk på et push-varsel merker nå varselet som lest. Før åpnet det saken, men varselet ble stående ulest i bjella.
- Tallet på app-ikonet følger antallet uleste varsler, og forsvinner når alt er lest. Før ble det stående. Når alt er
  lest, ryddes også varslene fra Showflow bort fra låseskjermen.

## 1.96.0 – 22. november 2026

**API-et for Stream Deck, Companion og OBS er dokumentert.**

- API-dokumentasjonen har en ny del, «Stream Deck, Companion og OBS»: nøkkelen, adressene, alle feltene i statusen,
  feilkodene, grensene og hvordan styringen gis videre. Under Min konto er det en lenke dit.
- Statusen har to nye felt, `brukt` og `brukt_sek`: hvor lenge punktet har gått. For et punkt uten varighet, som en tale
  uten fast lengde, er det det eneste tallet.
- API-et svarer alltid med JSON, også når menigheten ikke bruker kjøreplaner (`modul`) og når noe går galt hos oss
  (`intern`). Før fikk Companion en nettside.
- `?mote=` godtas bare som et tall. To `mote=` i samme adresse ga en feil på serveren; nå er svaret `ingen-mote`.
- Engelsk: hendelsen `bemanning.svar` forklares med «assignment», ikke «shift».

## 1.95.1 – 22. november 2026

**Engelsk: kjøreplanen heter «run sheet» overalt.**

- Salgssiden sa «run of show», mens appen sa «run sheet». Nå er det «run sheet» begge steder (ti tekster).
- Demoens beskrivelse for admin sier nå at én av kjøreplanene står som utkast («One of the run sheets is a draft …»).

## 1.95.0 – 21. november 2026

**Showflow kan kjøre i flere prosesser, så det er plass til flere samtidig, og en ny versjon kan legges ut uten at appen er nede.**

Uten noe nytt oppsett er alt som før. Med Redis (`REDIS_URL`) og Nodedash' nye valg «Prosesser» fordeles trafikken på flere
prosesser, og en ny versjon startes én prosess om gangen. Fremgangsmåten står i DEPLOY.md.

- Live-visningen, chatten, notestativets «bla for alle» og intercomen virker på tvers av prosessene: de som er koblet til
  forskjellige prosesser, ser og hører hverandre som før.
- Den som er koblet til en prosess som startes på nytt, kobler seg til igjen av seg selv.
- Tidsjobbene (påminnelser, kalendersynk, faste møter, rydding og webhooks) kjører i bare én prosess om gangen, og en annen tar
  over hvis den stopper.
- Takstgrensene (for mange forsøk på et skjema, i API-et og i chatten) og målingen av samtidig bruk gjelder alle prosessene
  sammen.
- Skrus flere prosesser på i Nodedash før Redis er satt opp, kjører tidsjobbene likevel bare i én av dem, og feilloggen sier fra.

**Språk**

- Engelsk: «møte» heter nå «service» overalt (før både «meeting» og «service»), kjøreplanen «run sheet», og vakt «assignment».
  Rundt 250 tekster er rettet eller gjort like (britisk stavemåte, «Ending approx.» begge steder, «custom domain», «audio
  interface», «music stand» med liten forbokstav midt i en setning, og flere).
- Norsk: noen få rettelser («ennå», «enkeltadresser», norske anførselstegn).
- Nytt verktøy for språkvask: `node scripts/sprakark.js lag <språk>` lager et regneark med alle tekstene (også salgssiden) som en
  med språket som morsmål kan rette i, og `les` leser rettelsene inn igjen. Arkene for norsk og engelsk ligger klare.

**Personvern**

- Personvernerklæringen (utkast) sier nå at IP-adressen kan ligge i minnet på våre egne servere i høyst ett døgn for å stoppe
  misbruk, ikke bare i øyeblikket.

**Drift**

- Ny avhengighet: `ioredis`. Ingen migreringer. Nye miljøvariabler, alle valgfrie: `REDIS_URL` og `REDIS_PREFIKS`
  (`NODEDASH_INSTANCES` settes av Nodedash). Redis skal stå på samme maskin som appen (arbeider-2), se DEPLOY.md.

**Tester**

- Ny pakke `test-prosesser`: en egen Redis og to servere mot samme database (lederen og overtakelse, takstgrensen, samtidig bruk,
  live, notestativet, chat, intercomen med lyd, kall, reserven, nye kanaler og grensen per person, en prosess som stopper eller
  dør, og en som starter mens Redis er nede). Hoppes over på en maskin uten `redis-server`. Hele pakken uten Redis er uendret.

## 1.94.0 – 21. november 2026

**Redigeringen av et møte er kortere: kjøreplanen og øvelsen har hver sin side.**

- Under «Rediger» står kjøreplanen og øvelsen nå som to små bokser i stedet for lange lister. Boksen viser hvor mange
  punkter det er, når planen er ferdig og de første punktene (øvelsen også dag og klokkeslett, eller «Ingen øvelse»).
  Trykk på boksen for å komme til siden der du legger til, endrer, flytter og sletter punkter.
- Kjøreplanens side har alt som sto på redigeringen før: punktene, «Hent fra mal eller et annet møte», nytt punkt,
  «Lagre som mal», teksten på siste linje og publiseringen. Øvelsens side har klokkeslettet, punktene og «Fjern øvelsen».
- Etter at du har lagret noe, kommer du tilbake til den samme siden, ikke til redigeringen. Hver side har en boks for
  den andre delen, og «← Til redigeringen» øverst.
- Detaljene, bemanningen, intercomkanalene og toppbildet står på redigeringen som før.

**Tester**

- De to sidene, boksene og hvor hvert skjema sender deg, i test-redigering; trykket på boksen, dra-og-slipp og notearkene
  på kjøreplanens side i test-nettleser; sidene i test-moduler og test-sikkerhet. test-crawl går gjennom begge sidene.

## 1.93.0 – 16. november 2026

**Intercom: egne kanaler på hvert møte.**

- **Kanaler på møtet.** Under «Rediger» på et møte er det et nytt kort, «Intercom på dette møtet». Der lager du kanaler som
  bare gjelder det møtet (for eksempel «Kamera/TV» på en konsert), og krysser av hvilke roller på møtet som skal få hver
  kanal. Også rollene som bare finnes på dette møtet kan velges. Ingen roller krysset av: alle som står på møtet.
- Kanalene står i intercomen på møtedagen og øvelsesdagen, øverst i lista, for dem som står på møtet og ikke har takket nei
  (og for admin og basestasjonen). Dagen etter er de borte av seg selv. Slettes møtet, slettes kanalene også.
- De faste kanalene under Innstillinger → Intercom-kanaler virker som før, og en kanal på et møte vises ikke der.
- Admin, ansatt og møteleder kan lage, endre og slette kanalene på møtet. Høyst 8 per møte. Endringer slår gjennom i
  intercomen med én gang, også for dem som har den åpen.
- Kanalene kopieres ikke når et møte kopieres eller lages fra en mal. Et møte i en serie med en egen kanal regnes som endret,
  og blir ikke slettet om serien kortes ned.
- Varsel ved aktivitet gjelder fortsatt bare dem som er lagt til en fast kanal.

**Drift**

- Migrering 089 (`intercom_kanaler.meeting_id`). Ingen nye miljøvariabler.

**Tester**

- Kanalene på et møte over sentralbordet (hvem som får dem, rollene, takket nei, møtet i morgen, øvelsen i dag, sletting av
  møtet, grensen, andre møter og organisasjoner) i test-intercom, skjemaene i test-redigering, modulen i test-moduler, og
  redigeringssiden med en kanal i test-crawl.

## 1.92.0 – 16. november 2026

**Intercom: tilgang med roller, og ny tilgang virker med én gang.**

- **Tilgang med roller.** En kanal med «bare de som er lagt til» kan nå også få roller (Intercom-kanaler → Tilgang).
  Alle som har rollen som vanlig rolle, eller står i den på et møte eller en øvelse i dag og ikke har takket nei, får
  bruke kanalen. Varsel ved aktivitet får fortsatt bare de som er lagt til.
- **Rettet: den som fikk tilgang, så den ikke før intercomen ble åpnet på nytt.** Hadde personen ingen kanaler da
  intercomen ble åpnet, sto det «ingen kanaler» til siden ble lastet på nytt (på iPhone som app: lukket og åpnet). Nå
  sjekker siden selv hvert 15. sekund og hver gang den vises igjen, og laster seg på nytt når personen har fått en kanal.
- **Rettet: en kanal du nettopp hadde fått, sto med lytting av.** Telefonen husket hvilke kanaler du lyttet på, og en ny
  kanal var ikke med i den lista, så ingen hørte noe der. Nå er lytting på for en kanal du får, både mens intercomen er
  åpen og når du åpner den igjen. En kanal du har slått av selv, står fortsatt av.
- Intercomen leser rollene på nytt hvert minutt, så endringer i bemanningen og et nytt døgn slår gjennom av seg selv.

**Drift**

- Migrering 088 (rollene på kanalene). Ingen nye miljøvariabler.

**Tester**

- Tilgang med roller over sentralbordet (vanlig rolle, møtet i dag, øvelsen i dag, takket nei, i morgen, en annen
  organisasjons rolle, skjemaet uten rollene) i test-intercom, og intercomsiden i en ekte nettleser i test-nettleser.

## 1.91.0 – 15. november 2026

**API og webhooks: andre systemer kan lese fra Showflow og få beskjed når noe endres.**

**Integrasjoner (ny side under Innstillinger, bare for admin)**

- **API-nøkler for menigheten.** Admin lager en nøkkel og velger hva den får lese: møter (med kjøreplan, øvelse,
  bemanning og roller), personer (med e-post og telefon) eller sangbiblioteket (uten tekst og akkorder). Nøkkelen vises
  én gang, hører til menigheten og ikke til personen som laget den, og kan slettes når som helst. Høyst 10 nøkler.
- **Lese-API** på `/t/<menigheten>/api/v1`: `organisasjon`, `moter`, `moter/{id}`, `roller`, `personer` og `sanger`.
  Bare med nøkkelen i overskriften `Authorization`. Aldri personlige notater, private samtaler, designbestillinger,
  merknader på svar eller sangtekster.
- **Webhooks.** Showflow sender en signert melding til en adresse dere velger når et møte lages, endres eller slettes,
  når bemanningen endres, når noen svarer ja eller nei, og når en kjøreplan publiseres. Også møter fra faste serier og
  fra kalenderen. Meldingene har navn på møter, roller og personer, men aldri e-post eller telefon.
- **Sikker sending.** Bare offentlige https-adresser: interne adresser, localhost og Showflow selv avvises, og
  omdirigeringer følges ikke. Adressen og signeringsnøkkelen lagres kryptert, for en adresse kan selv inneholde en
  nøkkel (Slack og Zapier).
- **Nye forsøk.** Svarer ikke mottakeren, prøver Showflow igjen etter 1 minutt, 5 minutter, 30 minutter, 2 timer,
  6 timer og 24 timer. Feiler 5 meldinger på rad, stoppes webhooken til admin slår den på igjen. Siden viser de siste
  leveringene, og admin kan sende en test og sende en melding på nytt. Leveringene slettes etter 30 dager.
- **Dokumentasjon** for dem som bygger integrasjonen, på norsk og engelsk: `/api-dokumentasjon` og `/api-docs`.
- Ny modul, **Integrasjoner**, som MSP-admin kan slå av og på per menighet. Den er på for alle. Stengt i demoene.
- Det som gjøres med nøklene og webhookene, står i aktivitetsloggen.

**Personvern**

- Utkastene til personvernerklæringen og databehandleravtalen sier nå at opplysninger som hentes med API-et eller
  sendes med webhooks, går til systemer menigheten selv har valgt, og at de ikke er våre underdatabehandlere.

**Drift**

- Migrering 087 (nøklene, webhookene og leveringskøen). Ingen nye miljøvariabler: adressene krypteres med
  `KRYPTERINGSNOKKEL`, som SSO og tofaktor.

**Tester**

- Lese-API-et, siden og webhookene over HTTP (test-api), og leveringen mot en mottaker på maskinen (test-bakgrunn):
  signaturen, nye forsøk, stopp, tidsavbrudd, omdirigering, interne adresser, tre som kjører køen samtidig, grensen
  for det som venter, og ryddingen.
- At API-dokumentasjonen sier det samme som koden om forsøk, grenser og hendelser.

## 1.90.0 – 14. november 2026

**Personvernerklæring, vilkår og databehandleravtale, og skriftene på vår egen server.**

**Personvern, vilkår og databehandleravtale**

- **De tre dokumentene er skrevet**, på norsk og engelsk, ut fra hva Showflow faktisk lagrer, hvem som ser hva, og hvem
  opplysningene sendes videre til. **De er utkast** til de er gjennomgått og har fått en dato. Et utkast vises ikke for
  besøkende, og ingen lenker peker dit. MSP-admin ser utkastene på `/personvern`, `/vilkar` og `/databehandleravtale`
  (engelsk: `/privacy`, `/terms` og `/dpa`), merket som utkast.
- **Når de publiseres**, får salgssiden, demosiden og bunnteksten i appen lenker til dem, og kontaktskjemaet en lenke til
  personvernerklæringen. Sidene kan skrives ut eller lagres som PDF.
- **Avtalen inngås når prøveperioden startes.** Siden sier da at starten er et ja til vilkårene og databehandleravtalen.
  Tidspunktet, versjonene og hvem som trykket, står på organisasjonen i `/master`. En organisasjon som er laget for hånd,
  står som «ikke godtatt i appen».
- Et dokument med noe igjen i [KLAMMER] (noe som skal fylles inn eller avklares) kan ikke publiseres ved et uhell: det er
  et utkast til klammene er borte.

**Personvern i appen**

- **Skriftene ligger på vår egen server.** Før ble de hentet fra Google, som da fikk IP-adressen til alle som åpnet en
  side. Nå henter sidene ingenting fra andre enn oss.
- **Henvendelser fra kontaktskjemaet slettes to år etter siste melding.** Før ble de liggende til de ble slettet for hånd.
  Feilmeldinger fra kunder følger menigheten, som før.
- Utleveringen når en menighet sier opp, har med når vilkårene ble godtatt. Designbestillinger og private samtaler er
  fortsatt ikke med (besluttet 14. november).

**Drift**

- Migrering 086 (når vilkårene ble godtatt). Ingen nye miljøvariabler.

**Tester**

- Nye sjekker for dokumentene og sidene: at et utkast aldri vises, at teksten ikke kan inneholde skript, at norsk og engelsk
  har samme oppbygning, og at tallene i dokumentene (prøveperiode, sletting, innlogging) er de samme som koden bruker.
- Sjekker for at ingen side henter skrifter eller stilark fra en fremmed vert.

## 1.89.0 – 14. november 2026

**Intercom uten internett, kalenderoppføringer så lange som møtet, og to feil i notestativet.**

**Intercom**

- **Intercomen fortsetter når internett faller ut.** Mens nettet virker, kobler enhetene seg også direkte til hverandre på
  lokalnettet. Mister dere internett, går lyden den veien i stedet, og siden sier «Uten kontakt med serveren. Lyden går
  direkte på lokalnettet.» Kanalene, «Lytt», «Kall» og basestasjonen mot det kablede anlegget virker som før. Når nettet er
  tilbake, kobler alle til igjen av seg selv. Under kanalene står «Reserve uten internett: klar (n)» når n enheter nås direkte.
- **Det reserven ikke gjør:** ingen ny kan koble seg til før nettet er tilbake, og en side som lastes på nytt, er ute.
  Enhetene må være på samme nett, og et gjestenett som skiller enhetene fra hverandre, gir ingen reserve (da står det
  «når ingen direkte»). Høyst 16 enheter per menighet er med i reserven.
- Bare adresser på lokalnettet brukes. Reserven går aldri over internett, og ingen får adressen til en som sitter et annet sted.
- Intercomen merker selv at serveren ikke svarer, også når tilkoblingen ikke er brutt (etter noen sekunder).
- **Rettet: en sjelden gang ble en som nettopp hadde koblet til, kastet ut.** Én gang i minuttet sjekker serveren at alle
  som er inne, fortsatt har tilgang. Koblet du til i akkurat det øyeblikket, kunne du få beskjed om at intercomen var
  stengt eller at du ikke hadde tilgang, og siden prøvde ikke igjen før den ble lastet på nytt. Feilen har vært der siden
  intercomen kom i 1.81.

**Kalenderen**

- **Oppføringen i kalenderen varer så lenge møtet gjør.** Har kjøreplanen varigheter, slutter oppføringen når «Ferdig ca.»
  sier. Uten varigheter, og mens kjøreplanen er et utkast, gjelder menighetens faste møtelengde som før.

**Rettet i notestativet**

- **Merknader på notene virket ikke.** Tegning på notesidene ble ikke lagret, og lagrede merknader ble ikke vist. Nå virker
  penn, marker, notat og viskelær igjen.
- **Med «Husk for meg» manglet capo-hintet.** Hadde du lagret en egen toneart, stoppet siden med en feil når den ble åpnet:
  «Capo 2 · Bandet spiller i A» kom ikke fram, og akkordarkene til sangene etter ble ikke tegnet.

**Tester**

- Nettlesertester for innboksen (samtalen som oppdaterer seg selv, begge veier, og «Kopier til Claude») og for notestativet
  (toneart, capo, Nashville, «bla for alle» og merknader). Det var de siste som fant de to feilene over.
- Intercom uten internett prøves med to ekte nettlesere og en basestasjon: serveren stoppes midt i samtalen.

## 1.88.0 – 13. november 2026

**Delte notater på punktene, tydeligere kjøreplan i mørkt tema, og feilsiden som ikke kom fram.**

**Notater**

- **Notater på punktene kan deles.** Under «Mitt notat» på møtesiden velger du hvem som skal se notatet: en eller flere av
  rollene på møtet (alle som står i rollen der, for eksempel kamerafolkene), eller alle som ser møtet. De ser det under punktet
  med navnet ditt, på møtesiden og i live-visningen, der det kommer med én gang. Uten noe valg er notatet bare ditt, som før,
  og bare du kan endre det.
- **Valget huskes til neste notat i samme møte.** Har du delt et notat med Kamera, er Kamera krysset av på neste punkt også,
  og under feltet står det hvem notatet deles med. Et notat du skriver i live-visningen, følger det samme valget.
- Notatfeltet i live-visningen lagrer også mens øvelsen kjøres. Før ble det notatet aldri lagret.
- Etter «Lagre» kommer møtesiden tilbake til punktet du skrev på, ikke til toppen.

**Bemanning**

- **I matrisen står de som har rollen som vanlig rolle, først.** Åpner du en celle, kommer de som har rollen blant sine
  «Vanlige roller» øverst under «Vanlig rolle», og resten under «Andre». Det samme gjelder på søndagsskolesiden. Har ingen
  rollen som vanlig rolle, er lista som før.

**Utseende**

- **Kjøreplanen er lettere å lese i mørkt tema.** Linjene mellom punktene var nesten usynlige mot kortet. Nå synes de, i
  alle lister i appen. På møtesiden står «Mitt notat» tett på punktet det hører til, så hvert punkt leses som én blokk.
- Inne hos en menighet er «Designet og levert av WLG Media» én liten linje nederst. Det store merket står bare på Showflows
  egne sider.

**Rettet**

- **Feilsiden «Noe gikk galt» kom ikke fram.** Fra 1.73 fikk nettleseren et brutt svar når noe uventet gikk galt i appen
  (en «Bad gateway»-side i stedet for vår egen), og feilen sto to ganger i feilloggen. Nå kommer feilsiden som den skal.
- En adresse med noe annet enn et tall der id-en skal stå, gir «Fant ikke siden» i stedet for feilsiden og et feilvarsel.
- For lange navn på personer, roller og maler ga feilsiden. Nå kortes de til det feltet tar, og en e-postadresse over 254
  tegn avvises.
- Rollesiden kunne endre eller slette en type som bare finnes på ett møte, og «flytt» med en ukjent retning flyttet rollen ned.
- Søndagsskolens plan og matrisen regnet «i dag» etter UTC, så gårsdagens møte sto der den første timen etter midnatt.

**Tester**

- Skjemaene for roller, maler, søndagsskolen og design sendes nå av testene, og hvert skjema i pakken får for lange tekster,
  for store tall og id-er som ikke er tall. Det var den runden som fant feilen med feilsiden.

## 1.87.0 – 12. november 2026

**Notestativet under øvelsen, EasyWorship for skjermteknikeren og tryggere innlogging.**

**Notestativet**

- **Notestativet følger øvelsen.** Har øvelsen før møtet egne sanger, viser notestativet øvelsens sanger mens styreren kjører
  øvelsen, og «Spilles nå» følger punktet. Øverst står «Øvelsen» og «Møtet», så du kan bytte selv. Bytter styreren mens du har
  siden oppe, sier den fra med en lenke; den bytter aldri liste av seg selv midt i en sang. Presentasjonsvisningen følger også
  øvelsen. Uten sanger i øvelsen er alt som før.
- **Merknader på noter fra sangbiblioteket blir lagret.** Tegnet du på et noteark som lå på sangen i biblioteket, sto det «Ikke
  lagret», og tegningen var borte neste gang. Bare noter lastet opp på selve møtepunktet virket.
- **Den som har styringen, kan bla for alle i noter fra sangbiblioteket.** Før ble de andre stående på side 1.
- **Sidene i et noteark kan flyttes:** dra dem, eller bruk pilene (også på telefon og med tastatur), i sangbiblioteket og på et
  punkt i møtet.

**EasyWorship**

- **Skjermteknikeren kan laste ned fila selv.** Under Innstillinger → Roller: kryss av «EasyWorship-eksport for dem som er satt
  opp i rollen». De som er satt opp i den rollen på et møte, får «Last ned til EasyWorship» på møtesiden når kjøreplanen er
  publisert. Før måtte en admin, ansatt eller møteleder laste den ned for dem.

**Oversikt**

- **Aktivitetsloggen viser endringer i kjøreplanen:** punkter som er lagt til, endret, flyttet og slettet, maler som er satt inn
  og planer som er kopiert, også i øvelsen. Nytt filter «Kjøreplan».
- **«Fravær» viser de fem neste vaktene dine øverst,** så du ser hva du er satt opp på før du melder fravær.
- **Polsk og ukrainsk bøyer tall riktig** («3 spotkania», «21 зустріч»).

**Sikkerhet**

- **Bytter du passord, logges alle andre enheter ut.** Før var en innlogging gyldig i 30 dager også etter et passordbytte.
  **Alle må logge inn på nytt én gang etter denne oppdateringen.**
- **Tofaktor kan ikke settes opp på nytt mens den er på.** «Start oppsett» fjernet den aktive tofaktoren uten å spørre om
  passordet. Nå må den slås av med passordet først.
- **En ugyldig videresending fra en kalenderlenke kunne stoppe hele appen.** Den avvises nå som en vanlig feil.

**Drift**

- Nye feil i feilloggen sendes som én oppsummering på e-post til MSP-admin, høyst hvert femte minutt.
- Notestativet og chatten melder JavaScript-feil i nettleseren til feilloggen: bare feiltypen og stedet i koden.
- «Send på nytt» i innboksen sender én e-post selv om knappen trykkes to ganger.
- Tabellen med de gamle e-postinnstillingene (fra før 1.65) er fjernet.

## 1.86.0 – 10. november 2026

**Intercom: basestasjonens oppsett kan lagres, og telefonen sier fra om skjermen.**

- **Basestasjonens oppsett kan lagres på organisasjonen.** Under portene: gi oppsettet et navn («Hovedsal») og trykk «Lagre
  oppsettet». Før sto porter, lydkort, terskler og nivåer bare i nettleseren, og var borte hvis PC-en ble byttet eller nettleseren
  tømt. Alle som får kjøre en basestasjon, ser de lagrede oppsettene øverst på siden, med «Hent» og «Slett». Det er plass til åtte.
- **En ny maskin henter oppsettet selv.** Har maskinen ikke noe oppsett fra før, og organisasjonen har lagret ett, tas det i bruk
  når siden har fått tilgang til lydkortet. Har dere flere, velger du hvilket.
- **Lydkortet finnes igjen på navnet.** Nettleseren gir hvert lydkort en id som bare gjelder den ene nettleseren. Oppsettet husker
  derfor også navnet på kortet, og finner det igjen på en annen maskin eller etter at nettleseren er tømt.
- **Et lydkort som mangler, står som «ikke funnet»** med navnet sitt, og basestasjonen starter ikke før kortet er koblet til eller
  du har valgt et annet. Før viste lista «Standard», og starten feilet uten å si hvilket kort som manglet.
- **På telefon sier intercomen fra om skjermen.** Lyden stopper når skjermen låses eller du bytter app; slik er telefonene, og det
  kan ikke en nettside endre. Intercomen holder skjermen på mens du er tilkoblet der telefonen tillater det, og sier hva som
  gjelder på din telefon. Kommer du tilbake etter at lyden har stått, står det «Lyden var av mens skjermen var låst eller appen var
  skjult», så du vet at du kan ha gått glipp av noe.

## 1.85.0 – 9. november 2026

**For den som planlegger og styrer, særlig på telefon.**

- **Kjøreplanen er kompakt på telefon:** håndtaket til venstre, punktet i midten og pilene oppå hverandre til høyre, på én rad.
  Hvert punkt tar omtrent halvparten så mye plass som før.
- **«Slett punktet» ligger under «Endre»,** nederst, og spør først. Før var det en stor rød knapp på hver rad, lett å treffe ved
  et uhell, og den slettet uten å spørre.
- **Møtemenyen står på én linje på telefon** (Oversikt, Rediger, Program, Under møtet), også på smale telefoner og på språk med
  lange ord. Et langt navn brytes inni sin egen knapp.
- **Matrisen på telefon:** ett kort per møte, med rollene under hverandre, i stedet for en tabell du måtte dra sidelengs. Trykk på
  en rolle for å velge folk, som før.
- **Live før start:** når møtet starter, nedtelling til start (de siste 12 timene) og det første punktet. Er starttiden passert,
  står «Venter på at møtet skal starte». Før sto det bare det.
- **Admin-sidene har organisasjonens navn øverst,** som resten av appen, ikke «Admin».

**Demoen og prøveperioden**

- **Demoen har intercom:** tre kanaler (Produksjon, Lyd og Lys), der Lyd og Lys bare er for dem som er lagt til. Den siste
  søndagen har kjøreplanen som utkast, så du ser hvordan det er for de frivillige og for den som planlegger.
- **Knappene på /demo står likt,** også når «Prøv som møteleder» brytes på to linjer.
- **En demo fra en nettleser uten språkønske får engelsk,** ikke dansk.
- **Prøveperioden på engelsk er engelsk hele veien:** siden bak lenken i e-posten, appen for den nye admin og standardrollene
  (Sound, Slides, Worship, Speaker, Service leader). Før var alt dette norsk, også for den som fylte ut skjemaet på engelsk.

**Søket:** «Sist brukt» på en sang regner ikke lenger med en kjøreplan som er utkast, for andre enn dem som redigerer møter. Den
kunne røpe at en sang står i en plan som ikke er publisert.

## 1.84.1 – 9. november 2026

**Intercomen på iPhone.** På iPhone, særlig som app på hjemskjermen, kunne mikrofonen åpnes uten at det kom lyd: måleren sto
stille, og den andre hørte ingenting. Prøvd mot showflow.church i Chrome virket alt, så feilen lå i hvordan iPhone starter lyden.

- **Opptaket startes på en måte iPhone tåler:** lyden fra mikrofonen får sin egen lydmotor, startet etter at mikrofonen er åpnet,
  og avspillingen startes igjen hvis iPhone stoppet den. Kommer det likevel ingen lyd innen et sekund, prøves en annen opptaksmåte
  før appen gir opp.
- **Et trykk hvor som helst starter lyden igjen** når iPhone har stoppet den (etter en telefonsamtale, eller når appen har vært i
  bakgrunnen).
- **Du får beskjed når mikrofonen ikke virker.** Meldingen («Mikrofonen er ikke tillatt», eller at den ikke gir lyd, med hva du kan
  gjøre) forsvant før med én gang du slapp knappen, og kunne derfor aldri leses. Nå står den til neste forsøk.
- **Lydstatus** nederst under «Lydoppsett»: hvordan lyden står akkurat nå, i tekniske verdier. Virker det ikke, send et bilde av den.

## 1.84.0 – 9. november 2026

**Forsiden og møtesiden for den frivillige.** Det du trenger, der du ser først.

- **Rollen din og svaret ditt rett i lista:** under hvert møte i «Dine kommende møter» står hva du er satt opp som (Lyd, Vokal …)
  og om du har svart. Har du ikke svart, er «Ja» og «Kan ikke» rett der, uten å åpne møtet. «Kan ikke» spør først, så ingen melder
  avbud ved et uhell.
- **«I dag» på møtedagen:** øverst på forsiden står dagens møte (eller øvelse) med rollen din, tiden og store knapper: «Følg møtet
  live», notestativet for musikere, intercomen når organisasjonen har en kanal du kan bruke, og kontrollrommet for den som styrer.
- **Kalenderen først:** til kalenderen din har hentet vaktene første gang, står «Få vaktene inn i kalenderen din» øverst med
  knapper for Google, Apple og Outlook. «Ikke nå» skjuler kortet; lenken står fortsatt nederst på siden.
- **Musikerroller:** under Innstillinger → Roller kan admin krysse av «Musikerrolle» (for dem som spiller eller synger). For dem er
  «Åpne notestativ» den store knappen på møtesiden; alle andre får «Følg møtet live» først. Demoen har det på bandrollene.
- **Kortere møteside på mobil:** ditt eget notat på hvert punkt ligger bak «Mitt notat», og står åpent når det står noe der.
- **Svarene i bemanningen står som ord** («Ikke svart», «Avbud») i stedet for et spørsmålstegn. Bekreftet er fortsatt ✓.
- **«Datoer» heter nå «Fravær»** i menyen, for det er der du melder dagene du ikke kan.

**Migrering 080.**

## 1.83.1 – 9. november 2026

**Rettelser fra en full gjennomgang av appen.**

- **«Prøv som …» på den engelske demosiden virker igjen.** Siden 1.58 fikk alle som ikke kom fra den norske siden, en
  feilside i stedet for demoen.
- **«@navn» står nå på ditt språk** («@name», «@namn» …) i hjelpeteksten om å nevne noen. Det sto på norsk i alle språk.
- **Entall der det bare er ett:** «Du har 1 møte du ikke har svart på» (ikke «1 møter»), «1 punkt i møteplanen», «1 ubemannet
  rolle» og flere, på alle språkene.
- **Live-visningen følger rollen din:** blir du møteleder mens live-visningen står åpen, ser du en kjøreplan som er utkast
  uten å laste siden på nytt. Blir en person deaktivert, kobles de fra live-visningen og chatten innen et minutt, og kommer ikke
  inn igjen.

## 1.83.0 – 9. november 2026

**Intercom: tilgang per kanal, varsel når det skjer noe, og direkte til én person.**

- **Tilgang:** under Innstillinger → Intercom-kanaler har hver kanal nå «Tilgang». Velg «Alle som er logget inn» (som før) eller
  «Bare de som er lagt til», og kryss av personene. Admin har alltid tilgang. En kanal du ikke har tilgang til, ser du ikke, og verken
  lyd eller kall kommer fram dit. Endringer gjelder med én gang, også for dem som er inne.
- **Varsel:** den som er lagt til i en kanal, får et varsel (i appen og på telefonen) når noen begynner å snakke eller kaller der og de
  selv ikke er inne i intercomen, høyst én gang per 10. minutt per kanal (et kall høyst én gang i minuttet). Trykk på varselet, så
  åpnes intercomen med den kanalen. «Varsle meg» på kanalen slår det av og på for deg selv.
- **Direkte:** velg en person under «Direkte» og hold knappen inne: bare den personen hører deg, og de ser «… snakker til deg». De andre
  ser ikke at dere snakker. ● foran navnet betyr at de er inne; er de ikke det, sender «Kall» et varsel om at du vil snakke med dem. Et
  direkte kall har «Svar», som gjør knappen din til en direkte samtale tilbake. Virker også i live-visningen og kontrollrommet.

**Migrering 079.**

## 1.82.0 – 9. november 2026

**Kjøreplanen som utkast.** Nå kan du jobbe med kjøreplanen i fred og publisere den når den er klar.

- **Utkast:** til den publiseres, ser bare admin, ansatt og møteleder kjøreplanen. Alle andre ser møtet, tiden og bemanningen som
  vanlig, men ikke punktene (heller ikke øvelsens), og får beskjeden «Kjøreplanen er ikke publisert ennå». Det gjelder møtesiden,
  notestativet, live-visningen, sceneklokka, kalenderen (øvelsen står der fortsatt, men uten punktene) og søket.
- **«Publiser kjøreplanen»** står øverst på redigeringssiden og på møtesiden (for admin, ansatt og møteleder). Alle i bemanningen
  får et varsel, i appen og på telefonen, og den som står i live-visningen, får planen med én gang. «Gjør til utkast» tar den tilbake.
  Møtelista viser «Utkast» ved møtene som ikke er publisert, og kontrollrommet sier fra.
- **Under Innstillinger → Oppsett** velger admin om nye kjøreplaner skal starte som utkast (også møter fra kalenderen og faste
  møter). Av som standard, og møtene som finnes, er publisert, så ingenting forsvinner for noen.
- Nevner du noen i et punkt mens planen er utkast, får de ikke varsel (de kan ikke se punktet ennå).

**Migrering 078.**

## 1.81.0 – 9. november 2026

**Intercom: walkie-talkie med kanaler, og basestasjon mot kablet intercom.** Ny modul (kan slås av og på per organisasjon som de
andre). Admin og ansatt lager kanalene under Innstillinger → Intercom (for eksempel Produksjon, Lyd, Lys og Kamera, høyst 16).

- **For alle innloggede** (Intercom i menyen, eller på telefonen som egen app fra hjemskjermen): velg «Lytt» (med eget volum) og
  «Snakk» per kanal. Hold den store knappen inne for å snakke, eller trykk kort for å låse den på; et nytt trykk slipper. På PC:
  hold inne mellomrom. Du ser hvem som er inne på hver kanal og hvem som snakker. «Kall» får kanalen til å blinke og pipe hos dem
  som lytter. Mikrofonen åpnes først når du snakker første gang; den som bare lytter, blir aldri spurt. Valgene huskes på maskinen.
- **I live-visningen og kontrollrommet:** knappen «Intercom» nede til høyre åpner kanallista. Når du er koblet til, ligger
  snakkeknappen fast nederst, og rett over den står hvem som snakker (og på hvilken kanal) og kall, også når kanallista er lukket.
  Du følger (eller styrer) møtet og snakker uten å gå fra siden. Samme valg som på intercomsiden. I kontrollrommet er mellomrom
  fortsatt «Neste»; der snakker du med knappen.
- **Basestasjonen** er en egen knapp under Innstillinger, for admin og dem admin har krysset av i den nye gruppen
  **«Basestasjoner»** på personsiden (også et vanlig medlem). Den kobler appen til et kablet intercomanlegg gjennom et lydkort, i Chrome eller Edge.
  Hver port er én kanal med én inngang og én utgang på lydkortet (kanal 1–8). Lyden fra anlegget sendes bare når det er lyd over
  terskelen, og «Demp mens appen snakker» stenger porten mens noen snakker fra appen, så de ikke hører seg selv igjen gjennom anlegget.
  Forsterkning inn, volum ut og målere per port.
- **Lyden** går gjennom serveren i sanntid (16 kHz, 64 kbit/s) og lagres aldri. Lyd sendes bare videre mens den som snakker, har
  knappen inne, så det som vises som «snakker», er nøyaktig det som går ut. Den som blir deaktivert, tas ut av gruppen
  «Basestasjoner» eller er i en organisasjon der modulen slås av, kobles fra innen et minutt.

Prøvd i Chrome med en testmikrofon. Ikke prøvd ennå: et ekte lydkort mot et kablet anlegg, og iPhone/Android. **Migrering 076 og 077.**

**Endringsloggen i appen viser alt igjen.** Avsnitt ble hoppet over (bare punktlister ble vist), så 1.73–1.80 og flere eldre
versjoner sto tomme under «Hva er nytt». Nå vises hele teksten for hver versjon.

## 1.80.0 – 8. november 2026

**OBS-kilde: punktet og tiden igjen i strømmen.** Med den samme personlige nøkkelen som for Companion (Min konto) kan du legge til en
nettleserkilde i OBS med adressen `…/api/v1/obs?nokkel=<nøkkel>`. Den viser et felt nederst i bildet med punktet som går og tiden
igjen, på gjennomsiktig bakgrunn, og feltet forsvinner når ingenting går. Med `&vis=punkt,tid,neste,klokke` velger du hva som vises,
og med `&plass=oppe` flyttes det opp. Rett etter at nøkkelen er laget, står den ferdige adressen til OBS klar til å kopieres.

## 1.79.0 – 8. november 2026

**Styringen og kontrollrommet er slått sammen.** De var blitt to sider for samme jobb. Nå er kontrollrommet den eneste styringen:
«Styring» i møtemenyen, «Livestyring» på forsiden og knappen i live-visningen går dit, og gamle lenker og bokmerker til styringen
sendes videre. Kontrollrommet har fått det som manglet: **«Endre»** (✎) på hvert punkt (tittel, varighet og notat; en sang beholder
tittelen fra biblioteket) og **«Nytt punkt»**, som legges rett etter det som går. Det krever nett og at du styrer; alt annet virker
uten nett som før. Det betyr også taster og fjernkontroll, sceneklokka på skjerm 2 og app-installasjon for alle som styrer.

## 1.78.0 – 8. november 2026

**Video fra capture card i sceneklokka.** I verktøyene nederst i sceneklokka (trykk eller flytt musa) er det nå et valg for video.
Velg capture cardet (eller et kamera), så vises bildet stort til venstre, og klokka, tiden igjen, punktet og «Neste» står i en kolonne
til høyre. Valget huskes på maskinen, så videoen starter av seg selv neste gang sceneklokka åpnes, også på skjerm 2 fra kontrollrommet.
Bildet går rett fra kortet til skjermen og sendes aldri noe sted, så det virker uten nett. Uten lyd. Nettleseren spør om lov til å bruke
kamera første gang; bare sceneklokka har lov til å spørre.

## 1.77.0 – 8. november 2026

**Stream Deck via Bitfocus Companion.** Under Min konto kan den som styrer møter (admin, ansatt, møteleder), lage en personlig
nøkkel. Med den kan Companion vise punktet som går, tiden igjen, neste punkt og «Ferdig ca.» på knappene, og trykke Neste,
Forrige, Stopp og ±1/±5 minutter, med de samme reglene som i styringen: bare én styrer om gangen, og overgangen fra øvelse til
møte virker også her. Oppskriften står på siden (modulen «Generic HTTP», adressen og headeren). Nøkkelen vises én gang og lagres
bare som en hash; «Lag ny nøkkel» gjør den gamle ubrukelig, og en deaktivert eller nedgradert person mister tilgangen med én gang.
Stengt i demoene. **Migrering 075.**

## 1.76.0 – 8. november 2026

**Fra øvelse til show med ett trykk.** På det siste punktet i øvelsen heter «Neste» nå «Start <møtets tittel> →» (eller «Start møtet →»),
og ett trykk går rett over til møtet og starter det første punktet, uten spørsmål. Live-visningen og sceneklokka bytter med det samme,
og «Neste:» viser møtets første punkt mens det siste punktet i øvelsen går. Det virker i styringen, i kontrollrommet (også uten nett,
for møtets plan kommer med når øvelsen kjøres) og med tastene og fjernkontrollen. Bryteren øverst virker som før.

## 1.75.0 – 8. november 2026

**Øvelsen kan kjøres live.** Har møtet en øvelse, får styringen og kontrollrommet en bryter øverst: «Møtet» eller «Øvelsen».
Velger du øvelsen, viser styringen, live-visningen og sceneklokka øvelsens punkter med øvelsens klokkeslett, og live-visningen og
sceneklokka er merket «Øvelse før møtet». «Neste», tidsjusteringen, kjapp endring og «Nytt punkt» gjelder øvelsen så lenge den
kjøres. Å bytte stopper det som går (du blir spurt først), så det aktive punktet alltid hører til lista som vises. I kontrollrommet
krever byttet nett, for den andre lista hentes fra serveren; alt annet virker uten nett som før. Fjernes øvelsen mens den kjøres,
går live tilbake til møtet. Notestativet følger fortsatt bare møtet. **Migrering 074.**

## 1.74.0 – 8. november 2026

**Øvelsen før møtet blir med i malene og de faste møtene.** Lagres en møteplan med øvelse som mal, tar malen med øvelsens punkter,
klokkeslett og hvor mange dager før møtet den er (samme dag, dagen før …). Settes malen inn i et møte uten øvelse, får møtet øvelsen;
har det en fra før, beholder den tiden sin, og punktene legges nederst i den, som ved «Kopier fra et annet møte». Faste møter som bruker
malen, får øvelsen på hvert møte. Malsiden viser øvelsen for seg. Stoppes en fast serie, regnes en øvelse som er lik malens ikke som en
endring, så møtene ingen har rørt, slettes som før. **Migrering 073.**

**Påminnelsen på e-post nevner øvelsen.** Gjelder øvelsen personen (samme regel som kalenderen: punktenes roller, eller alle når punktene
ikke er merket), regnes dagene fra øvelsen, og e-posten sier når den er. Den som øvelsen ikke gjelder, får påminnelsen som før, regnet
fra møtet. Fortsatt én påminnelse per møte.

**Annet:** en ny testpakke, `test-bakgrunn`, for det som til nå bare var prøvd for hånd: påminnelsene (også uten e-post, når smtp2go
svarer «failed» og uten modulen Bemanning), kalenderimporten mot en ekte kalenderfil (gjentakelser, strøkne datoer, UTC-tid, godtatte
møter som følger kalenderen, avlysning, feil og to samtidige), og tofaktor (kodene fra RFC 6238 og reservekodene).

## 1.73.0 – 8. november 2026

**Prøveperiode fra «Bestill en demo».** Skjemaet på salgssiden lagres i innboksen som før, og i tillegg får de en lenke på e-post.
Lenken lager deres egen organisasjon med navnet på menigheten, gjør dem til admin med passordet de velger, og logger dem inn.
Den varer i 30 dager, med alt utenom eget domene, og en linje øverst sier hvor lenge. De får påminnelse på e-post 7 dager og
1 dag før, og henvendelsen dukker opp som ulest i innboksen. Når tiden er ute, stenges den med en side som sier hvem de kan
kontakte, og 60 dager etter slettes den. Under organisasjonen i /master: «Gjør om til lisens» og «Forleng 14 dager».
Høyst tre lenker til samme adresse i døgnet. **Migrering 072.**

**Express 5** (fra 4). Ingen endring du skal merke.

**Språkvask** av svensk, dansk, tysk, spansk, polsk og ukrainsk: tysk bruker «du» overalt (feilsider og innlogging sa «Sie»),
dansk sier «prøve» om øvelsen før møtet, polsk har ikke lenger verbformer som bare passer menn, ukrainsk har én apostrof, og
eksempeladressene er på landets eget domene. En gjennomlesing av en med språket som morsmål er fortsatt å anbefale.

**PDF-er på iPhone som app sendte deg ut av appen uten vei tilbake.** På hjemskjermen åpner iOS en fil inni app-vinduet,
også når lenken ber om et eget vindu. Nå kommer det et lite ark i appen: «Lagre eller del» åpner delingsarket (Arkiver i Filer,
Skriv ut, send), og «Lukk» tar deg tilbake. Gjelder PDF-ene, CSV-filene, EasyWorship, noter og vedlegg. På PC og Android er det som før.

**Salgssiden er oppdatert:** øvelse før møtet, sceneklokke og kontrollrom (også uten nett), programmet med logo og toppbilde, bare én
som styrer, og tre nye spørsmål (nettet faller ut, to som styrer, bare en del av Showflow). Teksten om egen e-posttjener er borte,
for e-posten går gjennom Showflow fra 1.65.

**Raskere for menigheter med mange møter.** Forsiden, kalenderfeeden, søndagsskolen, bemanningsmatrisen og «Kopier fra» henter bare
møtene de viser, ikke hele historikken.

**Strengere regler for skript.** Bare skript fra appen selv, og skript med en engangskode som er ny for hver side, kjøres. Et skript
noen klarer å skrive inn på en side, kjøres ikke.

**SSO kjenner igjen folk på kontoen hos Google og Microsoft, ikke bare på e-posten.** Første innlogging kobler personen til kontoen;
får en annen konto den samme e-posten senere, kommer den ikke inn. Admin kan fjerne koblingen under Personer, hvis noen har fått en
ny konto. **Migrering 071.**

**Annet:** Dockerfile og docker-compose.yml er skrevet om for dagens app (MariaDB, migreringer ved oppstart). To nye testpakker:
skjemaene på personsiden, i oppsettet og på møtesiden, og skriptene i en ekte nettleser (Chrome).

## 1.72.0 – 7. november 2026

**Kontrollrommet: styr møtet fra PC eller Mac, med sceneklokka på skjerm 2, også uten nett.** Under «Under møtet» → Kontrollrom, eller fra styringen.
Kan installeres som egen app fra Chrome og Edge («Installer på denne maskinen»).

- **Sceneklokke på skjerm 2:** åpner et eget vindu på den andre skjermen (Chrome og Edge spør om lov første gang). Trykk «Fullskjerm» i vinduet.
- **Uten nett:** planen lagres på maskinen. Du kan trykke videre, og sceneklokka på samme maskin følger med. Når nettet er tilbake, sendes det med tiden du faktisk trykket.
  Styrte noen andre møtet imens, sendes det ikke, og du får beskjed.
- **Taster:** mellomrom, → og Page Down for neste, ← og Page Up for forrige, så en fjernkontroll for presentasjoner virker.
- Å endre punkter gjøres fortsatt i den vanlige styringen.

## 1.71.1 – 7. november 2026

**Færre knapper på møtet.** Øverst står nå Oversikt, Rediger og Program, og en meny «Under møtet» med live, styring, sceneklokke og notestativ. På telefon får alle fire plass på én linje.
Har organisasjonen bare ett av verktøyene, står det som en vanlig knapp.

**Som app på telefonen kommer du alltid tilbake.** Lagt til på hjemskjermen har iPhone ingen tilbakeknapp, og noen sider ble en blindvei:

- **Presentasjonsvisningen** har en «Lukk»-knapp nederst i hjørnet. Den forsvinner etter noen sekunder og kommer igjen når du trykker på skjermen.
- **Programsiden** har et kryss øverst, siden knappene står nederst.
- **PDF-er, CSV-filer, EasyWorship og utleveringen** åpnes i et eget vindu i stedet for inni appen, der det ikke var noen vei ut igjen.

Testene går nå gjennom hver side som hver rolle og feiler på en side uten meny, tilbakelenke eller kryss, og på en fil som åpnes inni appen.

## 1.71.0 – 2. november 2026

**Egen tekst på siste linje.** Under punktene står fortsatt «Ferdig ca.» med klokkeslettet, men du kan skrive noe annet, for eksempel «Kirkekaffe», for møtet og
for øvelsen hver for seg. Det står på møtesiden, programsiden og i PDF-en. Live-visningen og styringen viser fortsatt «Ferdig ca.». **Migrering 070.**

**Du velger hva som står under toppbildet.** Der du laster opp bildet, kan du krysse av for å skjule navnet, tittelen på møtet, og dato og klokkeslett, når bildet allerede viser dem. Det gjelder
PDF-en og programsiden, og bare når det er et toppbilde. Valget gjøres under Merkevare for alle møtene, eller på møtet, der det går foran. I filen med bare øvelsen står øvelsens tid fortsatt. **Migrering 069.**

## 1.70.3 – 2. november 2026

**Knappene på programsiden står nå nederst:** PDF, utskrift, EasyWorship, forklaringene og lenken tilbake til redigeringen. Programmet kommer først.

**Medvirkende står nå til slutt** i PDF-en og på programsiden, etter øvelsen og programmet. Mange roller går over på neste side uten at en rad deles.

## 1.70.2 – 2. november 2026

**Ny rekkefølge på møtesidene.** Møtesiden: øvelse, kjøreplan, bemanning, chat, mine notater, design, antall besøkende og mat. Din egen vakt står fortsatt øverst, siden den er noe du må svare på.
Redigeringen: øvelse før møtet, kjøreplan, bemanning, og til slutt toppbilde og logo.

## 1.70.1 – 2. november 2026

**MSP-adminen fant ikke veien til MSP-siden når samme e-post også er en person i en organisasjon.** Innloggingen på showflow.church logget inn kontoen og sendte deg rett
inn i organisasjonen, uten noen lenke videre.

- **MSP-passordet virker nå på den vanlige innloggingen** og går rett til MSP-siden. Sperren og tofaktor er de samme som på `/master`.
- **Logger du inn med kontoens passord**, kommer du inn i organisasjonen, og profilmenyen har en lenke til MSP-siden, som spør etter MSP-passordet.
- Kontoens passord gir aldri MSP-tilgang, for en admin i organisasjonen kan kjenne det.

**Hele appen kunne krasje når en tilkobling ble brutt midt i oppkoblingen til live-visningen.** Det rammet alle kundene samtidig, og kunne skje ved et uhell (en telefon som bytter nett) eller
med vilje for hvem som helst med innlogging. Nå lukkes bare den ene tilkoblingen.

## 1.70.0 – 2. november 2026

**Innboks hos MSP-admin: kontaktskjemaet og feilmeldinger som samtaler.** **Migrering 068** (kjøres av Nodedash).

- **Kontaktskjemaet går til innboksen** i `/master`, ikke lenger på e-post. Du ser antallet uleste på knappen. Du svarer der som i en chat, og svaret går på
  e-post til adressen kunden skrev, med en personlig lenke der de kan lese samtalen og svare, så svaret havner i samme samtale. Svarer de rett på e-posten, går det til
  `KONTAKT_TIL`. Skjemaet sender ingen e-post av seg selv, heller ikke en bekreftelse: da kunne hvem som helst fått oss til å sende e-post til hvem som helst.
- **Kundene kan rapportere en feil** fra profilmenyen, som en samtale. Siden de var på, versjonen, nettleseren og rollen følger med. Svaret kommer som varsel i appen og
  på e-post. Bare personen og MSP-admin ser den, ikke organisasjonens admin. Stengt i demoene.
- **MSP-admin kan gi en feilmelding videre** med én knapp: en ferdig tekst med versjon, side, samtalen og feil fra feilloggen for organisasjonen, uten navn og e-post.
- Går et svar ikke ut, står det i samtalen med «Send på nytt». En sak kan lukkes og slettes, og åpnes igjen av seg selv når kunden skriver.

## 1.69.0 – 2. november 2026

**Livestyringen: klokke, tid igjen, kjapp endring, og bare én om gangen. Informasjon til alle som er med. Og kalendersynken skriver
ikke lenger over det du har endret.** **Migrering 064, 065, 066 og 067** (kjøres av Nodedash).

**Livestyringen**

- **Klokka og tiden:** øverst står klokka nå, tid igjen på punktet (rødt med minus når det går over tiden, «Brukt så langt» på punkter uten
  varighet) og «Ferdig ca.», som følger med mens møtet går. Hvert punkt viser også planlagt klokkeslett.
- **Kjapp endring:** −5, −1, +1 og +5 minutter på punktet som går. «Endre» på hvert punkt for tittel, varighet og notat, og «Nytt punkt»,
  som legges rett etter det som går. Live-visningen følger med med én gang.
- **Bare én kan styre:** kommer en annen med tilgang inn, får den som styrer et varsel med navn og nedtelling. **Ja** gir fra seg styringen,
  **Nei** beholder den, og uten svar innen ett minutt tar den nye over. Den som venter, ser hvem som styrer, og den som fikk nei, kan be igjen med
  en knapp. Serveren håndhever dette: den som ikke styrer, kan ikke endre noe.
- **Noen har gått:** lukker du styringen med X, er den ledig med én gang. Forsvinner du uten det, er den ledig etter halvannet minutt, og en
  som venter, får den senest etter ett minutt. Styringen gis ikke til noen som har gått fra siden.

**Roller på ett møte:** i møteredigeringen kan du legge til en rolle som bare gjelder det møtet, for eksempel en kameraoperatør på en konsert. Folk settes opp
på den som ellers, og den står på møtesiden, i PDF-en og kalenderen, og gir varsler, svar og bytte som alle andre. Du kan også fjerne en av organisasjonens
roller fra ett møte, for eksempel Lys på et møte uten lys: den forsvinner fra skjemaet og bemanningsforslaget, står som en strek i matrisen og teller ikke som
et hull, og de som sto på den, får beskjed. Den kan legges tilbake. Andre møter og Roller røres ikke. **Migrering 066 og 067.**

**Sceneklokke:** en egen fullskjermvisning for dem på scenen, med store tall: tid igjen på punktet (gult det siste minuttet, rødt med minus over
tiden), punktet som går og det neste, og klokka i hjørnet. Før møtet teller den ned til start, de siste seks timene. Den følger styringen i sanntid og
holder skjermen våken. Lenke på møtesiden, i styringen og i live-visningen. Krever innlogging, som live.

**Logoen** står nå i høyre hjørne: på hver side av PDF-en og utskriften, og på sidene i appen, ytterst til høyre i toppen. Live-visningen og styringen er som før.

**Toppbildet beskjæres ikke lenger.** Hele bildet vises, uansett format, på møtesiden, utskriften og i PDF-en. Det står bare på første side.

**Informasjon til alle som er med.** Feltet «Generell beskrivelse» på møtet heter nå «Informasjon til alle som er med», og teksten har
fått en egen boks der folk faktisk ser den.

- **PDF-en og utskriften:** egen boks under overskriften. Før sto teksten bare etter datoen, på én linje, uansett hvor lang den var.
  Boksen er også med i filen med bare øvelsen.
- **Live-visningen:** boksen står øverst og kan lukkes. Før viste ikke live-visningen teksten i det hele tatt.
- **Møtesiden:** samme boks. Linjeskift vises nå som linjeskift.
- Ingenting sendes ut, og ingen må bekrefte at de har lest.

**Rettet: kalendersynken skrev over det du hadde endret.** Endret du klokkeslettet eller tittelen på et importert møte, la hver
synkronisering kalenderens verdi tilbake. Nå endres et felt bare når det faktisk er endret i kalenderen siden sist. **Migrering 064.**
Gjør du noe om på et møte som allerede er satt tilbake, må du endre det én gang til, så står det.

## 1.68.0 – 2. november 2026

**Øvelsen og møteplanen kan lastes ned hver for seg.** Har møtet en øvelse, viser programsiden tre knapper: alt i én PDF, bare øvelsen og bare møteplanen.

- **Bare øvelsen** (`ovelse-<dato>.pdf`) har øvelsens dato og klokkeslett øverst, og ikke «Medvirkende», som er hele møtets bemanning.
- **Bare møteplanen** (`moteplan-<dato>.pdf`) er som før, uten øvelsen.
- Toppbilde og logo er med i alle tre.

## 1.67.0 – 1. november 2026

**Øvelse før møtet, klokkeslett i redigeringen, eget toppbilde og logo på planene, og flere tilganger på samme person.**
**Migrering 063** (kjøres av Nodedash).

- **Tid i kjøreplanen:** redigeringen og møtesiden viser nå klokkeslett og varighet på hvert punkt, og «Ferdig ca.» nederst.
  Dra et punkt, og klokkeslettene følger med. PDF-en og utskriften har fått egne kolonner for klokkeslett og varighet.
- **Øvelse før møtet:** et møte kan ha en øvelse med egen dato, eget klokkeslett og egne punkter (også sanger, filer og roller).
  Den står øverst i redigeringen, på møtesiden, i PDF-en og på utskriften, og møtelista merker møtet. Flyttes møtet til en
  annen dag, følger øvelsen med. Går øvelsen inn i møtet, sier redigeringen fra. Kopierer du planen fra et annet møte, blir
  øvelsen med.
  - **I kalenderen** blir øvelsen en egen oppføring. Er punktene merket med roller, får bare de med en av rollene den, så
    kjøkkenet slipper bandets øvelse. Uten merking gjelder den alle på møtet.
  - **Ikke med:** live-visningen, styringen, notestativet og EasyWorship viser bare selve møtet. Maler, faste møter og
    påminnelsene på e-post tar ikke med øvelsen ennå.
  - En sang på øvelsen teller ikke i statistikken eller CCLI-rapporten: rapporten gjelder framføring.
- **Toppbilde og logo:** last dem opp under Merkevare for alle planer, eller på ett møte for spesielle anledninger (det går
  foran). De vises på møtesiden, utskriften og i PDF-en. Bare PNG og JPEG, maks 5 MB. Logoen som allerede ligger under Merkevare, er en
  lenke og kommer ikke med i PDF-en, så den må lastes opp her for å komme med.
  - **Vern:** en PNG med riktig filhode og ødelagt innhold veltet HELE serveren første gang noen lagde PDF-en (pdfkit kaster
    fra et tilbakekall). Bildene pakkes derfor ut og sjekkes ved opplasting, se `src/planbilder.js`.
- **Flere tilganger på samme person:** Tilgangsnivå under Personer er nå avkrysning, så en person kan være både møteleder og
  søndagsskoleleder. Rettighetene er det den sterkeste gir (møteleder har allerede søndagsskolen), og alle tilgangene vises
  på personen. Ingen tilgangssjekk er endret, se `src/tilganger.js`.

## 1.66.1 – 1. november 2026

**Program-PDF-en var norsk for alle, og polske og ukrainske tegn ble til søppel.** PDF-en følger nå språket til den som laster
den ned: overskrifter, dato, punkttyper, «min» og «Ferdig ca.». Før var bare «Ferdig ca.» oversatt.

- **Tegnene:** pdfkits innebygde Helvetica har bare vesteuropeiske tegn, og resten ble stille til feil tegn uten noen feilmelding:
  «Paweł Łukasz» ble `Pawe"Aukasz`, og «Програма» ble `Aô@Cä3D0CÄ0`. Det gjaldt også titler og navn brukerne skriver selv,
  uansett språkvalg. PDF-en bygger nå inn Liberation Sans 2.1.5 (SIL Open Font License, lisensen ligger i `src/fonter/`).
- **Utseendet er nesten det samme:** fonten har de samme bokstavbreddene som Helvetica, så sidene brytes som før.
- **Størrelsen:** fontene er 1,2 MB i repoet. Bare tegnene som brukes, bygges inn, så en PDF går fra rundt 2,5 KB til rundt 28 KB.
- **Fortsatt ikke:** kinesisk, japansk, koreansk, arabisk, tigrinja og emoji blir firkanter i PDF-en. Resten av teksten står der, og
  «Skriv ut» på programsiden viser dem.
- **Utskriftssiden:** «Ikke satt» var norsk der også. Begge bruker nå samme tekst som resten av appen.

**Testene:** alle ti pakkene er grønne (1 974 sjekker).
- `test-oversettelser` leser nå filene som lager PDF: ingen bokstavelig tekst i `.text(…)`, og heller ikke andre steder i fila, siden
  «Medvirkende» og «Ikke satt» gikk utenom `.text(…)`. Den lager også den ekte PDF-en på alle åtte språk, og sjekker at hver tekst står
  der og at fonten har hvert tegn. Tekst i `<% … %>` i malene sjekkes også nå.
- `test-redigering`: en engelsk bruker får engelsk PDF over HTTP, en norsk får norsk, polsk og ukrainsk kommer ut som de ble skrevet,
  og tegn fonten mangler gir ikke en feilside.
- `pdfLinjer` er flyttet til `testhjelp.js` og leser nå fontens ToUnicode-tabell. Den gamle leste tomt for omtrent hver 256. PDF (en
  komprimert strøm kan slutte på byten `\r`), og en `catch` skjulte det.

## 1.66.0 – 31. oktober 2026

**Klokkeslett på punktene i programmet.** PDF-en og utskriftssiden viser nå når hvert punkt begynner, regnet fra møtets
starttid og varighetene foran det: 11:00 Velkommen, 11:05 Sang, og så videre. Nederst står «Ferdig ca.», samme tid som
live-visningen viser før møtet begynner.

- **Punkter uten varighet** teller som 0 minutter, samme regel som «forventet slutt» i live-visningen. Programsiden sier fra
  når det gjelder noen av punktene, siden klokkeslettene etter dem da kan bli for tidlige.
- **Har ingen punkter varighet,** vises ingen klokkeslett, og programsiden forklarer hvorfor.
- **Testene:** `test-redigering` leser teksten ut av den ekte PDF-en og sjekker at riktig klokkeslett står foran riktig punkt.

## 1.65.1 – 31. oktober 2026

**Admin i en organisasjon uten møter kom ikke inn.** Innlogging, valget av organisasjon, invitasjonen og «Gå til admin» i
master-panelet sender en admin til møtelista (`/admin`). Har organisasjonen ingen møtemoduler, for eksempel bare Design som
Betania Åseral, finnes ikke møtelista, og admin fikk «Fant ikke siden» etter hver innlogging. Feilen har vært der siden 1.63.

- **Rettet:** `/admin` sender nå til forsiden når organisasjonen ikke har møter. Det gjelder også gamle bokmerker. Alt under
  `/admin` (matrisen, faste møter, skjemaene) er fortsatt stengt.
- **«Gå til admin» vises ikke lenger for en suspendert organisasjon**, siden den ikke kan åpnes.
- **Test-e-posten** snakker ikke lenger om «SMTP-oppsettet».
- **Testene:** `test-moduler` følger innloggingene og master-knappen helt fram. `test-crawl` følger nå også lenkene fra
  master-panelet til organisasjonene, og sjekker at hver rolle havner på en side som virker etter innlogging. Begge feilet på
  denne feilen før rettelsen.

## 1.65.0 – 31. oktober 2026

**All e-post går nå gjennom smtp2go.** Du legger inn én API-nøkkel, og den gjelder alt appen sender. **Migrering 062** (kjøres
av Nodedash). **Legg inn nøkkelen før du pusher**, se DEPLOY.md: uten den sendes ingen e-post.

- **Én nøkkel for alt:** `SMTP2GO_API_KEY` og `EPOST_FRA` under Miljø i Nodedash. Invitasjoner, passordlenker, påminnelser og
  demoskjemaet på salgssiden går alle samme vei.
- **Avsender:** organisasjonens navn og adressen din, for eksempel «Filadelfia Bergen <noreply@showflow.church>». Har
  organisasjonen ikke eget visningsnavn, brukes navnet du ga den.
- **Kundene har ikke egen e-post lenger.** Siden Innstillinger → E-post er borte. Det de hadde lagret, ligger urørt i databasen,
  men brukes ikke.
- **Påminnelser** flyttet til Innstillinger → Oppsett. De som ikke hadde e-post satt opp, står på «ikke send»: de har aldri
  sendt påminnelser, og standarden ville ellers startet utsending til folk samme dag.
- **`/master` → E-post** viser hva som er satt opp, med en knapp for å sende en test til deg selv.
- **Går en e-post ikke ut,** får admin invitasjonslenken å kopiere, som før, og svaret fra smtp2go står i feilloggen.

**Vern, siden kontoen nå er felles:**
- **En demo sender aldri e-post.** Hvem som helst kan åpne en demo, og uten dette kunne de sendt e-post til hvem som helst fra din konto.
- **Grense per organisasjon:** 500 e-poster i timen (`EPOST_PER_TIME`), så én kunde ikke kan ødelegge leveringen for de andre.
- **Bare én mottaker per sending:** «a@x.no, b@y.no» i adressefeltet sendes ikke.
- **Påminnelser står stille uten e-post.** Jobben merker en påminnelse som sendt før den sender, så ellers hadde de gått tapt.
- **Nøkkelen** er aldri i databasen, på en side eller i loggen.

**Fjernet:** `nodemailer`, og alt vernet rundt kundens egen SMTP (portliste, interne adresser, feilkoder), som ikke trengs lenger.

**Testet:** alle ti pakkene er grønne (1 902 sjekker).
- `test-tilgang` (662, +25): formatet på kallet, feilsvarene (også 200 med `failed: 1`), avsendernavn og mottakere,
  demoene, grensen, demoskjemaet, at påminnelser ikke brukes opp uten e-post, og migrering 062.
- `test-sikkerhet` (548, +5): hele veien over HTTP mot et falskt smtp2go-API, lister med adresser, master-panelet,
  og påminnelsene i Oppsett.
- `test-kontoer` (82, +2): kontoreglene mot det samme falske API-et, og at en demo aldri sender.
- **31 sabotasjer, alle fanget, én først etter at testen ble skjerpet:** ingenting sjekket at påminnelsesvalget forsvinner fra Oppsett uten
  Bemanning. Testen fant også en ekte feil: `a@b@c.no` ble godtatt som mottaker.
- `npm audit`: 0 kjente sårbarheter.
- Sett i nettleseren: kortet i `/master`, påminnelsene under Oppsett, og at E-post er borte fra innstillingene.
- **Ikke prøvd mot ekte smtp2go**, siden det krever nøkkelen din. Særlig avsendernavn med æøå må sjekkes med ekte e-post: smtp2go
  dokumenterer det ikke. Se DEPLOY.md.

## 1.64.5 – 31. oktober 2026

**Appen tåler nå Cloudflare foran (oransje sky).** Ingen migrering. Innstillingene i Cloudflare står i DEPLOY.md, og
SSL må stå på «Full (strict)»: «Flexible» gir den evige omdirigeringen som tok ned siden.

- **Viktigst: ingenting bak innlogging kan havne i Cloudflare.** Cloudflare lagrer svar etter endelsen i adressen
  (`.pdf`, `.csv`, `.zip`) når svaret ikke sier noe annet, uansett om det krevde innlogging. Dataeksporten, programmet
  og rapportene sa ingenting, så neste besøkende kunne fått dem. Nå er alt privat, bortsett fra de offentlige filene.
  Dette ble rettet før det var i bruk med proxy over tid. **Slå ikke på skyen med en eldre versjon.**
- **Ekte IP-adresser:** Cloudflares adresser er innebygd, så grensene per IP (demoen, demoskjemaet) gjelder den enkelte
  besøkende. Uten dette var hele verden én adresse. Forfalskede adresser i kjeden hjelper fortsatt ingen.
- **Live-tilkoblinger:** Cloudflare kutter stille tilkoblinger etter 100 sekunder. Serveren sender nå hjerteslag hvert
  30. sekund, så live-visningen, notestativet og chatten holder seg oppe.

**Testet:** alle pakkene er grønne. 7 nye sabotasjer, alle fanget.
- `test-tilgang` (+8): adressene gjennom Cloudflare, IPv4 og IPv6, forfalskninger, og en adresse like utenfor.
- `test-sikkerhet` (+5): eksport, PDF og rapporter er private med og uten innlogging, offentlige filer kan lagres, og
  en ekte live-tilkobling får hjerteslag.
- **Ikke prøvd bak ekte Cloudflare.** Fornyelsen av sertifikatet bak proxyen er heller ikke prøvd, så følg utløpsdatoen.

## 1.64.4 – 31. oktober 2026

**Rettet: du som MSP-admin kan være designer (eller noe annet) hos en kunde.** Ingen migrering.

Når du var innlogget som MSP-admin, var du alltid den skjulte support-brukeren i kundens organisasjon. En person med
din e-post, krysset av som designer, ble aldri brukt, så du fikk verken bestillingene eller varslene.

- **Har organisasjonen en aktiv person med nøyaktig din e-post, er det nå deg.** Designtilgang, bestillinger, varsler
  og vakter følger den personen, og andre ser navnet ditt i stedet for «(support)». Du beholder full tilgang uansett
  hva personen selv har.
- **Legger du til din egen e-post mens du er innlogget som MSP-admin, gjelder det med én gang.** Ingen invitasjon og
  ingen e-post, for innloggingen din viser hvem det er. Inviterer noen andre adressen din, går det som vanlig.
- **Varsler:** nye bestillinger kommer i bjella. Push på telefonen slår du på under «Min konto», som nå er åpen når du
  har en egen person i organisasjonen. Den er per organisasjon.
- En adresse som bare ligner på din (`kåri@` mot `kari@`), teller ikke, heller ikke en deaktivert person.
- «Mer»-menyen viste «Min konto» også når siden var stengt, slik at lenken bare sendte deg til forsiden. Rettet.

**Står du allerede som «invitert» hos en kunde:** slett personen og legg deg til på nytt, eller åpne invitasjonslenken.

**Testet:** alle ti pakkene er grønne (1 856 sjekker).
- `test-kontoer` (80, +24): hele veien over HTTP, fra du legger deg selv til, via en bestilling fra kunden, til
  varselet og «Ta oppdraget», og at bestilleren får beskjed fra navnet ditt. Testen feilet før rettelsen.
- 17 sabotasjer, alle fanget. Én først etter at testen ble skjerpet: «full tilgang» ble bare prøvd på en side der rollen
  ikke betyr noe.
- Sett i nettleseren: legge seg selv til, varselet i bjella og bestillingen med «Ta oppdraget».
- **Ikke testet:** ekte push til en telefon. Push går til samme person som bjella, men krever en ekte enhet.

## 1.64.3 – 31. oktober 2026

**Rettet: utrullingen av 1.64 stoppet på migrering 061.** Ingen ny migrering: den rettede 061 kjøres på nytt.

Feilen var «Illegal mix of collations». Tabellene i produksjonen har sorteringen fra den gamle serveren
(`utf8mb4_general_ci`), mens en ny tabell får databasens standard (`utf8mb4_uca1400_ai_ci`). Lokalt er begge like,
så testene så det ikke. Migreringen stoppet før passordene ble fjernet fra personradene, så ingenting gikk tapt, og
den gamle versjonen kjørte videre. Den rettede migreringen tar også hensyn til den halvferdige tabellen.

**Også rettet, oppdaget underveis: to ulike adresser kunne bli samme konto.** Med en vanlig sortering er
`kåri@x.no` og `kari@x.no` like. Den som eide den ene, kunne dermed fått en passordlenke som satte passordet på
den andres konto, i alle organisasjonene. Dette er aldri lagt ut, for 1.64 ble ikke startet. Nå er `kontoer.epost`
`utf8mb4_bin`, og bare A–Z gjøres om til små bokstaver, så bare nøyaktig samme adresse er samme konto.

**Testet:** alle ti pakkene er grønne (1 832 sjekker).
- `test-tilgang` (629, +5): migreringen kjøres nå mot slik produksjonen faktisk så ut, med ulike sorteringer og en
  halvferdig tabell, og adresser som bare ligner.
- `test-kontoer` (56, +2): en admin inviterer en adresse som ligner på en bekreftet konto. Den legges ikke til, og
  passordet som settes via den, rører ikke den ekte kontoen.
- 6 sabotasjer, alle fanget, også den opprinnelige feilen.
- **Ikke testet på MariaDB 11.8** (produksjonens versjon). Utviklingsmaskinen har 12.3, men det som er brukt, er
  vanlig SQL som begge versjonene har.

## 1.64.2 – 31. oktober 2026

**ejs 7: `npm audit` viser 0 igjen.** Ingen migrering, og ingen endring i maler eller kode.

ejs 3.1.10 → 7.0.2. ejs drar ikke lenger inn noen pakker når appen installeres, så de fire moderate funnene fra 1.64.1
er borte, sammen med sju indirekte pakker (`jake`, `filelist`, `minimatch`, `async`, `brace-expansion`,
`balanced-match`, `picocolors`). Ingen annen pakke endret versjon.

Det som er endret i ejs 4–7, treffer ikke appen:
- **7:** opsjoner i dataene og `view options` leses ikke lenger. Appen har ingen, sjekket under kjøring. `views` og
  `view cache` virker som før.
- **6:** malen får en kopi av dataene uten prototype. Express har allerede slått dem sammen til et vanlig objekt.
- **5:** `client` er borte, og kommandolinjeverktøyet er skrevet om uten `jake`. Appen bruker ingen av delene.
- **4:** ny filstruktur med `exports`. `require('ejs')` virker som før, og appen henter ikke noe annet fra pakken.

**En ny felle, som utgivelsesnotatene ikke nevner:** malen kjører på kopien, men `include()` leser originalen. Er
`tittel` allerede en local, gir `<% var tittel = 'Ny'; %>` før en `include` partialen den GAMLE verdien, uten feil.
Ingen av malene gjør dette i dag (alle skrivinger i de 78 malene er gått gjennom). Send verdien med
`include('partials/x', { tittel: 'Ny' })`. Står også i CLAUDE.md.

**Testet:** alle ti pakkene er grønne (1 825 sjekker), med samme resultat som på 3.1.10.
- Alle 78 maler kompilerer til nøyaktig samme JavaScript i begge versjonene, og escapingen er lik.
- Hele `npm test` er kjørt med hver visning tegnet av både 7.0.2 og 3.1.10: 1 859 tegninger av 54 sider, ingen forskjell
  på en eneste byte. Kontrollert med fellen over, som sammenligningen fanger. De fem tofaktorsidene ingen test tegner, er
  tegnet for seg med oppdiktede data i begge versjonene, også de likt.
- `test-crawl` også med `NODE_ENV=production`, så maler og includes går gjennom `view cache`.
- `npm ci` fra en tom mappe, slik Nodedash gjør det.
- Sett i nettleseren: salgssiden, innloggingen og en demo som admin (forsiden, møteredigeringen, matrisen,
  live-styringen), uten feil i konsollen eller serverloggen. 25 sider hentet som admin svarer 200.
- Ikke prøvd i Nodedash ennå.

## 1.64.1 – 31. oktober 2026

**SSO slipper bare inn e-postadresser leverandøren står inne for.** Ingen migrering. Les DEPLOY.md før du
pusher: organisasjoner med Microsoft-innlogging på «common» må gjøre en endring.

Før godtok innloggingen den e-postadressen Google eller Microsoft oppga, uten å sjekke at den var bekreftet.
Administratoren av en hvilken som helst Microsoft-katalog kan skrive hvilken adresse som helst på sine brukere,
og via «common» kunne de dermed logge inn som en annen person som står på organisasjonens tillatelsesliste.

- **Google:** adressen må være bekreftet (`email_verified`).
- **Microsoft:** e-posten leses nå fra ID-tokenet, ikke fra et eget oppslag, og godtas bare når
  - Microsoft sier at domenet er bekreftet (`xms_edov`), eller
  - kravet mangler, og organisasjonen har skrevet inn sin egen katalog. Da kommer ingen andre enn deres egne
    inn hit, og innloggingen gjelder bare denne organisasjonen. En Directory ID må også stemme med tokenet.

  Sier `xms_edov` nei, gjelder det uansett. `preferred_username` brukes aldri som reserve. Tokenet må også være
  til vår app og ikke utløpt.
- Den som avvises, får en forklaring på sitt eget språk, og den som drifter, ser avvisningen i loggen.
  Innstillinger → SSO forklarer hva Microsoft-oppsettet krever.

**Dette er ikke hele veien.** Microsoft sier at e-posten ikke bør avgjøre tilgang i det hele tatt. Neste steg er
å knytte personen til leverandørens faste id (se ROADMAP.md, teknisk gjeld).

**Testet:** alle ti pakkene er grønne (1 825 sjekker).
- `test-tilgang` (624, +29): reglene for begge leverandørene, og hele veien gjennom den ekte ruten og de ekte
  malene med leverandørene byttet ut. Det dekker også det 1.64.0 ikke fikk testet: at en SSO-innlogging ikke
  husker kontoen, og at et ubekreftet passord fjernes. I tillegg feil `state`, tillatelseslisten og deaktiverte
  personer, som aldri har hatt en test.
- `test-sikkerhet` (538, +1): SSO-siden forklarer kravet.
- **28 sabotasjer, alle fanget, to først etter at testene ble skjerpet.** Testen av tillatelseslisten kunne ikke
  feile: den lette etter «Kontoen», som begge feilmeldingene begynner med, og personen hadde ingen rad å komme
  inn på. Nå brukes hele teksten og en person som ville kommet inn uten listen. Testen av `lesIdToken` brukte
  verdier som uansett ikke lot seg tolke.
- **Ikke testet mot ekte Google eller Microsoft.** Særlig Microsoft-veien er ny, siden den leser ID-tokenet.
  Prøv en ekte innlogging før du regner med den.

**`npm audit`:** 4 moderate funn, nye siden 1.64.0 og alle fra samme kjede (`minimatch` ← `filelist` ← `jake` ←
`ejs`). Bare `ejs` sitt kommandolinjeverktøy bruker `jake`, og appen bruker det aldri, så det nås ikke når appen
kjører. Rettelsen er ejs 7, en stor versjonshopp, og den er holdt utenfor denne endringen.

## 1.64.0 – 28. oktober 2026

**Én konto på tvers av organisasjoner.** **Migrering 061** (kjøres av Nodedash). Les «Ved
oppgraderingen» under og DEPLOY.md før du pusher.

Hver e-postadresse har nå én Showflow-konto. Passord, tofaktor og gjettingssperren gjelder alle
organisasjonene personen er med i. Navn, rolle, status og språk er fortsatt per organisasjon.

**Legge til en som allerede har en konto:**
- Har personen en **bekreftet** konto, legges de til med én gang og får en e-post «Du er lagt til i …»
  med lenke til innloggingen. Det blir ingen invitasjon og ikke noe nytt passord. Admin ser «… hadde
  allerede en Showflow-konto og er lagt til». Bekreftet betyr at personen selv satte passordet via en
  lenke som bare gikk på e-post: en invitasjon, «Send nytt passord» eller «Glemt passord».
- Er kontoen **ikke bekreftet**, går det som en vanlig invitasjon. Det gjelder alle kontoer rett etter
  oppgraderingen, og passord som en admin har satt eller kunne se lenken til. Personen velger et nytt
  passord én gang via e-postlenken. Da er kontoen bekreftet, og neste gang legges de til med én gang.
  Grunnen er at en admin kan kjenne et ubekreftet passord, og det skal aldri åpne en annen organisasjon.
- Uten e-postoppsett vises invitasjonslenken for admin som før. Er kontoen ikke bekreftet og allerede i
  bruk et annet sted, kan den lenken ikke brukes til å sette passordet. Siden forklarer hva personen kan
  gjøre: be om invitasjonen på e-post, bruke «Glemt passord» der de logger inn i dag, eller bruke
  Google/Microsoft.
- En lenke som har gått på e-post, vises ikke lenger for admin, for den skal bevise at personen eier
  adressen.

**Innloggingen på showflow.church/logg-inn** spør nå om e-post OG passord, og koden hvis kontoen har
tofaktor. Den som er med i flere organisasjoner, velger organisasjon etterpå. Med bare én går man rett
inn. «Bytt organisasjon» ligger i profilmenyen. Før viste siden hvilke organisasjoner en e-post var med
i, til hvem som helst. Nå vises lista først etter riktig passord, og svaret er det samme enten e-posten
finnes eller ikke. Lista viser navnet personen ser i appen, ellers organisasjonens navn.

**På et eget domene** er innloggingen organisasjonens egen, så adressen velger riktig organisasjon uten
noe valg.

**Hvem kan endre en konto som brukes flere steder:** bare personen selv («Glemt passord», tofaktor under
«Min konto») og du som master-admin. Organisasjonens admin kan ikke endre passord, tofaktor, sperre eller
e-post, men kan fortsatt endre navn og rolle, deaktivere og fjerne personen fra sin organisasjon.
Personsiden merker personen med «Flere organisasjoner».

**Ellers:**
- Gjettingssperren gjelder kontoen: fem feil i én organisasjon stenger også de andre en stund.
- En innlogging med Google/Microsoft gjelder bare organisasjonen den ble gjort i, og gir ikke
  «Bytt organisasjon». Den fjerner også et ubekreftet passord på en konto som brukes i en annen
  organisasjon.
- Demoene kobler seg aldri til ekte kontoer, så en ekte persons e-post i en demo gir en vanlig
  invitasjon og røper ingenting.
- Samme e-post to ganger i én organisasjon avvises med en melding. Før ga den en feilside.
- En konto uten rader igjen (organisasjonen er slettet) ryddes hver time. Brukes adressen på nytt
  før det, starter kontoen blank.

**Ved oppgraderingen (migrering 061):** har noen samme e-post i flere organisasjoner, får de én konto.
Passordet og tofaktor fra den ELDSTE raden med passord gjelder. Passordene på de andre radene slutter å
virke, og de som merker det, bruker «Glemt passord». DEPLOY.md har en spørring som viser hvem det gjelder.
Ingen kontoer er bekreftet etter oppgraderingen.

**Testet:** alle ti pakkene er grønne (1 795 sjekker).
- **Ny `test-kontoer`** (54), med egen server og en liten falsk e-posttjener. Den prøver hele
  veien over HTTP: invitasjon på e-post → bekreftet → lagt til i en ny organisasjon med én gang (med
  e-post) → innlogging og valg på showflow.church (CSRF, en annens rad, tofaktor, bytte, utlogging,
  ingen røping). Den prøver også at et passord admin kjenner, aldri åpner en ny organisasjon, at
  «Glemt passord» bekrefter kontoen, at admin ikke kan endre en delt konto mens master-admin kan,
  gjettingssperren på tvers, eget domene og demoen. Til slutt kjøres tilgjengelighetssjekken fra
  test-crawl på de nye sidene.
- `test-tilgang` (595, +37): kontoreglene i datalaget og selve migreringen. Migreringen
  kjøres på en tom testdatabase med gamle rader, og testen sjekker at den eldste med passord vinner,
  at demoer og skjulte rader holdes utenfor, at kopiene på radene fjernes, og at en ny kjøring ikke
  endrer noe.
- **59 sabotasjer, alle fanget på første forsøk.** Én ble utelatt fordi den ikke kan feile: vilkåret
  som holder demoene utenfor valglista, er dobbelt sikret, siden en demorad aldri får en konto.
- `test-kontoer` sjekker også svartiden: en ukjent e-post bruker like lang tid som et feil passord.
- Sett i nettleseren: innloggingen, valget med to organisasjoner, «Bytt organisasjon» i profilmenyen,
  personsiden og de to variantene av invitasjonen.
- Ikke dekket av en test: at SSO-innloggingen fjerner et ubekreftet passord og ikke husker kontoen.
  Det krever en ekte Google/Microsoft-innlogging. Regelen i datalaget er testet.
- `npm audit`: 0 kjente sårbarheter.

## 1.63.0 – 28. oktober 2026

**Moduler: du velger hvilke funksjoner hver kunde har.** **Migrering 060** (kjøres av Nodedash).
Alle eksisterende organisasjoner har alt som før.

**Åtte moduler:**
- Bemanning
- Kjøreplan og live
- Sanger og notestativ (krever Kjøreplan)
- Chat
- Søndagsskole
- Besøkstall
- Matplanlegging
- Design

Møtelista finnes så lenge minst én møtemodul er på. Med bare Design har kunden ingen møter i det hele
tatt, og med bare Bemanning har de møter og vakter, men ingen kjøreplan eller sanger.

- **Du som MSP-admin** slår moduler av og på under `/master/tenants/:id` → «Funksjoner».
- **Kundens admin** kan i tillegg skjule moduler de har, men ikke bruker, under Innstillinger → Oppsett →
  «Funksjoner». De kan aldri slå på noe du har slått av; den står gråtonet med «ikke slått på for dere».
  Endringen står i aktivitetsloggen, og du ser i `/master` hva organisasjonen har skjult selv.
- **Av betyr av:** modulen er skjult i menyene, på forsiden, møtesiden, redigeringen, i søket og i
  innstillingene. Den er OGSÅ stengt: sidene og skjemaene svarer 404 uansett hvordan man kommer dit.
  Dataene blir liggende og kommer tilbake når modulen slås på igjen.
- Bakgrunnsjobbene følger med. Uten Bemanning sendes ingen påminnelser, og uten møter blir det ingen
  kalenderimport og ingen nye faste møter.
- Uten Bemanning finnes det ingen «mine møter», så forsiden viser alle kommende møter. Uten møter
  viser den designkortet eller en forklaring. Med bare Design ligger Design i bunnmenyen.

**Vernet mot å endre noe skjult.** Fire skjemaer lagrer flere ting på én gang. Med en modul av ville de
stille endret det som var skjult:
- visningsvalgene under Oppsett, en hel gruppe;
- ja/nei på bemanning, som også rydder bort ubesvarte vakter;
- vanlige roller og designtilgang på en person;
- egne visningsvalg under «Min konto».

Nå lagres bare det skjemaet faktisk viste.

**Testet:** alle ni pakkene er grønne (1 704 sjekker).
- **Ny `test-moduler`** (34): hver modul av gir 404 på alle sidene og skjemaene dens, også med gyldig
  CSRF, og på igjen svarer de. Den sjekker også at Sanger følger Kjøreplan, at det ikke finnes møter
  uten møtemoduler, at sidene følger modulene, organisasjonsnivået (bare admin, CSRF, kan ikke slå på
  masters valg), master-ruten, at data blir liggende, og de fire skjemaene over.
- `test-tilgang` (558, +20): reglene, lagringen på begge nivåer, organisasjonsgrensen, CASCADE,
  innstillingslista, sjekklista, og at faste møter og kalenderimporten hoppes over.
- `test-crawl` (220, +60): tre organisasjoner med bare noen moduler, med alle dataene, gjennomgått som
  flere roller. Den fant én lenke som gikk til en stengt side: en designbestilling lenket til møtet
  sitt, også i en organisasjon uten møter. Nå står møtet som tekst der.
- **30 sabotasjer, alle fanget på første forsøk.** Ikke dekket av en test: at påminnelsesjobben hopper
  over en organisasjon uten Bemanning. Den krever en ekte e-postutsending å skille fra «ingen å minne om».
- Sett i nettleseren: «Funksjoner» under Oppsett med en modul låst av master, kortet i `/master`, og
  hele veien med bare Design (lagret med klikk i `/master`, forsiden og menyen etterpå).

**Sikkerhet (`npm audit`):** qs 6.16.2 (én moderat sårbarhet, i `qs.stringify` med et format appen ikke
bruker). 0 kjente sårbarheter. Hele testpakken er kjørt på nytt etterpå.

## 1.62.0 – 26. oktober 2026

**Møteredigeringen og sangbiblioteket er testet skjema for skjema, og fem feil er rettet.** Ingen
migrering, ingenting å stille inn.

**Rettet.** Alle feilene ble bekreftet av den nye testpakken før de ble rettet.
- **Ugyldig dato eller klokkeslett** i «Endre detaljer» ga en feilside (500). «99-03-15» ble stille
  lagret som 1999-03-15. Nå avvises det med en forklaring. Samme feil fantes i «Nytt møte» for ett møte
  (seriene var allerede sjekket).
- **En ukjent punkttype** ga 500 ved «Legg til punkt» og «Endre punkt», fordi kolonnen bare tar sju
  typer. Nå blir den «annet».
- **«Slett punkt» med et punkt fra et annet møte** slettet filene til det punktet, mens punktet ble
  stående med «Fant ikke filen på disk». Nå sjekkes det først at punktet hører til møtet.
- **Feilmeldingene ved opplasting** var norske setninger i adressen, uoversatt på de andre språkene,
  og siden viste hva som helst som stod der. En lenke kunne vise «Kontoen din er sperret, ring …» som
  om det var en melding fra appen. Nå går bare en kode i adressen, og siden viser den oversatte
  teksten. Gjelder møteredigeringen og sangbiblioteket.
- **CSV-eksportene** (CCLI-rapporten, dataeksporten og ressursbruken) lot en celle som begynte med `=`,
  `+`, `-` eller `@` bli en formel i Excel. Et sangnavn eller personnavn som `=HYPERLINK(…)` ble en lenke
  i admins regneark. Nå får slike celler en apostrof foran, mens rene tall står urørt. Telefonnummer
  som begynner med `+`, får også apostrof. Før viste Excel dem som en feil eller uten plusstegnet.

**Ny testpakke: `npm run test-redigering`** (75 sjekker, ~5 s, med i `npm test`). Den starter sin egen
server og sender hvert skjema i `mote.js` og `adminSanger.js`. Den sjekker:
- virkningen i databasen og på disken;
- at medlem, ikke innlogget og manglende eller feil CSRF ikke endrer noe (hver rute);
- at møteleder og medlem er stengt ute av sangbiblioteket;
- at id-er fra et annet møte, en annen sang eller en annen organisasjon ikke treffer noe (sanger,
  arrangementer, maler, møter å kopiere fra, punkter, vedlegg, aktivt punkt);
- arven av toneart gjennom mal og kopiering;
- filopplasting med æøå i navnet, feil filtype, forkledd fil og for stor fil;
- live-styringen, og CCLI-CSV-en.

Felles hjelpere for pakker med egen server ligger i `scripts/testhjelp.js`.

**Testet:** alle åtte pakkene er grønne (1 590 sjekker, `test-redigering` 75).
- **24 sabotasjer, alle fanget.** Tre av dem først etter at testen ble skjerpet: hvitelisten for
  feilkoden i ruten var dobbelt sikret, fordi malen bare slår opp kjente koder. Uten hvitelisten ble
  det likevel en tom rød feilboks på siden, og det er det testen ser etter nå. Begge vernene sabotert
  samtidig fanges også.
- Sett i nettleseren: feilmeldingene for dato og filtype i møteredigeringen, oversatt, i en lokal demo.

## 1.61.0 – 26. oktober 2026

**Drift: helsesjekk, gjenoppretting, tester før hver push, raskere sider.** Ingen migrering,
ingenting å stille inn. Én ny pakke (`compression`).

**Nytt og endret:**
- **`/healthz` ser databasen.** Den svarer 503 når databasen ikke svarer innen 3 sekunder. Før
  svarte den «ok» så lenge prosessen levde, også når hver eneste side ga 500. Vaktbikkja i
  Nodedash varsler ved 5xx, så legg `Showflow=https://showflow.church/healthz` inn i `CHECKS`
  der. Svaret huskes i 2 sekunder, så en flom av forespørsler gir ikke en flom av spørringer.
  Nodedash' sjekk ved utrulling ser bare på porten, så en 503 stopper ingen utrulling.
- **`npm run prov-gjenoppretting`** leser en databasedump inn i en ny, midlertidig database,
  sjekker den (tabeller og rader, migreringer, æøå, dobbeltkodet tekst, hvor fersk den er,
  eventuelt vedleggene) og sletter den igjen. Tar både den nattlige dumpen fra Nodedash (alle
  databasene i stacken, `--database teknikker`) og «Last ned». `--lagre` skriver ut vår database
  alene, klar for importen i Nodedash.
- **`GJENOPPRETTING.md` er skrevet om for Nodedash.** Den gamle oppskriften var farlig med
  Nodedash' dumper. De har `USE \`teknikker\``, så «les inn i en tom database ved siden av» ville
  på serveren gått rett over den levende databasen. Skriptet tar bare med vår database, slipper
  bare gjennom setningene en tabelldump består av (en hviteliste), og stopper før noe er kjørt
  hvis fila peker mot en annen database.
- **Testene kjører før hver push til Nodedash.** En push dit er en utrulling. Git-kroken
  `scripts/git-hooks/pre-push` kjører `npm test` på nøyaktig commiten som skal ut, i en
  midlertidig arbeidskopi, og stopper pushen når noe feiler. Den tester altså ikke endringer
  som ligger ucommitet i mappa. Tar rundt 25 sekunder. Slås på med `npm run installer-git-kroker`
  (gjort på utviklingsmaskinen). Pusher til GitHub og sletting av grener berøres ikke.
  Nødutgang: `git push --no-verify`.
- **Statiske filer komprimeres og huskes.** nginx i Nodedash komprimerer bare HTML, så
  `style.css` (112 kB) og skriptene gikk ukomprimert og ble spurt etter ved hver sidevisning.
  Nå komprimerer appen selv, og CSS/JS har et avtrykk av innholdet i adressen
  (`/style.css?v=…`). Da kan nettleseren beholde dem i et år og henter dem først når de endres.
  Bilder, lyd, PDF og zip komprimeres ikke på nytt.

**Testet** (alle sju pakkene grønne, 1 515 sjekker)
- `test-tilgang` (538, +34): helsesjekken (feil, henger, hurtigbuffer, samtidige, tilbake),
  avtrykkene (innhold, endring uten omstart, sti ut av `public/`, langt hurtigbuffer bare
  med riktig avtrykk), og prøvegjenopprettingen mot en dump med flere databaser. Den sjekker
  at bare vår database leses inn og at teksten er uendret (æøå, semikolon, linjeskift), at
  kildens navn aldri lages, at farlige setninger stopper før noe er laget mens en
  «kanari»-database står, at et navn som finnes fra før ikke røres, avkuttede og ødelagte
  filer, dobbeltkoding, `--lagre` med rundtur, og at en fil aldri skrives over eller slettes
  når den fantes fra før.
- `test-sikkerhet` (537, +5): `/healthz` på den ekte serveren, `style.css` med avtrykk
  komprimert og med et års hurtigbuffer, uten/feil avtrykk som før, og bilder ukomprimert.
- Prøvegjenopprettingen er kjørt på en ekte `mariadb-dump` av utviklingsdatabasen: alle 55
  tabellene var like etter `CHECKSUM TABLE`.
- Git-kroken er prøvd på ekte: grønn på 1.60.0-commiten, rød på en sabotert commit som ikke lå
  på noen gren, og stille for GitHub og for sletting av en gren.
- **29 sabotasjer, alle fanget.** Én fant en ekte feil: om fila for `--lagre` dukket opp
  mellom sjekken og skrivingen, slettet skriptet den, og en uhåndtert feil stoppet testen før
  den fikk ryddet. Rettet: fila åpnes med `wx`, og bare en fil skriptet selv har laget, slettes.
  Begge vernene har nå egne sjekker.

## 1.60.0 – 26. oktober 2026

**Ressursbruk per organisasjon i master-panelet.** Trinn 4 av veikartets Fase 5 —
grunnlaget for å ta betalt etter bruk (lagring, samtidig bruk og tillegg), uten at
betaling er bygget. **Migrering 059** (kjøres av Nodedash).

**Nytt:**
- **`/master/ressursbruk`** (lenke «Ressursbruk» øverst i master-panelet): én rad per
  organisasjon med
  - **lagring** — størrelsen på alle opplastede filer (noter, øvingsspor, vedlegg,
    designfiler, chatfiler), målt hver sjette time eller med «Mål lagring nå»;
  - **høyest samtidig** i valgt måned og de siste 30 dagene, og hvor mange som er koblet
    til **nå** — live-visning, notestativ, styring og chat i sanntid;
  - **tillegg**: eget domene, Google/Microsoft-innlogging og egen e-posttjener;
  - aktive personer, til sammenligning (prisen er ikke per person).
- Velg måned, og **last ned som CSV** til fakturering (semikolon og BOM, så Excel viser
  æøå riktig).
- Demoene er ikke med.

**Slik måles det:** hver WebSocket-tilkobling telles per organisasjon i minnet
(`src/samtidig.js`), og dagens høyeste antall (norsk tid) skrives til databasen hvert
minutt — en dag går aldri ned. Lagringen telles opp i `uploads/<organisasjon>/`
(`src/lagring.js`), uten å følge snarveier ut av mappa; den bare leser og sletter aldri noe.
Dagstopper eldre enn to år ryddes.

**Sikkerhet (`npm audit`):** body-parser 1.20.9, multer 2.5.0 og nodemailer 10.2.1 (to høye og
én moderat sårbarhet, alle innenfor samme hovedversjon). 0 kjente sårbarheter. Testene er kjørt
på nytt med de nye pakkene (opplasting og e-post er dekket).

**Testet** (alle sju pakkene grønne, 1 476 sjekker)
- `test-tilgang` (504, +13): tellingen per organisasjon, at en lukking teller én gang,
  toppen og ikke antallet nå, norsk dato, ny dag med åpne tilkoblinger, nytt forsøk når
  lagringen feiler, en dag som aldri går ned, en slettet organisasjon, opptellingen av
  mapper (rekursivt, uten snarveier, aldri hele uploads), oversikten (periode, tillegg,
  aktive, demoer) og ryddingen.
- `test-sikkerhet` (532, +8): bare master-admin får siden og CSV-en, CSRF på «Mål nå»,
  navn med HTML som tekst, et navn som begynner med `=` blir ikke en formel i
  regnearket, ugyldig måned, og at en ekte live-tilkobling telles nå og forsvinner når den
  lukkes.
- `test-crawl`: master-gjennomgangen når siden og CSV-en.
- **20 sabotasjer, alle fanget** — to først etter at testen og en sabotasje ble rettet.
  Ikke prøvd: at en snarvei ikke følges (en `Dirent` for en snarvei er verken mappe eller
  fil, så det er dobbelt sikret).
- Sett i nettleseren med to midlertidige organisasjoner, og CSV-en åpnet.

## 1.59.0 – 26. oktober 2026

**Klar for showflow.church.** Trinn 3 av flyttingen (veikartets Fase 5). Ingen migrering.
Ingenting endrer seg før `GAMLE_DOMENER` settes. Fremgangsmåten for flyttingen står i
DEPLOY.md.

**Nytt:**
- **Gamle adresser sendes videre** (`GAMLE_DOMENER`, f.eks. `teknikker.wlg.no,www.showflow.church`):
  alt som kommer inn der, sendes til `BASE_URL` med samme sti. Det er permanent: 301 for
  vanlige sidevisninger, og 308 for skjemaer, så metoden beholdes.
- **Kalenderlenkene virker fortsatt på den gamle adressen.** `/t/<navn>/feed.ics` svarer der
  den er, så abonnementene folk har lagt inn i Google, Apple og Outlook, fortsetter uten at
  noen gjør noe. Lenkene inni feeden (live-visningen) og alle nye lenker appen lager
  (invitasjoner, påminnelser) peker til den nye adressen.
- **De gamle adressene kan ikke tas som eget domene** av en organisasjon, på samme måte som
  hovedadressen.
- **Egne domener kobles til med SSL automatisk via Nodedash.** Med «La appen legge til egne
  domener» på i Nodedash skjer det når en organisasjon lagrer domenet sitt under *Admin →
  Adresse*, og det gamle domenet fjernes. Siden viser status (koblet til / venter på SSL /
  ikke koblet til), og «Koble til domenet» brukes når DNS-en kom på plass etterpå.
- Oppstarten sier fra hvis `GAMLE_DOMENER` er satt uten en gyldig `BASE_URL`. Da sendes
  ingenting videre.

**Testet** (alle sju pakkene grønne, 1 455 sjekker)
- `test-flytting` (ny, 21 sjekker): videresendingen med sti og spørring, HEAD, skjemaer,
  store bokstaver og port i vertsnavnet, statiske filer, www, at en dobbel skråstrek ikke
  blir en annen vert, at feeden og helsesjekken svarer med lenker til den nye adressen, at
  den nye adressen, egendomenene og localhost ikke berøres, og feiloppsett (ingen løkke,
  ingenting uten gyldig `BASE_URL`, advarselen ved oppstart).
- `test-nodedash` (9 sjekker): klienten mot Nodedash sitt domene-API, mot en falsk Nodedash.

## 1.58.0 – 13. oktober 2026

**Prøv selv: en demo for hver besøkende.** Trinn 2 av flyttingen til showflow.church
(veikartets Fase 5). **Migrering 058** (`npm run migrate`). Sjekk `TRUST_PROXY` (se
DEPLOY.md) — standardverdien passer for aaPanel.

**Nytt:**
- **`/demo`**: velg å prøve som **admin, møteleder, musiker eller frivillig**, og få din egen
  kopi av «Nordbyen kirke» på et øyeblikk — 17 personer, roller, seks salmer med akkorder,
  en mal, og sju søndager med kjøreplan og bemanning: tre som har vært (med besøkstall) og
  fire framover. Førstkommende søndag har chat, kjøkkenoppgaver og varsler, og du har en
  vakt å svare på. Innholdet er på norsk eller engelsk; selve appen får besøkerens eget
  språk av de åtte.
- **Demolinja** øverst i en demo: «alt slettes innen et døgn», bytt mellom de fire
  personene, og «Bestill en demo med oss».
- **Salgssiden** har «Prøv demoen» øverst og som hovedknapp; «Bestill en demo» står ved
  siden av.
- **Det som når ut av sandkassen, er stengt i en demo**: e-postoppsett, Google/Microsoft-
  innlogging, eget domene (som ellers oppretter nettsteder på serveren), kalenderimport,
  push og alle filopplastinger. Sidene er borte fra menyen og gir en forklaring hvis man går
  rett til dem.
- **En demo slettes etter 24 timer**, med filene. En utløpt demoadresse sender til `/demo`
  med en forklaring. Demoene står ikke i master-panelets liste og kan ikke finnes via
  «finn organisasjonen din». Adresser som begynner med «demo-» er reservert.
- **Grenser**: 3 demoer i timen og 10 i døgnet per IP, høyst 60 nye i timen og 200 levende
  samtidig (`DEMO_PER_TIME`, `DEMO_MAKS`).
- **«Designet og levert av WLG Media»**-merket (som på WLG Medias andre nettsteder) i bunnen
  av appen og salgssiden, i stedet for den rene teksten. Følger lys og mørk modus.

**Sikkerhet:**
- **`trust proxy` er strammet inn** fra «alle» til `loopback` (nginx på samme maskin), og kan
  settes med `TRUST_PROXY`. Med «alle» kunne hvem som helst skrive sin egen IP i
  `X-Forwarded-For` og komme rundt grensene per IP. Gjaldt demoskjemaet fra 1.57, og ville
  gjeldt demoen.

**Testet** (alle fem pakkene grønne, 1 425 sjekker)
- `test-tilgang` (491, +18): innholdet i en demo (personer uten passord, roller, sanger med
  riktig språk, møter, svar, chat, kjøkken, varsel, besøkstall), master-lista, «finn
  organisasjonen», reserverte adresser, personbyttet, menyen, og oppryddingen — bare
  utløpte demoer, med filene, aldri en ekte organisasjon.
- `test-sikkerhet` (524, +12): `/demo` med CSRF, inne som den du valgte, personbytte, hver
  sperre (også for admin), ingen vei inn i en ekte organisasjon, grensen per **ekte** IP
  (en forfalsket adresse foran i X-Forwarded-For hjelper ikke), utløp, egendomene.
- `test-crawl` (160, +26): `/demo`, og så hver side i en ekte demo som alle fire rollene —
  ingen feilsider, døde lenker eller lenker til sperrede sider.
- **23 sabotasjer, alle fanget.** Grensene for totalt antall demoer har ingen egen test.
- Sett i nettleseren: hele flyten, personbytte, sperrene, mobil, lys og mørk modus.

**⚠ Hendelse under utviklingen:** en av sabotasjene slettet hele den lokale
utviklingsdatabasen (ikke produksjonen) — testen kalte den ekte oppryddingen uten
avgrensning. Testen er rettet så den bare kan slette sine egne organisasjoner, og vernet er
prøvd med en «kanari». Se CLAUDE.md.

## 1.57.0 – 11. oktober 2026

**Appen heter Showflow, og salgssiden ligger i appen.** Første trinn av flyttingen til
showflow.church (veikartets Fase 5). **Migrering 057** (`npm run migrate`). Nye
innstillinger i `.env` for demoskjemaet (se DEPLOY.md). Ingenting flyttes ennå: dette
kan legges i drift på teknikker.wlg.no som vanlig.

**Nytt:**
- **Navnet Showflow overalt** i stedet for Møteplanlegger: innloggingen, push-varsler,
  tofaktor-appen, kalenderfila (`showflow.ics`) og standardnavnet til nye organisasjoner.
  Organisasjoner som fortsatt het «Møteplanlegger» (standardnavnet), heter nå «Showflow»;
  de som har valgt et eget navn, er urørt.
- **Salgssiden på `/`** (engelsk) og **`/no`** (norsk). Samme utseende som showflow.church
  i dag, men flyttet inn i appen og oppdatert:
  - alle funksjoner som er kommet siden august: faste møter, ja/nei på vakter, søndagsskole
    og kjøkken, designbestillinger, besøkstall, søk, CCLI-rapport, aktivitetslogg, mørk
    modus, varsler på hver persons språk;
  - en ny seksjon **Integrasjoner**: Google/Apple/Outlook-kalender, Google- og
    Microsoft-innlogging, EasyWorship 7, CCLI, egen e-posttjener og PDF-program;
  - **ny prismodell**: ingen pris per person. Prisen bygger på lagring, samtidig bruk og
    tillegg (eget domene, SSO), uten tall ennå. «Free under 100 users» og «$20/month» er
    borte overalt, også i spørsmål og svar og i de strukturerte dataene til Google.
  - En nettleser som foretrekker norsk, sendes til `/no`. Lenke mellom språkene øverst.
- **Demoskjemaet** («Bestill en demo») er en rute i appen (`/api/contact`) med det samme
  robotvernet som før: honningkrukker, tidsfelle, token, takstgrense og lenketest. Det
  sendes til `KONTAKT_TIL` (post@wlg.no), og et svar går rett til den som spurte. Er
  e-post ikke satt opp, åpner siden besøkerens e-postprogram i stedet.
- **«Finn organisasjonen din»** (skriv e-posten, bli sendt til riktig innlogging) er
  flyttet fra `/` til **`/logg-inn`**. En innlogget person som går til `/`, sendes fortsatt
  rett til sin organisasjon.
- `robots.txt` og `sitemap.xml` (begge språk). På en menighets eget domene finnes ingen
  salgsside, og robots.txt stenger alt.

**Det gamle nettstedet** (salgsside-pakke, eget Node-prosjekt på port 8787) trengs ikke
lenger når showflow.church peker på appen. La det stå til flyttingen er gjort.

**Testet** (alle fem pakkene grønne, 1 368 sjekker)
- `test-oversettelser` (54, +9): engelsk og norsk har nøyaktig samme oppbygning og
  plassholdere, ingen tom tekst, bare `<strong>`/`<em>`/`<b>`; malen tegnes på begge
  språk med en vakt som feiler på hver tekst den ikke finner.
- `test-sikkerhet` (512, +12): språkvalget, ingen salgsside/robots/skjema på et
  egendomene, «finn organisasjonen» på `/logg-inn`, og skjemaet mot en ekte (liten)
  e-posttjener: robotene stoppes, en ekte forespørsel kommer fram med riktige hoder,
  linjeskift i feltene gir ingen ekstra hoder, og fjerde forespørsel i timen avvises.
- `test-crawl` (134, +6): salgssiden på begge språk og `/logg-inn` — språk, landemerker,
  ledetekster, og at hver lenke og fil svarer.
- **24 sabotasjer, alle fanget.** Den samlede grensen for skjemaet (30 i timen) har ingen
  egen test.
- Sett i nettleseren på begge språk, på mobil og stor skjerm, og skjemaets regnekontroll og
  reserve (e-postprogrammet) prøvd i ekte nettleser.

**Ikke testet:** at e-posten kommer fram via SMTP2GO (det krever de ekte innstillingene).

## 1.56.0 – 10. oktober 2026

**Last ned møtets sanger til EasyWorship.** Veikartets Fase 4 punkt 1. Ingen
migrering, men **nye pakker: kjør `npm install`** (se DEPLOY.md — krever Node 20).

**Nytt:**
- **«Last ned til EasyWorship»** på programsiden (der PDF-knappen står). Gir en
  timeplan (`.ewsx`) for EasyWorship 7 med møtets sanger i kjøreplanens rekkefølge.
  Knappen vises bare når møtet har sanger.
- Teksten hentes fra sangbiblioteket (eller arrangementet), **uten akkorder**, og følger
  arrangementets spillerekkefølge — refrenget står der det synges, som i Notestativet.
- Én strofe per lysbilde. En strofe på mer enn seks linjer deles jevnt (8 → 4 + 4).
- Seksjonsnavnene blir EasyWorships egne etiketter (Vers 1 → Verse 1, Refreng →
  Chorus, Bro → Bridge …), så hurtigtastene i EasyWorship virker. Ukjente navn står
  som de står.
- Artist og CCLI-nummer følger med. En sang uten tekst kommer med som ett lysbilde
  med tittelen, så rekkefølgen stemmer og teknikeren ser hva som mangler.
- Utseendet er EasyWorships standard (svart bakgrunn). Menighetens fonter og
  bakgrunner har appen ikke — legg på deres eget tema i EasyWorship.

**Slik er det bygget:** formatet er ikke dokumentert. Det er lest ut av fem ekte
timeplaner fra EasyWorship 7.4.1.3: en zip med en SQLite-database (EWs eget skjema,
ordrett) og en tom media-mappe. Databasen lages med **sql.js** (ny pakke, SQLite som
WebAssembly — ingenting kompileres på serveren). Fila er sammenlignet med EWs egne:
samme skjema, samme filhode (sidestørrelse 1024, for EWs gamle SQLite 3.7.15), samme
oppbygning av sanger, lysbilder og tema, samme zip-oppføringer.

**Ikke testet:** å åpne fila i ekte EasyWorship (Windows). Mappa `easyworship-test/` ved
siden av prosjektet har tre ferdige filer med oppdiktede sanger (standard, uten «Global»,
og åtte sanger med vanskelige tilfeller) og en testoppskrift (`LES-MEG.txt`).

**Sikkerhet (`npm audit`):**
- **nodemailer 9 → 10.0.16**: fem sårbarheter, blant dem en felles DNS-hurtigbuffer
  der én organisasjons SMTP-innlogging kunne sendes til en annens tjener. Nodemailer 10
  krever Node 20; `engines` er satt til `>=20` (appen trengte det allerede for
  kalenderimporten).
- **proxy-addr** (kritisk, IP-forfalskning bak proxy) og **brace-expansion** oppdatert.
  0 kjente sårbarheter.

**Testet** (alle fem pakkene grønne, 1 341 sjekker)
- `test-chordpro` (195, +28): etiketter, lysbilder (akkorder, strofer, deling,
  spillerekkefølge), RTF (escaping, æøå, emoji, CRLF), utvalget av sanger, og hele fila
  lest tilbake: zip-oppføringene og CRC, filhodet, integritetssjekk, skjemaet ordrett
  med sorteringen, Global/Color/sangene, de fem elementene per lysbilde, teksten,
  FILETIME.
- `test-sikkerhet` (500, +7): fila over HTTP med riktig innhold, knappen bare når det
  er sanger, møteleder og ansatt får, medlem 403, annen organisasjon 404/innlogging.
- `test-crawl` (128, +1): følger knappen for hver rolle som ser programsiden.
- **32 sabotasjer, alle fanget.** Én til ble utelatt fordi den ikke KAN feile: å lagre
  endret-tiden som desimaltall gir samme heltall (en FILETIME er alltid et multiplum
  av 16, og kolonnen gjør det om).
- Sett i nettleseren, lys og mørk, mobil: knapperaden brekker nå pent (var et skjevt
  innrykk på smal skjerm).

## 1.55.1 – 3. oktober 2026

**Rettet: migrering 047 stoppet i produksjonen** («Can't DROP FOREIGN KEY `2`»).

046 la inn en fremmednøkkel uten navn, og da velger databasen navnet selv: «2» i
MariaDB 12 (utviklingsmaskinen), men «besokstall_ibfk_2» i eldre MariaDB (serveren).
047 slettet den på navnet «2», som ikke fantes der. Nå slår 047 opp det faktiske
navnet før den sletter nøkkelen, og virker på alle versjoner — også om den kjøres på
nytt. Den mislykkede kjøringen endret ingenting (det var første setning som feilet).

**Gjør så:** legg inn filene fra denne versjonen og kjør `npm run migrate` igjen. Den
fortsetter fra 047 (001–046 er allerede kjørt).

**Testet**
- Den nye 047 kjørt mot nøyaktig serverens tilstand (nøkkelen omdøpt til
  `besokstall_ibfk_2`, RESTRICT): blir `fk_besokstall_kategori`, CASCADE. Også kjørt
  på nytt, og uten nøkkel i det hele tatt — samme resultat.
- **Ny sjekk i `test-tilgang`** (473): en migrering får bare slette en nøkkel eller
  indeks ved et navn en tidligere migrering ga selv. Prøvd med den gamle linja —
  fanget («047: 2»).
- 048–056 bruker bare syntaks som allerede har gått gjennom på serveren
  (`ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `ADD FOREIGN KEY IF NOT
  EXISTS`).

## 1.55.0 – 29. september 2026

**Mørk modus i hele appen.** **Migrering 056** (`npm run migrate`). Veikartets Fase 2
punkt 6 — og dermed hele Fase 2.

**Nytt:**
- **Hele appen har et mørkt utseende.** Standard er **automatisk**: siden følger
  telefonens eller maskinens innstilling. I profilmenyen (oppe til høyre) velger man
  **Utseende: Automatisk / Lys / Mørk**; valget lagres på personen og følger med til
  alle enheter man logger inn på.
- **Organisasjonens egen farge virker i mørk modus.** Overskrifter og lenker blir en
  lys tone av merkefargen (ikke mørkegrønt på svart), så det fungerer for alle
  menigheters farger, ikke bare standardgrønt. Knapper beholder merkefargen, med en
  svak kant så de synes på mørk bakgrunn.
- **Den negative logoen** (Merkevare → «logo for mørk bakgrunn») brukes i mørk modus
  — også når det er telefonen som bestemmer.
- **Skjemafelt, rullefelt og nettleserens egne flater** følger utseendet
  (`color-scheme`).
- **Utskrift er alltid lys** — programmet og reservekodene skrives ut med mørk tekst
  på hvitt, uansett utseende.

**Rettet (funnet underveis):**
- **Lys modus i live-visningen og notestativet** lånte appens bakgrunns- og
  tekstfarge, og ville blitt mørk med mørk tekst når appen var mørk. Nå faste lyse
  farger.
- **Skjemafeltene** hadde bakgrunnen `var(--live-tekst)` — en variabel som bare finnes
  i live-visningen. Ellers var feltene gjennomsiktige, og i lys live-modus mørke med
  mørk tekst.
- **Søketreffene** (merket med gult) hadde lys tekst på gult i mørk modus — nå fast
  mørk tekst på lampefargen.
- **For svak kontrast** på to hjelpelinjer i notestativet (3,6:1) og «Ferdig ca.» i
  lys live-modus (4,45:1) — nå over kravet på 4,5:1.

**Hvordan:** fargene er gjort om til roller (`--flate`, `--overskrift`, `--lenke`,
`--varsel-tekst`, `--ok-*`, `--feil-*`, `--info-*`); mørk modus bytter bare verdiene.
Ny regel: merkefargen (`--grantre`) brukes aldri som tekstfarge — bruk `--overskrift`
eller `--lenke`.

**Testet**
- `test-crawl` 127 (var 112): **kontrasten regnes ut fra style.css** — 18 tekst- og
  bakgrunnspar må nå 4,5:1 i lys modus, og i mørk modus med fem ulike merkefarger;
  automatisk og valgt mørk må ha nøyaktig de samme fargene; utskrift må sette tilbake
  alt mørk modus endrer; lys live-modus og globale regler (input, select …) må ikke
  bruke farger som ikke finnes der. Og en ekstra gjennomgang av alle admin-sider med
  mørk modus valgt, med `data-tema`, `color-scheme` og logoen.
- `test-sikkerhet` 492 (var 484): valget over HTTP — CSRF, bare kjente verdier (et
  forsøk på å skrive HTML inn i `<html data-tema>` blir «automatisk»), per person,
  «tilbake» kan ikke sende ut av appen.
- `test-tilgang` 472 (var 469): hvitelisten og organisasjonsgrensen.
- **17 bevisste sabotasjer, alle fanget:** hvitelisten som godtar alt, valget uten
  organisasjonsfilter, uten CSRF, økten ikke oppdatert, temaet ikke sendt til malene,
  attributtet skrevet med `<%=` (escapet), `color-scheme` som ikke følger valget,
  logoen uten `<picture>`, de to mørke blokkene som glir fra hverandre, utskrift som
  glemmer en farge, for svak sekundærtekst i mørk og i lys modus, overskrift og lenke
  uten merkefarge-tone i mørk modus, lys live-modus som låner appens farger igjen,
  skjemafeltene med live-variabelen igjen, og manglende tekst.
- **I nettleseren, målt:** en kontrastskanner (hver synlig tekst mot sin faktiske
  bakgrunn) på over 20 sider i begge utseender — forside, møteside, redigering,
  møteliste, matrise, personer, innstillinger, chat, sanger, datoer, søk, min konto,
  oppsett, søndagsskole, program, varsler, besøkstall, endringslogg, aktivitetslogg,
  notestativet og live-visningen (begge i sine to modi). Skanneren ble selv prøvd med
  en plantet svak tekst (fanget, 1,43:1). Den fant søketreffene, programmets
  overskrifter og de to svake hjelpelinjene — rettet over.

## 1.54.0 – 28. september 2026

**Aktivitetslogg.** **Migrering 055** (`npm run migrate`). Veikartets Fase 3 punkt 4.

**Nytt:**
- **Innstillinger → Aktivitetslogg** (bare admin): hvem gjorde hva, nyeste først,
  med filter (møter og bemanning, personer, roller/sanger/maler, innstillinger og
  eksport) og «Vis flere». «Hvem slettet møtet?» og «hvem tok meg av vakten?» har
  nå et svar.
- **Dette logges:**
  - møter opprettet, flyttet (med fra-dato), endret og slettet — også ved
    masse-sletting, én linje per møte;
  - **bemanning, med navn:** «La til: Ola (Lyd). Fjernet: Åse (Lyd).» — fra
    møtesiden, matrisen og søndagsskolen;
  - faste møter opprettet, endret og stoppet;
  - personer invitert, endret, gitt annen tilgang (fra–til), nytt passord eller
    passordlenke, låst opp, tofaktor slått av, deaktivert, aktivert og slettet;
  - roller opprettet/endret/slettet, sanger arkivert/hentet fram/slettet, maler
    slettet;
  - SSO, e-post, merkevare, eget domene, oppsett, gamle kalenderlenker slått av,
    kalenderimport;
  - **dataeksport lastet ned** — hvem som tok med seg hele personlisten.
- Teksten lages når loggen vises, **på leserens språk**, som varslene. Navnet på den
  som gjorde det, lagres slik det var: en slettet person står fortsatt i loggen.
  Master-admin står med navn og «(support)».
- Loggen tar vare på det siste året (ryddes hver time), følger med i utleveringen
  av en organisasjon, og slettes med den.
- Feiler loggingen, stopper den aldri selve handlingen — feilen havner i
  feilloggen.

**Rettet:** `/admin-eksport/constructor.csv` ga en 500 (en arvet egenskap ble tatt for
en eksporttype). Nå 404.

**Testet**
- `test-tilgang` 469 (var 458): teksten på to språk (dato, tilgangsnivå,
  eksporttype, hvem som ble lagt til/fjernet), bemanningsendringen (også flytt
  mellom roller), filter, organisasjonsgrensen, at en ukjent handling aldri skrives
  og aldri kaster, en slettet person, ryddingen etter ett år, kaskaden.
- `test-sikkerhet` 484 (var 477): ekte handlinger gjennom de ekte rutene (opprett,
  flytt, bemanning på møtesiden, i matrisen og i søndagsskolen, slett, inviter,
  eksport) havner i loggen med riktig person; HTML i en møtetittel; filteret; ansatt,
  medlem og en annen organisasjon stengt ute.
- `test-oversettelser` 45 (var 42): hver handling har tekst, og hver
  `aktivitet.logg(…)` i koden bruker en handling som finnes — en skrivefeil ville
  ellers bare vist seg som en feil i loggen, i drift.
- **22 bevisste sabotasjer, alle fanget:** en loggfeil som stopper handlingen,
  ukjent handling skrevet likevel, loggen uten organisasjonsfilter, filteret av,
  ryddingen som tar alt, dato uten formatering, lagt til/fjernet byttet om,
  tilgangsnivå uten oversettelse, bemanning fra møtesiden / matrisen /
  søndagsskolen ikke logget, sletting, flytting, invitasjon og eksport ikke logget,
  eksportens arvede egenskaper, siden uten admin-krav, teksten uescapet, siden borte
  fra innstillingslista, loggen borte fra utleveringen, en skrivefeil i en handling
  og manglende tekst.
- **I nettleseren:** loggen med bemanning, flytting, tilgang og eksport, filteret,
  og på telefon (filterraden på én linje, ingen sidelengs rulling).

## 1.53.0 – 28. september 2026

**Avslutte en organisasjon: utlevering og sletting.** Ingen migrering.
Veikartets Fase 3 punkt 2.

**Nytt** (under «Rediger» på organisasjonen i master-panelet):
- **Last ned alle data (zip).** Alt organisasjonen har lagt inn — personer,
  roller, fravær, møter, faste møter, møteplaner, bemanning med svar,
  byttemeldinger, maler, sanger og arrangementer, besøkstall, søndagsskole, mat og
  møtechat — som JSON (`data/`) og de viktigste tabellene som CSV for regneark
  (`csv/`), med notearkene og de andre vedleggene (`filer/`, med lesbare navn).
  `LESMEG.txt` forklarer innholdet og hva som ikke er med.
- **Ikke med:** private samtaler (direkte og i grupper), personlige notater og
  merknader, designbestillinger, varsler, og passord, tofaktor, nøkler og
  innloggingsoppsett. Samme grense som admins CSV-eksport: det som er mellom
  enkeltpersoner, blir ikke gitt til organisasjonen.
- **Slett for godt.** Bare en organisasjon som er suspendert, og bare når adressen
  er skrevet inn for å bekrefte. Alt slettes, også filene på disk. Siden sier fra
  om sikkerhetskopiene (har dataene til de byttes ut, 14 dager med
  standardoppsettet) og om eget domene (nettstedet i aaPanel fjernes for hånd).
  Nedlasting og sletting skrives i serverloggen med hvilken master-admin som
  gjorde det.
- Suspender og aktiver finnes nå også på organisasjonens egen side, og sender
  tilbake dit.

**Hvordan:** zip-fila lages av en liten innebygd zip-skriver (`src/zip.js`, ingen ny
avhengighet). Den skriver rett til nedlastingen, én fil om gangen, så en stor
organisasjon ikke fyller minnet til den delte serveren. Kolonnene som tas med, er
en **hviteliste** (`src/utlevering.js`): et nytt passord- eller nøkkelfelt kommer
ikke med før noen legger det inn med vilje.

**Testet**
- `test-tilgang` 458 (var 445): zip-fila pakkes ut med `unzip` og sjekkes — hel,
  ingen hemmeligheter (passord, tofaktor, reservekoder, kalender-, invitasjons-,
  feed- og live-nøkler), ikke master-admins systembruker, ikke private samtaler,
  notater eller designbestillinger, ingenting fra en annen organisasjon, fila med
  æøå i navnet og UTF-8-merket, en fil som mangler, og en lagret sti som peker inn
  i en ANNEN organisasjons filer (leses aldri). Sletting: bare suspenderte, alt
  følger med, og vernet mot å slette hele uploads-mappa — prøvd uten å slette noe
  (`fs.promises.rm` byttes med en opptaker under testen).
- `test-sikkerhet` 477 (var 468): nedlasting (bare master, riktige hoder, ekte zip),
  sletting med hvert vern (aktiv, feil adresse, uten CSRF, som organisasjonens
  admin), at filene og dataene forsvinner — og bare de — og at «tilbake» aldri kan
  sende ut av appen.
- **23 bevisste sabotasjer, alle fanget:** `SELECT *`, passordhash på hvitelisten,
  systembrukeren med, private samtaler med, designbestillinger med, møter fra alle
  organisasjoner, lagret filnavn med, sti ut av mappa (da kom en annen
  organisasjons fil med i zip-fila), en manglende fil som stopper alt, feil CRC,
  navn uten UTF-8-merke, skråstrek i filnavn, sletting av aktive (i repoet, og i
  rute + repo samtidig), uten skrevet adresse, uten CSRF, sletting og nedlasting
  uten master-krav, filene blir liggende, vernet mot å slette hele uploads,
  «tilbake» brukt rått, nedlasting i hurtigbufferen og manglende tekst.
- **I nettleseren:** siden i begge tilstander (aktiv: last ned + suspender;
  suspendert: advarsel, bekreftelse, slett, aktiver).

## 1.52.0 – 28. september 2026

**Master-admin redigerer en organisasjon.** **Migrering 054** (`npm run
migrate`). Veikartets Fase 3 punkt 3.

**Nytt:**
- **«Rediger» på hver organisasjon i master-panelet** (`/master/tenants/:id`):
  navn, adresse (slug), visningsnavn, undertittel, kalenderdomene og møtenes
  lengde i kalenderen. Før kunne alt dette bare endres i databasen.
- **Gamle adresser virker fortsatt.** Byttes adressen, sendes lenker med den
  gamle videre til den nye (307 — sti, spørreparametre og metode beholdes).
  Kalenderabonnementer (`/t/gammel/feed.ics?k=…`), appen på hjemskjermen og
  lenker i gamle varsler og e-poster ville ellers sluttet å virke — kalenderen
  uten at noen merket det. Siden lister de tidligere adressene.
- **En gammel adresse tilhører organisasjonen for alltid.** Verken en annen
  organisasjon eller en ny kan ta den; da ville de gamle lenkene ført til en annen
  menighets innlogging. Tilbake til en av sine egne gamle adresser er lov.
- **Siden sier fra om det som ikke følger med:** bruker organisasjonen SSO, må
  den nye omdirigeringsadressen registreres hos Google/Microsoft (siden viser den),
  og kalenderoppføringene får ny ID og legges inn på nytt.
- **Visningsnavnet kan organisasjonens egen admin nå endre** under Innstillinger →
  Merkevare, sammen med undertittelen. Det står øverst på sidene, i e-post, på
  programmet og i kalendernavnet — og var «Møteplanlegger» for alle nye
  organisasjoner uten noen vei til å endre det.

**Rettet:**
- Master-panelet viste status som `active`/`suspended` (rått fra databasen), og
  feilmeldingene når en organisasjon ble opprettet, var alltid norske. Et
  kalenderdomene med mellomrom eller `@` ble godtatt og ga en ødelagt kalenderfil
  — nå sjekkes det, også ved opprettelse.

**Testet**
- `test-tilgang` 445 (var 431): skjemaet (grenser for adresse, domene og
  møtelengde), lagring, at den gamle adressen peker videre, at en annen eller ny
  organisasjon ikke kan ta den, tilbake til egen gamle adresse, at et avslag ikke
  endrer noe, organisasjonsgrensen, to samtidige bytter til samme adresse, og at
  historikken forsvinner med organisasjonen.
- `test-sikkerhet` 468 (var 449): hele flyten over HTTP — organisasjonens admin
  stengt ute, CSRF, ugyldige verdier, HTML i navnet, 307 med sti/spørreparametre/
  POST, kapring av gammel adresse (bytte og ny organisasjon), SSO-advarselen, og
  Merkevare (tomt navn lagrer ingenting, heller ikke logoen).
- `test-oversettelser` fanger nå også setninger lagt i en `…meldinger`-liste
  (slik feilene ved opprettelse ble samlet). `test-crawl` åpner den nye siden som
  master-admin og sjekker tilgjengeligheten.
- **23 bevisste sabotasjer, alle fanget:** ingen videresending, 301 i stedet for
  307, stien borte i videresendingen, en annens gamle adresse regnet som ledig, den
  gamle adressen ikke husket, egen gammel adresse blir stående som gammel, ny
  organisasjon tar en gammel adresse, uten låsen (VRANGLÅS igjen), innstillinger
  lagret hos alle organisasjoner, møtelengde uten grenser, adresse med store
  bokstaver, kalenderdomene uten sjekk, siden og lagringen uten master-krav, uten
  CSRF, beskjed med tekst fra adressen, navnet uescapet, SSO-advarsel alltid,
  status rått, tomt visningsnavn, logoen lagret selv om navnet avvises, fast
  norsk feilmelding og manglende tekst i språkfila.
- **Funnet av testene underveis:** to samtidige adressebytter ga VRANGLÅS i
  MariaDB (begge slettet en historikkrad som ikke fantes, tok hver sin gap-lås, og
  ventet på hverandres innsetting). Alle adresseendringer — bytter og nye
  organisasjoner — går nå gjennom én navngitt lås, som også lukker et lite
  kappløp der en ny organisasjon kunne tatt en adresse i samme øyeblikk den ble
  «gammel».
- **I nettleseren:** bytte adresse og visningsnavn med æøå fra master-panelet,
  beskjeden og lista over gamle adresser, SSO-adressen, og den gamle adressen til
  innloggingen, som havner på den nye med riktig navn og undertittel.

## 1.51.0 – 28. september 2026

**Mobil, feilsider på brukerens språk, og møtelista i biter.** Ingen migrering.
Veikartets Fase 2 punkt 5, 7 og 8 — pluss en lekkasje fra aaPanel-automatikken.

**Sikkerhet:**
- **aaPanel-feil viste kontrollpanelets adresse til organisasjonens admin.** Når
  «Opprett nettsted» eller «Hent SSL-sertifikat» feilet, fikk admin hele feilen fra
  aaPanel — med `AAPANEL_URL` (adressen til kontrollpanelet for HELE serveren,
  ofte med den hemmelige inngangsstien) og rå JSON-svar fra panelet. Nå får admin
  en oversatt melding («Klarte ikke å hente SSL-sertifikat. Det vanligste er at
  DNS ikke peker hit ennå …»), og detaljene havner i feilloggen i master-panelet.
  Samme type funn som SMTP-testen i 1.46.

**Mobil:**
- **Bunnmenyen har høyst fire faner + «Mer»** (kunne bli seks, og den siste falt
  utenfor skjermen på en smal telefon). Resten ligger i «Mer».
- **Møtets faner** (Oversikt, Notestativ, Live, Styring, Rediger, Program) er én
  linje som kan dras sidelengs på telefon, i stedet for to linjer — og fanen du
  står på, er midt i bildet.
- **Notestativet på telefon:** sangen begynner 160 px høyere opp (317 i stedet
  for 478 px ned på en iPhone-skjerm). Knappene står på én linje, hjelpelinjen
  er skjult og luften er mindre.

**Rettet (funnet under mobilarbeidet):**
- **«Du er her» i menyene og møtefanene virket aldri for skjermlesere.**
  `aria-current` ble skrevet med `<%= … %>`, som escaper sitattegnene, så verdien
  ble `"page"` MED sitattegn — ugyldig. Samme feil på styringssiden: den aktive
  raden fikk en id med sitattegn i navnet, så siden aldri rullet til punktet som
  er i gang etter «Neste». Begge har vært slik siden de kom. `test-crawl` feiler
  nå på denne typen attributt.

**Feilsider på brukerens språk:**
- **Én felles feilside** med tittel, forklaring og «Til forsiden», på brukerens
  språk, i stedet for 29 norske tekstlinjer uten meny eller vei videre («Du har
  ikke tilgang til denne siden.», «Fant ikke møtet.», «Det oppsto en uventet
  feil …»). Gjelder 403, 404, ugyldig/for stor forespørsel, 500 og PDF-feil.
- **Et slettet møte sier fra.** Møtesiden, notestativet, redigeringen, styringen
  og programmet svarer «Fant ikke møtet. Det kan være slettet.» (404), i stedet
  for å sende deg stumt til forsiden eller møtelista. Lenker til møter kommer fra
  kalendere, varsler og e-post — og peker ofte på møter som er borte.
- **En manglende vedleggsfil** ga en nedlasting av feilteksten med vedleggets
  filnavn. Nå en feilside.
- **Oversatt:** innloggingsfeil, sperre etter for mange forsøk, tofaktor,
  invitasjon, SSO-feil, «skriv inn e-posten din» og aaPanel-meldingene sto på
  norsk uansett språk. Anonyme besøkende (før innlogging) får fortsatt norsk,
  som resten av innloggingen.

**Møtelista i biter:**
- **«Planlegg møte» viser de 30 neste møtene og de 20 siste tidligere**, med
  «Vis flere (30 av 47)» under hver liste. Før kom alle møtene, med kjøreplan og
  bemanning, på én side: 512 KB med 200 møter. Med 50 møter vist er siden nå
  86 KB, og databasen henter bare det som vises. «Vis flere» er en vanlig lenke
  (virker uten JavaScript) og åpner tidligere-lista på samme sted.

**Testet**
- `test-oversettelser` 42 sjekker (var 41): **ny sjekk av serverkoden.** En
  setning — på hvilket som helst språk — i `.send(…)`, `feil:`/`melding:` eller
  et `vis…(`-kall i `server.js`/`src/` feiler. Sjekk 6 og 7 leste bare maler og
  klient-JS; derfor sto over 40 slike setninger urørt.
- `test-tilgang` 431 (var 422): feilsiden gjennom en ekte Express-app med de ekte
  malene (500 på brukerens språk uten feilteksten, 400, vedlegg, reserve når malen
  selv feiler), sperremeldingene, og møtelista (rekkefølge, grenser, antall som
  tall, organisasjonsgrensen).
- `test-sikkerhet` 449 (var 432): 403/404 som side på brukerens språk, slettet
  møte = 404 (også på tvers av organisasjoner — samme svar som et møte som ikke
  finnes), aaPanel mot en port ingen lytter på (adressen vises aldri for admin,
  detaljene står i feilloggen), og møtelista («Vis flere», `?kommende=abc`,
  negative tall).
- `test-crawl` 112, med den nye attributtsjekken. Testmøtet er nå «i gang», så
  styringens aktive rad også blir sjekket.
- **29 bevisste sabotasjer, alle fanget:** `aria-current`/id med `<%=` ×3,
  tekstlinje i stedet for feilside ×4 (403, ukjent organisasjon, ukjent adresse,
  500), feilsiden uten brukerens språk, uten `t` fra body-parseren, med
  vedleggets Content-Disposition og uten reserve, stum omdirigering ved slettet
  møte ×2, aaPanel-feilen til admin og uten logging, fast norsk i sperremeldingen,
  innloggingen, chatten og live-visningen, en ENGELSK setning (like feil),
  manglende tekst i språkfila, og møtelista: feil rekkefølge, antall som streng,
  uten grense, uten organisasjonsfilter ×2, tall fra adressen uten sjekk,
  negative tall og «Vis flere» borte. Én først etter at crawlerens testmøte ble
  startet (styringens aktive rad ble aldri tegnet).
- **Funnet av testene underveis:** feilsiden fikk ikke oversetteren når feilen
  kom fra body-parseren (før språket er satt) — reserven sendte teksten, men
  feilen havnet i loggen. `visFeil` sender nå `t` med selv.
- **I nettleseren:** møtefanene og notestativet på en telefonstor skjerm (én
  linje, aktiv fane synlig, ingen sidelengs rulling av siden), styringen ruller
  til aktivt punkt, feilsidene, og møtelista med 47 kommende og 27 tidligere
  («Vis flere» begge veier, tidligere-lista åpen på riktig sted).

## 1.50.0 – 28. september 2026

**Tilgjengelighet.** Ingen migrering. Veikartets Fase 2 punkt 4 — det som ble
målt i gjennomgangen 21. september, pluss det den nye automatiske sjekken fant.

**Rettet:**
- **Hovedinnhold og hopp-lenke på alle 52 sider.** Hver side har ett `<main>`,
  og der det er meny, er første trykk på Tab en «Hopp til innhold»-lenke som
  hopper forbi logo, søk, bjelle, profil og menyen. Menyen på skrivebord er nå
  en `<nav>` med aktiv side markert.
- **Ledetekst på rundt 25 felt** som bare hadde en plassholder (den forsvinner
  når man skriver, og leses ikke alltid opp): søk i notestativet og i
  sangvelgeren, private notater, svar- og byttebegrunnelse, matoppgaver, chat,
  test-e-post, SSO-domener, og alle feltene i sangenes arrangementer.
- **Samme id to ganger** på redigeringssiden (`tittel`) — ledeteksten «Nytt
  punkt» pekte på møtets tittelfelt.
- **Knapper uten navn:** temaknappen i notestativet var tom til skriptet fylte
  den.
- **«?» ved navn i bemanningen** er forklart: skjermlesere får «Ikke svart»
  (✓/✕/? er nå navngitte symboler), og møtesiden har en synlig forklaring —
  på telefon finnes ingen musepeker å holde over navnet med. Det samme gjaldt
  matrisen, søndagsskolen og 🔁-merket (der sto `aria-label` på et element uten
  rolle, som de fleste skjermlesere ignorerer).
- **«99+»-merket:** kontrast 7,4 (var 2,9 — kravet er 4,5), og 12 px skrift
  (var 10,9).
- **Trykkflater på telefon:** knapper, møtets faner, felt og bjelle minst 44 px
  høye; tilbakelenker og møtetitler har større trykkflate uten at noe flytter
  seg; avkrysningsbokser 24 px og hele raden kan trykkes. Bare på
  berøringsskjerm — med mus er det tette oppsettet uendret.

**Ny automatisk sjekk** (i `test-crawl`, hver side for hver rolle og alle
språk): ett `<main>`, hopp-lenke der det er meny, unike id-er, ledetekst på alle
felt, navn på alle knapper, lenker og `<summary>`, alt-tekst på bilder, og ingen
`aria-label` på elementer uten rolle. En ny side eller et nytt felt uten
ledetekst feiler testen. Den fant 🔁-merket fra 1.45 på første kjøring.

**Testet**
- `test-crawl` 112 sjekker (var 95). 11 bevisste sabotasjer, alle fanget: side
  uten `<main>`, to `<main>`, uten hopp-lenke, hopp-lenke til feil sted, felt
  uten ledetekst, dobbel id, tom ikonknapp, symbol uten rolle, ikonlenke uten
  navn, bilde uten alt — og hopp-lenkens tekst borte fra språkfilen (fanget av
  `test-oversettelser`). Testorganisasjonen har nå en logo, ellers ble ingen
  bilder sjekket.
- **I nettleseren, målt:** kontrasten på «99+», og alle trykkflater på forsiden,
  møtesiden og møtelista på en telefonstor skjerm (0 under 44 px, avkrysning 24
  px). Tab fra toppen: hopp-lenken først og synlig, Enter + Tab lander i
  innholdet. Nettlesersjekken fant også at hopp-lenkens tekst manglet i
  språkfilene — `test-oversettelser` ville fanget den, men var ikke kjørt ennå.

**Ikke automatisk testet:** kontrast og størrelse på trykkflater krever at
siden tegnes; de er målt for hånd på de viktigste sidene, ikke på alle.

## 1.49.0 – 27. september 2026

**Varsler og e-post på mottakerens språk.** **Migrering 053** (`npm run
migrate`). Veikartets Fase 2 punkt 3.

**Bakgrunn:** varslene i bjella og push ble lagret som ferdig norsk setning i
det øyeblikket de ble laget — en engelsk- eller polsktalende frivillig fikk
«Du er satt opp som Lyd på …». Det samme gjaldt alle e-postene.

**Nå:**
- **Bjella, varselsiden og push:** et varsel lagres som HVA som skjedde (en
  tekstnøkkel og verdiene — rolle, møte, navn), og setningen lages når den
  vises, på språket til den som leser. Også datoen følger språket («Sunday,
  17 May 2026»). Push går på mottakerens språk. Navn, roller, møtetitler og
  meldinger står som brukerne skrev dem.
- **Gamle varsler** vises som før (norsk), og de nye norske setningene er ord
  for ord de gamle — duplikatsjekken i kalendersynken kjenner også igjen varsler
  fra før oppgraderingen.
- **E-post:** påminnelser og nytt passord på mottakerens språk; invitasjoner på
  språket til den som inviterer (den nye har ikke valgt ennå); test-e-posten på
  adminens.

**Rettet underveis:**
- **Påminnelsen sa «Lenken er gyldig i 7 dager»** — lenken går til møtet og
  utløper aldri. Står nå bare i invitasjoner og passordlenker.
- **«Glemt passord» sendte en e-post om at «en administrator har sendt deg en
  lenke»**, også når du ba om den selv. Egen ordlyd nå.
- En påminnelse for et møte uten tittel gjentok datoen («på søndag 17. mai 2026,
  søndag 17. mai 2026 kl. 11:00»). Nå «på møtet, søndag …».

**Testet**
- 18 nye sjekker i `test-tilgang`: den norske teksten er nøyaktig den gamle,
  engelsk med engelsk dato, gamle varsler og ukjente nøkler, manglende rolle/navn,
  at en verdi som «{mote}» i et rollenavn ikke fylles inn på nytt, verdier fra
  databasen, hele veien fra varsel til bjelle og push (hver mottaker sitt språk),
  duplikatsjekken — også mot et varsel fra før oppgraderingen — og e-postene
  (språk, escaping av organisasjonsnavnet, «Glemt passord», påminnelsen uten
  «7 dager»).
- 3 nye i `test-sikkerhet`: et medlem med engelsk ser varselet på engelsk i
  bjella og på varselsiden, på norsk igjen når språket byttes, og HTML i et navn
  vises som tekst.
- **15 bevisste sabotasjer, alle fanget** (bjella og varselsiden uoversatt,
  lagret norsk tekst i stedet for leserens, datoen alltid norsk, rå nøkkel,
  verdier fra databasen, push på norsk, nøkkelen ikke lagret, duplikatsjekken,
  e-post alltid norsk, «7 dager» i påminnelsen, «Glemt passord», escaping i
  e-post, påminnelsen uten mottakerens språk, dobbel innfylling). Én sto først
  igjennom: varselsiden har også bjella øverst, og den var oversatt uansett —
  testen ser nå bare på selve lista.
- **I nettleseren:** som engelsktalende medlem med tre varsler (bemanning,
  chat, byttebehov) — alt på engelsk med engelske datoer.

## 1.48.0 – 27. september 2026

**Søk.** Ingen migrering. Veikartets Fase 2 punkt 2: finne «den søndagen vi
hadde dåp» blant hundre møter, eller en person eller en sang.

**Slik virker det:**
- **Forstørrelsesglasset øverst** (ved bjella, på alle sider) åpner søket.
- **Møter** søkes i tittel, beskrivelse, møteplan (også sangenes tittel og
  artist), hvem som er satt opp og rollene. Kommende møter står først
  (nærmeste først), så tidligere (nyeste først). Treffet vises: «Beskrivelse:
  … **dåp** av to barn …», «Møteplan: **Dåp**shandling», «Bemanning: Lyd: Kari».
- **Datoer:** «17. mai», «17.05», «2026-05-17», «mars 2026» eller «2025» —
  alene eller sammen med ord («dåp 2025»). Månedsnavn på ditt språk, og alltid
  på norsk og engelsk. Bare fulle navn: «jul» er jul, ikke juli.
- **Personer** på navn, med de neste vaktene («når er Kari på lyd?»). Aldri på
  e-post eller telefon — da kunne et medlem sjekket om en adresse finnes.
- **Sanger** på tittel, artist, CCLI-nummer og **teksten**, med når den sist
  ble brukt. Ansatte og admin får lenke til sangbiblioteket; andre til møtet der
  den sist ble brukt.
- Alle ordene må treffe (hvert sitt sted). Store/små bokstaver spiller ingen
  rolle, og «dap» finner «dåp».
- Bare det alle innloggede allerede ser, søkes i — ikke chat, personlige
  notater, designbestillinger eller menyen.

**Testet**
- 27 nye sjekker i `test-tilgang`: tolkningen (datoformer, «jul», månedsnavn på
  tysk/norsk/engelsk, én bokstav), `%` og `_` som vanlige tegn, merkingen (HTML
  escapes bit for bit, et ord kan ikke treffe inni en HTML-entitet), og
  spørringene: hvert felt, alle ord må treffe, datoer, sortering, grensen,
  personer (ikke på e-post, ikke deaktiverte, neste vakter), sanger (ikke
  arkiverte, teksten, sist brukt) — og ingenting fra en annen organisasjon.
- 7 nye i `test-sikkerhet`: krever innlogging, HTML i en møtetittel og i selve
  søket vises som tekst, en annen organisasjons møter finnes ikke, lenken til
  sangbiblioteket bare for dem som får åpne det, ikke på e-post.
- `test-crawl` starter nå også fra søkeresultater for hver rolle, så en
  søkelenke aldri kan peke dit rollen ikke får gå.
- **17 bevisste sabotasjer, alle fanget** (merking uten escaping, `%`/`_`,
  korte månedsnavn, dagen ignorert, organisasjonsfilter ×3, bare første ord,
  sortering, personer på e-post, deaktiverte personer, gamle vakter, arkiverte
  sanger, uten innlogging, sangbiblioteket for alle, søkeordet rått tilbake,
  møtelenker til redigering). Én sto først igjennom: sjekken av personer på tvers
  av organisasjoner kom rett etter at testpersonen var deaktivert, så hun var
  borte uansett — flyttet foran, deretter fanget.
- **I nettleseren:** som et vanlig medlem — «dåp», «Kari», «how sweet» (sangtekst),
  «17. mai», «jul», «dap», «ødegård» og «lyd mars 2026» ga alle riktige treff, og
  siden virker på telefon uten sidelengs rulling. Feilloggen var tom etterpå.

## 1.47.0 – 27. september 2026

**Feilloggen: det kundene støter på, synlig i master-panelet.** **Migrering
052** (`npm run migrate`). Veikartets Fase 1 punkt 5.

**Bakgrunn:** uventede feil havnet bare i serverloggen. Ingen visste hva
kundene støtte på før noen sa fra — og mange feil gir ingen feilside i det hele
tatt (en e-post som ikke gikk, et push-varsel som feilet, en fil som mangler på
disk). Valgt: egen enkel feillogg framfor en ekstern tjeneste (Sentry o.l.) —
ingen ny konto, og ingen data ut av Norge. Kan kobles til en tjeneste senere.

**Slik virker det** (`src/feillogg.js`):
- **Master-panelet → Feillogg** viser uløste feil, nyeste først: hvor mange
  ganger, første og siste gang, organisasjonen og siden det skjedde på, og
  detaljer (stack) bak en knapp. Panelet sier fra når det finnes uløste feil.
- **Tre kilder:** feilsider (500), alt som logges med `console.error` (fanget
  på ett sted, så de over 30 eksisterende stedene er med uten å røres — og nye
  blir med av seg selv), og ufangede løfter.
- **Samme feil = én rad** med antall. «Vedlegg 12 mangler» og «Vedlegg 13
  mangler» er samme feil.
- **Marker som løst:** skjer den igjen, er den tilbake på lista. Feil som ikke
  er sett på 90 dager slettes, og loggen holdes under 500 rader.
- **Personvern:** e-postadresser og nøkler vaskes bort før lagring, og siden
  lagres uten spørreparametre (kalenderlenkens `?k=`). Bare master-admin ser
  loggen.
- **Ingen storm i databasen:** feil samles i minnet og skrives hvert 5.
  sekund, høyst 100 ulike per runde. Feilloggen gir aldri selv en feil.
- **Ingenting mistes ved omstart:** det som venter, skrives før prosessen
  avslutter.

**Rettet underveis:**
- **Ugyldig JSON og for store forespørsler fra en klient ga 500** («Det
  oppsto en uventet feil») — og ville fylt feilloggen med ting som ikke er feil
  i appen. Nå 400/413, og ikke i loggen.
- «Vises i URL-en: /t/&lt;slug&gt;/» i master-panelet viste koden i stedet for
  `<slug>` (dobbelt escapet i alle åtte språkfilene).
- Første testkjøring fant at vaskeregelen ville gjort vanlige navn med tall
  («familiegudstjeneste-2026-10») om til «nøkkel». Regelen krever nå store og
  små bokstaver og tall (tilfeldige nøkler), eller lang heksadesimal.

**Testet**
- 19 nye sjekker i `test-tilgang`: vasking (og hva som IKKE vaskes),
  gruppering, at forespørselen huskes også etter en venting, løst → tilbake,
  `console.error` fanges (men ikke det som alt er registrert), at den aldri
  kaster, feilbehandleren (500 registreres, brukeren ser ikke teksten, 400 er
  ikke en feil), rydding etter 90 dager, og **en ekte prosess som får SIGTERM**
  og skriver det som venter før den avslutter.
- 9 nye i `test-sikkerhet`: feilene fra SMTP-testene havner i loggen med side,
  metode og organisasjon, ugyldig JSON gir 400, bare master-admin kommer inn,
  CSRF, HTML i en feilmelding vises som tekst.
- `test-crawl` går nå også gjennom feilloggen i master-panelet.
- **20 bevisste sabotasjer, alle fanget** (vasking ×3, gruppering, løst →
  tilbake, forespørselen glemt, console.error ikke fanget, `utenOpptak`, at
  den kan kaste, 4xx → 500, feilsider ikke registrert, feiltekst til brukeren,
  mellomvaren borte, tilgang ×2, CSRF, XSS, rydding, skriving ved avslutning).
  Sabotasjekjøringen avslørte også at en test regnet med at ingen andre hadde
  samme SMTP-feil i databasen — den måler nå økningen, og testene rydder sine
  rader også når de mangler sti.

## 1.46.0 – 26. september 2026

**Stabil versjon: de siste kjente sikkerhetshullene lukket.** Ingen migrering.

### SMTP-testen kan ikke lenger brukes til å undersøke det interne nettet

**Bakgrunn** (siste åpne funn fra sikkerhetsgjennomgangen 21. sept): «Send
test-e-post» koblet til hvilken som helst vert og port en admin skrev inn, og
viste tjenerens feiltekst. Målt på nytt før rettingen var det verre enn først
rapportert: feilteksten skilte åpne porter fra lukkede, viste de første bytene
fra tjenesten som svarte (MySQL-hilsenen på port 3306), og en adresse som ikke
svarte holdt forespørselen i 75 sekunder.

**Rettet** (`src/mailer.js`):
- **Bare e-postporter:** 25, 26, 465, 587, 2525, 8025, 8465.
- **Ingen interne adresser** (localhost, 10.x, 192.168.x, skyens
  metadata-adresse, IPv6-formene) — sjekket i DNS **ved hver sending**, ikke
  bare ved lagring, og tilkoblingen går til nøyaktig den sjekkede adressen
  (sertifikatet kontrolleres fortsatt mot navnet). Egen e-posttjener på samme
  maskin: sett `SMTP_TILLAT_INTERNE=1` i `.env`.
- **Ingen rå feiltekst:** admin får en forståelig grunn (fikk ikke kontakt,
  brukernavn/passord avvist, TLS-feil, adresse avvist) på sitt språk. Alt som
  handler om tilkoblingen er samme melding. Den ekte teksten står i
  serverloggen. En lenke med egen «feiltekst» i adressen vises ikke lenger.
- **10 sekunders grense** for å koble til (var 2 minutter).
- **Høyst 10 tester per 10 minutter** per organisasjon.
- Port og intern adresse sjekkes også ved lagring, så admin får beskjed med én
  gang.

**Målt etter:** alle åtte forsøkene fra sonden avvises på 0–6 ms uten at noen
tilkobling åpnes. **Mot ekte internett:** Gmails SMTP nås fortsatt på 587
(STARTTLS) og 465 (TLS), med sertifikatet kontrollert mot navnet.

**Merk ved deploy:** bruker en organisasjon en e-posttjener på en intern
adresse eller en uvanlig port, slutter e-posten deres å gå til de endrer det
(eller du setter `SMTP_TILLAT_INTERNE=1`). Test-knappen sier fra om hvorfor.

**Testet:** 8 nye sjekker i `test-tilgang`, 7 i `test-sikkerhet` (lagring,
allerede lagret intern adresse, falsk feiltekst i lenken, grensen på 10).
9 sabotasjer, alle fanget.

### Master-admin revalideres som alle andre
Samme hull som 1.43.2 tettet for vanlige brukere: en fjernet master-admin
beholdt tilgangen — til `/master` og til ALLE organisasjoner — så lenge
sesjonskaken levde (30 dager). Nå slås kontoen opp på hver forespørsel.
**Rettet samtidig:** en utløpt master-økt ble sendt til `/master/logg-inn`,
en side som bare finnes for innsending — altså en 404 i stedet for
innloggingen. Går nå til `/master`.

### Lenker på egendomener er https uten nginx-endringen
Egendomenene aaPanel lager sender ikke `X-Forwarded-Proto`, så appen trodde
alt der kom over http. Kalenderlenkene ble rettet i 1.43.3; nå gjelder det
**alle** lenker: invitasjoner, passordlenker, delingslenken og **SSO**
(som feilet med «redirect_uri mismatch»). Regelen: sier ikke proxyen hvilken
protokoll klienten brukte, og adressen er et ekte domene uten portnummer, er
det https. Står det uttrykkelig `http`, respekteres det; `localhost` og
`server:3000` er som før. nginx-linjen i DEPLOY.md er fortsatt riktig å
legge inn, men ikke lenger nødvendig for at lenkene skal bli rette.

**Testet (begge):** 8 nye sjekker i `test-tilgang`, 6 i `test-sikkerhet` —
master-admin med FIRE uavhengige økter (panelet, opprette organisasjon, en
admin-side og forsiden i en organisasjon; den første avvisningen tømmer økten,
så gjenbrukt ville de neste bare testet «er jeg logget ut»), og SSO-adressen
på et egendomene uten `X-Forwarded-Proto`. 9 sabotasjer, alle fanget.

### Ny test: `npm run test-crawl` — hele appen, slik brukerne ser den
Logger inn som hver rolle (admin, ansatt, møteleder, søndagsskoleleder,
medlem, kokk, designer, bestiller) og som master-admin, følger hver lenke den
finner, og feiler på feilsider, døde lenker, lenker rollen ikke får åpne,
lenker som sender en innlogget bruker til innlogging, sider der `<html lang>`
ikke er brukerens språk, og feil i serverloggen (også de som ikke gir en
feilside). Admin går gjennom alt på alle åtte språk. Programmet lastes ned
som PDF én gang. Tar rundt 10 sekunder; med i `npm test`.

**Fant to feil på første kjøring**, begge rettet:
- **Møteleder** fikk lenken «Sett opp kategorier» på besøkssiden, men ingen
  tilgang til Oppsett (403).
- **Søndagsskolelederen** fikk lenker til å redigere møtene fra
  søndagsskolesiden, men ingen tilgang dit (403). Lenken går nå til
  møteoversikten, som alle kan åpne.

Verifisert med 7 sabotasjer (en side som kaster, død lenke, lenke til en side
rollen ikke får åpne ×2, hardkodet språk, en feil som bare havner i loggen,
en lenke som sender til innlogging), alle fanget.

## 1.45.1 – 26. september 2026

**Kalenderen viser møtets navn og din rolle.** Ingen migrering.

- Oppføringene i Google/Apple/Outlook het «Møte – <alle bemannede roller>»,
  uansett hva møtet het. Nå: **«Gudstjeneste – Lyd»** — møtets tittel og
  rollene til DEN som eier kalenderen (lenkene er personlige fra 1.44). Hele
  bemanningen står fortsatt i beskrivelsen. Møter uten tittel heter «Møte –
  Lyd» som før. Eksisterende abonnementer får de nye navnene av seg selv ved
  neste oppdatering (Google kan bruke mange timer).
- **Rettet:** linjeskift i møtebeskrivelsen kom fra nettleseren som `\r\n`,
  og kalenderfila escapet bare `\n` — en løs `\r` ble stående midt i linja.
  Strenge kalenderapper kan bryte beskrivelsen der. Funnet ved å generere en
  fil og telle, ikke ved kodelesing.

**Testet:** 6 nye sjekker i `test-tilgang` (egne roller, uten tittel, `;` og `,`
i tittelen, ingen løs `\r`, alle linjene med, bemanningen i beskrivelsen), 1 i
`test-sikkerhet` (over den ekte personlige lenken, med en annen persons rolle på
samme møte som IKKE skal vises). 4 sabotasjer, alle fanget.

## 1.45.0 – 26. september 2026

**Faste møter: «hver søndag kl. 11».** **Migrering 051** (`npm run migrate`).
Punkt 3 av «anbefalt neste tre» i veikartet — det adminene sparer mest tid på.
Før måtte hvert møte legges inn for seg eller hentes fra en ekstern kalender.

**Slik virker det:**
- **«Gjentas»** i «Legg til nytt møte»: hver uke, annenhver, hver 3. eller 4.
  uke, én gang i måneden (samme uke — «første søndag i måneden»), eller siste
  ukedag i måneden. Valgene skrives om til den valgte datoen («Hver søndag»,
  «Siste søndag i måneden»). Valgfri siste dato, og valgfri kjøreplanmal som
  hvert møte får med seg (matoppgavene kommer som for andre nye møter).
- **Møtene legges inn et halvår fram**, og timesjobben legger til nye etter
  hvert. Hvert møte er et **helt vanlig møte** — bemanning, møteplan, kalender,
  påminnelser og notestativ virker som før. Møter i en serie er merket 🔁.
- **Endre ett møte:** som før, på møtesiden. Den sier nå fra at møtet er del
  av en serie, og at endringen bare gjelder dette møtet.
- **Endre hele serien** (Planlegg møte → Faste møter): tittel, klokkeslett,
  beskrivelse, siste dato og mal. Gjelder kommende møter — **et møte du har
  endret for seg beholder sin egen verdi**, og tidligere møter røres ikke.
  Mal-endring gjelder bare møter som legges inn heretter.
- **Et slettet møte kommer aldri tilbake** — en sommerpause eller avlyst søndag
  slettes som et vanlig møte (også flere om gangen).
- **Stopp serien:** kommende møter som er **urørte** slettes — ingen satt opp,
  ingen chat, notater, vedlegg, besøkstall, søndagsskole, meny eller
  designbestilling. Resten, og alle tidligere møter, blir stående som vanlige
  møter. Samme regel når siste dato flyttes nærmere.
- Dag og mønster kan ikke endres på en eksisterende serie (stopp og lag ny).
  Bare admin og ansatt kan lage og endre serier, som med møter ellers.

**Bevisste valg:** ingen unik nøkkel på (serie, dato) — flytter du ett møte til
en dag serien allerede har, skal det gå, ikke gi en feilside. Duplikater
hindres i stedet med en radlås på serien mens den fylles, så timesjobben og en
admin som lagrer samtidig ikke lager tvillinger. Datoene regnes i UTC-datoer,
så «hver søndag» ikke hopper en dag når sommertiden slutter.

**Testet**
- 35 nye sjekker i `npm run test-tilgang`: datoene (sommertid, annenhver uke i
  takt, første/siste i måneden, 5. forekomst, skuddår, siste dato med,
  ugyldige verdier), utfylling (27 søndager, mal og matoppgaver, to ganger gir
  ingen nye, tre samtidige gir ingen duplikater, slettet søndag kommer ikke
  tilbake), endre hele serien (egne verdier beholdes, tidligere urørt),
  kortet ned og forlenget igjen uten tvilling, stopp, organisasjonsgrensen,
  fremmed og slettet mal, timesjobben (ikke suspenderte organisasjoner), og
  at påfylling aldri lager møter bakover i tid.
- 14 nye i `npm run test-sikkerhet`: lage, endre og stoppe over HTTP, XSS i
  serietittel, CSRF på alle tre, møteleder og medlem stenges ute, ugyldig tid/
  slutt/mønster, og en admin i en annen organisasjon.
- **31 bevisste sabotasjer, alle fanget** — datoene (intervall, takt, lokal
  tid, 5. forekomst, siste dato, skjemasjekkene), utfyllingen (radlås,
  `generert_til`, tvillingsjekk, organisasjonsfilter, matmal), endre hele
  serien (egne verdier, tidligere møter), urørt-regelen (bemanning, chat,
  tidligere møter), stopp, fremmed mal, suspenderte organisasjoner, rollekrav,
  CSRF, klokkeslett, slutt og XSS i begge maler. Uten radlåsen fant testene
  en **vranglås i databasen** (to samtidige utfyllinger), ikke bare duplikater
  — i drift ville det gitt en feilside.
- **Funnet ved gjennomlesing og rettet før utgivelse:** ble siste dato satt til
  en dato som har vært og så fjernet, kunne en søndag admin hadde slettet i
  mellomtiden dukke opp igjen i fortiden. Påfylling går nå aldri bakover i tid
  (egen test, sabotasjeverifisert).
- **I nettleseren:** laget en serie med mal (22 møter, alle med møteplanen),
  endret ett møte for seg, endret hele serien (tittel og tid — det endrede
  møtet beholdt tittelen), satt én person opp og stoppet serien (21 slettet,
  det bemannede ble et vanlig møte).

## 1.44.0 – 26. september 2026

To sikkerhetsfikser: **personlige kalenderlenker**, og **grenser på
kalenderimporten**. **Migrering 050** (`npm run migrate`).

### Personlige kalenderlenker

**Bakgrunn:** hele menigheten delte én kalendernøkkel. Lenken på forsiden var
`feed.ics?type=person&person=<id>&nokkel=<menighetens nøkkel>`, og den som
hadde én lenke kunne bytte `person=` og få en annens vakter — eller fjerne
`type=person` og få ALLE møtene, med bemanning, møtenotater og kjøreplan. Én
persons lenke kunne heller ikke trekkes tilbake uten å bryte alle andres, og
lenken virket videre etter at kontoen var deaktivert.

**Rettet:**
- **Egen nøkkel per person** (`users.kalender_nokkel`, migrering 050). Lenken
  er nå `feed.ics?k=<nøkkel>`, og gir BARE den personens møter. Et `person=`,
  `type=alle` eller `nokkel=` lagt til for hånd endrer ingenting. Nøkkelen
  lages første gang forsiden vises, og to samtidige førstegangsvisninger gir
  samme nøkkel.
- **«Lag ny lenke»** i kortet «Din personlige lenke»: den gamle slutter å
  virke med én gang, andres lenker er urørt.
- **Deaktivert konto → kalenderen slutter å oppdatere seg** (både personlige
  og gamle lenker).
- **Gamle lenker virker fortsatt**, så ingen mister kalenderen ved
  oppgraderingen — men bare for én aktiv persons møter.
  **Hele menighetens møter (`type=alle`) er stengt.** Den lenken lagde bare den
  aller første versjonen av appen.
- **Admin kan slå av de gamle lenkene** under Innstillinger → Oppsett → Gamle
  kalenderlenker (gir menigheten en ny felles nøkkel). Personlige lenker
  påvirkes ikke. Bare admin, ikke ansatt.
- Organisasjonens nøkkel står ikke lenger noe sted i sidene.

**Testet**
- 23 nye sjekker i `npm run test-tilgang`: nøkkelen er stabil, ulik per
  person, virker bare i egen organisasjon og bare for aktive kontoer; bytte
  gjør den gamle ugyldig uten å røre andres; bytte av menighetens nøkkel rører
  verken andre organisasjoner eller personlige lenker. **Kappløpet** (en annen
  fane lagrer sin nøkkel mellom vår lesing og skriving) tvinges fram med en
  forsinket databasetilkobling — `Promise.all` alene traff aldri vinduet.
- 27 nye i `npm run test-sikkerhet`, over ekte HTTP og uten innlogging slik
  kalendertjenestene henter: egne vakter, ikke andres (også med `person=`/
  `type=alle` lagt til), «Lag ny lenke» (CSRF, innlogging, gammel 403, ny
  200), gamle lenker, ansatt og medlem kan ikke slå av de gamle, deaktivert
  konto, lenke fra en annen organisasjon.
- **18 bevisste sabotasjer, alle fanget.** Én sto først igjennom:
  `IS NULL`-vernet mot kappløpet ved første visning — testen med to samtidige
  kall traff aldri vinduet. Erstattet av testen som tvinger fram rekkefølgen.

### Kalenderimport

**Sikkerhetsfiks: kalenderimporten kunne brukes til å nå interne adresser og
til å gjøre appen treg for alle kunder.**

**Bakgrunn** (funn nr. 3 fra sikkerhetsgjennomgangen 21. sept, bevist med en
sonde): importen hentet lenken admin skrev inn med `fetch()`, helt uten
grenser. `http://127.0.0.1:…` ble godtatt og hentet, altså kunne serveren
brukes til å nå tjenester som bare skal være tilgjengelige lokalt. Ett svar
på 120 MB løftet HELE prosessen fra 115 til 709 MB minne og ga alle kundene
1,6 s svartid. En tjeneste som aldri svarer holdt synken i live i minutter.
Timesjobben kunne også starte en ny runde oppå en som fortsatt gikk.

**Rettet** — ny modul `src/tryggHenting.js`:
- **Ingen interne adresser.** Sjekken skjer i DNS-oppslaget VED HVER
  TILKOBLING, ikke én gang på den innskrevne lenken — så verken en
  omdirigering til `127.0.0.1` eller et vertsnavn som peker dit slipper
  gjennom. Dekker private nett, lokale adresser, skyens metadata-adresse
  (`169.254.169.254`) og alle IPv6-formene som pakker inn en IPv4-adresse.
- **Maks 10 MB** (avvises på headeren hvis serveren oppgir det, ellers
  underveis), **maks 15 sekunder** for hele kjeden, **maks 5
  omdirigeringer**, og bare `http`/`https`/`webcal`.
- **Ingen overlapp:** timesjobben hopper over en runde hvis forrige fortsatt
  går, og «Synkroniser nå» starter ikke en ny synk for en organisasjon som
  allerede synkroniseres (viser «En synkronisering pågår allerede»).
- Klarere feilmeldinger til admin (fant ikke adressen, fikk ikke kontakt,
  ugyldig sertifikat, for stor, for treg) i stedet for Nodes «fetch failed».

**Funnet og rettet underveis:** `[::ffff:127.0.0.1]` slapp gjennom den første
versjonen. URL-parseren skriver den om til `::ffff:7f00:1`, og sjekken så
etter den prikkede formen. Fanget ved å måle, ikke ved kodelesing — IPv6
utvides nå til full form før sjekken.

**Målt** (samme angrep som sonden): interne adresser avvises på 0–7 ms, 120
MB avvises etter 31 ms med 20 MB minne i stedet for 600, tjenesten som aldri
svarer gir opp ved fristen. En lovlig kalender på 9 MB med 18 000 hendelser
hentes og parses på 0,2 s (+61 MB midlertidig). **Mot ekte internett:**
Googles offentlige helligdagskalender hentes fortsatt, både med `https://` og
`webcal://` (309 hendelser).

**Testet**
- 20 nye sjekker i `npm run test-tilgang` (adressetabell med IPv6-former,
  hver grense mot en falsk kalender på 127.0.0.1, omdirigering fra en tillatt
  til en annen intern adresse, synk-låsen — også at en MISLYKKET synk
  frigjør den, ellers ville én feil låst organisasjonen for alltid).
- 6 nye i `npm run test-sikkerhet`: admin lagrer appens EGEN adresse (og
  localhost, metadata-adressen, `[::ffff:127.0.0.1]`) som kalenderlenke og
  trykker «Synkroniser nå» — alle avvises, admin ser hvorfor, ingenting
  importeres.
- **11 bevisste sabotasjer, alle fanget.** Én sto først igjennom
  (Content-Length-sjekken, som strømmesjekken dekket) — testen er skjerpet til
  en server som PÅSTÅR 50 MB og så ikke sender noe, som skal avvises med én
  gang i stedet for å holde forbindelsen til fristen.

## 1.43.3 – 26. september 2026

**«Legg til i kalenderen»-knappen virket bare med Apple Kalender.** Ingen
migrering.

**Bakgrunn** (meldt av brukeren): knappen under «Din personlige lenke» på
forsiden gjorde ingenting når man trykket — ingen feilmelding, ingenting. To
årsaker, begge bekreftet ved testing:

1. **Knappen var én ren `webcal://`-lenke.** Det skjemaet forstås bare av Apple
   Kalender (og Outlook på Windows, hvis det er installert). På Android, i
   Chrome og i den nedlastbare appen finnes det ingen som tar imot det, så
   trykket forsvant stille. Gjenskapt i nettleseren: klikket ga ingen
   navigering i det hele tatt.
2. **På egendomener ble den kopierbare lenken `http://`.** Nettstedene appen
   lager i aaPanel for kundenes egne domener setter `Host` riktig, men ikke
   `X-Forwarded-Proto`, så appen trodde at alt på egendomenet kom over http.
   Google, Outlook og Apple advarer eller nekter på en http-lenke. Selve
   egendomenet virket (riktig vert, feeden svarte) — det var bare protokollen.

**Rettet**
- **Fire knapper, én per kalendertjeneste**, hver i formatet den forstår:
  Google Kalender (`calendar.google.com/…?cid=`), Apple Kalender
  (`webcal://`), Outlook for jobb/skole (`outlook.office.com/…/addfromweb`) og
  Outlook.com (`outlook.live.com/…/addfromweb`). Bygges ett sted,
  `kalenderLenker()` i `src/helpers.js`.
- **Kalenderlenkene bruker alltid https for en ekte vert**, også når nginx ikke
  sender `X-Forwarded-Proto`. Lokale verter (utvikling) beholder http.
- `X-Forwarded-Proto`/`-Host` som kommaseparert liste (flere proxyer foran)
  leses nå riktig — den første verdien er klientens.
- Et hint om at Google Kalender-appen på Android ikke kan legge til
  abonnementer selv, og at Google henter endringer sjelden (det kan ta mange
  timer før nye møter dukker opp der). «Slik abonnerer du manuelt» er flyttet
  inn i samme kort som lenken den handler om.
- Sju nye tekster og én endret, på alle åtte språk (1023 nøkler per språk).

**Må gjøres på serveren (anbefalt):** legg til
`proxy_set_header X-Forwarded-Proto $scheme;` i nginx-oppsettet for HVERT
egendomene — oppskrift i `DEPLOY.md`. Kalenderen tåler at den mangler nå, men
invitasjons- og passordlenker i e-post og SSO-innlogging på egendomenet
bygges fortsatt med det appen tror, og SSO vil trolig feile uten den.

**Testet**
- 14 nye sjekker i `npm run test-tilgang` (lenkebyggingen: https-oppgradering,
  koding av `&` i Google sin `cid`, Outlook sin `url`, lokale verter,
  kommalister i headerne).
- 9 nye i `npm run test-sikkerhet`: adressen pakkes UT av hver av de fire
  knappene og hentes uten innlogging — alle gir en ekte kalenderfil. Og på et
  egendomene uten `X-Forwarded-Proto` (forfalsket `Host`-header) er lenken
  https, på egendomenet, uten `/t/<slug>`, og feeden svarer.
- **6 bevisste sabotasjer, alle fanget**.
- I nettleseren på telefonbredde: fire knapper, 47 px høye, ingen sidelengs
  scrolling.

**Nytt dokument: `ROADMAP.md`.** Samlet, prioritert veikart over alt som
gjenstår, kontrollert mot koden — erstatter `MANGLER.md` (sist oppdatert i
v1.7.0, der de fleste punktene var bygget for lenge siden). Seks punkter er
merket som beslutninger du må ta før de bygges.

**Ikke testet:** at Google og Microsoft faktisk godtar lenkene mot en ekte,
offentlig feed — det krever produksjon. På Android kan Google Kalender-appen
fange opp Google-lenken uten å tilby abonnement; da må det gjøres fra en PC
(hintet sier det).

## 1.43.2 – 26. september 2026

**Sikkerhetsfiks: en deaktivert, nedgradert eller slettet bruker beholdt
tilgangen sin i inntil 30 dager.** Ingen migrering.

**Bakgrunn** (funnet ved samme sikkerhetsgjennomgang som 1.43.1, ikke
rapportert av noen kunde): `kreverInnlogget` og `kreverRolle` sjekket bare
`session.user.rolle` — verdien som ble satt ved INNLOGGING og aldri lest på
nytt. Deaktiverte, nedgraderte eller slettede admin fjernet ikke tilgangen
med det samme; den fortsatte å virke for den brukerens allerede innloggede
økt helt til sesjonskaken (30 dager) utløp eller de logget ut selv. En
nedgradert admin beholdt altså admin-tilgang i praksis, ikke bare lesetilgang.

**Rettet**
- `src/middleware/tenant.js#revaliderBruker`: leser rolle og status FRA
  DATABASEN på hver eneste innloggede forespørsel, og oppdaterer sesjonen
  til å reflektere dem — nøyaktig samme prinsipp som designtilgangen
  (`hentDesignTilgang`) allerede brukte, nå også for kjernen i auth.
  Deaktivert eller slettet → sesjonen logges ut med én gang (`loggUt`), ikke
  ved neste tilfeldige feil. Nedgradert eller forfremmet, MENS FORTSATT
  AKTIV → sesjonens rolle selvhelbreder til den nye med én gang, uten at
  brukeren må logge ut og inn igjen (samme selvhelbrede-prinsipp virker
  begge veier: en degradering slår gjennom like raskt som en forfremmelse).
  Kalt fra BÅDE `kreverInnlogget` og `kreverRolle` (som `kreverAdmin`,
  `kreverAnsattEllerHoyere`, `kreverMoteRedigering` og `kreverSondagsskole`
  alle bygger på) — én rettelse dekker alle rutene som bruker dem.

**Testet**
- 10 nye sjekker i `npm run test-tilgang` (selve `revaliderBruker`: aktiv,
  nedgradert-men-fortsatt-aktiv, deaktivert, reaktivert, slettet, ingen
  bruker i sesjonen, og en aktiv bruker i EN ANNEN tenant).
- 11 nye i `npm run test-sikkerhet`, mot de EKTE HTTP-rutene
  (`adminUsers.js` sine deaktiver/lagre/slett) med tre uavhengige kontoer:
  A (deaktivert — økten mister tilgang, ny innlogging avvises også), B
  (nedgradert MENS FORTSATT AKTIV — økten mister admin-tilgang øyeblikkelig
  men er fortsatt innlogget som medlem, uten noen ny innlogging i det hele
  tatt), C (slettet — økten mister tilgang for godt).
- **6 bevisste sabotasjer, alle fanget** — deriblant én som avdekket at et
  glemt tilfelle (revalidering kalt FØR rollesjekken flyttet til ETTER)
  ville sluppet en nedgradert bruker gjennom på akkurat den ene forespørselen.
- Gjensondert i en ekte nettleser: logget inn som et vanlig medlem, deretter
  deaktivert kontoen direkte i databasen UTEN å røre nettleserfanen —
  fanen ble sendt til innlogging på selve siden den allerede stod på, uten
  omlasting fra brukeren og uten å vente på at kaken skulle utløpe.

**Å vite**
- Ett ekstra databaseoppslag per innlogget forespørsel, på primærnøkkel —
  samme kostnadsklasse som de andre oppslagene `lastVarsler` allerede gjør
  på hver eneste innloggede side (varsler, chat, designtilgang). Ingen
  merkbar ytelseskostnad ved realistisk datamengde (se ytelsesmålingen i
  `CLAUDE.md`).
- To av fire funn fra sikkerhetsgjennomgangen 21. sept er nå rettet
  (egendomene i 1.43.1, denne i 1.43.2). To står igjen: kalenderimport uten
  grenser, og SMTP-testen som portskanner. Tas fortløpende.

## 1.43.1 – 23. september 2026

**Sikkerhetsfiks: en organisasjon kunne registrere installasjonens eget
vertsnavn som «sitt» egendomene, og ta ned tilgangen for ALLE andre
organisasjoner på delingen.** Ingen migrering.

**Bakgrunn** (funnet ved en bevisst sikkerhetsgjennomgang, ikke rapportert av
noen kunde): Innstillinger → URL/domene lot en tenant-admin skrive inn et
hvilket som helst «eget domene», uten noen som helst validering. Siden
egendomene-oppslaget i `server.js` slår hele tenant-ruteren rett på et
vertsnavn som matcher (se «Arkitektur: multi-tenant» over), kunne en
organisasjons admin registrere installasjonens EGET vertsnavn (bekreftet med
`127.0.0.1` i test, ville vært det ekte produksjonsdomenet i drift). Fra det
øyeblikket: master-panelet ble utilgjengelig, og enhver ANNEN organisasjons
allerede innloggede admin ble kastet ut av sin egen side og kunne ikke logge
inn igjen selv med riktig passord, fordi navnet nå gikk til feil
organisasjons ruter. Bevist med en sonde mot en scratch-server, ikke bare
lest ut av koden.

**Rettet**
- Egendomene valideres og normaliseres nå (`src/repos/tenants.js#
  normaliserEgendomene`): ekte hostname-format, ingen IP-adresser (v4/v6),
  ingen `localhost` eller RFC 2606-reserverte suffikser (`.local`,
  `.localhost`, `.test`, `.invalid`, `.example`), og — selve hendelsen over —
  **aldri forespørselens egen Host** (`req.hostname`, pluss `BASE_URL` sin
  vert hvis den er satt). Vernet ligger i `settCustomDomain` selv, ikke bare
  i ruten, slik at ingen fremtidig kallsted kan omgå det ved et uhell.
- Feilmeldingen var tidligere hardkodet norsk uansett språkvalg; oversatt nå
  (tre nye tekster, alle åtte språk).

**Testet**
- 24 nye sjekker i `npm run test-tilgang` (selve valideringsfunksjonen, og
  at `settCustomDomain` faktisk nekter å skrive et ugyldig forsøk).
- 7 nye i `npm run test-sikkerhet`, deriblant én mot et VANLIG
  (ikke-IP-)domenenavn likt forespørselens egen Host — testet med en rå
  `http.request` og en forfalsket `Host`-header, siden `fetch()` nekter å
  sette den headeren selv. Denne testen avdekket underveis en feil i TESTEN
  selv (gjenbrukte en CSRF-token fra feil sesjon — `cookie-session` skriver
  en ny signert kake hver gang sesjonen endres), rettet før den ble tatt i
  bruk.
- **7 bevisste sabotasjer, alle fanget** — inkludert å fjerne selve
  `req.hostname`-vernet fra ruten: IP-sjekken alene reddet testen mot
  `127.0.0.1`, men den nye HTTP-testen med et vanlig domenenavn fanget det
  likevel.
- Gjensonderte det opprinnelige funnet mot fikset kode: forsøket lagres nå
  som `null`, og den andre organisasjonens administrator er upåvirket
  (fortsatt innlogget, kan logge inn på nytt med riktig passord).

**Å vite**
- Dette hindrer at en tenant kan ta et vertsnavn den ikke har noe med å
  gjøre — det er IKKE en DNS-eierskapsverifisering. En organisasjon kan
  fortsatt skrive inn et ekte tredjepartsdomene den ikke selv rår over;
  det får ingen effekt før DNS for det domenet faktisk peker hit, og den
  gamle unike-begrensningen i databasen hindrer to organisasjoner i å
  registrere nøyaktig samme streng. Ekte DNS-verifisering (TXT/CNAME) er en
  egen, større funksjon som ikke er bygget.
- Tre andre funn fra samme gjennomgang står fortsatt åpne: sesjoner
  revalideres ikke mot databasen (deaktivert/nedgradert/slettet bruker
  beholder tilgang i opptil 30 dager), kalenderimporten henter en hvilken
  som helst adresse uten grenser, og SMTP-testen kan brukes som en enkel
  portskanner. Tas fortløpende.

## 1.43.0 – 22. september 2026

**Matplanlegging: kjøkkentjeneste som bemanningsrolle.** Migrering 049.

Bakgrunn: menigheter som serverer kaffe eller mat i forbindelse med møtene
hadde ingen plass i appen for det — kjøkkenteamet fikk vite at de hadde
vakt, men ikke hva som skulle serveres, hvor mange de skulle regne med,
eller hva som skulle gjøres.

**Nytt**
- **Kjøkkenrolle.** Enhver bemanningsrolle kan merkes som en «matrolle»
  under Innstillinger → Roller — uavhengig av om den også hører til
  søndagsskolen. Uendret bemanningsflyt ellers: rollen vises og tildeles
  som alle andre.
- **Gjenbrukbar oppgaveliste** under Innstillinger → Oppsett. Listen
  kopieres inn i hvert nye møte — både opprettet manuelt og godtatt fra en
  kalenderimport — og blir deretter møtets EGEN kopi: å redigere eller
  slette en linje i malen rører aldri møter som allerede har kopiert den,
  og omvendt.
- **Mat-boks på møtesiden**: meny (fritekst), forventet antall, og
  sjekklisten med avkryssing. Forventet antall foreslås automatisk ut fra
  snittet av besøkstall for de siste møtene med SAMME TITTEL — «Familie-
  gudstjeneste» blander seg ikke med en vanlig søndag — og forslaget kan
  overstyres. Et tomt felt viser forslaget igjen i stedet for å lagre 0.
- **Synlig kun for admin/ansatt og de som er tildelt en matrolle på
  nettopp DET møtet** — usynlig for resten av teamet, samme tanke som
  designbestillinger. Tilgangen er én ren funksjon
  (`src/repos/mat.js#hvemHarTilgang`), brukt av både ruten og malen, slik
  at de aldri kan komme i utakt.
- Nitten nye tekster, oversatt til alle åtte språk (1013 nøkler per
  språk).

**Testet**
- 32 nye sjekker i `npm run test-tilgang`, 18 nye i `npm run
  test-sikkerhet` — synlighet (inkl. admin uten tildeling, medlem tildelt
  en ANNEN rolle), mal-kopiering og at den er løsrevet fra malen etterpå,
  tenant-isolasjon, CSRF, og at den ekte HTTP-ruten for nytt møte faktisk
  kopierer malen (ikke bare repofunksjonen i isolasjon).
- **11 bevisste sabotasjer, alle fanget** — deriblant én som avdekket en
  reell feil før den nådde brukeren (se under) og én som avdekket et hull
  i testene selv (`endreMal` med tom tekst hadde ingen test — lagt til).
- Full flyt gjennomgått i nettleseren: kjøkkenrolle tildelt, meny og
  antall lagret, oppgave krysset av/lagt til/fjernet, mal redigert på
  Oppsett-siden uten at allerede opprettede møter endret seg, en helt
  vanlig «Bruker»-konto ser ingenting av dette.

**Feil funnet og rettet før dette ble sluppet**
- **`SUM()` fra MySQL er en STRENG i mysql2, ikke et tall.** Forslaget for
  forventet antall summerte tre besøkstall (60, 80, 70) som `«0» + «70» +
  «80» + «60»` og delte strengen «0708060» på 3, og viste **236020** i
  nettleseren. Fanget ved faktisk testing i nettleseren, ikke ved
  kodelesing — tallet så åpenbart feil ut, men ville aldri vist seg i en
  isolert enhetstest som bare sjekket at spørringen kjørte. Rettet med
  `Number(r.sum)`, og lagt inn som egen regresjonstest (bekreftet fanget
  ved sabotasje).
- **Meny og forventet antall lå i ÉTT skjema, men posted opprinnelig kun
  til menyens rute** — antallet ble aldri lagret. Fanget ved å faktisk
  fylle ut og lagre skjemaet i nettleseren; en isolert test av hver
  repofunksjon for seg hadde ikke fanget dette, siden begge funksjonene i
  seg selv virket. Slått sammen til én rute, `/mat/detaljer`.

**Å vite**
- «Forslag» er en lesehjelp, aldri lagret data — endres besøkstallene i
  ettertid, endrer forslaget seg automatisk.
- Kalenderimport (`kalenderRepo.godta`) kopierer også malen inn, og
  returnerer nå møte-id-en den opprettet (gjorde det ikke før).

## 1.42.1 – 21. september 2026

**Full test av hele appen: mye tekst var fortsatt bare norsk, pakkene er
oppdatert, og oversettelsene har fått en automatisk test.** Ingen migrering.

**Rettet**
- **37 maler skrev fortsatt norsk til brukere som hadde valgt et annet språk.**
  1.40.1 sa at «alle tre kategoriene er nå null». Det stemte ikke, og her er
  hva som manglet: innstillingssidene for SMTP, SSO, adresse og domene,
  merkevare, maler, sanger, roller, personer, kalender og eksport; kontosidene
  (passord, tofaktor, reservekoder); invitasjonen; «Mine datoer»; valg av
  organisasjon; master-admin; innloggingsknappene; og deler av møteredigering,
  live-visning og program. Søkene mine i forrige runde lette etter tekst
  mellom tagger og i attributter, men ikke etter setninger som er satt sammen
  av flere biter (tekst rundt en `<strong>` eller en lenke) og ikke inne i
  `<script>`. **157 nye tekster**, på alle åtte språk (994 nøkler per språk).
- **Tekst som skrives ut av JavaScript i nettleseren var norsk:** «Slett 2
  valgte» og bekreftelsen i massesletting, godta/avvis forslag i kalenderen,
  «Kopiert!», lagring og feilmeldinger i live-visningen, dra-og-slipp-feil og
  personsøk i møteredigeringen. **Offline-siden og standardvarselet i service
  workeren** følger nå nettleserens språk (norsk hvis språket ikke finnes).
- **Mobil:** knappene på en invitert person i personlista rant ut av kortet på
  375 px. De brytes, krymper og strekker seg nå.
- **Pakker med kjente sårbarheter er oppdatert** (`npm audit fix`, deretter
  0 sårbarheter): multer 2.2.0 → 2.4.0, nodemailer 9.0.5 → 9.1.1, express
  4.22.2 → 4.22.3, body-parser 1.20.6 → 1.20.8, qs 6.15.3 → 6.16.0. multer
  2.4 trenger ikke lenger fem hjelpepakker. `package.json` er uendret; det er
  låsefilen som flytter seg, så kjør `npm install` (ikke `npm update`).

**Nytt**
- **`npm run test-oversettelser`** — 41 sjekker, under et sekund, uten database
  og uten server. Alle språk har samme nøkler og plassholdere som norsk, ingen
  tom verdi, hver `t('…')` i maler og kode finnes, `confirm(…)`-tekster har
  ingen rette apostrofer, og verken malene eller klient-JS har bokstavelig
  norsk tekst. Den er med i `npm test`. Verifisert med 17 bevisste sabotasjer
  (alle fanget) og tre kontroller som ikke skal feile: norske konsollmeldinger,
  id-er og klassenavn med norske ord, og de bevisste unntakene.

**Testet**
- `npm test`: 41 + 167 + 176 + 301 = **685 sjekker, alle grønne** (Node 20).
- Hele appen gjennomgått som sju roller på sju språk: 426 forespørsler, ingen
  feillinjer i serverloggen, ingen rå nøkkeltekst, riktig `<html lang>`.
- I nettleseren: personsiden på 375 px på engelsk, og massesletting på både
  norsk og engelsk (knapper, tellere og bekreftelse med riktig tall).

**Å vite**
- Testen for bokstavelig tekst er en heuristikk. Den fanger en norsk setning
  limt rett inn, ikke alt tenkelig. Det som med rette står uoversatt (Admin,
  Client ID, eksempeladresser, produktnavn) står i `UNNTAK` øverst i
  `scripts/test-oversettelser.js`.
- Løkkevariabelen i en mal må ikke hete `t`: den skygger oversetteren, og
  første `t('…')` inne i løkka kaster. Rettet i `velgTenant.ejs` mens malen ble
  oversatt.
- **Ikke gjort:** varsler i klokka og push lagres på norsk når de opprettes
  (`src/varsling.js`) og følger ikke mottakerens språk. Rene tekstsvar
  (403/404 fra enkelte ruter) er norske. Nettleserens egne
  valideringsmeldinger følger nettleseren, ikke appen. Språkene utenom norsk og
  engelsk er ikke lest av morsmålsbrukere (se `MANGLER.md`).

## 1.42.0 – 20. september 2026

**Enklere å bestille design: snarvei på forsiden, bevisst valg av type og en
huskeliste.** Ingen migrering.

Bakgrunn: en gjennomgang av bestillingen som en vanlig bruker viste tre
svakheter. På telefon lå «Design» bak «Mer», altså fem trykk fra forsiden til
en ferdig bestilling. Typen sto forhåndsvalgt til «Plakat», så den som bare
skrev en tittel fikk «Plakat» også når det var en video. Og skjemaet sa ikke
hva designeren trenger å vite.

**Nytt**
- **Design-kort øverst på forsiden** for dem som kan bestille eller er
  designer. Bestilleren har «Bestill design» ett trykk unna (var tre via «Mer»
  på telefon) og ser status på sine egne bestillinger: **Venter, Jobbes med,
  Forsinket** og **Nylig levert** (siste to uker). Designeren ser de samme
  tallene for hele organisasjonen som **Nye, Jobbes med, Forsinket** og
  **Nylig levert**, og har ingen bestillingsknapp. Brikkene lenker til listen.
  Uten avkryssing ser man ikke kortet, uansett tilgangsnivå.
- **Typen må velges.** Ingen er forhåndsvalgt, og nettleseren stopper
  innsendingen til én er valgt. Å redigere en eksisterende bestilling beholder
  typen den har. Serveren tåler fortsatt en innsending uten type (den blir
  «annet»), for tilfellet at nettleseren omgås.
- **Huskeliste under beskrivelsen:** hva det gjelder, når og hvor det skal
  brukes, og størrelse eller format. Den står som vanlig tekst og ikke som
  plassholder, siden en plassholder forsvinner idet man begynner å skrive.
- Åtte nye tekster, oversatt til alle åtte språk (837 nøkler per språk).

**Å vite**
- Etikettene på brikkene er ord med tall bak («Nye 2»), ikke setninger («2
  nye»): en setning med tall må bøyes etter tallet, og det er ulikt på polsk og
  ukrainsk.
- «Nylig levert» teller siste 14 dager. En teller for alt som noen gang er
  levert blir et stadig større tall uten mening.
- «Forsinket» er en åpen bestilling med frist før i dag, der fristen er den
  bestilleren oppga eller ellers møtets dato. Frist i dag er ikke forsinket.

**Testet**
- **644 sjekker:** 167 musikkteori, 176 datalag (var 165) og 301 over HTTP (var
  286). Tallene på kortet er testet mot kjent tilstand: synlighet, organisasjons-
  grense, fristgrensen, møtets dato, 14-dagersgrensen og at avbrutte aldri
  teller.
- **14 nye sabotasjer (38 totalt), alle fanget:** forhåndsvalgt type tilbake,
  påkrevd fjernet, huskeliste fjernet, synlighet og organisasjonsfilter fjernet
  fra tallene, fristgrensen, møtets dato, 14-dagersgrensen, kortet vist for alle,
  bestiller og designer med byttede ord, og bestillingsknappen fjernet. To av
  forventningene mine i datalagstestene var feil ved første kjøring (jeg hadde
  telt feil), ikke koden, og ble rettet etter at jeg hadde vist hvorfor.
- Sett i nettleser: norsk, ukrainsk og tysk. Ingen tekst sprenger layouten på
  375 px, tallene stemmer med bestillingene, og innsending uten valgt type stoppes
  med nettleserens egen melding ved typevalgene.

**Kjent begrensning**
- Meldingen som stopper en innsending uten type kommer fra nettleseren og står
  på nettleserens språk, ikke appens.

## 1.41.1 – 20. september 2026

**Full test av designbestillinger. Tre ting funnet og rettet.** Ingen migrering.

**Rettet**
- **En rå «Du har ikke tilgang»-side når du HAR lov, men bestillingen har
  skiftet status.** Et dobbeltklikk på «Be om endring», eller en designer som
  var tregere enn en annen på «Ta oppdraget», endte på en tekstside som fikk en
  vellykket handling til å se ut som en feil. Nå sendes du tilbake til
  bestillingen med «Bestillingen ble endret av noen andre i mellomtiden».
  Feil rolle er fortsatt 403. Gjelder start, avbryt, åpne igjen, be om endring,
  rediger, legg ved filer, lever og fjern fil. Fanget først da jeg lot to
  designere trykke samtidig over HTTP.
- **Skjermlesere leste alt som norsk.** 46 eldre maler hadde `lang="no"`
  hardkodet, også når siden var på tysk, engelsk eller ukrainsk. Det følger nå
  brukerens språk. Gjelder hele appen, ikke bare design.
- **Filvelgeren var 22 px høy** på telefon, for liten å treffe med tommelen.
  Knappen inni har nå en ordentlig trykkflate.

**Kontrollert uten funn**
- **Migreringene:** alle 48 kjørt mot en tom database gir et skjema som er
  identisk med det som har vokst gradvis (45 tabeller, 352 kolonner, 136
  indekser, 96 fremmednøkler). 048 tåler å kjøres om igjen, og ingen
  fremmednøkkel er RESTRICT (som sperret sletting av organisasjoner i 047).
- **Ytelse med 5 000 bestillinger** (ti ganger en menighet): listen på 9–15 ms,
  én bestilling på 1 ms, alle spørringer bruker indeks.
- **Kappløp:** 24 forsøk der designeren leverer i det bestilleren avbryter, med
  varierende forsinkelse. Begge utfall forekom (21 og 3) og tilstand, filer og
  hendelser stemte overens hver gang. To samtidige «Ta oppdraget» ga én
  hendelse og ett varsel.
- **Store filer:** 45 MB opp og ned på 0,1 s, minnebruk +10–16 MB (filen går til
  disk, ikke minne), 55 MB avvises med forklaring, ingen midlertidige filer
  blir liggende.
- **Oversettelser:** 829 nøkler × 8 språk, plassholdere og `confirm()`-tekster
  i orden, alle 781 nøkler i bruk er definert, null hardkodet tekst i de nye
  malene.
- **Nettleser, hver rolle og hvert språk på 375 px** (tysk, ukrainsk, polsk,
  engelsk, norsk): ingen vannrett rulling, ingenting utenfor skjermen, ingen
  rå oversettelsesnøkler, ingen ødelagte bilder. Admin uten avkryssing og et
  vanlig medlem får 403 overalt, også på filer. Konsollen har bare de feilene
  jeg selv utløste med vilje.
- **Tre raske klikk på «Send bestilling» ga én bestilling.** Tom tittel og
  forbudt filtype gir forklarende meldinger uten å miste bestillingen.

**Testet**
- **618 sjekker:** 167 musikkteori, 165 datalag og 286 over HTTP (var 266).
- Fire nye sabotasjer (24 totalt), alle fanget: avvisningen alltid 403, aldri
  403, filsletting alltid 403, og en eldre mal tilbake til `lang="no"`.

**Kjente svakheter**
- Skjemaet husker ikke det du skrev hvis tittelen mangler. Nettleseren stopper
  en tom tittel, så det gjelder bare en tittel av mellomrom.
- Meldingen om en avvist filtype sier ikke hvilken fil det gjaldt.

## 1.41.0 – 20. september 2026

**Designbestillinger: bestill grafikk i appen i stedet for i Planner.**
Migrering **048** — kjør `npm run migrate`.

**Nytt**
- **Bestille design.** Utvalgte personer sender inn en bestilling (plakat,
  sosiale medier, lysbilde/skjerm, program/trykksak, video eller annet) med
  tittel, beskrivelse, valgfri frist og valgfrie referansefiler (logo, tekst,
  skisse). Designeren får varsel med en gang.
- **Levere.** Designeren trykker «Ta oppdraget», og leverer så de ferdige
  filene og/eller en melding. Bestilleren får varsel. En glemt fil kan legges
  til etter levering uten å åpne bestillingen på nytt. Er noe feil, trykker
  bestilleren «Be om endring» (med en beskrivelse av hva), og bestillingen åpnes
  igjen. Bestillinger kan også avbrytes og åpnes på nytt.
- **Koblet til møtene.** En bestilling kan knyttes til et møte, og møtets dato
  blir da fristen med mindre bestilleren oppgir en annen. Møtesiden har et
  «Design til dette møtet»-kort med en «Bestill design»-knapp som har møtet
  ferdig valgt.
- **To avkryssinger på personen** (Innstillinger → Personer): «Kan bestille
  design» og «Designer (leverer bestillinger)». De er uavhengige av
  tilgangsnivå — en vanlig bruker kan være designer, og en admin får ikke design
  uten å krysse av. Endres avkryssingen, virker det med én gang, ikke først ved
  neste innlogging.
- **Menypunkt «Design»** for dem som har tilgang, med et tall på uåpnede
  bestillinger for designerne. På telefon ligger det under «Mer».
- **Samtale per bestilling** med hendelser («startet arbeidet», «leverte»), og
  varsler som slås sammen så en livlig tråd ikke fyller bjella.
- Oversatt til alle åtte språk (100 nye tekster).

**Personvern, valgt sammen med deg**
- Bare bestilleren og designerne ser en bestilling og filene på den. En admin
  som ikke selv er merket som designer ser den ikke. Filene vises heller ikke
  på møtesiden for andre.
- Bestillinger er **bevisst ikke med i dataeksporten**, som er kun for admin.

**Filer**
- Tillatt: PNG, JPG, GIF, WEBP, PDF, SVG, PSD, AI, EPS, INDD, ZIP, PPTX, DOCX,
  XLSX, KEY, MP4, MOV. Alt annet (`.html`, `.js`, `.exe` …) nektes.
- Maks **50 MB per fil** og ti filer om gangen (`DESIGN_MAKS_MB` i `.env`).
  **nginx må tillate det** — se `client_max_body_size` i DEPLOY.md.
- Bare bilder og PDF vises i nettleseren. Alt annet, også SVG som kan bære
  skript, lastes ned og får en sandkasse. Innholdet i bilder og PDF sjekkes mot
  filendelsen.
- Filene ligger utenfor `public/` og leveres bare gjennom en rute som sjekker
  tilgangen til bestillingen.

**Rettet (funnet under arbeidet)**
- **Norske tegn i filnavn ble ødelagt ved opplasting.** «Høstfest.png» ble
  lagret som «HÃ¸stfest.png». Feilen fantes også i den *eksisterende*
  opplastingen av noter, øvingsspor og chatfiler (bekreftet). Årsak: multer leste
  filnavn som latin1. Rettet med `defParamCharset: 'utf8'`. Testene mine brukte
  bare ASCII-navn og så det ikke; jeg fant det da jeg lastet opp en fil i
  nettleseren. **Filer som allerede er lastet opp beholder det ødelagte
  visningsnavnet** — filene virker, det er bare navnet.
- **En avbrutt opplasting ga 500-feil** (for stor fil, for mange filer): multer
  sletter filene den hadde skrevet, men lar `req.files` peke på dem. Fanget av
  testene før det nådde deg.
- `npm run sjekk-vedlegg` kjente bare noter og øvingsspor, så chatfiler og
  designfiler ble meldt som «filer uten rad». Den dekker nå alle tre, og bruker
  samme lagringsmappe som appen (den ignorerte tidligere `UPLOADS_MAPPE`).
- Lange norske titler («konfirmantpåmelding») ble brukket midt i ordet på
  telefon. Funnet ved visuell kontroll.

**Testet**
- **598 sjekker, opp fra 351:** 167 musikkteori, 165 datalag (var 70) og 266
  over HTTP (var 114).
- **Hver beskyttelse er bevist ved å fjerne den:** 20 sabotasjer (synlighet,
  organisasjonsfilter, statusvilkår og kappløp, rettighetsmatrisen, CSRF,
  signatursjekk, SVG-sandkasse, diskopprydding, m.fl.). Alle ble fanget. To sto
  først igjennom: ett ekte hull i en test (en regel som ikke ble testet for seg
  selv), og en rettelse som var dobbelt sikret slik at én alene ikke kunne
  bevises — begge er lukket.
- Hele flyten kjørt i en ekte nettleser med ekte filopplasting, på desktop og
  375 px.

**Ikke testet**
- Store filer (opptil 50 MB) gjennom nginx og aaPanel.
- Push-varsler og e-post for de nye varslene. De bruker samme vei som de
  øvrige varslene (bekreftet i drift), men er ikke testet spesielt.
- Ekte mobil, og tunge opplastinger over treg linje.
- Notifikasjonsteksten lagres på norsk, som alle andre varsler i appen.

## 1.40.1 – 6. september 2026

**Full UI-, UX- og feiltest. Én ny kategori uoversatt tekst funnet.**
Ingen migrering.

**Rettet**
- **23 bekreftelsesdialoger og ledetekster i ATTRIBUTTER var uoversatt.**
  «Slette denne rollen? Den fjernes også fra alle møter …», «Deaktivere denne
  personen?», og alle plassholderne av typen «F.eks. Lyd». Dette er tredje
  kategori uoversatt tekst jeg har funnet: først den med æøå mellom tagger
  (1.33), så den uten æøå (1.40), og nå den som ikke står mellom tagger i det
  hele tatt. De tre søkene mine lette hver for seg i feil form.
  **Alle tre kategoriene er nå null.**
- Oversettelsene som brukes i `confirm(...)` er skrevet **uten rette
  apostrofer** med vilje: `<%= %>` HTML-escaper, og en apostrof ville blitt
  dekodet tilbake av nettleseren og avsluttet JS-strengen midt i — knappen
  ville sluttet å virke uten noen feilmelding. Kontrollert i alle åtte språk.

**Kontrollert etter forrige runde**
- Masseerstatningen i 1.40 fant strengene i en skript-strippet kopi men
  erstattet i hele filen. Verifisert at **ingen** `t()` havnet inne i en
  `<script>`-blokk, og at de gjenbrukte nøklene (Tittel, Passord, Dato)
  oversettes riktig i alle sine nye sammenhenger.

**Testet uten funn**
- **Sju hovedflyter kjørt gjennom mot databasen:** opprett møte, legg til
  punkt, bemann, registrer besøkstall, legg til rolle, legg til
  besøkskategori, meld fravær.
- **Ugyldige inndata avvises:** fravær med sluttdato før startdato, rolle uten
  navn, besøkstall som er negativt eller tekst, POST uten CSRF. Ingen av dem
  skrev noe til databasen.
- **Sletting av en rolle i bruk** fjerner tildelingene — det er tilsiktet, og
  brukeren advares om nettopp det før det skjer.
- Bekreftelsesdialogen utløses og oversettes: verifisert på norsk og tysk.
- 28 sider på 375px: ingen vannrett rulling, ingen trykkflate under 40px,
  ingen paneler utenfor skjermen, ingen ressurser som feiler.
- 729 språknøkler i full paritet.

## 1.40.0 – 6. september 2026

**Trykk på navnet, ikke på knappen — og 74 knapper som aldri ble oversatt.**
Ingen migrering.

**Endret**
- **Titlene i listene er nå lenker.** Å trykke på navnet på det man vil åpne
  er det folk prøver først; «Rediger»-knappen ved siden av var et ekstra ledd
  for noe man gjør hver eneste gang. Gjelder møtene under Planlegg (rett til
  redigering), personer, roller, sanger og maler.
  Knappene står fortsatt der — den som leter etter dem finner dem.
- **Kun tittelen er lenke, ikke hele raden.** Radene inneholder
  avkryssingsbokser og slette-knapper, og en lenke rundt hele raden ville
  stjålet trykkene deres. Verifisert at boksen og knappene fortsatt virker.

**Rettet**
- **74 knapper og ledetekster var aldri oversatt.** «Rediger», «Slett»,
  «Lagre», «Last ned», «Notat (valgfritt)» og 35 andre sto hardkodet på norsk
  i 19 maler. De slapp gjennom fordi søket mitt etter norsk tekst lette etter
  **æ, ø og å** — og ingen av disse ordene har dem. Påstanden min om at «alt
  er oversatt» i 1.33 var altså ikke helt sann; nå er den det, kontrollert med
  et søk som ikke er avhengig av spesialtegn.
- De universelle knappene har fått **felles**-nøkler (`felles.rediger`,
  `felles.slett`, `felles.lagre` …) i stedet for en ny nøkkel per side, slik
  at «Slett» ikke finnes i ni varianter neste gang.

**Testet**
- Bekreftet på engelsk at knappene faktisk bytter: Edit, Delete, Save details,
  Save staffing, Add item, Send invitation, Phone (optional).
- Alle titler-lenker er ≥44px høye, ingen vannrett rulling på noen av de seks
  listesidene.
- 710 språknøkler i full paritet.

## 1.39.1 – 6. september 2026

**Full UI- og UX-gjennomgang: tre reelle feil, alle tre i ting jeg selv laget
de siste dagene.** Ingen migrering.

**Rettet**
- **Verktøy-panelet stakk 83 piksler utenfor skjermen på mobil**, og siden
  rullet vannrett når det åpnes. Jeg avfeide dette i forrige runde med at
  «skjermbildet så greit ut» — det var feil, og målingen viser det: 426px
  panel i en 375px skjerm. Årsaken var min egen CSS: `min-width: max-content`
  på panelet, og **min-width vinner over max-width**. Det holdt derfor ikke å
  sette `max-width: 100%` — `min-width` må nullstilles, ellers gjør max-width
  ingenting.
- **Samme panel stakk utenfor HØYRE kant på skrivebord.** Det er forankret med
  `left: 0`, men står i en høyrejustert topplinje — så det la seg 426px utover
  fra en knapp som allerede var helt til høyre. Nedtrekk i topplinjer åpner nå
  mot venstre.
- **Besøkstallene lå for høyt på møtesiden.** De havnet rett under
  overskriften, over bemanning og kjøreplan. Men besøkstall handler om hva som
  SKJEDDE, mens bemanning og kjøreplan handler om hva som skal skje. Siden
  leser nå: bemanning → kjøreplan → besøkstall → notater → chat.
- **«1 møter med tall»** — flertall på et enkelttall, i oversikten. Feil på
  norsk og engelsk. Egen entallsform nå.

**Gjennomgått uten funn**
- 29 sider målt på 375px: ingen vannrett rulling, ingen for brede elementer
  utenom tabellene som ruller i sin egen boks, ingen skjemafelt uten ledetekst,
  ingen tomme lenker.
- Ingen JavaScript-feil på noen side. De 404-ene som sto igjen var testdata i
  utviklingsbasen — en ødelagt logo-URL og to foreldreløse vedleggsrader. Begge
  ryddet, så sveipene er nå helt rene.
- Alle trykkflater ≥40px med berøringsemulering på, inkludert de elleve radene
  på innstillingssiden.
- Besøkstall registrert gjennom selve grensesnittet, ikke via curl: 71 voksne
  og 19 barn → kvittering, merkelappen viser 90, oversikten viser «1 møte med
  tall · snitt 90 · totalt 90».

## 1.39.0 – 6. september 2026

**To ting flyttet, etter å ha gått gjennom appen som hver enkelt rolle.**
Ingen migrering.

**Endret**
- **Kalenderabonnementet lå øverst på forsiden, hver eneste gang.** Det er en
  ENGANGSJOBB, men tok 235 piksler på toppen og dyttet «Dine kommende møter»
  — det man faktisk kom for — ned til 575 piksler på en telefon, altså under
  folden. Nå ligger det nederst og sammenlagt: møtene starter på **316 px** i
  stedet, godt innenfor første skjerm. Den som har abonnert ser det aldri
  igjen; den som ikke har det finner det fortsatt.
- **Bemanningen på møtesiden lå nederst**, under kjøreplan, notater og chat —
  nesten 1800 piksler ned. «Hvem andre er på med meg?» er et av de vanligste
  spørsmålene en frivillig har, og lista er kort og lett å skumme.
  Den ligger nå rett etter «Din oppgave», på **694 px**. Kjøreplanen er
  lengre og mer detaljert, og tåler å komme etter.

**Gjennomgått uten å endre**
- Alle sider er nåbare fra menyen. Etter at eksportsiden ble funnet i 1.38 er
  det ingen igjen — de tre som ikke lenkes til er nedlastings- og
  API-endepunkter, som de skal være.
- Planleggersiden er allerede riktig ordnet: skjemaet for nytt møte er
  sammenlagt, møtelista rett under.
- «Mine datoer» har skjemaet over lista, men der er det riktig — man går til
  den siden nettopp for å melde fravær.
- En frivillig sitt «Mer»-ark har tre punkter: Notestativ, Min konto,
  Varsler. En musiker når akkordarkene på to trykk.
- Søndagsskole-punktet vises for søndagsskolelederen først når menigheten
  faktisk HAR en søndagsskolerolle — bekreftet ved å legge til en og se det
  dukke opp. Uten den regelen ville punktet stått tomt hos alle andre.

## 1.38.1 – 6. september 2026

**Verifisert at innstillingene følger tilgangsnivåene.** Ingen migrering.

**Testet**
- Filteret som skjuler innstillingssider er **kosmetikk** — det bestemmer bare
  hvilke lenker som tegnes. Går det og de faktiske vaktholdene fra hverandre,
  får man enten en lenke som fører til en avvisning, eller verre: en side som
  er skjult men fortsatt åpen for den som skriver adressen. **Begge retninger
  sjekkes nå automatisk**, for ansatt, møteleder, medlem og søndagsskoleleder:
  alt som vises må være åpent, og ingenting åpent uten å vises.
- 16 nye sjekker (98 → 114). Verifisert med to sabotasjer: å åpne SMTP-siden
  for ansatte uten å endre lista, og å vise SSO i lista uten å åpne siden —
  begge ble fanget, hver av dem av den retningen den brøt.
- Testorganisasjonen får nå også kontoer med rollene **ansatt** og
  **møteleder**. Uten dem kunne ingen test oppdage at en side lekket til feil
  nivå, siden bare admin og medlem fantes.

**Kontrollert manuelt i tillegg**
- Målt rolle for rolle over HTTP: admin når alle 11 sidene, ansatt 6,
  møteleder kun besøkstall, mens medlem og søndagsskoleleder ikke når noen.
  Lista de ser stemmer eksakt med det i alle fem tilfellene.
- Avviste sider svarer **403** — ikke en stille tom side eller en
  viderekobling som kunne skjult problemet. Menypunktet «Innstillinger» vises
  ikke i det hele tatt for dem som ikke har noe der.

## 1.38.0 – 6. september 2026

**«Mer» gikk fra fjorten lenker til seks.** Ingen migrering.

**Nytt**
- **Innstillingene har fått sin egen side.** På mobil lå alle ti
  innstillingssidene inne i «Mer»-arket, side om side med matrisen og
  sangbiblioteket — fjorten lenker uten forklaring i et lite ark. Nå er det
  én «Innstillinger»-lenke som åpner en side med **én setning om hva hver
  side er til**. Det er hele grunnen til at siden finnes framfor enda en meny:
  en fersk admin vet ikke forskjellen på «Oppsett» og «Merkevare» av navnet
  alene.
- Skrivebordsmenyen beholder nedtrekket — det er raskt for den som vet hvor
  hen skal — men har fått «Alle innstillinger» nederst som vei til siden.

**Rettet**
- **Eksportsiden var ikke nåbar.** `/admin-eksport` hadde ingen lenke fra noe
  sted i appen; den fungerte, men man måtte skrive adressen manuelt for å
  finne den. Hele CSV-eksporten har altså vært usynlig. Den står nå i lista.
  En egen test hindrer at en side kan bli borte på samme måte igjen.

**Endret**
- **Lista over innstillingssider bor nå ett sted** (`src/innstillinger.js`) og
  deles av menyen og den nye siden. Den lå tidligere kun i `nav.ejs`; to
  kopier ville før eller siden betydd at en ny side dukket opp ett sted og
  ikke det andre. **Legger du til en innstillingsside, legg den til der.**

**Testet**
- Åtte nye sjekker (62 → 70), verifisert ved å sabotere tilgangsfiltreringen
  (så en vanlig bruker fikk se admin-sidene) og ved å fjerne eksportsiden fra
  lista igjen — begge ble fanget.
- Rollefiltreringen målt: admin ser 11 sider, ansatt 6, møteleder 1, mens en
  vanlig bruker og en søndagsskoleleder ikke ser noen — og da vises heller
  ikke menypunktet.

## 1.37.0 – 6. september 2026

**Innstillingene er samlet ett sted, og en fersk organisasjon får en
sjekkliste.** Ingen migrering.

**Endret**
- **Alle innstillinger ligger nå under Innstillinger → Oppsett.** De lå
  spredt: visningsvalgene på egen side, søndagsskolens kolonnenavn nederst på
  søndagsskolesiden, og besøkskategoriene nederst på besøksrapporten. Det
  gjorde funksjonssidene til en blanding av «bruk dette» og «still inn dette»,
  og innstillingene vanskelige å finne fordi de lå der man tilfeldigvis hadde
  vært. Nå er funksjonssidene rene, med en lenke videre til Oppsett.
  Menyen ble ikke lengre: «Visning» er erstattet av «Oppsett», som rommer alt.
  **`/admin-visning` viderekobler**, så gamle bokmerker lander riktig.
- Tilgangen er uendret per seksjon: visningsvalgene styrer hva ALLE ser og er
  fortsatt admin-only, mens en ansatt kan navngi kolonner og kategorier.

**Nytt**
- **«Kom i gang»-sjekkliste for ferske organisasjoner.** En admin som nettopp
  har fått en tom installasjon vet ikke hva som må på plass. Lista viser
  roller og personer som påkrevd, og e-post, merkevare og kalender som
  valgfritt — med én setning om hvorfor hvert punkt er verdt det.
- **Den forsvinner av seg selv** når det påkrevde er gjort, og trenger derfor
  ingen «ikke vis igjen»-knapp. De valgfrie punktene holder den aldri i live:
  en menighet som ikke vil ha e-post skal ikke se lista for alltid.
- Statusen leses av dataene som allerede finnes — ingen egen tabell, og intet
  «ferdig»-flagg noen må huske å sette. Den kan dermed ikke komme i utakt.

**Testet**
- Sju nye sjekker (55 → 62), verifisert ved å sabotere begge de to reglene som
  faktisk betyr noe: at én person (den som satte opp) ikke teller som nok, og
  at valgfrie punkter ikke holder lista i live.
- Alle tre seksjonene på Oppsett lagrer verifisert fra den nye siden, og
  viderekoblingen fra den gamle adressen er sjekket.

## 1.36.0 – 6. september 2026

**Antall besøkende.** Krever migrering (046 og 047).

**Nytt**
- **Registrer antall besøkende på hvert møte**, i kategorier dere definerer
  selv — Voksne, Barn, Søndagsskole, Digitalt, hva dere nå teller. Kategoriene
  settes opp under **Innstillinger → Besøkstall**, og vises som felter på
  møtesiden. Alle organisasjoner får «Voksne» og «Barn» ferdig satt opp, så
  funksjonen virker uten oppsett.
- **Oversikt med snitt og total** på samme side, med valgfri periode og
  nedlasting som CSV (én kolonne per kategori, klar for regneark).
  Besøkstall er også med i den vanlige eksporten.
- Registrering krever **admin, ansatt eller møteleder** — tilgangen sjekkes i
  endepunktet, ikke bare ved at skjemaet skjules.

**To valg verdt å kjenne til**
- **Et tomt felt er ikke null.** Talte dere ikke den søndagen, la feltet stå
  tomt: da lagres ingen rad. Lagres 0 i stedet, ser en glemt telling ut som
  «ingen kom», og trekker snittet ned for hele året.
- **Kategorier arkiveres framfor å slettes** når de har tall på seg. Slutter
  dere å telle «Digitalt» etter tre år, skal ikke tre år med tall forsvinne
  med kategorien. Kategorier uten registrerte tall slettes helt.

**Rettet før utrulling**
- Første utkast satte `ON DELETE RESTRICT` på koblingen mellom tall og
  kategori, for å verne historikken. Den sperret også noe viktigere: å slette
  en **hel organisasjon**. Sletter man en tenant, cascader kategoriene bort
  mens tallene fortsatt peker på dem, og hele slettingen ble avvist — så
  master-admin kunne ikke fjerne en kunde som hadde registrert ett eneste
  besøkstall. Migrering 047 gjør den om til CASCADE; vernet av historikken
  ligger i koden, der det hører hjemme. **Fanget av testene, ikke av
  kodelesing.**

**Testet**
- Ni nye sjekker i tilgangstesten (46 → 55), verifisert ved å sabotere både
  organisasjonsisolasjonen og arkiveringen og se dem feile.
- Alle 47 migrasjoner kjørt mot en helt fersk database for å bekrefte at 047
  treffer riktig fremmednøkkel også ved førstegangs installasjon.
- Hele flyten kjørt gjennom: registrer, la et felt stå tomt, fyll det ut
  etterpå, tøm det igjen, se oversikten, last ned CSV.

## 1.35.2 – 5. september 2026

**UX- og UI-gjennomgang: fire reelle feil, tre av dem mine egne fra i går.**
Ingen migrering.

**Rettet**
- **«Min toneart» virket ikke i det frittstående Notestativet.** Da
  akkordark-tegningen ble trukket ut i `akkordark.js` i 1.35.0, tok den med seg
  en usynlig avhengighet til to sidevariabler, `TEKST` og `CSRF`. Møtets mal
  definerte dem, den nye siden ikke — så knappen enten uteble eller feilet
  stille på CSRF, uten at noe annet på siden så galt ut. Begge defineres nå før
  filen lastes, og hele flyten er kjørt gjennom: transponer, lagre, last på
  nytt, arket åpner i din toneart, capo-hintet stemmer, fjern igjen.
- **Lagringsruten svarte i feil form.** Den returnerte `{ok:true}` mens
  klienten leser `data.toneart` for å vite om knappen betyr «husk» eller
  «fjern». Lagringen gikk fint, men knappen så ut til å ikke gjøre noe.
- **Ordlyd om møter på en side uten møte.** Knappen sa «Bruk møtets toneart» og
  capo-hintet «Bandet spiller i …» i det frittstående Notestativet. Egne
  tekster nå, og en manglende fil sier «si fra til den som la inn sangen» i
  stedet for «den som satte opp møtet».
- **Verktøy-panelet var bredere enn skjermen.** `max-width: none` på smale
  skjermer ga 426px panel på en 375px telefon — vannrett rulling akkurat der
  jeg prøvde å spare plass.

**Tilgjengelighet**
- **`summary` manglet fokusmarkering i hele appen.** Den globale
  `:focus-visible`-regelen dekket `a`, `button`, `input` og `select`, men ikke
  `summary` — som brukes som KNAPP mange steder: bunnmenyens «Mer»,
  varselbjella, profilmenyen, sammenlagte kort og verktøy-nedtrekkene. En som
  navigerer med tastatur mistet altså markeringen nettopp på de elementene som
  åpner noe. `textarea` manglet også.
- **Seks skjemafelt uten ledetekst** fikk `aria-label`: de fem «kopier denne
  lenken»-boksene (feed, invitasjon, redirect-URI, delt adresse) og
  filopplastingen i møteredigeringen. En skjermleser leste dem som «tekstfelt,
  tomt».

**Kontrollert uten funn**
- Alle 60 interne lenker i appen svarer (ingen døde lenker).
- 27 sider målt på 375px: ingen vannrett rulling, ingen elementer bredere enn
  skjermen utenom tabellene som ruller i sin egen boks.
- Ingen JavaScript-feil på noen side. De 404-ene som står igjen er testdata i
  utviklingsbasen: en logo-URL som peker på en fil som ikke finnes, og to
  foreldreløse vedleggsrader. Den manglende logoen degraderer riktig — bildet
  skjules og standardprikken vises.
- Alle trykkflater ≥40px med berøringsemulering på.
- Kjernearbeidsflyten kjørt gjennom: opprett møte → legg til punkt → bemann →
  Notestativ → program → styring.

## 1.35.1 – 5. september 2026

**Lukk-knapp i Notestativet og live-visningen.** Ingen migrering.

**Nytt**
- **Et tydelig kryss øverst til høyre** i begge fullskjermsvisningene, og i det
  frittstående Notestativet. Begge er visninger man går INN i, og de trengte en
  åpenbar vei ut. «Til møtet» gjorde jobben, men lå på linje med alt annet — og
  etter at knappene havnet i et nedtrekk i 1.35.0 kostet det to trykk å komme
  seg ut. Krysset erstatter tekstlenken i stedet for å komme i tillegg:
  to knapper for samme handling er verre enn én tydelig.
  44×44, med `aria-label` for skjermlesere.

**Rettet**
- **Feilmeldingen for en manglende fil nevnte et møte** også i det
  frittstående Notestativet, der det ikke finnes noe møte. Egen tekst der nå.
- **Artistnavnet lå på linje med sangtittelen** i stedet for under —
  `.live-topp-venstre` er en flex-RAD, og var feil sted å henge de to.

## 1.35.0 – 5. september 2026

**Notestativ uten møte, og verktøyene tar ikke lenger halve skjermen.**
Ingen migrering.

**Nytt**
- **Notestativ som egen side, uten møte.** Hele sangbiblioteket kan leses,
  transponeres og øves på når som helst — akkordark, Nashville-tall,
  gitargrep, egen lesetoneart og øvingsspor. Ligger under **Notestativ** i
  menyen og er **åpen for alle innloggede**, i motsetning til «Sanger» som
  redigerer biblioteket og krever ansatt-tilgang. En musiker som skal øve er
  ofte bare «Bruker», og hadde ingen vei inn.
  Bevisst UTEN leder/følger-synk og «spilles nå»: det er møtefunksjoner, og
  uten et møte finnes det ingen å være i takt med. Merknader på ark er også
  holdt utenfor — de hører til søndagen.
- **Egen filrute for biblioteksangene** (`/notestativ/:sang/vedlegg/:id`), av
  samme grunn som møtets: `/admin-sanger` krever ansatt-tilgang. Vaktholdet er
  at filen faktisk tilhører DEN sangen i DEN organisasjonen — verifisert ved å
  forsøke å hente et møte-vedlegg gjennom ruta (404), og dekket av tre nye
  sikkerhetstester.

**Rettet**
- **Notestativ-fanen var skjult med mindre møteplanen hadde et punkt av typen
  «sang».** Den regelen var snevrere enn siden selv, som også tar med ethvert
  punkt med vedlegg eller akkordtekst — et spesialnummer typet «annet» kunne
  ha et notark uten at det fantes noen vei dit. Og et møte man ikke hadde lagt
  inn sanger på ennå ga ingen fane i det hele tatt, så funksjonen så ut til å
  mangle. Fanen vises nå alltid; siden har en tydelig tomtilstand. Samme regel
  er fjernet fra live-visningens lenke.

**Endret**
- **Verktøyknappene er samlet under nedtrekk** i både Notestativet og
  live-visningen. På et nettbrett på et notestativ spiste de av selve arket,
  som er det eneste man skal se på. Toneartvelgeren står fortsatt framme — den
  brukes midt i en sang og skal ikke koste et ekstra trykk. I live-visningen
  blir klokka og nedtellingen stående: det er informasjon, ikke valg.
- **Akkordark-tegningen er flyttet til `public/akkordark.js`**, delt mellom de
  to Notestativene. To kopier ville før eller siden vist «Bm7» ett sted og
  «A#m7» et annet, midt i en sang.

## 1.34.0 – 5. september 2026

**Super-admin-området er oversatt — og fikk endelig et språkvalg.** Ingen migrering.

**Rettet**
- **`master_admins.sprak` var en kolonne ingen leste.** Den lå i skjemaet, men
  `res.locals.t` så bare på `session.user` — og super-admin har ingen slik;
  hen har `session.masterAdmin`. Uansett hva som sto lagret, rendret
  /master-området derfor alltid norsk. Nå leses språket ved innlogging (begge
  veier, med og uten tofaktor), det legges i sesjonen, og oversetteren ser
  etter det når det ikke finnes en tenant-bruker. **Det er også kommet en
  språkvelger** på super-admin-dashbordet, så verdien faktisk kan settes.
- **Løkkevariabelen på dashbordet het `t`** — samme navn som oversetteren.
  Inne i organisasjonslista pekte `t` på organisasjonen, så et hvilket som
  helst `t('...')` der ville kalt objektet som funksjon og krasjet siden. Den
  heter nå `org`, slik at `t` betyr det samme her som overalt ellers.

**Endret**
- **26 hardkodede norske strenger på super-admin-sidene** er nå nøkler i alle
  åtte språkfilene: dashbordet, innloggingen, tofaktor-oppsettet og
  reservekodene. Språkfilene er på 596 nøkler i full paritet.

**Verifisert**
- Logget inn som super-admin, byttet til engelsk, bekreftet at valget lagres i
  databasen og at dashbordet og tofaktor-siden faktisk skifter språk.
- Alle 52 maler kompilerer. Underveis traff en erstatning teksten inne i en
  EJS-kommentar i stedet for på knappen, som brøt taggbalansen — fanget av
  kompileringssjekken før det gikk videre.
- Etter dette står det **ingen** hardkodet norsk igjen i noen mal, bortsett fra
  produktnavnet «Møteplanlegger» på organisasjonsvelgeren, som står med vilje
  til navnespørsmålet er avklart.

## 1.33.0 – 5. september 2026

**Hele appen er oversatt.** Ingen migrering.

**Endret**
- **145 hardkodede norske strenger i 24 maler er nå nøkler i alle åtte
  språkfilene.** Språkfilene gikk fra 425 til 573 nøkler, fortsatt i full
  paritet. Det som gjensto etter forrige runde er dermed borte: møteredigering,
  personer, kalenderimport, egen URL, min konto, eksport, merkevare, SMTP, SSO,
  maler, roller, sanger, mine datoer, program, notestativ, varsler, invitasjon
  og organisasjonsvelgeren.
- **Sidetitlene fulgte ikke språket.** 21 sider hadde tittelen hardkodet på
  norsk, så fanen i nettleseren sto på «Personer» selv om siden var på engelsk.
  De gjenbruker nå de samme nøklene som menyen.
- **Tilgangsnivåene var hardkodet i koden, ikke i malene** — «Møteleder»,
  «Ansatt» og de andre kom fra `rolleEtikett()` i helpers.js og fantes derfor
  bare på norsk overalt de ble vist. Funksjonen tar nå oversetteren inn som
  argument. Bevisst som argument, ikke oppslag: `t` er bundet til DEN
  innloggede brukerens språk og settes per forespørsel, så en global ville gitt
  feil språk til alle andre enn den som lastet den først.
- **Punkttypene (Sang, Tale, Bønn …) hadde allerede nøkler som aldri ble
  brukt** — nedtrekket i møteredigeringen skrev dem ut på norsk ved siden av.
  Nå brukes nøklene.

**Verifisert**
- Hver side lastet på engelsk og gjennomsøkt for norsk tekst. Det eneste som
  står igjen er kundens egne data — rollenavn de har skrevet selv og
  søndagsskolens kolonneetiketter — som skal stå som de er. Endringsloggen er
  innhold, ikke grensesnitt, og oversettes ikke.
- Stikkprøver på tysk, ukrainsk og polsk.
- Alle 52 maler kompilerer. Verdt å nevne fordi et tidlig forsøk i denne runden
  la igjen ulukkede EJS-kommentarer da flerlinjede avsnitt ble byttet ut —
  fanget og rettet før det gikk videre.

## 1.32.0 – 5. september 2026

**Gjenoppretting fra backup er nå faktisk prøvd.** Ingen migrering.

**Verifisert for første gang**
- **Backup → gjenoppretting → app, hele veien.** En kopi ble tatt med
  `npm run backup`, lest inn i en tom database, og appen startet mot den:
  alle 41 tabeller kom tilbake med identisk radtall, norske tegn intakt, og
  innlogging pluss alle sider svarte 200. Framgangsmåten ligger nå i
  `GJENOPPRETTING.md`, skrevet ned slik den faktisk ble gjennomført.

**Rettet**
- **Backupen manglet halve nøkkelen til seg selv.** Dumpen inneholder SMTP-
  passord og SSO-nøkler i kryptert form, men nøkkelen som låser dem opp ligger
  i `.env` — som ikke sikkerhetskopieres. Gjenoppretter du på en maskin med en
  annen nøkkel, kommer alt annet tilbake mens de leses som «ikke satt», uten
  noen feilmelding (verifisert: koden returnerer `null`, den krasjer ikke).
  `backup.sh` sier nå fra om dette, og advarer i tillegg hvis
  `KRYPTERINGSNOKKEL` ikke er satt — da er det `SESSION_SECRET` som er
  nøkkelen, og den er lett å bytte uten å tenke over hva det koster.
- **Bytteforespørsler fulgte en strengere regel enn resten av appen.** Den som
  allerede sto på møtet i en annen rolle ble nektet å ta over en vakt, med
  begrunnelsen «samme regel som bemanningsskjemaet håndhever». Den
  begrunnelsen sluttet å være sann da matrisen kom, der to roller samme dag er
  lov og bare flagges. En ansvarlig kunne altså sette samme person på to
  roller, mens personen selv ble avvist. Nå følger begge samme regel, og den
  som tar over får beskjed om at hen står på to roller.
- **Møteskjemaet påsto at dobbeltbooking var umulig.** Teksten sa «en person
  kan kun være valgt på én rolle om gangen på dette møtet, så dobbeltbooking
  er ikke mulig» — men skjemaet går gjennom nøyaktig samme regel som matrisen
  og tillater det. Teksten er rettet, og **skjemaet varsler nå** når noen ble
  satt på mer enn én rolle. Før skjedde det helt stille: matrisen viste ⚠,
  møtesiden viste ingenting, og et uhell ble ikke oppdaget før søndagen.

**Endret**
- **Møtelista er oversatt.** `admin.ejs` og møteraden hadde 23 hardkodede
  norske strenger; de er nå nøkler i alle åtte språkfilene (425 nøkler, full
  paritet). Resten av malene står fortsatt på norsk — se statusen.

## 1.31.0 – 2. september 2026

**Du blir ikke logget ut hele tiden lenger, og trykkflatene er store nok.**
Ingen migrering.

**Rettet**
- **Innlogging holdt bare i 24 timer — og ble ikke forlenget ved bruk.**
  cookie-session 2.x skriver bare cookien på nytt når selve økta ENDRES, og
  har ingen «rolling»-innstilling, så døgnet ble målt fra INNLOGGING, ikke fra
  siste gang du brukte appen. Selv en som åpnet appen daglig ble kastet ut på
  klokkeslettet. Nå varer økta i 30 dager, og den forlenges ved bruk (maks én
  gang i døgnet, så det ikke sendes en ny cookie på hver eneste side).
  Lagt til hjemskjermen betyr det i praksis at du forblir innlogget.
  «Logg ut» virker umiddelbart som før.
- **Trykkflater under Apples minstemål på mobil.** Målt på 375px: «Rediger»,
  «Slett» og liknende var 29px høye, kryss-knappen 21px og et par
  utvidbare felt nede i 20px. Alle knapper er nå minst 44px på mobil.
  Skrivebord er urørt — der finnes det en musepeker.
- **Notestativets verktøylinje var verst stilt**, med 24px knapper og 21px
  fargeprikker på en skjerm man treffer midt i en sang. Nå minst 40px, men
  kun på berøringsskjerm, så linja beholder tettheten sin på en laptop.

**Nytt**
- **`npm run sjekk-vedlegg`** — finner vedlegg der databasen har en rad, men
  filen mangler på disk. Det er det som gir «Fant ikke filen på disk», og
  årsaken er nesten alltid at `uploads/` ikke ble bevart gjennom en utrulling
  eller en gjenoppretting — ikke en kodefeil. Skriptet viser hvilken sti appen
  lette etter, og rapporterer også filer uten rad. Det sletter ingenting.

**Verifisert i denne runden**
- Opplasting og henting av et sangvedlegg hele veien rundt: filen havnet i
  `uploads/<tenant>/sang/<id>/` og kom byte-identisk tilbake gjennom
  møteruten musikeren bruker. Selve koden er altså riktig.
- Alle sider gjennomgått på 375px og 1280px: ingen vannrett rulling, ingen
  elementer bredere enn skjermen, bunnmenyen på plass overalt.
- Alle 377 oversettelsesnøkler som brukes i maler og kode finnes i alle åtte
  språkfilene.

## 1.30.0 – 2. september 2026

**Menigheter kan slå av ja/nei på bemanning.** Krever migrering (045).

**Nytt**
- **«La folk svare ja eller nei på bemanning»** under Innstillinger → Visning.
  Slår du det av, er alle som settes opp godkjent i samme øyeblikk, og hele
  svar-delen forsvinner: ingen ✓/✕/? i matrisen, på søndagsskolen eller på
  møtet, ingen «Ja på alle»-knapp, ingen spørsmål på møtesiden. For en liten
  menighet som avtaler bemanningen på kirkekaffen er «har ikke svart» bare
  støy som aldri blir borte.
  Standard er PÅ, så ingen eksisterende menighet merker noe.

**Detaljer verdt å vite**
- **Slår du det av, ryddes de som står ubesvart fra i dag og framover** — de
  settes til bekreftet. Ellers ville de blitt hengende som «?» uten noe sted å
  svare fra, siden grensesnittet er borte.
- **Et nei blir stående som nei.** Å gjøre et avslag om til et ja ville satt
  noen opp på en vakt de uttrykkelig har takket nei til. Egen automatisk test
  vokter dette.
- **Historikken røres ikke.** Kun møter fra i dag og framover.
- Endepunktene for å svare er stengt, ikke bare skjult — en gammel fane eller
  et bokmerke kan ellers sette noen tilbake til «venter» der ingen kan svare.
- Påminnelser fungerer som før: de går til alle som ikke har takket nei, og med
  automatisk ja er det alle som er satt opp.

## 1.29.2 – 2. september 2026

**Bunnmenyen på iPhone: safe-area-reglene har aldri virket.** Ingen migrering.

**Rettet**
- **Menylinja lå klemt nede mot hjemindikatoren, og var for liten.** Rotårsaken
  satt i viewport-taggen: den manglet `viewport-fit=cover`. Uten den returnerer
  `env(safe-area-inset-*)` **alltid 0** i Safari på iPhone — så alle fire
  safe-area-reglene i stilarket var stille virkningsløse, inkludert den som
  skulle gi menyen plass til hjemindikatoren. De så riktige ut i koden og gjorde
  ingenting. Nå strekker menyens hvite flate seg helt ned bak indikatoren mens
  polstringen løfter ikonene opp av veien, slik en native fanelinje gjør.
- **Knappene var under Apples egen minstegrense for trykkflate.** Ikonene er
  22px (var 20), teksten 0.7rem, og hver knapp er nå ~62px høy mot ~51px før —
  godt over de 44 punktene Apple setter som nedre grense, som betyr noe når det
  står seks knapper ved siden av hverandre.
- **«Mer»-arket gjettet på menyens høyde.** Det stod festet 3.6rem over
  skjermkanten mens body regnet med 4.6rem — to håndstilte tall som allerede
  var uenige, og som ville sprikt igjen ved neste størrelsesendring. Arket
  ligger uansett inni menyen i DOM-en, så det forankres nå til menyen selv og
  treffer alltid riktig, uansett høyde og hjemindikator.
- **Innhold kunne havne under hakket i landskap.** Med `viewport-fit=cover`
  strekker siden seg ut i hjørnene, så sidepolstringen og Notestativet tar nå
  hensyn til hakket på alle fire kanter.

## 1.29.1 – 30. august 2026

**Matrisen og søndagsskolen fyller nå vinduet.** Ingen migrering.

**Rettet**
- **De to bredeste sidene satt fast i en tekstspaltes bredde.** Matrisen og
  søndagsskoleplanen har bedt om `side-bred` helt siden de ble laget, men den
  CSS-regelen ble aldri skrevet — klassen stod i malene uten å bety noe. Begge
  arvet derfor 640px fra vanlige sider, så på en Mac lå tabellen og rullet
  sidelengs i en smal luke med tomme marger på hver side. Nå bruker de hele
  vindusbredden. Tabellen ruller fortsatt inni kortet når det er flere roller
  enn det er skjerm, og mobilvisningen er uendret.

## 1.29.0 – 30. august 2026

**Rolleskjemaet var ødelagt, og nye personer ble admin som standard.** Ingen migrering.

**Rettet**
- **«Legg til ny rolle» viste `<label class=` inne i navnefeltet**, og et løst
  `">` under avkryssingsboksen. Da søndagsskole-boksen ble lagt inn i 1.28.0
  ble den limt inn MIDT I `<input>`-taggens `value`-attributt, fordi mønsteret
  som fant taggen stoppet på `>`-tegnet inni `%>`. Boksen sendte riktignok
  `gruppe=sondagsskole` likevel, men navnefeltet sendte søppelteksten som
  rollenavn — så redigerte du en eksisterende rolle uten å skrive navnet på
  nytt, ble rollen omdøpt til `<label class=`. **Sjekk rollelista di for en
  rolle med det navnet.** Alle malene er nå gjennomsøkt for samme feiltype;
  denne var den eneste.
- **En invitert person ble full admin hvis man ikke rørte nedtrekket.** Et
  `<select>` uten `selected` velger sitt første valg, og lista begynte på
  «Admin». Den som inviterte en frivillig og hoppet over feltet ga altså bort
  full tilgang uten å se det. Lista går nå fra svakest til sterkest, og
  «Bruker» er eksplisitt forhåndsvalgt, slik at rekkefølgen alene ikke kan
  gjøre skade igjen.

**Endret**
- **Tilgangsnivået «Medlem» heter nå «Bruker».** «Medlem» leses lett som
  *medlem av menigheten*, som er noe helt annet enn å ha en konto i appen.
  Bare etiketten er endret — verdien i databasen er den samme, så ingenting
  må gjøres om.
- **Hjelpeteksten under tilgangsnivå nevner nå Søndagsskoleleder.** Nivået kom
  i 1.28.0, men forklaringen ble aldri oppdatert, så det eneste nivået folk
  faktisk lurte på var det ene som ikke stod der.
- Etikettene for tilgangsnivå lå definert to steder som var ord-for-ord like.
  Personlista bruker nå den samme funksjonen som resten av appen, så neste
  navneendring ikke kan bli hengende igjen halvveis.

## 1.28.6 – 25. august 2026

**Bunnmenyen fløt rundt på skjermen.** Ingen migrering.

**Rettet**
- **Menyen ble ikke liggende i bunnen på iPhone.** Malene inkluderer den inne
  i `<div class="side">`, altså nestet noen nivåer ned. I en regelrett
  nettleser spiller det ingen rolle — `position: fixed` måles mot vindusflaten
  uansett, og det gjorde den også i testene mine. I Safari på iPhone er fixed
  derimot upålitelig når elementet ligger dypt: den løsner under fartsrulling
  og når adresselinja gir og tar plass. Menyen flyttes nå ut til `<body>` med
  én linje rett etter elementet, før første maling, så det gir ingen synlig
  hopp.
- **Bunnteksten lå bak menyen** selv når man hadde rullet helt ned. Luften som
  skulle gi plass lå på `.side`, men «En tjeneste levert av …» er et SØSKEN av
  `.side`, ikke et barn — så den var aldri beskyttet. Ligger nå på `body`.
- **Innholdet la seg under statuslinja på toppen.** En regresjon fra 1.28.5:
  jeg satte toppluften til faste 1 rem, som er for lite på en iPhone med hakk.
  Bruker nå `max(1rem, env(safe-area-inset-top))` — det største av de to.

## 1.28.5 – 25. august 2026

**Justeringer på telefon.** Ingen migrering.

**Endret**
- **Søndagsskolen ligger nå i bunnraden**, ikke bak «Mer». Den heter «Barn»
  der — med seks punkter på 375 piksler ble «Mine møter» og «Mine datoer»
  begge til «Mine …», og da bærer ikke etiketten noe. Bunnraden har derfor
  egne korte navn: Møter, Datoer, Chat, Planlegg, Barn, Mer. Radmenyen på
  skrivebord beholder de fulle navnene.
- **Mindre luft på toppen.** 2 rem er riktig på skrivebord, men på en telefon
  ligger operativsystemets egen statuslinje allerede over, og det ble et stort
  tomt felt før innholdet begynte.
- **«Min konto» og «Varsler» ligger nå også under «Mer».** De fantes bare bak
  profilikonet oppe i hjørnet — og siden «Varsler på telefonen» ligger inne på
  Min konto, var den i praksis umulig å finne for den som lette i menyen.

## 1.28.4 – 25. august 2026

**Søndagsskole-knappen var umulig å finne.** Ingen migrering.

**Rettet**
- **Menypunktet skjulte seg til noen hadde merket en rolle som søndagsskole**
  — men det er nettopp den siden som forklarer hvordan man merker dem. Man
  kunne aldri komme dit. Admin og ansatt ser den nå alltid, og den tomme siden
  peker videre til Roller. For andre dukker den opp når menigheten faktisk
  bruker søndagsskole.
- **Søndagsskolelederen så aldri sitt eget menypunkt.** Rollesjekken i menyen
  kjente ikke den nye rollen, så den ene rollen funksjonen ble laget for var
  også den ene som ikke fant fram. De kom til siden via direkte adresse, men
  ikke gjennom menyen.

## 1.28.3 – 25. august 2026

**iPhone fikk en blindvei i stedet for oppskriften.** Ingen migrering.

**Rettet**
- **«Noe gikk galt» der det skulle stått hva du må gjøre.** Sjekken for iPhone
  lå inne i løftekjeden som registrerer service workeren. Feilet
  registreringen — som den gjør i Safari på en iPhone der appen ikke er lagt
  til på hjemskjermen — hoppet koden rett til feilgrenen, og oppskriften ble
  aldri vist. Nettopp der brukeren trengte hjelp mest, fikk de en beskjed uten
  innhold.

  iPhone-sjekken kommer nå FØRST, før service workeren i det hele tatt røres.
- **Har du allerede sagt nei til varsler**, sier kortet det, i stedet for å
  foreslå «prøv igjen» — som ikke ville hjulpet.
- Ekte feil skrives nå til konsollen. Uten det er de umulige å feilsøke på en
  telefon man ikke sitter med.

## 1.28.2 – 25. august 2026

**Sikkerhetsgjennomgang av alt som er kommet til.** Ingen migrering.

**Rettet**
- **«Marker som lest» i chatten manglet CSRF-sjekk.** Den eneste av tolv
  chat-ruter uten. Liten endring i seg selv, men en rute som er unntatt uten
  grunn er den neste noen kopierer. Klienten sendte allerede tokenet, så
  ingenting måtte endres der.

**Nytt i testene**
- **`npm run test-sikkerhet` dekker nå de nyere endepunktene** — 95 sjekker,
  opp fra 70. Suiten ble skrevet før chat, push, bemanning i matrisen og
  søndagsskolen kom til, og de vokste dermed inn i appen uten å bli
  sikkerhetstestet. Det var nettopp slik den ene reelle feilen i 1.28.1 oppsto.
- Nytt dekkes: at et medlem avvises fra alle planleggingssidene, at
  søndagsskolelederen slipper inn på sin egen side og ingen andre, at
  hovedmøtets roller ikke kan bemannes gjennom søndagsskolens endepunkt, at
  kolonnenavnene ikke kan endres av en søndagsskoleleder, CSRF på alle nye
  ruter, møte-id fra en annen organisasjon i både matrisen og tekstruten,
  bruker-id fra en annen organisasjon, og at «ja til alle» ikke rører andres
  svar.
- **Verifisert ved sabotasje**, som resten: fjernet rollesjekken i
  søndagsskolen (1 feilet), fjernet CSRF fra «marker som lest» (1), og lot
  søndagsskolelederen slippe inn overalt (2).

**Gjennomgått uten funn**
- Alle 24 rutefiler: vakt, CSRF og tenant-scoping. Sju POST-ruter har ikke
  CSRF-sjekk — innlogging, tofaktorkode, glemt passord og invitasjon. Det er
  bevisst og dokumentert: der er selve tokenet eller passordet hemmeligheten,
  og en angriper som allerede har den trenger ingen CSRF.
- `npm audit`: ingen sårbarheter.

## 1.28.1 – 25. august 2026

**Opprydding og feilretting i søndagsskolen.** Krever `npm run migrate`
(migrering 043 og 044).

**Rettet**
- **Søndagsskolelederen kunne bemanne hovedmøtet.** Ruten sjekket at rollen
  fantes, men ikke at den hørte til søndagsskolen — så en id sendt inn direkte
  ga tilgang til Lyd og Lys, altså nøyaktig det den nye rollen IKKE skal kunne.
  Nå avvises alt som ikke er en søndagsskolerolle. Funnet ved å angripe
  endepunktet som søndagsskoleleder.
- **Notat-kolonnen fra regnearket manglet.** Feltet lå i databasen, men var
  aldri lagt inn i tabellen. Nå er den der, som femte tekstkolonne.
- **Kolonnenavnene kunne ikke endres.** De sto fast på «Tema eldre» og «Tema
  yngre», som ikke er noe noen menighet faktisk sier. Nå settes de av admin
  eller ansatt nederst på siden — «Tema stein på stein 5.-7.» hører hjemme der
  det hører hjemme. En søndagsskoleleder kan ikke endre dem, siden de gjelder
  hele menigheten.
- **`sondagsskole_aktivert` var en død kolonne** som aldri ble skrevet til.
  Fjernet. Siden vises uansett bare når menigheten har roller merket som
  søndagsskole, og en bryter i tillegg ville bare vært en ting å glemme å
  skru på.

## 1.28.0 – 25. august 2026

**Søndagsskole.** Krever `npm run migrate` (migrering 041 og 042).

**Nytt**
- **Egen søndagsskoleside i menyen.** Samme oppsett som regnearket menigheten
  har brukt: datoene nedover, én kolonne per rolle, og tema og mat ved siden av.
  Klikk en celle for å sette opp folk, som i matrisen.
- **Søndagsskoleroller er vanlige bemanningsroller.** Merk en rolle som
  «Hører til søndagsskolen» under Roller, så får den en kolonne her — og de
  samme personene vises i bemanningsmatrisen og på møtet uten at noe dupliseres.
- **Tema og mat per møte.** Tre tekstfelt som lagres når du forlater feltet, så
  du kan fylle ut en hel kolonne uten å trykke lagre for hver rad. Etikettene
  kan hete det de heter hos dere.
- **Ny tilgangsrolle: Søndagsskoleleder.** Kan bemanne barneopplegget og fylle
  ut tema og mat, men ikke redigere hovedmøtets kjøreplan. Ligger på samme nivå
  som møtelederen — de styrer hver sin del av søndagen.
- **«Ja til alle»** på Mine møter. En frivillig som settes opp på et halvt år om
  gangen fikk ellers tjue møter å bekrefte ett og ett. Rører kun de du ikke har
  svart på: et avbud står.

**Endret**
- **Samme person kan nå stå på flere roller samme dag.** Før ble den andre
  rollen stille forkastet. Det stemte så lenge det bare fantes hovedmøteroller
  — man kan ikke kjøre lyd og stå i døra samtidig — men med søndagsskolen ved
  siden av lot ikke planen seg legge inn i det hele tatt.
  Nå er det **lov, men merket**: personen får et ⚠ i matrisen og på
  søndagsskolesiden, og personvelgeren sier fra på forhånd om noen allerede
  står i hovedmøtet. Å blokkere det ville gjort planen umulig; å tillate det i
  stillhet ville skjult en ekte tabbe.

**Verdt å vite**
- Menypunktet dukker først opp når minst én rolle er merket som søndagsskole.
- Bytteforespørsler er ikke endret: der gjelder fortsatt «én rolle per møte»,
  så en som allerede står oppført kan ikke overta en vakt til. Si fra om det
  skal følge den nye regelen.

## 1.27.0 – 25. august 2026

**Flervalg i importen, og «Mine møter» viser faktisk dine møter.** Ingen
migrering.

**Nytt**
- **Velg flere forslag om gangen i Import.** En kalenderfeed gir gjerne et
  halvår med ukentlige gudstjenester i slengen, og «Godta alle» var for grovt
  når noen av dem ikke skulle inn — da måtte de avvises én etter én etterpå.
  Nå krysser du av dem du vil ha og godtar eller avviser dem samlet, med samme
  flervalg som møtelista på Planlegg møte.
- Avvisning av flere spør om bekreftelse, siden avviste forslag ikke kommer
  tilbake ved neste synkronisering.

**Endret**
- **«Mine møter» viser nå bare møtene du er satt opp på.** Siden het «Mine
  møter», men listet alt som kom — en frivillig med én vakt i måneden måtte
  lete etter sin egen blant alle de andre. Knappen **«Alle møter»** viser
  resten, med antallet på knappen så du ser om det er noe mer der.
- Er du ikke satt opp på noe, står det nå hvorfor lista er tom og hvor du
  finner resten, i stedet for bare «ingen kommende møter».

**Verdt å vite — hva synkroniseringen gjør med godkjente møter**
Dette er verifisert med en test som kjører hele forløpet:
- **Endres dato, klokkeslett eller tittel i kalenderen, endres møtet også.**
- **Bemanning og svar overlever endringen** — «jeg kommer» blir stående selv om
  møtet flyttes til en annen dag.
- **Slettes hendelsen i kalenderen**, markeres møtet som avlyst og alle som er
  satt opp får varsel. Møtet og bemanningen slettes IKKE — du bestemmer selv om
  det skal bort.
- **Kommer hendelsen tilbake**, fjernes avlyst-merket automatisk.
- Kun framtidige møter røres. Historikken står urørt.

## 1.26.3 – 25. august 2026

**Master-admin kan bruke chatten på ordentlig.** Ingen migrering.

**Rettet**
- **Meldinger fra master-admin sto som «Master-admin».** En frivillig som fikk
  melding ante ikke hvem som skrev. Nå brukes det ekte navnet med et tillegg
  som forklarer rollen — «Kristian (support)». Navnet hentes fra
  master-admin-kontoen, og eksisterende rader rettes automatisk ved neste
  besøk, så det trengs ingen migrering.

**Verdt å vite**
- **Ordet «support» oversettes bevisst ikke.** Navnet LAGRES på brukerraden og
  leses av folk med hvert sitt språkvalg, så det kan ikke oversettes per
  forespørsel. Ordet er dessuten likt på norsk, engelsk, svensk og dansk.
- **Den skjulte master-admin-raden lekker fortsatt ikke inn i appen.**
  Verifisert at den ikke dukker opp i Personer, bemanning, matrisen eller
  personvelgeren i chatten — kun i samtaler den faktisk deltar i.
- **Frivillige kan svare, men ikke starte** en samtale med master-admin.
  Det er med vilje: leverandøren skal ikke stå i kontaktlista til hver eneste
  frivillige i hver eneste menighet. Si fra om du vil ha det annerledes.

## 1.26.2 – 25. august 2026

**Chatten krasjet for master-admin.** Ingen migrering.

**Rettet**
- **«Det oppsto en uventet feil» på hver eneste chat-side når man var innlogget
  som master-admin.** Chat-rutene leste brukeren fra `req.session.user`, mens
  en master-admin som besøker en kunde får sin effektive bruker satt kun på
  `res.locals.session.user` — den ekte sesjonen står bevisst tom, slik at ingen
  kundeidentitet skrives til den. Alle 19 stedene er rettet, og `hentMin()` har
  fått en kommentar som forklarer hvorfor, siden feilen er lett å gjenta.

  Chat var den eneste rutefila i kodebasen som leste feil sted; alle de andre
  brukte `res.locals` fra før. Verifisert ved å logge inn som master-admin og gå
  gjennom hele chatten — innboks, opprette samtale, sende, lese, gruppe — pluss
  alle andre sider i appen for å lete etter samme feil andre steder. Ingen
  flere funnet.

## 1.26.1 – 25. august 2026

**«Ny sang» øverst, og appen sier fra om glemte migreringer.** Ingen migrering.

**Endret**
- **«Ny sang» ligger nå over Sangbibliotek**, sammenlagt bak en knapp — samme
  løsning som «Legg til nytt møte». Da er den lett å nå uten at et høyt skjema
  dytter biblioteket ned.

**Rettet**
- **Appen sa bare «Det oppsto en uventet feil» når en migrering manglet.**
  Åpnet man Chat uten at migrering 038 var kjørt, feilet siden uten noe hint om
  hvorfor — tabellen fantes ikke. Ved oppstart står det nå i loggen nøyaktig
  hvilke migreringer som mangler, og hva som skal kjøres. Appen starter
  fortsatt; en app som nekter å starte ville vært verre enn en tydelig beskjed.

## 1.26.0 – 25. august 2026

**Matrisen er snudd, og du kan bemanne rett i den.** Ingen migrering.

**Endret**
- **Datoene går nedover, rollene bortover.** Før lå møtene som kolonner, og
  man måtte rulle sidelengs for å se neste søndag. En menighet har en håndfull
  roller og mange møter, så tabellen hører hjemme høy og smal. Taket er samtidig
  hevet fra 10 til 20 møter — det dekker et halvår med ukentlige møter.
- **Datokolonnen og rolleoverskriftene blir stående** når du ruller.

**Nytt**
- **Bemanning rett i matrisen.** Klikk en celle, huk av dem som skal stå der,
  lagre. Du slipper å gå inn på hvert enkelt møte.
- **Flere personer per rolle**, som på møtesiden.
- **Velgeren sier fra på forhånd.** Den som har meldt fravær er sperret med
  begrunnelse, og står noen allerede på en annen rolle i samme møte, står det
  «står på Lyd» — hukes de av, FLYTTES de dit, og begge cellene tegnes om.

**Verdt å vite**
- **Reglene for hvem som kan bemannes ligger nå ett sted** (`src/bemanning.js`),
  delt mellom matrisen og møteredigeringen. To kopier ville før eller siden
  drevet fra hverandre, og da ville matrisen tillatt noe møtesiden nekter.
- Å lagre én celle rører ikke de andre rollene i møtet.
- De som settes opp får samme varsel som fra møtesiden.

**Rettet**
- **«Lagre sang» sto som knappetekst fire steder** der det ikke handlet om
  sanger: Min konto, Innstillinger → Visning, gruppeinnstillinger i chatten, og
  nå matrisen. Alle bruker en egen `felles.lagre` i stedet.
- Personvelgeren ble klippet av tabellens rullefelt. Den ligger nå fast i
  vinduet i stedet, og flytter seg når noe ruller.
- Datokolonnen tok nesten hele bredden på telefon. Nå får to rollekolonner
  plass ved siden av.

## 1.25.0 – 25. august 2026

**Klargjort for App Store og Google Play.** Krever `npm run migrate`
(migrering 040). Ingenting endrer seg for dem som bruker appen i nettleseren.

**Nytt**
- **Push til den nedlastbare appen.** Web Push virker i nettleseren og på
  hjemskjerm-appen, men ikke inne i en app fra butikken: WKWebView på iPhone
  støtter det ikke. Serveren snakker derfor også med Firebase Cloud Messaging,
  som leverer til Android selv og videresender til Apples APNs — én
  integrasjon dekker begge butikkene.
- **Kallstedet merker ingenting.** `push.send()` henter alle enhetene til
  personen og bruker riktig kanal for hver. Ett varsel når både nettleseren på
  PC-en, hjemskjerm-appen på nettbrettet og butikk-appen på telefonen.
- **`public/nativepush.js`** — broen appen bruker for å registrere seg.
  Serveres av nettstedet, ikke pakket inn i app-filen, så den kan endres uten
  en ny runde gjennom App Store. I en vanlig nettleser gjør den ingenting.
- **`moteplanlegger-app/`** — Capacitor-prosjektet, med oppskrift for Firebase,
  bygging og innsending til begge butikkene.

**Verdt å vite**
- **Native push er avslått til `FCM_TJENESTEKONTO` er satt.** Uten den virker
  Web Push nøyaktig som før.
- **Selve appen oppdateres uten butikk-runde.** Innholdet lastes fra serveren,
  så nye sider og feilrettinger ruller ut ved deploy som i dag. Butikken må
  bare involveres når skallet endres — ikon, navn, tillatelser.
- **Skallet er satt opp, men aldri bygget.** Maskinen det ble laget på hadde
  verken Xcode, CocoaPods eller Java. Serversiden er derimot testet i sin
  helhet: `src/pushFcm.js` er verifisert mot en etterligning av Googles API —
  korrekt signert tjenestekonto-JWT, riktig prosjekt, gjenbrukt tilgangstoken,
  og at døde enheter ryddes bort på 404 og UNREGISTERED.

## 1.24.0 – 25. august 2026

**Varsler på telefonen, og appen kan installeres.** Krever `npm run migrate`
(migrering 039) og at VAPID-nøkler settes i `.env` — se under.

**Nytt**
- **Push-varsler.** Bjella krevde at man åpnet appen; et avbud søndag morgen
  nådde ikke fram før det var for sent. Nå kommer varselet på telefonen selv
  når appen er lukket. Skrus på per enhet under **Min konto → Varsler på
  telefonen**.
- **Alle varsler i appen går ut som push** — avbud, byttebehov, chat,
  @-omtaler, påminnelser. Koblingen ligger ett sted (`repos/varsler.js`), så en
  varseltype som legges til senere blir med automatisk.
- **Appen kan legges til på hjemskjermen** og kjører da uten nettleserramme.
  Ekte PNG-ikoner i alle nødvendige størrelser, inkludert «maskable» for
  Android.
- **Offline-side.** Åpner du appen uten dekning, får du en forklaring i stedet
  for nettleserens feilside.

**Verdt å vite**
- **På iPhone og iPad må appen først legges til på hjemskjermen.** Safari gir
  ikke push til en vanlig fane — det er Apples begrensning, ikke vår. Kortet i
  Min konto viser oppskriften når det oppdager en iPhone som ikke er
  installert, i stedet for en knapp som ikke gjør noe.
- **Innholdet er kryptert.** Apple og Google videresender varselet uten å kunne
  lese det. Verifisert: teksten finnes ikke i klartekst i det som sendes.
- **Enheter som forsvinner rydder seg selv bort.** Avinstalleres appen, svarer
  push-tjenesten 410, og raden slettes ved neste utsending.
- Én rad per enhet, ikke per bruker — telefon og nettbrett får begge varselet.
- **Krever HTTPS.** Både service worker og push nekter å virke over vanlig
  http (unntatt på localhost).

**Nye kommandoer**
- `npm run push-nokler` — lager VAPID-nøkkelparet. Kjøres én gang; nøklene i
  `.env`. Byttes de senere, må alle skru på varsler igjen.
- `npm run lag-ikoner` — tegner PNG-ikonene fra `public/ikon.svg`. Kjøres bare
  når ikonet endres.

## 1.23.0 – 25. august 2026

**Sikkerhetstestene er automatisert.** Ingen migrering, ingen endringer i
appen — kun et nytt testskript.

**Nytt**
- **`npm run test-sikkerhet`** — 70 sjekker som angriper en kjørende app:
  sikkerhetshoder, uautentisert tilgang til 8 sider, feed-nøkkel uten og med
  feil verdi, brukeropptelling via innloggingsskjemaet, flagg på sesjonskaken,
  forfalsket usignert kake, tilgang på tvers av organisasjoner over HTTP, CSRF
  med og uten token, fire XSS-nyttelaster mot møtetittel/notat/personnavn på
  tre sider, katalogtraversering, fire forkledde filopplastinger, fem
  viderekoblinger ut av tjenesten, stacktrace-lekkasje i feilsider, og
  passordgjettingssperren.
- **`npm test`** kjører alle tre suitene: 167 + 35 + 70 sjekker.

**Verdt å vite**
- Skriptet **starter sin egen server på en ledig port** og stopper den
  etterpå. Det trenger ingen oppsett, og forstyrrer ikke en dev-server som
  allerede kjører på 3000.
- Testdataene lever i en organisasjon med prefikset `zz-sec-` som slettes til
  slutt. Gjettingstesten bruker en egen konto, så den låser ikke de andre.
- **Verifisert ved å sabotere koden med vilje**, i fem varianter: fjernet
  Referrer-Policy (1 sjekk feilet), latt `sjekkCsrf` returnere true (2),
  skrevet møtetittelen ut med `<%-` (4), gjort viderekoblingssjekken til en
  naiv `startsWith('/')` (2), og fjernet passordgjettingssperren (3).

## 1.22.3 – 25. august 2026

**Sikkerhetshoder.** Ingen migrering.

**Nytt**
- **Content-Security-Policy, X-Frame-Options, X-Content-Type-Options,
  Referrer-Policy og Permissions-Policy** settes nå på alle svar. HSTS legges
  til når forespørselen faktisk kommer over HTTPS.
- **`Referrer-Policy: same-origin` er den viktigste.** ICS-feeden har nøkkelen
  sin i selve adressen (`?nokkel=…`), og en kunde kan legge inn en logo fra sin
  egen webserver. Uten dette sendte nettleseren hele adressen — nøkkelen
  inkludert — videre til den eksterne verten i Referer-headeren.
- **`frame-ancestors 'self'` / `X-Frame-Options: SAMEORIGIN`** hindrer at en
  fremmed side legger appen i en usynlig ramme og lurer en administrator til å
  trykke «Slett valgte» uten å se hva de traff.
- **`X-Powered-By: Express` er fjernet.**

**Verdt å vite**
- CSP-en tillater `unsafe-inline`. Appen har 19 inline `<script>`-blokker, 134
  `style="…"` og 25 `onclick`-attributter, og en nonce-basert policy ville
  krevd at alt det skrives om. Den er likevel verdt å ha: `default-src 'self'`
  stopper innlasting fra fremmede verter, `object-src 'none'` stenger plugins,
  `base-uri 'self'` hindrer at en injisert `<base>` omdirigerer alle relative
  adresser, og `form-action 'self'` hindrer at et skjema posteres til en
  angripers server.
- Designskriftene hentes fra Google Fonts via `@import` i `style.css`, så
  `fonts.googleapis.com` og `fonts.gstatic.com` er eksplisitt tillatt. Uten det
  falt hele appen tilbake til systemskrift.

## 1.22.2 – 25. august 2026

**Automatiske tester for tilgangskontrollen.** Ingen migrering, ingen
endringer i appen — kun et nytt testskript.

**Nytt**
- **`npm run test-tilgang`** — 35 sjekker av det som skiller kunder fra
  hverandre, og folk fra hverandres samtaler:
  - ingen organisasjon kan nå en annens møter, brukere eller roller, og
    feed-/live-nøklene er ulike per kunde
  - en samtale er privat for deltakerne, også for andre i samme organisasjon;
    en gruppe kan ikke dra inn folk fra en annen kunde
  - to som trykker «jeg tar den» samtidig: nøyaktig én vinner, og rollen står
    igjen med én person
  - en vakt som er besatt i mellomtiden kan ikke overtas
  - en bruker kan skjule mer enn admin har gjort, men aldri slå på igjen noe
    organisasjonen har skrudd av, og et oppdiktet feltnavn fra skjemaet lagres
    ikke

**Verdt å vite**
- Testene lager sine egne organisasjoner med prefikset `zz-test-` i den
  vanlige databasen, og sletter dem etterpå. Alt henger på `tenants` med
  `ON DELETE CASCADE`, så én sletting fjerner hver rad de lagde. Rester fra en
  avbrutt kjøring ryddes bort ved neste oppstart.
- **Testene er verifisert ved å sabotere koden med vilje.** Uten det vet man
  ikke om de faktisk fanger noe: fjernet `WHERE tenant_id = ?` (2 sjekker
  feilet), fjernet sjekken på om en vakt fortsatt er ledig (4 feilet), og
  svekket chattens deltakersjekk (1 feilet).

## 1.22.1 – 25. august 2026

**Møtelista viser bare det som kommer.** Ingen migrering.

**Bedre å bruke**
- **Gamle møter er slått sammen på «Planlegg møte».** Lista vokser med ett møte
  i uka og besto etter hvert mest av ting som allerede hadde skjedd. Nå står de
  kommende alene, og resten ligger bak **«Vis tidligere møter (N)»** — nyeste
  først, siden det er dem man oftest skal tilbake til. Møtet som er I DAG teller
  som kommende og blir stående.
- **«Velg alle» tar bare det du ser.** Ligger de gamle møtene sammenslått, rører
  ikke masseslettingen dem. Slår du dem sammen igjen mens noen er huket av,
  nullstilles de — ellers ville et møte du ikke lenger så blitt slettet sammen
  med resten.

**Verdt å vite**
- Møteraden er flyttet til `views/partials/moteRad.ejs`, siden lista nå rendres
  to steder. To kopier av samme førti linjer ville før eller siden kommet i
  utakt.

## 1.22.0 – 25. august 2026

**Chat, bunnmeny på mobil, og egne visningsvalg.** Krever `npm run migrate`
(migrering 037 og 038).

**Nytt: Chat**
- **Samtaler mellom personer og grupper**, uavhengig av ett bestemt møte. Nytt
  punkt i menyen med teller for uleste. Møtechatten er urørt — den hører
  fortsatt hjemme ved siden av kjøreplanen.
- **Grupper fra en bemanningsrolle.** «Lag en chat av alle på Lovsang» fyller
  både navn og deltakere. Rollen er bare et utgangspunkt: gruppen lever videre
  selv om rollen endres senere, så ingen faller ut av en samtale fordi noen
  ryddet i bemanningen.
- **Sanntid** over WebSocket: meldinger, lesekvitteringer og «skriver …» kommer
  fram uten å laste siden. Er WebSocket blokkert, henter siden nytt hvert
  åttende sekund i stedet.
- **Svar på en melding**, med sitatet synlig. **Reaksjoner** (👍 ❤️ 😂 🙏 🎉 😮).
  **Rediger og slett** egne meldinger — slettede vises som «meldingen er
  slettet», slik at svar under fortsatt gir mening.
- **Vedlegg**: bilder vises i tråden, lydfiler får en avspiller, andre filer
  blir en lenke.
- **@navn** varsler den det gjelder, og utheves i teksten.
- **Varsler kan slås av per samtale.** Ellers samles varsler om samme samtale
  til ett i bjella — en livlig gruppechat skal ikke gjøre bjella ubrukelig.
- Samtaler er private for deltakerne, også for admin. Alt som leser eller
  endrer en samtale sjekker deltakelse først.

**Nytt: menyen i bunnen på mobil**
- Under 768 piksler ligger hovedmenyen fast i bunnen, slik apper flest gjør
  det. Appen brukes i praksis med telefonen i hånden ved et notestativ eller i
  en teknikerbås, og tommelen når bunnen av skjermen, ikke toppen.
- Radmenyen på skrivebord er uendret. Begge bygges fra samme liste, så de kan
  ikke komme i utakt.

**Nytt: du bestemmer selv hva du vil se**
- **Min konto → «Hva du vil se».** Det samme utvalget som admin styrer for hele
  organisasjonen, men for din egen skjerm: vokalisten trenger ikke
  tegneverktøyene, teknikeren trenger ikke akkordarkene.
- Valget er bevisst enveis: du kan skjule mer enn admin har gjort, aldri slå på
  igjen noe organisasjonen har skrudd av. Det admin har skrudd av, står ikke i
  listen i det hele tatt.

**Rettet**
- Fire nye CSS-klasser kolliderte med møtechattens egne og endret utseendet på
  den. Alle de nye heter nå `samtale-*`.

## 1.21.1 – 25. august 2026

**Feilretting og opprydding etter en gjennomgang av hele appen.** Ingen
migrering — bare oppdater filene og start på nytt.

**Rettet**
- **En vakt kunne bli stående med to personer.** Ba en frivillig om bytte, og
  en ansvarlig satte inn en annen mens forespørselen lå ute, ble den som
  senere trykket «jeg tar den» lagt inn *på toppen av* erstatteren. Begge sto
  oppført, og begge trodde de hadde vakten. Nå oppdager appen at vakten er
  besatt, lukker forespørselen og sier fra i stedet. Reprodusert og verifisert
  med en test som også dekker vanlig overtakelse og to som trykker samtidig.
- **Appen skrev om tekst du selv hadde skrevet.** En CSS-regel satte stor
  forbokstav på *hvert ord* i en rekke felter. «Welcome and announcements» ble
  vist som «Welcome And Announcements», og «tirsdag 25. august» som «Tirsdag
  25. August» — feil på norsk, svensk, dansk, polsk, spansk og ukrainsk.
  Rollenavn, personnavn, sangtitler og kjøreplanpunkter ble truffet av det
  samme. Titler vises nå nøyaktig som skrevet, og datoene får sin store
  forbokstav ett sted, i datoformateringen.
- **«Fant ikke filen» ga musikeren et knust bildeikon.** Ligger et akkordark i
  databasen men ikke på disk, sto det bare et ødelagt bilde og et filnavn —
  ubrukelig tre minutter før start. Nå står det hva som er galt og at man bør
  si fra.
- **Feil forklaring når man ikke kunne overta en vakt.** Appen svarte «du står
  allerede oppført på dette møtet», som ofte var direkte usant. Nå sier den at
  rollen ikke er blant dine vanlige roller, eller at du er meldt utilgjengelig.

**Bedre å bruke**
- **Møtelista kommer først på Planlegg møte.** «Legg til nytt møte» var et 650
  piksler høyt skjema som dyttet oversikten under folden — en administrator som
  logget inn møtte et tomt skjema i stedet for møtene sine. Skjemaet er nå
  sammenlagt bak «+ Legg til nytt møte».
- **«Rediger møteplan» som knapp** rett under «Åpne notestativ», for dem som
  har tilgang. Lenken fantes bare i menyen, som er en rad med små tekstlenker.
- **Tegnforklaring i bemanningsmatrisen.** ✓/✕/? sto helt umerket der man ser
  flest av dem samtidig. Nå står det hva de betyr, og hver celle har
  forklaringen også for skjermlesere.

**Verdt å vite**
- **Administrasjonssidene er ikke oversatt ennå.** Bytter du språk, følger
  menyen, møtesiden, Notestativet og live-visningen med, men Planlegg møte,
  Personer, Roller, Maler og de øvrige innstillingssidene står på norsk.
  Det er 17 maler som mangler oversettelse — ikke en feil som er innført nå,
  men verdt å vite om før appen selges til en menighet som ikke leser norsk.

## 1.21.0 – 25. august 2026

**Skru av det dere ikke bruker.** Krever `npm run migrate` (migrering 036).

**Nytt**
- **Innstillinger → Visning.** Notestativet og live-visningen har vokst mye,
  og en menighet som bare bruker PDF-noter satt igjen med en rad knapper de
  aldri rører. Nå kan admin skru av det organisasjonen ikke bruker:

  *I Notestativet:* tegning og notater på arkene, autoscroll, programpanelet,
  lenken til presentasjonsvisning.

  *I live-visningen:* «Ferdig ca.» og rute-status, nedtelling per punkt,
  notatfeltene, fremdriftslinjen.

**Verdt å vite**
- **Alt står på fra start**, så en oppgradering endrer ingenting for dem som
  er fornøyde i dag.
- **Kun det som ALLTID er synlig har fått en bryter.** Ting som allerede
  skjuler seg selv når det ikke er noe å vise — akkordverktøyene uten
  akkordark, sideviseren med bare én side, «kun mine punkter» uten
  rollemerking, øvingsspor uten lydfiler — står bevisst ikke i listen. En
  bryter for noe som allerede er borte er bare enda et valg å ta stilling til.
- Valget gjelder hele organisasjonen og settes av admin, ikke per person.
  Det er organisasjonen som avgjør hva den bruker.

**Rettet**
- Tenant-oppslaget lister kolonnene sitt eksplisitt, så de nye
  visningsvalgene ble hentet som `undefined` selv om databasen hadde riktige
  verdier — alt så avskrudd ut ved første forsøk. Funnet ved å faktisk åpne
  siden og se at ingen avkrysning var satt.

## 1.20.0 – 25. august 2026

**Matrise, flerspors øvingslyd og arrangementer** — de tre siste hullene mot
Planning Center-paritet. Krever `npm run migrate` (migrering 034 og 035).

**Nytt**
- **Bemanningsmatrise** under «Matrise»: alle kommende møter side om side,
  med roller som rader. Hull er markert i rødt og telles opp øverst, og en
  fordelingsoversikt viser hvem som står oppført oftest i perioden. Å se
  mønsteret — hull som gjentar seg, folk som brukes for mye — er umulig når
  man ser ett møte om gangen, som er alt appen kunne før.
- **Flere lydspor i takt.** Last opp klikkespor og stems hver for seg, gi dem
  navn («Klikk», «Bass», «Full mix»), og spill dem sammen med ett trykk. Hvert
  spor kan dempes for seg, så du kan øve med klikk uten bass, eller bare vokal.
- **Arrangementer.** Samme sang i flere versjoner — «Akustisk», «Full band» —
  hver med egen toneart, tempo, taktart, akkordark og **spillerekkefølge**.
  Velg arrangement på møtepunktet, så viser Notestativet akkurat den versjonen.
- **Spillerekkefølge.** Skriv «Intro, Vers 1, Refreng, Vers 2, Refreng, Bro,
  Refreng», så settes arket sammen i den rekkefølgen — med refrenget gjentatt
  der det faktisk gjentas, i stedet for at man må bla fram og tilbake.

**Verdt å vite**
- **Arven går nå i tre lag: punkt → arrangement → sang.** Det du setter på
  møtepunktet vinner alltid, deretter arrangementet, og til slutt sangens
  standard. Et tomt felt arver videre nedover, slik at en rettelse på sangen
  fortsatt slår gjennom der ingen har overstyrt.
- Sletter du et arrangement, blir historiske møter stående og faller tilbake
  på sangens eget ark — de blir ikke tomme.
- Et navn i spillerekkefølgen som ikke finnes i arket hoppes over, og treffer
  ingenting av sekvensen, brukes arket slik det står. En skrivefeil skal ikke
  tømme skjermen midt i en sang.
- Lydsporene dras tilbake i takt hvis de driver fra hverandre. Nettleseren
  garanterer ikke at flere lydfiler holder følge, og et klikkespor som ligger
  etter bassen er verre enn ikke noe klikkespor. Demping settes som volum 0,
  ikke pause — et pauset spor ville sakket akterut.

## 1.19.0 – 24. august 2026

**Bytteforespørsler.** Krever `npm run migrate` (migrering 033).

**Nytt**
- **«Be om bytte».** Kan du ikke ta en vakt likevel, legger du den ut selv i
  stedet for at admin må finne en erstatter. Du kan skrive en kort grunn, og
  du kan trekke forespørselen igjen.
- **«Jeg tar den».** De som kan fylle rollen får vakten opp på møtesiden og
  kan overta med ett trykk. Vakten flyttes automatisk, og den nye personen
  får spørsmålet «kan du ta dette?» på vanlig måte — man arver ikke
  forgjengerens svar.
- **Varsler til rett folk.** Når noen trenger avløser, varsles de som faktisk
  kan fylle rollen, pluss admin og ansatt. Når vakten er overtatt, får
  avsenderen og de ansvarlige beskjed. Hele menigheten varsles ikke — det
  ville bare lært folk å ignorere bjella.

**Verdt å vite**
- **Bare de som kan rollen får overta.** Utvalget er det samme som
  «Foreslå bemanning» bruker: rollen må stå som «vanlig rolle» på personen,
  de kan ikke allerede være satt opp på møtet, og de kan ikke ha meldt seg
  utilgjengelig den datoen. Ellers kunne hvem som helst tatt en teknisk vakt
  de ikke kan utføre.
- **To personer kan ikke ta samme vakt.** Overtakelsen krever i databasen at
  vakten fortsatt står som åpen, og hele byttet skjer i én transaksjon.
  Trykker to samtidig, vinner én, og den andre får «noen andre rakk den
  først» — i stedet for at begge tror de har den. Dette er testet med to
  reelle samtidige overtakelser.
- Du kan be om bytte uansett om du har svart ja, nei eller ikke svart ennå.

## 1.18.0 – 24. august 2026

**Enklere å navigere.** Ingen migrering nødvendig.

**Nytt**
- **Møtemeny på alle møtesidene.** Øverst på et møte ligger nå Oversikt,
  Notestativ, Live, Styring, Rediger og Program som faner, med den du står på
  markert. Før måtte du innom møtesiden hver gang du skulle et annet sted —
  sidene lenket ulikt til hverandre (styringssiden hadde seks snarveier,
  live-visningen én, presentasjonsvisningen ingen).
- **Notestativ og Live lenker nå til hverandre**, og Live lenker til Styring
  for dem som har tilgang. På disse mørke avviklingsflatene ligger lenkene i
  den eksisterende knapperaden i stedet for som en egen meny — de skal ikke
  ta plass fra noten under en gudstjeneste.

**Forbedret**
- **Sangbiblioteket er flyttet ut av «Innstillinger»** og opp på toppnivå ved
  siden av møtene. Det er innhold du er innom hver uke, ikke en innstilling du
  setter én gang — og nedtrekket rommet ni ting som blandet daglig bruk med
  engangsoppsett.

**Verdt å vite**
- Menyen viser bare det du faktisk har tilgang til: et menig medlem ser
  Oversikt, Notestativ og Live, mens admin/ansatt/møteleder i tillegg får
  Styring, Rediger og Program. En lenke som bare fører til en avvisning er
  verre enn ingen lenke.
- Definisjonen ligger ett sted (`views/partials/moteNav.ejs`), slik at
  sidene ikke kan komme i utakt igjen.

## 1.17.1 – 24. august 2026

**Nytt**
- **«Rediger møteplan»-knapp** på møtesiden, rett under «Åpne notestativ».
  Vises kun for dem som faktisk har tilgang til å endre møtet (admin, ansatt
  og møteleder) — samme nivå som selve redigeringssiden krever, slik at ingen
  får en knapp som bare fører til en avvisning.

**Forbedret**
- **«Fant ikke filen på disk» sier nå HVOR appen lette.** Feilen skrives til
  serverloggen med full sti og systemets feilkode. Uten det er en fil som
  bare mangler i produksjon nesten umulig å feilsøke uten å sitte ved
  serveren.

## 1.17.0 – 24. august 2026

**Import av akkordark fra nettet.** Ingen migrering nødvendig.

**Nytt**
- **Lim inn fra Ultimate Guitar og lignende.** De fleste akkordark på nettet
  har akkordene på egne linjer OVER teksten, ikke i klammer inni den. Lim
  teksten rett inn i akkordark-feltet på sangen, så oppdager appen formatet
  og tilbyr å gjøre det om. Etterpå kan alle transponere sangen, se den i
  Nashville-tall og få gitargrep — akkurat som et ark du har skrevet selv.
- Seksjoner som `[Verse 1]` eller `Chorus:` blir til overskrifter, og rene
  mellomspill-linjer beholdes som akkorder uten tekst.

**Verdt å vite**
- **Konverteringen skjer ikke automatisk.** Knappen dukker bare opp når
  teksten faktisk ser ut til å være i det formatet, og «Angre» ligger klar
  til du lagrer. Å avgjøre hva som er en akkordlinje er en kvalifisert
  gjetning, og den kan bomme på uvanlige oppsett — da skal du kunne se det
  og gå tilbake.
- Gjenkjenningen sjekker akkordkvaliteten mot kjente byggeklosser, ikke bare
  «starter på A–G». Ellers ville vanlige tekstlinjer som begynner på
  «Bad …», «Cause …» eller «Age …» blitt lest som akkorder. Alle disse
  ligger i testene.
- Står en akkord midt inne i et ord i kilden, blir den stående der. Vi gjetter
  ikke på nærmeste ordgrense — det ville flyttet akkorder brukeren har
  plassert med vilje.

## 1.16.1 – 24. august 2026

Deploy-sikring før de sju nye versjonene settes i drift. Alle migreringene
ble kjørt mot en **tom** database og resultatet sammenlignet med en base som
hadde vokst gradvis — for å være sikker på at en ny kunde og en eksisterende
kunde ender opp med nøyaktig samme skjema.

**Rettet**
- **Skjemadrift på `idx_meetings_ekstern`.** Indeksen skal dekke
  `(tenant_id, ekstern_nokkel)`, og gjør det på en frisk installasjon — men
  på installasjoner som kjørte migrering 016 i en tidligere utgave dekket den
  bare `tenant_id`. Årsaken er at 016 ble endret ETTER at den var kjørt, og
  migreringer spores på filnavn, så endringen ble en stille no-op. Migrering
  032 retter det, og gamle og nye installasjoner er nå identiske (verifisert
  med skjema-sammenligning: 426 linjer, ingen forskjell). Kun ytelse var
  berørt — kalenderimporten ga riktige svar, men leste flere rader enn nødvendig.
- **Rollemerking forsvant ved gjenbruk av kjøreplan.** Tabellene og
  hjelpefunksjonene fantes fra 1.14, men var aldri koblet til: lagret du en
  merket kjøreplan som mal, satte den inn igjen, eller kopierte fra et annet
  møte, forsvant merkingen stille. Nå følger den med alle tre veiene —
  testet hele runden merk → mal → import.

**Forbedret**
- **Bemanningsforslaget viser nå begrunnelsen**, ikke bare navnet:
  «Sound: Mari Lund — sist 2026-07-05». Et forslag uten begrunnelse er
  «stol på maskinen»; med den kan man selv vurdere om det stemmer.
- Sangbiblioteket sier «Aldri brukt» i stedet for «Brukt 0 ganger».
- Notestativet forklarer hvorfor toneartvelgeren mangler når sangen ikke har
  noen toneart satt.

**Verifisert i denne runden** (ingen endring nødvendig): en helt fersk
installasjon starter, bootstrapper master-admin fra `.env` og svarer på
`/`, `/master` og ukjent organisasjon (404); PDF-programmet genereres;
ICS-feeden er intakt; alle fire CSV-eksportene svarer; live-styringen
fungerer. Ingen manglende oversettelsesnøkler i noen mal.

## 1.16.0 – 24. august 2026

**Sangrapport og CCLI-grunnlag** — fase 7, siste punkt på veikartet.
Ingen migrering nødvendig.

**Nytt**
- **Sangrapport** under Innstillinger → Sanger: hvilke sanger dere har brukt
  i en periode, hvor mange ganger, og på hvilke datoer — med artist og
  CCLI-nummer. Standardperioden er siste tolv måneder, som er den vanlige
  CCLI-syklusen.
- **CSV-nedlasting** av rapporten, med semikolon og BOM slik at norsk Excel
  åpner den riktig med én gang — samme format som resten av eksporten.

**Verdt å vite**
- Rapporten sier fra hvis noen sanger i perioden **ikke** er koblet til
  biblioteket. De har verken forfatter eller CCLI-nummer og kan derfor ikke
  rapporteres — en rapport som stilltiende manglet data ville vært verre enn
  ingen rapport.
- Datolisten bygges i appen, ikke med `GROUP_CONCAT`. Den har en grense på
  1024 tegn, og en sang brukt ofte nok gjennom et år ville fått listen
  avkortet uten noe varsel.

---

Med dette er hele veikartet gjennomført: sangbibliotek (1.10), ChordPro og
transponering (1.11), autoscroll/fotpedal/presentasjonsvisning (1.12), egen
toneart per person (1.13), rollespesifikk live-visning (1.14),
auto-planlegging (1.15) og sangrapport (1.16).

## 1.15.0 – 24. august 2026

**Auto-planlegging av frivillige** — fase 6, og siste post på veikartet.
Krever `npm run migrate` (migrering 031).

**Nytt**
- **«Foreslå bemanning».** Én knapp i møteredigeringen fyller de tomme
  rollene med forslag. Forslaget tar hensyn til hvem som har rollen som
  «vanlig rolle», hvem som er ledig den datoen, og hvem som har stått
  oppført sjeldnest.
- **Rotasjon som faktisk fordeler.** Den som ikke har stått oppført på lengst
  tid foreslås først, og en som aldri har stått oppført går aller først —
  ellers ville en ny frivillig aldri blitt foreslått. Ved likt teller hvor
  mange ganger man har stått det siste halvåret.
- **Sier fra om det den ikke fikk til.** Finnes det ingen kandidat til en
  rolle, står det hvilken — som regel fordi ingen har fått den som «vanlig
  rolle» ennå.

**Verdt å vite**
- **Ingenting lagres automatisk.** Forslaget spilles inn i skjemaet, du kan
  fjerne og endre fritt, og må trykke «Lagre bemanning» selv. For en
  frivillighetsbasert menighet handler «hvem passer det for akkurat nå» om
  mer enn det databasen vet.
- Roller som allerede har noen på seg røres ikke — forslaget fyller hull,
  det overstyrer aldri et valg noen har tatt.
- Ingen foreslås to steder i samme møte, og ingen som har meldt seg
  utilgjengelig den datoen foreslås.
- Funksjonen bygger på «vanlige roller» under Personer. Den tabellen har
  ligget i databasen siden i vår uten å bli brukt til noe — nå gjør den nytte.

## 1.14.0 – 24. august 2026

**Rollespesifikk live-visning** — fase 5 av veikartet, ShowFlo-delen.
Krever `npm run migrate` (migrering 030).

**Nytt**
- **Merk hvem hvert punkt angår.** I møteredigeringen kan hvert kjøreplanpunkt
  merkes med bemanningsrollene som har noe å gjøre der — en sang trenger
  kanskje både lyd, tekst på skjerm og lovsangsleder. Merkingen vises som små
  merker i kjøreplanen, så du ser den uten å åpne skjemaet.
- **«Kun mine punkter» i live-visningen.** Lydteknikeren slipper å lete etter
  sine egne punkter i en lang liste — ett trykk, og listen viser bare det som
  angår dem. Valget huskes i nettleseren.
- **Rollemerker i listen** også når du ser alt, slik at det er tydelig hvem
  hvert punkt gjelder.

**Verdt å vite**
- **Et punkt uten merking angår alle.** Det er det viktige standardvalget:
  bønn, velkomst og nattverd trenger ingen merking, og en menighet som aldri
  merker noe opplever at alt fungerer akkurat som før.
- Knappen «kun mine punkter» dukker bare opp når det finnes noe å filtrere på
  — altså når minst ett punkt er merket og du selv står oppført på en rolle.
  Ellers ville den bare vært en knapp som ikke gjorde noe.
- Filtreringen skjer i nettleseren, så av/på er umiddelbart. Alle med tilgang
  til møtet kan uansett se hele kjøreplanen; dette er en lesehjelp, ikke en
  tilgangsbegrensning.

## 1.13.0 – 24. august 2026

**Egen toneart per person** — fase 4 av veikartet.
Krever `npm run migrate` (migrering 029).

**Nytt**
- **Din egen lesetoneart per sang.** Velg toneart i Notestativet og trykk
  «Husk for meg», så åpnes den sangen alltid i din toneart — også neste gang
  menigheten setter den opp. Preferansen er privat, akkurat som notatene og
  merknadene dine.
- **Capo-hint.** Leser du i en annen toneart enn bandet spiller i, står det
  tydelig hvilket bånd capoen skal på: «🎸 Capo 2 · Bandet spiller i A».
  Uten dette ville funksjonen vært en felle — man kunne stått og spilt i feil
  toneart uten å skjønne hvorfor. Er avstanden for stor til at capo hjelper,
  sier den bare hva bandet spiller i.

**Verdt å vite**
- Dette endrer bare hva DU leser, aldri hva bandet spiller. Skal hele
  gruppa bytte toneart, settes det fortsatt på sangen i møtet.
- Preferansen henger på sangen i biblioteket, ikke på møtet — capoen din står
  på samme sted hver gang. Punkter som ikke er koblet til biblioteket kan
  derfor ikke huske en toneart, og knappen vises ikke der.

## 1.12.0 – 24. august 2026

**Autoscroll, fotpedal og presentasjonsvisning** — fase 3 av veikartet, og
siste del av OnSong-pakken. Ingen migrering nødvendig.

**Nytt**
- **Autoscroll.** Start rullingen og still farten med skyvebryteren, så
  ruller arket av seg selv mens du spiller. Tar du tak i siden selv, stopper
  den umiddelbart — de to skal ikke kjempe mot hverandre. Stopper også av seg
  selv når du når bunnen.
- **Fotpedal og piltaster.** Piltaster og Page Up/Down blar mellom sider i et
  flersides notark, eller flytter deg et skjermbilde av gangen i et tekstark.
  De fleste bluetooth-sidepedaler later som de er et tastatur, så de virker
  uten noe ekstra oppsett. Skriver du i et notatfelt, flytter piltastene
  markøren som normalt.
- **«Ta styringen» virker nå også for tekstark.** Tidligere fantes knappen
  bare for flersides bilder. Nå synkes også hvor langt ned i sangen lederen
  er, slik at hele bandet følger med gjennom et langt akkordark.
- **Presentasjonsvisning** for skjerm nummer to: én sang om gangen, stor
  skrift, ingen knapper. Åpnes i egen fane du selv drar over på en TV eller
  projektor. Følger automatisk den som leder — og er ingen leder satt,
  følger den «spilles nå» fra live-styringen.

**Verdt å vite**
- Presentasjonsvisningen er ikke ekte skjermspeiling (AirPlay/Chromecast) —
  en nettside kan ikke bestemme hvilken fysisk skjerm den vises på. Det er en
  helt vanlig fane som holder seg synkron av seg selv.
- Lederens posisjon sendes som «hvilken sang, og hvor langt ned i den» —
  ikke som en andel av hele siden. En sideandel ville sklidd ut så snart to
  enheter har ulik skjermstørrelse; dette treffer likt på telefon og nettbrett.
- Posisjonsoppdateringene går i en egen, lett kanal som ikke rører databasen.
  Full statusoppdatering gjør ett databaseoppslag per tilkoblet enhet, og det
  tåler ikke å kjøres flere ganger i sekundet mens noen ruller.

**Rettet**
- Live-visningen på storskjerm ville blitt blank hver gang en musiker rullet
  i akkordarket sitt, fordi den leste posisjonsmeldingene som «møtet har ikke
  startet». Meldingene er nå merket med type, og live-visningen ser bort fra
  dem. Testet med live-visningen åpen mens posisjonen ble sendt.

## 1.11.0 – 24. august 2026

**Tekstbaserte akkordark med transponering** — fase 2 av veikartet. Ingen
migrering nødvendig (kolonnen kom i 1.10.0).

**Nytt**
- **Akkordark som tekst (ChordPro).** I sangbiblioteket kan du lime inn eller
  skrive akkordarket som vanlig tekst: `[G]Bless the [C]Lord`. Akkordene
  plasseres automatisk over riktig stavelse i Notestativet.
- **Transponering med ett klikk.** Velg toneart i Notestativet, så regnes hele
  arket om. Setter dere en annen toneart på sangen for akkurat dette møtet,
  åpnes arket **allerede transponert** dit — bandet trenger ikke gjøre noe.
- **Nashville-tall.** Bytt til tallvisning (1, 4, 5, 6m) i stedet for akkorder.
  Tallene er de samme uansett hvilken toneart dere spiller i.
- **Gitargrep.** Slå på grep-stripen for å se fingersetting for akkordene i
  bruk — i tonearten dere faktisk spiller, ikke den arket er skrevet i.
  Åpne grep der de finnes, ellers barré.
- **Bare tekst.** Skjul akkordene helt, for de som bare skal ha teksten.

**Verdt å vite**
- Akkordarket skaleres automatisk til skjermbredden, slik at linjene ikke
  brytes. Bryting ville flyttet akkordene ut av stilling over teksten — og et
  nettbrett på notestativet er nettopp en smal skjerm.
- Ukjente ChordPro-direktiver (`{start_of_chorus}` o.l. fra andre programmer)
  fjernes stille i stedet for å vises som tekst midt i sangen.
- Musikkteorien har fått en egen regresjonstest (`npm run test-chordpro`,
  136 sjekker). Det er den ene delen av appen der en feil er lett å innføre og
  vanskelig å se: et ark som viser «A#m7» i stedet for «Bm7» ser helt normalt
  ut helt til noen står midt i en sang.

**Rettet**
- `hidden` virket ikke på elementer som samtidig fikk `display` fra en klasse
  — nettleserens egen regel taper mot en klasseregel. Programpanelet i
  Notestativet lå derfor synlig uansett om man hadde slått det av.

## 1.10.0 – 24. august 2026

**Sangbibliotek** — første steg mot full Planning Center-/OnSong-paritet.
Krever `npm run migrate` (migrering 028).

**Nytt**
- **Sanger er nå gjenbrukbare.** Under Innstillinger → Sanger ligger
  organisasjonens eget sangbibliotek: tittel, artist, CCLI-nummer,
  standard toneart/tempo/taktart, og akkordark + øvingsspor lastet opp
  **én gang**. Når sangen settes opp på et møte, følger filene automatisk
  med — ingen ny opplasting hver uke.
- **Sangvelger i møteredigeringen.** Punkter av typen «Sang» får et søkefelt
  mot biblioteket. Velger du en sang, settes tittelen automatisk og punktet
  kobles til biblioteket.
- **Toneart per gang.** Et møtepunkt kan overstyre sangens standard
  toneart/tempo/taktart for akkurat den søndagen. Lar du feltet stå tomt,
  arves sangens verdi — og den arvede verdien vises som grå hjelpetekst i
  feltet, slik at du ser hva som gjelder uten å gjette. Endrer du sangens
  standard senere, slår det gjennom overalt der ingen har overstyrt.
- **Bruksstatistikk.** Biblioteket viser hvor mange ganger hver sang har
  vært brukt og når den sist var i bruk, og hver sang har en liste over
  møtene den har vært med på. Dette er grunnlaget for CCLI-rapport senere.
- **Arkivering.** Sanger dere har lagt bort kan arkiveres i stedet for å
  slettes — de forsvinner fra søket, men historikken består.

**Verdt å vite**
- Å slette et møte rører **aldri** bibliotekets filer, og å slette en sang
  fra biblioteket rører aldri historiske møter: punktet blir stående med
  tittelen sin som vanlig tekst, bare uten koblingen. Begge deler er
  testet med faktisk opplasting, sletting og kontroll av disk og database.
- Musikere (rollen «medlem») kan lese sangens akkordark gjennom
  Notestativet på et møte de har tilgang til, uten å ha tilgang til selve
  bibliotek-administrasjonen.

## 1.9.2 – 24. august 2026

En brukervennlighetsgjennomgang — gikk selv gjennom skjermene som en
frivillig og en admin ville gjort, og rettet det som var uklart eller i
veien. Ingen nye funksjoner.

**Forbedret**
- **«Åpne notestativ»-knappen** hadde ingen forklaring på hva den faktisk
  var — forvirrende for alle som ikke har sett funksjonen før, uansett
  hvilken rolle de er satt opp med. Fikk en kort undertekst: «For deg som
  skal spille — akkordark, noter og øvingsspor.»
- **Toneart/tempo/taktart-feltene** i møteredigeringen ble vist for
  ALLE punkttyper — også Pause, Bønn og Annonsering, der de ikke gir
  mening. Vises nå kun når punktet faktisk er en sang, og
  oppdateres live med én gang admin bytter type i nedtrekksmenyen (både
  ved redigering av et eksisterende punkt og når man legger til et nytt).
- **Manglende personvern-forklaring på merknadene** i Notestativet — man
  tegner og skriver notater rett på et akkordark uten noen indikasjon på
  om det er privat eller delt med bandet. Lagt til en tydelig, liten
  påminnelse: «🔒 Bare du ser det du tegner og skriver her.»
- **Uventet hopp i visningen** når Notestativet lastes: siden rullet
  automatisk til «spilles nå»-sangen med det samme, FØR brukeren i det
  hele tatt fikk sett toppen av siden (med Program/Lys modus/Til møtet-
  knappene). Ruller nå bare når sangen faktisk BYTTES mens man ser på
  siden — ikke ved første tilkobling.
- **Et ødelagt bilde-ikon** i stedet for logoen når en kundes logo-URL av
  en eller annen grunn ikke laster (feil lenke i innstillingene, en
  slettet fil hos kunden osv.) — vist på ALLE sider, for alle besøkende.
  Faller nå automatisk tilbake til samme diskré prikk som når ingen logo
  er satt i det hele tatt.

## 1.9.1 – 24. august 2026

En egen bug- og sammenhengsgjennomgang av 1.9.0 — ingen nye funksjoner,
kun feil funnet ved faktisk testing (ikke bare kodelesing) av hvordan de
nye delene spiller sammen med resten av appen.

**Rettet**
- **Foreldreløse filer ved sletting.** Å slette et møte eller et enkelt
  punkt (sang/tale/...) fjernet raden i databasen (via kaskade), men
  aldri selve filen på disk — akkordark, noter og lydspor ble liggende
  igjen for alltid uten at noe i appen lenger visste de fantes. Testet
  konkret: lastet opp en fil, slettet punktet/møtet, bekreftet at filen
  faktisk forsvant fra disk denne gangen.
- **Kjøreplan-type alltid på norsk over sanntidskanalen.** «Spilles nå»-
  visningen, listevisningen og det nye programpanelet i Notestativet fikk
  typenavnet («Sang», «Tale» ...) fra WebSocket-en, som ALLTID sendte
  norsk — uavhengig av brukerens eget språkvalg, i motsetning til resten
  av siden. Fikset ved å sende brukerens faktiske språk med i
  sanntidsmeldingen. Testet med både en norsk og en engelsk bruker
  tilkoblet samme møte samtidig — riktig språk til riktig bruker.
- Som en direkte følge av forrige punkt: ikon-oppslaget for kjøreplan-
  typer (♪, 🗣, 🙏 ...) var koblet til akkurat den norske visningsteksten
  («Sang» → ♪). Skilt fra hverandre — ikonet velges nå ut fra en egen,
  språkuavhengig nøkkel, ikke den oversatte teksten som nå kan komme i
  hvilket som helst av appens 8 språk.
- Et hardkodet norsk «nå» i live-visningens «Sang nå»-etikett, uavhengig
  av språkvalg — funnet ved samme gjennomgang, lagt til som egen
  oversettelsesnøkkel i alle 8 språk.
- En 404 («fant ikke filen») fra vedlegg-serveringen arvet SUKSESS-
  responsens `Cache-Control: max-age=3600` — en forbigående feil (f.eks.
  filen midlertidig utilgjengelig) ble værende i nettleserens cache i en
  hel time selv etter at filen ble tilgjengelig igjen. 404-responsen
  overstyrer nå til `no-store`. Bekreftet med faktiske HTTP-kall: suksess
  cacher fortsatt normalt, en ekte 404 gjør det ikke lenger.

**Bekreftet i orden ved samme gjennomgang** (ingen endring nødvendig):
dra-og-slipp-sortering av notark-sider slår faktisk gjennom til
rekkefølgen i Notestativet; leder/følger-sidesynk fungerer korrekt med to
reelt innloggede brukere samtidig, inkludert at en ikke-leder blir avvist
med 409 om de prøver å bla; Notestativet på mobilskjerm (verktøylinje,
sideviser, programpanel) uten overflow eller for små trykkmål.

## 1.9.0 – 24. august 2026

Bygger videre på Notestativet fra 1.8.0.

**Nytt**
- **Tempo og taktart per sang**, vist som badge på sangkortet i
  Notestativet med en rolig pulserende prikk i sangens faktiske tempo
  (kun visuelt — ingen lyd, for ikke å kollidere med selve musikken).
  Samme felt som toneart: satt på kjøreplanpunktet, tas med i maler og
  møtekopiering.
- **Frihåndsmerknader på akkordark/noter** — tegn med penn eller
  merketusj, sett notatpunkter med tekst rett på arket, viskelær for å
  fjerne igjen. Autolagres per bruker, alltid private (samme prinsipp som
  de eksisterende notatfeltene), aldri synlig for andre.
- **Flersides notark** — sider vises nå med sideviser (forrige/neste,
  «Side X av Y») i stedet for alle under hverandre, og kan sorteres med
  dra-og-slipp i redigeringsvisningen.
- **«Ta styringen»**: én person kan lede sidebláttering for et flersides
  notark, og resten av bandet følger automatisk med i sanntid — praktisk
  når ikke alle kan bla selv midt i et stykke. Alle kan ta over, alle kan
  velge å bla selv i stedet. Rent forbigående tilstand (ikke lagret i
  databasen), nullstilles ved serverrestart.
- **Programmet ved siden av notene** — en valgfri, sammenslåelig rute i
  Notestativet som viser hva som spilles nå og hva som er neste, hentet
  fra samme sanntidskilde som selve live-visningen, med lenke til å åpne
  den fulle live-visningen i eget vindu ved behov.
- **2× avspillingshastighet** på øvingsspor, for rask gjennomlytting.

**Rettet**
- En reell krasjfeil i Notestativet: gjenopprettede merknader på et
  akkordark som ikke var den først viste siden, ble tegnet inn i et
  usynlig 0×0-hjørne av kartet (fordi skjulte sider ikke har noen
  skjermstørrelse), og forsvant dermed for godt etter en sideoppfriskning
  — funnet ved faktisk å laste inn, lagre, oppfriske og navigere mellom
  sider, ikke bare ved å lese koden.
- Et ett-fingers sveip for å bla side ble ved en feil tolket som en
  sidebytting midt i en tegnet strek, siden begge lyttet på samme
  pekerhendelser på samme flate. Sveip er nå to-fingers, slik at
  frihåndstegning med én finger/penn aldri kolliderer med sidenavigasjon.

## 1.8.0 – 24. august 2026

**Nytt**
- **Notestativ** (Music Stand) — en egen visning for musikerne, tilsvarende
  Planning Center sin Music Stand. Sangene i møtet vises med toneart,
  akkordark/noter (PDF eller bilde, vist innebygd) og øvingsspor (lyd), og
  kortet for sangen som spilles akkurat nå markeres automatisk — samme
  sanntidsmekanisme som live-visningen. Åpen for alle roller, ikke bare
  admin/ansatt, siden musikere ofte bare er «medlem».
- **Toneart per sang**, satt på selve kjøreplanpunktet (samme sang kan
  synges i ulik toneart fra gang til gang). Tas med når kjøreplanen lagres
  som mal eller kopieres fra et annet møte.
- **Vedlegg på kjøreplanpunkter** — PDF, bilde eller lydfil, maks 20 MB.
  Lagres utenfor `public/`, servert via en egen autentisert rute som slår
  opp filbanen fra databasen, aldri fra noe i URL-en. Filinnholdet
  signatursjekkes for PDF og bilde (starter filen faktisk med det
  filendelsen sier?), ikke bare filtype og oppgitt Content-Type.

## 1.7.0 – 23. august 2026

Fem av punktene i `MANGLER.md` er nå bygget.

**Nytt**
- **Bekreft eller meld avbud.** Er du satt opp på et møte, ligger «Din
  oppgave» øverst på møtesiden med to knapper og plass til en kort beskjed.
  Avbud varsler admin og ansatt med én gang; bekreftelser gjør det ikke —
  en bjelle full av «ja» gjør at man slutter å se på den. Svaret vises som
  et merke på navnet i bemanningslista, med tegn og forklaring i tillegg
  til farge.
- **E-postpåminnelse før møtet.** Stilles inn per organisasjon under
  E-post, standard tre dager før. Én e-post per person per møte, flere
  roller samles i én, og de som har meldt avbud slipper. Mangler
  organisasjonen en adresse å lenke til, hoppes den over med en tydelig
  melding i loggen i stedet for å sende en lenke som ikke virker.
- **Eksport av data.** CSV for personer, møter, bemanning og kjøreplaner
  under Innstillinger → Eksport. Kun for admin, og private notater er
  bevisst utelatt — de tilhører den enkelte, ikke organisasjonen.
- **Sikkerhetskopi.** `scripts/backup.sh` tar en full, komprimert dump og
  rydder gamle kopier. Klar for cron; oppskrift står i skriptet.
- **Legg til på hjemskjerm.** Hver organisasjon får sitt eget manifest med
  eget navn, farge og logo.

**Rettet**
- **Svar på tildeling overlevde ikke at bemanningen ble lagret.** Lagringen
  sletter og setter inn alt på nytt, så et «jeg kommer» forsvant hver gang
  noen andre ble lagt til i en helt annen rolle. Svarene bevares nå.
- **Språkfiler lastes automatisk ved endring.** `node --watch` følger ikke
  med på JSON, så en rettet oversettelse krevde full omstart — og gjorde man
  ikke det, viste appen nøkkelnavn i stedet for tekst.

## 1.6.0 – 23. august 2026

**Nytt**
- **Seks nye språk:** svensk, dansk, polsk, ukrainsk, spansk og tysk, i
  tillegg til norsk og engelsk. Hver enkelt velger sitt eget under
  profilknappen. De seks nye bør leses gjennom av en som har språket som
  morsmål før de brukes i salg — se `MANGLER.md`.
- **Glemt passord.** Frivillige kan be om en ny passordlenke selv, i stedet
  for at en administrator må gjøre det. Skjemaet svarer likt uansett om
  e-posten finnes, så det kan ikke brukes til å kartlegge hvem som har
  konto, og det er begrenset til fem forsøk i timen per adresse. Har
  organisasjonen ikke satt opp e-post, sies det rett ut i stedet for å love
  en e-post som aldri kommer.
- **`MANGLER.md`** — ærlig oversikt over hva tjenesten ennå ikke har.

**Sikkerhet**
- **Tofaktor kunne omgås ved å sette nytt passord.** Lenken for å sette
  passord logget brukeren rett inn, uten å be om koden fra
  autentiseringsappen. En kapret e-postkasse er nøyaktig det tofaktor skal
  beskytte mot, så dette gjorde andrefaktoren virkningsløs for alle som
  hadde den på. Nå må koden oppgis også der.

## 1.5.5 – 23. august 2026

**Nytt**
- **Gjenopprettingsverktøy for master-admin** (`scripts/master-admin.js`).
  Master-admin har ingen over seg som kan låse opp kontoen eller sette nytt
  passord, og det finnes ingen «glemt passord». Verktøyet viser status,
  låser opp etter for mange forsøk, setter nytt passord og slår av tofaktor.
  Kjøres på serveren, der det uansett kreves full tilgang.

**Rettet**
- **Master-admin sin e-post slås nå opp uavhengig av store og små
  bokstaver.** Innloggingen gjorde e-posten om til små bokstaver, mens
  oppstarten lagret den slik den sto i `.env`. På en case-sensitiv
  databasekollasjon ville de to aldri møttes.

## 1.5.4 – 23. august 2026

**Endret**
- **Livestyringen er oversatt.** Den var eneste gjenværende skjerm med fast
  norsk tekst.
- **Punkttyper følger språket** — «Sang» blir «Song», «Nattverd» blir
  «Communion» og så videre.
- **Datoer følger språket.** Engelsk viser nå «Sunday, 23 August 2026» i
  stedet for den norske formen. PDF, ICS og e-post bruker fortsatt norsk,
  siden de lages uten en innlogget bruker å hente språk fra.

**Rettet**
- Programsiden feilet etter datoendringen, fordi den rendres utenfor den
  vanlige forespørselen og ikke fikk oversetteren med seg.

## 1.5.3 – 23. august 2026

Oppfølging av sikkerhetsgjennomgangen: appen sier nå selv fra om de to
oppsettsfeilene som ellers er usynlige i drift.

**Sikkerhet**
- **Oppdager en proxy som mangler `X-Forwarded-Proto`.** Uten den headeren
  tror appen at all trafikk er HTTP, og sesjonscookien blir aldri merket
  Secure — alt ser ut til å virke, cookien mangler bare beskyttelsen sin.
  Appen advarer nå i loggen, med den nøyaktige nginx-linjen som mangler.
- **Advarer når `KRYPTERINGSNOKKEL` ikke er satt.** Da brukes
  SESSION_SECRET til å kryptere lagrede hemmeligheter, og bytter du
  SESSION_SECRET senere blir SMTP-passord og SSO-nøkler uleselige.
  Advarselen kommer nå før det skjer, ikke som en feilsøkingsrunde etterpå.

## 1.5.2 – 23. august 2026

Full gjennomgang av feil og sikkerhet. Tre reelle sårbarheter funnet og
rettet, i tillegg til en manglende bremse på chatten.

**Sikkerhet**
- **Stored XSS rettet.** Personnavn ble skrevet urenset inn i en
  `<script>`-blokk på møteredigeringen. Et navn som inneholdt
  `</script>` brøt ut av taggen og kunne kjøre kode hos alle som åpnet
  siden — i praksis en vei for en «ansatt» til å handle som «admin».
  All JSON som havner i script-blokker escapes nå.
- **Åpen viderekobling rettet.** «Tilbake»-adressen ble bare sjekket med
  «begynner med skråstrek», og `//annet-domene.no` slapp gjennom som en
  protokoll-relativ URL rett ut av tjenesten.
- **Live-visningen sjekker nå at brukeren hører til møtets organisasjon**,
  ikke bare at engangsnøkkelen er gyldig. Ikke utnyttbart før, men
  isolasjonen hvilte på en garanti gitt et helt annet sted i koden.
- **Bremse på chatten:** 20 meldinger per minutt per person.

**Verifisert i testen**
- Ingen data lekker eller lar seg endre på tvers av organisasjoner —
  testet med to kunder og alle nye endepunkter.
- CSRF kreves på samtlige 18 skriveendepunkter.
- Rollematrisen holder for admin, ansatt, møteleder og medlem.
- Ugyldige og ondsinnede inndata avvises ryddig, uten serverfeil.
- Ingen SQL bygges med strengsammensetning.
- Tofaktor kan ikke omgås; halvferdig innlogging gir ingen tilgang.
- Kalenderfeed og WebSocket avviser nøkler fra andre organisasjoner.
- Samtidige innleggelser gir fortsatt unik rekkefølge.
- 0 sårbarheter i avhengighetene.

## 1.5.1 – 23. august 2026

**Nytt**
- **Autofullføring for @-omtaler.** Skriv `@` i chatten, i møtebeskrivelsen
  eller i et punktnotat, så kommer en liste over folk i organisasjonen. Velg
  med piltaster eller klikk, så settes navnet inn nøyaktig slik serveren
  kjenner det.
- **@-omtaler i chatten.** Chatten hadde ingen tagge-støtte i det hele tatt.
  Blir du nevnt, får du et eget varsel — også når tråden allerede har et
  ulest varsel liggende.
- **Punkter i kjøreplanen kan endres.** Tittel, type, varighet og notat kan
  redigeres i etterkant. Tidligere kunne punkter bare legges til og slettes,
  så en @-omtale man glemte krevde at hele punktet ble laget på nytt.

**Rettet**
- Møteredigeringen kunne feile med «uventet feil» rett etter at
  autofullføringen ble lagt inn.

## 1.5.0 – 22. august 2026

**Nytt**
- **Møtechat** — én samtale per møte, før og underveis, i stedet for en
  løsrevet Messenger-tråd. Alle med tilgang til møtet ser den og får varsel
  i bjella. Pågående samtale samles i ett varsel, ikke ett per melding.
- **Kjøreplanmaler.** Lagre en kjøreplan som mal og sett den inn i andre
  møter. Malene forvaltes under Innstillinger → Maler.
- **Kopier kjøreplan fra et annet møte.**
- **Dra og slipp** for å endre rekkefølgen på punktene. Opp/ned-knappene
  virker fortsatt.
- **Språkvalg** under profilknappen. Norsk og engelsk følger med; et nytt
  språk legges til ved å droppe en fil i `locales/`.
- **Negativ logo** for mørk bakgrunn, brukt i live-visning og livestyring.

**Rettet**
- Bjella og profilknappen falt ned på egen linje til venstre på mobil, der
  nedtrekkene deres åpnet seg utenfor skjermen og var umulige å bruke. De er
  nå låst øverst til høyre.

**Endret**
- Live-visningens mørke modus er nå ekte svart, ikke en mørk farge — bedre
  på projektor og i nedlyst rom.
- På møtesiden står **Kjøreplan** før **Mine notater**.

## 1.4.0 – 22. august 2026

**Nytt**
- **Varselbjelle** oppe til høyre. Du får beskjed når du settes opp på et
  møte eller tas av det, når noen nevner deg, når nye møter fra kalenderen
  venter på godkjenning, og når et møte forsvinner fra kalenderen.
- **@-omtaler** i møtebeskrivelsen og i notatet på et kjøreplanpunkt. Skriv
  `@navn`, så får personen varsel. De private notatene er holdt utenfor.
- **Profilmeny** med initialene dine, der «Min konto» og «Logg ut» ligger.
  Erstatter «Logget inn som …»-teksten.
- **Livestyring** har fått sin egen fokuserte side, med stort «Nå»-felt,
  klokke og en X for å avslutte. Knappen er nå også synlig fra «Mine møter».
- **Flervalg i møtelista** — huk av flere møter og slett dem i én operasjon.
- **Forventet sluttid** i live-visningen, med melding om dere ligger foran,
  er i rute, eller er på overtid.
- **Lys/mørk modus** i live-visningen.
- Klokka i live-visningen viser nå sekunder.
- Admin kan sette et nytt passord direkte når en person redigeres.

**Rettet**
- Listevisningen i live-visningen kunne stå tom selv om møtet hadde en
  kjøreplan. Listen ble bygget én gang da siden ble lastet, så punkter lagt
  til etterpå kom aldri med. Den oppdaterer seg nå fortløpende.

**Endret**
- Menyen er ryddet: «Roller», «Import», «Personer», «SSO», «E-post»,
  «Merkevare» og «URL» ligger nå samlet under **Innstillinger**.
- «Møter» heter nå «Planlegg møte», og «Kalender» heter «Import».

## 1.3.0 – 22. august 2026

**Nytt**
- **Tofaktor med autentiseringsapp** for alle som logger inn med passord,
  med reservekoder for den som mister telefonen. Også for super-admin.
- Admin kan slå av tofaktor for en bruker som har mistet både telefon og
  reservekoder.
- Møter kan ha en **tittel** i tillegg til datoen, og tittelen hentes med
  fra kalenderimporten.

## 1.2.0 – 21. august 2026

**Nytt**
- **Import fra kalender** (Google, iCloud, Outlook). Møter foreslås
  automatisk og godkjennes av en administrator før de blir synlige.
  Endringer i kalenderen følges opp automatisk hver time.
- Kryptering av lagrede hemmeligheter (SMTP-passord, SSO-nøkler).
- Sperre mot passordgjetting, med automatisk låsing og opplåsing av admin.

**Endret**
- PDF-eksporten bruker nå pdfkit i stedet for Puppeteer — raskere, mindre,
  og uavhengig av hvilken Chrome som ligger på serveren.

## 1.1.0 – 20. august 2026

**Nytt**
- Live-visning med listemodus, fremdriftsindikator og to private
  notatfelt — ett per punkt og ett for hele møtet.
- Egendomene per organisasjon, med egen logo og egne farger.
- SMTP per organisasjon, slik at invitasjoner sendes automatisk.

## 1.0.0 – 19. august 2026

- Første versjon som flerkunde-tjeneste: felles installasjon, egen
  organisasjon per kunde, egne brukere med roller.
