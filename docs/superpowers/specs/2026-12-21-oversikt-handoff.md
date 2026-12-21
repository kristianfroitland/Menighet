# Oversikt for admin og ansatte – handoff til byggeren

Skrevet 21. des 2026, etter at koden er lest. Designet står i `2026-12-21-oversikt-design.md` (les «Avgjort og foreslått» der først).
Denne fila sier hvor i koden ting skal inn, hva hvert kort teller, og hva som er lett å gjøre feil.

## 0. Før du begynner

- **Bekreft forslaget med brukeren.** Brukeren har bare avgjort at oversikten IKKE blir startsiden. Kortene, rollene (admin, ansatt,
  møteleder) og at «Mine datoer» flyttes inn under «Mer» på telefon er forslag de ikke har sagt nei til, men heller ikke ja.
- **Arbeidskopi:** grenen `oversikt-bygg` (fra `oversikt`, 2ad34f7, bygget på main 01e2c37 = 1.109.0) ligger i
  `.claude/worktrees/oversikt-bygg`, med `.env` kopiert inn og `node_modules` lenket fra repoet. Rør ikke de andre arbeidskopiene
  (`oversikt`, `gjester`, `sangkilder`, `sangkatalog-testvern`, `notater-uten-nett`, `nervous-engelbart-81a245`, `showflow-push-*`).
- **Node 20:** `export PATH=/opt/homebrew/opt/node@20/bin:$PATH`. Med Node 17 krasjer serveren i testene, og feilen ser ut som en kodefeil.
- **Hele `npm test` i en arbeidskopi under `.claude/`:** sett `UPLOADS_MAPPE` til en mappe utenfor `.claude/`, ellers feiler
  designfilene i test-sikkerhet (`res.sendFile` nekter stier med en mappe som begynner med punktum).
- **Ingen push, ingen merge, main flyttes ikke** uten at brukeren sier ja. En utgivelse er `git push nodedash <sha>:main` fra repoet
  (pre-push-kroken kjører `npm test` på commiten). `origin` er offentlig.

## 1. Filene

| Fil | Hva |
|-----|-----|
| `src/oversikt.js` (ny) | `KORT`: lista over kort, og `byggOversikt(kontekst)`, som kjører kortene samtidig. Det eneste stedet en ny modul legger til noe. |
| `src/repos/oversikt.js` (ny) | Spørringene, med `tenantId` som første argument (som alle repoer). Bare tellinger og korte lister med `LIMIT`. |
| `src/routes/oversikt.js` (ny) | `GET /` med `kreverMoteRedigering` (admin, ansatt, møteleder; master-admin slipper inn). Lag den med `lagRouter()` fra `src/ruter.js`. |
| `server.js` | `tenantRouter.use('/oversikt', require('./src/routes/oversikt'));` sammen med de andre (rundt linje 273). Ingen `kreverModul`: siden finnes uansett moduler (Personer er alltid med). |
| `views/oversikt.ejs` (ny) | Samme skjelett som `views/index.ejs`: `head`, `hopplenke`, `topplinje` med `siteNavn` som `<h1>`, `nav` med `aktivFane: 'oversikt'`, `<main id="innhold">`, `footer`. |
| `views/partials/nav.ejs` | Nytt punkt først (se 3). |
| `public/style.css` | Kortene (se 5). |
| `locales/*.json` (alle åtte) | Tekstene, nøkler `oversikt.*` og `nav.oversikt`. |
| `scripts/test-oversikt.js` (ny) + `package.json` | Testpakken, og med i `npm test`. |

## 2. Kortlista (`src/oversikt.js`)

Forslag til form. Hvert kort er et objekt; rekkefølgen i lista er rekkefølgen på siden.

