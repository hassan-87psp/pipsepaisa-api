// Real PostgreSQL million-observation paging fixture. No market data or production credentials.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import os from 'node:os';
import {createCentralResolutionRepository} from '../lib/history-central-resolution-reader.mjs';
import {createCentralChartHistory} from '../lib/history-central-chart-service.mjs';
import access from '../lib/private-chart-access.cjs';
assert.equal(process.env.PGHOST,'127.0.0.1');assert.equal(process.env.PGDATABASE,'history_fixture');assert.equal(process.env.PGUSER,'postgres');
function psql(sql,params=[]){
 const input=sql.replace(/\$(\d+)/g,(_,n)=>"convert_from(decode('"+Buffer.from(String(params[Number(n)-1]),'utf8').toString('base64')+"','base64'),'UTF8')")+';\n';
 const r=spawnSync('psql',['-X','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',maxBuffer:96*1024*1024});if(r.status!==0)throw Error(r.stderr);return r.stdout.trim();
}
assert.equal(psql('SELECT current_database()'),'history_fixture');
const base=Date.UTC(2000,0,1),min=60000,count=1000000,end=base+count*min,asOf=Date.UTC(2025,0,1),iso=t=>new Date(t).toISOString();
const id=Number(psql("INSERT INTO psp_history_v2.series(collection_provider,upstream_source,instrument,source_symbol,timeframe,price_basis,source_timezone,volume_type,calendar_id,origin,rights_state,rights_evidence_ref) VALUES('million-fixture','fixture-source','XAUUSD','GOLD','M1','bid','UTC','tick','fixture-calendar','native','approved','fixture-only') RETURNING id").split('\n')[0]);assert.ok(Number.isSafeInteger(id)&&id>0);
const loaded=performance.now();
psql("INSERT INTO psp_history_v2.candles(series_id,open_time,end_time,open_price,high_price,low_price,close_price,volume,is_closed,is_incomplete,source_revision) SELECT "+id+",t,t+interval '1 minute',100+(i%41)::numeric/10,103+(i%41)::numeric/10,99+(i%41)::numeric/10,102+(i%41)::numeric/10,2,true,false,'fixture-only' FROM generate_series(0,999999) i CROSS JOIN LATERAL (SELECT '2000-01-01 UTC'::timestamptz+i*interval '1 minute' AS t) x");
const loadMs=performance.now()-loaded;psql('ANALYZE psp_history_v2.candles');assert.equal(psql('SELECT count(*) FROM psp_history_v2.candles WHERE series_id='+id),String(count));
const a={seriesId:id,provider:'million-fixture',upstreamSource:'fixture-source',instrument:'XAUUSD',sourceSymbol:'GOLD',timeframe:'M1',priceBasis:'bid',volumeType:'tick',sourceTimezone:'UTC',calendarId:'fixture-calendar',rightsEvidence:'fixture-only',availabilityEvidence:'fixture-availability'};
const registry=[{providerId:a.provider,instrument:a.instrument,sourceSymbol:a.sourceSymbol,nativeTimeframe:a.timeframe,claimedEarliestDate:null,observedEarliestDate:iso(base),observedLatestDate:iso(end-min),observedRows:count,upstreamSource:a.upstreamSource,priceBasis:a.priceBasis,volumeType:a.volumeType,sourceTimezone:a.sourceTimezone,calendarId:a.calendarId,rightsStatus:'approved',rightsEvidenceRef:a.rightsEvidence,availabilityEvidenceRef:a.availabilityEvidence,verifiedAt:'2026-12-08',activationStatus:'enabled',collectionLimits:{maxBarsPerRequest:1000,requestsPerMinute:60,bulkDownload:'no',authentication:'none',updateFrequency:'fixture'}}];
const measured=[];const query=async(sql,params)=>{const started=performance.now(),out=psql(sql,params),rows=out?out.split('\n').map(row=>({row:JSON.parse(row)})):[];if(sql.includes('ORDER BY c.open_time'))measured.push({ms:performance.now()-started,limit:params[3],rows:rows.length,sql,params});return {rows};};
const repo=createCentralResolutionRepository({query}),calendar={id:a.calendarId,bucketFor(t){const start=Math.floor(t/(5*min))*5*min;return {start,end:start+5*min,expectedOpenTimes:Array.from({length:5},(_,i)=>start+i*min)};}};
const service=createCentralChartHistory({repo,approvals:[a],registry,calendars:{[a.calendarId]:calendar},clock:()=>asOf,derivedSourceRows:6000});
const handler=access.createHandler({authorize:async h=>h==='Bearer fixture.owner.token',centralHistory:service});
const fetchPage=async(q,token='Bearer fixture.owner.token')=>{const res={statusCode:0,body:null,setHeader(){},status(n){this.statusCode=n;return this;},json(b){this.body=b;return this;},end(){return this;}};await handler({method:'POST',headers:{origin:'https://www.pipsepaisa.com',authorization:token},body:{mode:'central-history',query:q}},res);return res;};
const q={symbol:'XAUUSD',target:'M1',start:base,end,limit:1000,direction:'backward'};
const recent=await fetchPage(q);assert.equal(recent.statusCode,200);assert.equal(recent.body.bars.length,1000);assert.equal(recent.body.bars[0].openTime,end-1000*min);assert.equal(recent.body.bars.at(-1).endTime,end);
const older=await fetchPage({...q,cursor:recent.body.previousCursor});assert.equal(older.body.bars.at(-1).endTime,recent.body.bars[0].openTime);
const roundtrip=await fetchPage({...q,direction:'forward',cursor:older.body.nextCursor});assert.deepEqual(roundtrip.body.bars,recent.body.bars);
for(const offset of [0,100000,250000,500000,750000,998000]){
 const direct=await fetchPage({...q,start:base+offset*min,direction:'forward'});assert.equal(direct.statusCode,200);assert.equal(direct.body.bars[0].openTime,base+offset*min);assert.equal(direct.body.bars.length,1000);assert.equal(direct.body.bars.at(-1).openTime,base+(offset+999)*min);
}
assert.ok(measured.every(r=>r.limit===1001&&r.rows<=1001));
const plans=[];
for(const r of [measured[0],measured.at(-1)]){
 const sql=r.sql.replace('SELECT to_jsonb(c) AS row','SELECT c.open_time');const plan=JSON.parse(psql('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) '+sql,r.params))[0];
 function inspect(node){if(node['Relation Name']==='candles')assert.match(node['Node Type'],/Index/);for(const child of node.Plans??[])inspect(child);}
 inspect(plan.Plan);assert.ok(plan.Plan['Actual Rows']<=1001);plans.push({executionMs:plan['Execution Time'],sharedHitBlocks:plan.Plan['Shared Hit Blocks'],sharedReadBlocks:plan.Plan['Shared Read Blocks']});
}
const nativeTimings=measured.map(r=>r.ms).sort((a,b)=>a-b);measured.length=0;
const d=await fetchPage({...q,target:'M5'});assert.equal(d.statusCode,200);assert.equal(d.body.bars.length,1000);assert.equal(d.body.bars.at(-1).endTime,end);assert.ok(d.body.bars.every(b=>b.sourceCount===5&&b.volume===10&&b.closed));assert.ok(measured.every(r=>r.limit===6001&&r.rows<=6001));
const d2=await fetchPage({...q,target:'M5',cursor:d.body.previousCursor});assert.equal(d2.body.bars.at(-1).endTime,d.body.bars[0].openTime);
assert.equal((await fetchPage(q,'Bearer fixture.other.token')).statusCode,403);
assert.equal((await fetchPage({...q,cursor:{...recent.body.previousCursor,seriesId:id+1}})).statusCode,400);
assert.equal(psql('SELECT count(*) FROM psp_history_v2.candles WHERE series_id='+id),String(count));
const size=Number(psql("SELECT pg_total_relation_size('psp_history_v2.candles')"));
console.log('STEP11_MILLION_POSTGRES_PASS',JSON.stringify({fixtureOnly:true,rows:count,loadMs,relationBytes:size,nativePageLimit:1001,nativePageMedianMs:nativeTimings[Math.floor(nativeTimings.length/2)],nativePageMaxMs:nativeTimings.at(-1),indexedPlans:plans,derivedPageLimit:6001,derivedPageMaxMs:Math.max(...measured.map(r=>r.ms)),backwardForwardRoundtrip:true,directDeepSeek:true,ownerGate:true,cpu:os.cpus()[0]?.model}));
