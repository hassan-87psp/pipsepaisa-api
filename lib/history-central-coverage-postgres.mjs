// Private, read-only coverage for explicitly selected native series. Catalogue claims are excluded.
export const CENTRAL_COVERAGE_SQL=`WITH chosen AS (
 SELECT * FROM psp_history_v2.series WHERE id=ANY($1::bigint[])
), observed AS (
 SELECT c.series_id,min(c.open_time) AS earliest,max(c.open_time) AS latest,count(*) AS stored
 FROM psp_history_v2.candles c JOIN chosen s ON s.id=c.series_id
 WHERE c.is_closed AND NOT c.is_incomplete GROUP BY c.series_id
), acquisition AS (
 SELECT b.series_id,sum(b.downloaded_rows) AS downloaded,sum(b.validated_rows) AS validated,
  sum(b.imported_rows) AS imported_by_jobs,sum(b.duplicate_rows) AS duplicates,
  sum(b.rejected_rows) AS rejected,sum(b.missing_intervals) AS detected_missing,
  sum(b.confirmed_closures) AS closures,max(b.updated_at) AS last_update,
  jsonb_agg(jsonb_build_object('jobId',b.id::text,'start',b.cursor_at,'end',b.target_end,
   'status',b.status,'phase',b.phase,'retryCount',b.attempts,'errorCategory',b.last_code) ORDER BY b.start_at DESC)
   FILTER (WHERE b.cursor_at<b.target_end) AS remaining_ranges,
  jsonb_agg(DISTINCT jsonb_build_object('start',e.verified_start,'end',e.verified_end,
   'evidence',e.availability_evidence)) FILTER (WHERE e.job_id IS NOT NULL) AS verified_availability
 FROM psp_history_v2.backfill_jobs b JOIN chosen s ON s.id=b.series_id
 LEFT JOIN psp_history_v2.backfill_enrollment e ON e.job_id=b.id GROUP BY b.series_id
), unresolved AS (
 SELECT g.series_id,sum(m.missing) FILTER(WHERE g.status<>'recovered') AS missing_expected,
  count(*) FILTER(WHERE g.status IN ('pending','retry','leased')) AS pending_recovery,
  count(*) FILTER(WHERE g.status='recovered') AS completed_recovery,
  count(*) FILTER(WHERE g.status='terminal' AND cardinality(g.expected_opens)>0) AS terminal_recovery,
  count(*) FILTER(WHERE g.classification IN ('scheduled-closure','weekend','holiday')) AS verified_closure_windows,
  max(g.last_attempt) FILTER(WHERE g.status='recovered') AS last_recovery_attempt,
  min(g.next_attempt) FILTER(WHERE g.status IN ('pending','retry')) AS next_recovery_retry
 FROM psp_history_v2.gaps g JOIN chosen s ON s.id=g.series_id
 CROSS JOIN LATERAL (SELECT count(*) AS missing FROM unnest(g.expected_opens) AS t(open_time)
  WHERE NOT EXISTS(SELECT 1 FROM psp_history_v2.candles c WHERE c.series_id=g.series_id
   AND c.open_time=t.open_time AND c.is_closed AND NOT c.is_incomplete)) m
 GROUP BY g.series_id
)
SELECT s.id::text AS series_id,s.instrument,s.timeframe,s.collection_provider AS provider,
 s.upstream_source,s.rights_state AS licensing_status,o.earliest AS earliest_observed,
 o.latest AS latest_observed,coalesce(o.stored,0)::text AS permanently_stored_candles,
 coalesce(a.downloaded,0)::text AS checkpointed_downloaded_candles,
 coalesce(a.validated,0)::text AS validated_candles,
 coalesce(a.imported_by_jobs,0)::text AS imported_by_jobs,
 coalesce(a.duplicates,0)::text AS duplicate_candles,a.rejected::text AS rejected_candles,
 coalesce(a.detected_missing,0)::text AS detected_missing_intervals,
 coalesce(u.missing_expected,0)::text AS outstanding_missing_expected_candles,
 coalesce(a.closures,0)::text AS verified_market_closure_intervals,
 coalesce(a.remaining_ranges,'[]'::jsonb) AS remaining_acquisition_ranges,
 coalesce(a.verified_availability,'[]'::jsonb) AS verified_availability_ranges,
 coalesce(u.pending_recovery,0)::text AS pending_recovery_jobs,
 coalesce(u.completed_recovery,0)::text AS completed_recovery_jobs,
 coalesce(u.terminal_recovery,0)::text AS terminal_recovery_jobs,
 coalesce(u.verified_closure_windows,0)::text AS verified_closure_windows,
 u.last_recovery_attempt,u.next_recovery_retry,a.last_update
FROM chosen s LEFT JOIN observed o ON o.series_id=s.id
LEFT JOIN acquisition a ON a.series_id=s.id LEFT JOIN unresolved u ON u.series_id=s.id
ORDER BY s.instrument,s.timeframe,s.collection_provider,s.id`;

export async function getCentralHistoryCoverage({query,seriesIds}={}){
 if(typeof query!=='function'||!Array.isArray(seriesIds)||seriesIds.length<1||seriesIds.length>50||new Set(seriesIds.map(String)).size!==seriesIds.length||seriesIds.some(id=>!/^[1-9][0-9]{0,18}$/.test(String(id))))throw Error('Explicit bounded coverage series required');
 const result=await query(CENTRAL_COVERAGE_SQL,[seriesIds.map(String)]);
 if(!Array.isArray(result?.rows)||result.rows.length>seriesIds.length)throw Error('Invalid coverage receipt');
 return {series:result.rows,unavailableSeriesIds:seriesIds.map(String).filter(id=>!result.rows.some(row=>row.series_id===id))};
}
