---
tittel: API og webhooks for Showflow
versjon: 1.2
gjelder-fra: 2026-11-30
status: publisert
---

Med API-et kan et annet system lese møter, bemanning, personer og sanger fra en menighets Showflow, og lage og endre møter, bemanning, kjøreplaner og sanger. Med webhooks får systemet beskjed med én gang noe endres. Begge krever at menighetens administrator har satt det opp under Innstillinger → Integrasjoner.

## Kort fortalt

- API-et kan lese og skrive. Det som sendes og svarene, er JSON.
- Hver nøkkel hører til én menighet og har et omfang: det den får lese og endre.
- En webhook er en adresse dere velger. Showflow sender en signert melding dit når noe av det dere har valgt, skjer.
- Feltnavnene er på norsk, som i resten av Showflow.
- Til Stream Deck, Companion og OBS finnes et eget API med personens egen nøkkel. Det kan også styre møtet. Se «Stream Deck, Companion og OBS» nederst.

## Nøkler og omfang

Administratoren lager en nøkkel og velger hva den får lese og endre. Nøkkelen vises bare én gang. Gi hvert system sin egen nøkkel, så kan dere slette den uten å røre de andre.

| Omfang | Gir tilgang til |
|---|---|
| `moter` | Møter, kjøreplaner, øvelser, bemanning med navn og svar, og rollene |
| `personer` | Personene i menigheten, med e-post, telefon, tilgang og vanlige roller |
| `sanger` | Sangbiblioteket: tittel, artist, CCLI-nummer, toneart, tempo og taktart. Ikke tekst og akkorder |
| `moter-skriv` | Lage og endre møter, sette bemanning og endre kjøreplanene. Se «Skrive» |
| `sanger-skriv` | Legge inn og endre sanger i sangbiblioteket, også teksten. Se «Skrive» |

Et skriveomfang gir ikke lesing. Skal en nøkkel både lese og endre møter, trenger den `moter` og `moter-skriv`.

Nøkkelen gir aldri personlige notater, private samtaler, designbestillinger, merknader på svar eller administratorens merknad om en person.

## Slik spør du

Adressen er menighetens adresse i Showflow med `/api/v1` til slutt. Nøkkelen sendes i overskriften `Authorization`, aldri i adressen.

```
curl https://showflow.church/t/menigheten/api/v1/moter \
  -H "Authorization: Bearer sfk_..."
```

Har menigheten eget domene, virker også `https://<domenet>/api/v1`. Et vellykket svar har `"ok": true`. En feil har `"ok": false` og en kode i `feil`:

| Kode | Status | Betyr |
|---|---|---|
| `nokkel` | 401 | Nøkkelen mangler, er feil eller er slettet |
| `omfang` | 403 | Nøkkelen har ikke omfanget som trengs |
| `modul` | 404 | Menigheten har ikke denne delen av Showflow |
| `periode` | 400 | `fra` eller `til` er ikke en gyldig dato, eller perioden er for lang |
| `finnes-ikke` | 404 | Møtet, punktet eller sangen finnes ikke i menigheten |
| `felt` | 400 | Et felt mangler eller er ugyldig. Navnet står i `felt` |
| `json` | 400 | Det som er sendt, er ikke et JSON-objekt med `Content-Type: application/json` |
| `rolle` | 400 | En rolle hører ikke til møtet. Id-en står i `rolle` |
| `person` | 400 | En person finnes ikke i menigheten eller er deaktivert. Id-en står i `person` |
| `sang` | 400 | Sangen finnes ikke i sangbiblioteket |
| `punkt` | 400 | Et punkt hører ikke til lista. Id-en står i `punkt` |
| `opptatt` | 409 | En annen synkronisering av sangene pågår. Prøv igjen |
| `for-stor` | 413 | Det som er sendt, er større enn 1 MB |
| `for-mange` | 429 | For mange forespørsler. Vent et minutt |
| `intern` | 500 | Noe gikk galt hos oss. Prøv igjen senere |

## Endepunkter

