// Historical aggregation core. No network, writes or implicit calendar assumptions.
// Inputs and all boundaries are integer UTC epoch milliseconds.
export const resolutions=Object.freeze({M1:1,M2:2,M3:3,M5:5,M10:10,M15:15,M30:30,M45:45,H1:60,H2:120,H3:180,H4:240,H6:360,H8:480,H12:720,D1:null,W1:null,MN1:null});
const identityKeys=['provider','upstreamSource','instrument','sourceSymbol','priceBasis','volumeType','calendarId','sourceTimezone','resolution'];
const validText=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=128;
const time=x=>Number.isSafeInteger(x)&&x>=0;
const positive=x=>typeof x==='number'&&Number.isFinite(x)&&x>0;
const compatibleVolume=new Set(['tick','actual','none','unknown']);
function seriesIdentity(row){
 if(!identityKeys.every(k=>validText(row?.[k]))||!Object.hasOwn(resolutions,row.resolution)||!compatibleVolume.has(row.volumeType)||['unknown','not-reported'].includes(row.upstreamSource))throw Error('Unverified series identity');
 return JSON.stringify(identityKeys.map(k=>row[k]));
}
function normalize(row){
 seriesIdentity(row);
 const {openTime,open,high,low,close,volume,closed,revision}=row;
 if(!time(openTime)||![open,high,low,close].every(positive)||high<Math.max(open,low,close)||low>Math.min(open,high,close)||typeof closed!=='boolean'||!validText(revision))throw Error('Invalid source candle');
 if(['none','unknown'].includes(row.volumeType)?volume!==null:!(typeof volume==='number'&&Number.isFinite(volume)&&volume>=0))throw Error('Invalid or undocumented volume');
 return Object.freeze(Object.fromEntries([...identityKeys,'openTime','open','high','low','close','volume','closed','revision'].map(k=>[k,row[k]])));
}
function checkTarget(source,target){
 if(!Object.hasOwn(resolutions,target))throw Error('Unsupported target');
 const a=resolutions[source],b=resolutions[target];
 if(a!==null&&b!==null){if(b<a||b%a)throw Error('Cannot reconstruct a lower or incompatible timeframe');}
 else if(!((a!==null&&target==='D1')||(source==='D1'&&['D1','W1','MN1'].includes(target))||(a!==null&&['W1','MN1'].includes(target))))throw Error('Cannot reconstruct calendar timeframe');
}
function bucketFor(calendar,t,source,target){
 const b=calendar.bucketFor(t,{source,target});
 if(!b||!time(b.start)||!time(b.end)||b.start>=b.end||t<b.start||t>=b.end||!Array.isArray(b.expectedOpenTimes)||!b.expectedOpenTimes.length||b.expectedOpenTimes.length>60000)throw Error('Invalid calendar bucket');
 let previous=-1;
 for(const n of b.expectedOpenTimes){if(!time(n)||n<b.start||n>=b.end||n<=previous)throw Error('Invalid expected source schedule');previous=n;}
 if(!b.expectedOpenTimes.includes(t))throw Error('Source candle outside expected session');
 return {start:b.start,end:b.end,expectedOpenTimes:[...b.expectedOpenTimes]};
}
// Pure numerical calculation, not a provenance or calendar authorization decision.
// Inputs must be chronologically ordered and previously validated.
// Used by the production aggregation engine and private numerical acceptance.
export function summarizeOHLC(rows,volumeType){
 if(!Array.isArray(rows)||!rows.length||!compatibleVolume.has(volumeType))throw Error('Invalid numerical bucket');
 let high=-Infinity,low=Infinity,volume=['none','unknown'].includes(volumeType)?null:0;
 for(const r of rows){high=Math.max(high,r.high);low=Math.min(low,r.low);if(volume!==null)volume+=r.volume;}
 if(volume!==null&&!Number.isFinite(volume))throw Error('Volume overflow');
 return {open:rows[0].open,high,low,close:rows.at(-1).close,volume};
}
// Calendar is an explicitly chosen, provider-specific schedule adapter.
// It must enumerate expected tradable source opens, not assume 24/7 for FX.
export function aggregateCandles(rows,{target,calendar,asOf,authorize,maxRows=500000}={}){
 if(!Array.isArray(rows)||!Number.isInteger(maxRows)||maxRows<1||maxRows>1000000||rows.length>maxRows||!time(asOf)||!validText(calendar?.id)||typeof calendar.bucketFor!=='function'||typeof authorize!=='function')throw Error('Explicit calendar, bounds and rights policy required');
 if(!rows.length)return [];
 const unique=new Map(),sourceKey=seriesIdentity(rows[0]),source=rows[0].resolution;
 checkTarget(source,target);
 if(calendar.id!==rows[0].calendarId||authorize(Object.fromEntries(identityKeys.map(k=>[k,rows[0][k]])))!==true)throw Error('Unapproved series or calendar');
 for(const raw of rows){
  const r=normalize(raw);if(seriesIdentity(r)!==sourceKey)throw Error('Mixed series');if(r.openTime>asOf)throw Error('Future source candle');
  const prior=unique.get(r.openTime);if(prior&&JSON.stringify(prior)!==JSON.stringify(r))throw Error('Conflicting duplicate source candle');
  unique.set(r.openTime,r);
 }
 const groups=new Map();let active=null;
 for(const r of [...unique.values()].sort((a,b)=>a.openTime-b.openTime)){
  if(!active||r.openTime>=active.end){const b=bucketFor(calendar,r.openTime,source,target);if(active&&b.start<active.end)throw Error('Overlapping calendar buckets');active={...b,expectedSet:new Set(b.expectedOpenTimes),rows:[]};groups.set(b.start,active);}
  if(!active.expectedSet.has(r.openTime))throw Error('Source candle outside expected session');
  active.rows.push(r);
 }
 const out=[];let end=-1;
 for(const g of groups.values()){
  if(g.start<end)throw Error('Overlapping calendar buckets');end=g.end;
  const seen=new Set(g.rows.map(r=>r.openTime)),missing=g.expectedOpenTimes.filter(t=>!seen.has(t));
  const first=g.rows[0],last=g.rows.at(-1),closed=g.end<=asOf&&!missing.length&&g.rows.every(r=>r.closed);
  const {high,low,volume}=summarizeOHLC(g.rows,first.volumeType);
  out.push({...Object.fromEntries(identityKeys.map(k=>[k,first[k]])),resolution:target,openTime:g.start,endTime:g.end,open:first.open,high,low,close:last.close,volume,closed,completion:closed?'closed':'incomplete',origin:'aggregated',sourceResolution:source,sourceCount:g.rows.length,expectedCount:g.expectedOpenTimes.length,missingOpenTimes:missing,sourceRevisions:[...new Set(g.rows.map(r=>r.revision))].sort()});
 }
 return out;
}
// Explicit correction API: closed duplicates are never silently overwritten.
export function createIncrementalAggregator(options){
 const rows=new Map();let key=null;
 return Object.freeze({
  upsert(raw,{replaceRevision}={}){
   const r=normalize(raw),k=seriesIdentity(r);if(key!==null&&k!==key)throw Error('Mixed series');
   const prior=rows.get(r.openTime);
   if(prior&&JSON.stringify(prior)!==JSON.stringify(r)&&replaceRevision!==prior.revision)throw Error('Explicit prior revision required');
   if(prior?.closed&&!r.closed)throw Error('Closed candle cannot become open');
   const next=new Map(rows);next.set(r.openTime,r);
   const result=aggregateCandles([...next.values()],options);
   rows.set(r.openTime,r);key=k;return result;
  },
  snapshot(asOf=options.asOf){return aggregateCandles([...rows.values()],{...options,asOf});}
 });
}
