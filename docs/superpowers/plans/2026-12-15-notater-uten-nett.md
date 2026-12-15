# Notater uten nett – plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Et møte kan åpnes uten nett på en enhet som har hentet det, med kjøreplanen og egne notater, og notater skrevet uten nett sendes når nettet er tilbake uten at noe går tapt.

**Architecture:** Mønsteret fra kontrollrommet. En JSON-rute gir møtene til den innloggede, og et skript på hver side i organisasjonen lagrer dem i `localStorage` sammen med en skallside (uten noe personlig) i service workerens lager. Uten nett sender service workeren sidenavigasjoner i organisasjonen til skallet, som tegner møtet fra lagringen. Notater havner i en kø og sendes til en egen rute som slår sammen tekstene når notatet er endret et annet sted.

**Tech Stack:** Node 20, Express 5, EJS 7, MariaDB, vanlig nettleser-JS (ingen bygging), service worker, playwright-core (test-nettleser).

**Spec:** `docs/superpowers/specs/2026-12-15-notater-uten-nett-design.md`

## Global Constraints

- Versjon **1.107.0**; CHANGELOG øverst («Notater i kjøreplanen uten nett»), sjekk `/endringslogg`.
- Tester kjøres med Node 20: `export PATH=/opt/homebrew/opt/node@20/bin:$PATH`. I denne arbeidskopien: kopier `.env`, lenk `node_modules` fra hovedmappa, og sett `UPLOADS_MAPPE` til en mappe utenfor `.claude/` (ellers feiler designfilene i test-sikkerhet).
- Ingen bokstavelig tekst i maler eller klient-JS. Nye tekster under `utenNett.*` i alle åtte `locales/*.json`; nb og en ordentlig, de seks andre korte. Engelsk: «service», «run sheet». Klient-JS får tekstene gjennom et `data-tekster`-attributt (JSON), som `handlinger.js`.
- Innebygde skript har `nonce="<%= locals.nonce %>"`; ingen onclick/onsubmit. Nye filer i maler med `eiendel(…)`.
- Ny side: `<main id="innhold">`, hopp-lenken, en lenke med `data-tilbake`.
- Alt bak modulen Kjøreplan (`kreverModul('kjoreplan')` i server.js) og innlogging.
- Dataene inneholder aldri e-post eller telefon, og aldri andres private notater. En plan som er skjult for leseren (`planUtkast.forLeser`), gir ingen punkter og ingen notater.
- Feil i JSON-svar er koder (`punkt`, `csrf`, `mote`, `for-lang`), ikke setninger.
- Tester som sletter, er avgrenset til testens egne id-er. Én commit per oppgave, med `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Ingen push.

## Review Focus

1. Et punkt som er slettet fra kjøreplanen før notatet ble sendt: notatet havner under «Kunne ikke lagres» med teksten synlig, aldri borte (Oppgave 3: 400; Oppgave 5: klienten).
2. Innloggingen gikk ut eller CSRF-tokenet ble byttet mens notater lå i køen: køen står, nytt token hentes, og notatene sendes etter innlogging (Oppgave 5).
3. Det samme notatet endret to ganger uten nett: køen beholder den FØRSTE `fra` og den siste teksten, så det blir ingen «Skrevet uten nett» når serveren ikke var endret (Oppgave 1 og 5).
4. En plan som blir utkast etter at den ble hentet: neste henting fjerner punktene fra enheten (Oppgave 4).
5. En sammenslått tekst lengre enn `MAKS_NOTAT` (5000): serverens tekst står urørt, og klienten legger notatet under «Kunne ikke lagres» (Oppgave 3 og 5).

---

### Task 1: Den rene logikken (`src/utenNett.js`)

**Files:**
- Create: `src/utenNett.js`, `scripts/test-uten-nett.js`
- Modify: `package.json` (skriptet `test-uten-nett`, og med i `test` rett etter `test-bolker`)

**Interfaces:**
- Produces:
  - `tilData(mote, { base, t, mineNotater, mittMoteNotat, delteNotater }) -> MoteData` der `mote` er fra `planUtkast.forLeser`. `MoteData = { id, tittel, dato, tid, info, adresse, planSkjult, punkter: Punkt[], ovelse: null | { dato, tid, punkter: Punkt[] }, mineNotater: { [punktId]: string }, mittMoteNotat: string, delteNotater: { [punktId]: { navn, notat }[] } }`, `Punkt = { id, tittel, type, typeNavn, start: 'HH:MM'|null, varighetMin, notat, toneart, bolkId }`. `info` = `mote.notat`, `adresse` = `${base}/mote/${id}`, `start` fra `helpers.punktTider`, `typeNavn` fra `helpers.kjoreplanTypeNavn(type, t)`. Med `planSkjult`: `punkter: []`, `ovelse: null`, alle notatfeltene tomme.
  - `slaSammen({ naa, fra, ny, overskrift }) -> { tekst, slattSammen }`.
  - `formaterSkrevet(ms, sprak) -> string` (Europe/Oslo, dag, kort måned, tid; `Intl.DateTimeFormat`).

- [ ] **Step 1: Skriv testene i `scripts/test-uten-nett.js`** (samme `lagTeller`-mønster som `test-bolker.js`, ingen database):

```js
// slaSammen (trimmet sammenligning)
sjekk('uendret på serveren: den nye teksten', slaSammen({ naa: 'a', fra: 'a', ny: 'b', overskrift: 'H:' }), { tekst: 'b', slattSammen: false });
sjekk('samme tekst begge steder: ingen endring', slaSammen({ naa: 'b', fra: 'a', ny: 'b', overskrift: 'H:' }), { tekst: 'b', slattSammen: false });
sjekk('endret på serveren: begge, serverens først', slaSammen({ naa: 'telefon', fra: '', ny: 'ipad', overskrift: 'H:' }), { tekst: 'telefon\n\nH:\nipad', slattSammen: true });
sjekk('slettet uten nett, men endret på serveren: serverens står', slaSammen({ naa: 'telefon', fra: 'gammel', ny: '', overskrift: 'H:' }), { tekst: 'telefon', slattSammen: true });
sjekk('slettet uten nett, uendret på serveren: tomt', slaSammen({ naa: 'gammel', fra: 'gammel', ny: '', overskrift: 'H:' }), { tekst: '', slattSammen: false });
sjekk('mellomrom rundt teller ikke som endring', slaSammen({ naa: ' a\n', fra: 'a', ny: 'b', overskrift: 'H:' }).slattSammen, false);
// tilData: møtet kl. 11:00 med punktene (formen fra tilMoteObjekt) Velkomst 5 min, bolken Lovsang (id 2, type 'bolk', 15 min)
// med Sang A 4 min og Sang B 6 min inni (bolkId 2), og Kunngjøring uten varighet; øvelsen kl. 09:00 med Lydsjekk 15 min.
sjekk('punktene i rekkefølge, med bolkId og klokkeslett fra punktTider', data.punkter.map((p) => [p.tittel, p.bolkId, p.start]),
    [['Velkomst', null, '11:00'], ['Lovsang', null, '11:05'], ['Sang A', 2, '11:05'], ['Sang B', 2, '11:09'], ['Kunngjøring', null, '11:15']]);
