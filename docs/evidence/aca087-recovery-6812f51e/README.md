# ACA087 inactive onboarding acceptance

The engineering and test commit is `6812f51e1a8dab7b6043bc2df502035fc291b01d`, its parent is `d50c81de1e19c891687fd05195e03c18f905d1ca`, and the successor branch is `aca-cm-001-aca087-recovery`. The verified runtime ancestry from oldest to newest is `4703de7e → 83d5395b → 0c5155c4 → 23b43216 → d50c81de`. The Original89 checkpoint `b2b17496` is on a separate history with merge base `fc9de7b3`. Its matrix was carried forward on the successor branch with only ACA087 reclassified. The prior evidence and original branches were retained. [Full SHAs, source and migration hashes, and receipt digests](receipt.json)

## Schema and engineering

The integrated runtime includes the authoritative identity DDL in `migrations/011_verified_business_login.sql`, originally introduced in `957a7347`. It defines globally unique, lowercase `email TEXT` as the primary key, `tenant_id INTEGER` as a non-null foreign key to `master_tenants(id)` with restricted deletion, mandatory `verified_at`, and `is_active` defaulting to false. Login challenges reference email with restricted deletion. `provisionVerifiedBusiness.js` inserts the identity alongside a newly provisioned tenant after challenge consumption. `verifiedBusinessLogin.js` normalizes email and uses the identity's email and tenant ID for the verified-business token. Existing migration 011 includes no application-role grants. Source callers establish which operations existing applications need. Live role membership and ACLs were unavailable and outside this fixture run.

The integrated technical architecture documents `master_tenants` as a legacy schema prerequisite. The test bootstraps its integer primary-key contract, applies the real 011 migration, and applies the two existing partner ownership drafts before ACA087 to demonstrate coexistence. The older ownership draft has a composite identity key. ACA087 can also run directly after 011 and supplies its own named composite constraint because the ownership drafts are optional. The live migration estate and ACLs remain unverified.

The corrective candidate previously relied on direct reads and writes, so its runtime could not operate with only restricted function execution. It did not bind procedure parameters to independently persisted owner terms at the database boundary. The revised SQL binds approval and registration to the same directory identity, compares persisted owner terms and signed expiry, serializes by tenant, uses database wall time after row locks and after writing, and commits approval consumption and the inactive record together. Its composite foreign keys deny identity reassignment, renaming and deletion once referenced. The database keeps the 900-second engineering cap. The tenant-unique and grant-unique constraints prevent duplicate or replayed registration. The bounded receipt matches the registration ID allocated inside the uncertain transaction as well as the grant, tenant, subject, category, agreement version and digest, grant digest, consumption and inactive status. The uncertain connection is discarded before the fresh receipt read. Unavailable, missing, mismatched and timed-out reads preserve the unknown outcome.

The restricted adapter verifies the business token and Ed25519 signature before calling SQL. Keep the registration role dedicated to that trusted adapter. The database role may execute the two hardened functions and must lack direct table writes and unrelated reads, schema creation and privileges inherited from the DDL owner or other roles. Bind the functions to a trusted owner using the fixed search path and revoking PUBLIC execution. The approval role has column-level issuance and one-way revocation privileges, with no registration execution. The migration provisions no production roles. See the synthetic SQL harness for the applied grants. Public registration remains disabled.

## Executions

The tested revision ran with PostgreSQL 17.12 from Debian's extracted PostgreSQL 17 binaries and Node 24.22.3. The server had TCP disabled and used a disposable Unix socket directory, a freshly created `aca087_test_2` database and synthetic roles only. The accepted runs were 18 native suite passes, 1 separate database-restart duplicate check and 16 simulated passes, with zero failures or skips on the tested commit. Fourteen simulated cases revalidated paths affected by the new SQL interface and receipt design. Two additional simulated cases cover mismatched registration IDs and timeout disposal. One precommit simulated trial exposed a harness argument-offset error that was corrected before committing. An initial native development run was repeated on the clean committed tree after the final source and workflow were in Git. Development trials are excluded from the acceptance inventory.

The native TAP includes PostgreSQL blocker and waiter PIDs for the same grant, distinct grants for the same tenant, and revocation and expiry during lock waits. The lost-ack case executed the actual COMMIT before raising the synthetic error, recorded distinct PostgreSQL sessions and exactly one COMMIT attempt, and tested all receipt fields for mismatch. Effective privilege queries include function ownership, execute grants, role membership, schema creation, direct table privileges and PUBLIC ACL entries. Native assertions and fixtures are included within their cases. [Native TAP](native.tap) · [Simulated TAP](sim.tap) · [Bootstrap receipt](setup.log)

Exact commands from the checkout, with paths for this isolated execution environment:

