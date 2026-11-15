---
tittel: API og webhooks for Showflow
versjon: 1.0
gjelder-fra: 2026-11-15
status: publisert
---

Med API-et kan et annet system lese møter, bemanning, personer og sanger fra en menighets Showflow. Med webhooks får systemet beskjed med én gang noe endres. Begge krever at menighetens administrator har satt det opp under Innstillinger → Integrasjoner.

## Kort fortalt

- API-et er bare for lesing. Svarene er JSON.
- Hver nøkkel hører til én menighet og har et omfang: det den får lese.
- En webhook er en adresse dere velger. Showflow sender en signert melding dit når noe av det dere har valgt, skjer.
- Feltnavnene er på norsk, som i resten av Showflow.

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
