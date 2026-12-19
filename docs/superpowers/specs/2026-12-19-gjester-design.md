# Gjester: personer uten konto, og en lenke til kjøreplanen – design

Godkjent av brukeren i samtalen 5.–19. desember 2026 (valgene står under «Avgjort av brukeren»). Bygges som én versjon.

## Hvorfor

Menighetene har folk med på møtene som ikke er en del av teamet: en gjestetaler, et gjesteband, en som leser. I dag må alle i
bemanningen være en person med konto, så den som planlegger, må enten invitere gjesten (e-post, passord, innlogging) eller la
være å føre dem opp. Og gjesten kan ikke se kjøreplanen eller følge med under møtet uten å logge inn.

Brukeren (5. des): «det må være en mulighet å legge inn typisk talere og andre personer uten at personene har bruker», «navnet
blir lagt til under personer men merket ikke lagt til som bruker og kan velge å invitere», og «dele link public slik at folk kan
se kjøreplan via nettleser og følge live uten å være logget inn». Lenken er for «sluttbrukerne uten noe tilganger, typisk gjester,
personer som er med å bidra» (19. des).

## Mål

1. **Gjester i bemanningen.** Der man setter bemanning (møtets redigering, matrisen, søndagsskolen), kan man skrive et navn som
   ikke finnes og velge «Legg til «Ola Nordmann» som gjest». Gjesten står på møtet som alle andre: i programmet, PDF-en, live,
   matrisen, kalenderens beskrivelse for de andre.
2. **Gjesten huskes.** Neste gang man skriver «Ola», kommer han opp som forslag. Under Personer står gjestene i en egen del,
   «Gjester (ikke lagt til som bruker)», der admin kan endre navnet, slette gjesten, eller invitere med e-post, så gjesten blir en
   vanlig bruker med den samme historikken.
3. **En lenke per møte for gjester.** Den som kan redigere møtet, får «Del med gjester» på møtesiden: en hemmelig lenke som viser
   kjøreplanen og hvor langt møtet har kommet, uten innlogging. Lenken sendes av den som planlegger (SMS, e-post, Messenger).
   Den slutter å virke av seg selv to dager etter møtet, og kan slås av eller byttes ut før det.

## Ikke mål

- Ingen lenke per gjest, og ingen fast lenke for hele menigheten (QR-kode til dagens møte). Valgt bort av brukeren.
- Gjester får ingenting som krever konto: ingen innlogging, varsler, push, påminnelser, kalenderlenke, chat, intercom, svar
  (ja/nei), bytteforespørsler eller fravær.
- Ingen kontaktopplysninger på en gjest (e-post kommer først når gjesten inviteres, og da er det ikke lenger en gjest).
- Lenken sendes ikke av appen (ingen SMS- eller e-postutsending til gjesten).
- Lenken viser ikke notestativet, noter, lydspor eller sangtekster.

## Anti-mål (dette ville vært feil selv om det «virker»)

- En gjest som kan logge inn, eller som får en konto, en e-post eller et varsel.
- En lenke som viser noe en gjest ikke skal se: navn på teamet, personlige eller delte notater, kjøreplanen mens den er et utkast,
  sangtekster, vedlegg, e-post eller telefon, eller et annet møte.
- En lenke som virker etter at den er slått av, byttet ut eller utløpt, også i en live-visning som står åpen.
- En lenke som finnes uten at noen har bedt om den (den lages bare når noen trykker «Del med gjester»).
- To gjester med samme navn fordi noen trykket to ganger.

## Tilnærminger

**Lenken.** (1) Én lenke per møte – valgt. En gjest trenger som regel bare det ene møtet, lenken dør av seg selv, og den virker
også for gjester som ikke er lagt inn (et gjesteband). (2) Én lenke per gjest – valgt bort: gjelder bare dem som er lagt inn, og
lever så lenge personen finnes. (3) Én fast lenke for menigheten – valgt bort: den er for publikum, ikke for gjester med en rolle.

**Gjesten.** (1) Huskes som en person – valgt. (2) Bare som tekst på det ene møtet – valgt bort: navnet må skrives hver gang, og
alt som viser bemanning måtte takle en plass uten en person bak.

## Avgjort av brukeren

- Gjesten huskes, står under Personer i en egen del, og kan inviteres senere (5. des).
- Lenken er én per møte, for gjester som bidrar (19. des).

## Mine valg (kan rettes)

1. **En gjest er en rad i `users` med `status = 'gjest'`** (ny verdi), uten e-post (`epost` kan være NULL, bare for gjester),
   uten konto og alltid `rolle = 'member'`. Alt som i dag krever `status = 'active'` (innlogging, kalender, varsler til aktive,
   API-nøkler, design, intercom) holder gjestene ute av seg selv. Det som i dag godtar «aktive og inviterte» som bemanning
   (møtets skjema, matrisen, søndagsskolen, skrive-API-et), godtar også gjester.
2. **Svaret er «bekreftet» med én gang** for en gjest, uansett om menigheten bruker ja/nei (`krev_svar`): ingen kan svare for dem.
3. **Ingen varsler til en gjest.** Bemanningsvarsler, omtaler, publisering, påminnelser og bytte hopper over gjester uttrykkelig,
   ikke bare fordi de mangler et abonnement (ellers fylles bjella til en som aldri logger inn).
4. **Hvem kan legge til en gjest:** den som kan sette bemanningen der det skjer (møtets redigering, matrisen, søndagsskolen). Bare
   admin endrer, sletter og inviterer gjester under Personer, som med andre personer.
