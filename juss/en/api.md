---
tittel: API and webhooks for Showflow
versjon: 1.0
gjelder-fra: 2026-11-15
status: publisert
---

With the API, another system can read services, scheduling, people and songs from a church's Showflow. With webhooks, the system is told as soon as something changes. Both require the church's administrator to set them up under Settings → Integrations.

## In short

- The API is read-only. The responses are JSON.
- Each key belongs to one church and has a scope: what it may read.
- A webhook is an address you choose. Showflow sends a signed message there when something you have chosen happens.
- The field names are Norwegian, as in the rest of Showflow.

## Keys and scopes

The administrator creates a key and chooses what it may read. The key is shown only once. Give each system its own key, so you can delete it without touching the others.

| Scope | Gives access to |
|---|---|
| `moter` | Services, run sheets, rehearsals, scheduling with names and answers, and the roles |
| `personer` | The people in the church, with email, phone, access and usual roles |
| `sanger` | The song library: title, artist, CCLI number, key, tempo and time signature. Not lyrics and chords |

A key never gives personal notes, private conversations, design orders, notes on answers or the administrator's note about a person.

## How to ask

The address is the church's address in Showflow with `/api/v1` at the end. The key is sent in the `Authorization` header, never in the address.

```
curl https://showflow.church/t/your-church/api/v1/moter \
  -H "Authorization: Bearer sfk_..."
```

If the church has its own domain, `https://<domain>/api/v1` works too. A successful response has `"ok": true`. An error has `"ok": false` and a code in `feil`:

| Code | Status | Means |
|---|---|---|
| `nokkel` | 401 | The key is missing, wrong or deleted |
| `omfang` | 403 | The key does not have the scope needed |
| `modul` | 404 | The church does not have this part of Showflow |
| `periode` | 400 | `fra` or `til` is not a valid date, or the period is too long |
| `finnes-ikke` | 404 | The service does not exist in the church |
| `for-mange` | 429 | Too many requests. Wait a minute |
| `intern` | 500 | Something went wrong on our side. Try again later |

## Endpoints

| Address | Scope | Gives |
|---|---|---|
| `GET /organisasjon` | (any) | The church's name, address and modules, and the key's name and scope. Useful for trying a key |
| `GET /moter?fra=2026-12-01&til=2026-12-31` | `moter` | The services in the period, at most 366 days and 1000 services. Without `fra` and `til`: from today and 90 days ahead |
| `GET /moter/{id}` | `moter` | One service with run sheet, rehearsal and scheduling |
| `GET /roller` | `moter` | The scheduling roles |
| `GET /personer` | `personer` | The people |
| `GET /sanger` | `sanger` | The song library |

A service from `GET /moter/{id}` looks like this (shortened):

```
{
  "ok": true,
  "mote": {
    "id": 42,
    "dato": "2026-12-06",
    "tid": "11:00",
    "tittel": "Sunday service",
    "informasjon": "Bring coffee.",
    "avlyst": false,
    "serieId": 7,
    "planPublisert": true,
    "url": "https://showflow.church/t/your-church/mote/42",
    "kjoreplan": [
      { "id": 301, "tittel": "Welcome", "type": "annet", "start": "11:00", "varighetMin": 5,
        "notat": "", "sang": null, "roller": [] },
      { "id": 302, "tittel": "How Great Thou Art", "type": "sang", "start": "11:05", "varighetMin": 4,
        "notat": "", "roller": [3],
        "sang": { "id": 9, "tittel": "How Great Thou Art", "artist": "", "ccli": "", "toneart": "A", "tempoBpm": 72, "taktart": "3/4" } }
    ],
    "ovelse": { "dato": "2026-12-06", "tid": "09:30", "punkter": [] },
    "bemanning": [
      { "rolle": { "id": 3, "navn": "Sound" },
        "personer": [ { "id": 12, "navn": "Kari", "svar": "bekreftet" } ] }
    ]
  }
}
```

