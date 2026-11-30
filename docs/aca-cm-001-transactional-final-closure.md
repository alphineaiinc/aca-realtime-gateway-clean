# ACA-CM-001 transactional final closure

Owner approval 7294397445. The branch `aca-cm-001-transactional-final-closure` descends directly from `0092f43b047b8f0363882b12ad2e4ee7aa3c794a`. Source and exact tested candidate `953344df0e34236f54d5df48e913e890a7bbb3db`.

## Source and behavior

The offline adapter verifies the signed business token before calling one parameterized PostgreSQL function. The function locks the tenant, identity and approval in that order and reads the database wall clock after obtaining the locks. It denies expired tokens, expired or revoked approvals, inactive identities and mismatched consent. A second wall-clock check after both writes rolls them back together if authorization expired while waiting to write. Committed changes to an identity or approval take precedence when their transaction locked that row first. The function returns a disposition without issuance. The existing mounted registration handler remains closed.

The migration removes subject-only unique constraints from the two ownership tables and retains one ownership record per tenant. It leaves the existing business identity directory's email key in place and makes no commercial decision on ownership across tenant identities. The rollback transaction restores the previous constraints and removes the function. Rollback fails atomically if future records do not fit the previous constraints. The fixture preserved and compared predecessor rows through upgrade, rollback and reapplication.

The function has a fixed search path and fully qualified application table references. PUBLIC has no execute grant. The offline adapter role needs only explicitly granted execute access, with no direct grants to underlying tables. The fixture used a separate restricted role and verified that protected reads, authority changes, direct inserts and truncation were denied. The database function trusts the verified claims from this adapter role, so the execute grant is restricted to the trusted server-side process. Hosted application needs independent ownership and grant review, including a controlled function owner, before any migration or use. No migration or grant was applied outside the fixture.

## New execution

Node **22.16.0**, locked `pg`, PostgreSQL **17.12** and independent local sessions on a private Unix socket with TCP disabled. The candidate came from its exact Git archive and a fresh offline `npm ci --offline --ignore-scripts --no-audit --no-fund` from the local cache. The unchanged lockfile SHA-256 is `dc29fbc2bb673045b8f8efda54fb115720a5438d7361ffc2bbd77bb13086d8c4`.

`node --test --test-reporter=tap test/aca-partner-ownership-final-closure.test.js` ran with `ACA_OWNERSHIP_FIXTURE_SOCKET` set to the isolated Unix socket. **Seven new behavioral cases passed**, plus the TAP parent for **8 passed, 0 failed, 0 skipped**. The tests observed actual blocking backend PIDs. They covered token expiry on the tenant lock, approval expiry on the approval lock, write-side expiry with rollback, committed revocation and deactivation, competing approved owners, restricted privileges, and migration round-trip. The nine previously accepted tests were reused as historical evidence and did not execute. The predecessor transaction fixture's migration setup now includes the successor draft so it can be run separately later. Changed JavaScript syntax and the candidate diff whitespace checks passed. [Raw TAP](evidence/aca-partner-ownership-final-953344df.tap)

## Exact-candidate security evidence

CodeQL CLI 2.27.6 and the bundled JavaScript/TypeScript security-extended suite analyzed the exact candidate archive. It covered 266 of 266 JavaScript/TypeScript files and 10 of 10 Actions files, with zero results and no warning or error SARIF notifications. SQL behavior and authorization are evidenced by the native PostgreSQL tests above. The SARIF was checked for credential patterns, credential URLs, source snippets, emails and phone-like data before publication. SHA-256 `a25878799a0070b3d5071d713338554d22b5fcf5c8ca8dea3fd607d885f72bc0`, 269,578 bytes. [Raw SARIF](evidence/aca-partner-ownership-final-953344df.sarif)

## Changed-file inventory

- Added `migrations/draft_aca_partner_ownership_final_closure.sql`
- Added `migrations/rollback_draft_aca_partner_ownership_final_closure.sql`
- Modified `src/security/partnerOwnershipOnboarding.js`
- Added `test/aca-partner-ownership-final-closure.test.js`
- Modified `test/aca-partner-ownership-transaction.test.js` to apply the successor draft in fixture setup
- Added `docs/aca-cm-001-transactional-final-closure.md`
- Added `docs/evidence/aca-partner-ownership-final-953344df.tap`
- Added `docs/evidence/aca-partner-ownership-final-953344df.sarif`

CAP001 CAD0, Original89, R71 P8 H10 U0, frozen candidates, December 5/12/31 deadlines and all operational HOLD gates remain in force. Local native concurrency evidence leaves hosted concurrency, privilege verification, migration, agreement adoption, activation and independent clearance on HOLD. No actual credentials, production access, purchases, merges, deployments or agent dispatch occurred.
