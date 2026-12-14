# Bolker i kjøreplanen og tilgangen Lovsang – gjennomføringsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Planleggeren kan lage bolker (en boks med punkter inni) i kjøreplanen, og den som har tilgangen Lovsang, kan fylle lovsangsbolkene på alle møter, bruke sangbiblioteket og se utkast.

**Architecture:** En bolk er et punkt i `kjoreplan_items` med `type = 'bolk'`; punktene inni har `forelder_id`. Én rekkefølge som i dag, med regelen at innholdet alltid står rett etter bolken, holdt ved like av én funksjon etter hver skriving, så alle som leser med `ORDER BY rekkefolge` får riktig liste. Den rene logikken (rekkefølge, hva som kjøres, tid, hvem som får endre) bor i en ny fil `src/bolker.js` uten database; live bruker `livePunkter`, som gir punktene som kjøres.

**Tech Stack:** Node 20, Express 5, MariaDB (mysql2), EJS 7, egne assert-skript som tester (ingen testrammeverk).

**Spec:** `docs/superpowers/specs/2026-12-06-bolker-i-kjoreplanen-design.md` (godkjent 7. des 2026). Les også `../CLAUDE.md` (prosjektets regler).

## Global Constraints

- Tester kjøres med Node 20: `export PATH=/opt/homebrew/opt/node@20/bin:$PATH`.
- Migrering `migrations/094_bolker_lovsang.sql`; navngitte nøkler/indekser (`fk_kjoreplan_forelder`, `fk_mal_forelder`, `idx_kjoreplan_forelder`, `idx_mal_forelder`); må tåle å kjøres to ganger (`IF NOT EXISTS`).
- Engelsk: bolk = «section», Lovsang = «Worship», møte = «service», kjøreplan = «run sheet».
- Hver ny tekst i alle åtte `locales/*.json` med samme nøkkel (nb og en grundig, de seks andre korte); ingen bokstavelig tekst i maler eller klient-JS; tekster med tall via `t(nøkkel, { n })`; `npm run test-oversettelser` grønn.
- Nye aktivitetshandlinger i `HANDLINGER` (`src/aktivitetstekst.js`) med `aktivitet.*`-nøkler på alle åtte språk.
- Nye adresser med id: `bolkId` legges i `TALLPARAMETRE` i `src/ruter.js`; ny ruter med `lagRouter`; id-er fra skjema med `helpers.tilId`; tekst kortes til kolonnens lengde (tittel 255, toneart 20, taktart 10).
- Nye sider: `<main id="innhold">`, hopplenken, og meny eller lukkelenke med `data-tilbake`; nye skript med `nonce="<%= locals.nonce %>"` og `eiendel(…)`; aldri `onclick`.
- Ny rute eller lenke: `kreverModul(...)` på ruten og `harModul(...)` i malen; ruten i `RUTER` i `scripts/test-moduler.js`.
- CSS: linjer med `--skille`, flater med `--flate`, aldri `color: var(--grantre)`; begge mørk-modus-blokkene like.
- Lovsang leses fra databasen ved hver forespørsel, aldri fra økta.
- Arbeid på en lokal gren `bolker`. Commit per oppgave bare når brukeren har sagt ja til det; ingen push før brukeren ber om det.
- En test som sletter, er avgrenset til testens egne id-er. Ta `mysqldump` av utviklingsdatabasen og stopp dev-serveren før sabotasjerunden.

## Review Focus

1. **En bolk med innhold får en annen type** (planleggeren bytter «Bolk» til «Sang»): punktene inni skal bli vanlige punkter på samme plass, ikke forsvinne eller bli usynlige. Test i oppgave 2.
2. **Det aktive punktet er en bolk som får sitt første punkt mens møtet kjører**: live skal vise bolken, og «Neste» går til det første punktet inni, uten feil. Test i oppgave 5.
3. **En gammel fane sender dra-og-slipp med id-er fra to nivåer eller to bolker**: ingenting endres. Test i oppgave 2.
4. **Lovsang tas bort mens personen har siden for bolken åpen**: neste skjema avvises og endrer ingenting. Test i oppgave 8.
5. **En bolk slettes med sanger som har vedlegg**: filene til punktene inni slettes også fra disken, bare de. Test i oppgave 4.

