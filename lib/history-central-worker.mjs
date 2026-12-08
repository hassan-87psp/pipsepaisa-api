// Server worker candidate. Explicit trusted dependencies only; never a browser entry point.
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {runCentralBackfillPage,enqueueCentralBackfillGap} from './history-central-backfill.mjs';
const widths={M1:60,M2:120,M3:180,M5:300,M10:600,M15:900,M30:1800,M45:2700,H1:3600,H2:7200,H3:10800,H4:14400,H6:21600,H8:28800,H12:43200,D1:86400};
export async function runCentralHistoryWorker({queue,repo,query,owner,authorize,providers,calendars,clock=Date.now,token=randomUUID,signal,maxPages=1}={}){
 if(!queue?.claim||!queue?.settle||!repo?.series||typeof query!=='function'||typeof authorize!=='function'||!providers||!calendars||!owner||!Number.isInteger(maxPages)||maxPages<1||maxPages>10)throw Error('Explicit worker dependencies required');
 const outcomes=[];
 for(let n=0;n<maxPages&&!signal?.aborted;n++){
  const lease=await queue.claim({token:token(),now:clock()});
  if(!lease)break;
  const {id,leaseToken,leaseUntil,manifest,start,targetEnd,pageSlots}=lease;
  const settle=outcome=>queue.settle({id,leaseToken,now:clock(),...outcome});
  const width=Object.hasOwn(widths,manifest?.timeframe)?widths[manifest.timeframe]*1000:0;
  if(!width||!Number.isSafeInteger(start)||!Number.isSafeInteger(targetEnd)||start>=targetEnd||start%width||targetEnd%width||!Number.isInteger(pageSlots)||pageSlots<1||pageSlots>1000||!Number.isSafeInteger(leaseUntil)){
   await settle({state:'blocked',code:'invalid-job'});outcomes.push({id,state:'blocked'});continue;
  }
  const end=Math.min(targetEnd,start+width*pageSlots,Math.floor(clock()/width)*width);
  const remaining=leaseUntil-clock()-1000;
  if(remaining<=0){outcomes.push({id,state:'lease-expired'});continue;}
  if(end<=start){await settle({state:'retry',code:'not-closed'});outcomes.push({id,state:'retry'});continue;}
  const deadline=AbortSignal.timeout(Math.min(remaining,45000)),requestSignal=signal?AbortSignal.any([signal,deadline]):deadline;
  let decision;
  try{
   const r=await runCentralBackfillPage({owner,manifest,repo,authorize,providers,calendars,start,end,limit:pageSlots,clock,signal:requestSignal,onPhase:queue.phase?phase=>queue.phase({id,leaseToken,now:clock(),phase}):undefined});
   if(requestSignal.aborted||clock()>=leaseUntil){outcomes.push({id,state:'lease-expired'});continue;}
   if(r.nextStart===end&&['committed-window','confirmed-closure'].includes(r.state)){
    decision={state:'advance',nextStart:end,returned:r.returned,calendarEvidence:r.calendarEvidence,expectedOpens:r.expectedOpens,jobId:r.jobId??null};
   }else if(r.missingOpens?.length){
    const g=await enqueueCentralBackfillGap({query,manifest,result:r});
    decision={state:'gap',gapId:g.gapId,code:'missing-expected-opens',returned:r.returned,jobId:r.jobId??null};
   }else{decision={state:'retry',code:'unverified-coverage'};}
  }catch{decision={state:'retry',code:'page-or-provider-failure'};}
  if(requestSignal.aborted||clock()>=leaseUntil){outcomes.push({id,state:'lease-expired'});continue;}
  // Never settle twice on an ambiguous database connection failure.
  try{await settle(decision);outcomes.push({id,state:decision.state});}
  catch{outcomes.push({id,state:'settlement-unknown'});}
 }
 return outcomes;
}

