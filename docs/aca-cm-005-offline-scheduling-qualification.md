# ACA-CM-005 offline scheduling and staging executor

Source `bc05d21a82da76ff6f2824ed07f44f2f81d5068b` was tested at tree `897d0bc885d6c8c819936d6f203d0dc9af41c89f`. The source and evidence inputs were `5fc0b2d806ecf391db75c48a1baba3f720ae6825` and `69d92bd3c4bf04f3b763626ce981c61a7c71f23c`. The prior private checklist was `c171469e6565be651b4261090b75583d39190753`. [CM004 approval conditions](aca-cm-004-hosted-qualification-plan.md)

## New functional evidence

| Original89 surface | Demonstrated defect and correction |
| --- | --- |
| ACA038, ACA039 and ACA049 scheduling commercial terms | A quote accepted through one endpoint could be used for booking through a replacement path. Quote verification now retains the original endpoint fingerprint privately. Direct dispatch and new durable reservations both deny the old quote after rotation. A fresh quote from the replacement can complete the existing confirmation path. |
| ACA053 and ACA066 durable recovery | Staff outcome review could commit ahead of a mutation that was still eligible to dispatch. The dispatch claim, final under-lock decision and provider permit now honor the recorded review. A race before the claim sends no wire requests. A race after the claim permits only read-only reconciliation and creates one staff outcome review. |
| ACA065 privacy and provider contract | The reference provider accepted lookups containing caller details or call identifiers beyond the contract. It now rejects extra fields before consulting the receipt store. The exact existing minimal envelope still recovers the correct receipt. |

The three newly added cases reproduced these defects against the CM004 evidence head and then passed on the exact successor. The first development attempt also exposed a missing fixture pool binding. The corrected fixture explicitly uses the local PostgreSQL pool. The successful run used Node.js 24.22.3 and native PostgreSQL 17.12 on a private Unix socket with synthetic provider responses. [Exact-source TAP](aca-cm-005-scheduling-native.tap)

```sh
npm ci --ignore-scripts
ACA_CM005_PG_BIN=/path/to/postgresql/17/bin node --test --test-reporter=tap --test-timeout=20000 integration/aca-cm-005-scheduling-postgres.test.js
```

Use the portable client library path if required by your local PostgreSQL distribution. Test artifact SHA-256 `8a713701ec6323b62dc0358ddf04cc2dafccb439584d705e9f8165d0655e910e`. The four modified JavaScript files passed syntax checks and Git whitespace checks passed. No completed historical or CM001–004 qualification was repeated. The test results apply to the repository provider contract and synthetic outcomes. Actual provider agreements, fees and hosted behavior remain open.

## Separate local staging executor assessment

A dedicated local Windows Codex project is a supported candidate. The hosted-database harness uses Node.js 24.22.3, Git and OpenSSL in the local environment and uses its hosted database configuration rather than starting PostgreSQL on Windows. Actual staging compatibility requires a clean pinned checkout, those local executable versions and direct certificate-verified TCP/TLS to the staging endpoint. This chat did not attach to a local staging executor or probe staging connectivity. Windows production transport results provide no staging result. [Windows desktop support](https://learn.chatgpt.com/docs/windows/windows-app.md)

The intended executor uses a separate staging worktree and clean Local chat, with its own terminal environment, fixture approval and staging-only credential custody. The ACA025 Windows production checkout, terminal, credentials and authorization remain outside this scope. A future credential-free staging transport check can establish the exact route before any fixture credential is bound. Preserve the existing CM004 isolation test for inherited PUBLIC CONNECT and all shared database ACLs. The approved executor and direct-route evidence must be named in the eventual scoped approval.

CAD0 for the complete shared staging operation is still unverified. Keep the fixture unprovisioned while the cost, route and effective cross-database restrictions remain open. The earlier proposal has no execution authority. No new window was created. No hosted provisioning, connection or provider mutation was performed. The permanent R37 P42 H10 U0 baseline, separate R51 P28 H10 U0 candidate overlay, Original89, ACA052 findings, CAP001 CAD0 and owner-controlled release dispositions remain intact.
