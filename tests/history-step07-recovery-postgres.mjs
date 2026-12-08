import assert from 'node:assert/strict';
import {spawnSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {runScheduledHistoryTick} from '../scripts/central-history-tick.mjs';
import {createCentralResolutionRepository,readCentralResolution} from '../lib/history-central-resolution-reader.mjs';
import {createPostgresHistoryImportRepository} from '../lib/history-import-postgres-repository.mjs';
import {importHistoricalDataset} from '../lib/history-universal-import.mjs';
import {getCentralHistoryCoverage} from '../lib/history-central-coverage-postgres.mjs';
assert.equal(process.env.PGHOST,'127.0.0.1');assert.equal(process.env.PGDATABASE,'history_fixture');assert.equal(process.env.PGUSER,'postgres');
const args=['-X','-At','-v','ON_ERROR_STOP=1'];
function psql(sql,params=[]){
 const input=sql.replace(/\$(\d+)/g,(_,n)=>{const v=params[Number(n)-1],str=Array.isArray(v)?'{'+v.join(',')+'}':String(v);return v==null?'NULL':"convert_from(decode('"+Buffer.from(str).toString('base64')+"','base64'),'UTF8')";})+';\n';
 const r=spawnSync('psql',args,{input,encoding:'utf8',maxBuffer:8*1024*1024});if(r.status!==0)throw Error(r.stderr);return r.stdout.trim();
}
assert.equal(psql('SELECT current_database()'),'history_fixture');
const query=async(sql,params)=>{const value=psql(sql,params);if(sql.includes(' AS result'))return {rows:[{result:value?JSON.parse(value):null}]};return {rows:value?value.split('\n').map(v=>({row:JSON.parse(v)})):[]};};
const base=Date.UTC(2024,0,1),min=60000,iso=t=>new Date(t).toISOString(),seriesId=Number(psql("INSERT INTO psp_history_v2.series(collection_provider,upstream_source,instrument,source_symbol,timeframe,price_basis,source_timezone,volume_type,calendar_id,origin,rights_state,rights_evidence_ref) VALUES('step07-fixture','fixture-source','XAUUSD','GOLD','M1','bid','UTC','tick','fixture-calendar','native','approved','fixture-only') RETURNING id").split('\n')[0]);
const a={seriesId,provider:'step07-fixture',upstreamSource:'fixture-source',instrument:'XAUUSD',sourceSymbol:'GOLD',timeframe:'M1',priceBasis:'bid',volumeType:'tick',sourceTimezone:'UTC',calendarId:'fixture-calendar',rightsEvidence:'fixture-only',availabilityEvidence:'fixture-availability'};
const registry=[{providerId:a.provider,instrument:a.instrument,sourceSymbol:a.sourceSymbol,nativeTimeframe:a.timeframe,claimedEarliestDate:null,observedEarliestDate:iso(base),observedLatestDate:iso(base+9*min),observedRows:10,upstreamSource:a.upstreamSource,priceBasis:a.priceBasis,volumeType:a.volumeType,sourceTimezone:a.sourceTimezone,calendarId:a.calendarId,rightsStatus:'approved',rightsEvidenceRef:a.rightsEvidence,availabilityEvidenceRef:a.availabilityEvidence,verifiedAt:'2026-12-08',activationStatus:'enabled',collectionLimits:{maxBarsPerRequest:1000,requestsPerMinute:60,bulkDownload:'no',authentication:'none',updateFrequency:'fixture'}}];
const row=t=>({symbol:'GOLD',timeframe:'M1',openTime:iso(t).replace('.000Z','Z'),open:100,high:103,low:99,close:102,volume:2});
const writer=createPostgresHistoryImportRepository({query}),reader=createCentralResolutionRepository({query});
const receipt=await importHistoricalDataset({owner:'fixture-owner',manifest:{...a,inputTimezone:'UTC',revision:'fixture'},repo:writer,authorize:()=>true,filename:'fixture.json',input:Buffer.from(JSON.stringify([5,7,9].map(i=>row(base+i*min))))});
assert.equal(receipt.inserted_rows,3);
const calendar={id:a.calendarId,expectedOpens:async({start,end})=>({calendarId:a.calendarId,evidence:'fixture-session-v1',opens:start===base?[]:Array.from({length:(end-start)/min},(_,i)=>start+i*min)}),bucketFor(t){const start=Math.floor(t/(5*min))*5*min;return {start,end:start+5*min,expectedOpenTimes:Array.from({length:5},(_,i)=>start+i*min)};}};
const options={repo:reader,authorize:()=>true,calendars:{[a.calendarId]:calendar},seriesId,target:'M5',start:base+5*min,end:base+10*min};
assert.equal((await readCentralResolution(options)).bars.length,0);
const received=[];const provider={readPage:async()=>{throw Error('Unexpected backfill');},readRange:async({series,expectedOpens})=>{
 received.push([...expectedOpens]);const t=expectedOpens[0];
 return {outcome:'returned',candles:[{collectionProvider:series.collectionProvider,upstreamSource:series.upstreamSource,instrument:series.instrument,sourceSymbol:series.sourceSymbol,timeframe:series.timeframe,priceBasis:series.priceBasis,volumeType:series.volumeType,calendarId:series.calendarId,sourceTimezone:series.sourceTimezone,openTime:t,endTime:t+min,open:100,high:103,low:99,close:102,volume:2,closed:true,incomplete:false,revision:'fixture'}]};
}};
const config={owner:'fixture-owner',restoreEvidence:'fixture-only',approvedSeries:[a],maxPages:1,maxRecoveryPages:1,gapScans:[{seriesId,from:base,to:base+10*min,maxSlots:5}]};
let closes=0;
const run=()=>runScheduledHistoryTick({enabled:true,config,registry,connect:async()=>({query,providers:{[a.provider]:provider},calendars:{[a.calendarId]:calendar},close:async()=>{closes++;}})});
const first=await run();assert.equal(first.scanCounts.scanned,1);assert.equal(first.recoveryCounts.partial,1);assert.deepEqual(received[0],[base+6*min,base+8*min]);
assert.equal(psql("SELECT status||':'||covered_count FROM psp_history_v2.gaps WHERE series_id=$1::bigint",[seriesId]),'retry:4');
psql("UPDATE psp_history_v2.gaps SET next_attempt=clock_timestamp() WHERE series_id=$1::bigint AND status='retry'",[seriesId]);
const second=await run();assert.equal(second.scanCounts.scanned,1);assert.equal(second.recoveryCounts.committed,1);assert.deepEqual(received[1],[base+8*min]);
assert.equal(psql("SELECT count(*) FROM psp_history_v2.gaps WHERE series_id=$1::bigint AND status='recovered' AND covered_count=5",[seriesId]),'1');
assert.equal(psql("SELECT count(*) FROM psp_history_v2.gaps WHERE series_id=$1::bigint AND classification='scheduled-closure' AND cardinality(expected_opens)=0",[seriesId]),'1');
const third=await run();assert.equal(third.scanCounts.complete,1);assert.equal(third.recoveryCounts.idle,1);assert.equal(received.length,2);assert.equal(closes,3);
const report=await getCentralHistoryCoverage({seriesIds:[seriesId],query:async(sql,params)=>({rows:psql('SELECT row_to_json(report) FROM ('+sql+') report',params).split('\n').filter(Boolean).map(JSON.parse)})});
assert.equal(report.series[0].completed_recovery_jobs,'1');assert.equal(report.series[0].verified_closure_windows,'1');assert.equal(report.series[0].outstanding_missing_expected_candles,'0');
const derived=await readCentralResolution(options);assert.equal(derived.bars.length,1);assert.equal(derived.bars[0].volume,10);assert.equal(derived.bars[0].close,102);
assert.equal(psql('SELECT count(*) FROM psp_history_v2.candles WHERE series_id=$1::bigint',[seriesId]),'5');
// Independent psql processes race for different queues on the same approved series.
psql("INSERT INTO psp_history_v2.backfill_jobs(series_id,revision,start_at,cursor_at,target_end,page_slots,enabled) VALUES($1::bigint,'fixture','2024-01-02 UTC','2024-01-02 UTC','2024-01-02 00:01 UTC',1,true)",[seriesId]);
psql("INSERT INTO psp_history_v2.gaps(series_id,gap_start,gap_end,expected_opens,classification,calendar_evidence) VALUES($1::bigint,'2024-01-02 UTC','2024-01-02 00:01 UTC',ARRAY['2024-01-02 UTC']::timestamptz[],'confirmed','fixture-session-v1')",[seriesId]);
const exec=promisify(execFile);
const cmd=sql=>exec('psql',[...args,'-c',sql]).then(r=>r.stdout.trim());
// Holding the shared lock in this same transaction must not bypass it in
// another connection. Repeat races with independent transactions, not promises
// sharing one PostgreSQL session.
const [b,g]=await Promise.all([cmd('SELECT psp_history_v2.claim_backfill(clock_timestamp(),gen_random_uuid())'),cmd('SELECT psp_history_v2.claim_central_recovery(clock_timestamp(),gen_random_uuid(),ARRAY['+seriesId+']::bigint[])')]);
assert.equal(Number(!!b)+Number(!!g),1,'backfill and recovery must not overlap');
assert.equal(await cmd('SELECT psp_history_v2.claim_backfill(clock_timestamp(),gen_random_uuid())'),'');
assert.equal(await cmd('SELECT psp_history_v2.claim_central_recovery(clock_timestamp(),gen_random_uuid(),ARRAY['+seriesId+']::bigint[])'),'');
assert.equal(psql("SELECT count(*) FROM (SELECT series_id FROM psp_history_v2.backfill_jobs WHERE status='leased' AND lease_until>clock_timestamp() UNION ALL SELECT series_id FROM psp_history_v2.gaps WHERE status='leased' AND lease_until>clock_timestamp()) l WHERE series_id=$1::bigint",[seriesId]),'1');
// Exercise the repeatable-read rejection explicitly.
const isolation=await exec('psql',[...args,'-c','BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT psp_history_v2.claim_backfill(clock_timestamp(),gen_random_uuid())']).then(()=>false,e=>/require read committed/.test(e.stderr));assert.equal(isolation,true);
// Independent processes cannot both reserve the same provider slot.
psql("UPDATE psp_history_v2.provider_request_gate SET last_started_at=clock_timestamp()-interval '2 minutes' WHERE provider_id='step07-fixture'");
const reservations=await Promise.all([cmd("SELECT psp_history_v2.reserve_provider_request('step07-fixture',60000)"),cmd("SELECT psp_history_v2.reserve_provider_request('step07-fixture',60000)")]);
assert.equal(reservations.filter(v=>v==='0').length,1);assert.ok(reservations.some(v=>Number(v)>0));
// Persisted provider cooldown is visible in independent connections.
assert.equal(await cmd("SELECT psp_history_v2.defer_provider_request('step07-fixture',120000)"),'t');
assert.equal(await cmd("SELECT psp_history_v2.reserve_provider_request('step07-fixture',1000)"),'60000');
assert.equal(psql("SELECT has_function_privilege('anon','psp_history_v2.scan_central_gap(bigint,timestamptz,timestamptz,timestamptz,jsonb,text,text)','EXECUTE')"),'f');
console.log('STEP07_ACTUAL_POSTGRES_RECOVERY_PASS',JSON.stringify({fixtureOnly:true,scannedWindows:2,verifiedFixtureClosureWindows:1,missing:2,recovered:2,derivedRecalculated:true,restart:true,independentProcessExclusion:true,persistentCooldown:true}));
