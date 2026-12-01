# ACA052 evaluation-only integration

The source commit `a266bc2e7b30b1a6c9a86f19d4ca9416d376b2a7` has the exact starting commit `3a425fbf5660426b1fdb18489aa2bf84213efed3` as its parent. The starting branch follows `fc5d8e24f2d207e0ea20c5d1fbbe34abde885edd`, which follows the ACA087 raw SARIF evidence at `8da2bfa89e03f2873a9c675bbd028cbde9dc4b98` and contains ACA087's tested source `6812f51e1a8dab7b6043bc2df502035fc291b01d`. The actual common ancestor of the evidence head and the frozen donor `4b77830fc4caf0f23f3ca70ecb403cdd266cca37` is `88eb14ebda34958392f4d697e6b19b12c3aa8607`. Git counted 160 donor-side and 172 evidence-side commits. The historical failed candidate `b93c3a0b5f89732a1d7cb766a782379f4220ace1` is an ancestor of the donor. The integration copied selected blobs into the successor with no merge or cherry-pick of either history.

The preserved reconciliation records historical run 46326339779, isolated job 141545897674 PASS, security job 141545897912 FAIL with six reported findings and unavailable artifact 15336605288. For PR215, run 46326726290 shows isolated job 141547130305 PASS and security job 141547130744 PASS. The historical mounted staff case was recorded as 1/1 PASS, with zero reported security findings, artifact 15336228311, 95,895 bytes and recorded ZIP digest `14827aa75ef08280108d134628cba327b90eba1069928adaeb31abecec964883`. Both historical artifacts were recorded unavailable with HTTP 404. The individual historical findings and historical raw bytes were unavailable for independent inspection. Those runs contribute no new executions. [Permanent reconciliation](../aca052-pr215-reconciliation.json)

## Integrated behavior and dependencies

- Transferred 11 messaging modules and five draft migrations, with necessary changes to the conversation, handoff, ingress, reminder and vector paths. The older standalone `whatsappProcessor.js` was omitted because the conversation processor already owns authenticated pending-message processing and durable confirmation.
- The donor wrote confirmed requests to the shared customer request and notification outbox tables. The integrated notification worker consumes that outbox. The successor instead stores confirmed evaluation records, with durable message, workflow revision, tenant and recipient ownership, in the WhatsApp-only ledger. The reminder fixtures consume that ledger. The shared request/outbox definitions and workers were preserved.
- Standard JWT verification and active identity lookup come from the unchanged verified-business middleware at blob `958b513c072322c009287acc2c86e3d431646651`. The donor had `3bf478496e89b04bfda811aa2c9e741022856823`. Both rate limits still precede authentication on all three endpoints. The recognized Express limiter retains its original configuration.
- Handoff uses a restricted, fixed-search-path database function with PUBLIC execution revoked. The function locks the active tenant identity, checks assignment ownership and scopes state transitions to the tenant and escalation. The composite identity foreign key prevents cross-tenant assignment even through direct administrative SQL. The mounted test uses a dedicated synthetic adapter role with read and function-execute access, and verifies direct escalation writes are denied. That trusted adapter is responsible for JWT verification and has no end-user database exposure. Fixture ACL checks do not establish live role configuration.
- The existing voice workflow schema loader and state engine remain the validation authority. Confirmation must match the active workflow revision and a current consent plus the stored sender-specific challenge. PostgreSQL checks expiry after locks and at insertion.
- The provider-free vector adapter queries the integrated `public.kb_entries` tenant column and cosine-distance contract with a bound tenant and vector, skipping missing vectors. The integrated `retriever.js` and its provider clients were preserved and never loaded by the evaluation test. Actual pgvector results and rollback on invalid dimensionality were verified.
- The service composition is disabled by default. The production entrypoint and runtime routing tree were unchanged. No provider API, credentials, transport, scheduling timer, booking dispatch or live worker was used. The two HTTP mounts were test-only loopback listeners. Native fixture administrator access was used for seeding and worker evaluation. Staff calls used a separately restricted adapter role.

## Native execution

PostgreSQL 17.12 (Debian 17.12-0+deb13u1), pgvector 0.8.0, Node 24.22.3. The fixture bootstraps the existing integer tenant key and documented KB table contract. It applies the actual 007 voice workflow, 009 customer request and 011 verified identity migrations, then the two ownership drafts, the ACA087 inactive registration draft, and the ACA052 inbound, conversation, delivery, reminders and staff-handoff drafts in that order. The migration tests apply those exact sources to two fresh databases. The tenant base and KB fixtures do not establish the live schema estate.

Nine native test cases and one focused query-contract case passed, with zero failures or skips. Seven named subtests are new. Three donor cases were revalidated because of changed database migrations, the newer middleware/schema loader, and changes to the retrieval query. Assertions inside each case are not separately counted. One initial development execution found a fixture column-order mismatch with the actual 007 schema. The harness now names its columns, and that trial is excluded from the accepted inventory. The exact source adds 10 passing executions to the historical 127, for 137 recorded passes. Distinct database backend PIDs were recorded for concurrent conversation processing, concurrent ingress used eight synthetic HTTP requests for the same event, and native uniqueness left a single durable inbound record. The native receipt includes the effective privilege results.