```bash
npm ci --cache ../npm-cache --ignore-scripts --no-audit --no-fund
export PGHOST=/workspace/work/pg17-socket PGPORT=55488 PGUSER=agent PGDATABASE=aca087_test_2
p=/workspace/work/pg17/usr/lib/postgresql/17/bin
"$p/createdb" "$PGDATABASE"
"$p/psql" -X -f tests/aca087/native-constraints.sql > ../setup.log
node --test --test-reporter=tap tests/aca087/native.test.js > ../native.tap
node --test --test-reporter=tap src/partner/partnerOnboarding.test.js src/partner/partnerOnboarding.reconciliation.test.js > ../sim.tap
```

The supplemental database restart check used the same cluster and the existing duplicate fixtures. It refreshed the unconsumed synthetic approval timestamps with test administration access to keep those rows current across the restart. This directly exercises database uniqueness and rollback. Signature verification and signed-expiry binding were covered by the native suite. The postmaster timestamp changed, an independent `psql` session got SQLSTATE 23505 under the registration role, and it confirmed a single durable registration and unconsumed second approval. [Restart check SQL](restart-check.sql) · [Restart receipt](restart.log)

```bash
"$p/psql" -X -Atc "UPDATE public.aca_partner_owner_approvals a SET issued_at=clock_timestamp(),expires_at=date_trunc('second',clock_timestamp())+interval '5 minutes' FROM public.aca_partner_inactive_registrations r WHERE a.tenant_id=r.tenant_id AND a.consumed_at IS NULL"
{ "$p/psql" -X -Atc "SELECT 'before: '||pg_postmaster_start_time()" &&
  "$p/pg_ctl" -D /workspace/work/pg17-data -l /workspace/work/pg17-server.log -o "-c listen_addresses='' -k /workspace/work/pg17-socket -p 55488" -w restart &&
  "$p/psql" -X -Atc "SELECT 'after: '||pg_postmaster_start_time()" &&
  "$p/psql" -X -f ../restart-check.sql; } > ../restart.log 2>&1
```

## Exact-source CodeQL

The pre-existing workflow permitted only named branch pairs. The source commit narrowly extends its selector to a same-repository public draft from this successor to the corrective branch. Other workflows do not target that push or draft base. The public repository used its existing standard `ubuntu-latest` runner, a 25-minute limit, read-only contents permission, exact SHA checkout and SARIF export. The workflow had no environment, deployment, database service or production credentials. No manual dispatch was used. CAP001 additional expenditure was CAD $0.

Run `46678586026`, analyze job `142753275633`, and artifact `15505690413` all match the tested commit. The completed job parsed the generated JavaScript/TypeScript SARIF and reported zero findings, so there were no severities to disposition. The SHA-256 of the 95,324-byte artifact ZIP is `267a88a8e38d1c667a8dd19b910f29b87de7975b176c08ba4539b8e3fd61d103`. The upload log and GitHub API metadata agree. Direct ZIP and `gh run download` returned HTTP 403 at the artifact download endpoint. Raw bytes could not be independently rehashed. The artifact digest and exact execution log provide verification under the artifact-digest option in the assignment. Historical SARIF remains limited to its original source. [Run](https://github.com/alphineaiinc/aca-realtime-gateway-clean/actions/runs/46678586026) · [Artifact](https://github.com/alphineaiinc/aca-realtime-gateway-clean/actions/runs/46678586026/artifacts/15505690413) · [Log excerpt](codeql-log-excerpt.txt)

```bash
gh run view 46678586026 --json status,conclusion,headSha,event,startedAt,updatedAt,url,jobs
gh run view 46678586026 --job 142753275633 --log
gh api repos/alphineaiinc/aca-realtime-gateway-clean/actions/artifacts/15505690413
gh run download 46678586026 -n aca-candidate-codeql-sarif
```

## Disposition

Historical inventory was 92 reported passes, comprising 78 prior executions, 11 simulated ACA087 cases and 3 later simulated ambiguous-COMMIT cases. The accepted successor adds 35 passing executions, of which 21 are new scenarios and 14 are revalidations. This yields 127 recorded passing executions across revisions. Original89 now has R77 P2 H10 U0 on this successor, including the approved ACA052 extension. The historical overall estimate remains 85.67%. Restricted engineering coverage is 77/89 or 86.52%, a row-derived measure separate from that estimate. The eight progress groups aggregate the 13 Original89 epics for this report. Historical group estimates could not be verified.

FIRP-001 local execution fallback was resolved without a hosted database by extracting the Debian 17 packages into the existing workspace. Draft PR #224 is marked never merge. Independent acceptance remains outstanding. Preserve RB08 Neon isolation, RB10 credential custody, RB12 independent security acceptance, Windows custody deferred until owner laptop access, public registration disabled, legal adoption HOLD, credential issuance HOLD, commission activation HOLD and payouts HOLD. Frozen runtime candidates and Development Automation and Stage2 separation remain in force. All 89 operational classifications remain on HOLD.

The ACA087 restricted technical evidence is complete ahead of December 5, 2026. December 12 operational acceptance and December 20 conditional commercial release remain gated by the HOLD items. December 31 incorporation was outside this engineering execution and remains unverified.
