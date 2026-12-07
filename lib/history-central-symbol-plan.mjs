// Server-side planner. Source availability and rights are reviewed inputs, never inferred.
export const EXISTING_ARCHIVE_SYMBOLS=Object.freeze(['XAUUSD','EURUSD','BTCUSD','ETHUSD','US30','XRPUSD','LTCUSD','SOLUSD','BNBUSD']);
export const ACQUISITION_PRIORITY=Object.freeze(['XAUUSD','XAGUSD','EURUSD','GBPUSD','USDJPY','USDCHF','AUDUSD','USDCAD','NZDUSD']);
const widths=Object.freeze({M1:60,M2:120,M3:180,M5:300,M10:600,M15:900,M30:1800,M45:2700,H1:3600,H2:7200,H3:10800,H4:14400,H6:21600,H8:28800,H12:43200,D1:86400});
const frameRank=Object.freeze(['M1','M5','M15','M30','H1','H4','D1']);
const units=new Set(['year','month','week','day','full']);
const validSymbol=s=>typeof s==='string'&&/^[A-Z0-9._-]{1,32}$/.test(s);
const known=s=>typeof s==='string'&&s.trim()===s&&s.length>0&&!['unknown','not-reported'].includes(s);
const priority=s=>{const rank=ACQUISITION_PRIORITY.indexOf(s);return rank<0?ACQUISITION_PRIORITY.length:rank;};
function periodStart(ms,unit){
 const d=new Date(ms),y=d.getUTCFullYear(),m=d.getUTCMonth(),day=d.getUTCDate();
 if(unit==='year')return Date.UTC(y,0,1);
 if(unit==='month')return Date.UTC(y,m,1);
 if(unit==='day')return Date.UTC(y,m,day);
 if(unit==='week')return Date.UTC(y,m,day-(d.getUTCDay()+6)%7);
 throw Error('Invalid acquisition batch unit');
}
function windows(start,end,unit,width){
 if(unit==='full')return [{start,end}];
 const result=[];let cursor=end;
 while(cursor>start){
  const boundary=periodStart(cursor-1,unit);
  const lower=Math.max(start,Math.ceil(boundary/width)*width);
  if(lower>=cursor)throw Error('Unaligned historical batch boundary');
  result.push({start:lower,end:cursor});cursor=lower;
 }
 return result;
}
export function planSymbolBackfills({symbols,series,approvals,from=Date.UTC(2000,0,1),to,clock=Date.now,pageSlots=1000}={}){
 if(!Array.isArray(symbols)||!symbols.length||symbols.length>500||symbols.some(s=>!validSymbol(s))||new Set(symbols).size!==symbols.length||!Array.isArray(series)||series.length>5000||!Array.isArray(approvals)||approvals.length>5000||!Number.isSafeInteger(from)||from<Date.UTC(2000,0,1)||!Number.isSafeInteger(to)||to<=from||to>clock()||!Number.isInteger(pageSlots)||pageSlots<1||pageSlots>1000)throw Error('Invalid reviewed symbol inventory');
 const byId=new Map();
 for(const a of approvals){
  if(!Number.isSafeInteger(a?.seriesId)||a.seriesId<1||byId.has(a.seriesId)||!known(a.rightsEvidence)||!known(a.availabilityEvidence)||!known(a.revision)||a.revision.length>120||!Number.isSafeInteger(a.firstAvailable)||!Number.isSafeInteger(a.lastAvailableEnd)||a.firstAvailable>=a.lastAvailableEnd||a.lastAvailableEnd>clock()||!units.has(a.batchUnit??'year'))throw Error('Invalid reviewed source approval');
  byId.set(a.seriesId,a);
 }
 const seen=new Set(),jobs=[],coverage=[];
 const orderedSymbols=[...symbols].sort((a,b)=>priority(a)-priority(b)||a.localeCompare(b));
 for(const symbol of orderedSymbols){
  const candidates=series.filter(s=>s?.instrument===symbol).sort((a,b)=>{
   const ar=frameRank.indexOf(a.timeframe),br=frameRank.indexOf(b.timeframe);
   return (ar<0?frameRank.length:ar)-(br<0?frameRank.length:br)||String(a.timeframe).localeCompare(String(b.timeframe));
  });
  let planned=0;
  for(const s of candidates){
   if(!Number.isSafeInteger(s.id)||s.id<1||seen.has(s.id))throw Error('Invalid series identity');seen.add(s.id);
   const a=byId.get(s.id),width=Object.hasOwn(widths,s.timeframe)?widths[s.timeframe]*1000:0;
   if(!a||!width||s.rights_state!=='approved'||s.rights_evidence_ref!==a.rightsEvidence||s.origin!=='native'||s.source_timezone!=='UTC'||![s.collection_provider,s.upstream_source,s.source_symbol,s.price_basis,s.calendar_id].every(known))continue;
   const start=Math.ceil(Math.max(from,a.firstAvailable)/width)*width;
   const end=Math.floor(Math.min(to,a.lastAvailableEnd)/width)*width;
   if(end<=start)continue;
   const batchUnit=a.batchUnit??'year';
   for(const window of windows(start,end,batchUnit,width)){
    jobs.push({seriesId:s.id,symbol,timeframe:s.timeframe,revision:a.revision,start:window.start,end:window.end,verifiedStart:a.firstAvailable,verifiedEnd:a.lastAvailableEnd,pageSlots,rightsEvidence:a.rightsEvidence,availabilityEvidence:a.availabilityEvidence,batchUnit,enabled:false});planned++;
    if(jobs.length>5000)throw Error('Acquisition plan exceeds enrollment limit');
   }
  }
  coverage.push({symbol,planned,state:planned?'planned-disabled':'no-approved-range'});
 }
 return {jobs,coverage};
}
