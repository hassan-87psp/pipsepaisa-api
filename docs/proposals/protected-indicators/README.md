# Premium indicators

Status: proposal. No database change has been applied and the server key is not set, so the feature is inactive: the admin menu entry stays hidden and the chart shows no library tabs.

## Administrator

`Indicator Management` in the admin dashboard (`admin-premium-indicators-v1.js` in the frontend repository) uses one database function, `psp_indicator_admin_v1`, which checks the administrator's live session on every call and never returns a script.

- Publish a private script, or upload a Pine file. Both create a protected copy that starts disabled and locked.
- Change name, description and category, add versions, return to an earlier version.
- Access modes: open, approval required, disabled. Lock and unlock switch between the first two. Before an indicator is switched on, or a new version goes into use, the server compiles it.
- Approve or reject requests, grant by email, set an expiry date, revoke, and read the history.
- New requests: the dashboard bell, an `Indicator Requests Pending` tile and the menu entry show the number of unread requests. `/admin/#indicator-requests` opens the pending list directly. Every request leaves one notice, so a repeated click or a second page cannot notify twice. `notifications` is not used, because every user can read it.
- A phone push for administrators goes through the alert function (`notify-chart-alert`) and starts only when that function and its secret exist. A request never waits for it and never fails because of it.
- Chart access is a separate control. It reuses the existing guest table and gate; rows given by an administrator do not need a broker trial. It opens the chart page only.

## User

The Indicators window of the chart has four tabs: Built-in, My Scripts, PipSePaisa Premium, Approved. A locked indicator shows its name, description, a lock and `Request Access`. One row per account and indicator makes a second request impossible. A refusal or revocation is final until an administrator changes it; expired access can be requested again.

Inputs, Style and Visibility are saved per account in the database and return with the next visit on any device. Style and visibility change the display only, never the calculated values.

## Drawings and settings of chart users

- Everyone with chart access stores drawings in `psp_private_chart_drawings` and settings in `psp_chart_workspaces` (one row per account). Row level security checks the account and the live chart permission on every read and write, so revoked access also stops restoring.
- Each drawing tool keeps its own last choice: colour, width, line style, opacity, fill, text format, Fibonacci levels and price labels. Existing drawings do not change.
- Until the migration is applied, settings stay in the browser as today.

## Source protection

1. The database keeps published copies separate from the owner's private scripts.
2. `POST /api/private-chart` with `mode: "protected-indicator"` checks the sign-in, the chart permission and the indicator permission on every request, before any cached result is read.
3. The server calculates with its own candles. A request cannot supply candles or a script.
4. The answer holds drawings and input settings only. Hidden plots, logs, warnings, alert texts, line numbers and engine messages are left out.

Reading a published script needs an entitled session and the server key (`PSP_PROTECTED_INDICATOR_KEY`) together. A user's own token is refused by the database. Only the SHA-256 of the key is stored. No service-role key is used.

Displayed results can be observed, so someone can imitate an idea from its zones. Protection covers the source and any executable form of it.

## Activation (each step needs the owner's approval; the complete order is in `../RELEASE.md`)

1. Apply `migration.sql`.
2. Create a random key of at least 43 characters, store its SHA-256 in `psp_chart_security.protected_indicator_server`, and set the key as a sensitive production variable in Vercel.
3. Release the frontend, then the backend.
4. In the admin dashboard: prepare P+ Matrix for publishing, enable it, then give people chart access and indicator access.

`rollback.sql` removes the added objects, removes chart access given by an administrator, deletes `psp_chart_workspaces`, and restores the guest gate and the owner-only drawing policy. Drawings already saved by members stay in the table but cannot be opened; the settings copy in each browser stays. Removing the variable stops calculation at once. Original scripts are never changed.

## Tests

- `node --test tests/protected-indicators.test.mjs`: accounts, refusals, leaks, cache, limits, numerical equality.
- `PGHOST=… PGUSER=… node tests/protected-indicators-proposal.mjs`: migration, member storage, request notices, rules and rollback on a throwaway local PostgreSQL.
- Frontend repository: `private-protected-indicator-browser.mjs` (user workflow in the real chart) `premium-indicator-admin-browser.mjs` (admin page on the real migration) and `private-drawing-memory-browser.mjs` (tool settings and member separation).