// Independent workers share the durable SQL lease queue. The database, not process memory,
// prevents overlapping ranges and duplicate series claims across hosts or restarts.
export async function runCentralHistoryWorkerPool({concurrency=1,maxPages=1,...args}={}){
 if(!Number.isInteger(concurrency)||concurrency<1||concurrency>4||!Number.isInteger(maxPages)||maxPages<1||maxPages>10)throw Error('Bounded acquisition pool required');
 const count=Math.min(concurrency,maxPages),base=Math.floor(maxPages/count),extra=maxPages%count;
 const groups=await Promise.all(Array.from({length:count},(_,i)=>runCentralHistoryWorker({...args,maxPages:base+(i<extra?1:0)})));
 return groups.flat();
}

// Serialize each approved provider's requests across parallel workers. No URL or
// credentials are accepted here; trusted server adapters own those details.
export function createProviderRequestGate(providers,limits,{clock=Date.now,wait=sleep,reserve,defer}={}){
 if(!providers||typeof providers!=='object'||!limits||typeof limits!=='object'||typeof clock!=='function'||typeof wait!=='function'||(reserve!==undefined&&typeof reserve!=='function')||(defer!==undefined&&typeof defer!=='function'))throw Error('Trusted provider gate required');
 const wrapped=Object.create(null);
 for(const [id,provider] of Object.entries(providers)){
  const minIntervalMs=limits[id];
  if(!Number.isInteger(minIntervalMs)||minIntervalMs<0||minIntervalMs>60000||!provider||typeof provider!=='object')throw Error('Provider interval missing or invalid');
  let tail=Promise.resolve(),nextAt=0;
  const gate=method=>async args=>{
   const run=tail.catch(()=>{}).then(async()=>{
    if(args?.signal?.aborted)throw Error('Provider request cancelled');
    const delay=Math.max(0,nextAt-clock());
    if(delay)await wait(delay,undefined,{signal:args?.signal});
    if(args?.signal?.aborted)throw Error('Provider request cancelled');
    if(reserve){
     // Reserve in PostgreSQL immediately before the request; all processes share
     // the database clock. A failed or ambiguous receipt never permits HTTP.
     for(;;){
      const delay=await reserve(id,minIntervalMs);
      if(!Number.isInteger(delay)||delay<0||delay>60000)throw Error('Invalid provider admission receipt');
      if(args?.signal?.aborted)throw Error('Provider request cancelled');
      if(delay===0)break;
      await wait(delay,undefined,{signal:args?.signal});
     }
    }
    nextAt=clock()+minIntervalMs;
    try{
     const result=await provider[method].call(provider,args);
     if(result?.outcome==='rate-limit'){
      const delay=providerRetryDelay(result.retryAfter,clock());
      if(defer)await defer(id,delay);
      nextAt=Math.max(nextAt,clock()+delay);
     }
     return result;
    }
    catch(error){
     const status=error?.status??error?.response?.status;
     if(status===429||status===503){
      const header=error?.retryAfter??error?.response?.headers?.get?.('retry-after');
      const delay=providerRetryDelay(header,clock());
      if(defer)await defer(id,delay);
      nextAt=Math.max(nextAt,clock()+delay);
     }
     throw error;
    }
   });
   tail=run.catch(()=>{});return run;
  };
  wrapped[id]={...provider};
  for(const method of ['readPage','readRange'])if(typeof provider[method]==='function')wrapped[id][method]=gate(method);
 }
 return Object.freeze(wrapped);
}

 // Trusted adapters must throw an HTTP error with numeric status and optional Retry-After.
export function providerRetryDelay(header,now=Date.now()){
 let ms=30000;
 if(typeof header==='string'&&/^\d{1,12}$/.test(header.trim()))ms=Number(header.trim())*1000;
 else if(typeof header==='string'&&Number.isFinite(Date.parse(header)))ms=Date.parse(header)-now;
 return Math.max(1000,ms);
}