```js
// k = konteksten ruta lager: { tenant, basePath, t, bruker, rolle, erMaster, idag, sider, designTilgang, har }
//   sider = Set med nøklene fra innstillingssider(...) for DENNE personen (src/innstillinger.js)
//   har   = (...m) => harModul(tenant, ...m)
const KORT = [
    { key: 'bemanning', vis: (k) => k.har('bemanning'), hent: async (k) => ({ tittel, linjer, lenke }) },
    // ...
];
```

- `vis(k)` avgjør om kortet finnes for personen. `hent(k)` gir `{ tittel, linjer: [{ tekst, url? }], lenke: { url, tekst } }`.
  Tom `linjer` = ingenting venter. Da står kortet bare som navn i linja nederst.
- **Bruk innstillingslista for tilgangen der den finnes.** Kalenderen, Personer, Besøk og Integrasjoner vises bare når nøkkelen står i
  `k.sider` (`kalender`, `personer`, `besok`, `integrasjoner`). Da følger kortet de samme reglene som menyen (rolle, modul, demo og
  prøve), og en lenke som gir 403 eller 404 kan ikke oppstå uten at menyen også er feil. Kall `innstillingssider` med de samme
  argumentene som `nav.ejs` gjør (`!!session.masterAdmin`, `!!tenant.demo`, `tenant.moduler`, `!!tenant.prove`, `kanIntercomBase`).
- **All tekst lages i kortet med `k.t('oversikt.…', { n })`**, med nøklene skrevet ut bokstavelig (test-oversettelser leter etter
  `t('…')` i koden, se `moduler.tekster`). Malen skriver bare ut `tekst`, `url` og `tittel`, og har ingen bokstavelig tekst.
- **En feil i ett kort tar ikke ned siden:** `hent` pakkes i try/catch i `byggOversikt`, feilen går til `console.error` (= feilloggen),
  og kortet viser én linje `oversikt.kunneIkkeHente`. test-crawl feiler på feil i serverloggen, så en feil oppdages likevel.
- Kjør kortene med `Promise.all`. Alle tallene er små spørringer.

## 3. Menyen (`views/partials/nav.ejs`)

- Nytt punkt FØRST i `punkter`: `{ key: 'oversikt', url: \`${tenant.basePath}/oversikt\`, tekst: t('nav.oversikt'), ikon: 'oversikt',
  bunn: true, vis: erMoteredigererEllerHoyere }`, og en strektegning `oversikt` i `IKON` (fire ruter, f.eks.).
- `datoer` får `bunn: !erMoteredigererEllerHoyere`. Bunnraden blir da Oversikt, Møter, Chat, Planlegg for admin, ansatt og møteleder
  (`BUNN_MAKS` = 4), og «Mine datoer» ligger øverst i «Mer». For alle andre er menyen som før.
- Første punkt i raden øverst får klassen `hoved` (`i === 0`). Det blir nå Oversikt for disse rollene.
- `erMoteredigererEllerHoyere` leser `session.user.rolle`. Master-adminen i en organisasjon har `rolle: 'admin'` der.

## 4. Kortene

Periode: «de neste fire ukene» = fra `iDag()` (helpers.js, norsk dato, aldri `toISOString()`) til og med i dag + 27 dager, som
lovsangsbolkene på forsiden. Møter med `kalender_avlyst = TRUE` telles aldri. COUNT og SUM kommer som tekst fra mysql2: `Number(...)`.