---

### Task 1: Den rene logikken i `src/bolker.js`

**Files:**
- Create: `src/bolker.js`
- Create: `scripts/test-bolker.js`
- Modify: `package.json` (skriptet `test-bolker`, og først i `test`)

**Interfaces:**
- Produces (alle tar og gir punktobjekter `{ id, type, bolkId, tittel, varighetMin, lovsangFyller, ... }` i lagret rekkefølge; ingen muterer input):
  - `ordne(punkter) → number[]`: id-ene i riktig orden. En bolk er et punkt med `type === 'bolk'` og uten `bolkId`. Et punkt hvis `bolkId` ikke peker på en slik bolk i lista, regnes som et vanlig punkt øverst. Hver bolk etterfølges av sine punkter i deres innbyrdes rekkefølge.
  - `foreldreloseIder(punkter) → number[]`: punkter med `bolkId` som ikke peker på en gyldig bolk i lista (skal få `forelder_id = NULL`).
  - `kjorbare(punkter) → punkt[]`: bolker MED innhold er tatt ut; punktene inni har `bolk: { id, tittel, nr, antall }` (nr fra 1). En tom bolk står som et vanlig punkt.
  - `berik(punkter) → punkt[]`: hver bolk får `innhold: { antall, minutter }`.
  - `minutter(punkter) → number`: summen av `varighetMin > 0` over `kjorbare`.
  - `nyRekkefolge(punkter, ider) → number[] | null`: dra-og-slipp. `ider` skal være søsken på ett nivå (bare øverste nivå, eller bare punktene i én bolk); da gis hele lista i riktig orden. Blandede nivåer, flere bolker eller ingen kjente id-er gir `null`. Søsken som mangler i `ider`, beholder plassen bakerst, som i dag.
  - `flytt(punkter, id, retning) → number[] | null`: `'opp'`/`'ned'` bytter med søskenet på samme nivå (en bolk flyttes med innholdet). Ingen nabo gir `null`.
  - `forelderIndekser(punkter) → Array<number | null>`: for kopiering; indeksen til bolken i den samme lista, ellers `null`.
  - `medInnhold(punkter, id) → punkt[]`: punktet og, er det en bolk, punktene inni.
  - `REDIGERERE = ['admin', 'ansatt', 'moteleder']` og `kanEndre({ rolle, lovsang }, bolk) → boolean`: sant for REDIGERERE; for Lovsang bare når `bolk.type === 'bolk' && bolk.lovsangFyller`.

- [ ] **Step 1: Skriv `scripts/test-bolker.js` (samme `sjekk(navn, betingelse)`-stil som `test-chordpro.js`, ingen database)** med disse sjekkene:
  - `ordne`: `[A, B(bolk), C(i B), D, E(i B)]` → `[A, B, C, E, D]`; et punkt med `bolkId` til en ikke-bolk og et med `bolkId` til en bolk som selv har `bolkId` står øverst; `foreldreloseIder` gir nøyaktig de to.
  - `kjorbare`: bolken med to punkter er borte, punktene har `bolk: { id: B, tittel: 'Lovsang', nr: 1, antall: 2 }` og `nr: 2`; en tom bolk står igjen uten `bolk`.
  - `berik`/`minutter`: bolk 15 min med sanger 5+7 → `innhold: { antall: 2, minutter: 12 }`, `minutter` = 12 + de andre; tom bolk 15 → 15 telles.
  - `nyRekkefolge`: snu øverste nivå (bolken tar med seg innholdet); snu punktene i bolken; bland nivåer → `null`; id fra to bolker → `null`.
  - `flytt`: `'ned'` på A over en bolk med to punkter gir bolken først og A etter innholdet; `'opp'` på første punkt i en bolk → `null`.
  - `forelderIndekser`, `medInnhold`.
  - `kanEndre`: alle fem kombinasjoner (moteleder + vanlig bolk sann; member uten Lovsang usann; member med Lovsang på lovsangsbolk sann, på vanlig bolk usann, på et vanlig punkt usann).
