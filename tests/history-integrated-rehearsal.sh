#!/usr/bin/env bash
set -euo pipefail
[[ "${PGHOST:-}" == "127.0.0.1" && "${PGDATABASE:-}" == "history_fixture" && "${PGUSER:-}" == "postgres" ]] || exit 1
[[ -n "${PG_CONTAINER:-}" && "$(docker inspect --format '{{.Config.Image}}' "$PG_CONTAINER")" == 'postgres:17.6' ]] || exit 1
psql -X -v ON_ERROR_STOP=1 -f tests/history-integrated-bootstrap.sql
node scripts/history-step03-preflight.mjs --verify
mapfile -t paths < <(node scripts/history-step03-preflight.mjs --files)
files=()
for path in "${paths[@]}"; do name="${path#supabase/}"; files+=("${name%.sql}"); done
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
if [[ "${GOLD_CAPACITY_FIXTURE:-}" == 1 ]]; then
  node scripts/history-gold-capacity-candidates.mjs "$work/capacity"
fi
apply() {
  local name="$1" file="supabase/$1.sql" sha previous
  if [[ "${GOLD_CAPACITY_FIXTURE:-}" == 1 && -f "$work/capacity/$name.sql" ]]; then file="$work/capacity/$name.sql"; fi
  sha=$(sha256sum "$file" | cut -d' ' -f1)
  previous=$(psql -X -Atc "SELECT sha256 FROM psp_history_deploy.applied WHERE name='$name'")
  if [[ -n "$previous" ]]; then [[ "$previous" == "$sha" ]] || return 1; echo "MIGRATION_ALREADY_APPLIED $name"; return; fi
  # Every checked-in migration has a single outer transaction; add ledger record to that transaction.
  [[ $(grep -c '^BEGIN;$' "$file") == 1 && $(grep -c '^COMMIT;$' "$file") == 1 ]] || return 1
  sed '/^BEGIN;$/d;/^COMMIT;$/d' "$file" > "$work/$name.sql"
  { printf 'BEGIN;\n'; cat "$work/$name.sql"; printf "\nINSERT INTO psp_history_deploy.applied(name,sha256) VALUES('%s','%s');\nCOMMIT;\n" "$name" "$sha"; } | psql -X -v ON_ERROR_STOP=1
}
for f in "${files[@]}"; do apply "$f"; done
for f in "${files[@]}"; do apply "$f"; done
if [[ "${GOLD_CAPACITY_FIXTURE:-}" == 1 ]]; then
  psql -X -v ON_ERROR_STOP=1 -c "SELECT fixture.assert(psp_collector_control.has_room(3999999999) AND NOT psp_collector_control.has_room(4000000000),'new byte capacity boundary'); SELECT fixture.assert(position('10000000' in pg_get_functiondef('psp_history_v2.finish_import(bigint)'::regprocedure))>0,'import row capacity mismatch');"
