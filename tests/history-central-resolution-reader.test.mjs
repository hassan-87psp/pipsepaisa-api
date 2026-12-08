import test from 'node:test';
import assert from 'node:assert/strict';
import {readCentralResolution,createCentralResolutionRepository} from '../lib/history-central-resolution-reader.mjs';
import {resolutions} from '../lib/historical-candle-aggregation.mjs';
const min=60000,day=86400000,base=Date.UTC(2024,0,1),asOf=Date.UTC(2025,0,1);
const series={id:1,rights_state:'approved',rights_evidence_ref:'fixture only',origin:'native',source_timezone:'UTC',collection_provider:'fixture',upstream_source:'fixture-source',instrument:'XAUUSD',source_symbol:'GOLD',price_basis:'bid',calendar_id:'fixture',volume_type:'tick',timeframe:'M1'};
const row=(t,i=0,width=min)=>({series_id:1,open_time:new Date(t).toISOString(),end_time:new Date(t+width).toISOString(),open_price:100+i,high_price:102+i,low_price:99+i,close_price:101+i,volume:2,is_closed:true,is_incomplete:false,source_revision:'fixture'});
const calendar={id:'fixture',bucketFor(t,{source,target}){const w=resolutions[target]*min,sw=resolutions[source]*min,start=Math.floor(t/w)*w;return {start,end:start+w,expectedOpenTimes:Array.from({length:w/sw},(_,i)=>start+i*sw)};}};
const opts=(rows,extra={})=>({repo:{series:async()=>series,readRange:async()=>rows},authorize:async()=>true,calendars:{fixture:calendar},seriesId:1,target:'M5',start:base,end:base+5*min,asOf,...extra});
test('all fifteen intraday timeframes use approved stored source candles',async()=>{for(const [target,n] of Object.entries(resolutions)){if(n===null)continue;const start=Math.floor(base/(n*min))*n*min;const r=await readCentralResolution(opts(Array.from({length:n},(_,i)=>row(start+i*min,i)),{target,start,end:start+n*min}));assert.equal(r.bars.length,1,target);assert.equal(r.bars[0].close,100+n);assert.equal(r.bars[0].volume,2*n);assert.equal(r.origin,n===1?'native':'aggregated');}});
test('daily, weekly, monthly use explicit expected session calendar',async()=>{const start=base,end=Date.UTC(2024,1,1);for(const target of ['D1','W1','MN1']){const finish=target==='D1'?start+day:target==='W1'?start+7*day:end;const expected=[start,start+min];const r=await readCentralResolution(opts(expected.map((t,i)=>row(t,i)),{target,start,end:finish,calendars:{fixture:{id:'fixture',bucketFor(){return {start,end:finish,expectedOpenTimes:expected};}}}}));assert.equal(r.bars.length,1);assert.equal(r.bars[0].sourceCount,2);}});
test('missing, boundary-clipped and unavailable windows do not fabricate bars',async()=>{let r=await readCentralResolution(opts([row(base),row(base+min)]));assert.equal(r.bars.length,0);assert.equal(r.incompleteBuckets,1);r=await readCentralResolution(opts([]));assert.equal(r.bars.length,0);assert.equal(r.continuityGuaranteed,false);});
test('reject unauthorized source, mismatched series, revoked rights and capacity overflow',async()=>{await assert.rejects(readCentralResolution(opts([],{authorize:async()=>false})),/denied/);await assert.rejects(readCentralResolution(opts([{...row(base),series_id:2}])),/Invalid archived/);await assert.rejects(readCentralResolution(opts([row(base),row(base+min)],{maxRows:1})),/capacity/);let reads=0;await assert.rejects(readCentralResolution(opts([],{repo:{series:async()=>++reads===1?series:{...series,rights_state:'revoked'},readRange:async()=>[]}})),/revoked/);});
test('SQL reader is bounded, parameterized and closed-only',async()=>{let calls=[];const repo=createCentralResolutionRepository({query:async(sql,args)=>{calls.push({sql,args});return {rows:[]};}});await repo.readRange({seriesId:1,start:base,end:base+day,limit:1001});assert.match(calls[0].sql,/c.is_closed AND NOT c.is_incomplete/);assert.deepEqual(calls[0].args,[1,new Date(base).toISOString(),new Date(base+day).toISOString(),1001]);});

test('central admission bounds concurrency, queue, timeout and cancellation',async()=>{
 const {createHandler}=(await import('../lib/private-chart-access.cjs')).default;
 let calls=0,signals=[],releases=[];
 const h=createHandler({authorize:async()=>true,centralConcurrency:1,centralQueue:1,centralDeadlineMs:100,centralHistory:({signal})=>{calls++;signals.push(signal);return new Promise(r=>releases.push(r));}});
 const invoke=()=>{const r={code:0,body:null,headers:{},setHeader(k,v){this.headers[k]=v;},status(c){this.code=c;return this;},json(v){this.body=v;return this;},end(){return this;}};const done=h({method:'POST',headers:{origin:'https://www.pipsepaisa.com',authorization:'Bearer fixture.owner.token'},body:{mode:'central-history',query:{}}},r);return {r,done};};
 const first=invoke(),second=invoke();await new Promise(r=>setImmediate(r));assert.equal(calls,1);
 const third=invoke();await third.done;assert.equal(third.r.code,429);assert.equal(third.r.headers['Retry-After'],'2');
 releases.shift()({status:200,body:{bars:[]}});await first.done;await new Promise(r=>setImmediate(r));assert.equal(calls,2);
 await second.done;assert.equal(second.r.code,503);assert.equal(signals[1].aborted,true);
 const fourth=invoke();await fourth.done;assert.equal(fourth.r.code,503);assert.equal(calls,2);
 releases.shift()({status:200,body:{bars:[]}});
 await new Promise(r=>setImmediate(r));const fifth=invoke();await new Promise(r=>setImmediate(r));assert.equal(calls,3);releases.shift()({status:200,body:{bars:[]}});await fifth.done;assert.equal(fifth.r.code,200);
});
