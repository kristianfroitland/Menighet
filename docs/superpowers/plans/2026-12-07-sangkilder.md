# Hent sanger fra sangbibliotek – plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Menighetene velger sanger fra lovsang.no og får dem inn i Sangbiblioteket med akkorder og sanginformasjon.

**Architecture:** En kilde per fil i `src/sangkilder/`, en felles katalog fylt av en rolig bakgrunnsjobb, og en
importside under `/admin-sanger/hent` som bare leser katalogen og fyller inn det som mangler.

**Tech Stack:** Node.js/Express 5, MariaDB, EJS, håndrullede assert-skript (`scripts/test-*.js`).

**Spec:** `docs/superpowers/specs/2026-12-07-sangkilder-design.md`

## Global Constraints

- Migrering `migrations/095_sangkilder.sql` (094 er tatt av en annen økt), idempotent (`IF NOT EXISTS`).
- Versjon 1.105.0 i `package.json`, `package-lock.json` og `CHANGELOG.md` (1.104.0 er tatt av en annen økt).
- Ingen bokstavelig tekst i maler eller serverkode: alt i `locales/*.json` (åtte språk, samme nøkler og plassholdere).
- En ny tidsjobb pakkes i `somLeder`. En ny side får `kreverModul('sanger')`, `<main id="innhold">` og hopplenken.
- Stengt i demoene (`DEMO_SPERRET`) og skjult i menyen der.
- Ingen test henter fra lovsang.no (`SANGKATALOG_HENTING=av` i `startServer`). Testene bruker bare oppdiktet tekst.
- Henting bare til `www.lovsang.no`, `lovsang.no` og `cdn.prod.website-files.com`, via `tryggHenting.hentTrygt`.

## Review Focus

1. Samme tittel, annen artist (to forskjellige sanger): skal bli ny, ikke fylle den andre.
2. To importer samtidig eller samme import to ganger: aldri to kopier.
3. Arkivert sang med samme tittel: fylles, ikke dupliseres.
4. Sitemap som er tomt eller halvt: merker ikke katalogen som borte.
5. En organisasjon kan ikke importere til eller se en annen organisasjons sanger (id-ene i skjemaet er katalog-id-er).

---

### Task 1: Leseren for lovsang.no

**Files:** Create `src/sangkilder/lovsang.js`, `src/sangkilder/index.js`, `scripts/test-sangkilder.js`; modify `package.json` (skript `test-sangkilder`, med i `test`).

**Interfaces – Produces:**
- `lovsang.lesTekst(tekst, { slug, tittel }) -> { tittel, artist, toneart, tempoBpm, taktart, album, aar, opphavsrett, laatskriver, ccliNummer, deler: [{ navn, linjer }] }`
- `lovsang.chordpro(sang) -> string` (`{key}` øverst hvis kjent, deler som `{comment: Navn}`)
- `lovsang.lesSide(html) -> { chordproUrl, tema: [], tittel }`, `lovsang.lesSitemap(xml) -> [{ kildeId, lenke, endret }]`
- `lovsang.liste(hent)`, `lovsang.hentSang({ kildeId, lenke }, { hent, vent }) -> katalograd`
- `sangtittel.renTittel`, `sangtittel.tittelNokkel` (i `src/sangkilder/felles.js`), `kilder.aktive()`, `kilder.finn(navn)`

- [ ] Skriv testene (porten av `tests/test_sang.py` fra mini-prosjektet, alle særtilfellene) og se dem feile.
- [ ] Skriv leseren. Kjør `npm run test-sangkilder`: alle består.
- [ ] Sammenlign med mini-prosjektets resultat for alle 332 hentede sangene (skript i scratchpad, ikke i Git).
- [ ] Commit.

### Task 2: Katalogen og bakgrunnsjobben

**Files:** Create `migrations/095_sangkilder.sql`, `src/repos/sangkatalog.js`, `src/sangkilder/katalog.js`; modify `server.js`, `scripts/testhjelp.js`.

**Interfaces – Produces:** `katalog.oppdaterKilde(kilde, { hent, vent, naa }) -> { hentet, feil, borte, stoppet }`,
`katalog.oppdaterAlle()`, `sangkatalog.hentListe(kilde, { sok, tema })`, `sangkatalog.hentForIder(kilde, ider)`,
`sangkatalog.status(kilde)`, `sangkatalog.temaer(kilde)`.

- [ ] Testene (DB, i prosessen, falsk `hent`): nye sanger lagres; samme `endret` henter ingenting; ny `endret` henter
      igjen; borte merkes; tomt eller halvt sitemap merker ingenting; 429 stopper; feil lagres og gammel data står.
- [ ] Migrering, repo og jobb. `somLeder` i server.js, `SANGKATALOG_HENTING: 'av'` i `startServer`.
- [ ] Commit.

### Task 3: Importsiden

**Files:** Create `src/sangkilder/importer.js`, `src/routes/adminSangkilder.js`, `views/adminSangkilder.ejs`; modify
`server.js` (montert før `/admin-sanger`), `src/middleware/tenant.js` (`DEMO_SPERRET`), `views/adminSanger.ejs`
(lenken), `src/repos/sanger.js` (kilde), `src/aktivitetstekst.js`, `locales/*.json`, `scripts/test-moduler.js`.

**Interfaces – Produces:** `importer.planlegg(katalograder, biblioteket) -> [{ rad, status, sangId, endringer }]`
med status `ny | akkorder | felt | har | tvetydig`; `importer.utfor(tenantId, planer, { t, brukerId })`.

- [ ] Testene: alle fem statusene; arkivert sang fylles; annen artist gir ny; ny import gir ingen kopi; to samtidige
      gir ingen kopi; medlem stenges ute; uten CSRF skjer ingenting; demo gir 403 og ingen lenke; `SANGKILDER_AV` skjuler;
      en annen organisasjon røres ikke; aktivitetsloggen får én linje.
- [ ] Ruter, mal og tekster på åtte språk. `npm run test-oversettelser`, `test-crawl` og `test-moduler` består.
- [ ] Commit.

### Task 4: Dokumentasjon, versjon og prøving

- [ ] `CHANGELOG.md` 1.105.0, versjon, `../CLAUDE.md` (del om sangkildene).
- [ ] Prøv i nettleseren lokalt med katalogen fylt fra mini-prosjektets hentede filer.
- [ ] `npm test` i arbeidskopien. Commit. Ikke push før brukeren sier ja.