| Adresse | Omfang | Gir |
|---|---|---|
| `GET /organisasjon` | (alle) | Menighetens navn, adresse og moduler, og nøkkelens navn og omfang. Fint for å prøve en nøkkel |
| `GET /moter?fra=2026-12-01&til=2026-12-31` | `moter` | Møtene i perioden, høyst 366 dager og 1000 møter. Uten `fra` og `til`: fra i dag og 90 dager fram |
| `GET /moter/{id}` | `moter` | Ett møte med kjøreplan, øvelse og bemanning |
| `GET /roller` | `moter` | Bemanningsrollene |
| `GET /personer` | `personer` | Personene |
| `GET /sanger` | `sanger` | Sangbiblioteket |

Et møte fra `GET /moter/{id}` ser slik ut (forkortet):

```
{
  "ok": true,
  "mote": {
    "id": 42,
    "dato": "2026-12-06",
    "tid": "11:00",
    "tittel": "Gudstjeneste",
    "informasjon": "Ta med kaffe.",
    "avlyst": false,
    "serieId": 7,
    "planPublisert": true,
    "url": "https://showflow.church/t/menigheten/mote/42",
    "kjoreplan": [
      { "id": 301, "tittel": "Velkommen", "type": "annet", "start": "11:00", "varighetMin": 5,
        "notat": "", "sang": null, "roller": [], "bolkId": null, "lovsangFyller": false },
      { "id": 303, "tittel": "Lovsang", "type": "bolk", "start": "11:05", "varighetMin": 15,
        "notat": "", "sang": null, "roller": [], "bolkId": null, "lovsangFyller": true },
      { "id": 302, "tittel": "Store Gud", "type": "sang", "start": "11:05", "varighetMin": 4,
        "notat": "", "roller": [3], "bolkId": 303, "lovsangFyller": false,
        "sang": { "id": 9, "tittel": "Store Gud", "artist": "", "ccli": "", "toneart": "A", "tempoBpm": 72, "taktart": "3/4" } }
    ],
    "ovelse": { "dato": "2026-12-06", "tid": "09:30", "punkter": [] },
    "bemanning": [
      { "rolle": { "id": 3, "navn": "Lyd" },
        "personer": [ { "id": 12, "navn": "Kari", "svar": "bekreftet" } ] }
    ]
  }
}
```

- `svar` er `venter`, `bekreftet` eller `avslatt`.
- `kjoreplan` og `ovelse.punkter` er `null` når menigheten ikke bruker kjøreplaner, og `bemanning` er `null` uten bemanning.
- `start` er når punktet begynner, regnet fra varighetene. Den er `null` når ingen punkter har varighet.
- En bolk (`type` er `bolk`) er en boks med punkter inni, for eksempel lovsangen. Punktene inni står rett etter bolken og har bolkens id i `bolkId` (ellers `null`). Bolkens `varighetMin` er tiden satt av til den. Har bolken punkter, er det de som teller i klokkeslettene, og bolken har det første punktets `start`. `lovsangFyller` er `true` på en bolk de med tilgangen Lovsang kan fylle.
- `planPublisert` er `false` når kjøreplanen er et utkast. Nøkkelen ser utkastet, som en administrator gjør.
- En person fra `GET /personer` har `status` `active`, `invited`, `disabled` eller `gjest`. En gjest er ført opp i bemanningen uten konto: den har bare et navn (`epost` er `null`), logger aldri inn og får ingen varsler. I bemanningen står gjesten som alle andre.

## Skrive

Med omfangene `moter-skriv` og `sanger-skriv` kan et system, som et presentasjonsprogram, lage og endre. Send JSON med overskriften `Content-Type: application/json`.

| Adresse | Omfang | Gjør |
|---|---|---|
| `POST /moter` | `moter-skriv` | Lager et møte. Svarer med møtet som `GET /moter/{id}` |
| `PATCH /moter/{id}` | `moter-skriv` | Endrer `dato`, `tid`, `tittel` eller `informasjon` |
| `PUT /moter/{id}/bemanning` | `moter-skriv` | Setter hvem som står i rollene som sendes. De andre rollene røres ikke |
| `POST /moter/{id}/kjoreplan` | `moter-skriv` | Legger til et punkt, også en sang fra sangbiblioteket |
| `PATCH /moter/{id}/kjoreplan/{punkt}` | `moter-skriv` | Endrer et punkt |
| `DELETE /moter/{id}/kjoreplan/{punkt}` | `moter-skriv` | Sletter et punkt |
| `PUT /moter/{id}/kjoreplan/rekkefolge` | `moter-skriv` | Gir punktene en ny rekkefølge |
| `POST /sanger` | `sanger-skriv` | Legger inn en sang |
| `PATCH /sanger/{id}` | `sanger-skriv` | Endrer en sang |
| `POST /sanger/synk` | `sanger-skriv` | Legger inn eller oppdaterer mange sanger, og finner igjen dem som finnes |

