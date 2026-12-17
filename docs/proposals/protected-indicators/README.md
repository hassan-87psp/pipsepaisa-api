# Protected indicators

Status: proposal. No database change has been applied and the server key is not set, so the feature is inactive.

## How it works

1. The owner publishes a saved Pine script. The database keeps a separate published copy, so unfinished edits never reach subscribers.
2. The owner grants an account access, optionally until a date. The account also needs permission to open the chart.
3. The chart asks `POST /api/private-chart` with `mode: "protected-indicator"`. The server checks the sign-in, the chart permission and the grant on every request, before it reads any cache.
4. The server calculates with its own candles from the existing provider. The request cannot supply candles or a script.
5. The answer holds drawings and input settings only. Hidden plots, logs, warnings, alert texts, line numbers and engine messages are left out.

Reading a published script needs two things together: an entitled session and the server key (`PSP_PROTECTED_INDICATOR_KEY`). A subscriber's own token is refused by the database. Only the SHA-256 of the key is stored. No service-role key is used.

## What this does not protect

Displayed results can be observed. Someone can study zones and prices over time and imitate the idea. Protection covers the source and any executable form of it.

The owner's own editor still loads the owner's scripts into the owner's browser; row-level security limits that to the owner account.

## Activation (each step needs the owner's approval)

1. Apply `migration.sql`.
2. Create a random key of at least 43 characters, store its SHA-256 in `psp_chart_security.protected_indicator_server`, and set the key as a sensitive production variable in Vercel.
3. Release the frontend, then the backend.
4. Publish with `psp_protected_indicator_publish_v1(script, title)` and grant with `psp_protected_indicator_access_v1(indicator, email, expires, true)` from the owner's session.

`rollback.sql` removes the added objects. Removing the variable switches the feature off at once. Original scripts are never changed.

## Tests

- `node --test tests/protected-indicators.test.mjs`: accounts, refusals, leaks, cache, revocation, limits, numerical equality.
- `PGHOST=… PGUSER=… node tests/protected-indicators-proposal.mjs`: the SQL on a throwaway local PostgreSQL.
- `node tests/private-protected-indicator-browser.mjs` in the frontend repository: the real shell and chart.
