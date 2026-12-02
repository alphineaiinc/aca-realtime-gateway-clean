-- Independent ACA-GOV-004 fixture probe. Execute within a READ ONLY transaction.
DO $$
BEGIN
  IF current_database() <> 'aca_rb08_fixture' OR session_user <> 'fixture_owner'
      OR current_user <> session_user OR inet_server_addr() IS NOT NULL
      OR current_setting('transaction_read_only') <> 'on' THEN
    RAISE EXCEPTION 'RB08 fixture guard';
  END IF;
END $$;

WITH principals AS (
  SELECT oid, rolname::text AS role,
         NOT (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls) AS restricted
  FROM pg_roles
  WHERE rolname IN (
    'aca_product_runtime', 'aca_product_acceptance', 'aca_financial_meter', 'aca_financial_pricer',
    'aca_financial_closer', 'aca_marketplace_issuer', 'aca_marketplace_resource', 'aca_financial_settlement'
  )
),
checks AS (
  SELECT role, probe.domain, probe.name, probe.effective
  FROM principals p
  CROSS JOIN LATERAL (
    SELECT 'role', 'restricted', p.restricted
    UNION ALL
    SELECT 'database', db.alias || '_' || lower(priv), has_database_privilege(p.oid, db.name, priv)
    FROM (VALUES ('fixture', 'aca_rb08_fixture'), ('other', 'aca_rb08_other'),
                 ('managed_postgres', 'postgres'), ('managed_template', 'template1')) AS db(alias, name)
    CROSS JOIN unnest(ARRAY['CONNECT','CREATE','TEMPORARY']) AS priv
    UNION ALL
    SELECT 'schema', ns.alias || '_' || lower(priv), has_schema_privilege(p.oid, ns.name, priv)
    FROM (VALUES ('api', 'fixture_api'), ('public', 'public')) AS ns(alias, name)
    CROSS JOIN unnest(ARRAY['USAGE','CREATE']) AS priv
    UNION ALL
    SELECT 'table', lower(priv), has_table_privilege(p.oid, 'fixture_api.records', priv)
    FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) AS priv
    UNION ALL
    SELECT 'column', col || '_' || lower(priv), has_column_privilege(p.oid, 'fixture_api.records', col, priv)
    FROM unnest(ARRAY['tenant_id','confidential']) AS col
    CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) AS priv
    UNION ALL
    SELECT 'function', 'execute', has_function_privilege(p.oid, 'fixture_api.health()', 'EXECUTE')
    UNION ALL
    SELECT 'membership', 'reader_' || lower(priv), pg_has_role(p.oid, 'fixture_reader', priv)
    FROM unnest(ARRAY['USAGE','SET','MEMBER']) AS priv
    UNION ALL
    SELECT 'membership', 'unexpected', EXISTS (
      SELECT 1 FROM pg_roles r
      WHERE r.oid <> p.oid AND r.rolname <> 'fixture_reader' AND pg_has_role(p.oid, r.oid, 'MEMBER')
    )
    UNION ALL
    SELECT 'membership', 'admin', EXISTS (
      SELECT 1 FROM pg_auth_members m
      WHERE m.admin_option AND pg_has_role(p.oid, m.member, 'SET')
    )
  ) AS probe(domain, name, effective)
)
SELECT jsonb_build_object('role', role, 'domain', domain, 'check', name, 'effective', effective)
FROM checks
ORDER BY role, domain, name;
