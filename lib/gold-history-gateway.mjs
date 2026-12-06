// Internal read boundary for a durable private host. Not a public/Vercel endpoint.
// Caller must inject real owner verification and separate storage/display approval.
import {HISTORY_WIDTHS} from './gold-deep-history.mjs';
export function createGoldHistoryGateway({archive,verifyOwner,displayApproved,clock=Date.now}={}){
 if(typeof archive?.readBefore!=='function'||typeof verifyOwner!=='function'||typeof displayApproved!=='function')throw Error('Explicit history and authorization dependencies required');
 const failure=(status,error)=>({status,body:{error},headers:{'Cache-Control':'private, no-store'}});
 return async function read({credential,query}={}){
  if(!credential)return failure(401,'Sign in required');
  let owner;try{owner=await verifyOwner(credential);}catch{return failure(403,'Access denied');}
  if(typeof owner!=='string'||!owner)return failure(403,'Access denied');
  const permitted=()=>displayApproved({owner,provider:'histdata',symbol:'XAUUSD',series:'histdata-xauusd-bid-m1',priceBasis:'bid'})===true;
  try{
   if(!permitted())return failure(403,'Historical display not approved');
   if(!query||typeof query!=='object'||Object.keys(query).some(k=>!['symbol','resolution','before','limit'].includes(k))||query.symbol!=='XAUUSD'||!Object.hasOwn(HISTORY_WIDTHS,query.resolution))return failure(400,'Invalid historical query');
   const width=HISTORY_WIDTHS[query.resolution],now=clock(),before=query.before??Math.floor(now/width)*width,limit=query.limit??500;
   if(!Number.isSafeInteger(before)||before<=0||before%width!==0||before>now||!Number.isInteger(limit)||limit<1||limit>1000)return failure(400,'Invalid historical page');
   const rows=archive.readBefore({resolution:query.resolution,before,limit});
   if(!Array.isArray(rows)||rows.length>limit)throw Error('Invalid archive result');
   let prior=0;
   for(const r of rows){if(r.provider!=='histdata'||r.symbol!=='XAUUSD'||r.series!=='histdata-xauusd-bid-m1'||r.priceBasis!=='bid'||r.resolution!==query.resolution||!Number.isSafeInteger(r.time)||r.time<=prior||r.time>=before||r.time%width!==0||r.closeTime!==r.time+width-1||![r.open,r.high,r.low,r.close].every(n=>Number.isFinite(n)&&n>0)||r.high<Math.max(r.open,r.close,r.low)||r.low>Math.min(r.open,r.close)||r.volume!==null)throw Error('Incompatible archive series');prior=r.time;}
   if(await verifyOwner(credential)!==owner||!permitted())return failure(403,'Access denied');
   return {status:200,headers:{'Cache-Control':'private, no-store'},body:{symbol:'XAUUSD',provider:'histdata',priceBasis:'bid',resolution:query.resolution,mode:'historical-only',live:false,continuityGuaranteed:false,bars:rows.map(r=>({time:r.time,open:r.open,high:r.high,low:r.low,close:r.close,volume:null,observedMinutes:r.observedMinutes,expectedMinutes:r.expectedMinutes,complete:r.complete})),nextBefore:rows.length?rows[0].time:null}};
  }catch{return failure(503,'Historical archive unavailable');}
 };
}
