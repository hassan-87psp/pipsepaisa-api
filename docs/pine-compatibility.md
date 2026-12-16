# Pine Script compatibility inventory

Generated from the engine tables by `scripts/pine-compatibility.mjs`. Anything not listed is rejected at compile time with a line and column; no unsupported function returns a substitute value.

## Language

Pine v5 and v6: typed and qualified declarations, `var`/`varip`, tuples, `if`/`switch` statements and expressions, `for`/`for…in`/`while`, `break`/`continue`, user functions with default and named arguments, overloads, methods, user-defined types, enums, generics for arrays, maps and matrices, history on variables and expressions, line wrapping, v5 strict and v6 lazy logical operators, and v5 constant integer division.

## Execution semantics

- Scripts execute bar by bar on at most 5,000 candles. Every call site owns its state and history.
- The open candle is recalculated from a snapshot of the last closed candle; `varip` values survive that rollback.
- `request.security()` with `lookahead_off` publishes a historical value on the chart candle whose close completes the requested candle, and the developing value only on the open chart candle. `lookahead_on` and `gaps_on` follow the script.
- Requested candles are provider candles. Lower-timeframe history is limited to one 1,000-candle page; missing history returns na with a warning.
- Sessions and dates use IANA time zones. Daily, weekly (Monday) and monthly boundaries follow the provider's UTC candles.
- Pivot functions require the pivot to be strictly beyond every compared bar; equal highs or lows do not form a pivot.
- The provider does not establish traded volume, so `volume` and volume-derived values are na with a visible warning.

## Limits

262,144 source characters, 240,000 syntax nodes, 300 million operations, 30 million allocated elements and 20 seconds per calculation, 100,000 elements per collection, 64 plots, 500 lines/boxes/labels, 100 polylines, 40 requested series, 10 instances per chart.

## Functions (430)

- **(global)** (40): alert, alertcondition, barcolor, bgcolor, bool, box, color, dayofmonth, dayofweek, fill, fixnan, float, hline, hour, indicator, input, int, label, line, linefill, max_bars_back, minute, month, na, nz, plot, plotarrow, plotbar, plotcandle, plotchar, plotshape, second, strategy, string, table, time, time_close, timestamp, weekofyear, year
- **array** (55): abs, avg, binary_search, binary_search_leftmost, binary_search_rightmost, clear, concat, copy, covariance, every, fill, first, from, get, includes, indexof, insert, join, last, lastindexof, max, median, min, mode, new, new_bool, new_box, new_color, new_float, new_int, new_label, new_line, new_linefill, new_string, new_table, percentile_linear_interpolation, percentile_nearest_rank, percentrank, pop, push, range, remove, reverse, set, shift, size, slice, some, sort, sort_indices, standardize, stdev, sum, unshift, variance
- **box** (29): copy, delete, get_bottom, get_left, get_right, get_top, new, set_bgcolor, set_border_color, set_border_style, set_border_width, set_bottom, set_bottom_right_point, set_extend, set_left, set_lefttop, set_right, set_rightbottom, set_text, set_text_color, set_text_font_family, set_text_formatting, set_text_halign, set_text_size, set_text_valign, set_text_wrap, set_top, set_top_left_point, set_xloc
- **chart.point** (5): copy, from_index, from_time, new, now
- **color** (7): b, from_gradient, g, new, r, rgb, t
- **input** (13): bool, color, enum, float, int, price, session, source, string, symbol, text_area, time, timeframe
- **label** (21): copy, delete, get_text, get_x, get_y, new, set_color, set_point, set_size, set_style, set_text, set_text_font_family, set_text_formatting, set_textalign, set_textcolor, set_tooltip, set_x, set_xloc, set_xy, set_y, set_yloc
- **line** (21): copy, delete, get_price, get_x1, get_x2, get_y1, get_y2, new, set_color, set_extend, set_first_point, set_second_point, set_style, set_width, set_x1, set_x2, set_xloc, set_xy1, set_xy2, set_y1, set_y2
- **linefill** (5): delete, get_line1, get_line2, new, set_color
- **log** (3): error, info, warning
- **map** (11): clear, contains, copy, get, keys, new, put, put_all, remove, size, values
- **math** (24): abs, acos, asin, atan, avg, ceil, cos, exp, floor, log, log10, max, min, pow, random, round, round_to_mintick, sign, sin, sqrt, sum, tan, todegrees, toradians
- **matrix** (47): add_col, add_row, avg, col, columns, concat, copy, det, diff, elements_count, fill, get, inv, is_antidiagonal, is_antisymmetric, is_binary, is_diagonal, is_identity, is_square, is_stochastic, is_symmetric, is_triangular, is_zero, kron, max, median, min, mode, mult, new, pinv, pow, rank, remove_col, remove_row, reshape, reverse, row, rows, set, sort, submatrix, sum, swap_columns, swap_rows, trace, transpose
- **polyline** (2): delete, new
- **request** (2): security, security_lower_tf
- **runtime** (1): error
- **str** (18): contains, endswith, format, format_time, length, lower, match, pos, repeat, replace, replace_all, split, startswith, substring, tonumber, tostring, trim, upper
- **strategy** (10): cancel, cancel_all, close, close_all, convert_to_account, convert_to_symbol, default_entry_qty, entry, exit, order
- **strategy.closedtrades** (16): commission, entry_bar_index, entry_comment, entry_id, entry_price, entry_time, exit_bar_index, exit_comment, exit_id, exit_price, exit_time, max_drawdown, max_runup, profit, profit_percent, size
- **strategy.opentrades** (11): commission, entry_bar_index, entry_comment, entry_id, entry_price, entry_time, max_drawdown, max_runup, profit, profit_percent, size
- **strategy.risk** (1): allow_entry_in
- **syminfo** (2): prefix, ticker
- **ta** (58): alma, atr, barssince, bb, bbw, cci, change, cmo, cog, correlation, cross, crossover, crossunder, cum, dev, dmi, ema, falling, highest, highestbars, hma, kc, kcw, linreg, lowest, lowestbars, macd, max, median, mfi, min, mode, mom, percentile_linear_interpolation, percentile_nearest_rank, percentrank, pivothigh, pivotlow, range, rci, rising, rma, roc, rsi, sar, sma, stdev, stoch, supertrend, swma, tr, tsi, valuewhen, variance, vwap, vwma, wma, wpr
- **table** (22): cell, cell_set_bgcolor, cell_set_height, cell_set_text, cell_set_text_color, cell_set_text_font_family, cell_set_text_formatting, cell_set_text_halign, cell_set_text_size, cell_set_text_valign, cell_set_tooltip, cell_set_width, clear, delete, merge_cells, new, set_bgcolor, set_border_color, set_border_width, set_frame_color, set_frame_width, set_position
- **ticker** (3): modify, new, standard
- **timeframe** (3): change, from_seconds, in_seconds

