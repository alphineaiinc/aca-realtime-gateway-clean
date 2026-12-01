# African expansion engineering and acceptance evidence

The separate branch `aca-cm-001-african-expansion-recovery` starts at frozen PR226 head `1ee9bfffa97810b73bfe504da816245537599f06`, whose parent is localization source `671a57db1510ed3c216d062aa178d589102b3a10`. Direct child `77fcd6c63613320f5e0e9d700c5fd5d0af9ec543` is the exact tested and scanned engineering revision. Draft PR #227 is never merge. PR215, PR224, PR225 and PR226 remain frozen. No prior ACA046, ACA044, ACA052 or ACA087 tests were rerun.

The historical matrix was extracted with `git show c63ef70e2339c574e926f9daf18adfc41cfbe70b:docs/aca/global-readiness-matrix.md`. The recovered Git blob `effd9f9359b3232dcbdf291ec3f6cbe412935206` matches the original and contains 54 African countries plus Canada and the United States, language rows and historical provenance. No old history was merged. U still means unverified. [Recovered global matrix](../../aca/global-readiness-matrix.md) · [Five-country evaluation and authoritative public references](../../aca/african-market-evaluation-2026-12-01.md)

## Source and native measurements

The carrier grant store previously calculated expiry with transaction-start time, including time queued behind a binding lock. A native PostgreSQL reproduction loading only the pinned prior store returned 58.780858 seconds remaining after a 1.2-second lock wait and failed the greater-than-59-second assertion. The same accepted case measures the claimed lease after acquisition. The new store uses wall-clock time for reserve, consistent with consume and invalidation. Malformed identities returned by the trusted verifier previously threw before lookup. Admission now denies them before touching binding state. The application-side verifiers in the native fixture are synthetic. The SIP gateway and Asterisk media bridge remain internal, with no live connection, mounted provider replacement or dispatch. The existing ACA044 policy and 019 migration are unchanged.

The expansion measurement is an internal read-only function in the existing commercial readiness module. It binds a requested country to the persisted tenant market, reads configuration through the existing pilot status interface and uses the existing tenant- and period-scoped usage subtotal. It accepts no self-attested material evidence. A persisted pilot verification can establish configuration evidence only. Configuration drift and revocation both remove that classification. Language admission is checked against the established capability contract. An incomplete or malformed rate input leaves the subtotal unknown. In the synthetic NG fixture, 60 eligible seconds times 10 microdollars gave a subtotal of 600 microdollars. The other tenant and untrusted rows did not enter the result. Total cost remains null and actual pilot performance remains unknown even after configuration verification. The report always carries no dispatch authority and operational HOLD. Unknown means evidence has not established a status. No provider or market was classified unavailable by absence of evidence.

## Executed tests

Node 24.22.3 and PostgreSQL 17.12 (Debian 17.12-0+deb13u1) on a disposable Unix-socket-only server. Node dependencies came from the existing identical lockfile checkout. The native fixture applies existing 006 analytics, 007 voice routing, 009 requests, 010 notification recipients, 011 identity, 019 carrier admission, and draft scheduling recovery, pilot readiness and pilot fencing migrations. Two precommit trials exposed omitted migration prerequisites in the fixture. Those failed setup trials were corrected and are excluded from the accepted inventory.

- Five new native cases passed. They cover Nigerian numbering through the actual store, wrong carrier/account/called number, separate signaling and media identity, concurrent duplicate admission and consume, Asterisk unsupported codec, lock and expiry timing, revocation and tenant rebinding, scoped readiness, subtotal completeness, and persisted pilot verification drift.
- Three affected regressions passed, two through carrier and SIP admission and one through the existing commercial quote route. No final-source failures or skips. The deliberate pinned-store reproduction failure is separate. Historical 229 plus 8 accepted executions gives 237 passes.

