import assert from 'node:assert/strict';
import {aggregateCandles} from '../lib/historical-candle-aggregation.mjs';
const URL='https://getdata.finance/samples/XAUUSD.csv';
const response=await fetch(URL,{redirect:'error',signal:AbortSignal.timeout(45000)});
assert.equal(response.status,200,'public sample must be directly available');
const reader=response.body.getReader();let bytes=0,chunks=[];
for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>32*1024*1024){await reader.cancel();throw Error('sample exceeds bound');}chunks.push(Buffer.from(value));}
const lines=Buffer.concat(chunks).toString('utf8').trim().split(/\r?\n/);
assert.match(lines.shift().replace(/^\uFEFF/,'').trim(),/^(time|timestamp),open,high,low,close,volume$/i);
assert.ok(lines.length>1000&&lines.length<=300000);
const M=60000,D=1440*M;
const identity={provider:'getdata',upstreamSource:'getdata-published-xauusd-mid-series',instrument:'XAUUSD',sourceSymbol:'XAUUSD',priceBasis:'midpoint',volumeType:'tick',calendarId:'getdata-published-weekly-utc-test-only',sourceTimezone:'UTC',resolution:'M1'};
const all=new Map();let duplicates=0;
for(const line of lines){const fields=line.split(',');assert.equal(fields.length,6);assert.ok(fields.every(x=>x.trim()!==''));let [s,o,h,l,c,v]=fields.map(Number);assert.ok(Number.isSafeInteger(s)&&s>0&&s%60===0&&s*1000<Date.now());assert.ok([o,h,l,c].every(x=>Number.isFinite(x)&&x>0)&&h>=Math.max(o,l,c)&&l<=Math.min(o,h,c));assert.ok(Number.isSafeInteger(v)&&v>=0);const row={...identity,openTime:s*1000,open:o,high:h,low:l,close:c,volume:v,closed:true,revision:'public-sample'};if(all.has(s)){assert.deepEqual(all.get(s),row);duplicates++;}else all.set(s,row);}
const rows=[...all.values()].sort((a,b)=>a.openTime-b.openTime);
function tradable(t){const d=new Date(t),w=d.getUTCDay(),m=d.getUTCHours()*60+d.getUTCMinutes();return w===0?m>=1320:w===6?false:w===5?m<=1244:m<1260||m>=1320;}
const eligible=rows.filter(r=>tradable(r.openTime));const sample=eligible.slice(-16000);assert.ok(sample.length>1000);
console.log(JSON.stringify({source:'GetData public M1 sample; individual upstream broker not established',rows:rows.length,duplicates,earliest:new Date(rows[0].openTime),latest:new Date(rows.at(-1).openTime),excludedOffPublishedSchedule:rows.length-eligible.length,comparisonRows:sample.length,scope:'ephemeral numerical test only; no storage or display rights asserted'}));
const targets={M1:1,M2:2,M3:3,M5:5,M10:10,M15:15,M30:30,M45:45,H1:60,H2:120,H3:180,H4:240,H6:360,H8:480,H12:720,D1:1440,W1:null,MN1:null};
function bounds(t,target){const d=new Date(t);if(target==='W1'){const start=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()-(d.getUTCDay()+6)%7);return [start,start+7*D];}if(target==='MN1')return [Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1),Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1)];const w=targets[target]*M;const start=Math.floor(t/w)*w;return [start,start+w];}
function referenceKey(t,target){const d=new Date(t);const day=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate());if(target==='MN1')return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1);if(target==='W1')return day-((d.getUTCDay()+6)%7)*D;return day+Math.floor((d.getUTCHours()*60+d.getUTCMinutes())/targets[target])*targets[target]*M;}
const calendar={id:identity.calendarId,bucketFor(t,{target}){const [start,end]=bounds(t,target);const expectedOpenTimes=[];for(let x=start;x<end;x+=M)if(tradable(x))expectedOpenTimes.push(x);return {start,end,expectedOpenTimes};}};
const authorize=i=>i.provider===identity.provider&&i.upstreamSource===identity.upstreamSource&&i.instrument==='XAUUSD'&&i.calendarId===calendar.id&&i.priceBasis==='midpoint';
for(const target of Object.keys(targets)){const grouped=new Map();for(const r of sample){const k=referenceKey(r.openTime,target);if(!grouped.has(k))grouped.set(k,[]);grouped.get(k).push(r);}const actual=aggregateCandles(sample,{target,calendar,asOf:Date.now(),authorize});assert.equal(actual.length,grouped.size);let complete=0;for(const a of actual){const g=grouped.get(a.openTime);assert.ok(g);const [start,end]=bounds(g[0].openTime,target);const times=new Set(g.map(r=>r.openTime));let count=0,missing=0;for(let t=start;t<end;t+=M)if(tradable(t)){count++;if(!times.has(t))missing++;}assert.deepEqual([a.open,a.high,a.low,a.close,a.volume,a.endTime,a.sourceCount,a.expectedCount,a.missingOpenTimes.length,a.closed],[g[0].open,Math.max(...g.map(r=>r.high)),Math.min(...g.map(r=>r.low)),g.at(-1).close,g.reduce((n,r)=>n+r.volume,0),end,g.length,count,missing,missing===0&&end<=Date.now()]);assert.equal(a.priceBasis,'midpoint');if(a.closed)complete++;}console.log(JSON.stringify({target,buckets:actual.length,complete,incomplete:actual.length-complete}));}
assert.throws(()=>aggregateCandles([sample[0],{...sample[1],upstreamSource:'another-source'}],{target:'M5',calendar,asOf:Date.now(),authorize}),/Mixed series/);
assert.throws(()=>aggregateCandles([sample[0],{...sample[0],close:sample[0].open}],{target:'M5',calendar,asOf:Date.now(),authorize}),/Conflicting duplicate/);
console.log('PASS genuine M1 numerical comparison; UTC test boundaries, weekly session schedule, holidays not independently established; no native higher-timeframe equivalence or production activation.');
