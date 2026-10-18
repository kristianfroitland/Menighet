-- Skru av deler av Notestativet og live-visningen som menigheten ikke bruker.
--
-- Begge visningene har vokst mye: autoscroll, programpanel, tegneverktøy,
-- presentasjonslenke, nedtelling, sluttanslag, notatfelt. En menighet som
-- bare bruker PDF-noter og aldri tegner på dem, ser en rad knapper de aldri
-- rører — og på en telefon på et notestativ er hver knapp plass som kunne
-- vært not.
--
-- Kun de tingene som ALLTID er synlige får en bryter. Alt som allerede
-- skjuler seg selv når det ikke er noe å vise (akkordverktøy uten akkordark,
-- sideviser med bare én side, «kun mine punkter» uten rollemerking) er
-- bevisst utelatt — en bryter for noe som allerede er borte er bare enda et
-- valg å ta stilling til.
--
-- Alt står PÅ som standard, slik at en oppgradering ikke endrer noe for dem
-- som er fornøyde i dag.
ALTER TABLE tenant_settings
  ADD COLUMN IF NOT EXISTS vis_merknader        BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS vis_autoscroll       BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS vis_programpanel     BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS vis_presentasjon     BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS vis_live_sluttanslag BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS vis_live_nedtelling  BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS vis_live_notater     BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS vis_live_fremdrift   BOOLEAN NOT NULL DEFAULT TRUE;
