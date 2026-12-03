# ACA-CM-001 PostgreSQL period integrity acceptance

Executed December 3, 2026 UTC on commit `743bc34cc87e24a8898c464dae728ea345c5bf43`, tree `87ce621608a6581f8be6d743d94344a526a90130`, on branch `aca-cm-001-period-integrity-postgres-20261203`. Node 22.16.0 and npm 11.19.1 installed 298 locked packages with `npm ci --ignore-scripts --no-audit --no-fund`. [Runtime and source identifiers](runtime.txt)

Disposable PostgreSQL 17.12 (Debian 17.12-1.pgdg13+1) ran in a digest-pinned local Docker container with a tmpfs data directory and a loopback-only host port. A non-superuser fixture role owned the disposable database. The test process inherited an allowlisted environment and used the committed loopback configuration.

```sh
ACA_LOCAL_POSTGRES_FIXTURE=1 node --test --test-reporter=tap test/postgres-subscription-pricing-store.test.js
```

All six committed tests ran and passed with zero failures, skips, cancellations or TODOs. Each test executed the committed fixture DDL against PostgreSQL and committed its schema transaction, exercising table, function and trigger syntax on the server. The behavioral checks covered persistence across a second pool, idempotent late quarantine, mutation rejection, concurrent receipt creation, conflict rollback, cross-period quarantine and closure integrity. No defects were demonstrated. [Unedited TAP output](acceptance.tap)

The concurrency test ran two store reconciliations concurrently against the same scope through independent PostgreSQL transactions. It asserted sorted insertion counts of `[0, 1]` and a durable receipt count of `1`. The reconnect test independently verified persisted receipt identity and no repricing after late usage.

After the tests, the catalog reported zero remaining fixture schemas. The container was removed with its disposable data and was absent from the Docker inventory. [Schema count](remaining-schemas.txt) · [Teardown](teardown.txt)

CAP-001 CAD $0. Existing Original89 totals (R81/P2/H6/U0, 91.01%), 266 recorded passes, 10 acoustic evaluations, all operational HOLD gates and December 5, 12 and 31 deadlines are preserved. The six results are scoped to this acceptance run. Frozen candidates remain intact. Execution used local synthetic data without production credentials, live migrations, merge, deployment or activation.
