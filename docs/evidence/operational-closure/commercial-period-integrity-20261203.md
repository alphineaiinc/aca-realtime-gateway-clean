# ACA-CM-001 commercial period integrity — 2026-12-03

Base: `83752ac4aef9794fc291812f0d655c8b894ca99c`. This change extends the isolated SQLite subscription-pricing evaluation store. It adds atomic period closure, append-only evaluation receipts, a durable late-usage quarantine, and serialized reconciliation using SQLite `BEGIN IMMEDIATE` with a bounded five-second busy wait. Receipt and closure bodies include SHA-256 digests and are revalidated when read.

## Evidence

Command: `node --test test/offline-subscription-pricing-store.test.js`.

Result on the available runtime, Node `v24.22.3`: 15 tests passed, 0 failed, 0 skipped. The concurrent test races two independent worker-thread SQLite connections against one synthetic event; one inserts the event and the other observes the already committed identity. New cases cover closure and receipt persistence across reopen, idempotent closure, no repricing after close, late-event quarantine, and immutability triggers.

## Limits and rollback

This module remains fixture-only and is not imported by ACA runtime routes. Its callback is trusted synthetic input. SQLite serialization does not establish PostgreSQL transaction behavior, authenticated usage provenance, cross-provider durability, database-owner tamper resistance, financial settlement, entitlements, or production activation. No migration was applied and no live database or external service was accessed. Node 22.16.0 was unavailable in this session; the focused suite ran on Node 24.22.3. Rollback is to discard this isolated successor commit; no schema migration or runtime wiring is required.
