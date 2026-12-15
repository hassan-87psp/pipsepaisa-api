# Supercharts comparison — phase 01
Baseline: accepted backend c9a948c51439601ac0ddac4d3622f12c2c81e244. Frontend PR 169 unchanged.
Official reference: https://www.tradingview.com/support/solutions/43000746464-getting-started-with-supercharts/ ; https://www.tradingview.com/support/solutions/43000748166-how-to-configure-your-supercharts/ ; https://www.tradingview.com/support/solutions/43000662392-how-to-favorite-indicators-financials-drawing-tools-and-timeframes/ .
The live reference URL is client-rendered; no interactive authenticated reference access in this session. Dimensions below are independent design targets, not measurements of TradingView.
| Component | Existing | Independent target / gap |
|---|---|---|
| Top toolbar | 46px, mixed 24/32/36px actions | 44px, consistent controls, direct replay and capture, preserve overflow actions |
| Symbol | searchable modal and categories | retain selection/auth; compact search and result rows |
| Timeframes | seven shortcut DOM nodes despite derived favorites | 14 native/live shortcuts, grouped D/W/M, clear historical-only entries |
| Chart style | text-only nine style choices | distinct SVG previews and current style icon |
| Indicators | existing dialog and math | keep access visible; templates pending |
| Replay / capture | inside More | direct existing actions on desktop; preserve mobile fallback |
| Layout / save | existing saved-layout modal + outer grid | retain; full autosave parity pending |
| Undo / redo | existing actions | retained, aligned |
| Settings / fullscreen / theme / more | working | consistent vector dimensions and focus states |
| Drawing rail | existing groups and geometry | compact 44px rail, consistent icon strokes/hit areas, accessible menu headings |
| Favorite stars | glyphs | independent SVG state, accessible name and pressed state |
| Floating editor / object tree / data window | existing | consistent surface styling, deeper functional work pending |
| Bottom range | existing | compact styling, timezone/advanced controls pending |
| Sidebar | existing watchlist/tree/data | consistent surfaces; genuine alerts, live watchlist, news pending |
| Mobile | responsive existing | no root overflow; retain essential controls and overflow access; no claim of touch parity |
| Compare / alerts / calendar / additional styles / strategy / paper | incomplete or unavailable | no placeholder actions or fabricated data; gated later phases |
All 71 existing drawings, nine chart styles and 36 indicators remain intact. No proprietary source/assets copied. No changes to candle engine, auth, provider permission, storage or collectors. Exact visual reference and authenticated production screenshot comparisons are still required.