- [ ] **Step 2: Kjør** `node scripts/test-bolker.js` → feiler («Cannot find module '../src/bolker'»).
- [ ] **Step 3: Skriv `src/bolker.js`** med funksjonene over. Ren JS, `module.exports` med alle navnene.
- [ ] **Step 4: Kjør** `node scripts/test-bolker.js` → «Alle N sjekker gikk gjennom.»
- [ ] **Step 5: Legg `test-bolker` i `package.json` (eget skript, og først i `test`).**
- [ ] **Step 6: Commit** `src/bolker.js scripts/test-bolker.js package.json` – «Bolker: den rene logikken».

### Task 2: Migreringen og datalaget for møtets punkter

**Files:**
- Create: `migrations/094_bolker_lovsang.sql`
- Modify: `src/repos/meetings.js` (`PUNKTTYPER`, `tilPunktObjekt`, `tilMoteObjekt`, `livePunkter`, `leggTilPunkt`, `leggTilPunkter`, `settRekkefolge`, `oppdaterPunkt`, `flyttPunkt`, `hentForWs`; ny privat `ordneIMote`)
- Modify: `src/helpers.js` (`punktTider`, `ovelseOverlapp`), `src/ics.js` (`moteMinutter`)
- Modify: `src/utlevering.js` (`DATASETT`: de nye kolonnene)
- Test: `scripts/test-tilgang.js` (ny del «Bolker i datalaget»)

**Interfaces:**
- Consumes: alt fra Task 1.
- Produces:
  - Migrering: `kjoreplan_items.type` og `kjoreplan_mal_items.type` får `'bolk'`; `forelder_id INT NULL` (FK til egen tabell, `ON DELETE CASCADE`) og `lovsang_fyller BOOLEAN NOT NULL DEFAULT FALSE` på begge; `users.ekstra_tilganger` SET får `'lovsang'`.
  - Punktobjektet får `bolkId` (`forelder_id` eller `null`) og `lovsangFyller`. `mote.kjoreplan` og `mote.ovelse.punkter` er `bolker.berik(...)` (full liste med bolkene).
  - `livePunkter(mote)` gir `bolker.kjorbare(...)`.
  - `leggTilPunkt(tenantId, meetingId, { ...som før, bolkId, lovsangFyller }) → id | null`: `bolkId` må være en bolk øverst i samme møte og samme liste (ellers `null`, ingen rad); `type: 'bolk'` får aldri `bolkId`; `lovsangFyller` lagres bare på en bolk.
  - `leggTilPunkter(tenantId, meetingId, punkter)` godtar `forelderIndeks` og `lovsangFyller` per punkt.
  - `settRekkefolge` bruker `bolker.nyRekkefolge`, `flyttPunkt` bruker `bolker.flytt`; begge gir `null`/ingenting når den rene funksjonen gir `null`.
  - `oppdaterPunkt(..., { ...som før, bolkId, lovsangFyller })`: `undefined` = behold; `null` = ut av bolken.
  - `ordneIMote(tilkobling, meetingId)`: i samme transaksjon som skrivingen, låser møtets punkter (`FOR UPDATE`), nuller `foreldreloseIder`, og skriver `rekkefolge` 1..n per liste etter `bolker.ordne` (bare rader som endres). Kalles sist i hver funksjon over som skriver.
  - `punktTider(tid, punkter)`: en bolk med innhold legger ikke til tid, og får klokkeslettet til sitt første punkt; `ovelseOverlapp` og `ics.moteMinutter` bruker `bolker.minutter`.
  - `hentForWs` henter `forelder_id` og `lovsang_fyller`, og `kjoreplan` er `bolker.kjorbare(...)` (med `bolk`); `forsteIMotet` er det første som kjøres.

