import test from 'node:test';
import assert from 'node:assert/strict';
import {aggregateCandles,createIncrementalAggregator,resolutions} from '../lib/historical-candle-aggregation.mjs';
const min=60000,base=Date.UTC(2024,1,29,0,0);
const row=(n,p=100,extra={})=>({provider:'test-provider',upstreamSource:'test-series',instrument:'XAUUSD',sourceSymbol:'XAUUSD',priceBasis:'bid',volumeType:'tick',calendarId:'fixture',sourceTimezone:'UTC',resolution:'M1',openTime:base+n*min,open:p,high:p+2,low:p-1,close:p+1,volume:2,closed:true,revision:'1',...extra});
const calendar={id:'fixture',bucketFor(t,{target}){const width=resolutions[target]*min;const start=Math.floor(t/width)*width;return {start,end:start+width,expectedOpenTimes:Array.from({length:width/min},(_,i)=>start+i*min)};}};
const opts={target:'M5',calendar,asOf:base+10*min,authorize:()=>true};
test('complete M5 OHLCV, sorted input and duplicate removal',()=>{const a=[0,1,2,3,4].map(n=>row(n,100+n));const [b]=aggregateCandles([a[4],a[0],a[2],a[1],a[3],a[1]],opts);assert.deepEqual([b.open,b.high,b.low,b.close,b.volume,b.closed,b.sourceCount],[100,106,99,105,10,true,5]);});
test('missing interval and open source are incomplete, no fabricated bars',()=>{const [b]=aggregateCandles([row(0),row(2),row(4,100,{closed:false})],opts);assert.equal(b.closed,false);assert.deepEqual(b.missingOpenTimes,[base+min,base+3*min]);assert.equal(b.sourceCount,3);});
test('conflicting duplicate and mixed price/source fail closed',()=>{for(const bad of [[row(0),row(0,101)],[row(0),row(1,100,{provider:'other'})],[row(0),row(1,100,{priceBasis:'ask'})],[row(0,100,{upstreamSource:'not-reported'})]])assert.throws(()=>aggregateCandles(bad,opts));});
test('no unauthorized series or reverse aggregation',()=>{assert.throws(()=>aggregateCandles([row(0)],{...opts,authorize:()=>false}));assert.throws(()=>aggregateCandles([row(0,100,{resolution:'M5'})],{...opts,target:'M1'}));});
test('all supported intraday targets are deterministic',()=>{for(const [target,n] of Object.entries(resolutions)){if(n===null)continue;const t=Math.floor(base/(n*min))*n*min;const a=Array.from({length:n},(_,i)=>row(0,100+i,{openTime:t+i*min}));const [b]=aggregateCandles(a,{...opts,target,asOf:t+n*min});assert.equal(b.closed,true);assert.equal(b.sourceCount,n);assert.deepEqual([b.open,b.high,b.low,b.close,b.volume,b.openTime,b.endTime],[100,101+n,99,100+n,2*n,t,t+n*min]);}});
test('calendar holidays, weekends, leap day and year boundaries',()=>{const sessions=[Date.UTC(2024,1,28),Date.UTC(2024,1,29),Date.UTC(2024,2,1),Date.UTC(2024,11,31),Date.UTC(2025,0,2)];const daily=sessions.map((openTime,i)=>row(0,100+i,{resolution:'D1',openTime}));const month={id:'fixture',bucketFor(t){const d=new Date(t),start=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1),end=Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1);return {start,end,expectedOpenTimes:sessions.filter(x=>x>=start&&x<end)};}};const a=aggregateCandles(daily,{...opts,target:'MN1',calendar:month,asOf:Date.UTC(2025,1,1)});assert.deepEqual(a.map(b=>b.sourceCount),[2,1,1,1]);assert.ok(a.every(b=>b.closed));const week={id:'fixture',bucketFor(t){const d=new Date(t),start=t-((d.getUTCDay()+6)%7)*86400000,end=start+7*86400000;return {start,end,expectedOpenTimes:sessions.filter(x=>x>=start&&x<end)};}};const w=aggregateCandles(daily,{...opts,target:'W1',calendar:week,asOf:Date.UTC(2025,1,1)});assert.deepEqual(w.map(x=>x.sourceCount),[3,2]);assert.ok(w.every(x=>x.closed));});
test('daily source session uses explicit calendar, not fixed midnight',()=>{const start=base+60*min,expected=[start,start+min],cal={id:'fixture',bucketFor(){return {start,end:start+2*min,expectedOpenTimes:expected};}};const [b]=aggregateCandles(expected.map(openTime=>row(0,100,{openTime})),{...opts,target:'D1',calendar:cal,asOf:start+2*min});assert.equal(b.closed,true);assert.equal(b.openTime,start);});
test('unknown volume remains null and malformed volume rejected',()=>{const a=[row(0,100,{volumeType:'unknown',volume:null})];assert.equal(aggregateCandles(a,opts)[0].volume,null);assert.throws(()=>aggregateCandles([row(0,100,{volume:-1})],opts));});
test('explicit corrections, transactional failed update, live closure',()=>{const a=createIncrementalAggregator(opts);a.upsert(row(0,100,{closed:false}));assert.throws(()=>a.upsert(row(0,101)));a.upsert(row(0,101,{revision:'2'}),{replaceRevision:'1'});for(let i=1;i<5;i++)a.upsert(row(i));assert.equal(a.snapshot()[0].closed,true);assert.equal(a.snapshot()[0].open,101);assert.throws(()=>a.upsert(row(0,100,{closed:false}),{replaceRevision:'2'}));assert.equal(a.snapshot()[0].open,101);});
test('future and off-session source rows rejected',()=>{assert.throws(()=>aggregateCandles([row(20)],opts));assert.throws(()=>aggregateCandles([row(0)],{...opts,calendar:{id:'fixture',bucketFor(){return {start:base,end:base+5*min,expectedOpenTimes:[base+min]};}}}));});

test('explicit DST-shifted UTC session schedule preserves genuine daily and weekly OHLCV',()=>{
 // Synthetic reviewed schedule for a local 17:00 close/open, shifting from
 // 22:00 UTC to 21:00 UTC at US spring transition. No production calendar claim.
 const opens=[Date.UTC(2024,2,8,22),Date.UTC(2024,2,10,21),Date.UTC(2024,2,11,21),Date.UTC(2024,2,12,21)];
 const calendar={id:'fixture',bucketFor(t,{target}){if(target==='D1'){const i=opens.indexOf(t);return {start:t,end:t+min,expectedOpenTimes:[opens[i]]};}const start=Date.UTC(2024,2,8,22),end=Date.UTC(2024,2,15,21);return {start,end,expectedOpenTimes:opens};}};
 const rows=opens.map((openTime,i)=>row(0,100+i,{openTime,revision:'fixture-'+i}));
 const day=aggregateCandles(rows,{...opts,target:'D1',calendar,asOf:Date.UTC(2024,2,16)});
 assert.deepEqual(day.map(x=>x.openTime),opens);assert.ok(day.every(x=>x.closed));
 const [week]=aggregateCandles(rows,{...opts,target:'W1',calendar,asOf:Date.UTC(2024,2,16)});
 assert.deepEqual([week.open,week.high,week.low,week.close,week.volume,week.sourceCount,week.closed],[100,105,99,104,8,4,true]);
 const [incomplete]=aggregateCandles(rows.filter((_,i)=>i!==2),{...opts,target:'W1',calendar,asOf:Date.UTC(2024,2,16)});
 assert.equal(incomplete.closed,false);assert.deepEqual(incomplete.missingOpenTimes,[opens[2]]);
});