### Bemanning
- **Vises:** `k.har('bemanning')` (rollen er sikret av ruta). **Lenke:** `/admin/matrise` («Bemanningen»).
- **Roller uten folk:** en rolle på et møte er organisasjonens (`staffing_roles.meeting_id IS NULL`) eller møtets egen
  (`meeting_id = m.id`), minus de som er fjernet fra møtet (`mote_roller_av`). Den mangler folk når ingen i `tildelinger` for rollen har
  svart noe annet enn `avslatt`. «Etter avbud» = den har minst én `avslatt`. Skisse (én rad per hull, med `LIMIT` som tak):

  ```sql
  SELECT m.id, m.dato, TIME_FORMAT(m.tid, '%H:%i') AS tid, m.tittel, r.navn,
         EXISTS (SELECT 1 FROM tildelinger t WHERE t.meeting_id = m.id AND t.role_id = r.id AND t.svar = 'avslatt') AS avbud
    FROM meetings m
    JOIN staffing_roles r ON r.tenant_id = m.tenant_id AND (r.meeting_id IS NULL OR r.meeting_id = m.id)
   WHERE m.tenant_id = ? AND m.dato BETWEEN ? AND ? AND m.kalender_avlyst = FALSE
     AND NOT EXISTS (SELECT 1 FROM mote_roller_av a WHERE a.meeting_id = m.id AND a.role_id = r.id)
     AND NOT EXISTS (SELECT 1 FROM tildelinger t WHERE t.meeting_id = m.id AND t.role_id = r.id AND t.svar <> 'avslatt')
   ORDER BY m.dato, m.tid, m.id, r.meeting_id IS NOT NULL, r.rekkefolge, r.id
   LIMIT 500
  ```
- **Linjer:** «5 roller uten folk, 2 av dem etter avbud», så de tre første møtene med rollenavnene («søn. 27. des: Lyd, Vert»), hver med
  lenke til `/mote/<id>/rediger` (møtets egne roller står bare der, ikke i matrisen). «7 har ikke svart» = `tildelinger.svar = 'venter'`
  i perioden, bare når `tenant.settings.krevSvar`.
- **Merk:** matrisen regner en celle med bare et avbud som fylt (`antallHull` i `routes/admin.js` teller `folk.length === 0`). Her regnes
  den som tom, fordi det er det som må gjøres noe med. Bestem om matrisen skal følge etter, eller skriv forskjellen i hjelpeteksten.
- Søndagsskolens roller og matrollene er organisasjonens roller som de andre, og telles med, som i matrisen.

### Kjøreplan
- **Vises:** `k.har('kjoreplan')`. **Lenke:** `/admin` («Planlegg møte»).
- **Utkast:** kommende møter (`dato >= idag`) med `plan_publisert = FALSE`. Tallet, og de tre første med lenke til `/mote/<id>/kjoreplan`.
- **Uten kjøreplan:** møter de neste 14 dagene uten punkter i selve møtet
  (`NOT EXISTS (SELECT 1 FROM kjoreplan_items k WHERE k.meeting_id = m.id AND k.er_ovelse = FALSE)`), med samme lenke.
- Leseren er alltid en møteredigerer, så utkastene kan vises (`planUtkast.kanSeUtkast`).

### Kalenderen (import)
- **Vises:** `k.sider.has('kalender')` (ansatt og over, møter, ikke demo). **Lenke:** `/admin-kalender`.
- **Forslag som venter:** `COUNT(*) FROM kalender_forslag WHERE tenant_id = ? AND avvist = FALSE` (det samme `hentForslag` viser på siden).
- **Feil:** `tenant_kalender_feed.aktivert = TRUE AND siste_feil IS NOT NULL` gir linja «Kalenderen kunne ikke hentes sist». Skriv aldri
  `siste_feil` ut på siden: det er en feilmelding fra serveren.

### Design
- **Vises:** `k.har('design')` og `k.designTilgang` har `kanBestille` eller `erDesigner` (fra databasen, satt av `lastVarsler`). En admin
  uten avkrysning ser ikke design, som ellers i appen. **Lenke:** `/design`.
- **Tall:** `designRepo.hentSammendrag(tenantId, { id, erDesigner }, idag)`, den samme som forsiden bruker. Synligheten ligger i
  spørringen, så tallene er bare for bestillinger personen ser. Ikke skriv en egen spørring.
- Gjenbruk etikettene fra `partials/designForside.ejs` der det går (ord med tall bak, fordi bøyningen er ulik på polsk og ukrainsk).

