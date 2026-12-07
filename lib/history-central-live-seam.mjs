// Server-side historical/live boundary. An exact overlapping closed bar is mandatory.
// Separate providers, undocumented identities or discrepant prices never become one continuous series.
import {readCentralResolution} from './history-central-resolution-reader.mjs';
import {resolutions} from './historical-candle-aggregation.mjs';
const fields=['provider','upstreamSource','instrument','sourceSymbol','priceBasis','volumeType','calendarId','sourceTimezone','resolution'];
const known=s=>typeof s==='string'&&s.length>0&&s.trim()===s&&!['unknown','not-reported'].includes(s);
const validPrice=n=>typeof n==='number'&&Number.isFinite(n)&&n>0;
function valid(b,resolution){
 const width=resolutions[resolution];
 return b&&fields.every(k=>known(b[k])||(k==='volumeType'&&b[k]==='unknown'))&&b.sourceTimezone==='UTC'&&b.resolution===resolution&&Number.isSafeInteger(b.openTime)&&Number.isSafeInteger(b.endTime)&&b.endTime>b.openTime&&(width===null||b.openTime%(width*60000)===0&&b.endTime===b.openTime+width*60000)&&[b.open,b.high,b.low,b.close].every(validPrice)&&b.high>=Math.max(b.open,b.low,b.close)&&b.low<=Math.min(b.open,b.high,b.close)&&(['none','unknown'].includes(b.volumeType)?b.volume===null:typeof b.volume==='number'&&Number.isFinite(b.volume)&&b.volume>=0);
}
const same=(a,b)=>fields.every(k=>a[k]===b[k]);
const exact=(a,b)=>same(a,b)&&['openTime','endTime','open','high','low','close','volume'].every(k=>a[k]===b[k]);
export async function readHistoricalLivePage({repo,authorize,calendars,seriesId,target,start,liveBars,asOf=Date.now(),maxRows=60000,signal}={}){
 if(!Object.hasOwn(resolutions,target)||!Number.isSafeInteger(asOf)||!Array.isArray(liveBars)||liveBars.length<1||liveBars.length>1000||!Number.isSafeInteger(start))throw Error('Invalid live boundary');
 let prior=null;
 for(const b of liveBars){
  if(!valid(b,target)||b.openTime>asOf||typeof b.closed!=='boolean'||b.closed&&b.endTime>asOf||prior&&(!same(prior,b)||prior.endTime>b.openTime||!prior.closed))throw Error('Invalid live series');
  prior=b;
 }
 const anchor=liveBars[0];
 if(!anchor.closed||anchor.partial===true||anchor.completion!=='closed'||start>=anchor.openTime)throw Error('Closed overlap anchor required');
 const page=await readCentralResolution({repo,authorize,calendars,seriesId,target,start,end:anchor.endTime,asOf,maxRows,signal});
 if(signal?.aborted)throw Error('Cancelled');
 const last=page.bars.at(-1);
 if(!last||!exact(last,anchor))return {compatible:false,reason:'overlap-not-verified',historicalBars:[],continuityGuaranteed:false};
 const older=page.bars.slice(0,-1);
 if(older.some(b=>!valid(b,target)||!same(b,anchor)||b.endTime>anchor.openTime))throw Error('Invalid historical boundary');
 return {compatible:true,reason:'exact-closed-overlap',historicalBars:older,anchorTime:anchor.openTime,continuityGuaranteed:false,incompleteBuckets:page.incompleteBuckets};
}