## Variables (125)

- **(global)** (24): bar_index, close, dayofmonth, dayofweek, high, hl2, hlc3, hlcc4, hour, last_bar_index, last_bar_time, low, minute, month, ohlc4, open, second, time, time_close, time_tradingday, timenow, volume, weekofyear, year
- **barstate** (7): isconfirmed, isfirst, ishistory, islast, islastconfirmedhistory, isnew, isrealtime
- **box** (1): all
- **chart** (11): bg_color, fg_color, is_heikinashi, is_kagi, is_linebreak, is_pnf, is_range, is_renko, is_standard, left_visible_bar_time, right_visible_bar_time
- **label** (1): all
- **line** (1): all
- **linefill** (1): all
- **polyline** (1): all
- **session** (7): isfirstbar, isfirstbar_regular, islastbar, islastbar_regular, ismarket, ispostmarket, ispremarket
- **strategy** (27): account_currency, avg_losing_trade, avg_trade, avg_winning_trade, closedtrades, equity, eventrades, grossloss, grossloss_percent, grossprofit, grossprofit_percent, initial_capital, losstrades, max_contracts_held_all, max_drawdown, max_drawdown_percent, max_runup, max_runup_percent, netprofit, netprofit_percent, openprofit, openprofit_percent, opentrades, position_avg_price, position_entry_name, position_size, wintrades
- **strategy.closedtrades** (1): first_index
- **strategy.opentrades** (1): capital_held
- **syminfo** (20): basecurrency, country, currency, description, industry, main_tickerid, mincontract, minmove, mintick, pointvalue, prefix, pricescale, root, sector, session, ticker, tickerid, timezone, type, volumetype
- **ta** (10): accdist, iii, nvi, obv, pvi, pvt, tr, vwap, wad, wvad
- **table** (1): all
- **timeframe** (11): isdaily, isdwm, isintraday, isminutes, ismonthly, isseconds, isticks, isweekly, main_period, multiplier, period

## Constants (233)

