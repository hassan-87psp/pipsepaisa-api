// Server-only bounded backfill candidate. No public request handler, default provider or scheduler.
// A trusted scheduler supplies a UTC window and persists nextStart ONLY after a committed receipt.
import {importHistoricalDataset} from './history-universal-import.mjs';
const WIDTH=Object.freeze({M1:60,M2:120,M3:180,M5:300,M10:600,M15:900,M30:1800,M45:2700,H1:3600,H2:7200,H3:10800,H4:14400,H6:21600,H8:28800,H12:43200,D1:86400});
const identity={collection_provider:'provider',upstream_source:'upstreamSource',instrument:'instrument',source_symbol:'sourceSymbol',timeframe:'timeframe',price_basis:'priceBasis',volume_type:'volumeType',calendar_id:'calendarId'};
const known=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&!['unknown','not-reported'].includes(x);
const abort=s=>{if(s?.aborted)throw Error('Backfill cancelled');};
export async function runCentralBackfillPage({owner,manifest,repo,authorize,providers,calendars,start,end,limit=1000,signal,clock=Date.now,onPhase}={}){
 abort(signal);
 if(!known(owner)||!manifest||!Number.isSafeInteger(manifest.seriesId)||manifest.seriesId<1||manifest.inputTimezone!=='UTC'||!known(manifest.revision)||!Object.hasOwn(WIDTH,manifest.timeframe)||typeof repo?.series!=='function'||typeof authorize!=='function'||!providers)throw Error('Trusted backfill configuration required');
 const m=Object.freeze({...manifest}),width=WIDTH[m.timeframe]*1000,now=clock();
 if(!Number.isSafeInteger(now)||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<946684800000||start%width||end%width||end<=start||end>now||!Number.isInteger(limit)||limit<1||limit>1000||(end-start)/width>limit)throw Error('Invalid bounded closed UTC window');
 const series=await repo.series(m.seriesId);
 if(!series||series.rights_state!=='approved'||!known(series.rights_evidence_ref)||series.origin!=='native'||series.source_timezone!=='UTC'||Object.entries(identity).some(([k,v])=>!known(m[v])&&!(v==='volumeType'&&m[v]==='unknown')||series[k]!==m[v])||await authorize({owner,manifest:m,series,operation:'validate'})!==true)throw Error('Backfill rights or identity denied');
 abort(signal);
 // Calendar adapters are trusted server configuration, never client/provider input.
 let expected=null,calendarEvidence=null;
 if(calendars!==undefined){
  const calendar=calendars&&Object.hasOwn(calendars,m.calendarId)?calendars[m.calendarId]:null;
  if(typeof calendar?.expectedOpens!=='function')throw Error('Approved session calendar not configured');
  const proof=await calendar.expectedOpens({manifest:m,start,end,signal});
  abort(signal);
  if(proof?.calendarId!==m.calendarId||!known(proof.evidence)||proof.evidence.length>240||!Array.isArray(proof.opens)||proof.opens.length>limit||proof.opens.some((t,i)=>!Number.isSafeInteger(t)||t<start||t>=end||t%width||(i>0&&t<=proof.opens[i-1])))throw Error('Invalid session calendar evidence');
  expected=new Set(proof.opens);calendarEvidence=proof.evidence;
 }
 const provider=Object.hasOwn(providers,m.provider)?providers[m.provider]:null;
 if(typeof provider?.readPage!=='function')throw Error('Approved provider adapter not configured');
 const timeout=AbortSignal.timeout(20000),requestSignal=signal?AbortSignal.any([signal,timeout]):timeout;
 const response=await provider.readPage({manifest:m,start,end,limit,signal:requestSignal});
 abort(requestSignal);
 if(!response||response.provider!==m.provider||response.upstreamSource!==m.upstreamSource||response.symbol!==m.sourceSymbol||response.timeframe!==m.timeframe||response.priceBasis!==m.priceBasis||response.inputTimezone!=='UTC'||!Array.isArray(response.bars)||response.bars.length>limit)throw Error('Backfill response identity or limit mismatch');
 if(onPhase)await onPhase('validating');
 let last=-Infinity;const observed=new Set();
 for(const row of response.bars){
  const t=Date.parse(row?.openTime);
  if(!Number.isSafeInteger(t)||t<start||t>=end||t%width||t<=last||row.isOpen!==false)throw Error('Backfill response outside ordered closed window');
  if(expected&&!expected.has(t))throw Error('Provider candle conflicts with verified calendar');
  observed.add(t);last=t;
 }
 // An empty or sparse response does not establish coverage or a market closure.
 // Never advance the cursor on empty, unconfirmed or partially returned windows.
 const missingOpens=expected?[...expected].filter(t=>!observed.has(t)):null;
 if(response.bars.length===0){
  if(expected&&expected.size===0)return {state:'confirmed-closure',start,end,nextStart:end,returned:0,calendarEvidence,missingOpens,expectedOpens:expected?[...expected]:null};
  return {state:'unresolved-empty',start,end,nextStart:start,returned:0,calendarEvidence,missingOpens,expectedOpens:expected?[...expected]:null};
 }
 // Sparse windows can contain weekends or source gaps; archive only the actual candles.
 // The scheduler must resolve missing slots using a separate source calendar before advancing.
 const complete=expected?missingOpens.length===0:response.bars.length===(end-start)/width;
 const receipt=await importHistoricalDataset({owner,manifest:m,repo,authorize,providerResponse:response,signal,clock,onProgress:async p=>{if(['ready-for-import','importing'].includes(p.phase))await onPhase?.(p.phase);}});
 if(receipt.state!=='committed')throw Error('Backfill receipt not committed');
 return {state:complete?'committed-window':'committed-sparse',start,end,nextStart:complete?end:start,returned:response.bars.length,jobId:receipt.id,calendarEvidence,missingOpens,expectedOpens:expected?[...expected]:null};
}

