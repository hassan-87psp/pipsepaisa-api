# Phase 01 — historical provider evidence and rights gate (2026-12-07)

The production archive must not confuse provider-reported availability, rows downloaded for a private browser test, and permanently stored rows. Unreported upstream sources are not permission evidence. No automatic source blending or synthetic gap filling. Existing collectors and authorization remain unchanged by this audit.

| Source | Catalog and format | Access and limits | Price/time/volume | Rights gate |
|---|---|---|---|---|
| Biquote | Forex, metals, indices, crypto; native OHLC rolling history; exact depth varies | No key/account; current terms 15,000 req/min/IP; docs limit 1–1000 | Indicative provider OHLC, UTC as returned; retain reported tick/actual volume only; exact upstream source and trading calendar not guaranteed | Product-internal storage and chart display permitted subject to upstream rights; no raw feed redistribution or bulk data service; attribution appreciated |
| EV Trading Labs | 19 symbols; XAUUSD 2003–2026, M1/M5/M15/H1/H4/D1; annual gzip files; actual M5 2024/2025 142,099 unique | Closed-year M5+ anonymous; M1 and current year require free account; rate limits not published in reviewed catalog | Dukascopy-derived bid/ask OHLC, opening epoch seconds UTC, D1 UTC midnight; v column exists but its semantics not verified; calendar not fully documented | Catalog says free use with attribution; upstream commercial storage/redistribution scope not independently established; no server import |
| HistData | Forex, metals, indices, commodities; M1 and tick files; exact XAUUSD coverage/count unverified | Public free downloads; bulk/access conditions not established | Bid OHLC; fixed EST UTC-5 without DST; volume semantics and calendar not established | Private research only until commercial display/storage/redistribution rights confirmed |
| AlgoSpecial | Forex, metals, crypto, indices, energy; XAUUSD M1/M5/M15/M30/H1/H4/D1/W1/MN1; reported 717,330 M1 from 2024-10-21 to 2026-10-30 | Anonymous preview; main page 2k rows/31 days, other guides 50k/366 days; 60/min, 1000/day; full history paid | Broker server time (offset/DST unverified); reported tick volume/spread, price basis/calendar not established | API commercial use allowed but no standalone data redistribution; do not use previews to reconstruct paid full-history entitlement; no permanent storage until scope and timezone confirmed |
| Dukascopy | Historical FX, metals and other broker data; exact available XAUUSD intervals/count not verified | Website terms restrict automated access without consent | Source-specific bid/ask; exact data format/calendar to verify | Website terms restrict non-commercial use and transfer; no automated commercial import without authorization |
| Binance | Exchange-specific spot/futures public files; exact pair listing dates/counts not yet verified | Public archive; access limits to verify | Trade-based exchange instrument, not broker CFD; timezone and volume per exact dataset | Published dataset terms non-commercial, commercial enterprise agreement required; no production import |
| Kraken | Exchange OHLCVT CSV from first trade per pair through 2026-09-30 according to support page; 1/5/15/60/240/720/1440m | Download archive; exact pair dates/counts and limits unverified | Spot exchange trade-based volume and count; timestamp/calendar specifics to verify | Commercial chart display, storage and redistribution not confirmed; existing isolated candidate remains disabled |

Sources:
- https://api.biquote.io/terms.html ; https://api.biquote.io/docs/
- https://evtradelabs.com/data
- https://www.histdata.com/f-a-q/ ; https://www.histdata.com/f-a-q/data-files-detailed-specification/
- https://www.algospecial.com/data-api/ ; https://www.algospecial.com/data-api/xauusd/ ; https://www.algospecial.com/historical-data/data-quality/
- https://www.dukascopy.com/swiss/english/legal-pages/terms-of-use/
- https://github.com/binance/binance-public-data/blob/master/TERMS_AND_CONDITIONS.md
- https://support.kraken.com/articles/360047124832-downloadable-historical-ohlcvt-open-high-low-close-volume-trades-data

## Reproducible production diagnostic
Run supabase/history-phase01-coverage-audit.sql only in a trusted administrator SQL session. It is SELECT-only and exposes no new public route. On 2026-12-07 the coverage query returned 21,631 permanent records, zero invalid OHLC/negative-volume rows and 21,631 records with unknown upstream source. Earlier snapshot counted 21,563 rows and 3,932,160 bytes for the two candle tables plus indexes. Counts are changing as collectors run. Gold M1 611, M5 350 at the newer sample; 142,099 EV M5 rows were separate private downloaded test data, not stored. No data ownership/rights assertion follows from a successful SQL query.

The existing unique indexes omit provider identity. Keep current production tables intact until a provider-specific migration is tested against a separate environment, rights are recorded, old unknown-source rows are isolated, and the current authenticated chart read path is accepted. Do not relabel unknown rows with guessed provenance. No gap count should be confirmed without a provider-specific session calendar. Actual 100k/500k/1m/6.3m database benchmarks and independent restoration remain open.

## Centralized website delivery — follow-up verification 2026-12-07

- Biquote official terms expressly allow product-internal caching/storage and display to authenticated or paying users, subject to underlying rights. Raw data vending/public API is not allowed. Official docs now explicitly describe rolling capacities: M1 300, M5 288, M15/M30 192 each, H1 168, H4 180, D1 500. Thus retain the live/rolling collector; do not represent it as a 2000-to-present historical provider. Source metadata for symbols is not proof of the exact upstream identity of each historical bar; docs report Yahoo bootstrap, real-time ticks and MT5 history.
- EV Trading Labs data catalog lists XAUUSD from 2003 through 2026, six timeframes, 144 annual files, 247.7 MB compressed catalog size. The complete catalog lists 19 symbols and 2.79 GB. Free account needed for M1/current year. Attribution terms are not sufficient to prove the original source's grant for permanent commercial chart display. Request written confirmation from contact@evtradelabs.com, specifically server-side scheduled retrieval, long-term retention, chart-only display to authenticated users, derived resolutions and upstream authority. No bulk/raw download to users.
- Dukascopy official developer wiki documents a requester-pays S3 history distribution path; that is authorized access documentation, not an explicit commercial redistribution license or free transfer promise. Do not confuse requester-pays with a zero-cost source.
- Crystal Ball Markets offers reference rates since 1999 with attribution; one observation per business day, not OHLC. It cannot fill missing candles, including 2000–2002 XAUUSD. No synthetic OHLC conversion.
- Candl Replay offers limited free downloadable UTC OHLC for seven markets, not XAUUSD in its advertised free catalog; no shared website storage/display rights confirmed.
- AlgoSpecial is a free preview and commercial app usage is allowed subject to terms, but full history is explicitly a paid product. Do not bypass entitlement by crawling preview windows.

References (retrieved 2026-12-07):
https://api.biquote.io/terms.html
https://api.biquote.io/docs/
https://evtradelabs.com/data
https://evtradelabs.com/contact
https://wiki.dukascopy.com/en/development/data-export/
https://crystalballmarkets.com/markets/historical-data
https://candlreplay.com/free-forex-data/
https://www.algospecial.com/data-api/

Decision: keep production collection unchanged; no newly verified free full-depth commercial OHLC provider, no 2000 coverage promise. Central backfill candidate integrated in backend PR #72 after CI success, not connected to a production scheduler. Continue persistent worker development independently of source approval and backup/restore gate. No manual setup for end users.
