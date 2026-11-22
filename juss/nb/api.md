---
tittel: API og webhooks for Showflow
versjon: 1.1
gjelder-fra: 2026-11-22
status: publisert
---

Med API-et kan et annet system lese møter, bemanning, personer og sanger fra en menighets Showflow. Med webhooks får systemet beskjed med én gang noe endres. Begge krever at menighetens administrator har satt det opp under Innstillinger → Integrasjoner.

## Kort fortalt

- API-et er bare for lesing. Svarene er JSON.
- Hver nøkkel hører til én menighet og har et omfang: det den får lese.
- En webhook er en adresse dere velger. Showflow sender en signert melding dit når noe av det dere har valgt, skjer.
- Feltnavnene er på norsk, som i resten av Showflow.
- Til Stream Deck, Companion og OBS finnes et eget API med personens egen nøkkel. Det kan også styre møtet. Se «Stream Deck, Companion og OBS» nederst.

## Nøkler og omfang

Administratoren lager en nøkkel og velger hva den får lese. Nøkkelen vises bare én gang. Gi hvert system sin egen nøkkel, så kan dere slette den uten å røre de andre.

| Omfang | Gir tilgang til |
|---|---|
| `moter` | Møter, kjøreplaner, øvelser, bemanning med navn og svar, og rollene |
| `personer` | Personene i menigheten, med e-post, telefon, tilgang og vanlige roller |
| `sanger` | Sangbiblioteket: tittel, artist, CCLI-nummer, toneart, tempo og taktart. Ikke tekst og akkorder |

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
| `finnes-ikke` | 404 | Møtet finnes ikke i menigheten |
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
        "notat": "", "sang": null, "roller": [] },
      { "id": 302, "tittel": "Store Gud", "type": "sang", "start": "11:05", "varighetMin": 4,
        "notat": "", "roller": [3],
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
- `planPublisert` er `false` når kjøreplanen er et utkast. Nøkkelen ser utkastet, som en administrator gjør.

## Grenser

- 300 forespørsler i minuttet per nøkkel.
- 60 feil i minuttet fra samme adresse før den stenges et minutt.
- Høyst 10 nøkler og 10 webhooks per menighet.

## Webhooks

En webhook er en https-adresse og en liste med hendelser. Når en av dem skjer, sender Showflow en `POST` med JSON til adressen. Adressen må være offentlig: interne adresser og Showflow selv avvises.

| Hendelse | Når |
|---|---|
| `mote.opprettet` | Et møte er laget, i appen, av en fast serie eller fra kalenderen |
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

- Møtehendelsene har `data.mote` og `data.kilde`: `app`, `serie` eller `kalender`.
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