Det som endres gjennom API-et, følger de samme reglene som i appen:

- Det står i aktivitetsloggen med nøkkelens navn og «(API)».
- Den som settes på en vakt, får varsel og svarer ja eller nei som vanlig. Den som tas av, får beskjed. En @omtale i informasjonen eller et notat varsler den som er nevnt.
- Webhookene sendes. Møtehendelsene har `kilde: "api"`, så systemet kan kjenne igjen sine egne endringer.
- Møter og sanger slettes ikke gjennom API-et. Det gjøres i appen.

Felles for alle:

- `PATCH` endrer bare feltene som sendes. `null` tømmer et felt som kan være tomt.
- Er et felt feil, svarer API-et 400 `felt` med navnet i `felt`, og ingenting er endret.
- Svaret har det som ble laget eller endret, i samme form som lese-API-et.

### Møter

```
curl -X POST https://showflow.church/t/menigheten/api/v1/moter \
  -H "Authorization: Bearer sfk_..." -H "Content-Type: application/json" \
  -d '{ "dato": "2026-12-06", "tid": "11:00", "tittel": "Gudstjeneste", "informasjon": "Ta med kaffe." }'
```

- `dato` og `tid` må være med når møtet lages. `tittel` og `informasjon` kan stå tomme.
- Et nytt møte får menighetens faste oppgaver på kjøkkenet, og kjøreplanen er et utkast når menigheten har valgt det.
- Flyttes møtet til en annen dag, følger øvelsen med.

### Bemanning

```
PUT /moter/42/bemanning
{ "roller": [ { "rolle": 3, "personer": [12, 15] }, { "rolle": 4, "personer": [] } ] }
```

- `rolle` er en id fra `GET /roller` eller fra møtets `bemanning`. `personer` er id-er fra `GET /personer`. En tom liste tømmer rollen.
- Bare aktive og inviterte personer og gjester kan settes på. En gjest står som bekreftet med én gang. Et ja eller nei som er gitt, står så lenge personen står i rollen.
- En som har meldt fravær den dagen, settes ikke på og står i `oversett` i svaret. En person i to roller er lov, og står i `dobbeltbooket`.

### Kjøreplanen

Et punkt har feltene `tittel`, `type`, `sang`, `varighetMin`, `notat`, `toneart`, `tempoBpm`, `taktart` og `roller`. Et nytt punkt kan også ha `ovelse` og `etter`.

- `type` er `sang`, `tale`, `bonn`, `nadverd`, `pause`, `annonsering` eller `annet`. En bolk (`bolk`) lages bare i appen, og en bolk kan ikke få en annen type.
- Skrive-API-et legger aldri et punkt inn i en bolk eller tar det ut. Et punkt inni en bolk blir stående der når det endres, og slettes en bolk, slettes punktene inni med den.
- `sang` er id-en til en sang i sangbiblioteket. Mangler `tittel`, brukes sangens, og typen blir `sang`. `null` kobler punktet fra sangen.
- `toneart`, `tempoBpm` og `taktart` på et punkt med sang gjelder bare dette møtet. Uten dem gjelder sangens.
- `roller` er rollene punktet angår. En tom liste betyr alle.
- `ovelse: true` legger punktet i øvelsen. Møtet må ha en øvelse.
- `etter` er id-en til punktet det nye skal stå etter, eller `0` for først. Uten `etter` kommer punktet sist. `etter` en bolk legger punktet etter alt bolken har; et punkt inni en bolk gir 400 `punkt`.
- Rekkefølgen sendes som `{ "punkter": [302, 301] }`, med punktene fra én liste: møtet eller øvelsen. Punkter som ikke er med, kommer sist. Punktene må være fra ett nivå: punktene øverst (en bolk flyttes med innholdet) eller punktene i én bolk. Ellers 400 `punkt`.

