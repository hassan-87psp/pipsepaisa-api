// Private chart service, not a public data API. The trusted deployment supplies
// a reviewed source registry, explicit series approvals and calendar adapters.
import {resolutions} from './historical-candle-aggregation.mjs';
import {readCentralResolution} from './history-central-resolution-reader.mjs';
import {HISTORICAL_PROVIDER_REGISTRY,assertApprovedHistoricalSource} from './history-provider-registry.mjs';
export const preferredSources=Object.freeze(Object.fromEntries(Object.entries({
 M1:[],M2:['M1'],M3:['M1'],M5:['M1'],M10:['M5','M1'],M15:['M5','M1'],
 M30:['M15','M5','M1'],M45:['M15','M5','M1'],H1:['M30','M15','M1'],
 H2:['H1'],H3:['H1'],H4:['H1'],H6:['H1'],H8:['H4','H1'],H12:['H4','H1'],
 D1:['H12','H4','H1','M30','M15','M5','M1'],W1:['D1'],MN1:['D1']
}).map(([k,v])=>[k,Object.freeze([k,...v])]))); 
const fields={provider:'collection_provider',upstreamSource:'upstream_source',instrument:'instrument',sourceSymbol:'source_symbol',timeframe:'timeframe',priceBasis:'price_basis',volumeType:'volume_type',sourceTimezone:'source_timezone',calendarId:'calendar_id',rightsEvidence:'rights_evidence_ref'};
const matches=(s,a)=>s?.id===a.seriesId&&s.rights_state==='approved'&&s.origin==='native'&&Object.entries(fields).every(([k,v])=>s[v]===a[k]);
const invalid=()=>({status:400,body:{error:'Invalid central historical request'}});
export function createCentralChartHistory({repo,approvals,calendars,registry=HISTORICAL_PROVIDER_REGISTRY,clock=Date.now,derivedSourceRows=60000}={}){
 if(!Number.isInteger(derivedSourceRows)||derivedSourceRows<1||derivedSourceRows>60000||typeof repo?.series!=='function'||typeof repo?.readRange!=='function'||!Array.isArray(approvals)||approvals.length<1||approvals.length>500)throw Error('Explicit reviewed chart sources required');
 const ids=new Set();
 const sources=approvals.map(a=>{
  if(!Number.isSafeInteger(a?.seriesId)||a.seriesId<1||ids.has(a.seriesId))throw Error('Invalid approved series');
  ids.add(a.seriesId);assertApprovedHistoricalSource(registry,a);return Object.freeze({...a});
 });
 return async({query:q,signal}={})=>{
  if(!q||typeof q!=='object'||Array.isArray(q)||Object.keys(q).some(k=>!['symbol','target','start','end','limit','direction','cursor'].includes(k))||typeof q.symbol!=='string'||!/^[A-Z0-9._-]{1,32}$/.test(q.symbol)||!Object.hasOwn(preferredSources,q.target)||!Number.isSafeInteger(q.start)||!Number.isSafeInteger(q.end)||q.start<946684800000||q.end<=q.start||q.end>clock()||!Number.isInteger(q.limit)||q.limit<1||q.limit>2000||!['backward','forward'].includes(q.direction))return invalid();
  const eligible=sources.filter(a=>a.instrument===q.symbol&&preferredSources[q.target].includes(a.timeframe)).sort((a,b)=>preferredSources[q.target].indexOf(a.timeframe)-preferredSources[q.target].indexOf(b.timeframe)||a.seriesId-b.seriesId);
  // Choose exactly one reviewed series for a request; never stitch candidates.
  const a=eligible[0];
  if(!a)return {status:200,body:{symbol:q.symbol,target:q.target,state:'permission-blocked-or-unavailable',rangeStart:q.start,rangeEnd:q.end,seriesId:null,sourceResolution:null,bars:[],continuityGuaranteed:false,nextCursor:null,previousCursor:null}};
  let start=q.start,end=q.end;
  if(q.cursor!=null){
   const c=q.cursor;
   if(typeof c!=='object'||Array.isArray(c)||Object.keys(c).some(k=>!['seriesId','symbol','target','rangeStart','rangeEnd','direction','time'].includes(k))||c.seriesId!==a.seriesId||c.symbol!==q.symbol||c.target!==q.target||c.rangeStart!==q.start||c.rangeEnd!==q.end||c.direction!==q.direction||!Number.isSafeInteger(c.time)||c.time<=start||c.time>=end)return invalid();
   if(q.direction==='backward')end=c.time;else start=c.time;
  }
  const current=await repo.series(a.seriesId,signal);
  if(!matches(current,a))return {status:403,body:{error:'Archive access denied'}};
  const sw=resolutions[a.timeframe],tw=resolutions[q.target];
  const ratio=sw&&tw?tw/sw:q.target==='D1'&&sw?1440/sw:q.target==='W1'&&a.timeframe==='D1'?7:q.target==='MN1'&&a.timeframe==='D1'?31:null;
  const budget=ratio?Math.min(derivedSourceRows,Math.max(1000,Math.ceil((q.limit+2)*ratio*1.2))):derivedSourceRows;
  const page=await readCentralResolution({repo,authorize:s=>matches(s,a),calendars,seriesId:a.seriesId,target:q.target,start,end,asOf:clock(),maxRows:budget,signal,...(a.timeframe===q.target?{nativePage:{limit:q.limit,direction:q.direction}}:{derivedPage:{direction:q.direction}})});
  const all=page.bars;
  const bars=q.direction==='backward'?all.slice(-q.limit):all.slice(0,q.limit);
 const more=page.hasMore??all.length>bars.length;
  const cursor=(direction,time)=>({seriesId:a.seriesId,symbol:q.symbol,target:q.target,rangeStart:q.start,rangeEnd:q.end,direction,time});
  const first=bars[0],last=bars.at(-1);
  const backwardScan=page.scannedStart??start,forwardScan=page.scannedEnd??end;
  const prev=q.direction==='backward'?(more&&first?first.openTime:backwardScan>start?backwardScan:null):(first&&(start>q.start||first!==all[0])?first.openTime:null);
  const next=q.direction==='forward'?(more&&last?last.endTime:forwardScan<end?forwardScan:null):(last&&(end<q.end||last!==all.at(-1))?last.endTime:null);
  return {status:200,body:{symbol:q.symbol,target:q.target,seriesId:a.seriesId,provider:a.provider,upstreamSource:a.upstreamSource,priceBasis:a.priceBasis,calendarId:a.calendarId,sourceSymbol:a.sourceSymbol,volumeType:a.volumeType,sourceTimezone:a.sourceTimezone,rangeStart:q.start,rangeEnd:q.end,sourceResolution:a.timeframe,origin:page.origin,state:bars.length?'partial-coverage':'no-observations-in-window',bars,incompleteBuckets:page.incompleteBuckets,continuityGuaranteed:false,
   observedFirst:first?.openTime??null,observedLast:last?.openTime??null,
   scannedStart:backwardScan,scannedEnd:forwardScan,
   nextCursor:Number.isSafeInteger(next)&&next>q.start&&next<q.end?cursor('forward',next):null,
   previousCursor:Number.isSafeInteger(prev)&&prev>q.start&&prev<q.end?cursor('backward',prev):null}};
 };
}
