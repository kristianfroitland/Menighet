---
tittel: API and webhooks for Showflow
versjon: 1.2
gjelder-fra: 2026-11-30
status: publisert
---

With the API, another system can read services, scheduling, people and songs from a church's Showflow, and create and change services, scheduling, run sheets and songs. With webhooks, the system is told as soon as something changes. Both require the church's administrator to set them up under Settings → Integrations.

## In short

- The API can read and write. What you send and the responses are JSON.
- Each key belongs to one church and has a scope: what it may read and change.
- A webhook is an address you choose. Showflow sends a signed message there when something you have chosen happens.
- The field names are Norwegian, as in the rest of Showflow.
- For Stream Deck, Companion and OBS there is a separate API with the person's own key. It can also control the service. See “Stream Deck, Companion and OBS” at the bottom.

## Keys and scopes

The administrator creates a key and chooses what it may read and change. The key is shown only once. Give each system its own key, so you can delete it without touching the others.

| Scope | Gives access to |
|---|---|
| `moter` | Services, run sheets, rehearsals, scheduling with names and answers, and the roles |
| `personer` | The people in the church, with email, phone, access and usual roles |
| `sanger` | The song library: title, artist, CCLI number, key, tempo and time signature. Not lyrics and chords |
| `moter-skriv` | Create and change services, set the scheduling and change the run sheets. See “Writing” |
| `sanger-skriv` | Add and change songs in the song library, including the lyrics. See “Writing” |