sjekk('øvelsen med egne klokkeslett', data.ovelse.punkter.map((p) => [p.tittel, p.start]), [['Lydsjekk', '09:00']]);
sjekk('adressen og informasjonen', [data.adresse, data.info], ['/t/x/mote/7', 'Kom tidlig']);
sjekk('ingen e-post, telefon eller tildelinger i dataene', /@|telefon|tildelinger|epost/.test(JSON.stringify(data)), false);
sjekk('skjult plan: ingen punkter, ingen øvelse, ingen notater', [skjult.punkter, skjult.ovelse, skjult.mineNotater, skjult.mittMoteNotat, skjult.delteNotater], [[], null, {}, '', {}]);
sjekk('formaterSkrevet bruker norsk tid', formaterSkrevet(Date.UTC(2026, 11, 15, 17, 40), 'nb').includes('18'), true);
```

- [ ] **Step 2: Kjør og se at den feiler**

Run: `node scripts/test-uten-nett.js`
Expected: FAIL, «Cannot find module '../src/utenNett'».

- [ ] **Step 3: Lag `src/utenNett.js`** med de tre funksjonene. `slaSammen`: trim begge; `ny === naa` → ingen endring; `naa === fra` → `ny`; `ny` tom → `naa` og `slattSammen: true`; ellers `naa ? naa + '\n\n' + overskrift + '\n' + ny : ny`, `slattSammen: !!naa`. `tilData` er en hviteliste: bygg hvert felt for seg, aldri `{ ...mote }`.

- [ ] **Step 4: Kjør og se at den går gjennom**

Run: `node scripts/test-uten-nett.js`
Expected: «Alle N sjekker gikk gjennom.»

- [ ] **Step 5: Commit** (`src/utenNett.js`, `scripts/test-uten-nett.js`, `package.json`): «Notater uten nett: den rene logikken».

### Task 2: Møtene til enheten (`GET /uten-nett/data`) og skallet (`GET /uten-nett`)

**Files:**
- Create: `src/routes/utenNett.js`, `views/utenNett.ejs`
- Modify: `src/repos/meetings.js`, `server.js`, `locales/*.json` (8), `scripts/test-skjema.js`, `scripts/test-moduler.js`

**Interfaces:**
- Consumes: `tilData` (Task 1).
- Produces:
  - `meetingsRepo.hentForUtenNett(tenantId, userId, { fra, til, ekstra }) -> Mote[]` (som `hentForPerson`, med `tilMoteObjekt`): møter der personen har en tildeling som ikke er `avslatt` og `dato` eller `ovelse_dato` er mellom `fra` og `til`, ELLER `id IN ekstra` med `dato >= fra`. Sortert på dato, tid, id, høyst 30.
  - `GET <base>/uten-nett/data?apnet=1,2,3` → `{ hentet: ISO, csrf, brukerId, moter: MoteData[] }`. `fra` = i går (`leggTilDager(iDag(), -1)`), `til` = om 14 dager. `apnet`: høyst 10 id-er gjennom `tilId`, resten ignoreres. Hvert møte går gjennom `planUtkast.forLeser(…, ...planUtkast.leser(res))`; notatene (`punktNotaterRepo.hentForBrukerOgMote`, `moteNotaterRepo.hent`, `punktNotaterRepo.hentDelteForLeser`) hentes bare når planen ikke er skjult. `Cache-Control: private, no-store`.
  - `GET <base>/uten-nett` → skallet `views/utenNett.ejs`: ingen CSRF, ingen navn, ingen møtedata. `<main id="innhold">` med `<h1>` (organisasjonens navn), en tom `<div id="un-innhold">`, en `<a href="<base>/" data-tilbake>`, og `<script src="eiendel('/uten-nett.js')" data-modus="skall" data-base="…" data-tekster='…'>` (fylles i Task 5). Malen sender `utenNettSkall: true` til `head.ejs`.
  - Tekstnøkler (nb / en, ordrett): `utenNett.tittel` «Uten nett» / «Offline»; `utenNett.banner` «Uten nett – kjøreplanen er fra {tid}» / «Offline – run sheet from {tid}»; `utenNett.klar` «Klar uten nett · hentet {tid}» / «Available offline · downloaded {tid}»; `utenNett.lagretLokalt` «Lagret på enheten – sendes når nettet er tilbake» / «Saved on this device – will be sent when you're back online»; `utenNett.sendt` «Sendt» / «Sent»; `utenNett.slattSammen` «Notatet var endret et annet sted. Begge tekstene er tatt vare på.» / «This note had been changed elsewhere. Both texts have been kept.»; `utenNett.skrevetUtenNett` «Skrevet uten nett {tid}:» / «Written offline {tid}:»; `utenNett.lagredeMoter` «Lagrede møter» / «Saved services»; `utenNett.ingenMoter` «Ingen møter er lagret på denne enheten. Åpne Showflow med nett først.» / «No services are saved on this device. Open Showflow while online first.»; `utenNett.ikkeLagret` «Dette møtet er ikke lagret på enheten.» / «This service isn't saved on this device.»; `utenNett.kunneIkkeLagres` «Kunne ikke lagres. Kopier teksten før du fjerner den:» / «Couldn't be saved. Copy the text before you remove it:»; `utenNett.fjern` «Fjern» / «Remove»; `utenNett.loggInn` «Logg inn for å sende notatene dine.» / «Sign in to send your notes.»; `utenNett.mittNotat` «Mitt notat» / «My note». Gjenbruk det som finnes (`mote.mineNotater`, `utkast.ikkePublisert`, øvelsens overskrift).

- [ ] **Step 1: Skriv testene** i en ny `async function kjorUtenNett(basis, A, Bo, okter, csrf)` i `test-skjema.js`, kalt fra `kjor` etter «Delte notater», med overskriften «Notater uten nett (v1.107): møtene til enheten»:
  - medlem: `GET ${M0}/uten-nett/data` (M0 = organisasjonens base) gir `A.m1` med punkttitlene, `csrf` lik medlemmets token, og `JSON.stringify(svar)` uten `@` og uten `telefon`.
  - adminens private notat på et punkt i `A.m1` er ikke med hos medlemmet; et notat admin deler med alle, står i `delteNotater`.
  - `?apnet=<et møte i Bo>,abc,<A.m2 utenfor 14 dager>`: Bo-møtet aldri med, `abc` gir 200, `A.m2` med (åpnet selv); et møte fra forrige uke er ikke med selv om det står i `apnet`.
  - `plan_publisert = FALSE` på `A.m1`: medlemmet får `planSkjult: true`, og ingen punkttittel finnes i svaret; admin får punktene. Sett tilbake etterpå.
  - ikke innlogget: 302 til `/logg-inn`; `GET ${M0}/uten-nett` som medlem: 200 og ingen `csrf`/`name="csrf"` og ingen personnavn i HTML-en; `tilgjengelighetsfunn` (fra test-crawl) på skallet gir `[]`.
  - I `test-moduler.js` `RUTER`: `/uten-nett` og `/uten-nett/data` under `kjoreplan`.

- [ ] **Step 2: Kjør og se at det feiler**

Run: `node scripts/test-skjema.js`
Expected: FAIL på «Notater uten nett»-sjekkene (404 på `/uten-nett/data`).

- [ ] **Step 3: Lag repo-funksjonen, ruteren og malen**; monter `tenantRouter.use('/uten-nett', kreverModul('kjoreplan'), require('./src/routes/utenNett'))` ved siden av `/kontrollrom`, med `kreverInnlogget` i ruteren. Legg tekstene i alle åtte språkfilene.

- [ ] **Step 4: Kjør og se at det går gjennom**

Run: `node scripts/test-skjema.js && node scripts/test-moduler.js && node scripts/test-oversettelser.js`
Expected: alle tre «Alle N sjekker gikk gjennom.»

- [ ] **Step 5: Commit**: «Notater uten nett: møtene til enheten og skallet».

### Task 3: Notatene tilbake (`POST /mote/:id/notat/synk`)

**Files:**
- Modify: `src/routes/moteVisning.js`, `scripts/test-skjema.js`

**Interfaces:**
- Consumes: `slaSammen`, `formaterSkrevet` (Task 1).
- Produces: `POST <base>/mote/:id/notat/synk`, skjema-kodet `{ csrf, punktId: '<id>' | '', fra, tekst, skrevet: '<ms>' }`. Under `/:id/notat`, så `kreverModul('kjoreplan')` og `stengUtkast` gjelder av seg selv. Svar:
  - `200 { ok: true, tekst, slattSammen }` — lagret (punktnotat via `punktNotaterRepo.settNotat(…, { meetingId })` uten `deling`, møtenotat via `moteNotaterRepo.settNotat`). Gjeldende tekst leses med `hentEtt`/`moteNotaterRepo.hent`; `overskrift` = `t('utenNett.skrevetUtenNett', { tid: formaterSkrevet(skrevet, res.locals.valgtSprak) })` (`skrevet` gjennom `Number`, ugyldig = nå). `kringkastOppdatering` når `delt || varDelt`.
  - `200 { ok: false, feil: 'for-lang' }` — sammenslått tekst over `MAKS_NOTAT`; ingenting lagres.
  - `400 { ok: false, feil: 'punkt' }` — punktet finnes ikke i møtet (`meetingsRepo.allePunkter`).
  - `403 { ok: false, feil: 'csrf' }`, `404 { ok: false, feil: 'mote' }` når møtet ikke finnes.

- [ ] **Step 1: Skriv testene**:
  - I `moteRuter`: `{ sti: '/notat/synk', felter: { punktId: String(A.velkommen), fra: '', tekst: 'Uten nett', skrevet: '0' }, avvist: [], far: 'medlem' }`, og stien i `jsonUten`-lista (403 uten CSRF).
  - Ny overskrift «Notater uten nett (v1.107): notatene tilbake» i `kjorUtenNett`: (a) `fra` lik serverens → lagret, `slattSammen: false`; (b) notatet endret i databasen etterpå, så `synk` med gammel `fra` → begge tekstene og `nb['utenNett.skrevetUtenNett']` før `{tid}`, `slattSammen: true`; (c) tom `tekst` med `fra` lik serverens → raden borte; tom `tekst` med annen `fra` → serverens tekst står; (d) punkt fra et annet møte → 400 `punkt`, ingenting lagret; (e) `punktId: ''` → `mote_notater`, også med sammenslåing; (f) et notat delt med alle, endret via `synk` → `delt_alle` fortsatt 1; (g) sammenslått tekst over 5000 tegn → `{ ok: false, feil: 'for-lang' }` og databasen uendret; (h) `plan_publisert = FALSE` → 404 for medlemmet, 200 for admin.

- [ ] **Step 2: Kjør og se at det feiler**

Run: `node scripts/test-skjema.js`
Expected: FAIL (404 på `/notat/synk`).

- [ ] **Step 3: Lag ruten** rett under `POST /:id/notat` i `moteVisning.js`. `punktId` gjennom `tilId`; tekstene trimmes og kortes til `MAKS_NOTAT` før sammenligning.

- [ ] **Step 4: Kjør og se at det går gjennom**

Run: `node scripts/test-skjema.js`
Expected: «Alle N sjekker gikk gjennom.» (også løkka med lange tekster og «abc»).

- [ ] **Step 5: Commit**: «Notater uten nett: notatene tilbake, med sammenslåing».

### Task 4: Lagret på enheten, og skallet uten nett (service worker og sidene)

**Files:**
- Create: `public/uten-nett.js`
- Modify: `public/sw.js`, `views/partials/head.ejs`, `views/moteVisning.ejs`, `scripts/test-nettleser.js`

**Interfaces:**
- Consumes: rutene fra Task 2.
- Produces:
  - **Lagringen** (prefiks `P = 'showflow-uten-nett:' + base + ':'`): `P+'sist'` = brukerId; `P+id+':moter'` = svaret fra `/uten-nett/data` (`{ hentet, csrf, moter }`); `P+id+':apnet'` = møte-id-er åpnet på møtesiden (høyst 10, nyeste først); `P+id+':ko'` og `P+id+':ikkeLagret'` (Task 5); `P+id+':skall'` = når skallet sist ble lagret (ms).
  - **`public/uten-nett.js`**, modus fra `data-modus` på skript-taggen:
    - `aktiv` (innlogget i organisasjonen, modulen på, ikke skallet): registrer `/sw.js`; hent `/uten-nett/data?apnet=…` ved lasting når siste henting er over 5 min gammel eller siden er en møteside (`data-mote-id` på `#uten-nett-status`), og ved `online`; lagre; legg skallet (`<base>/uten-nett`) og filene det viser til (`src=`/`href=` som begynner med `/`) i lageret `uten-nett-1` når `P+id+':skall'` er over 6 timer gammel. På møtesiden: vis `#uten-nett-status` med `utenNett.klar` når møtet står i lagringen.
    - `rydd` (en side i organisasjonen uten innlogget person, f.eks. innloggingen): slett alle nøkler som begynner med `P`, unntatt `…:ko` og `…:ikkeLagret` som ikke er tomme (designet, punkt 7).
    - `skall`: Task 5.
  - **`head.ejs`**: når `tenant` finnes og ikke `utenNettSkall`: `aktiv` når `session.user` hører til organisasjonen og `harModul(tenant, 'kjoreplan')`, ellers `rydd`. Ingen tag uten `tenant`.
  - **`sw.js`**: `VERSJON = 'v3'`, `UTEN_NETT = 'uten-nett-1'` beholdes i `activate`. En sidenavigasjon som feiler i nettet: kontrollrommet som før; ellers `base` = `/t/<navn>` fra stien (eller `''` på et egendomene), og `caches.match(base + '/uten-nett', { cacheName: UTEN_NETT })` før `/offline`. Filene skallet bruker (`/style.css`, `/uten-nett.js`, `/handlinger.js`, `/favicon.svg`, `/ikon.svg`): fra nettet, og fra lageret (`caches.match`, også `ignoreSearch`) når nettet feiler. Kontrollrommets regler er uendret.
  - **`moteVisning.ejs`**: `<p id="uten-nett-status" class="hjelpetekst" data-mote-id="<%= mote.id %>" data-tekst="<%= t('utenNett.klar') %>" hidden></p>` under møtets overskrift, bare når planen ikke er skjult og modulen Kjøreplan er på.

- [ ] **Step 1: Skriv testene** i en ny overskrift «Notater uten nett (v1.107): lagret på enheten, og skallet» i `test-nettleser.js`. Legg et medlem (`medlem`, uten tildelinger) til i `lagOrganisasjon`. I overskriften: et eget møte `unMote` (i dag kl. 18:00, «Uten nett-møte») med punktene «Første», «Andre», «Tredje» og «Slettes», en rolle «Lyd» og medlemmet satt på (`settTildelinger`), så de andre testene av `o.mote` ikke rører det. I en egen kontekst som medlemmet:
  - møtesiden for `unMote`: `#uten-nett-status` blir synlig og begynner med `nb['utenNett.klar'].split('{tid}')[0]`; `localStorage` har møtet med titlene «Første», «Andre», «Tredje»; `caches.has('uten-nett-1')` og skallet ligger der.
  - `server.stopp()` og `setOffline(true)`; `goto(${basis}${o.B}/mote/${unMote})` gir skallet: titlene står, og banneret begynner med `nb['utenNett.banner'].split('{tid}')[0]`; `goto(${basis}${o.B}/)` viser lista med møtet, og et trykk åpner det. `tilgjengelighetsfunn(await side.content())` gir `[]`.
  - server tilbake, `setOffline(false)`; `plan_publisert = FALSE` på `unMote`, last møtesiden på nytt: lagringen har `planSkjult: true` og ingen av titlene. Sett tilbake.
  - `goto(${o.B}/logg-ut)`: ingen nøkkel med prefikset igjen.

- [ ] **Step 2: Kjør og se at det feiler**

Run: `node scripts/test-nettleser.js`
Expected: FAIL på `#uten-nett-status` (finnes ikke).

- [ ] **Step 3: Lag `public/uten-nett.js` (modusene `aktiv` og `rydd`), og endre `head.ejs`, `moteVisning.ejs` og `sw.js`** som i Interfaces.

- [ ] **Step 4: Kjør og se at det går gjennom**

Run: `node scripts/test-nettleser.js && node scripts/test-crawl.js && node scripts/test-oversettelser.js`
Expected: alle «Alle N sjekker gikk gjennom.»

- [ ] **Step 5: Commit**: «Notater uten nett: lagret på enheten, og skallet uten nett».

### Task 5: Skrive notater uten nett, og sende dem

**Files:**
- Modify: `public/uten-nett.js` (modus `skall`, og køen i `aktiv`), `views/utenNett.ejs` (tekstene), `scripts/test-nettleser.js`

**Interfaces:**
- Consumes: lagringen (Task 4), `POST …/notat/synk` (Task 3).
- Produces:
  - **Skallet** finner møtet i `location.pathname` (`<base>/mote/<id>`) eller `?mote=`, ellers lista. Møtet: tittel, dato og tid, banneret med `hentet` (`Intl`, ukedag og klokkeslett, språket fra `<html lang>`), informasjonen, «Mine notater for møtet» (tekstfelt), øvelsen og møtets punkter (bolk som overskrift med punktene under, klassene `plan-punkter`/`punkt-bolk`/`punkt-i-bolk`), og per punkt: start, tittel, type, varighet, punktets notat, delte notater («Navn: tekst»), og «Mitt notat» (tekstfelt). All tekst fra lagringen settes med `textContent`. Skjult plan: `utkast.ikkePublisert`.
  - **Køen** (`P+id+':ko'`): `[{ moteId, punktId|null, fra, tekst, skrevet }]`, én per (møte, punkt). En ny endring av samme notat beholder den første `fra` og bytter `tekst`/`skrevet`. Lagres 400 ms etter siste tastetrykk; statusen under feltet er `utenNett.lagretLokalt`. Det lagrede møtet oppdateres også, så teksten står etter en ny innlasting.
  - **Sendingen** (`sendKo`), i `aktiv` ved lasting og `online` (uten lagret `csrf`, etter en utlogging: hent `/uten-nett/data` først), og i `skall` ved `online` og hvert 15. s: én om gangen med `csrf` fra lagringen. `ok: true` → ut av køen, møtet oppdateres med `tekst`, `utenNett.slattSammen` vises når `slattSammen`. `ok: false` (`for-lang`), 400 eller 404 → til `P+id+':ikkeLagret'` med teksten. 403 → hent `/uten-nett/data` på nytt (nytt token) og prøv én gang til. Sendt til innloggingen (`res.redirected` eller ikke JSON) → stopp, køen står, `utenNett.loggInn`. Nettfeil → stopp, køen står.
  - **«Kunne ikke lagres»** vises øverst i skallet, og på møtesiden i et `<div id="uten-nett-ikke-lagret" hidden>` rett under `#uten-nett-status`: teksten i et skrivebeskyttet felt og «Fjern».
  - **Skallet med nett**: når `/uten-nett/data` svarer med JSON, last den ekte adressen på nytt (`/uten-nett?mote=<id>` → `<base>/mote/<id>`, `/uten-nett` → `<base>/`), høyst én gang per 30 s (`sessionStorage`), så en server som svarer på data men ikke på sider, ikke gir en løkke.

- [ ] **Step 1: Skriv testene** i overskriften «Notater uten nett (v1.107): skrive og sende» (medlemmet fra Task 4 logger inn igjen og åpner møtesiden for `unMote` med nett, så møtet er lagret):
  - server nede, uten nett, skallet for `unMote`: skriv «Ipad-notat» i «Mitt notat» på «Andre»; statusen er `nb['utenNett.lagretLokalt']`; last på nytt (fortsatt uten nett): teksten står.
  - skriv «x», vent, skriv «Ipad-notat 2» i samme felt: køen har ett element for punktet, med `fra: ''`.
  - samtidig: sett medlemmets notat på «Første» til «Fra telefonen» rett i databasen, og skriv «Fra ipaden» på «Første» i skallet.
  - server tilbake og nett: innen 15 s har databasen «Ipad-notat 2» på «Andre» (uten `nb['utenNett.skrevetUtenNett']`-teksten), og på «Første» både «Fra telefonen» og «Fra ipaden» med `nb['utenNett.skrevetUtenNett'].split('{tid}')[0]` mellom; skallet laster så den ekte møtesiden.
  - et notat på «Slettes» skrevet uten nett, og punktet slettet i databasen før serveren starter igjen: havner under «Kunne ikke lagres» med teksten; «Fjern» tar det bort.
  - køen etter utlogging: blokker `**/notat/synk` med `side.route` (abort), skriv et notat uten nett, nett tilbake (køen står), `logg-ut`: de lagrede møtene er borte, køen står; logg inn igjen og fjern blokkeringen: notatet kommer i databasen.
  - ingen feil i `pageerror` i hele overskriften.

- [ ] **Step 2: Kjør og se at det feiler**

Run: `node scripts/test-nettleser.js`
Expected: FAIL på «Mitt notat» (skallet viser ikke tekstfelt ennå).

- [ ] **Step 3: Lag modusen `skall` og køen** i `public/uten-nett.js`, og fyll `data-tekster` i `views/utenNett.ejs` med `jsonForScript`-trygg JSON av tekstene skallet bruker.

- [ ] **Step 4: Kjør og se at det går gjennom**

Run: `node scripts/test-nettleser.js && node scripts/test-oversettelser.js`
Expected: «Alle N sjekker gikk gjennom.» begge.

- [ ] **Step 5: Commit**: «Notater uten nett: skrive uten nett, og sende når nettet er tilbake».

### Task 6: Personvern, versjon og hele pakken

**Files:**
- Modify: `juss/nb/personvern.md`, `juss/en/personvern.md`, `CHANGELOG.md`, `package.json`, `package-lock.json`, `ROADMAP.md`

- [ ] **Step 1:** Punkt 4 i personvernerklæringen (begge språk), setningen om lagring i nettleseren: legg til «og til at møtene og notatene dine kan åpnes uten nett» / «and so your services and notes can be opened offline». Ingen ny overskrift (test-tilgang krever samme oppbygning).
- [ ] **Step 2:** Versjon 1.107.0 i `package.json` og `package-lock.json`; CHANGELOG-oppføring øverst (hva teknikeren merker, at det er sikrest på hjemskjermen, og at det ikke viser hvor langt møtet har kommet uten nett); ROADMAP: ønsket fra kunden som gjort i 1.107.0.
- [ ] **Step 3: Hele pakken**

Run: `UPLOADS_MAPPE=<mappe utenfor .claude> npm test > <logg> 2>&1; echo $?`
Expected: `0`, og ingen `✗` i loggen.

- [ ] **Step 4: Commit**: «Versjon 1.107.0: notater i kjøreplanen uten nett».