- **adjustment** (3): dividends, none, splits
- **alert** (3): freq_all, freq_once_per_bar, freq_once_per_bar_close
- **backadjustment** (3): inherit, off, on
- **barmerge** (4): gaps_off, gaps_on, lookahead_off, lookahead_on
- **color** (17): aqua, black, blue, fuchsia, gray, green, lime, maroon, navy, olive, orange, purple, red, silver, teal, white, yellow
- **currency** (56): AED, ARS, AUD, BDT, BHD, BRL, BTC, CAD, CHF, CLP, CNY, COP, CZK, DKK, EGP, ETH, EUR, GBP, HKD, HUF, IDR, ILS, INR, ISK, JPY, KES, KRW, KWD, LKR, MAD, MXN, MYR, NGN, NOK, NONE, NZD, PEN, PHP, PKR, PLN, QAR, RON, RSD, RUB, SAR, SEK, SGD, THB, TND, TRY, TWD, USD, USDT, VES, VND, ZAR
- **dayofweek** (7): friday, monday, saturday, sunday, thursday, tuesday, wednesday
- **display** (7): all, data_window, none, pane, pine_screener, price_scale, status_line
- **extend** (4): both, left, none, right
- **font** (2): family_default, family_monospace
- **format** (5): inherit, mintick, percent, price, volume
- **hline** (3): style_dashed, style_dotted, style_solid
- **label** (24): style_arrowdown, style_arrowup, style_center, style_circle, style_cross, style_diamond, style_down, style_flag, style_label_center, style_label_down, style_label_left, style_label_lower_left, style_label_lower_right, style_label_right, style_label_up, style_label_upper_left, style_label_upper_right, style_none, style_square, style_text_outline, style_triangledown, style_triangleup, style_up, style_xcross
- **line** (6): style_arrow_both, style_arrow_left, style_arrow_right, style_dashed, style_dotted, style_solid
- **location** (5): abovebar, absolute, belowbar, bottom, top
- **math** (4): e, phi, pi, rphi
- **order** (2): ascending, descending
- **plot** (14): linestyle_dashed, linestyle_dotted, linestyle_solid, style_area, style_areabr, style_circles, style_columns, style_cross, style_histogram, style_line, style_linebr, style_stepline, style_stepline_diamond, style_steplinebr
- **position** (9): bottom_center, bottom_left, bottom_right, middle_center, middle_left, middle_right, top_center, top_left, top_right
- **scale** (3): left, none, right
- **session** (2): extended, regular
- **settlement_as_close** (3): inherit, off, on
- **shape** (12): arrowdown, arrowup, circle, cross, diamond, flag, labeldown, labelup, square, triangledown, triangleup, xcross
- **size** (6): auto, huge, large, normal, small, tiny
- **strategy** (5): cash, fixed, long, percent_of_equity, short
- **strategy.commission** (3): cash_per_contract, cash_per_order, percent
- **strategy.direction** (3): all, long, short
- **strategy.oca** (3): cancel, none, reduce
- **text** (10): align_bottom, align_center, align_left, align_right, align_top, format_bold, format_italic, format_none, wrap_auto, wrap_none
- **xloc** (2): bar_index, bar_time
- **yloc** (3): abovebar, belowbar, price

## Refused with a reason (26)

- `input.integer`: removed from Pine v5/v6
- `input.resolution`: removed from Pine v5/v6
- `library`: Pine library publishing is unsupported
- `matrix.eigenvalues`: eigen decomposition is not implemented
- `matrix.eigenvectors`: eigen decomposition is not implemented
- `request.currency_rate`: no currency-conversion feed is connected
- `request.dividends`: the provider supplies price candles only
- `request.earnings`: the provider supplies price candles only
- `request.economic`: the provider supplies price candles only
- `request.financial`: the provider supplies price candles only
- `request.footprint`: the provider supplies price candles only
- `request.quandl`: the provider supplies price candles only
- `request.seed`: the provider supplies price candles only
- `request.splits`: the provider supplies price candles only
- `strategy.risk.max_cons_loss_days`: this account-level risk rule is not emulated
- `strategy.risk.max_drawdown`: this account-level risk rule is not emulated
- `strategy.risk.max_intraday_filled_orders`: this account-level risk rule is not emulated
- `strategy.risk.max_intraday_loss`: this account-level risk rule is not emulated
- `strategy.risk.max_position_size`: this account-level risk rule is not emulated
- `ta.pivot_point_levels`: not implemented
- `ticker.heikinashi`: synthetic chart-type requests are not available from the market-data provider
- `ticker.inherit`: synthetic chart-type requests are not available from the market-data provider
- `ticker.kagi`: synthetic chart-type requests are not available from the market-data provider
- `ticker.linebreak`: synthetic chart-type requests are not available from the market-data provider
- `ticker.pointfigure`: synthetic chart-type requests are not available from the market-data provider
- `ticker.renko`: synthetic chart-type requests are not available from the market-data provider
- `import`/`export` and `library()`: published Pine libraries are not available.
- `indicator(timeframe=…)` with a non-empty value: use `request.security()`.
- `calc_on_every_tick`, `calc_on_order_fills`, `use_bar_magnifier`: accepted with a warning and not emulated.
