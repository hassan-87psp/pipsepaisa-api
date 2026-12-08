# Step 03/58 activation preflight — 2026-12-08
Status: partial; no production DDL, backup, restore, scheduler activation, or data copy performed.

## Fresh production observations
- PipSePaisa project ACTIVE_HEALTHY; PostgreSQL 17.6; organization Pro; no existing development branches.
- 03:09 UTC database size 308,997,267 bytes. This is not provisioned disk size or actual remaining disk space. Disk allocation, WAL, system files, spend cap and latest backup completion not verified.
- Subsequent exact counts 3,956 Gold and 33,791 market records (37,747 combined, not deduplicated); zero invalid OHLC under checked high/low conditions. First/last UTC opening: Gold 2025-04-28 to 2026-12-08 03:01; market 2024-05-12 to 2026-12-08 03:04. All rows in both snapshots had unidentified upstream source. No copy authorized.
- Existing archive tables have RLS and unique composite primary indexes. Fresh explicit privilege verification was not completed. Central schema does not exist.
- Current baseline a9d3692cf26720a5969005d66ed30c615335b208 (PR 81).

## Preflight implementation
Eight existing migration files are pinned by Git blob identity and SHA-256, including central recovery runtime. The verifier handles LF and CRLF checkouts and checks transaction boundaries and file coverage. Run node --test tests/history-step03-preflight.test.mjs and node scripts/history-step03-preflight.mjs --verify. These offline checks do not apply DDL or connect to production. The later complete-sequence synthetic fixture rehearsal is recorded separately in `history-step03-activation.md`. No new database architecture.

## Recovery and capacity
Supabase Pro documents daily backups with seven-day access and physical backups by default on this PostgreSQL version. A completed actual backup has not been independently retrieved. Supabase connector has no backup listing/download operation; browser read requires originating browser context; current environment lacks Supabase CLI, pg_dump, pg_restore, psql and Docker. Existing branch list is empty; creating a development branch would not copy production data and could incur charges. No extra services purchased.
Use authorized owner-controlled workstation for logical backup, encrypted storage, checksums and isolated restore, with external jobs/webhooks disabled in the restore. Managed storage objects are not included in database backups; inventory and separately protect them as applicable. Never put backup, customer records, credentials or backup URLs into GitHub.
Official docs: https://supabase.com/docs/guides/platform/backups and https://supabase.com/docs/guides/local-development/restoring-downloaded-backup . Pro includes 8 GB disk by default; actual allocation and free space require dashboard verification; overage may incur charges. https://supabase.com/docs/guides/platform/manage-your-usage/disk-size

## Critical review finding
Central finish_import checks combined central and legacy row totals. The reviewed collector-retry candidate contains legacy-only row counts in its collection/ingest capacity checks. Reconcile admission across writers (including concurrency, projected staged size, WAL/temp space) before enabling central acquisition; retain 6.3m and 2 GB caps. Do not treat nominal disk capacity or synthetic 10m restore as production acceptance. Estimates in preflight script are explicitly assumptions, not measured central heap or index sizes; monthly growth depends on approved source cadence. No partitioning or index tuning without genuine measured evidence.

## Step 04 handoff
Existing scripts/central-history-tick.mjs defaults disabled, validates explicit source approval, restore evidence, adapter/calendar and bounded budgets. Do not wire live central scheduler until Step 03 gate, verified source rights, real availability and shared admission guard are satisfied. Existing rolling legacy collection untouched. Actual production backup restoration and full migration rehearsal still required.