### Sanger

En sang har feltene `tittel`, `artist`, `ccli`, `toneart`, `tempoBpm` og `taktart`, og teksten som `tekst` eller `chordpro`:

- `tekst` er ren sangtekst. En linje med bare `[Vers 1]` blir en overskrift, og andre hakeparenteser blir vanlige parenteser, så de ikke leses som akkorder.
- `chordpro` er ChordPro med akkorder, og lagres som det er.
- Teksten erstatter den som står, også akkorder som er skrevet inn i Showflow. API-et gir aldri ut teksten igjen.

`POST /sanger/synk` tar en liste og finner igjen sangene som finnes:

```
POST /sanger/synk
{ "sanger": [
  { "id": 9, "tittel": "Store Gud", "ccli": "14181", "tekst": "[Vers 1]\nStore Gud, når jeg i undring ..." },
  { "tittel": "Ny sang", "artist": "Lovsangsteamet" }
] }
```

- Hver sang finnes igjen på `id` når den er sendt, ellers på CCLI-nummeret, ellers på tittelen, uten forskjell på store og små bokstaver.
- Svaret har én rad per sang med `nr` (plassen i lista) og `handling`: `ny`, `endret`, `uendret`, `tvetydig` (flere sanger passer, og ingenting er gjort) eller `feil` (med koden i `feil`).
- Ta vare på `id` fra svaret og send den neste gang. Da treffer det alltid riktig sang, også når to sanger har samme tittel.
- To sanger med samme tittel i den samme forespørselen blir to sanger.

## Grenser

- 300 forespørsler i minuttet per nøkkel.
- 60 feil i minuttet fra samme adresse før den stenges et minutt.
- Høyst 10 nøkler og 10 webhooks per menighet.
- Det som sendes, kan være høyst 1 MB. En sangtekst kan ha høyst 50 000 tegn, og informasjon og notater høyst 10 000 tegn.
- Høyst 50 sanger per synkronisering. Synkroniseringene for en menighet går én om gangen.

## Webhooks

En webhook er en https-adresse og en liste med hendelser. Når en av dem skjer, sender Showflow en `POST` med JSON til adressen. Adressen må være offentlig: interne adresser og Showflow selv avvises.

| Hendelse | Når |
|---|---|
| `mote.opprettet` | Et møte er laget, i appen, av en fast serie, fra kalenderen eller gjennom API-et |
| `mote.endret` | Dato, tid, tittel eller informasjon er endret, eller møtet er borte fra kalenderen det kom fra (`avlyst`) |
| `mote.slettet` | Et møte er slettet |
| `bemanning.endret` | Noen er satt på eller tatt av et møte |
| `bemanning.svar` | Noen har svart ja eller nei på en vakt |
| `plan.publisert` | En kjøreplan som var et utkast, er publisert |

## Meldingen

```
{
  "id": "2b0c6f1e-3a4d-4c55-9a51-6f0f2c6c9d11",
  "type": "bemanning.endret",
  "tidspunkt": "2026-11-15T10:12:03.418Z",
  "organisasjon": "menigheten",
  "data": {
    "mote": { "id": 42, "dato": "2026-12-06", "tid": "11:00", "tittel": "Gudstjeneste",
              "avlyst": false, "url": "https://showflow.church/t/menigheten/mote/42" },
    "lagtTil": [ { "rolle": { "id": 3, "navn": "Lyd" }, "person": { "id": 12, "navn": "Kari" } } ],
    "fjernet": []
  }
}
```

- Møtehendelsene har `data.mote` og `data.kilde`: `app`, `serie`, `kalender` eller `api`.
- `bemanning.svar` har `data.rolle`, `data.person` og `data.svar` (`bekreftet` eller `avslatt`). Merknaden på svaret er ikke med.
- `plan.publisert` har bare `data.mote`.
- Meldingen har navn på møter, roller og personer, men aldri e-post eller telefon. Trenger systemet mer, kan det spørre API-et.

Overskriftene på hver melding:

- `Showflow-Hendelse`: typen, som i `type`.
- `Showflow-Levering`: meldingens id, som i `id`. Den er den samme ved nye forsøk.
- `Showflow-Signatur`: signaturen, se under.
- `User-Agent`: `Showflow-Webhook/1.0`.

