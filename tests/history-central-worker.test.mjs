import test from 'node:test';
import assert from 'node:assert/strict';
import {runCentralHistoryWorker,runCentralHistoryWorkerPool,createProviderRequestGate,providerRetryDelay} from '../lib/history-central-worker.mjs';
import {createCentralBackfillQueue} from '../lib/history-central-queue-postgres.mjs';
const start=Date.UTC(2024,0,2),end=start+120000,now=end+60000,token='00000000-0000-4000-8000-000000000001';
const m={seriesId:1,provider:'fixture',upstreamSource:'source',instrument:'XAUUSD',sourceSymbol:'GOLD',timeframe:'M1',priceBasis:'bid',volumeType:'none',calendarId:'calendar',inputTimezone:'UTC',revision:'v1'};
const s={rights_state:'approved',rights_evidence_ref:'fixture',origin:'native',source_timezone:'UTC',collection_provider:m.provider,upstream_source:m.upstreamSource,instrument:m.instrument,source_symbol:m.sourceSymbol,timeframe:m.timeframe,price_basis:m.priceBasis,volume_type:m.volumeType,calendar_id:m.calendarId};
const bar=t=>({symbol:'GOLD',timeframe:'M1',openTime:new Date(t).toISOString().replace('.000Z','Z'),open:100,high:101,low:99,close:100,volume:null,isOpen:false});
function fixture({opens=[start,start+60000],bars=[bar(start),bar(start+60000)],bad=false,settleFails=false}={}){
 let claimed=false,settled=[],job=null,requests=0,gaps=0;const phases=[];
 const queue={async claim(){if(claimed)return null;claimed=true;return {id:'1',leaseToken:token,leaseUntil:now+60000,manifest:m,start,targetEnd:end,pageSlots:2};},async phase(d){phases.push(d.phase);},async settle(d){settled.push(d);if(settleFails)throw Error('ambiguous');}};
 const repo={series:async()=>s,async start(id,sha,count){job={id:1,series_id:id,dataset_sha256:sha,expected_rows:count,processed_rows:0,state:'staging'};return {...job};},async append(id,offset,rows){job.processed_rows+=rows.length;return {...job};},async finish(){job.state='committed';return {...job};}};
 const query=async(sql)=>{if(sql.startsWith('INSERT')){gaps++;return {rows:[]};}return {rows:[{id:7,classification:'confirmed',calendar_evidence:'fixture-v1',expected_opens:opens.map(t=>new Date(t))}]};};
 const args={queue,repo,query,owner:'server',authorize:async()=>true,providers:{fixture:{async readPage(){requests++;if(bad)throw Error('network');return {provider:m.provider,upstreamSource:m.upstreamSource,symbol:m.sourceSymbol,timeframe:m.timeframe,priceBasis:m.priceBasis,inputTimezone:'UTC',bars};}}},calendars:{calendar:{async expectedOpens(){return {calendarId:'calendar',evidence:'fixture-v1',opens};}}},clock:()=>now,token:()=>token};
 return {args,settled,phases,requests:()=>requests,gaps:()=>gaps};
}
test('worker persists phases and advances only after actual commit',async()=>{const f=fixture();assert.equal((await runCentralHistoryWorker(f.args))[0].state,'advance');assert.deepEqual(f.phases,['validating','ready-for-import','importing']);assert.equal(f.settled[0].jobId,1);assert.equal(f.settled[0].nextStart,end);});
test('verified sparse window queues stable gap and retains import receipt',async()=>{const f=fixture({bars:[bar(start)]});assert.equal((await runCentralHistoryWorker(f.args))[0].state,'gap');assert.equal(f.gaps(),1);assert.equal(f.settled[0].gapId,'7');assert.equal(f.settled[0].returned,1);assert.equal(f.settled[0].jobId,1);assert.equal(f.settled[0].nextStart,undefined);});
test('verified closure advances without import; transport error retries',async()=>{const f=fixture({opens:[],bars:[]});await runCentralHistoryWorker(f.args);assert.equal(f.settled[0].jobId,null);assert.equal(f.settled[0].nextStart,end);const g=fixture({bad:true});assert.equal((await runCentralHistoryWorker(g.args))[0].state,'retry');});
test('unknown settlement never writes twice',async()=>{const f=fixture({settleFails:true});assert.equal((await runCentralHistoryWorker(f.args))[0].state,'settlement-unknown');assert.equal(f.settled.length,1);});
test('SQL adapter uses bounded parameterized lease identity',async()=>{let calls=[];const queue=createCentralBackfillQueue({query:async(sql,args)=>{calls.push({sql,args});return {rows:[{result:null}]};}});await queue.claim({token,now});await queue.phase({id:'1',leaseToken:token,now,phase:'validating'});await queue.settle({id:'1',leaseToken:token,now,state:'gap',gapId:'7',returned:0});assert.equal(calls[2].args[5],'7');assert.match(calls[2].sql,/\$6::bigint/);assert.match(calls[1].sql,/mark_backfill_phase/);await assert.rejects(async()=>queue.claim({token:'bad',now}));await assert.rejects(async()=>queue.settle({id:'1',leaseToken:token,now,state:'gap',gapId:'7',returned:1001}),/count/);assert.equal(calls.length,3);});
test('bounded pool claims independent jobs concurrently without changing lease ownership',async()=>{
 let active=0,peak=0,claims=0;
 const queue={claim:async()=>{claims++;active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,5));active--;return null;},settle:async()=>{throw Error('No lease');}};
 const result=await runCentralHistoryWorkerPool({concurrency:3,maxPages:3,queue,repo:{series:async()=>null},query:async()=>{},owner:'server',authorize:async()=>false,providers:{},calendars:{}});
 assert.deepEqual(result,[]);assert.equal(claims,3);assert.equal(peak,3);
 await assert.rejects(runCentralHistoryWorkerPool({concurrency:5,maxPages:3}),/Bounded/);
});
test('provider gate serializes requests, respects spacing and rejects cancellation',async()=>{
 let now=1000,active=0,peak=0,calls=0;const waits=[];
 const providers=createProviderRequestGate({fixture:{readPage:async()=>{active++;peak=Math.max(peak,active);calls++;await Promise.resolve();active--;return calls;}}},{fixture:250},{clock:()=>now,wait:async(ms)=>{waits.push(ms);now+=ms;}});
 await Promise.all([providers.fixture.readPage({}),providers.fixture.readPage({}),providers.fixture.readPage({})]);
 assert.equal(peak,1);assert.equal(calls,3);assert.deepEqual(waits,[250,250]);
 await assert.rejects(providers.fixture.readPage({signal:AbortSignal.abort()}),/cancelled/);assert.equal(calls,3);
});

