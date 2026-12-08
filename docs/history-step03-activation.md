# Step 03 activation record and safety gate

Status on 2026-12-08: **partial; production activation blocked**. This record distinguishes the actual PipSePaisa production database, the existing synthetic CI fixture, and work still requiring a genuine production backup. No central history migration has been applied to production.

## Production identity and inventory

- Supabase project `etfolhinohgmskbfjoyh`, `PipSePaisa`, `ap-northeast-1`, PostgreSQL 17.6.1.147, active and healthy; organization plan: Pro. Verified through the connected Supabase project and organization APIs.
- At **2026-12-08 03:18:21 UTC**, `pg_database_size(current_database())` was **309,046,419 bytes**. This is logical database size, not free disk space or the project's allocated disk capacity. Neither the Supabase connector nor PostgreSQL's database-size function supplied a trustworthy free-disk figure. Storage headroom is therefore **unverified**.
- [Supabase's current disk guidance](https://supabase.com/docs/guides/platform/database-size) says paid projects may autoscale near 90% disk use and can enter read-only mode near 95%. [Billing guidance](https://supabase.com/docs/guides/platform/manage-your-usage/disk-size) includes 8 GB of gp3 disk on Pro and charges provisioned capacity above that amount. These are plan terms, **not** a measurement of this project's allocated or free disk. No unapproved disk expansion is authorized.
- Existing permanent archives at the same observation: `psp_gold_archive.candles` **3,969**, `psp_market_archive.candles` **33,821**. All **37,790** rows have `upstream_source='not-reported'`. Their source, price basis, storage permission and trading calendar have not been verified. They remain isolated in their existing private archives; the migration has no copy or relabel step.
- `psp_history_v2.series` and `psp_history_v2.candles` are **absent** in production. Actual new central candle count is **zero**, because the schema is inactive. Existing archive tables have RLS enabled and no anonymous or authenticated raw SELECT grants in the audited state.

## Locked candidate sequence

`supabase/history-step03-migration-manifest.json` records the exact eight SQL file paths, Git blob identities, LF-normalized SHA256 checksums and dependencies in execution order. `node scripts/history-step03-preflight.mjs --verify` fails on missing candidate files, changed content, invalid dependencies or files without one enclosing transaction. `tests/history-integrated-rehearsal.sh` consumes the verified manifest, applies each migration once with a matching checksum ledger, retries every migration, tests import atomicity and failed-transaction rollback, then dumps and independently restores its **synthetic fixture**. It also checks all central tables, functions, indexes, RLS, private grants, disabled jobs and untouched legacy prices. The CI result is **not** evidence of restoring the genuine production database.

The `history-phase01-coverage-audit.sql` file is a read-only diagnostic and is intentionally excluded from the DDL manifest. The candidate migration adds no archive copy because the existing rows have unidentified upstream source and unverified commercial storage rights. A later copy can be approved only after exact source identity, price basis, UTC/timeframe/calendar compatibility, licensing, conflict policy and before/after counts are verified; it must be idempotent and keep incompatible rows isolated.

## Capacity planning

The accepted Step 02 isolated **synthetic** 10 million row benchmark measured 1,431,617,536 bytes for the candle relation and indexes, or approximately 143.16 bytes per candle. Extrapolation below is a planning estimate, not a production measurement. It assumes 10% temporary staging, 30% operational headroom, the audited 308,997,267-byte starting database and one extra full logical copy as an **off-database** backup reserve. WAL, bloat, provider-specific numeric widths, restore scratch space, other growth and physical-backup overhead may be higher. GiB uses 1,073,741,824 bytes.

| Central candles | Base table + indexes | Staging allowance | Operating headroom | Estimated live database need | Separate backup reserve |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 10 million | 1.33 GiB | 0.13 GiB | 0.40 GiB | 2.15 GiB | 2.15 GiB |
| 25 million | 3.33 GiB | 0.33 GiB | 1.00 GiB | 4.95 GiB | 4.95 GiB |
| 50 million | 6.67 GiB | 0.67 GiB | 2.00 GiB | 9.62 GiB | 9.62 GiB |
| 100 million | 13.33 GiB | 1.33 GiB | 4.00 GiB | 18.95 GiB | 18.95 GiB |
| 250 million | 33.33 GiB | 3.33 GiB | 10.00 GiB | 46.95 GiB | 46.95 GiB |
| 500 million | 66.66 GiB | 6.67 GiB | 20.00 GiB | 93.62 GiB | 93.62 GiB |

For a monthly growth rate of `g` million candles, the measured relation/index baseline implies approximately `0.1333 × g` GiB per month before staging, WAL and headroom. The current import functions enforce **6.3 million total candles** and a **2,000,000,000-byte database-size admission limit**. These limits remain in place; the 10 million synthetic benchmark does not authorize a production increase. Actual disk allocation and a safe limit must be verified before any activation or acquisition.

## Production gate and operations

1. Obtain a genuine production backup with identity, timestamp, size, checksum and protected location recorded. [Supabase backup documentation](https://supabase.com/docs/guides/platform/backups) describes Pro daily backups with seven-day retention and a CLI logical dump route. Current PostgreSQL versions use physical backups, which are not directly downloadable; a dashboard restore over production would be unsafe for this task. This session has neither an authenticated dashboard session nor database credentials/`pg_dump`. The connector has no backup export/list method. **No production backup has been evidenced.** A database-only backup also omits Storage API object contents and custom role passwords.
2. Restore that backup into an isolated environment, verify original archive counts, application data and permissions, and keep the restored environment disconnected from production workers. Record restore logs and checksum.
3. Run the manifest sequence against the restored database and repeat all fixture assertions using actual restored objects. Reconcile archive counts, check RLS and function privileges, indexes, rollback/retry, owner chart access, existing authentication and live charts. Abort on any critical failure.
4. Read actual allocated/free disk and backup availability from Supabase; approve an admission threshold below the measured safe limit. Do not change the subscription or buy storage without owner authorization.
5. With acquisition disabled and the production project identity rechecked, apply the accepted checksummed sequence, verify each result and run non-destructive smoke tests. Do not automatically execute a destructive rollback.

`scripts/history-step03-ops-readonly.sql` is a private, read-only telemetry query for an activated database. It reports database/relation/index size, estimated table rows, staging and queue pressure, connection use, temp files and deadlocks without raw prices. It is **not scheduled or running** while the schema is absent. Disk utilization, backup health and slow-query metrics need Supabase platform monitoring; those and a verified stopping threshold are unresolved. Workers and unapproved providers remain disabled by default.

## Acceptance still open

Genuine production backup, independent restore, actual-production migration rehearsal, free disk and backup capacity, production schema activation, post-activation security and application smoke tests, and private automatic monitoring. Do not call Step 03 complete until all are evidenced.
