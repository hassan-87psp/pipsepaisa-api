-- Removes only what migration.sql created. Candles, drawings and scripts are not touched.
begin;
select cron.unschedule('psp-chart-alerts-v1');
drop table public.psp_chart_alert_events;
drop table public.psp_chart_alerts;
drop function psp_chart_security.chart_alert_guard();
drop function psp_chart_security.run_chart_alerts();
commit;
