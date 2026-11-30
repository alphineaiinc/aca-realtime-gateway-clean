# ACA-CM-001 transactional partner onboarding receipt

Owner approval 7294397445. Starting evidence tip `3595077993b99896b38f1024e1078fa2e9496a6c`. Tested source `0a3aca762975d421717d58e8f8a88af13d13548c` includes draft schema commit `323e326efed907643c340c3a5845a1d4e37a06c5`. Branch `aca-cm-001-transactional-partner-onboarding`.

The offline transaction verifies the existing business token, then locks and reads the active business identity and its matching approval from PostgreSQL. The approval binds a tenant and normalized subject to one immutable version and digest. PostgreSQL checks the SHA-256 of the agreement text, and the transaction requires explicit consent to that exact identity-bound version and digest. It writes consent and ownership in one transaction. Unique constraints allow one recorded owner per tenant and one record per subject. The service returns `issuanceEnabled: false` on both acceptance and denial. The mounted partner route remains closed and no existing partner record is created by this transaction.

| New test | Observed result |
| --- | --- |
| Approval lookup | Rejected tenant, subject, inactive identity, missing approval, expired or revoked approval, expired token and wrong token purpose. Caller-supplied approval and identity overrides conferred no authority. |
| Agreement binding | Rejected absent or non-boolean consent, mismatched version or digest and unadopted terms. PostgreSQL rejected an invalid agreement hash and attempts to update or delete an agreement version. |
| Concurrency and uniqueness | Three overlapping submissions for two approved subjects of one tenant produced one committed owner and two conflicts. Direct duplicate inserts failed with PostgreSQL unique violations. PGlite multiplexes transactions through a single engine, so this establishes database-backed uniqueness and contention there. Independent hosted sessions remain on HOLD. |
| Rollback | An injected PostgreSQL trigger verified that consent had been inserted before failing the ownership insert. Both writes rolled back and a later retry succeeded. |
| Reopening and issuance | A new PGlite instance reopened the isolated database, read the same tenant, subject, version, digest and explicit consent, and rejected a duplicate. Successful and denied submissions kept credential issuance disabled. |

Node v24.22.3 and locked PGlite 0.5.16. Dependencies were installed into an isolated directory using `npm ci --offline --ignore-scripts --no-audit --no-fund` with the pre-existing local cache. The tested snapshot was exported from its exact Git commit and used that lockfile-matched install. The final command was `node --test --test-reporter=tap test/aca-partner-ownership-transaction.test.js`. Five passed, zero failed, zero skipped. Syntax checks passed for all changed JavaScript files, and the source diff passed the whitespace check. The four previously accepted regression cases were excluded. [Raw TAP](evidence/aca-partner-ownership-transaction-0a3aca76.tap)

## Changed-file inventory

- Added `migrations/draft_aca_partner_ownership_onboarding.sql`
- Added `src/security/partnerOwnershipOnboarding.js`
- Modified `src/security/verifiedBusinessMiddleware.js`
- Added `test/aca-partner-ownership-transaction.test.js`
- Added `docs/aca-cm-001-transactional-partner-onboarding.md`
- Added `docs/evidence/aca-partner-ownership-transaction-0a3aca76.tap`

The draft depends on `011_verified_business_login.sql` and was applied only to isolated synthetic databases. Operational use would require authorized writers and restricted runtime grants for approval and agreement records, independent migration and concurrency verification, and authorized agreement adoption. No source path publishes, adopts, issues or activates anything. No hosted migration, database access, live credentials, purchases, merges, deployments or dispatch occurred.

CAP001 CAD0, Original89, R71 P8 H10 U0, frozen candidates, the December 5/12/31 deadlines and all operational HOLD gates remain in force.
