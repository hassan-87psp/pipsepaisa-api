# Step 01/58 — historical source decision (2026-12-07)

## Selection and rights

| Role | Source | Decision | Rights status |
|---|---|---|---|
| Existing live and rolling chart | Biquote | Keep unchanged | [Product-internal commercial display, storage and derived work are allowed](https://api.biquote.io/terms.html), **only to the extent Biquote can grant upstream rights**. The exact upstream source of sampled XAUUSD bars was not reported. No new permanent deep-history import is approved. |
| Priority deep XAUUSD candidate | EV Trading Labs | Retain as disabled candidate | Its [catalog](https://evtradelabs.com/data) says free use with attribution, but the Dukascopy-derived rights chain for automated acquisition, permanent commercial storage and authenticated chart display has not been established. |
| Other candidates | HistData, AlgoSpecial, Dukascopy, Binance, Kraken | Disabled | See [existing provider evidence](history-phase01-provider-evidence.md). Public/free retrieval does not establish the required rights. Binance Vision's [dataset terms](https://raw.githubusercontent.com/binance/binance-public-data/master/TERMS_AND_CONDITIONS.md) specifically exclude commercial use without a separate written agreement. |

The 2000-to-present goal is **not verified** for XAUUSD or the full instrument catalogue. EV lists XAUUSD from 2003; that is a catalog claim, not evidence of 2000–2002 OHLC. Crypto dates must begin at each market's actual inception. Biquote, EV and other price series remain separate; no bid/ask, broker CFD or exchange series is silently joined to Biquote's live midpoint series.

## XAUUSD observed sample

The read-only `node tests/gold-history-audit.mjs` probe on 2026-12-07 made one bounded latest request and one older-window request for each Biquote native resolution. It discarded the open bar, checked positive finite OHLC, timestamp alignment, order and conflicting duplicates, and saved **only summaries** in a local `premium-evidence/gold-history-audit.json` file. API responses were newest-first and did not report an upstream source for the bars.

| Native timeframe | Closed candles | Earliest observed UTC | Older requested window | Invalid / duplicates |
|---|---:|---|---:|---:|
| M1 | 300 | 2026-12-07 10:00 | 0 | 0 / 0 |
| M5 | 288 | 2026-12-04 13:55 | 0 | 0 / 0 |
| M15 | 192 | 2026-12-03 12:45 | 0 | 0 / 0 |
| M30 | 192 | 2026-12-01 10:30 | 0 | 0 / 0 |
| H1 | 168 | 2026-11-26 03:00 | 0 | 0 / 0 |
| H4 | 180 | 2026-10-27 04:00 | 0 | 0 / 0 |
| D1 | 499 | 2025-04-29 00:00 | 0 | 0 / 0 |

The observations agree with Biquote's [documented rolling capacities](https://api.biquote.io/docs/). Spacing breaks were observed on all but M1; without an approved source-specific session calendar they cannot be called missing trading candles. Price basis is documented as midpoint. The API reports tick and actual volume fields, but this probe did not certify their per-bar semantics. Do not treat observed response depth as historical availability before the first returned date.

An earlier private EV XAUUSD M5 browser acceptance counted **142,099 distinct 2024–2025 candles**; see [existing evidence](history-phase01-provider-evidence.md). The EV catalog lists native M1, M5, M15, H1, H4 and D1 and XAUUSD files from 2003. Its M1 and current-year files require a free provider account. This is a private sample and catalog finding, **not** production storage permission or a completed central import.

## Catalogue coverage status

- EV advertises 19 named instruments across metals, major/cross FX, crypto, indices and energy. It does not establish complete PipSePaisa exotic-pair or other-commodity coverage.
- HistData lists many major, minor and exotic FX pairs plus metals, indices and energy. Exact per-pair earliest dates, counts, commercial server rights and automated access are unverified.
- AlgoSpecial advertises forex, crypto, indices and energy, but the no-key API is a [2,000-row / 31-day preview](https://www.algospecial.com/data-api/); full history is paid. Do not assemble previews to bypass the paid entitlement.
- Binance and Kraken exchange series are separate instruments from broker CFD or indicative crypto quotes. Binance Vision is commercially restricted. Kraken display/storage rights remain unverified.
- Only genuine native lower-timeframe data can feed derived M2/M3/M10/M45/H2/H3/H6/H8/H12/W1/MN1 bars, after a verified series-specific trading calendar is available. No higher-to-lower reconstruction is permitted.

## Provider authorization request prepared (not sent)

**To:** contact@evtradelabs.com
**Subject:** Permission for PipSePaisa historical OHLC chart integration

> We operate PipSePaisa, an authenticated commercial charting website. Please confirm in writing whether your historical XAUUSD and other OHLCV files may be (1) retrieved automatically by our server, including scheduled updates; (2) retained permanently in our private Supabase database; (3) displayed as charts to authenticated users, including paying users; and (4) used to calculate higher-timeframe OHLC bars. We will not offer raw downloads or a market-data resale API and will provide attribution as required. Please identify the exact upstream data source and confirm that your license from Dukascopy or any other upstream party covers these uses. Please also specify any instrument, timeframe, request, retention, attribution, or redistribution limits and whether separate permission is required from the upstream owner.

For Biquote, a separate written clarification is needed for the exact XAUUSD historical-bar upstream source, stable price basis, provider-specific calendar and whether that upstream source permits permanent commercial archival beyond the rolling API window.

## Integration and Step 02 boundary

`lib/history-provider-registry.mjs` records source identity, per-series native mapping, observed versus claimed dates, sample counts, time/price/volume semantics, rights and availability evidence, limits and activation state. All production entries are disabled. `scripts/central-history-tick.mjs` now checks a reviewed enabled registry entry **before connecting to the database**, and compares the exact claimed manifest and database series identity before a provider read. Existing Biquote live collection is unaffected. No production schema or provider activation was changed.

Step 02's existing central import/worker path can acquire candles only after a provider is approved, a source-specific calendar is verified, and the separate backup/restore gate in [Batch 05 readiness](history-phase01-batch05-readiness.md) passes. The scheduler remains disabled until then. No end-user file download, API key or manual upload is part of the target flow.

**Step 01 status: partially complete.** Genuine Biquote rolling samples and a private EV sample exist; no full-depth XAUUSD source has verified commercial rights and accepted central production import.