### Besøk
- **Vises:** `k.sider.has('besok')` (møteredigerer, modul Besøk). **Lenke:** `/admin-besok`.
- **Siste tall:** summen for det siste møtet før eller i dag som har rader i `besokstall`.
- **Mangler tall:** møter de siste fire ukene (`dato < idag`, ikke avlyst) uten noen rad i `besokstall`, bare når organisasjonen har minst
  én kategori som ikke er arkivert (`besok_kategorier.arkivert = FALSE`). Uten kategorier: én linje om å sette dem opp.
- Et manglende tall er ikke null (CLAUDE.md, «besokstall»): regn aldri et møte uten rader som 0.

### Personer
- **Vises:** `k.sider.has('personer')` (ansatt og over). **Lenke:** `/admin-personer`.
- **Invitasjoner:** `status = 'invited' AND skjult = FALSE`, og hvor mange av dem som har `invite_expires_at < NOW()`.
- Gjester (`status = 'gjest'`) telles ikke: de skal ikke svare på noe.

### Integrasjoner
- **Vises:** `k.sider.has('integrasjoner')` (bare admin, ikke demo). **Lenke:** `/admin-integrasjoner`.
- **Stoppet:** `COUNT(*) FROM webhooks WHERE tenant_id = ? AND aktiv = FALSE AND stoppet_grunn = 'feil'` (stoppet av admin selv teller
  ikke). Ingen stoppet = ingenting venter.

### Senere (står ikke på lista nå)
Medlemmer, nyheter og regnskap legger hvert sitt kort i `KORT` med sin egen `vis` og `hent`. Sjekklista for en ny organisasjon
(`src/oppsettsjekk.js`) kunne også vært et kort, men den står allerede på «Planlegg møte».

## 5. Utseende

- Kortene bruker `.kort` som resten av appen. Et rutenett med to kolonner på brede skjermer og én på telefon er nok.
- Farger: `--flate`, `--overskrift`, `--lenke`, `--skille` for linjer og kanter. Aldri `color: var(--grantre)`, aldri `--papir-mork` på en
  kant, aldri `background: #fff`. test-crawl regner ut kontrasten i lys og mørk modus.
- Ny CSS i en ny fil lastes med `eiendel('/…')`. Står den i `style.css`, trengs ingenting.
- Ingen innebygde skript trengs. Trengs ett: `<script nonce="<%= locals.nonce %>">`, og aldri `onclick` eller lignende i en attributt.
- Attributter skrives med `<% if (x) { %>aria-current="page"<% } %>`, aldri `<%= x ? '…' : '' %>`.
- Tall i tekst: alltid `t(nøkkel, { n })`, med `<nøkkel>En` for 1 og `<nøkkel>Faa` på polsk og ukrainsk. Aldri `.replace('{n}', …)`
  (test-oversettelser feiler på det).
- Engelsk: «service» for møte, «run sheet» for kjøreplan, «assignment» for vakt, britisk stavemåte. Norsk og engelsk skrives ordentlig,
  de seks andre kort.

## 6. Tester

**Ny pakke `scripts/test-oversikt.js`**, laget etter `scripts/test-utkast.js` (egen server med `startServer` fra `testhjelp.js`, egne
organisasjoner med prefikset `zz-ovs-`, `ryddBort` ved start og i `finally`, kontoene ryddet med `usersRepo.ryddKontoer({ bare })`).
Passordet lages i testen som i de andre pakkene. Sjekk minst:

1. Hvem får: admin, ansatt og møteleder får 200. Medlem og søndagsskoleleder får 403, og ikke innlogget sendes til innloggingen.
   Menypunktet vises bare for de tre første.
2. Hvert tall mot data testen lager: et hull, et hull etter avbud, en fjernet rolle (telles ikke), en egen rolle på møtet (telles), et
   avlyst møte (telles ikke), et møte på dag 28 (telles ikke), et svar som venter med og uten `krevSvar`, utkast, møte uten kjøreplan,
   kalenderforslag og feil, besøk med og uten kategorier, invitasjon som har gått ut, stoppet webhook.