```sh
export PGHOST=/workspace/work/af-socket PGPORT=55490 PGUSER=agent PGDATABASE=aca_africa_test
p=/workspace/work/pg17/usr/lib/postgresql/17/bin
"$p/initdb" -D /workspace/work/af-pg -L /workspace/work/pg17/usr/share/postgresql/17 --no-locale --encoding=UTF8 --auth-local=trust --auth-host=reject
"$p/pg_ctl" -D /workspace/work/af-pg -l /workspace/work/af-pg.log -o "-c listen_addresses='' -k /workspace/work/af-socket -p 55490" -w start
"$p/createdb" "$PGDATABASE"
node --test --test-reporter=tap tests/africa/native.test.js test/carrier-media-admission.test.js test/sip-gateway-adapter.test.js
node --test --test-reporter=tap --test-name-pattern='ACA077/078' test/commercial-readiness.test.js
# Recreate the scratch database before the intentional baseline reproduction.
cp docs/evidence/african-expansion-77fcd6c6/baseline-preload-source.txt ../af-baseline.cjs
node --require ../af-baseline.cjs --test --test-reporter=tap --test-name-pattern='grant lifetime' tests/africa/native.test.js
"$p/dropdb" "$PGDATABASE"
"$p/pg_ctl" -D /workspace/work/af-pg -m fast -w stop
```

[Native and carrier TAP](native-and-carrier.tap) · [Commercial regression TAP](commercial-regression.tap) · [Pinned-store reproduction](baseline-clock-reproduction.tap)

## Exact-source security

Public standard ubuntu-latest runner, same-repository draft pair, read-only contents, 25-minute limit, existing JavaScript/TypeScript security-extended query coverage. Only the expected CodeQL job ran. It had no deployment, secrets, hosted database, or live provider side effects. No manual dispatch. CAP001 CAD $0.

CodeQL run 46714395537, job 142882362602 completed successfully on source `77fcd6c63613320f5e0e9d700c5fd5d0af9ec543`. Downloaded artifact 15524385642 before expiry. ZIP 96,202 bytes, independently computed SHA-256 `4d3a0aa62e71460c143edcbca2fe54e46dba9650b3968c75e551e5deeb9a9952`, matches the upload log and GitHub metadata. Extracted `javascript.sarif`, 814,526 bytes, independently computed SHA-256 `96d70cd9a9b28f63d7e3c6eaf07e3a7ae18ffd8394a9b80c5283d2ec8fdab31c`. Parsed SARIF 2.1.0, one run, zero findings and no severity disposition. The actual ZIP and original SARIF are archived. [CodeQL job](https://github.com/alphineaiinc/aca-realtime-gateway-clean/actions/runs/46714395537/job/142882362602) · [ZIP](codeql-artifact-15524385642.zip) · [Raw SARIF](javascript.sarif)

Localization run 46705892352, job 142851790340, artifact 15518481114 was independently verified by ChatGPT after the preceding assignment, as reported by the owner. Both archived files were rehashed here and matched the supplied values. That evidence remains limited to `671a57db1510ed3c216d062aa178d589102b3a10`. No prior scan was rerun. [Supplementary verification](localization-independent-verification.json)

## Disposition

ACA043 stays H. Documented Nigerian outbound and product-specific number eligibility plus synthetic carrier routing are established. Account-level inbound inventory, ownership and authority, and actual protected interoperability remain open. ACA085 moves to R for the completed five-market comparative evaluation. ACA089 stays H. Native engineering measurements exist, while authorized market performance, full unit economics, settlement and staffing evidence remain unknown.

Original89 now R80 P2 H7 U0, 80/89 or 89.89% restricted coverage. ACA002 and ACA061 remain provisional. The historical overall estimate is 85.67%. All 89 operational dispositions remain HOLD. Preserve RB08 Neon isolation, RB09 hosted configuration/runtime, RB10 credential custody, RB12 independent security acceptance, deferred Windows custody, evaluation-only ACA052, inactive ACA087, disabled public registration, legal adoption HOLD, credential issuance HOLD, commission activation HOLD, payouts HOLD, and Development Automation and Stage2 separation.

Eligible engineering, market research and exact-source verification finished ahead of December 5. FIRP-001 completed isolated native work and used public search for primary sources whose direct retrieval was blocked. Account inventory, licensed carrier and live pilot facts remain unverified within the authorized scope. December 12 operational acceptance and December 20 conditional release remain gated. December 31 incorporation is outside the execution and unverified.