- [ ] **Step 1: Skriv sjekkene i `test-tilgang.js`** (egen organisasjon, ryddes som resten): bolk + to punkter lagt inn i omvendt rekkefølge står likevel rett etter bolken; `leggTilPunkt` med `bolkId` fra et annet møte, fra øvelsen, og til en ikke-bolk gir `null` og ingen rad; `type: 'bolk'` med `bolkId` lagres uten forelder; `oppdaterPunkt` med `bolkId: null` flytter punktet ut og etter bolken; **bytte bolkens type til `sang` gjør innholdet til vanlige punkter på samme plass (Review Focus 1)**; **`settRekkefolge` med id-er fra to nivåer eller to bolker endrer ingenting (Review Focus 3)**; `flyttPunkt` flytter bolken med innholdet; sletting av bolken sletter innholdet (CASCADE); `livePunkter` og `hentForWs` gir punktene inni med `bolk`; `punktTider` for `10:00`, bolk 15 (sanger 5+7) og tale 20 gir talen `10:12` og «Ferdig ca.» `10:32`; tom bolk gir `10:15`.
- [ ] **Step 2: Kjør** `npm run test-tilgang` → de nye sjekkene feiler.
- [ ] **Step 3: Skriv migreringen og endringene over.** Kjør `npm run migrate` to ganger (andre gang uten endringer).
- [ ] **Step 4: Kjør** `npm run test-tilgang` og `npm run test-redigering` → grønne (ingen endring for møter uten bolker).
- [ ] **Step 5: Commit** – «Bolker: migrering 094 og datalaget».

### Task 3: Malene, «Kopier fra» og faste møter

**Files:**
- Modify: `src/repos/kjoreplanMaler.js` (`opprettMedPunkter`, `finn`, `punkterFraMal`)
- Modify: `src/routes/mote.js` (`importer-mal`, `kopier-fra-mote`, `lagre-som-mal`)
- Modify: `src/repos/moteserier.js` (`brukMal`)
- Test: `scripts/test-redigering.js`

**Interfaces:**
- Consumes: `bolker.forelderIndekser`, `leggTilPunkter` med `forelderIndeks`/`lovsangFyller` (Task 2).
- Produces: malpunktene har `bolkId`/`lovsangFyller` når de leses, og `punkterFraMal` gir `forelderIndeks`. Et punkt i en bolk i øvelsen som blir et vanlig punkt (møtet får ingen øvelse), mister bolken bare hvis bolken også gjør det (`forelderIndeks` regnes etter filtreringen).

- [ ] **Step 1: Test** i `test-redigering.js`: et møte med bolken «Lovsang» (lovsang-merket, 15 min, to sanger) → «Lagre som mal» → «Sett inn mal» i et tomt møte gir samme struktur, merking og tider; «Kopier fra» det samme; en serie med malen fyller kommende møter med bolken (`moteserier.fyllFram`, avgrenset til testens serie).
- [ ] **Step 2: Kjør** `npm run test-redigering` → de nye sjekkene feiler.
- [ ] **Step 3: Endre de fire stedene.**
- [ ] **Step 4: Kjør** `npm run test-redigering` → grønn.
- [ ] **Step 5: Commit** – «Bolker: maler, kopiering og faste møter».

### Task 4: Kjøreplanens side for planleggeren

