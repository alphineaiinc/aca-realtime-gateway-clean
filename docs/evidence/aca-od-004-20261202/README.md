# ACA-OD-004 native RB08 qualification

December 2, 2026. Started from commit `15ed8202128c5ee7e9dd2ab4a72d02f9ed4b969e` and verified tree `ee07f22af3cd9b63c204a624bb8637ead0cfdea6`. Successor branch `aca-od-004-native-qualification-20261202`.

## Source custody

The workspace file mounts, pinned Git history, remote refs and accessible Pages search yielded no bytes for `ACA-OD-002K-offline-integration.zip`. Library ID `libfile_d8e30dd58308819195580278d0d26d2e` was supplied without an attached file. The previous custody receipt records the archive SHA-256 `863052c644ba1d561f2ad88b2753dd280ae6ae3251b017137f97193b949bcd1e` and 11 verified member checksums. This run independently verified the checked-in `qualification.cjs` Git blob `c576c8a3527e4e665c64e2efc05e07cd29ce18ca` against that receipt. The archive SHA-256 and its missing members could not be independently verified here. [Prior custody receipt](../operational-closure/aca-od-002l-custody.md)

The new RB08 probe is independently authored from ACA-GOV-004 and runs actual catalog SQL against a representative fixture. The archived catalog SQL, protected launcher and evidence processor still require access to the exact archive bytes. The recovered original component is unchanged. The local processor reuses its exact role inventory and never invokes hosted admission.

## Native run

Linux Codex Cloud, Node.js 24.22.3, Docker 29.9.2 and native PostgreSQL plus psql 17.12. Reused the cached image from ACA-OD-001 by digest. The container used `--network=none`, no published ports, no persistent volume and its internal Unix socket. The two databases, all eight expected ACA NOLOGIN roles, the inherited fixture role, and the table, columns, function and RLS policies were disposable and synthetic. Fixture grants illustrate ACA-GOV-004 categories. They establish no hosted grant inventory.

| Native catalog domain | Checks |
| --- | ---: |
| Restricted role attributes | 8 |
| Database | 96 |
| Schema | 32 |
| Table | 64 |
| Column | 64 |
| Function | 8 |
| Inherited, assumable, unexpected and ADMIN membership | 40 |
| Total | 312 |

The harness verified the exact role and check matrix with zero mismatches, exercised actual inherited read, function execution and INSERT, and observed SQLSTATE 42501 for unauthorized operations. RLS hid the second tenant's row and rejected a cross-tenant INSERT. Managed-system database CONNECT was allowed in the local fixture while CREATE and TEMPORARY were denied. Database ACLs for NOLOGIN roles were checked through PostgreSQL's effective privilege functions. Normal login, hosted transport and the direct/pooled comparison remain untested.

The harness changed one privilege at a time in the disposable cluster, including PUBLIC function execution and inherited column access. Each variation produced a sanitized failure before the fixture returned to baseline. Truncated, duplicate, unknown, malformed, oversized and extra output produced INVALID with zero accepted observations and no echoed input. The final report records `operationalClearance: false`. The only evidence correction was to distinguish expected observations from accepted observations so invalid input carries no misleading validated count. No product runtime source changed. **16 new focused tests passed, zero failed or skipped.** [Native TAP](native.tap)

To reproduce with the cached image and a fresh disposable container.

```sh
docker run --pull=never --rm -d --name aca-od-004-pg --network=none \
  -e POSTGRES_USER=fixture_owner -e POSTGRES_HOST_AUTH_METHOD=trust \
  postgres@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7
# Wait for postgres as PID 1 and pg_isready to succeed.
docker exec aca-od-004-pg cat /proc/1/comm
docker exec aca-od-004-pg pg_isready -U fixture_owner
docker exec aca-od-004-pg createdb -U fixture_owner aca_rb08_fixture
docker exec aca-od-004-pg createdb -U fixture_owner aca_rb08_other
docker exec -i aca-od-004-pg psql -Xq -v ON_ERROR_STOP=1 -U fixture_owner -d aca_rb08_fixture \
  < tools/aca-qualification-offline/rb08-local/fixture.sql
node --test --test-reporter=tap tools/aca-qualification-offline/rb08-local/native.test.cjs
docker stop aca-od-004-pg
```

## Operational boundaries

- **Windows** — The available executor is Linux. Native Windows PowerShell, protected secret handling and actual Windows libpq invocation with certificate and hostname verification remain unobserved.
- **Independent provider suspension** — Neon documents a management-plane suspension operation and exposes a connector action. The exposed action operates on demand and its interface has no deadline scheduling input. Scale-to-zero is inactivity-based, and a connection can wake compute again. GitHub scheduling can be delayed or dropped. No existing authorized mechanism in scope was verified to enforce the ten-minute maximum independently of the initiating client, confirm endpoint Idle and prevent an immediate re-wake. No live endpoint or suspension API was invoked. Hosted execution remains disabled. [Neon suspension reference](https://neon.com/docs/reference/api/endpoints/suspend-project-endpoint) · [Compute lifecycle](https://neon.com/docs/introduction/compute-lifecycle.md) · [GitHub schedule behavior](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
- **ACA-OD-003** — No distinct receipt was located by exact title, commit search, remote ref or accessible Pages search. The available ACA-OD-002E disposition retains RB12 exact-candidate security verification on HOLD. The prior 99 integrated results were carried forward without rerunning their suites. [Security disposition](../operational-closure/aca-od-002e-security-disposition-20261202.md)
- **RB08** — Requires exact archived SQL integration, protected identity and transport, independent enforceable teardown, applicable direct/pooled effective access and persistence evidence, and owner disposition of residual risks. RB09, RB10, RB12 and pilot activation remain on HOLD.

Preserved the historical 396 product passes, 31 separate harness passes, 99 integrated results, 38 custody passes, 10 acoustic evaluations, 117 locales, Original89 R81 P2 H6 U0, frozen candidates, ACA-GOV-002/003/004, December 5/12/20/31 deadlines and Development Automation separation. The 16 new local passes are recorded separately. CAD0 spent. CAD50 contingency remains available. No purchases or installations, protected credentials, hosted compute wake, actual calls, deployment, activation, merge or submission.
