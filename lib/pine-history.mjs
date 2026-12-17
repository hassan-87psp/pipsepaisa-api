// Read-only Pine history; the existing provider/authorized archive own all I/O.
// Keep this function self-contained: renderWorkspace embeds it in the chart sandbox.
export async function loadPineHistory({feed,archiveOlder,symbol,res,base,maxBars=5000,pageSize=1000,signal,previous,now=Date.now}){
 const cutoff=now(),width=base*1000,calendar=res==='W'||res==='M',limit=Math.min(5000,maxBars),page=Math.min(1000,pageSize);
 if(!Number.isSafeInteger(width)||width<=0||!Number.isSafeInteger(limit)||limit<1||!Number.isSafeInteger(page)||page<1)throw Error('Invalid Pine history limits');
 const cancelled=()=>{if(signal?.aborted)throw Error('Cancelled');};
 const valid=(rows,before=Infinity)=>{
  if(!Array.isArray(rows)||rows.length>page||rows.some(r=>r.provider!=='biquote'||r.instrument!=='BIQUOTE:'+symbol||r.symbol!==symbol||r.resolution!==res||r.priceBasis!=='provider-ohlc'||!Number.isSafeInteger(r.openTime)||(calendar?r.openTime%86400000!==0||!(r.closeTime>r.openTime)||r.closeTime>r.openTime+width+3*86400000:r.openTime%width!==0||r.closeTime!==r.openTime+width-1)||r.closeTime>=before))throw Error('Invalid Pine history identity or boundary: '+symbol);
  return rows.filter(r=>r.isOpen===false&&(calendar||!r.partial)&&r.closeTime<cutoff).sort((a,b)=>a.openTime-b.openTime);
 };
 const raw=await feed.candles(symbol,res,page,signal);cancelled();
 let rows=valid(raw);
 // The provider's current candle seeds the developing requested value; it is never treated as confirmed history.
 const open=raw.filter(r=>r.openTime<=cutoff&&r.closeTime>=cutoff&&[r.open,r.high,r.low,r.close].every(Number.isFinite)).at(-1)??null;if(!rows.length)throw Error('Authorized closed history unavailable: '+symbol);
 const source=r=>r.source??'not-reported',same=(a,b)=>source(a)===source(b)&&['open','high','low','close'].every(k=>a[k]===b[k]);
 const unique=new Map(rows.map(r=>[r.openTime,r]));let checkedAt=0;
 // Reuse deep history only when refreshed closed bars prove exact overlap.
 if(previous?.raw?.length){
  const old=new Map(previous.raw.map(r=>[r.openTime,r]));
  const overlap=rows.filter(r=>old.has(r.openTime));
  if(overlap.length&&overlap.every(r=>same(r,old.get(r.openTime)))&&previous.raw.every(r=>source(r)===source(rows[0]))){
   for(const r of previous.raw)if(r.openTime<rows[0].openTime&&r.closeTime<cutoff)unique.set(r.openTime,r);
   checkedAt=previous.checkedAt??0;
  }
 }
 rows=[...unique.values()].sort((a,b)=>a.openTime-b.openTime).slice(-limit);
 if(rows.length>=limit||cutoff-checkedAt<300000&&checkedAt>0)return {raw:rows,checkedAt,open};
 // Maximum eight older pages, each at most 1,000. Prefer matching authorized
 // archive anchors; a bounded REST time window is the same provider fallback.
 // An interrupted deep read is reported as incomplete, so the caller asks again instead of trusting a shorter history.
 let complete=true;
 for(let attempt=0;attempt<8&&rows.length<limit&&!calendar;attempt++){
  if(signal?.aborted&&signal.reason?.name==='TimeoutError'){complete=false;break;}cancelled();const anchor=rows[0],before=anchor.openTime,count=Math.min(page,limit-rows.length);let older=[];
  if(archiveOlder){try{older=await archiveOlder(anchor,res,count,signal);}catch(e){if(signal?.aborted&&signal.reason?.name!=='TimeoutError')throw e;}}
  if(signal?.aborted){if(signal.reason?.name==='TimeoutError'){complete=false;break;}cancelled();}
  if(!older.length){try{older=await feed.candles(symbol,res,count,signal,{before,span:page});}catch(e){if(signal?.aborted&&signal.reason?.name!=='TimeoutError')throw e;complete=false;break;}}
  if(signal?.aborted){if(signal.reason?.name==='TimeoutError'){complete=false;break;}cancelled();}
  older=valid(older,before);
  if(older.length>count||older.some(r=>source(r)!==source(anchor)))throw Error('Pine history source or page mismatch: '+symbol);
  if(!older.length)break;
  rows=[...new Map([...older,...rows].map(r=>[r.openTime,r])).values()].sort((a,b)=>a.openTime-b.openTime).slice(-limit);
 }
 return {raw:rows,checkedAt:complete?cutoff:0,open,complete};
}