**Files:**
- Create: `views/partials/kjoreplanPunkt.ejs` (ett `<li>`, trukket ut av `kjoreplanListe.ejs`; tar `begrenset` = siden for bolken i Task 8)
- Modify: `views/partials/kjoreplanListe.ejs` (øverste nivå; en bolk er en `li.kjoreplan-bolk` med egen `ol.kjoreplan-sorterbar` for innholdet, «12 av 15 min» med `.over` i rødt over budsjettet, og «+ Legg til sang»/«+ Legg til punkt» inni)
- Modify: `views/partials/kjoreplanNyttPunkt.ejs` (typen «Bolk»; avkrysning «Lovsang kan fylle denne» når typen er bolk og organisasjonen har Sanger; skjult `bolkId` når skjemaet står inni en bolk)
- Modify: `views/moteKjoreplan.ejs` (dra-og-slipp per `ol`: bare direkte barn, `:scope > .kjoreplan-rad`), `public/style.css` (bolken og innrykket)
- Modify: `src/routes/mote.js` (`legg-til-punkt` og `oppdater-punkt` leser `bolkId`/`lovsangFyller` og et «Bolk»-valg i punktets skjema; `slett-punkt` sletter vedleggsfilene til `bolker.medInnhold`, og bekreftelsen sier antallet)
- Create: `src/punktSkjema.js` (`lesSangId(req)`, `lesArrangementId(req, sangId)`, `lesPunktFelter(req) → { tittel, type, toneart, tempoBpm, taktart, notat, varighetMin }`, `slettMedFiler(req, mote, punkt) → boolean`), flyttet ut av `mote.js` og brukt derfra
- Test: `scripts/test-redigering.js`, `scripts/test-nettleser.js`

**Interfaces:**
- Consumes: Task 2.
- Produces: `src/punktSkjema.js` som over (Task 8 bruker den); partialen `kjoreplanPunkt.ejs` med lokalene `punkt, i, listeTider, begrenset`.

- [ ] **Step 1: Tester**: i `moteRuter` (`test-redigering.js`) de nye feltene på `legg-til-punkt`/`oppdater-punkt`, så tilgangs- og CSRF-løkka dekker dem; HTML-sjekk av bolken med innrykk og «12 av 15 min»; **slette en bolk med en sang som har et vedlegg sletter fila på disken, og ingen annen (Review Focus 5)**; i `test-nettleser.js`: dra bolken under talen (innholdet følger med) og dra et punkt innenfor bolken.
- [ ] **Step 2: Kjør** `npm run test-redigering` og `npm run test-nettleser` → de nye sjekkene feiler.
- [ ] **Step 3: Gjør endringene over.**
- [ ] **Step 4: Kjør** de to testene, `npm run test-oversettelser` og `npm run test-crawl` → grønne.
- [ ] **Step 5: Se siden i nettleseren** (lys, mørk, 375 px).
- [ ] **Step 6: Commit** – «Bolker: kjøreplanens side».

### Task 5: Under møtet – live, kontrollrommet, sceneklokka og API-et

**Files:**
- Modify: `src/ws.js` (`byggStatus`: `bolk` på punktene og på aktivt/neste), `views/moteLive.ejs` (overskrift «Lovsang · 2 av 4» over det aktive og i lista), `views/moteScene.ejs` (bolkens navn over punktet)
- Modify: `src/routes/mote.js` (`styringData`: `bolk` på punktene; `videre.punkter` og `synk` bruker `bolker.kjorbare(mote.kjoreplan)`), `public/kontrollrom.js` (viser bolken; ingen ny logikk for «Neste»)
- Modify: `src/styringHandling.js` og `src/routes/api.js` (første punkt i møtet = første som kjøres), `src/tidsbruk.js` (planen = `kjorbare`)
- Test: `scripts/test-redigering.js` (styring/synk), `scripts/test-nettleser.js`, `scripts/test-api.js`

**Interfaces:**
- Consumes: `livePunkter`, `hentForWs`, `bolker.kjorbare` (Task 2).
- Produces: hvert punkt i live-statusen og `styringData` kan ha `bolk: { id, tittel, nr, antall }`.