3. Moduler: med hver modul av forsvinner kortet, og ingen lenke på siden gir 404. Med bare Design på er siden fortsatt hel.
4. Rollene inne i siden: ansatt ser ikke Integrasjoner; møteleder ser bare Bemanning, Kjøreplan og Besøk (pluss Design når de er
   bestiller eller designer); en admin uten designavkrysning ser ikke Design; en bestiller ser bare tall for sine egne bestillinger.
5. Organisasjonsgrensen: data i en annen `zz-ovs-`-organisasjon gir ingen tall her.
6. Hver lenke på siden gir 200 for den som ser den.
7. En demo (`demo-…`): siden virker, og Kalenderen og Integrasjoner er borte.

**De andre pakkene:**
- **test-crawl** når siden av seg selv gjennom menyen, for hver rolle, i organisasjonene med bare noen moduler og i demoen. Den feiler
  på døde lenker, lenker som gir 403, feil i loggen, manglende `<main>`, hopplenke og ledetekster, og på kontrast. Sørg for at
  crawl-organisasjonen har data som gir kortene linjer (et hull, et utkast), ellers sjekkes ikke lenkene i linjene. Lærdommen fra 1.50
  og 1.51: testdataene må faktisk inneholde det sjekken leter etter.
- **test-moduler:** ruta er ikke bak en modul, så den skal ikke i `RUTER`. Legg i stedet til en sjekk av at kortet for hver modul
  forsvinner når modulen er av.
- **test-oversettelser** dekker tekstene. Kjør den først. Den er rask.
- Legg `test-oversikt` inn i `test`-kjeden i `package.json`.

**Sletting:** testen sletter bare `zz-ovs-`-organisasjonene den lager, via `tenants` med CASCADE. Skriv ingen slettefunksjon i appen
for dette. Trenger du en, avgrens den til testens egne id-er (`bare`) og prøv den med en «kanari» utenfor (lærdommen 13. okt).

**Sabotasjer:** gjør en runde der hver regel brytes med vilje (organisasjonsfilteret, `kalender_avlyst`, `mote_roller_av`, `avslatt`,
`krevSvar`, `vis` for hvert kort, `designTilgang`, menypunktets `vis`, try/catch i `byggOversikt`). Lagre hele utskriften
(`SAB_LOGG=<mappe>`) og se at riktig sjekk feilet. En «fanget» uten navnet på sjekken beviser ingenting. Stopp dev-serveren og ta en
`mysqldump` av utviklingsdatabasen før runden.

**Testinnlogginger** bare mot localhost, med verdier laget i økten.

## 7. Til slutt

- `CHANGELOG.md`: ny del øverst, **1.110.0**, på norsk, for brukerne. Sjekk at den vises på `/t/<menighet>/endringslogg` lokalt.
- Prosjektets `CLAUDE.md`: en kort del «Oversikten (v1.110)» med fem ting å vite: `src/oversikt.js` er lista, tilgangen følger
  `innstillingssider`, tellende spørringer, en ny modul legger til ett kort, og hvordan avbud telles.
- `ROADMAP.md`: merk oversikten som levert hvis den står der.
- Prøv siden i nettleseren (dev-serveren) på 375 px og på skrivebord, i lys og mørk modus, og med en lang menighet- og møtetittel.
- Én fersk gjennomgang av hele grenen før du spør brukeren om utgivelse, og nevn nøyaktig commit.

## 8. Ikke avgjort

- Om matrisen skal regne et avbud som et hull, som oversikten gjør (se Bemanning).
- Om ansatt skal se Integrasjoner. Forslaget er nei, siden siden bare er for admin.
- Om sjekklista for en ny organisasjon skal bli et kort.
