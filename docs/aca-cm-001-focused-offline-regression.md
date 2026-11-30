# ACA-CM-001 focused offline regression acceptance

Starting commit `2006c3cf8cdffeb2979fd7c4625a9ca0475dbff5`. Exact tested successor `ac4e3b6cfea6f430393ca68848e0ff1d6ca52a11`. The isolated Git archive used Node v24.22.3 and an offline `npm ci --offline --ignore-scripts --no-audit --no-fund` from the lockfile. The locked install resolved 298 packages from the local cache. Tests used synthetic fixtures and loopback HTTP.

Only `node --test --test-reporter=tap test/aca-owner-approved-corrections.test.js` ran. At the starting SHA both tests passed and Express Router emitted a Promise-like handler deprecation. The fixture had evaluated async handlers in a separate JavaScript realm. The correction compiles the same route source in the router's realm while retaining injected dependencies. The successor ran with two passes, zero failures or skips and no deprecation warning. The two historical ownership tests in `test/aca-offline-ownership-policy.test.js` were excluded. No runtime defect was observed. [Exact successor TAP output](evidence/aca-owner-approved-corrections-ac4e3b6c.tap)

Changed-file inventory relative to the starting SHA

- Modified `test/aca-owner-approved-corrections.test.js`
- Added `docs/aca-cm-001-focused-offline-regression.md`
- Added `docs/evidence/aca-owner-approved-corrections-ac4e3b6c.tap`

Owner approval 7294397445, CAP001 CAD0, original89, R71 P8 H10 U0, frozen candidates, December 5/12/31 deadlines and all operational HOLD gates remain in force. This execution used synthetic credentials only and made no activation, purchases, merges or deployments.
