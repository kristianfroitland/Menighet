-- Gir eksisterende tenants (opprettet før standardroller ble innført ved
-- tenant-opprettelse) et sett med vanlige bemanningsroller å starte med,
-- i stedet for en tom liste. Kun tenants som IKKE allerede har noen roller
-- berøres — trygt å kjøre uansett tenant-historikk.

INSERT IGNORE INTO staffing_roles (tenant_id, navn, rekkefolge)
SELECT t.id, r.navn, r.rekkefolge
FROM tenants t
CROSS JOIN (
    SELECT 'Lyd' AS navn, 1 AS rekkefolge
    UNION ALL SELECT 'Data', 2
    UNION ALL SELECT 'Lovsang', 3
    UNION ALL SELECT 'Taler', 4
    UNION ALL SELECT 'Møteleder', 5
) r
WHERE NOT EXISTS (
    SELECT 1 FROM staffing_roles sr WHERE sr.tenant_id = t.id
);
