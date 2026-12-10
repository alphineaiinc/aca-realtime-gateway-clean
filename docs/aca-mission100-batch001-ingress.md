# ACA Mission 100 Batch 001 ingress budget qualification

The shared PostgreSQL ingress budget could leave a request waiting indefinitely after dispatching its database statement. The successor applies the existing four-second database-query timeout convention to the shared budget read and update. The middleware returns its existing sanitized 503 if the statement fails. The pool's separate checkout deadline and existing traffic ceilings remain in effect.

The focused case ran the production middleware through Express on loopback and native PostgreSQL 17.12 on a private Unix socket. A genuine PostgreSQL maintenance lock blocked the budget update. The request on the predecessor stayed pending throughout the 5.5-second observation. On the successor, it returned 503 before the lock was released, the protected handler received zero calls, and a subsequent request succeeded after release. This verifies bounded fail-closed handling and service recovery for the tested contention. It does not assert that a timed-out budget write never commits after the response.

The applicable permanent criteria are ACA-034 M4/M5 for ingress coverage against the exact deployed configuration and ACA-067 M4/M5 for enabled spend and ingress controls. This local regression qualifies the candidate's behavior under contention. Those stages still require evidence from the exact hosted configuration and applicable provider controls.

- Source commit `5abad91000fb66da1b56ad73cc284c3859ab74c2`, tree `4fda539bef1624c8e195f2ca077ed9f79c503032`.
- Runtime Node.js 24.22.1 and native PostgreSQL 17.12. One new case passed with zero failures and zero skips on the successor.
- [Native TAP](aca-mission100-batch001-ingress-native.tap) SHA-256 `82cbccabb8520c769a7b9d60df49250ef5086841bcc464de102b51df1af6152e`.
- No completed historical tests were rerun. No provider dispatch, production access, deployment or incremental expenditure occurred.
