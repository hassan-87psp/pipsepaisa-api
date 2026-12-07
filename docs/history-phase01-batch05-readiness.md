# Phase 01 Batch 05 production recovery gate (2026-12-07)
No migration, backup or restore was performed. No customer records or secrets in this document.
## Verified current access
- Existing project ACTIVE_HEALTHY, Pro organization, PostgreSQL 17.6. Only one project returned by this connection; no development branches.
- SQL connection executes as postgres; existing two private candle tables have RLS and deny raw SELECT to anon and authenticated.
- Seven private and three public storage buckets exist. A private bucket alone is not proof of appropriate backup policy, durable restore capability or suitable access permissions.
- The connected Supabase actions expose SQL and migration operations, not backup listing/download or logical dump. Browser connection returned “requires the originating browser context”.
- Supabase Management API GET /v1/projects/{ref}/database/backups requires database:read. No approved connector action for that endpoint. Do not extract credentials or use a different project account.
## Required recovery evidence
1. In the existing authenticated Supabase dashboard Database > Backups, record latest COMPLETED backup timestamp, type and retention; no credentials or download URL in GitHub.
2. Download the existing logical backup where available or use the documented CLI/pg_dump method using authorized database connection in a secure owner-controlled workstation. Preserve roles/grants, schema, data, functions/extensions, RLS, indexes and constraints; capture consistent snapshot and SHA-256 checksums. Use encrypted local storage; no public artifacts, no raw records in CI logs.
3. Restore into isolated local compatible PostgreSQL/Supabase environment, without production connection or network-enabled jobs/webhooks. Never overwrite production. Verify critical row counts and integrity, authorization and schema, restoration duration, recovery instructions and backup checksum. Store only non-sensitive results in the repo.
4. Rehearse additive migration ordering shadow schema -> gap queue -> coverage service in restored environment, with existing collectors disabled in restore only. Verify no live changes, no anonymous/authenticated raw reads. Unknown upstream, price basis and volume remain unknown; existing rights guard prevents writing unknown series into approved tables. Keep all legacy data in place.
5. Only after actual recovery proof: reviewed transaction migration, before/after counts, grants/RLS, collector continuity, source-specific reads, rollback rehearsal. No destructive rollback against live tables or activation of unapproved providers.
Official docs:
- https://supabase.com/docs/reference/api/v1-list-all-backups
- https://supabase.com/docs/guides/platform/backups
- https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore
- https://supabase.com/docs/guides/local-development/restoring-downloaded-backup
## New source decisions
- Yllvar/fx-historical-data: CC BY 4.0 dataset card, cites Dukascopy-derived source through ForexSB. Third-party license label does not establish upstream commercial rights. Do not download full archive or permanently import until rights chain, price basis, volume semantics, UTC sessions and coverage are verified.
- ForexSB: public historical feed advertises 200,000 bars per file, but underlying Dukascopy rights and source calendar not established; no reverse-engineered bulk request or permanent import.
- Goldprice.dev: free tier 30 days daily, deep intraday paid. Fails free M1 target.
- Xaus.com: free keyless API daily closes only, not M1 OHLC.
- Touhid-HZ public tick archive: repo describes Dukascopy-derived ticks and personal/research use; independent upstream authorization for commercial permanent storage not established. No import.
References: https://huggingface.co/datasets/Yllvar/fx-historical-data ; https://github.com/yllvar/fx-historical-data/blob/main/article.md ; https://goldprice.dev/docs/historical ; https://github.com/misix-git/xaus-api ; https://github.com/Touhid-HZ/xauusd-tick-data-2026
## Collector observed facts
2026-12-07 05:49 UTC SQL snapshot: 22,596 archived records, 2,346 Gold, 701 M1, 368 M5, 63/63 enabled series last status ok, 683 rows observed within prior hour, 244 inserted counts summed across last recorded series results, oldest last result 2026-12-06 19:30 UTC, newest 2026-12-07 05:47 UTC. Zero invalid OHLC in checked conditions; all upstream not-reported. 4,112,384 archive bytes, 301,583,507 database bytes. Last status is not universal freshness or interruption recovery proof.
## Recovery worker candidate
The new worker has no production scheduler, no default provider or database adapter. Requires explicit approved source and calendar, expected open timestamps, lease token, bounded request, validated returned source-specific closed candles and an atomic repository commit contract. Existing database queue remains unchanged. Controlled fixtures do not demonstrate live recovery. Do not activate until recovery gate, actual repository transaction adapter and legitimate provider range acceptance pass.