test('independent gates share durable reservation; invalid receipt prevents provider call',async()=>{
 let now=1000,next=0,calls=0;const reserve=async(id,ms)=>{assert.equal(id,'fixture');if(now<next)return next-now;next=now+ms;return 0;};
 const options={clock:()=>now,wait:async(ms)=>{now+=ms;},reserve};
 const p={fixture:{readPage:async()=>++calls,readRange:async()=>++calls}};
 const a=createProviderRequestGate(p,{fixture:1000},options),b=createProviderRequestGate(p,{fixture:1000},options);
 await a.fixture.readPage({});await b.fixture.readRange({});assert.equal(now,2000);assert.equal(calls,2);
 const denied=createProviderRequestGate(p,{fixture:1000},{...options,reserve:async()=>null});
 await assert.rejects(denied.fixture.readPage({}),/receipt/);assert.equal(calls,2);
});

test('429 and 503 persist Retry-After before returning error; failed reservations never call HTTP',async()=>{
 let now=1000,next=0,calls=0;const reserve=async()=>now<next?Math.min(60000,next-now):0;
 const defer=async(id,ms)=>{assert.equal(id,'fixture');next=Math.max(next,now+ms);};
 const opts={clock:()=>now,wait:async(ms)=>{now+=ms;},reserve,defer};
 const provider={fixture:{readPage:async()=>{calls++;throw Object.assign(Error('rate'),{status:429,retryAfter:'120'});},readRange:async()=>++calls}};
 await assert.rejects(createProviderRequestGate(provider,{fixture:1000},opts).fixture.readPage({}),/rate/);
 assert.equal(next,121000);
 await createProviderRequestGate(provider,{fixture:1000},opts).fixture.readRange({});
 assert.equal(now,121000);assert.equal(calls,2);
 const unavailable=createProviderRequestGate(provider,{fixture:1000},{...opts,reserve:async()=>{throw Error('ambiguous');}});
 await assert.rejects(unavailable.fixture.readRange({}),/ambiguous/);assert.equal(calls,2);
 assert.equal(providerRetryDelay('120',now),120000);
 assert.equal(providerRetryDelay(new Date(now+90000).toUTCString(),now),90000);
 assert.equal(providerRetryDelay('invalid',now),30000);
 const down=createProviderRequestGate({fixture:{readRange:async()=>{throw Object.assign(Error('down'),{status:503,retryAfter:'90'});}}},{fixture:1000},opts);
 await assert.rejects(down.fixture.readRange({}),/down/);assert.equal(next,now+90000);
});

test('typed recovery rate-limit responses also persist provider cooldown',async()=>{
 let deferred;const providers=createProviderRequestGate({fixture:{readRange:async()=>({outcome:'rate-limit',retryAfter:'120'})}},{fixture:1000},{defer:async(id,delay)=>{deferred=[id,delay];}});
 assert.equal((await providers.fixture.readRange({})).outcome,'rate-limit');assert.deepEqual(deferred,['fixture',120000]);
});
