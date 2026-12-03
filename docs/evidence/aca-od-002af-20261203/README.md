# ACA-OD-002AF offline settlement qualification

Starting commit `0bf6a152abd3d244dec43e60988b5c33e79dfdf6`, tree `4aa4e033a80f9f872fdad43dea200e6c4bd483d4`. Successor `aca-od-002af-settlement-qualification-20261203`.

The existing financial authority migration applied unchanged on native PostgreSQL. The fixture started without the three columns or two tables identified in ACA-OD-002AE. Applying the migration supplied the event inbox provider account, the invoice binding provider account and currency, and the provider authority and subscription lifecycle tables. A deliberately conflicting final index caused the migration to fail and rolled back all five additions.

The historical 26-check invoice contract omitted the column read PostgreSQL requires for `ON CONFLICT(event_id)` on the notification outbox. The invoice worker returned SQLSTATE 42501 under that grant set. The new inactive grant draft supplies worker-only column privileges for invoice and subscription reconciliation, including `SELECT (event_id)` on the outbox. The checker now includes the 27th observation. Native regression revoked only that privilege, verified rollback, restored it and settled the pending invoice. The original authority migration and runtime workers were unchanged. [Baseline TAP](permission-baseline.tap)

The fixture switched both current and session identity to the restricted NOLOGIN role before invoking the real workers. Actual SQL denied unrelated mutations, reads, schema creation and owner role assumption. Mixed account and customer evidence left the other tenant's invoice unpaid, and the authority foreign key rejected a mismatched provider tuple. Subscription projection kept identical subscription IDs separate across provider accounts. An injected late inbox failure rolled back the invoice, outbox and inbox update, and a retry succeeded once. Tenant isolation here applies to the tested worker operations and authority tuples. The cross-tenant worker role has column-scoped grants and does not provide per-tenant row-level security for arbitrary SQL.

Final run recorded 12 TAP passes, zero failures and zero skips. This comprises seven new native cases, one grouping result, and four compatibility-checker regressions. ACA-OD-004's 16 passes and 312 observations were reused without reruns. Baseline TAP includes follow-on failures after legitimate settlement failed. [Final TAP](native.tap)

Execution used Linux Codex, Node.js 24.22.3, pg 8.17.1 from the existing dependency installation with the identical lockfile blob, and the cached PostgreSQL 17.12 image at digest `sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7`. The container used no network or published ports. The client used the dedicated fixture Unix socket, with no hosted settings or provider calls.

With that cached image, create the disposable fixture container and run the focused tests from the repository root.

```sh
mkdir -p /tmp/aca-od-002af-pg
chmod 777 /tmp/aca-od-002af-pg
docker run --pull=never --rm -d --network=none --name aca-od-002af-native \
  -v /tmp/aca-od-002af-pg:/var/run/postgresql \
  -e POSTGRES_USER=fixture_owner -e POSTGRES_HOST_AUTH_METHOD=trust \
  postgres@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7
# Wait for PostgreSQL startup to finish.
docker exec aca-od-002af-native cat /proc/1/comm
docker exec aca-od-002af-native pg_isready -U fixture_owner
docker exec aca-od-002af-native createdb -U fixture_owner aca_od_002af_fixture
node --test --test-reporter=tap integration/aca-od-002af-settlement.test.js \
  tools/aca-qualification-offline/rb08-policy/review.test.cjs
docker stop aca-od-002af-native
```

The new role grant draft remains inactive. Existing hosted authority and grant inventory, tenant isolation across hosted access routes, and provider teardown and persistence still require separate authorized evidence. GOV004/005/006, Original89 R81 P2 H6 U0, 396 product passes, 3056 hosted observations, four historical compatibility-checker passes, frozen candidates, deadlines, CAD0 and all operational HOLDs remain unchanged.