- [ ] **Step 1: Tester**: synk med «Neste» gjennom bolken går punkt for punkt; en tom bolk er ett punkt; **det aktive punktet er en bolk, så legges det første punktet inn: live-statusen viser bolken, og «Neste» går til det nye punktet (Review Focus 2)**; API-ets `neste` fra øvelsen er det første som kjøres; nettleser: live viser «Lovsang · 2 av 4», kontrollrommet går gjennom bolken også uten nett.
- [ ] **Step 2: Kjør** testene → feiler.
- [ ] **Step 3: Gjør endringene.** (Tilfellet i Review Focus 2: `styringHandling` og kontrollrommet behandler et aktivt punkt som ikke finnes i lista som «før første punkt i bolken»; bruk `bolker.medInnhold` til å finne det.)
- [ ] **Step 4: Kjør** testene → grønne.
- [ ] **Step 5: Commit** – «Bolker: live, kontrollrom og sceneklokke».

### Task 6: Det som bare viser planen

**Files:**
- Modify: `views/moteVisning.ejs`, `views/partials/programListe.ejs`, `views/moteProgram.ejs`, `views/partials/planBokser.ejs`, `views/partials/moteRad.ejs` (antall = det som kjøres), `src/programPdf.js` (`tegnPunkter`: bolken som overskrift, innholdet rykket inn), `src/ics.js` (beskrivelsen: innholdet med «– » foran)
- Modify: `public/style.css` (`.punkt-bolk`, `.punkt-i-bolk`, også i utskriftsblokken)
- Test: `scripts/test-redigering.js` (PDF-tekst med `pdfLinjer`, programsiden, møtesiden), `scripts/test-chordpro.js` (EasyWorship hopper over bolken)

**Interfaces:**
- Consumes: `punkt.bolkId`, `punkt.innhold`, `punktTider` (Task 2).

- [ ] **Step 1: Tester**: PDF-en har «Lovsang» på bolkens linje med klokkeslettet til første sang og ingen egen varighet når den har innhold; programsiden og møtesiden har klassene; kalenderbeskrivelsen; EasyWorship-fila har bare sangene.
- [ ] **Step 2: Kjør** → feiler.
- [ ] **Step 3: Gjør endringene.**
- [ ] **Step 4: Kjør** `npm run test-redigering`, `npm run test-chordpro`, `npm run test-crawl` → grønne; se PDF-en på norsk og polsk.
- [ ] **Step 5: Commit** – «Bolker: møtesiden, programmet, PDF-en og kalenderen».

### Task 7: Tilgangen Lovsang

**Files:**
- Modify: `src/tilganger.js` (`TILLEGG = ['lovsang']`; `lesTilganger` gir `ekstra` med `'lovsang'` når den er krysset av; `alleTilganger` tar den med; ny `harLovsang(person, tenant) → boolean` = tilgangen OG `harModul(tenant, 'kjoreplan')` OG `harModul(tenant, 'sanger')`)
- Modify: `src/routes/adminUsers.js` (`GYLDIGE_ROLLER`/`ROLLE_NIVA`: `lovsang` på nivå 2; avkrysningen vises bare med begge modulene), `src/helpers.js` (`rolleEtikett`)
- Modify: `src/middleware/tenant.js` (`revaliderBruker` setter `req.harLovsang`; `lastVarsler` setter `res.locals.harLovsang`)
- Modify: `src/planUtkast.js` (`kanSeUtkast(rolle, erMaster, lovsang)`, `erSkjult(mote, rolle, erMaster, lovsang)`, `forLeser(mote, rolle, erMaster, lovsang)`, `leser(res) → [rolle, erMaster, lovsang]`), og kallstedene `src/ws.js` (`ws.lovsang`, satt ved oppkobling og i `sjekkTilkoblede`, sendt til `byggStatus`), `src/routes/feed.js`, `src/routes/index.js`, `src/routes/sok.js`, `src/routes/moteVisning.js`
- Modify: `src/routes/adminSanger.js` (Lovsang slipper inn på `GET /`, `/sok`, `/ny`, `/:id/lagre`, arrangement- og vedleggsrutene; ikke `arkiver`, `slett`, `rapport`, `rapport.csv`), `views/partials/nav.ejs` og `views/sok.ejs` (biblioteket for Lovsang), `views/adminSanger.ejs` (skjul arkiver/slett/rapport for Lovsang)
- Test: `scripts/test-skjema.js` (personsiden), `scripts/test-utkast.js`, `scripts/test-redigering.js` (`sangRuter`), `scripts/test-moduler.js`