// Internal worker adapter: reuse the existing recovery queue, never expose this as a public API.
// Enqueue the full verified window, not just the currently missing subset, so retries have stable identity.
export async function enqueueCentralBackfillGap({query,manifest,result}={}){
 if(typeof query!=='function'||!Number.isSafeInteger(manifest?.seriesId)||manifest.seriesId<1||!known(manifest.calendarId)||!['unresolved-empty','committed-sparse'].includes(result?.state)||!known(result.calendarEvidence)||result.calendarEvidence.length>240||!Array.isArray(result.expectedOpens)||!Array.isArray(result.missingOpens)||result.missingOpens.length<1||result.expectedOpens.length>1000)throw Error('Verified missing session window required');
 const {start,end,expectedOpens,missingOpens,calendarEvidence}=result;
 const width=WIDTH[manifest.timeframe]*1000;
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end||start%width||end%width||expectedOpens.some((t,i)=>!Number.isSafeInteger(t)||t<start||t>=end||t%width||(i>0&&t<=expectedOpens[i-1]))||missingOpens.some(t=>!expectedOpens.includes(t)))throw Error('Invalid verified gap');
 const args=[manifest.seriesId,new Date(start).toISOString(),new Date(end).toISOString(),expectedOpens.map(t=>new Date(t).toISOString()),calendarEvidence,manifest.calendarId];
 await query("INSERT INTO psp_history_v2.gaps(series_id,gap_start,gap_end,expected_opens,classification,calendar_evidence) SELECT id,$2::timestamptz,$3::timestamptz,$4::timestamptz[],'confirmed',$5 FROM psp_history_v2.series WHERE id=$1::bigint AND rights_state='approved' AND calendar_id=$6 AND origin='native' ON CONFLICT(series_id,gap_start,gap_end) DO NOTHING",args);
 const read=await query("SELECT g.id,g.expected_opens,g.calendar_evidence,g.classification FROM psp_history_v2.gaps g JOIN psp_history_v2.series s ON s.id=g.series_id WHERE g.series_id=$1::bigint AND g.gap_start=$2::timestamptz AND g.gap_end=$3::timestamptz AND s.rights_state='approved' AND s.calendar_id=$4 AND s.origin='native'",[...args.slice(0,3),args[5]]);
 const row=read?.rows?.[0];
 if(read?.rows?.length!==1||!row||!['confirmed','provider-outage','recovered'].includes(row.classification)||row.calendar_evidence!==calendarEvidence||!Array.isArray(row.expected_opens)||row.expected_opens.length!==expectedOpens.length||row.expected_opens.some((t,i)=>new Date(t).getTime()!==expectedOpens[i]))throw Error('Gap queue identity or rights conflict');
 return {state:'queued',gapId:String(row.id)};
}
