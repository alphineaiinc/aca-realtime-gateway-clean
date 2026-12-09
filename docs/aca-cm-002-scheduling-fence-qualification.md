# ACA-CM-002 scheduling provider fence qualification

The tested source is `6e0b24bd422d886d6615224819df9ed98ebfd20c` with tree `e89e5f251b33bd62c6ddc87aea87ccf83a5d45ec`. Its parent is the published integrated acceptance `c1bddbf119df997f15e24381ece478454c5c0936`. The runtime `6e61fdecbc3df6311a3e05444f13518b26b957b1` remains the source bound to the 12 earlier focused passes and zero-finding candidate CodeQL scan. The 42 individual dispositions and historical tests retain their original evidence bindings. None was rerun. [Integrated acceptance](aca-cm-001-integrated-technical-acceptance.md) · [Individual dispositions](aca-cm-001-integrated-original42.md)

## Implemented behavior

- Mutation dispatch and reconciliation send fence version 1 and the stored SHA-256 fingerprint of the exact configured HTTPS endpoint. The provider reference adapter checks the authenticated tenant independently of the submitted tenant, the request digest, the operation, and equality between the idempotency header and body. Mutation keys retain their existing tenant, call and operation derivation. Existing successful receipt formats still require exact tenant, operation, digest and key over the pinned transport. Any supplied fence metadata must match.
- Terminal rejection requires a versioned receipt with the matching endpoint fingerprint and explicit durable fence proof. A provider transaction locks the tenant, endpoint and key, rolls back candidate scheduling changes on rejection and commits an immutable receipt under that same key. An exact duplicate returns the original receipt. A different digest under that key cannot perform a mutation. Authoritative business changes and the receipt share one transaction through the provider adapter. External side effects need their own verified atomicity and are outside this implementation.
- Reconciliation performs a SELECT for the exact committed identity. An absent or in-flight receipt leaves the outcome unconfirmed. The gateway rechecks the configured endpoint after any asynchronous authorization read. Unfenced historical rejections keep their stored bytes and become review-only in the gateway. They block a second mutation and ordinary fallback until reviewed. Existing staff outcome review remains available.
- The provider ledger is an inactive SQL draft. A provider integration supplies an independently authenticated tenant and the configured endpoint binding. The gateway adds no public provider route, new credentials or release activation.

## Exact-source qualification

Four new tests passed with zero failed or skipped on Node.js 24.22.3, native PostgreSQL 17.12, pg 8.17.1 and OpenSSL 3.5.7. Each run creates a temporary PostgreSQL server bound exclusively to a private Unix socket and deletes the fixture when finished. The HTTPS case uses a temporary, locally trusted certificate on loopback and actual gateway fetch. The source dependency manifests are unchanged.

| Test | Observed result |
| --- | --- |
| Provider rejection and concurrent duplicates | Rejected candidate writes rolled back. Independent readers saw no terminal receipt before commit. Concurrent duplicates replayed the immutable rejection. Wrong tenant, endpoint, operation, digest and header could not recover or apply the first mutation. |
| Two gateway workers and lost HTTPS acknowledgement | A busy lookup stayed unconfirmed while the original dispatch held the native transaction lock. After the provider committed and dropped the HTTPS response, one read-only lookup recovered the outcome. One provider mutation occurred. |
| Unfenced rejection and endpoint drift | Missing or mismatched fence proof did not resolve the journal. A mid-authorization endpoint change produced zero network calls. Archived unfenced rejection bytes were preserved and the existing staff outcome review was available. |
| Accepted provider fence and fallback | The gateway persisted definitive proof, answered from the cached receipt, and allowed its already authorized staff fallback without another provider POST. |

Use a clean export at the tested source, the locked dependencies, Node.js 24.22.3, OpenSSL and a native PostgreSQL 17 bin directory. Run as a non-root user. For a portable PostgreSQL distribution, set its library path as required by that distribution.

```sh
npm ci --ignore-scripts
ACA_CM002_PG_BIN=/path/to/postgresql/17/bin node --test --test-reporter=tap --test-timeout=20000 integration/aca-cm-002-scheduling-postgres.test.js
```

The captured [TAP result](aca-cm-002-scheduling-native.tap) has SHA-256 `d8ede9d7d4e2544e89a4ac463952a268b70e7626ca0043f41b749173d9e6b0ce`. Five changed JavaScript files passed syntax checks, and Git whitespace checks passed. Two inherited fixture assertions were aligned with the new wire contract for future runs. Their historical results stay pinned to the original source.

## Release status

Hosted qualification remains open. An authorized isolated environment must show authentic gateway access at the actual provider, same-transaction provider fencing, concurrent gateway instances on the real database topology, disconnect and commit-uncertainty handling, and lease and rollback behavior. Validate grants for both journals and preserve unresolved transactions during endpoint rotation or rollback. Stop dispatch before reverting the candidate while uncertain work remains. The reference provider's local results supply the reproducible test cases for that qualification.

The permanent R37 P42 H10 U0 baseline and separate R51 P28 H10 U0 candidate overlay remain unchanged. Original89, the ACA052 historical findings, CAP001 CAD0 and protected release controls retain their existing dispositions. This batch used no production database, live provider, hosted launch, spending or acceptance promotion. [Master task tracker](https://github.com/alphineaiinc/aca-realtime-gateway-clean/issues/129)