**Interfaces:**
- Produces: `tilganger.harLovsang(person, tenant)`, `req.harLovsang`, `res.locals.harLovsang`, de nye signaturene i `planUtkast`.

- [ ] **Step 1: Tester**: admin og ansatt kan krysse av Lovsang, en møteleder kan ikke (personsiden er stengt for dem som før); Lovsang lagres i `ekstra_tilganger`, aldri i `rolle`; Lovsang tatt bort virker ved neste forespørsel uten ny innlogging; utkastet vises for Lovsang på møtesiden, notestativet, over WebSocket, i kalenderen og i søket, og fortsatt ikke for et vanlig medlem; Lovsang kan lage og lagre en sang, men får 403 på arkiver, slett og rapport; med Sanger av: ingen avkrysning, ingen bibliotek, ingen utkast via Lovsang.
- [ ] **Step 2: Kjør** testene → feiler.
- [ ] **Step 3: Gjør endringene.**
- [ ] **Step 4: Kjør** `npm run test-skjema`, `test-utkast`, `test-redigering`, `test-moduler`, `test-crawl` → grønne.
- [ ] **Step 5: Commit** – «Tilgangen Lovsang».

### Task 8: Siden for bolken («Velg sanger»)

**Files:**
- Create: `src/routes/bolk.js` (montert i `server.js` på `/mote` FØR `mote.js`, med `kreverInnlogget`, `kreverModul('kjoreplan')` og `kreverModul('sanger')`)
- Create: `views/moteBolk.ejs`
- Modify: `views/moteVisning.ejs`, `views/partials/kjoreplanListe.ejs` (lenken «Velg sanger» når `bolker.kanEndre` gir sant)
- Modify: `src/ruter.js` (`bolkId` i `TALLPARAMETRE`), `src/aktivitetstekst.js` (`plan.bolkFylt`)
- Test: `scripts/test-skjema.js` (ny liste `bolkRuter` gjennom `avvisningsloype`), `scripts/test-nettleser.js`, `scripts/test-moduler.js` (`RUTER`)

**Interfaces:**
- Consumes: `src/punktSkjema.js` (Task 4), `bolker.kanEndre`/`medInnhold` (Task 1), `req.harLovsang` (Task 7), `leggTilPunkt`/`oppdaterPunkt`/`settRekkefolge`/`flyttPunkt`/`slettPunkt` (Task 2), `kringkastOppdatering`, `varsling.varsleOmOmtaler`.
- Produces: `GET /mote/:id/bolk/:bolkId` og `POST /mote/:id/bolk/:bolkId/legg-til|oppdater|slett|flytt|sorter`. Hver rute: møtet i organisasjonen → bolken (`type === 'bolk'`, i møtet) → `bolker.kanEndre({ rolle, lovsang: req.harLovsang }, bolk)` → for et punkt: det må være i `bolker.medInnhold(…, bolk.id)` og ikke bolken selv. Avvisning: 404 for GET, tilbake til siden for POST, ingenting endret. Lovsang kan ikke sette typen «bolk», flytte et punkt ut, endre roller eller vedlegg (skjemaet er `begrenset`, og ruten leser ikke de feltene). Etter en endring: `aktivitet.logg(... 'plan.bolkFylt' ...)`, @omtaler (ikke når planen er utkast), `kringkastOppdatering`.

