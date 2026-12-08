// Private central archive read service. Exact source identity; no implicit provider mixing.
// Calendar adapters are server-configured and must enumerate expected source opens.
import {aggregateCandles,resolutions} from './historical-candle-aggregation.mjs';
const known=x=>typeof x==='string'&&x.length>0&&x.trim()===x&&!['unknown','not-reported'].includes(x);
export async function readCentralResolution({repo,authorize,calendars,seriesId,target,start,end,asOf=Date.now(),maxRows=60000,signal,nativePage,derivedPage}={}){
 if(typeof repo?.series!=='function'||typeof repo?.readRange!=='function'||typeof authorize!=='function'||!Number.isSafeInteger(seriesId)||seriesId<1||!Object.hasOwn(resolutions,target)||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||!Number.isSafeInteger(asOf)||start<946684800000||end<=start||end>asOf||!Number.isInteger(maxRows)||maxRows<1||maxRows>60000||signal?.aborted)throw Error('Invalid private history request');
 const s=await repo.series(seriesId,signal);
 if(!s||s.id!==seriesId||s.rights_state!=='approved'||!known(s.rights_evidence_ref)||s.origin!=='native'||s.source_timezone!=='UTC'||![s.collection_provider,s.upstream_source,s.instrument,s.source_symbol,s.price_basis,s.calendar_id].every(known)||!Object.hasOwn(resolutions,s.timeframe)||await authorize(s)!==true)throw Error('Archive access denied');
 const source=s.timeframe,sw=resolutions[source],tw=resolutions[target];
 if(source!==target&&(sw===null&&!(source==='D1'&&['W1','MN1'].includes(target))||sw!==null&&tw!==null&&(tw<sw||tw%sw)))throw Error('Incompatible target resolution');
 const calendar=calendars&&Object.hasOwn(calendars,s.calendar_id)?calendars[s.calendar_id]:null;
 if(source!==target&&(!calendar||calendar.id!==s.calendar_id||typeof calendar.bucketFor!=='function'))throw Error('Verified calendar required');
 if(signal?.aborted)throw Error('History request cancelled');
 if(nativePage!==undefined&&(source!==target||!Number.isInteger(nativePage?.limit)||nativePage.limit<1||nativePage.limit>2000||!['backward','forward'].includes(nativePage.direction)))throw Error('Invalid native page');
 if(derivedPage!==undefined&&(source===target||nativePage!==undefined||!['backward','forward'].includes(derivedPage.direction)))throw Error('Invalid derived page');
 let raw=await repo.readRange({seriesId,start,end,limit:nativePage?nativePage.limit+1:maxRows+1,signal,...(nativePage?{direction:nativePage.direction}:derivedPage?{direction:derivedPage.direction}:{})});
 if(signal?.aborted)throw Error('History request cancelled');
 if(!Array.isArray(raw)||raw.length>(nativePage?nativePage.limit+1:derivedPage?maxRows+1:maxRows))throw Error('Source window exceeds bounded capacity; narrow range');
 // A lookahead row proves truncation. Defer its entire calendar bucket to the
 // next scan, rather than treating a clipped bucket as a missing market candle.
 let scannedStart=start,scannedEnd=end;
 if(derivedPage&&raw.length>maxRows){
  const backward=derivedPage.direction==='backward',edge=backward?raw[0]:raw.at(-1),t=Date.parse(edge.open_time);
  const b=calendar.bucketFor(t,{source,target});
  if(!Number.isSafeInteger(t)||!Number.isSafeInteger(b?.start)||!Number.isSafeInteger(b?.end)||b.start>t||b.end<=t)throw Error('Invalid derived scan boundary');
  if(backward){scannedStart=b.end;if(scannedStart<=start||scannedStart>=end)throw Error('Derived bucket exceeds source page capacity');raw=raw.filter(r=>Date.parse(r.open_time)>=scannedStart);}
  else{scannedEnd=b.start;if(scannedEnd<=start||scannedEnd>=end)throw Error('Derived bucket exceeds source page capacity');raw=raw.filter(r=>Date.parse(r.open_time)<scannedEnd);}
 }
 // Recheck rights after read, including source identity and evidence.
 const current=await repo.series(seriesId,signal);
 const fields=['id','rights_state','rights_evidence_ref','origin','collection_provider','upstream_source','instrument','source_symbol','timeframe','price_basis','volume_type','calendar_id','source_timezone'];
 if(!current||fields.some(k=>s[k]!==current[k])||await authorize(current)!==true||signal?.aborted)throw Error('Archive access revoked');
 let previous=-Infinity;
 const rows=raw.map(r=>{
  const t=Date.parse(r.open_time),e=Date.parse(r.end_time);
  const prices=[r.open_price,r.high_price,r.low_price,r.close_price].map(Number);
  const [open,high,low,close]=prices,volume=r.volume==null?null:Number(r.volume);
  if(r.series_id!==seriesId||!Number.isSafeInteger(t)||!Number.isSafeInteger(e)||t<start||t>=end||t<=previous||e<=t||e>asOf||(sw!==null&&(t%(sw*60000)!==0||e!==t+sw*60000))||r.is_closed!==true||r.is_incomplete!==false||![r.open_price,r.high_price,r.low_price,r.close_price].every(v=>typeof v==='number'||typeof v==='string'&&v.trim()!=='')||!prices.every(v=>Number.isFinite(v)&&v>0)||high<Math.max(open,low,close)||low>Math.min(open,high,close)||!known(r.source_revision)||(['none','unknown'].includes(s.volume_type)?volume!==null:!Number.isFinite(volume)||volume<0||volume===null))throw Error('Invalid archived candle');
  previous=t;
  return {provider:s.collection_provider,upstreamSource:s.upstream_source,instrument:s.instrument,sourceSymbol:s.source_symbol,priceBasis:s.price_basis,volumeType:s.volume_type,calendarId:s.calendar_id,sourceTimezone:s.source_timezone,resolution:source,openTime:t,endTime:e,open,high,low,close,volume,closed:true,revision:r.source_revision};
 });
 const candidates=source===target?rows.map(r=>({...r,origin:'native',completion:'closed'})):aggregateCandles(rows,{target,calendar,asOf,authorize:()=>true,maxRows});
 const all=candidates.filter(b=>b.closed&&b.openTime>=start&&b.endTime<=end);
 const bars=nativePage?(nativePage.direction==='backward'?all.slice(-nativePage.limit):all.slice(0,nativePage.limit)):all;
 return {seriesId,symbol:s.instrument,sourceResolution:source,target,provider:s.collection_provider,origin:source===target?'native':'aggregated',bars,incompleteBuckets:candidates.length-all.length,...(nativePage?{hasMore:all.length>bars.length}:{}),...(derivedPage?{scannedStart,scannedEnd}:{}),continuityGuaranteed:false};
}
export function createCentralResolutionRepository({query}={}){
 if(typeof query!=='function')throw Error('Trusted SQL client required');
 return Object.freeze({
  async series(id,signal){if(signal?.aborted)throw Error('History request cancelled');const r=await query('SELECT to_jsonb(s) AS row FROM psp_history_v2.series s WHERE id=$1::bigint',[id],{signal});if(r?.rows?.length!==1)return null;return r.rows[0].row;},
  async readRange({seriesId,start,end,limit,signal,direction}){
   if(signal?.aborted)throw Error('History request cancelled');
   if(direction!==undefined&&!['backward','forward'].includes(direction))throw Error('Invalid read direction');
   const order=direction==='backward'?' DESC':'';
   const r=await query("SELECT to_jsonb(c) AS row FROM psp_history_v2.candles c JOIN psp_history_v2.series s ON s.id=c.series_id WHERE c.series_id=$1::bigint AND s.rights_state='approved' AND c.open_time >= $2::timestamptz AND c.open_time < $3::timestamptz AND c.is_closed AND NOT c.is_incomplete"+(direction?' AND c.end_time <= $3::timestamptz':'')+" ORDER BY c.open_time"+order+" LIMIT $4::integer",[seriesId,new Date(start).toISOString(),new Date(end).toISOString(),limit],{signal});
   if(!Array.isArray(r?.rows))throw Error('Invalid archive response');
   const rows=r.rows.map(x=>x.row);return direction==='backward'?rows.reverse():rows;
  }
 });
}
