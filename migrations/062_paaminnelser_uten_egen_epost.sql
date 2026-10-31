-- All e-post går gjennom smtp2go fra 1.65, og organisasjonene har ikke egen SMTP lenger. Til nå gikk
-- påminnelser bare ut fra dem som HADDE satt opp egen e-post, mens standardvalget er 3 dager. Uten denne ville
-- alle de andre begynt å sende påminnelser til folk samme dag, uten at noen hadde valgt det. De settes til
-- «ikke send», og admin kan slå det på under Innstillinger → Oppsett. Nye organisasjoner har fortsatt 3 dager.
-- tenant_smtp_config blir liggende urørt, men brukes ikke mer.
UPDATE tenant_settings ts
  LEFT JOIN tenant_smtp_config sc ON sc.tenant_id = ts.tenant_id
   SET ts.paaminnelse_dager = 0
 WHERE sc.tenant_id IS NULL OR sc.aktivert = FALSE OR sc.host IS NULL OR sc.host = '';
