# ACA-CM-003 hosted scheduling qualification

The executable harness is pinned to source `a660201b37c5c7a56812689de024c2bbc2e88ff0` and tree `8c692374ed8ea933c6bea1ec4a97effc0d872e9f`. The gateway and provider runtime files are byte-identical to CM002 source `6e0b24bd422d886d6615224819df9ed98ebfd20c` and tree `e89e5f251b33bd62c6ddc87aea87ccf83a5d45ec`. The parent evidence is `fc7df9e07d1c5f3dba13975bfb6e1729b4648865` with tree `6625725d1abed8d8ff5ace3926b84d93a4b28dc6`. CM002's four passes, the earlier 12 focused passes, the candidate CodeQL evidence and the 42 individual dispositions retain their original bindings. [CM002 evidence](aca-cm-002-scheduling-fence-qualification.md) · [Earlier integrated acceptance](aca-cm-001-integrated-technical-acceptance.md)

## Local results

Four new cases passed with zero failures or skips on Node.js 24.22.3, native PostgreSQL 17.12 and OpenSSL 3.5.7. Two separate gateway processes connected to the same PostgreSQL instance with distinct backend IDs. The synthetic provider used verified HTTPS and independently mapped each fixture credential to its tenant. Secrets and certificate keys stayed in the fixture process or temporary directory. The captured [TAP](aca-cm-003-native-qualification.tap) has SHA-256 `4d66180caf8eea138cb0221eadc3164b4c3f99544d060bfdd19b9ebce66723e2`.

| New case | Observed result |
| --- | --- |
| Hosted target guard | The validator refused a different host or database, expired authority, a different source, weaker TLS and malformed credential encoding. Error output excluded the credential string. |
| Authenticated tenant and endpoint | The HTTPS provider rejected a missing credential, a credential for the wrong tenant and a request for the wrong endpoint binding. The original authenticated lookup returned the committed terminal rejection. The rejected candidate left zero synthetic business effects. |
| Shared-database workers and commit uncertainty | A second process received an unconfirmed result while dispatch held the lock. A fault after claim commit produced zero mutation POSTs and one read-only lookup. A fault after receipt commit left one durable result, with zero new network calls during recovery. The fixture injected faults around the application's commit boundary. |
| Rotation and rollback prerequisite | Changing the endpoint left the old request unresolved and called the replacement zero times. Recovery-only mode created zero new reservations. Restoring the original fixture endpoint let the second worker recover the existing receipt with one lookup and no new mutation. |

No earlier tests were rerun. The two existing dependency manifests are unchanged.

## Reproduce with a disposable local database

Use the exact harness source, locked dependencies, Node.js 24.22.3, OpenSSL and a native PostgreSQL 17 bin directory. Run as a non-root user. Set the distribution's required library path for portable PostgreSQL builds.

```sh
npm ci --ignore-scripts
ACA_CM003_PG_BIN=/path/to/postgresql/17/bin node --test --test-reporter=tap --test-timeout=25000 integration/aca-cm-003-hosted-qualification.test.js
```

The harness starts a temporary PostgreSQL server on a private Unix socket, starts a loopback HTTPS provider and forks two gateway processes. It stops the local fixture and removes the temporary directory after the run.

## Hosted fixture execution after approval

The optional hosted mode runs the two gateway workers against an existing **disposable PostgreSQL 17 database**. The provider remains a loopback synthetic service. This mode exercises the approved hosted database, driver, TLS and concurrent locks. Qualification of the contracted provider or separately deployed gateway instances uses their actual authorized topology.

Required before execution:

1. Approve the exact harness source, UTC window, fixture run ID, existing ACA-only project/branch/endpoint and database identity. Confirm zero additional expenditure and authorize fixture schema writes and disposition. The approval authorizes this synthetic run only.
2. Prepare the fresh database `aca_cm003_fixture` with restricted role `aca_cm003_fixture_runner`. Through the authorized database custodian, place the single approved run ID in `public.aca_cm003_fixture_scope(run_id text)` and grant read access. The runner needs permission to provision its synthetic fixtures in this isolated database. Preserve existing operational roles and settings.
3. Supply the approval manifest through `ACA_CM003_HOSTED_APPROVAL_FILE` and the direct TLS connection through approved environment custody as `ACA_CM003_FIXTURE_DATABASE_URL`. The manifest fields are `scope` with value `isolated_synthetic_scheduling_fixture`, `sourceCommit`, `approvalRef`, `runId`, `opensAt`, `expiresAt` and `target` with `host`, `port`, `database` and `role`. The connection must match the target and use `sslmode=verify-full`.

With those bindings, run the same test command without the local bin setting. The harness checks the exact checkout, time window and target declaration before connecting. It then verifies the database, role, TLS, empty fixture schema and run ID before DDL. The hosted run leaves the synthetic journal for the authorized reconciliation and disposition process.

## Outstanding hosted acceptance

| Requirement | Evidence required to close |
| --- | --- |
| Provider-authenticated tenant and endpoint | Capture approved provider ingress identity, certificate and exact endpoint binding. Authenticate tenant A independently of the JSON payload. Wrong tenant, header key, request digest, operation or endpoint returns no terminal receipt and causes zero changes. A correct lookup returns only the matching committed receipt. |
| Shared-database concurrency | Record exact revisions for two separate authorized gateway instances, their distinct PostgreSQL backends and the shared staging database identity. Hold one dispatch in progress. The competing worker observes an unconfirmed outcome, sends zero overlapping mutations, and releases its locks when the owning connection dies or times out. Record the actual pool, lock and statement bounds. |
| Terminal rejection atomicity | Observe the chosen provider's authoritative business effects and durable journal on the same transaction boundary. Rejection leaves zero committed business effects and a retained terminal fence. Concurrent, late and restarted duplicates yield the same receipt. Wrong-digest duplicates cause zero changes. Verify runtime-role grants and independent read-only lookup. |
| Lost acknowledgement and uncertain commit | Drop the provider response after an observed commit. Prove one mutation and a read-only recovery. Separately lose the real database acknowledgements for reservation, claim and receipt commits. Verify the actual database state before treating each as resolved. Acknowledgement loss must cause neither automatic replay nor an invented terminal result. Record exact journal counts and matching identity digests. |
| Endpoint rotation | Capture the original and replacement bindings. Keep unresolved transactions bound to their original endpoint, observe zero lookup or mutation to the replacement for old keys, and exercise explicitly authorized read-only access to the original endpoint. The gateway holds the case for staff review if the original endpoint is unavailable. |
| Protected rollback | Obtain separate approval for an isolated restore and exact rollback revision. Suspend mutation ingress and worker dispatch first. Retain captures of journal identity, claims, terminal receipts, enrollment and revocation outside the restore domain. After restore, compare the actual snapshot and served revision with those captures, reconcile unresolved keys using the original binding, and verify that rollback credentials cannot dispatch. Owner authorization gates any restart. |

The isolated hosted database run, contracted provider qualification, controlled network fault and restore drills each require applicable hosted approval. None ran in this batch. The permanent **R37 P42 H10 U0** baseline, separate **R51 P28 H10 U0** overlay, Original89, ACA052 historical findings, CAP001 CAD0 and production release controls remain intact. [Master task tracker](https://github.com/alphineaiinc/aca-realtime-gateway-clean/issues/129)
