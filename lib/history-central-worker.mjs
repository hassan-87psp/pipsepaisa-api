// Server worker candidate. Explicit trusted dependencies only; never a browser entry point.
import {randomUUID} from 'node:crypto';
import {runCentralBackfillPage,enqueueCentralBackfillGap} from './history-central-backfill.mjs';
const widths={M1:60,M2:120,M3:180,M5:300,M10:600,M15:900,M30:1800,M45:2700,H1:3600,H2:7200,H3:10800,H4:14400,H6:21600,H8:28800,H12:43200};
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
   const r=await runCentralBackfillPage({owner,manifest,repo,authorize,providers,calendars,start,end,limit:pageSlots,clock,signal:requestSignal});
   if(requestSignal.aborted||clock()>=leaseUntil){outcomes.push({id,state:'lease-expired'});continue;}
   if(r.nextStart===end&&['committed-window','confirmed-closure'].includes(r.state)){
    decision={state:'advance',nextStart:end,returned:r.returned,calendarEvidence:r.calendarEvidence,expectedOpens:r.expectedOpens,jobId:r.jobId??null};
   }else if(r.missingOpens?.length){
    const g=await enqueueCentralBackfillGap({query,manifest,result:r});
    decision={state:'gap',gapId:g.gapId,code:'missing-expected-opens'};
   }else{decision={state:'retry',code:'unverified-coverage'};}
  }catch{decision={state:'retry',code:'page-or-provider-failure'};}
  if(requestSignal.aborted||clock()>=leaseUntil){outcomes.push({id,state:'lease-expired'});continue;}
  // Never settle twice on an ambiguous database connection failure.
  try{await settle(decision);outcomes.push({id,state:decision.state});}
  catch{outcomes.push({id,state:'settlement-unknown'});}
 }
 return outcomes;
}
