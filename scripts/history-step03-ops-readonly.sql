-- Trusted administrator session only, after Step 03 activation. No candle payloads.
-- External Supabase metrics must supply disk allocation, backup health and slow queries.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SELECT current_database() AS database_name, clock_timestamp() AS captured_at,
       pg_database_size(current_database()) AS database_bytes,
       current_setting('max_connections')::integer AS max_connections,
       (SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()) AS used_connections;
SELECT n.nspname AS schema_name,c.relname AS relation_name,
       pg_relation_size(c.oid) AS table_bytes,
       pg_indexes_size(c.oid) AS index_bytes,
       pg_total_relation_size(c.oid) AS total_bytes,
       c.relrowsecurity AS rls_enabled,
       greatest(c.reltuples,0)::bigint AS estimated_rows
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname IN ('psp_history_v2','psp_gold_archive','psp_market_archive')
  AND c.relkind IN ('r','p')
ORDER BY n.nspname,c.relname;
SELECT state,count(*) AS jobs FROM psp_history_v2.import_jobs GROUP BY state ORDER BY state;
SELECT count(*) AS stale_staging_jobs FROM psp_history_v2.import_jobs
WHERE state='staging' AND created_at<clock_timestamp()-interval '30 minutes';
SELECT count(*) AS staging_rows FROM psp_history_v2.import_stage;
SELECT status,enabled,count(*) AS jobs FROM psp_history_v2.backfill_jobs GROUP BY status,enabled ORDER BY status,enabled;
SELECT status,count(*) AS gaps FROM psp_history_v2.gaps GROUP BY status ORDER BY status;
SELECT provider_id,last_started_at,min_interval_ms,cooldown_until FROM psp_history_v2.provider_request_gate ORDER BY provider_id;
SELECT datname,deadlocks,temp_files,temp_bytes FROM pg_stat_database WHERE datname=current_database();
COMMIT;
