# Background price alerts (proposal, not applied)

Price alerts currently run only while the chart is open. This proposal evaluates them on the server.

- Uses what already exists: the Gold archive in Supabase, `pg_cron`, `pg_net` and the OneSignal push service. No new subscription.
- The archive receives one-minute candles every five minutes, so an alert arrives up to about six minutes after the price was reached.
- Only Gold price alerts: crossing, above and below. Alerts based on drawings, indicators or Pine scripts keep running in the open chart.
- `migration.sql` adds one table with row level security, one trigger, one evaluation function and one schedule. No existing table changes. `rollback.sql` removes exactly these objects.
- `notify-chart-alert.ts` sends the push to the alert's own user through the existing external id.

## Tested

`tests/background-alerts-proposal.mjs` runs the SQL, the access rules, the rollback and the push function on a throwaway local PostgreSQL 16. It refuses any host that is not local.

## Needs the owner's approval

1. Apply `migration.sql` to production.
2. Create a new random secret, stored in the Supabase vault as `psp_chart_alert_hook_secret` and in the function settings as `PSP_CHART_ALERT_HOOK_SECRET`.
3. Deploy the function, then connect the chart's alert dialog to the table (not built until 1 to 3 are approved).
