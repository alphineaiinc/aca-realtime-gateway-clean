# ACA-CM-004 hosted scheduling preparation

The qualification safeguards are pinned to source `5fc0b2d806ecf391db75c48a1baba3f720ae6825`, tree `30dd3a37a013f783008bba6395b64a7a6008b2e6`. The source and evidence predecessors are `a660201b37c5c7a56812689de024c2bbc2e88ff0` and `2e8256af6efb8bc48087fba90ef1671543704742`. The provider and gateway runtime code has no changes in this batch. [CM003 qualification](aca-cm-003-hosted-scheduling-qualification.md)

## Proposed slot

The fixture run is `aca-cm004-20261210-1600z-scheduling-01`, December 10 from **16:00 to 16:15 UTC**. Use one disposable database `aca_cm003_fixture` and one non-owner login `aca_cm003_fixture_runner` on the existing ACA staging compute. The provider is synthetic loopback HTTPS and the two test gateway processes share the fixture database. This slot is a conditional proposal. It expires without execution unless the open conditions are resolved and the owner authorizes the exact packet.

The private ACA master checklist holds the direct target, management readback, exact approval packet and its digest. The Neon control plane showed only the shared staging branch and idle compute. The database and role do not exist. The separate ACA025 Windows production route and credentials are outside the packet.

## Preconditions to put to the owner together

- **Route.** Provide evidence of an approved Codex Cloud TCP route to the exact direct staging endpoint. The current Cloud configuration has no VPN or raw TCP grants. Retain certificate verification. A provider proxy or an alternate execution host would require its own scoped plan.
- **Cost.** Verify CAD0 incremental cost for setup, one run, retention and teardown. At the observed 8 CU ceiling, the 15-minute slot could account for up to 2 CU-hours before any idle tail or storage. The staging endpoint is idle and current cost coverage is unverified. The background CAD20 monthly exception supplies no new spending permission.
- **Isolation and custody.** The staging custodian creates only the disposable database and limited fixture login after approval, using private credential custody. Require effective cross-database isolation, including inherited PUBLIC grants. The runner receives CONNECT on the fixture database, USAGE and CREATE in its public schema, and SELECT on the owner-controlled run marker. It has no other database CONNECT, database CREATE or TEMP, elevated role attributes, role memberships, or marker write access. If these cannot be achieved without changing the live staging database's grants, cancel the shared-compute plan.
- **Scope and disposition.** Approve the exact packet digest, sandbox target, UTC window, one synthetic run, fixture-only schema writes and conditional disposal. Retain the sanitized receipt and journal digest in private ACA evidence. The proposed raw synthetic export retention is 30 days in restricted custody. Preserve the fixture if/when any discrepancy, expiry or uncertain outcome prevents matching the receipt. Dispose only of the fixture database and login after a verified export, within the window. Preserve shared compute, backups and existing ACLs.

For the approved stage, use the CM003 test command with `ACA_CM004_HOSTED_PLAN_FILE`, `ACA_CM003_HOSTED_APPROVAL_FILE` and `ACA_CM003_FIXTURE_DATABASE_URL` in approved custody. The approval includes the exact packet fields `scope`, `runId`, `sourceCommit`, `opensAt`, `expiresAt` and `target`, plus `planSHA256`, `approvalRef`, `maximumAdditionalCAD` of zero, and evidence references `costEvidenceRef`, `directRouteEvidenceRef` and `isolationEvidenceRef`. Resolve the authority and evidence references before binding the credentials. The runner rejects identity or privilege drift before fixture DDL.

## New offline verification

Three new offline cases passed under Node.js 24.22.3.

```sh
node --test --test-reporter=tap integration/aca-cm-004-offline.test.cjs
node integration/fixtures/aca-cm-004-plan.cjs /path/to/private/approval-packet.json
```

An isolated PostgreSQL 17.12 TLS role probe also passed. It rejected inherited cross-database CONNECT, accepted an isolated role with the required fixture grants, and rejected UPDATE on the custodian-owned marker. The initial development fixture certificate lacked the local hostname and was regenerated for the successful probe. No hosted tests or historical suites were rerun. The exact approval packet passed the offline syntax and scope validator. That validator makes no network requests.

The four CM003 cases, four CM002 passes, twelve CM001 focused passes, candidate CodeQL and prior evidence retain their original pins. Permanent **R37 P42 H10 U0**, candidate **R51 P28 H10 U0**, Original89, ACA052 findings and all production release controls retain their recorded dispositions. No hosted resource changes, production SQL, live provider access, purchases or acceptance promotion occurred.