5. **Samme navn to ganger:** finnes det allerede en gjest med nøyaktig samme navn (uten mellomrom rundt, uten forskjell på store
   og små bokstaver), brukes den i stedet for å lage en ny. Navnet kortes til kolonnens lengde.
6. **Invitere en gjest** = skrive inn e-post på gjesten under Personer. Raden blir `invited` med samme id, og den vanlige
   invitasjonen går (e-post, eller lenken vises når e-post ikke går ut). Historikken følger med. En e-post som alt finnes i
   menigheten, avvises som i dag. Kontoreglene fra 1.64 gjelder uendret (bekreftet konto legges til med én gang, osv.).
7. **Slette en gjest** sletter gjestens plasser på møtene, som for andre personer (CASCADE). Siden sier det før man bekrefter.
8. **Lenken lagres i klartekst** på møtet (`meetings.gjest_nokkel`, unik, 32 tilfeldige byte), som kalenderlenkene: den må kunne
   vises og kopieres igjen. Ingen lenke = NULL. «Lag ny lenke» bytter nøkkelen (den gamle slutter å virke), «Slå av» setter NULL.
9. **Adressen** er `/t/<menighet>/gjest/<nøkkel>`, og virker også på menighetens eget domene. Siden har `noindex`,
   `Cache-Control: private, no-store` og ingen informasjonskapsler.
10. **Gyldighet:** fra lenken lages til og med to dager etter møtets dato (norsk tid). Flyttes møtet, følger gyldigheten med. En
    utløpt, avslått eller byttet lenke gir en side som sier at lenken ikke virker lenger (ikke en vanlig 404 med menyen), uten å
    si hvilket møte den gjaldt.
11. **Hva siden viser:** møtets tittel, dato og klokkeslett, «Informasjon til alle som er med» (`meetings.notat`), kjøreplanen med
    klokkeslett, type, varighet, punktenes notater og tonearten på sangene (et gjesteband trenger den), bolker som overskrift med punktene under, og øvelsen med sin tid og sine
    punkter. Live: hvilket punkt som går nå og hva som kommer etter, oppdatert i sanntid. **Ikke:** navn i bemanningen (heller ikke
    gjestens eget), personlige og delte notater, sangtekster, vedlegg, chat, intercom, lenker inn i appen. Mens kjøreplanen er et
    utkast: møtet og tiden, og «Kjøreplanen er ikke publisert ennå» (samme regel som for et medlem, `planUtkast.forLeser`).
12. **Live for gjesten** går over den samme sanntidskanalen som live-visningen, med et eget token bundet til møtet og nøkkelen (ikke
    til en person). Statusen bygges som for et medlem uten notater og uten «mine roller». Minuttsjekken i `ws.js` kaster ut en
    gjestetilkobling når lenken er slått av, byttet eller utløpt, og siden henter nytt token gjennom `public/sanntid.js` som de
    andre live-sidene.
13. **Språket** på gjestesiden er nettleserens språk blant de åtte, ellers norsk. Gjesten har ingen konto å lese språket fra.
14. **Hvem kan dele:** admin, ansatt og møteleder (de som kan redigere møtet). Boksen «Del med gjester» står på møtesiden, med
    knappene «Lag lenke», «Kopier», «Lag ny lenke» og «Slå av», og når lenken slutter å virke.
15. **Moduler:** lenken og gjestesiden krever Kjøreplan. Gjester i bemanningen krever Bemanning (som bemanningen selv).
16. **Demoer:** gjester kan legges til (det når ikke ut av sandkassen). Lenken er stengt i demoene (`DEMO_SPERRET`), for en åpen
    side på showflow.church med tekst hvem som helst har skrevet, kan misbrukes.
17. **Takstgrense** på gjestesiden og tokenet per IP for nøkler som ikke finnes, som API-et.
18. **Aktivitetsloggen:** gjest lagt til, gjest invitert (den som finnes), gjest slettet, lenke laget, byttet og slått av.
19. **API-et:** lese-API-et `/personer` gir gjester med `status: "gjest"`, skrive-API-et kan sette dem på bemanningen. Nøkkelen til
    lenken er aldri med i API-et, webhooks eller utleveringen. Dokumentasjonen (`juss/<nb|en>/api.md`) endres på begge språk.
20. **Personvernerklæringen** (begge språk): at menigheten kan føre opp gjester med bare navn, og at en lenke til et møte viser
    kjøreplanen til den som har lenken til to dager etter møtet. Dokumentene er fortsatt utkast.
21. **Språk:** norsk og engelsk ordentlig, de seks andre kort. Engelsk: «guest», «service», «run sheet».

## Overlatt til den som bygger

Navn på ruter, tekster og nøkler; hvordan «Legg til som gjest» ser ut i hver velger (så lenge den virker med tastatur); utseendet på
gjestesiden (den kan låne live-visningens stil); hvordan tokenet til gjestens live lages (så lenge det er bundet til møtet og
nøkkelen og sjekkes mot databasen).

## Testing

- HTTP: legge til gjest fra hver velger (CSRF, roller, en annen menighet, samme navn to ganger), at gjesten ikke kan logge inn eller
  få varsler, svaret er bekreftet, invitasjon og sletting, lenken (lag, bytt, slå av, utløpt, flyttet møte, utkast, demo, en annen
  menighets møte, feil nøkkel), og at siden og live-statusen aldri har navn, notater, sangtekst eller e-post.
- Nettleser: legge til gjest i velgeren, gjestesiden følger live når styreren trykker «Neste», og en åpen gjesteside mister live når
  lenken slås av.
- test-crawl når gjestesiden (tilgjengelighet, skript, språk), test-moduler har de nye rutene, test-oversettelser har tekstene.
