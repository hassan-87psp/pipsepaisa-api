// Read-only inventory of exactly the same recent catalogue used by Advanced Charts.
// No candle download, source activation, storage mutation or provider rights inference.
import {writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {HISTORICAL_PROVIDER_REGISTRY,HISTORICAL_TIMEFRAMES} from '../lib/history-provider-registry.mjs';
import {ACQUISITION_PRIORITY} from '../lib/history-central-symbol-plan.mjs';
export function buildAvailabilityInventory(rows,{capturedAt,registry=HISTORICAL_PROVIDER_REGISTRY}={}){
 if(!Array.isArray(rows)||!rows.length||rows.length>4096||!Number.isFinite(Date.parse(capturedAt)))throw Error('Invalid catalogue snapshot');
 const seen=new Set();
 const instruments=rows.map(row=>{
  if(!row||typeof row.name!=='string'||! /^[A-Z0-9._-]{1,32}$/.test(row.name)||seen.has(row.name)||row.type!=null&&typeof row.type!=='string')throw Error('Invalid catalogue identity');
  seen.add(row.name);
  const symbol=row.name;
  const candidates=registry.filter(r=>r.instrument===symbol);
  const priority=ACQUISITION_PRIORITY.indexOf(symbol);
  return {symbol,provider:'biquote',providerSymbol:symbol,reportedType:row.type??null,priority:priority>=0?priority+1:null,listingState:'recent-catalogue-listed',timeframes:HISTORICAL_TIMEFRAMES.map(timeframe=>{
   const sources=candidates.filter(r=>r.nativeTimeframe===timeframe);
   return {timeframe,state:sources.some(r=>r.activationStatus==='enabled'&&r.rightsStatus==='approved')?'import-pending':sources.length?'permission-blocked':'under-verification',sources:sources.map(r=>({provider:r.providerId,providerSymbol:r.sourceSymbol,rights:r.rightsStatus,claimedEarliest:r.claimedEarliestDate,observedEarliest:r.observedEarliestDate,observedLatest:r.observedLatestDate,observedRows:r.observedRows,availabilityEvidence:r.availabilityEvidenceRef}))};
  })};
 });
 instruments.sort((a,b)=>(a.priority??100)-(b.priority??100)||a.symbol.localeCompare(b.symbol));
 return {capturedAt,catalogueEndpoint:'https://biquote.io/api/symbols?quotedWithinDays=7',listingOnly:true,centralImportAuthorized:false,count:instruments.length,instruments};
}
export async function fetchAvailabilityInventory({fetcher=fetch}={}){
 const response=await fetcher('https://biquote.io/api/symbols?quotedWithinDays=7',{signal:AbortSignal.timeout(15000),redirect:'error'});
 if(!response.ok)throw Error('Catalogue HTTP '+response.status);
 const reader=response.body.getReader();let chunks=[],size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>4000000)throw Error('Catalogue size limit');chunks.push(value);}}finally{await reader.cancel();}
 return buildAvailabilityInventory(JSON.parse(Buffer.concat(chunks).toString('utf8')),{capturedAt:new Date().toISOString()});
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const out=await fetchAvailabilityInventory();
 await writeFile('history-catalogue-inventory.json',JSON.stringify(out,null,2)+'\n',{mode:0o600});
 console.log('CATALOGUE_INVENTORY',JSON.stringify({capturedAt:out.capturedAt,count:out.count,centralImportAuthorized:false}));
}