## Sjekk signaturen

Når webhooken lages, får dere en signeringsnøkkel som begynner med `whsec_`. Den vises én gang. Slik sjekker mottakeren at en melding kommer fra Showflow:

1. Les `Showflow-Signatur`. Den ser slik ut: `t=1763201523,v1=5f2b…`.
2. Regn ut HMAC-SHA256 av `<t>.<innholdet>` med signeringsnøkkelen. Bruk innholdet slik det kom, før det tolkes som JSON.
3. Sammenlign med `v1`, og avvis meldingen hvis `t` er mer enn fem minutter fra klokka deres.

```
const crypto = require('crypto');

function ekte(innhold, signatur, nokkel) {
  const deler = Object.fromEntries(signatur.split(',').map((d) => d.split('=')));
  const forventet = crypto.createHmac('sha256', nokkel).update(deler.t + '.' + innhold).digest('hex');
  const ferskt = Math.abs(Date.now() / 1000 - Number(deler.t)) < 300;
  return ferskt && deler.v1.length === forventet.length
    && crypto.timingSafeEqual(Buffer.from(deler.v1), Buffer.from(forventet));
}
```

## Nye forsøk og stopp

- Svarer mottakeren med en 2xx-status innen 10 sekunder, er meldingen levert. Omdirigeringer følges ikke.
- Ellers prøver Showflow igjen etter 1 minutt, 5 minutter, 30 minutter, 2 timer, 6 timer og 24 timer. Etter det er meldingen feilet.
- Feiler 5 meldinger på rad, stoppes webhooken. Administratoren ser det under Integrasjoner og kan slå den på igjen.
- En melding kan en sjelden gang komme to ganger. Bruk `id` til å kjenne den igjen. Rekkefølgen er ikke garantert når en melding må prøves på nytt.
- Under Integrasjoner kan administratoren sende en test (`ping`), se de siste leveringene og sende en melding på nytt.
- Leveringene, med innholdet, slettes etter 30 dager.

## Stream Deck, Companion og OBS

Til knapper og skjermer under møtet finnes et eget API. Det viser punktet som går, tiden igjen og neste punkt, og kan trykke Neste, Forrige og Stopp, som i kontrollrommet. Det bruker personens egen nøkkel, ikke menighetens.

### Nøkkelen

- Personen lager nøkkelen selv under Min konto → Stream Deck og Companion. Den vises bare én gang, og en ny nøkkel gjør den gamle ugyldig med én gang.
- Bare administratorer, ansatte og møteledere har en slik nøkkel. Den gir det samme som personen kan i kontrollrommet.
- Rolle og status sjekkes ved hver forespørsel. En person som er deaktivert eller ikke lenger har rollen, avvises med én gang.
- Send nøkkelen i overskriften `Authorization: Bearer <nøkkel>`. Til OBS, som ikke kan sette overskrifter, virker også `?nokkel=<nøkkel>` i adressen.
- API-et krever at menigheten bruker kjøreplaner, og er stengt i demoene.

### Adressene

Adressen er den samme som for API-et over: menighetens adresse i Showflow med `/api/v1` til slutt.

| Adresse | Gjør |
|---|---|
| `GET /live` | Gir statusen: møtet, punktet som går, tiden igjen og neste punkt. Endrer ingenting |
| `POST /live/neste` | Starter neste punkt, eller det første når ingenting går. Etter det siste punktet i øvelsen starter møtet |
| `POST /live/forrige` | Går tilbake til forrige punkt |
| `POST /live/stopp` | Stopper |
| `POST /live/tid?endring=1` | Gir punktet som går, mer eller mindre tid: `-5`, `-1`, `1` eller `5` minutter |
| `GET /obs` | En side til en nettleserkilde i OBS, se under |

Alle tar `?mote=<id>` for å velge møtet. Uten velges et møte der noe går (i dag eller i går), ellers det siste av dagens møter som begynner innen tre timer, ellers dagens første. Knappene svarer med den nye statusen.

```
curl -X POST https://showflow.church/t/menigheten/api/v1/live/neste \
  -H "Authorization: Bearer 3f9a..."
```

### Statusen