- [ ] **Step 1: Tester** i `bolkRuter`: legg til en sang, endre toneart/varighet, flytt, sorter, slett, med virkningen i databasen; avvist for: ikke innlogget, uten CSRF, vanlig medlem, Lovsang på en vanlig bolk, punkt utenfor bolken, bolken selv, bolk fra et annet møte og en annen organisasjon, `type=bolk` i skjemaet, og **Lovsang tatt bort mens økta lever (Review Focus 4)**; nettleser: siden med sangvelgeren og at lista oppdateres.
- [ ] **Step 2: Kjør** → feiler.
- [ ] **Step 3: Skriv ruteren og siden.**
- [ ] **Step 4: Kjør** `npm run test-skjema`, `test-nettleser`, `test-moduler`, `test-crawl` → grønne. Se siden i nettleseren som Lovsang (lys, mørk, 375 px).
- [ ] **Step 5: Commit** – «Bolker: siden for å fylle en bolk».

### Task 9: Forsiden, demoen og API-et

**Files:**
- Modify: `src/repos/meetings.js` (`hentLovsangsbolker(tenantId, fraDato, tilDato) → [{ moteId, dato, tid, moteTittel, bolkId, bolkTittel, budsjett, antall, minutter }]`, bare lovsang-merkede bolker, publiserte og utkast)
- Modify: `src/routes/index.js`, ny `views/partials/lovsangForside.ejs` (de neste 28 dagene, «Ikke fylt» / «12 av 15 min», lenke til siden for bolken) – bare når `res.locals.harLovsang`
- Modify: `src/demodata.js` (én lovsangsbolk med to salmer uten opphavsrett)
- Modify: `src/routes/apiData.js` (`punkter`: `bolkId`, `lovsangFyller`), `src/routes/apiSkriv.js` (avviser `type: 'bolk'` og typeendring på en bolk med 400 `felt`), `juss/nb/api.md` og `juss/en/api.md`
- Test: `scripts/test-skjema.js` (forsiden), `scripts/test-api.js`, `scripts/test-crawl.js` (crawl-organisasjonen har en lovsangsbolk og en person med Lovsang)

- [ ] **Step 1: Tester**: forsiden viser bolken for Lovsang og ikke for et vanlig medlem; demoen har bolken; API-et gir feltene og dokumentasjonen har dem; skrive-API-et avviser bolk.
- [ ] **Step 2: Kjør** → feiler.
- [ ] **Step 3: Gjør endringene.**
- [ ] **Step 4: Kjør** `npm run test-skjema`, `test-api`, `test-crawl` → grønne.
- [ ] **Step 5: Commit** – «Bolker: forsiden, demoen og API-et».

### Task 10: Ferdigstilling

**Files:**
- Modify: `CHANGELOG.md` (1.104.0), `package.json`/`package-lock.json` (1.104.0), `../CLAUDE.md` (en del «Bolker og Lovsang (v1.104)» med reglene: rekkefølgen og `ordneIMote`, `livePunkter` = det som kjøres, `bolker.kanEndre` er ÉN regel, Lovsang utenfor kjeden, nye sider som viser planen må tåle bolker), `ROADMAP.md` hvis punktet står der
- Commit også spesifikasjonen og denne planen.

- [ ] **Step 1:** `npm test` → alle pakkene grønne.
- [ ] **Step 2:** Sabotasjerunde (dump først, dev-serveren stoppet) med `SAB_LOGG`: minst `ordne`, `foreldreloseIder`, `kjorbare`, sjekken av `bolkId` i `leggTilPunkt`, `ordneIMote`-kallet i hver skrivefunksjon, `kanEndre` (begge greiner), sjekken «punktet er i bolken» i `bolk.js`, `harLovsang` sin modulsjekk, Lovsang i `kanSeUtkast`, sperren på `slett`/`arkiver`/`rapport` i biblioteket, `punktTider` for bolker, filslettingen for innholdet. Hver må fanges av riktig sjekk.
- [ ] **Step 3:** Se `/endringslogg` i nettleseren og at 1.104.0 står der.
- [ ] **Step 4: Commit** – «Versjon 1.104.0: bolker i kjøreplanen og tilgangen Lovsang». Push først når brukeren ber om det.
