# Private chart history archive — Batch 09 foundation

Provider terms reviewed 2026-12-07: https://biquote.io/terms.html (last updated 2026-09-30). Product-internal quote/OHLC storage is permitted subject to upstream rights. Raw feed redistribution, bulk downloads and competing data services are prohibited. No uptime or complete historical coverage is guaranteed. See https://biquote.io/docs/ for native rolling windows and limit 1–1000.

The archive is an internal Node 22 SQLite module, not a public endpoint. An explicit per-series authorization callback must approve the identity for reads and writes. Upstream source rights and stable series identity must be confirmed before production activation. The path must be on a private durable volume; never use Vercel's ephemeral filesystem or commit the database to Git. No credentials, user accounts or scripts belong in the archive. The bounded one-shot collector is not enabled or scheduled. Raw provider bars are not exposed through a new API.

Retain only validated completed native bars, keep exact UTC timestamp and reported volume semantics, never fill missing intervals, reject conflicting duplicate or changed-source revisions, preserve gaps. Retention targets: 12,000 for each of six intraday series; 5,000 D1. Weekly/monthly require separately validated aggregation and coverage. In-memory fixture tests do not establish production permissions or historical depth. Remaining: select authorized durable storage and execution environment, approve instruments, seed real provider history, verify independent reopen and monitor coverage, integrate private read path into chart controller and test scrolling and security. No activation until these gates pass.

## Private host operation (not activated)

Use an existing authorized Linux host with a persistent private volume and Node 22. Keep the dedicated archive directory mode 0700, configuration and database files mode 0600, and ensure ownership by the collector user. Do not put the archive in the public website checkout or on Vercel. Create configuration locally only after rights verification:

```json
{"version":1,"series":[{"provider":"biquote","symbol":"XAUUSD","interval":"1m","series":"approved-series-identifier","upstreamSource":"REPLACE exact upstream source","approved":false,"rightsEvidence":"REPLACE with actual upstream permission evidence"}]}
```

The example is deliberately disabled. Set approval to true only with genuine rights evidence for that exact series. Biquote documents Yahoo bootstrap, MT5 history and locally aggregated prices; do not assume one upstream license covers all three. The collector never promotes itself to an approved state.

Run `node scripts/private-history-collector.mjs check /absolute/private/config.json` for offline coverage. Run `node scripts/private-history-collector.mjs collect /absolute/private/config.json` for one explicitly authorized refresh. Maximum seven configured series per invocation, sequential requests spaced by one second, no retries following HTTP errors. Output contains counts and timestamps, not raw candles. A persistent schedule and production chart read path require separate deployment acceptance. The current collector must not be used as a public raw-data proxy.

## In-memory capacity
The chart session and frame scheduler can retain 12,000 compatible native intraday bars (5,000 daily in the controller). Each Biquote request remains capped at 1,000; no additional provider access is implied. Session snapshot cache is bounded to seven books and 24,000 total bars. Binary-search crosshair lookup and indexed anchor projection avoid cloning the entire history on each lookup. The capacity regression uses synthetic test fixtures only; actual data availability and production archive integration remain pending.

## Source continuity and chart read contract
A series approval is now bound to the exact upstream source identifier. Missing or different source labels fail closed, including new timestamps. A durable registry rejects attempts to reuse the series identifier with another upstream source. The internal read adapter requires a matching genuine live anchor, instrument, native timeframe, price basis, source and exclusive boundary; it normalizes only compatible closed rows and preserves volume semantics. It does not create an HTTP endpoint, run in the production browser, or imply authorization to collect or display an unapproved series.
