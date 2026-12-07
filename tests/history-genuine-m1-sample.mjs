import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {summarizeOHLC,aggregateCandles,resolutions} from '../lib/historical-candle-aggregation.mjs';
// No external download, no credential, no raw output. Genuine mode accepts only a local
// owner-authorized archive sample. CI fixture mode is explicitly synthetic.
const path=process.argv[2];
const fixture=path==='--fixture';
if(!path)throw Error('Supply a private local JSON file or --fixture');
const input=fixture?Array.from({length:32},(_,i)=>[1735689600+i*60,100+i,102+i,99+i,101+i]):JSON.parse(readFileSync(path,'utf8'));
assert.ok(Array.isArray(input)&&input.length>=2&&input.length<=10000);
const map=new Map();
for(const raw of input){
 assert.ok(Array.isArray(raw)&&raw.length===5);
 const [seconds,open,high,low,close]=raw;
 assert.ok(Number.isSafeInteger(seconds)&&seconds%60===0&&seconds>0&&seconds*1000<Date.now());
 assert.ok([open,high,low,close].every(n=>Number.isFinite(n)&&n>0)&&high>=Math.max(open,low,close)&&low<=Math.min(open,high,close));
 const r={openTime:seconds*1000,open,high,low,close,volume:null};
 if(map.has(seconds))assert.deepEqual(map.get(seconds),r);
 map.set(seconds,r);
}
const rows=[...map.values()].sort((a,b)=>a.openTime-b.openTime);
const metrics=[];
for(const [target,minutes] of Object.entries(resolutions)){
 if(minutes===null)continue;
 const width=minutes*60000,groups=new Map();
 for(const r of rows){const k=Math.floor(r.openTime/width)*width;if(!groups.has(k))groups.set(k,[]);groups.get(k).push(r);}
 let completeGrid=0;
 for(const [k,g] of groups){
  // Reference independently selects extrema and chronological endpoints.
  const byHigh=[...g].sort((a,b)=>b.high-a.high),byLow=[...g].sort((a,b)=>a.low-b.low);
  const actual=summarizeOHLC(g,'unknown');
  assert.deepEqual(actual,{open:g[0].open,high:byHigh[0].high,low:byLow[0].low,close:g.at(-1).close,volume:null});
  const date=new Date(g[0].openTime),day=Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate());
  assert.equal(k,day+Math.floor((date.getUTCHours()*60+date.getUTCMinutes())/minutes)*width);
  if(g.length===minutes&&g.every((r,i)=>r.openTime===k+i*60000))completeGrid++;
 }
 metrics.push({target,buckets:groups.size,completeUTCGrid:completeGrid,partialUTCGrid:groups.size-completeGrid});
}
const identity={provider:'biquote',upstreamSource:'not-reported',instrument:'XAUUSD',sourceSymbol:'XAUUSD',priceBasis:'unknown',volumeType:'unknown',calendarId:'unverified',sourceTimezone:'UTC',resolution:'M1'};
assert.throws(()=>aggregateCandles(rows.map(r=>({...r,...identity,closed:true,revision:'sample'})),{target:'M5',calendar:{id:'unverified',bucketFor(){throw Error('must not execute');}},asOf:Date.now(),authorize:()=>true}),/Unverified series identity/);
// Check documented volume semantics separately, using a clearly synthetic arithmetic fixture.
assert.equal(summarizeOHLC([{open:1,high:2,low:1,close:2,volume:3},{open:2,high:3,low:2,close:3,volume:4}],'tick').volume,7);
console.log(JSON.stringify({mode:fixture?'synthetic-CI':'private-genuine-M1',rows:rows.length,duplicateRows:input.length-rows.length,first:new Date(rows[0].openTime).toISOString(),last:new Date(rows.at(-1).openTime).toISOString(),metrics,upstream:'unknown',priceBasis:'unknown',volume:'not aggregated',calendar:'UTC arithmetic grid only; no trading-session or native-equivalence claim'}));
console.log('PASS numerical bucket calculation and refusal of unverified production provenance');
