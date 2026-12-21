# Oversikt for admin og ansatte – kort design

Godkjent av brukeren 21. des 2026 («helt supert, begynt med 1»). Første av fire prosjekter som skal gjøre Showflow til den ene appen en
menighet trenger.

## Hvorfor

Brukeren (21. des 2026): «jeg ønsker å utvide hele showflow med en del nye moduler, som gjør at en menighet får alt en trenger i en app.
så må legge til liksom et admin/ansatt dashboard der de nye modulene kommer.» De neste modulene (medlemmer, nyheter på e-post og SMS,
regnskap) skal ha et sted å stå. Oversikten er det stedet, og den skal være nyttig fra første dag med modulene som finnes.

## Rekkefølgen (avtalt)

1. **Oversikt** (dette dokumentet).
2. **Medlemmer:** register ved siden av Personer (navn, kontaktinfo, husstand, innmeldt/utmeldt, samtykke til nyheter); medlem uten
   innlogging som gjestene; fødselsnummer bare når menigheten slår på tilskudd, kryptert, bare for admin. Medlemskap i en menighet er en
   særlig kategori i personvernreglene (tro).
3. **Nyheter:** én melding, velg mottakere (alle medlemmer, en gruppe, bemanningen på et møte), send som e-post og/eller SMS;
   avmeldingslenke i hver e-post; eget avsenderoppsett for masseutsending; SMS via en norsk leverandør, betalt per menighet.
4. **Regnskap:** regnskap.wlg.no (eget repo `~/Downloads/regnskapsprogram`, SQLite, Express 4, laget for ENK) blir en modul i Showflow
   men fortsetter som egen tjeneste: menigheten er et firma i en ny foreningsmodus (kontoplan for foreninger, gaver og tilskudd, uten
   mva-melding og næringsspesifikasjon), åpnet med «Logg inn med Showflow». Gaver betalt med Vipps er Giving og tas opp for seg.

Hvert prosjekt får sitt eget design og sin egen plan når det kommer.

## Mål

- En side «Oversikt» for admin og ansatt, øverst i menyen (både raden øverst og bunnmenyen), med ett kort per modul som viser **det som
  venter**, og en lenke dit det gjøres.
- Kort som er nyttige med modulene som finnes i dag, for eksempel: roller uten folk de neste ukene (Bemanning), kjøreplaner som er utkast
  (Kjøreplan), designbestillinger som venter (Design), henvendelser fra kalenderimporten som venter på godkjenning, tall fra besøk
  (Besøk). Byggeren velger det endelige settet ut fra hva som finnes, og spør brukeren om det er tvil.
- En modul som er av (`harModul`), gir ingen kort. Et kort med ingenting som venter, sier det kort (eller står nederst), så siden ikke
  roper.
- Laget slik at en ny modul legger til sitt kort ett sted (en liste av kort, som `src/innstillinger.js` er for innstillingssidene), så
  medlemmer, nyheter og regnskap kan henge seg på senere uten å røre siden.

## Ikke mål

- Ingen nye moduler i dette prosjektet (medlemmer, nyheter, regnskap kommer etterpå).
- Ingen grafer eller statistikksider; kortene viser antall og lenker.
- Ingen endring av forsiden for frivillige.

## Anti-mål

- Et kort som viser noe personen ikke får åpne (en lenke som gir 403 eller 404).
- En side som blir treg fordi hvert kort henter alt (bruk tellende spørringer, ikke `hentAlle`).
- Tall som avslører noe privat (designbestillinger bare for dem som ser dem i dag, aldri andres notater eller samtaler).

## Overlatt til byggeren

Adressen, utseendet, hvilke kort og i hvilken rekkefølge, om møteleder og søndagsskoleleder skal ha en egen variant, og om oversikten
blir startsiden etter innlogging for admin og ansatt (spør brukeren før den gjør det).