A write scope does not give reading. A key that should both read and change services needs `moter` and `moter-skriv`.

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
| `finnes-ikke` | 404 | The service, item or song does not exist in the church |
| `felt` | 400 | A field is missing or invalid. Its name is in `felt` |
| `json` | 400 | What was sent is not a JSON object with `Content-Type: application/json` |
| `rolle` | 400 | A role does not belong to the service. Its id is in `rolle` |
| `person` | 400 | A person does not exist in the church or is deactivated. Their id is in `person` |
| `sang` | 400 | The song does not exist in the song library |
| `punkt` | 400 | An item does not belong to the list. Its id is in `punkt` |
| `opptatt` | 409 | Another sync of the songs is running. Try again |
| `for-stor` | 413 | What was sent is larger than 1 MB |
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
        "notat": "", "sang": null, "roller": [], "bolkId": null, "lovsangFyller": false },
      { "id": 303, "tittel": "Worship", "type": "bolk", "start": "11:05", "varighetMin": 15,
        "notat": "", "sang": null, "roller": [], "bolkId": null, "lovsangFyller": true },
      { "id": 302, "tittel": "How Great Thou Art", "type": "sang", "start": "11:05", "varighetMin": 4,
        "notat": "", "roller": [3], "bolkId": 303, "lovsangFyller": false,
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
- A section (`type` is `bolk`) is a box with items inside, for example the worship. The items inside come right after the section and have the section's id in `bolkId` (otherwise `null`). The section's `varighetMin` is the time set aside for it. When the section has items, they are what count in the times, and the section has the first item's `start`. `lovsangFyller` is `true` on a section that people with the Worship access can fill.
- `planPublisert` is `false` when the run sheet is a draft. The key sees the draft, as an administrator does.
- A person from `GET /personer` has `status` `active`, `invited`, `disabled` or `gjest` (guest). A guest is on the staffing without an account: they have only a name (`epost` is `null`), never sign in and get no notifications. In the staffing, a guest appears like everyone else.

## Writing

With the scopes `moter-skriv` and `sanger-skriv`, a system such as a presentation program can create and change things. Send JSON with the header `Content-Type: application/json`.

| Address | Scope | Does |
|---|---|---|
| `POST /moter` | `moter-skriv` | Creates a service. Responds with the service as `GET /moter/{id}` |
| `PATCH /moter/{id}` | `moter-skriv` | Changes `dato`, `tid`, `tittel` or `informasjon` |
| `PUT /moter/{id}/bemanning` | `moter-skriv` | Sets who is in the roles that are sent. The other roles are not touched |
| `POST /moter/{id}/kjoreplan` | `moter-skriv` | Adds an item, also a song from the song library |
| `PATCH /moter/{id}/kjoreplan/{item}` | `moter-skriv` | Changes an item |
| `DELETE /moter/{id}/kjoreplan/{item}` | `moter-skriv` | Deletes an item |
| `PUT /moter/{id}/kjoreplan/rekkefolge` | `moter-skriv` | Puts the items in a new order |
| `POST /sanger` | `sanger-skriv` | Adds a song |
| `PATCH /sanger/{id}` | `sanger-skriv` | Changes a song |
| `POST /sanger/synk` | `sanger-skriv` | Adds or updates many songs, and finds the ones that already exist |

What is changed through the API follows the same rules as in the app:

- It is in the activity log with the key's name and “(API)”.
- Someone put on an assignment gets a notification and answers yes or no as usual. Someone taken off is told. An @mention in the information or a note notifies the person mentioned.
- The webhooks are sent. The service events have `kilde: "api"`, so the system can recognise its own changes.
- Services and songs are not deleted through the API. That is done in the app.

For all of them:

- `PATCH` only changes the fields that are sent. `null` empties a field that may be empty.
- If a field is wrong, the API responds 400 `felt` with its name in `felt`, and nothing is changed.
- The response has what was created or changed, in the same form as the read API.

### Services

```
curl -X POST https://showflow.church/t/your-church/api/v1/moter \
  -H "Authorization: Bearer sfk_..." -H "Content-Type: application/json" \
  -d '{ "dato": "2026-12-06", "tid": "11:00", "tittel": "Sunday service", "informasjon": "Bring coffee." }'
```

- `dato` and `tid` are required when the service is created. `tittel` and `informasjon` may be empty.
- A new service gets the church's usual kitchen tasks, and its run sheet is a draft when the church has chosen that.
- If the service is moved to another day, the rehearsal moves with it.

### Scheduling

```
PUT /moter/42/bemanning
{ "roller": [ { "rolle": 3, "personer": [12, 15] }, { "rolle": 4, "personer": [] } ] }
```

- `rolle` is an id from `GET /roller` or from the service's `bemanning`. `personer` are ids from `GET /personer`. An empty list empties the role.
- Only active and invited people and guests can be scheduled. A guest is confirmed straight away. A yes or no that has been given stands as long as the person stays in the role.
- Someone who has registered an absence that day is not scheduled and is listed in `oversett` in the response. One person in two roles is allowed, and is listed in `dobbeltbooket`.

### Run sheet

An item has the fields `tittel`, `type`, `sang`, `varighetMin`, `notat`, `toneart`, `tempoBpm`, `taktart` and `roller`. A new item can also have `ovelse` and `etter`.

- `type` is `sang`, `tale`, `bonn`, `nadverd`, `pause`, `annonsering` or `annet`. A section (`bolk`) is only created in the app, and a section cannot be given another type.
- The writing API never puts an item into a section or takes it out. An item inside a section stays there when it is changed, and when a section is deleted, the items inside are deleted with it.
- `sang` is the id of a song in the song library. If `tittel` is missing, the song's is used, and the type becomes `sang`. `null` unlinks the item from the song.
- `toneart`, `tempoBpm` and `taktart` on an item with a song only apply to this service. Without them, the song's apply.
- `roller` are the roles the item concerns. An empty list means everyone.
- `ovelse: true` puts the item in the rehearsal. The service must have a rehearsal.
- `etter` is the id of the item the new one should follow, or `0` for first. Without `etter` the item comes last. `etter` a section puts the item after everything in the section; an item inside a section gives 400 `punkt`.
- The order is sent as `{ "punkter": [302, 301] }`, with the items from one list: the service or the rehearsal. Items that are not included come last. The items must be from one level: the top-level items (a section moves with its contents) or the items in one section. Otherwise 400 `punkt`.

### Songs

A song has the fields `tittel`, `artist`, `ccli`, `toneart`, `tempoBpm` and `taktart`, and the lyrics as `tekst` or `chordpro`:

- `tekst` is plain lyrics. A line with only `[Verse 1]` becomes a heading, and other square brackets become ordinary brackets, so they are not read as chords.
- `chordpro` is ChordPro with chords, and is stored as it is.
- The lyrics replace what is there, including chords written in Showflow. The API never gives the lyrics out again.

`POST /sanger/synk` takes a list and finds the songs that already exist:

```
POST /sanger/synk
{ "sanger": [
  { "id": 9, "tittel": "How Great Thou Art", "ccli": "14181", "tekst": "[Verse 1]\nO Lord my God, when I in awesome wonder ..." },
  { "tittel": "New song", "artist": "The worship team" }
] }
```

- Each song is found by `id` when it is sent, otherwise by its CCLI number, otherwise by its title, ignoring upper and lower case.
- The response has one row per song with `nr` (its place in the list) and `handling`: `ny` (new), `endret` (changed), `uendret` (unchanged), `tvetydig` (several songs match, and nothing was done) or `feil` (with the code in `feil`).
- Keep the `id` from the response and send it next time. Then it always hits the right song, also when two songs have the same title.
- Two songs with the same title in the same request become two songs.

## Limits

- 300 requests per minute per key.
- 60 errors per minute from the same address before it is blocked for a minute.
- At most 10 keys and 10 webhooks per church.
- What is sent can be at most 1 MB. Lyrics can have at most 50,000 characters, and information and notes at most 10,000 characters.
- At most 50 songs per sync. The syncs for a church run one at a time.

## Webhooks

A webhook is an https address and a list of events. When one of them happens, Showflow sends a `POST` with JSON to the address. The address must be public: internal addresses and Showflow itself are rejected.

| Event | When |
|---|---|
| `mote.opprettet` | A service was created, in the app, by a recurring series, from the calendar or through the API |
| `mote.endret` | Date, time, title or information changed, or the service is gone from the calendar it came from (`avlyst`) |
| `mote.slettet` | A service was deleted |
| `bemanning.endret` | Someone was added to or removed from a service |
| `bemanning.svar` | Someone answered yes or no to an assignment |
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

- The service events have `data.mote` and `data.kilde`: `app`, `serie`, `kalender` or `api`.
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

## Stream Deck, Companion and OBS

For buttons and screens during the service there is a separate API. It shows the item that is running, the time left and the next item, and can press Next, Previous and Stop, as in the control room. It uses the person's own key, not the church's.

### The key

- Each person creates their own key under My account → Stream Deck and Companion. It is shown only once, and a new key makes the old one invalid at once.
- Only administrators, staff and service leaders have such a key. It gives the same access the person has in the control room.
- Role and status are checked on every request. A person who is deactivated or no longer has the role is turned away at once.
- Send the key in the header `Authorization: Bearer <key>`. For OBS, which cannot set headers, `?nokkel=<key>` in the address also works.
- The API requires the church to use run sheets, and is closed in the demos.

### The addresses

The address is the same as for the API above: the church's address in Showflow with `/api/v1` at the end.

| Address | Does |
|---|---|
| `GET /live` | Gives the status: the service, the item that is running, the time left and the next item. Changes nothing |
| `POST /live/neste` | Starts the next item, or the first when nothing is running. After the last item of the rehearsal, the service starts |
| `POST /live/forrige` | Goes back to the previous item |
| `POST /live/stopp` | Stops |
| `POST /live/tid?endring=1` | Gives the running item more or less time: `-5`, `-1`, `1` or `5` minutes |
| `GET /obs` | A page for a browser source in OBS, see below |

All of them take `?mote=<id>` to choose the service. Without it, a service where something is running (today or yesterday) is chosen, otherwise the last of today's services that starts within three hours, otherwise today's first. The buttons answer with the new status.

```
curl -X POST https://showflow.church/t/your-church/api/v1/live/neste \
  -H "Authorization: Bearer 3f9a..."
```

### The status

| Field | Is |
|---|---|
| `ok` | `true` |
| `mote` | The service: `id`, `tittel`, `dato` and `tid` |
| `del` | The list that is running: `mote` (the service) or `ovelse` (the rehearsal) |
| `punkt` | The item that is running. Empty when nothing is running |
| `nr` | The item's number in the list, `0` when nothing is running |
| `antall` | The number of items in the list |
| `neste` | The next item, and the first when nothing is running |
| `igjen` | The time left of the item, such as `4:32`, or `−0:15` when it has run over time. Empty without a duration |
| `igjen_sek` | The same in seconds, below zero when over time, `null` without a duration |
| `over_tid` | `true` when the item has run over time |
| `brukt` | How long the item has been running, such as `1:23`. Empty when nothing is running |
| `brukt_sek` | The same in seconds, `null` when nothing is running |
| `ferdig_ca` | When the service will finish, worked out from the durations, such as `12:15`. Empty when no items have a duration |
| `klokke` | The time in Norway, such as `11:42:07` |
| `startet` | When the item started (ISO 8601, UTC), `null` when nothing is running |
| `styrer` | The name of the person controlling the service, when it is someone else. Otherwise `null` |
| `kan_styre` | `true` when your buttons work right now |

### One controller

- Only one person controls a service at a time, as in the control room. A press on the Stream Deck is a press from the person who owns the key.
- If nobody is in control, or the person in control has been away for 90 seconds, you take control when you press.
- If someone else is in control, the press is turned away with `409`, and their name is in `styrer`. Ask them to hand over control in the control room.
- `GET /live` does not keep control. If someone asks for it from the control room, they get it after 60 seconds, as you cannot answer from the Stream Deck.

### Errors

An error has `"ok": false` and a code in `feil`:

| Code | Status | Means |
|---|---|---|
| `nokkel` | 401 | The key is missing, wrong, replaced or deleted, or the person is deactivated |
| `tilgang` | 403 | The person is not an administrator, staff or a service leader |
| `modul` | 404 | The church does not use run sheets |
| `ingen-mote` | 404 | No service today, or the service in `?mote=` does not exist in the church |
| `finnes-ikke` | 404 | The address does not exist |
| `handling` | 400 | A button or a time change the API does not know |
| `annen-styrer` | 409 | Someone else is controlling the service. Their name is in `styrer` |
| `for-mange` | 429 | Too many requests. Wait a minute |
| `intern` | 500 | Something went wrong on our side. Try again later |

### Limits for Stream Deck and OBS

- 600 requests per minute per person. That is plenty for asking every second.
- 1200 requests per minute from the same address, in total.
- 60 attempts with a wrong key per minute from the same address.

### Companion

In Bitfocus Companion, the “Generic HTTP” module works:

1. Base URL: the church's address with `/api/v1`, such as `https://showflow.church/t/your-church/api/v1`.
2. Add the header `Authorization: Bearer <key>` to every request.
3. The buttons send `POST` to `live/neste`, `live/forrige`, `live/stopp` and `live/tid?endring=1`.
4. The button text is fetched with `GET live`, for example `punkt`, `igjen`, `neste` and `ferdig_ca`.

### OBS

`GET /obs?nokkel=<key>` gives a page with a transparent background for a browser source in OBS (1920 × 1080). It shows the item and the time left at the bottom while something is running.

- `?vis=` chooses what is shown: `punkt`, `tid`, `neste` and `klokke`, separated by commas. The default is `punkt,tid`.
- `?plass=oppe` moves the bar to the top.
- `?mote=<id>` chooses the service.

The key is in the address, so treat the address like a password.
