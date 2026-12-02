-- Disposable cluster only. Synthetic names and grants represent a test policy.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'aca_rb08_fixture' OR session_user <> 'fixture_owner'
      OR inet_server_addr() IS NOT NULL THEN
    RAISE EXCEPTION 'RB08 fixture guard';
  END IF;
END $$;
CREATE ROLE aca_product_runtime NOLOGIN;
CREATE ROLE aca_product_acceptance NOLOGIN;
CREATE ROLE aca_financial_meter NOLOGIN;
CREATE ROLE aca_financial_pricer NOLOGIN;
CREATE ROLE aca_financial_closer NOLOGIN;
CREATE ROLE aca_marketplace_issuer NOLOGIN;
CREATE ROLE aca_marketplace_resource NOLOGIN;
CREATE ROLE aca_financial_settlement NOLOGIN;
CREATE ROLE fixture_reader NOLOGIN;
REVOKE ALL ON DATABASE aca_rb08_fixture, aca_rb08_other FROM PUBLIC;
REVOKE TEMPORARY ON DATABASE postgres, template1 FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA fixture_api;
CREATE TABLE fixture_api.records (tenant_id integer, confidential text);
INSERT INTO fixture_api.records VALUES (7, 'synthetic-seven'), (8, 'synthetic-eight');
ALTER TABLE fixture_api.records ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON fixture_api.records FOR SELECT TO fixture_reader USING (tenant_id = 7);
CREATE POLICY tenant_insert ON fixture_api.records FOR INSERT TO aca_financial_meter WITH CHECK (tenant_id = 7);
CREATE FUNCTION fixture_api.health() RETURNS integer LANGUAGE sql IMMUTABLE AS 'SELECT 1';
REVOKE ALL ON FUNCTION fixture_api.health() FROM PUBLIC;
GRANT CONNECT ON DATABASE aca_rb08_fixture TO aca_product_acceptance;
GRANT USAGE ON SCHEMA fixture_api TO fixture_reader, aca_product_acceptance, aca_financial_meter;
GRANT SELECT (tenant_id) ON fixture_api.records TO fixture_reader;
GRANT INSERT ON fixture_api.records TO aca_financial_meter;
GRANT EXECUTE ON FUNCTION fixture_api.health() TO aca_product_acceptance;
GRANT fixture_reader TO aca_marketplace_resource WITH INHERIT TRUE, SET FALSE;
COMMIT;
