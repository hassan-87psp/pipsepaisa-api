// Private PostgreSQL recovery adapter; caller supplies trusted parameterized query.
export function createCentralRecoveryRepository({query,approvedSeries}={}){
 if(typeof query!=='function'||!Array.isArray(approvedSeries)||!approvedSeries.length||approvedSeries.length>500||approvedSeries.some(n=>!Number.isSafeInteger(n)||n<1))throw Error('Explicit recovery scope required');
 const scope=[...new Set(approvedSeries)];
 const iso=t=>{if(!Number.isSafeInteger(t))throw Error('Invalid recovery timestamp');return new Date(t).toISOString().replace('.000Z','Z');};
 const id=n=>{if(!/^[1-9][0-9]{0,18}$/.test(String(n)))throw Error('Invalid recovery identity');return String(n);};
 const uuid=t=>{if(typeof t!=='string'||!(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)))throw Error('Invalid lease token');return t;};
 async function one(sql,args){const r=await query(sql,args);if(r?.rows?.length!==1||!Object.hasOwn(r.rows[0],'result'))throw Error('Missing recovery receipt');return r.rows[0].result;}
 return Object.freeze({
  claim:({now,token})=>one('SELECT psp_history_v2.claim_central_recovery($1::timestamptz,$2::uuid,$3::bigint[]) AS result',[iso(now),uuid(token),scope]),
  settle:({id:gapId,leaseToken,now,outcome,code})=>one('SELECT to_jsonb(psp_history_v2.finish_gap($1::bigint,$2::uuid,$3::timestamptz,$4::text,$5::text)) AS result',[id(gapId),uuid(leaseToken),iso(now),outcome,code??null]),
  commit:({id:gapId,leaseToken,now,series,rows})=>{
   if(!scope.includes(series?.id)||!Array.isArray(rows)||rows.length>1000)throw Error('Recovery outside approved scope');
   const canonical=rows.map(r=>({openTime:iso(r.openTime),endTime:iso(r.endTime),open:r.open,high:r.high,low:r.low,close:r.close,volume:r.volume,revision:r.revision})).sort((a,b)=>a.openTime.localeCompare(b.openTime));
   return one('SELECT psp_history_v2.commit_central_recovery($1::bigint,$2::uuid,$3::timestamptz,$4::bigint,$5::jsonb) AS result',[id(gapId),uuid(leaseToken),iso(now),series.id,JSON.stringify(canonical)]);
  }
 });
}

// Bounded, recent-first scan. Only an explicitly approved calendar may classify
// an empty expected schedule as closure. No external price request is needed.
const widths=Object.freeze({M1:60,M2:120,M3:180,M5:300,M10:600,M15:900,M30:1800,M45:2700,H1:3600,H2:7200,H3:10800,H4:14400,H6:21600,H8:28800,H12:43200,D1:86400});
export async function scanCentralHistoryPage({query,repo,approval,calendar,from,to,maxSlots=1000,signal,clock=Date.now}={}){
 const width=widths[approval?.timeframe]*1000;
 if(typeof query!=='function'||typeof repo?.series!=='function'||!Number.isSafeInteger(approval?.seriesId)||!Number.isSafeInteger(width)||!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<946684800000||to<=from||to>clock()||from%width||to%width||!Number.isInteger(maxSlots)||maxSlots<1||maxSlots>1000||typeof calendar?.expectedOpens!=='function'||signal?.aborted)throw Error('Invalid reviewed scan scope');
 const s=await repo.series(approval.seriesId);
 const fields={provider:'collection_provider',upstreamSource:'upstream_source',instrument:'instrument',sourceSymbol:'source_symbol',timeframe:'timeframe',priceBasis:'price_basis',volumeType:'volume_type',sourceTimezone:'source_timezone',calendarId:'calendar_id',rightsEvidence:'rights_evidence_ref'};
 if(!s||s.rights_state!=='approved'||s.origin!=='native'||Object.entries(fields).some(([k,v])=>approval[k]!==s[v]))throw Error('Scan rights or identity denied');
 const cursor=s.recovery_scan_cursor==null?to:Date.parse(s.recovery_scan_cursor);
 if(!Number.isSafeInteger(cursor)||cursor>to||cursor<from||cursor%width||(s.recovery_scan_start!=null&&Date.parse(s.recovery_scan_start)!==from))throw Error('Scan checkpoint scope changed');
 if(cursor===from)return {state:'complete',cursor};
 const start=Math.max(from,cursor-maxSlots*width);
 const proof=await calendar.expectedOpens({manifest:{...approval,inputTimezone:'UTC'},start,end:cursor,signal});
 if(signal?.aborted||proof?.calendarId!==approval.calendarId||typeof proof.evidence!=='string'||!proof.evidence.trim()||proof.evidence.length>240||!Array.isArray(proof.opens)||proof.opens.length>maxSlots||proof.opens.some((t,i)=>!Number.isSafeInteger(t)||t<start||t>=cursor||t%width||(i>0&&t<=proof.opens[i-1])))throw Error('Unverified scan calendar');
 const iso=t=>new Date(t).toISOString();
 const result=await query('SELECT psp_history_v2.scan_central_gap($1::bigint,$2::timestamptz,$3::timestamptz,$4::timestamptz,$5::jsonb,$6::text,$7::text) AS result',[approval.seriesId,iso(from),iso(start),iso(cursor),JSON.stringify(proof.opens.map(iso)),proof.evidence,approval.rightsEvidence]);
 const receipt=result?.rows?.[0]?.result;
 if(result?.rows?.length!==1||!receipt||!['scanned','stale-checkpoint'].includes(receipt.state))throw Error('Unknown gap scan receipt');
 return receipt;
}