- `svar` is `venter` (waiting), `bekreftet` (confirmed) or `avslatt` (declined).
- `kjoreplan` and `ovelse.punkter` are `null` when the church does not use run sheets, and `bemanning` is `null` without scheduling.
- `start` is when the item begins, calculated from the durations. It is `null` when no items have a duration.
- `planPublisert` is `false` when the run sheet is a draft. The key sees the draft, as an administrator does.

## Limits

- 300 requests per minute per key.
- 60 errors per minute from the same address before it is blocked for a minute.
- At most 10 keys and 10 webhooks per church.

## Webhooks

A webhook is an https address and a list of events. When one of them happens, Showflow sends a `POST` with JSON to the address. The address must be public: internal addresses and Showflow itself are rejected.

| Event | When |
|---|---|
| `mote.opprettet` | A service was created, in the app, by a recurring series or from the calendar |
| `mote.endret` | Date, time, title or information changed, or the service is gone from the calendar it came from (`avlyst`) |
| `mote.slettet` | A service was deleted |
| `bemanning.endret` | Someone was added to or removed from a service |
| `bemanning.svar` | Someone answered yes or no to a shift |
| `plan.publisert` | A run sheet that was a draft has been published |

## The message

```
{
  "id": "2b0c6f1e-3a4d-4c55-9a51-6f0f2c6c9d11",
  "type": "bemanning.endret",
  "tidspunkt": "2026-11-15T10:12:03.418Z",
  "organisasjon": "your-church",
  "data": {
    "mote": { "id": 42, "dato": "2026-12-06", "tid": "11:00", "tittel": "Sunday service",
              "avlyst": false, "url": "https://showflow.church/t/your-church/mote/42" },
    "lagtTil": [ { "rolle": { "id": 3, "navn": "Sound" }, "person": { "id": 12, "navn": "Kari" } } ],
    "fjernet": []
  }
}
```

- The service events have `data.mote` and `data.kilde`: `app`, `serie` or `kalender`.
- `bemanning.svar` has `data.rolle`, `data.person` and `data.svar` (`bekreftet` or `avslatt`). The note on the answer is not included.
- `plan.publisert` only has `data.mote`.
- The message has the names of services, roles and people, but never email or phone. If the system needs more, it can ask the API.

The headers on each message:

- `Showflow-Hendelse`: the type, as in `type`.
- `Showflow-Levering`: the message id, as in `id`. It stays the same on new attempts.
- `Showflow-Signatur`: the signature, see below.
- `User-Agent`: `Showflow-Webhook/1.0`.

## Check the signature

When the webhook is created, you get a signing secret starting with `whsec_`. It is shown once. This is how the receiver checks that a message comes from Showflow:

1. Read `Showflow-Signatur`. It looks like this: `t=1763201523,v1=5f2b…`.
2. Compute HMAC-SHA256 of `<t>.<body>` with the signing secret. Use the body exactly as it arrived, before parsing it as JSON.
3. Compare with `v1`, and reject the message if `t` is more than five minutes from your clock.

```
const crypto = require('crypto');

function genuine(body, signature, secret) {
  const parts = Object.fromEntries(signature.split(',').map((p) => p.split('=')));
  const expected = crypto.createHmac('sha256', secret).update(parts.t + '.' + body).digest('hex');
  const fresh = Math.abs(Date.now() / 1000 - Number(parts.t)) < 300;
  return fresh && parts.v1.length === expected.length
    && crypto.timingSafeEqual(Buffer.from(parts.v1), Buffer.from(expected));
}
```

## Retries and stopping

- If the receiver answers with a 2xx status within 10 seconds, the message is delivered. Redirects are not followed.
- Otherwise Showflow tries again after 1 minute, 5 minutes, 30 minutes, 2 hours, 6 hours and 24 hours. After that the message has failed.
- If 5 messages in a row fail, the webhook is stopped. The administrator sees it under Integrations and can turn it on again.
- A message can on rare occasions arrive twice. Use `id` to recognise it. The order is not guaranteed when a message has to be retried.
- Under Integrations the administrator can send a test (`ping`), see the latest deliveries and send a message again.
- The deliveries, with their content, are deleted after 30 days.
