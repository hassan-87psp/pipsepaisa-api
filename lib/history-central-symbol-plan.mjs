// Server-side planner. Source availability and rights must be supplied by a reviewed catalog, not inferred.
export const EXISTING_ARCHIVE_SYMBOLS=Object.freeze(['XAUUSD','EURUSD','BTCUSD','ETHUSD','US30','XRPUSD','LTCUSD','SOLUSD','BNBUSD']);
const widths=Object.freeze({M1:60,M2:120,M3:180,M5:300,M10:600,M15:900,M30:1800,M45:2700,H1:3600,H2:7200,H3:10800,H4:14400,H6:21600,H8:28800,H12:43200});
const validSymbol=s=>typeof s==='string'&&/^[A-Z0-9._-]{1,32}$/.test(s);
const known=s=>typeof s==='string'&&s.trim()===s&&s.length>0&&!['unknown','not-reported'].includes(s);
export function planSymbolBackfills({symbols,series,approvals,from=Date.UTC(2000,0,1),to,clock=Date.now,pageSlots=1000}={}){
 if(!Array.isArray(symbols)||!symbols.length||symbols.length>500||symbols.some(s=>!validSymbol(s))||new Set(symbols).size!==symbols.length||!Array.isArray(series)||series.length>5000||!Array.isArray(approvals)||approvals.length>5000||!Number.isSafeInteger(from)||from<Date.UTC(2000,0,1)||!Number.isSafeInteger(to)||to<=from||to>clock()||!Number.isInteger(pageSlots)||pageSlots<1||pageSlots>1000)throw Error('Invalid reviewed symbol inventory');
 const byId=new Map();
 for(const a of approvals){if(!Number.isSafeInteger(a?.seriesId)||a.seriesId<1||byId.has(a.seriesId)||!known(a.rightsEvidence)||!known(a.availabilityEvidence)||!known(a.revision)||a.revision.length>120||!Number.isSafeInteger(a.firstAvailable)||!Number.isSafeInteger(a.lastAvailableEnd)||a.firstAvailable>=a.lastAvailableEnd)throw Error('Invalid reviewed source approval');byId.set(a.seriesId,a);}
 const seen=new Set(),jobs=[],coverage=[];
 for(const symbol of [...symbols].sort((a,b)=>a==='XAUUSD'?-1:b==='XAUUSD'?1:a.localeCompare(b))){
  const candidates=series.filter(s=>s?.instrument===symbol);
  let planned=0;
  for(const s of candidates){
   if(!Number.isSafeInteger(s.id)||s.id<1||seen.has(s.id))throw Error('Invalid series identity');seen.add(s.id);
   const a=byId.get(s.id),w=Object.hasOwn(widths,s.timeframe)?widths[s.timeframe]*1000:0;
   if(!a||!w||s.rights_state!=='approved'||s.rights_evidence_ref!==a.rightsEvidence||s.origin!=='native'||s.source_timezone!=='UTC'||![s.collection_provider,s.upstream_source,s.source_symbol,s.price_basis,s.calendar_id].every(known))continue;
   const start=Math.ceil(Math.max(from,Date.UTC(2000,0,1)+1,a.firstAvailable)/w)*w;
   const end=Math.floor(Math.min(to,a.lastAvailableEnd)/w)*w;
   if(end<=start)continue;
   jobs.push({seriesId:s.id,symbol,timeframe:s.timeframe,revision:a.revision,start,end,pageSlots,rightsEvidence:a.rightsEvidence,availabilityEvidence:a.availabilityEvidence,enabled:false});planned++;
  }
  coverage.push({symbol,planned,state:planned?'planned-disabled':'no-approved-range'});
 }
 return {jobs,coverage};
}