fi
psql -X -v ON_ERROR_STOP=1 -c "SELECT fixture.assert((SELECT count(*) FROM psp_history_v2.candles)=0,'migration fabricated candles');"
psql -X -v ON_ERROR_STOP=1 -f tests/history-integrated-verify.sql
psql -X -v ON_ERROR_STOP=1 -f tests/history-import-state.sql
psql -X -v ON_ERROR_STOP=1 -f scripts/history-step03-ops-readonly.sql
# Confirm actual collector entrypoints still execute and queue fixture-only requests.
psql -X -v ON_ERROR_STOP=1 -c "SELECT psp_gold_archive.collect_tick(),psp_market_archive.collect_tick(); SELECT fixture.assert((SELECT count(*) FROM net.fixture_requests)=2,'collector continuity failed');"
# Two independent PostgreSQL sessions contend through actual runtime entrypoints.
# This fixture has no network access and only the existing synthetic committed imports.
lock_held() {
  local i
  for i in {1..40}; do
    if [[ "$(psql -X -Atc 'SELECT NOT pg_try_advisory_lock(77120261207::bigint)')" == t ]]; then return; fi
    sleep 0.1
  done
  return 1
}
psql -X -v ON_ERROR_STOP=1 -c "BEGIN; SELECT psp_history_v2.finish_import((SELECT min(j.id) FROM psp_history_v2.import_jobs j JOIN psp_history_v2.series s ON s.id=j.series_id WHERE j.state='committed' AND s.rights_state='approved')); SELECT pg_sleep(8); ROLLBACK;" > "$work/central-lock.log" &
holder=$!
lock_held
psql -X -v ON_ERROR_STOP=1 -c "SELECT fixture.assert(psp_gold_archive.collect_tick()->>'status'='busy' AND psp_market_archive.collect_tick()->>'status'='busy' AND psp_market_archive.ingest_response(0,'EURUSD','1m')->>'status'='busy','legacy collector bypassed central lock');"
wait "$holder"
psql -X -v ON_ERROR_STOP=1 -c "BEGIN; SELECT psp_gold_archive.collect_tick(); SELECT pg_sleep(8); ROLLBACK;" > "$work/legacy-lock.log" &
holder=$!
lock_held
psql -X -v ON_ERROR_STOP=1 <<'SQL'
DO $lock_test$
DECLARE blocked_finish boolean:=false; blocked_append boolean:=false; j bigint;
BEGIN
 SELECT min(i.id) INTO j FROM psp_history_v2.import_jobs i JOIN psp_history_v2.series s ON s.id=i.series_id WHERE i.state='committed' AND s.rights_state='approved';
 PERFORM fixture.assert(j IS NOT NULL,'approved import fixture unavailable');
 BEGIN PERFORM psp_history_v2.finish_import(j); EXCEPTION WHEN lock_not_available THEN blocked_finish:=true; END;
 BEGIN PERFORM psp_history_v2.append_import(j,0,'[]'::jsonb); EXCEPTION WHEN lock_not_available THEN blocked_append:=true; END;
 PERFORM fixture.assert(blocked_finish AND blocked_append,'central importer bypassed collector lock');
END;
$lock_test$;
SQL
wait "$holder"
echo 'SHARED_TWO_SESSION_ADMISSION_LOCK_PASS'
# A failing additive transaction cannot leave an object or deployment ledger record.
if psql -X -v ON_ERROR_STOP=1 -c "BEGIN; CREATE TABLE psp_history_deploy.rollback_probe(x int); INSERT INTO psp_history_deploy.applied VALUES('rollback-probe',repeat('0',64),now()); SELECT 1/0; COMMIT;"; then exit 1; fi
psql -X -v ON_ERROR_STOP=1 -c "SELECT fixture.assert(to_regclass('psp_history_deploy.rollback_probe') IS NULL AND NOT EXISTS(SELECT 1 FROM psp_history_deploy.applied WHERE name='rollback-probe'),'migration rollback failed');"
docker exec "$PG_CONTAINER" pg_dump -U postgres -d history_fixture --format=custom > "$work/fixture.dump"
echo "ISOLATED_BACKUP_BYTES=$(stat -c %s "$work/fixture.dump")"
sha256sum "$work/fixture.dump"
docker exec "$PG_CONTAINER" createdb -U postgres history_restore_fixture
docker exec -i "$PG_CONTAINER" pg_restore -U postgres --exit-on-error --dbname=history_restore_fixture < "$work/fixture.dump"
psql -X -d history_restore_fixture -v ON_ERROR_STOP=1 -f tests/history-integrated-verify.sql
psql -X -d history_restore_fixture -v ON_ERROR_STOP=1 -c "SELECT fixture.assert((SELECT count(*) FROM psp_history_v2.candles)=3 AND (SELECT count(*) FROM psp_history_v2.import_jobs WHERE state='committed')=2 AND (SELECT count(*) FROM psp_history_v2.import_stage)=0,'restored import reconciliation');"
echo 'INTEGRATED_MIGRATION_AND_ISOLATED_RESTORE_PASS'