```bash
npm ci --cache ../npm-cache --ignore-scripts --no-audit --no-fund
curl -fsSL https://deb.debian.org/debian/pool/main/p/pgvector/postgresql-17-pgvector_0.8.0-1_amd64.deb -o ../pgvector.deb
dpkg-deb -x ../pgvector.deb ../pg17
p=/workspace/work/pg17/usr/lib/postgresql/17/bin
"$p/initdb" -D /workspace/work/aca052-data -L /workspace/work/pg17/usr/share/postgresql/17 --no-locale --encoding=UTF8 --auth-local=trust --auth-host=reject
"$p/pg_ctl" -D /workspace/work/aca052-data -l /workspace/work/aca052-postgres.log -o "-c listen_addresses='' -k /workspace/work/aca052-socket -p 55489" -w start
export PGHOST=/workspace/work/aca052-socket PGPORT=55489 PGUSER=agent
"$p/createdb" aca052_test_confirmation
"$p/createdb" aca052_test_staff
node --test --test-reporter=tap integration/aca-whatsapp-confirmation.test.js integration/aca-whatsapp-mounted-staff.test.js test/shared-tenant-embedding.test.js
```

FIRP-001 did not require hosted database execution. The workspace's existing PostgreSQL binaries and the extracted Debian extension provided native coverage at CAD $0 additional expenditure. [Raw native and focused TAP](native-and-focused.tap)

## Exact-source CodeQL and independent raw-byte verification

Public repository, named same-repository draft head and base, standard `ubuntu-latest` runner, 25-minute timeout, read-only contents permission and exact head checkout. The existing JavaScript/TypeScript security-extended query configuration was preserved. The job had no services, production secrets, deployment environment or provider access. Workflow inventory and run list showed only the intended candidate CodeQL execution for draft PR #225. CAP001 additional expenditure was CAD $0.

Run `46699094956` and job `142827250837` completed successfully and analyzed `a266bc2e7b30b1a6c9a86f19d4ca9416d376b2a7`. Artifact `15514849100` was downloaded successfully through the authenticated GitHub connector before expiration. Direct CLI/HTTP downloads hit HTTP 403 at the storage redirect. The authenticated download recovered the actual ZIP and enabled direct verification.

- ZIP bytes: 95,804. Independently recomputed SHA-256: `3546e1a953ea1b913388d3c1cae184c509aeff25045d7467641c8494f32a99c7`. This matches GitHub API metadata and the job upload log.
- Extracted raw `javascript.sarif` bytes: 812,408. Independently recomputed SHA-256: `7a58d074e0beec3e48d3bc6851b01bdc8ecdf2e3f64671734959bb46c7ef276b`.
- SARIF 2.1.0, one analysis run, zero parsed findings. No findings required severity disposition. The raw ZIP and original SARIF bytes are preserved with this document.

```bash
gh run view 46699094956 --json headSha,status,conclusion,jobs
gh run view 46699094956 --job 142827250837 --log
gh api repos/alphineaiinc/aca-realtime-gateway-clean/actions/runs/46699094956/artifacts
sha256sum codeql-artifact-15514849100.zip javascript.sarif
unzip -p codeql-artifact-15514849100.zip javascript.sarif | cmp - javascript.sarif
jq '{version, analysisRuns:(.runs|length), parsedResults:([.runs[].results[]?]|length)}' javascript.sarif
```

[Run](https://github.com/alphineaiinc/aca-realtime-gateway-clean/actions/runs/46699094956) · [Job excerpt](codeql-log-excerpt.txt) · [Archived ZIP](codeql-artifact-15514849100.zip) · [Raw SARIF](javascript.sarif) · [Hashes and execution inventory](receipt.json)

## Disposition

Original89 is R78 P2 H9 U0 on the successor, or 78/89 restricted coverage (87.64%). The group containing ACA052 is 12/12 after promotion, and the historical overall estimate remains 85.67%. ACA002 and ACA061 remain provisional. All 89 operational dispositions remain HOLD. RB08 Neon isolation, RB09 hosted configuration and runtime acceptance, RB10 credential custody, RB12 independent security acceptance, Windows custody, agreement legal adoption, credential issuance, commission activation and payouts remain gated. Public partner registration remains disabled. WhatsApp remains evaluation-only. The frozen drafts and runtime candidates, and Development Automation and Stage2 separation, remain in force.

The disposable PostgreSQL databases and roles were dropped and the server stopped after execution. Restricted ACA052 engineering finished ahead of December 5, 2026. December 12 operational acceptance and December 20 conditional release remain gated. December 31 incorporation was outside this engineering task and remains unverified.
