# Step 02/58 — automated historical acquisition (candidate, 2026-12-07)

## Implemented in the existing pipeline

- The central planner now creates disabled, disjoint UTC year, month, week or day jobs from reviewed per-series availability, newest window first. It stops at the verified earliest and latest dates, records those limits in private enrollment, and reports symbols without approved ranges. XAUUSD, then XAGUSD and the specified major FX pairs lead the queue. M1, M5, M15, M30, H1, H4 and D1 are native priorities.
- The queue preserves its SQL lease and same-series exclusion, so independent workers do not claim the same series concurrently. A bounded pool uses at most four workers and ten pages per tick. Per-provider requests are serialized with reviewed rate limits and cancellation. Existing exponential retry and recovery queues remain in use.
- D1 and the exact 2000-01-01 UTC opening are accepted consistently by planner, backfill, importer, recovery, enrollment and import SQL. No lower-resolution candle is synthesized from D1.
- The existing private `backfill_jobs` table now tracks phase, verified checkpoint counts, cursor, retry count, last error code, last successful advance and update time. The importer awaits progress callbacks so transitions through validating, ready for import and importing are durable. A committed import receipt and stored expected opens are required before an advance. Gap settlement retains the sparse import receipt and records unresolved expected intervals.
- `getCentralHistoryCoverage` reads genuinely stored closed candles, checkpointed downloaded and validated counts, duplicate and missing counts, verified closures, remaining job ranges, enrollment availability evidence and rights status separately. It only accepts explicit bounded series IDs and has no public route.
- Existing CSV, JSON, GZIP and restricted ZIP input parsing, SHA-256 dataset identity, bounded staged import and conflicting candle refusal are reused. No parallel import engine was created.

`checkpointed_downloaded_candles` counts successful provider pages that reached a durable settlement. It is not a network byte or failed attempt count. `rejected_candles` remains null because an atomic invalid page cannot provide a reliable unique-row count. Missing intervals are counted from verified session opens; unknown sessions are unresolved. The per-provider request gate is process-local, so the future approved runtime must be a single scheduled instance or add a shared provider quota before multi-host operation.

## Acceptance evidence and remaining work

Node regression and SQL fixture workflows cover authorization, UTC boundaries, D1, planning, rate limiting, cancellation, phase transitions, retry, sparse gap recovery, persistent cursor integrity and the existing live-facing backend. The isolated multi-series benchmark uses synthetic fixtures at 10k, 100k, 500k, 1m, 5m and 10m rows. Its throughput and memory results belong to CI and do not represent a provider download, parser, validator or production import benchmark.

No deep-history source has approved commercial automated acquisition, permanent storage and chart-display rights with exact upstream identity and a verified source-specific session calendar. The production provider registry entries and jobs remain disabled. No genuine central acquisition has run: per-instrument/timeframe acquired count is **0**, and there are no new genuinely observed earliest or latest dates in `psp_history_v2`. The read-only Biquote rolling samples and separate private EV sample in [Step 01](history-step01-provider-decision.md) do not count as centrally imported history. A provider-specific bulk/REST adapter and download throughput acceptance require an approved source and its documented delivery contract.

**Step 02 status: partial.** Code and isolated fixture acceptance can merge; genuine acquisition, end-to-end performance and licensing acceptance remain open. Existing import SQL still has a 6.3m row admission and 2 GB database-size cap. The 10m synthetic shadow-schema benchmark proves capacity in an isolated fixture only; it does not authorize lifting production admission limits.

## Step 03 handoff

Centralized Supabase activation is blocked by the [backup and isolated restoration gate](history-phase01-batch05-readiness.md). The current connector has no backup listing or dump capability. Before any production migration, obtain a completed backup and restore it into an isolated environment, verify row counts, grants/RLS and restore duration, then review migration order and storage capacity. Do not enable the scheduler, EV collection, or public historical reads on the basis of this candidate merge.
