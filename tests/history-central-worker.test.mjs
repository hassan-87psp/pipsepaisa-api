import test from 'node:test';
import assert from 'node:assert/strict';
import {runCentralHistoryWorker} from '../lib/history-central-worker.mjs';
import {createCentralBackfillQueue} from '../lib/history-central-queue-postgres.mjs';
const start=Date.UTC(2024,0,2),end=start+120000,now=end+60000,token='00000000-0000-4000-8000-000000000001';
const m={seriesId:1,provider:'fixture',upstreamSource:'source',instrument:'XAUUSD',sourceSymbol:'GOLD',timeframe:'M1',priceBasis:'bid',volumeType:'none',calendarId:'calendar',inputTimezone:'UTC',revision:'v1'};
const s={rights_state:'approved',rights_evidence_ref:'fixture',origin:'native',source_timezone:'UTC',collection_provider:m.provider,upstream_source:m.upstreamSource,instrument:m.instrument,source_symbol:m.sourceSymbol,timeframe:m.timeframe,price_basis:m.priceBasis,volume_type:m.volumeType,calendar_id:m.calendarId};
const bar=t=>({symbol:'GOLD',timeframe:'M1',openTime:new Date(t).toISOString().replace('.000Z','Z'),open:100,high:101,low:99,close:100,volume:null,isOpen:false});
function fixture({opens=[start,start+60000],bars=[bar(start),bar(start+60000)],bad=false,settleFails=false}={}){
 let claimed=false,settled=[],job=null,requests=0,gaps=0;
 const queue={async claim(){if(claimed)return null;claimed=true;return {id:'1',leaseToken:token,leaseUntil:now+60000,manifest:m,start,targetEnd:end,pageSlots:2};},async settle(d){settled.push(d);if(settleFails)throw Error('ambiguous');}};
 const repo={series:async()=>s,async start(id,sha,count){job={id:1,series_id:id,dataset_sha256:sha,expected_rows:count,processed_rows:0,state:'staging'};return {...job};},async append(id,offset,rows){job.processed_rows+=rows.length;return {...job};},async finish(){job.state='committed';return {...job};}};
 const query=async(sql)=>{if(sql.startsWith('INSERT')){gaps++;return {rows:[]};}return {rows:[{id:7,classification:'confirmed',calendar_evidence:'fixture-v1',expected_opens:opens.map(t=>new Date(t))}]};};
 const args={queue,repo,query,owner:'server',authorize:async()=>true,providers:{fixture:{async readPage(){requests++;if(bad)throw Error('network');return {provider:m.provider,upstreamSource:m.upstreamSource,symbol:m.sourceSymbol,timeframe:m.timeframe,priceBasis:m.priceBasis,inputTimezone:'UTC',bars};}}},calendars:{calendar:{async expectedOpens(){return {calendarId:'calendar',evidence:'fixture-v1',opens};}}},clock:()=>now,token:()=>token};
 return {args,settled,requests:()=>requests,gaps:()=>gaps};
}
test('worker persists advance only after actual commit',async()=>{const f=fixture();assert.equal((await runCentralHistoryWorker(f.args))[0].state,'advance');assert.equal(f.settled[0].jobId,1);assert.equal(f.settled[0].nextStart,end);});
test('verified sparse window queues stable gap without advancing',async()=>{const f=fixture({bars:[bar(start)]});assert.equal((await runCentralHistoryWorker(f.args))[0].state,'gap');assert.equal(f.gaps(),1);assert.equal(f.settled[0].gapId,'7');assert.equal(f.settled[0].nextStart,undefined);});
test('verified closure advances without import; transport error retries',async()=>{const f=fixture({opens:[],bars:[]});await runCentralHistoryWorker(f.args);assert.equal(f.settled[0].jobId,null);assert.equal(f.settled[0].nextStart,end);const g=fixture({bad:true});assert.equal((await runCentralHistoryWorker(g.args))[0].state,'retry');});
test('unknown settlement never writes twice',async()=>{const f=fixture({settleFails:true});assert.equal((await runCentralHistoryWorker(f.args))[0].state,'settlement-unknown');assert.equal(f.settled.length,1);});
test('SQL adapter uses bounded parameterized lease identity',async()=>{let calls=[];const queue=createCentralBackfillQueue({query:async(sql,args)=>{calls.push({sql,args});return {rows:[{result:null}]};}});await queue.claim({token,now});await queue.settle({id:'1',leaseToken:token,now,state:'gap',gapId:'7'});assert.equal(calls[1].args[5],'7');assert.match(calls[1].sql,/\$6::bigint/);await assert.rejects(async()=>queue.claim({token:'bad',now}));assert.equal(calls.length,2);});
