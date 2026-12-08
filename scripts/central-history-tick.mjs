// Private server-only scheduler entry. No public endpoint or default provider activation.
import {createCentralBackfillQueue} from '../lib/history-central-queue-postgres.mjs';
import {createPostgresHistoryImportRepository} from '../lib/history-import-postgres-repository.mjs';
import {runCentralHistoryWorkerPool,createProviderRequestGate} from '../lib/history-central-worker.mjs';
import {createCentralRecoveryRepository,scanCentralHistoryPage} from '../lib/history-central-recovery-postgres.mjs';
import {runRecoveryOnce} from '../lib/history-recovery-worker.mjs';
import {HISTORICAL_PROVIDER_REGISTRY,assertApprovedHistoricalSource} from '../lib/history-provider-registry.mjs';
import {randomUUID} from 'node:crypto';
const text=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max&&v.trim()===v;
const identity={provider:'collection_provider',upstreamSource:'upstream_source',instrument:'instrument',sourceSymbol:'source_symbol',timeframe:'timeframe',priceBasis:'price_basis',volumeType:'volume_type',sourceTimezone:'source_timezone',calendarId:'calendar_id'};
const matches=(source,approval,db=false)=>Object.entries(identity).every(([key,column])=>source?.[db?column:key==='sourceTimezone'?'inputTimezone':key]===approval[key]);
export async function runScheduledHistoryTick({enabled,config,connect,signal,registry=HISTORICAL_PROVIDER_REGISTRY}={}){
 if(enabled!==true)return {state:'disabled',processed:0,counts:{}};
 if(signal?.aborted)throw Error('Scheduler cancelled');
 if(!config||!text(config.owner,128)||!text(config.restoreEvidence,240)||!Array.isArray(config.approvedSeries)||config.approvedSeries.length<1||config.approvedSeries.length>500||!Number.isInteger(config.maxPages)||config.maxPages<1||config.maxPages>10||typeof connect!=='function')throw Error('Approved scheduler configuration required');
 const maxRecoveryPages=config.maxRecoveryPages??0;
 const concurrency=config.concurrency??1,providerMinIntervalMs=config.providerMinIntervalMs??1000;
 if(!Number.isInteger(maxRecoveryPages)||maxRecoveryPages<0||maxRecoveryPages>3||!Number.isInteger(concurrency)||concurrency<1||concurrency>4||!Number.isInteger(providerMinIntervalMs)||providerMinIntervalMs<1000||providerMinIntervalMs>60000)throw Error('Invalid acquisition budget');
 const approvals=new Map();
 for(const a of config.approvedSeries){
  if(!Number.isSafeInteger(a?.seriesId)||a.seriesId<1||approvals.has(a.seriesId)||!text(a.rightsEvidence,512)||!text(a.availabilityEvidence,1000)||Object.keys(identity).some(k=>!text(a[k],240)))throw Error('Invalid explicit series approval');
  const source=assertApprovedHistoricalSource(registry,a);
  approvals.set(a.seriesId,Object.freeze({...a,maxBarsPerRequest:source.collectionLimits.maxBarsPerRequest,requestsPerMinute:source.collectionLimits.requestsPerMinute}));
 }
 const scanWidths={M1:60000,M2:120000,M3:180000,M5:300000,M10:600000,M15:900000,M30:1800000,M45:2700000,H1:3600000,H2:7200000,H3:10800000,H4:14400000,H6:21600000,H8:28800000,H12:43200000,D1:86400000};
 const scans=config.gapScans??[];
 if(!Array.isArray(scans)||scans.length>3||new Set(scans.map(s=>s?.seriesId)).size!==scans.length)throw Error('Invalid gap scan budget');
 for(const s of scans){
  const a=approvals.get(s?.seriesId),r=a&&assertApprovedHistoricalSource(registry,a);
  if(!r||!Number.isSafeInteger(s.from)||!Number.isSafeInteger(s.to)||s.from<Date.parse(r.observedEarliestDate)||!Object.hasOwn(scanWidths,a.timeframe)||s.to>Date.parse(r.observedLatestDate)+scanWidths[a.timeframe]||s.to<=s.from||s.to>Date.now()||!Number.isInteger(s.maxSlots)||s.maxSlots<1||s.maxSlots>Math.min(1000,a.maxBarsPerRequest))throw Error('Gap scan outside approved observed source range');
 }
 const conn=await connect({signal});
 try{
  if(typeof conn?.query!=='function'||!conn.providers||!conn.calendars||typeof conn.close!=='function')throw Error('Trusted runtime dependencies required');
  for(const a of approvals.values()){
   if(!Object.hasOwn(conn.providers,a.provider)||typeof conn.providers[a.provider]?.readPage!=='function'||!Object.hasOwn(conn.calendars,a.calendarId)||typeof conn.calendars[a.calendarId]?.expectedOpens!=='function')throw Error('Approved source adapter missing');
  }
  if(maxRecoveryPages>0)for(const a of approvals.values())if(typeof conn.providers[a.provider]?.readRange!=='function')throw Error('Approved recovery adapter missing');
  const intervals=Object.create(null),selected=Object.create(null);
  for(const a of approvals.values()){
   selected[a.provider]=conn.providers[a.provider];
   intervals[a.provider]=Math.max(intervals[a.provider]??0,providerMinIntervalMs,Math.ceil(60000/a.requestsPerMinute));
  }
  const query=(sql,params)=>conn.query(sql,params);
  const gatedProviders=createProviderRequestGate(selected,intervals,{reserve:async(provider,minInterval)=>{
   const r=await query('SELECT psp_history_v2.reserve_provider_request($1::text,$2::integer) AS result',[provider,minInterval]);
   if(r?.rows?.length!==1||!Number.isInteger(r.rows[0].result))throw Error('Missing provider admission receipt');
   return r.rows[0].result;
  },defer:async(provider,delay)=>{
   const r=await query('SELECT psp_history_v2.defer_provider_request($1::text,$2::bigint) AS result',[provider,delay]);
   if(r?.rows?.length!==1||r.rows[0].result!==true)throw Error('Missing provider cooldown receipt');
  }});
  const repo=createPostgresHistoryImportRepository({query});
  const scanCounts={};
  for(const s of scans){
   if(signal?.aborted)break;
   const a=approvals.get(s.seriesId);
   const receipt=await scanCentralHistoryPage({query,repo,approval:a,calendar:conn.calendars[a.calendarId],from:s.from,to:s.to,maxSlots:s.maxSlots,signal});
   scanCounts[receipt.state]=(scanCounts[receipt.state]??0)+1;
  }
  const baseQueue=createCentralBackfillQueue({query});
  // Database query is never invoked from a client; production roles remain private.
  const queue={claim:async args=>{
   const lease=await baseQueue.claim(args);
   if(!lease)return null;
   const a=approvals.get(lease.manifest?.seriesId);
   if(!a||!matches(lease.manifest,a)||!Number.isInteger(lease.pageSlots)||lease.pageSlots>a.maxBarsPerRequest){
    await baseQueue.settle({id:lease.id,leaseToken:lease.leaseToken,now:Date.now(),state:'blocked',code:'runtime-approval-missing'});
    return null;
   }
   return lease;
  },phase:baseQueue.phase,settle:baseQueue.settle};
  const authorize=async({owner,manifest,series})=>{
   const a=approvals.get(manifest.seriesId);
   return owner===config.owner&&!!a&&matches(manifest,a)&&matches(series,a,true)&&series.rights_state==='approved'&&series.rights_evidence_ref===a.rightsEvidence;
  };
  const outcomes=await runCentralHistoryWorkerPool({queue,repo,query,owner:config.owner,authorize,providers:gatedProviders,calendars:conn.calendars,maxPages:config.maxPages,concurrency,signal});
  const counts={};for(const {state} of outcomes)counts[state]=(counts[state]??0)+1;
  const recoveryCounts={};
  if(maxRecoveryPages>0&&!signal?.aborted){
   const recovery=createCentralRecoveryRepository({query,approvedSeries:[...approvals.keys()]});
   await query('SELECT psp_history_v2.retire_expired_gaps(clock_timestamp())',[]);
   for(let i=0;i<maxRecoveryPages&&!signal?.aborted;i++){
    const result=await runRecoveryOnce({repo:recovery,providers:gatedProviders,token:randomUUID,signal,authorize:s=>{
     const a=approvals.get(s.id);
     return !!a&&a.provider===s.collectionProvider&&a.upstreamSource===s.upstreamSource&&a.instrument===s.instrument&&a.sourceSymbol===s.sourceSymbol&&a.timeframe===s.timeframe&&a.priceBasis===s.priceBasis&&a.volumeType===s.volumeType&&a.sourceTimezone===s.sourceTimezone&&a.calendarId===s.calendarId&&a.rightsEvidence===s.rightsEvidenceRef;
    }});
    recoveryCounts[result.state]=(recoveryCounts[result.state]??0)+1;
    if(['idle','commit-unknown'].includes(result.state))break;
   }
  }
  return {state:signal?.aborted?'cancelled':'finished',processed:outcomes.length,counts,...(scans.length?{scanCounts}:{}),...(maxRecoveryPages?{recoveryCounts}:{})};
 }finally{if(typeof conn?.close==='function')await conn.close();}
}
