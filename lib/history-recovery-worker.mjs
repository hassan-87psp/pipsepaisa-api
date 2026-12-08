// Candidate recovery worker. No credentials, scheduler or default live provider.
// Repository adapter must implement atomic lease-checked insertion and settlement.
const fixedMinutes=Object.freeze({M1:1,M2:2,M3:3,M5:5,M10:10,M15:15,M30:30,M45:45,H1:60,H2:120,H3:180,H4:240,H6:360,H8:480,H12:720,D1:1440});
const terminal=new Set(['permanent','rate-limit','temporary']);
const positive=v=>typeof v==='number'&&Number.isFinite(v)&&v>0;
export async function runRecoveryOnce({repo,providers,authorize,now=Date.now,token,signal}={}){
 if(!repo?.claim||!repo?.settle||!repo?.commit||typeof authorize!=='function'||typeof token!=='function'||!providers||signal?.aborted)throw Error('Explicit recovery dependencies required');
 const lease=await repo.claim({now:now(),token:token()});if(!lease)return {state:'idle'};
 const {id,leaseToken,series,expectedOpens,gapStart,gapEnd,leaseUntil}=lease;
 const settle=(outcome,code)=>repo.settle({id,leaseToken,now:now(),outcome,code});
 if(!series||series.rightsState!=='approved'||!series.rightsEvidenceRef||!series.upstreamSource||['unknown','not-reported'].includes(series.upstreamSource)||!series.priceBasis||series.priceBasis==='unknown'||!series.calendarId||series.calendarId==='unknown'||series.sourceTimezone!=='UTC'||!Object.hasOwn(fixedMinutes,series.timeframe)||authorize(series)!==true){
  await settle('permanent','rights-or-provenance-unverified');return {state:'blocked'};
 }
 const width=fixedMinutes[series.timeframe]*60000;
 if(!['confirmed','provider-outage'].includes(lease.classification)||!Array.isArray(expectedOpens)||expectedOpens.length<1||expectedOpens.length>1000||!Number.isSafeInteger(gapStart)||!Number.isSafeInteger(gapEnd)||gapEnd<=gapStart||!Number.isSafeInteger(leaseUntil)||expectedOpens.some((t,i)=>!Number.isSafeInteger(t)||t<gapStart||t>=gapEnd||t%width!==0||(i>0&&t<=expectedOpens[i-1]))){
  await settle('permanent','invalid-recovery-range');return {state:'blocked'};
 }
 const provider=Object.hasOwn(providers,series.collectionProvider)?providers[series.collectionProvider]:null;
 if(!provider||typeof provider.readRange!=='function'){await settle('permanent','provider-not-enabled');return {state:'blocked'};}
 if(now()>=leaseUntil){return {state:'lease-expired'};}
 const timeout=Math.min(20000,leaseUntil-now()-1000);if(timeout<=0)return {state:'lease-expired'};
 try{
  const requestSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout);
  const result=await provider.readRange({series,start:gapStart,end:gapEnd,expectedOpens:[...expectedOpens],limit:expectedOpens.length,signal:requestSignal});
  if(requestSignal.aborted||now()>=leaseUntil)return {state:'lease-expired'};
  if(terminal.has(result?.outcome)){await settle(result.outcome,'provider-'+result.outcome);return {state:result.outcome};}
  if(result?.outcome!=='returned'||!Array.isArray(result.candles)||result.candles.length>expectedOpens.length)throw Error('invalid-response');
  const wanted=new Set(expectedOpens),seen=new Set(),rows=[];
  const identity=['collectionProvider','upstreamSource','instrument','sourceSymbol','timeframe','priceBasis','volumeType','calendarId','sourceTimezone'];
  for(const c of result.candles){
   if(!c||identity.some(k=>c[k]!==series[k])||!wanted.has(c.openTime)||seen.has(c.openTime)||!Number.isSafeInteger(c.endTime)||c.endTime!==c.openTime+width||c.endTime>now()||c.closed!==true||c.incomplete!==false||![c.open,c.high,c.low,c.close].every(positive)||c.high<Math.max(c.open,c.low,c.close)||c.low>Math.min(c.open,c.high,c.close)||typeof c.revision!=='string'||!c.revision.length||c.revision.length>160)throw Error('invalid-candle');
   if(['unknown','none'].includes(series.volumeType)?c.volume!==null:!(Number.isFinite(c.volume)&&c.volume>=0))throw Error('invalid-volume');
   seen.add(c.openTime);rows.push(c);
  }
  if(now()>=leaseUntil||signal?.aborted)return {state:'lease-expired'};
  // A lost connection may mean commit succeeded; do not settle a potentially consumed lease.
  try{const receipt=await repo.commit({id,leaseToken,now:now(),series,rows,outcome:'returned'});return {state:receipt?.state==='retry'?'partial':receipt?.state==='terminal'?'terminal':'committed',returned:rows.length,receipt};}
  catch{return {state:'commit-unknown'};}
 }catch(error){
  if(now()>=leaseUntil||signal?.aborted)return {state:'lease-expired'};
  const status=error?.status??error?.response?.status;
  if(status===429){await settle('rate-limit','provider-rate-limit');return {state:'rate-limit'};}
  await settle('temporary','recovery-validation-or-transport-failure');return {state:'retry'};
 }
}