| Felt | Er |
|---|---|
| `ok` | `true` |
| `mote` | Møtet: `id`, `tittel`, `dato` og `tid` |
| `del` | Lista som kjøres: `mote` eller `ovelse` |
| `punkt` | Punktet som går. Tom når ingenting går |
| `nr` | Punktets nummer i lista, `0` når ingenting går |
| `antall` | Antall punkter i lista |
| `neste` | Neste punkt, og det første når ingenting går |
| `igjen` | Tiden igjen av punktet, som `4:32`, eller `−0:15` når det har gått over tiden. Tom uten varighet |
| `igjen_sek` | Det samme i sekunder, under null over tiden, `null` uten varighet |
| `over_tid` | `true` når punktet har gått over tiden |
| `brukt` | Hvor lenge punktet har gått, som `1:23`. Tom når ingenting går |
| `brukt_sek` | Det samme i sekunder, `null` når ingenting går |
| `ferdig_ca` | Når møtet er ferdig, regnet fra varighetene, som `12:15`. Tom når ingen punkter har varighet |
| `klokke` | Klokka i Norge, som `11:42:07` |
| `startet` | Når punktet startet (ISO 8601, UTC), `null` når ingenting går |
| `styrer` | Navnet på den som styrer møtet, når det er en annen. Ellers `null` |
| `kan_styre` | `true` når knappene dine virker nå |

### Én styrer

- Bare én person styrer et møte om gangen, som i kontrollrommet. Et trykk på Stream Deck er et trykk fra den som eier nøkkelen.
- Styrer ingen, eller har den som styrer vært borte i 90 sekunder, blir du styrer når du trykker.
- Styrer en annen, avvises trykket med `409`, og navnet står i `styrer`. Be den som styrer, om å gi fra seg styringen i kontrollrommet.
- `GET /live` holder ikke på styringen. Ber noen om den fra kontrollrommet, får de den etter 60 sekunder, for du kan ikke svare fra Stream Deck.

### Feil

En feil har `"ok": false` og en kode i `feil`:

| Kode | Status | Betyr |
|---|---|---|
| `nokkel` | 401 | Nøkkelen mangler, er feil, er byttet ut eller slettet, eller personen er deaktivert |
| `tilgang` | 403 | Personen er ikke administrator, ansatt eller møteleder |
| `modul` | 404 | Menigheten bruker ikke kjøreplaner |
| `ingen-mote` | 404 | Ikke noe møte i dag, eller møtet i `?mote=` finnes ikke i menigheten |
| `finnes-ikke` | 404 | Adressen finnes ikke |
| `handling` | 400 | En knapp eller en tidsendring API-et ikke kjenner |
| `annen-styrer` | 409 | En annen styrer møtet. Navnet står i `styrer` |
| `for-mange` | 429 | For mange forespørsler. Vent et minutt |
| `intern` | 500 | Noe gikk galt hos oss. Prøv igjen senere |

### Grenser for Stream Deck og OBS

- 600 forespørsler i minuttet per person. Det holder godt til å spørre hvert sekund.
- 1200 forespørsler i minuttet fra samme adresse, til sammen.
- 60 forsøk med feil nøkkel i minuttet fra samme adresse.

### Companion

I Bitfocus Companion virker modulen «Generic HTTP»:

1. Base URL: menighetens adresse med `/api/v1`, som `https://showflow.church/t/menigheten/api/v1`.
2. Legg til overskriften `Authorization: Bearer <nøkkel>` på hver forespørsel.
3. Knappene sender `POST` til `live/neste`, `live/forrige`, `live/stopp` og `live/tid?endring=1`.
4. Teksten på knappene hentes med `GET live`, for eksempel `punkt`, `igjen`, `neste` og `ferdig_ca`.

### OBS

`GET /obs?nokkel=<nøkkel>` gir en side med gjennomsiktig bakgrunn til en nettleserkilde i OBS (1920 × 1080). Den viser punktet og tiden igjen nederst mens noe går.

- `?vis=` velger hva som vises: `punkt`, `tid`, `neste` og `klokke`, skilt med komma. Standard er `punkt,tid`.
- `?plass=oppe` flytter feltet opp.
- `?mote=<id>` velger møtet.

Nøkkelen står i adressen, så behandle adressen som et passord.
