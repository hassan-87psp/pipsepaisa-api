// Private candidate only. No endpoint registration or default enablement.
import {openArchive} from './ev-gold-private-archive.mjs';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
const mapping=Object.freeze({'1':'M1','2':'M2','3':'M3','5':'M5','10':'M10','15':'M15','30':'M30','45':'M45','60':'H1','120':'H2','180':'H3','240':'H4','360':'H6','480':'H8','720':'H12',D:'D1',W:'W1',M:'MN1'});
const widths={M1:60,M2:120,M3:180,M5:300,M10:600,M15:900,M30:1800,M45:2700,H1:3600,H2:7200,H3:10800,H4:14400,H6:21600,H8:28800,H12:43200,D1:86400,W1:604800};
const headers={'Cache-Control':'private, no-store'};
const failure=(status,error)=>({status,headers,body:{error}});
export const sourceIdentity=Object.freeze({provider:'ev-trading-labs',upstream:'dukascopy',symbol:'XAUUSD',series:'ev-xauusd-bid-m1-utc-provisional',priceBasis:'bid'});
function endTime(t,tf){
 if(tf==='MN1'){const d=new Date(t*1000);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1)/1000;}
 return t+widths[tf];
}
function closedCutoff(t,tf){
 if(tf==='MN1'){const d=new Date(t*1000);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1)/1000;}
 if(tf==='W1')return Math.floor((t+3*86400)/604800)*604800-3*86400;
 return Math.floor(t/widths[tf])*widths[tf];
}
function aligned(t,tf){
 if(tf==='MN1'){const d=new Date(t*1000);return t%86400===0&&d.getUTCDate()===1;}
 return tf==='W1'?(t+3*86400)%604800===0:t%widths[tf]===0;
}
export async function createEvGoldCandidate({root,manifestSha256,verifyOwner,authorizeDisplay,clock=Date.now,enabled=false}={}){
 if(typeof verifyOwner!=='function'||typeof authorizeDisplay!=='function'||!/^[a-f0-9]{64}$/.test(manifestSha256??''))throw Error('Explicit authorization dependencies and pinned manifest required');
 const bytes=await readFile(resolve(root,'manifest.json'));
 if(createHash('sha256').update(bytes).digest('hex')!==manifestSha256)throw Error('Manifest checksum mismatch');
 const archive=await openArchive(root);
 if(JSON.stringify(archive.manifest)!==JSON.stringify(JSON.parse(bytes.toString('utf8'))))throw Error('Manifest changed');
 const seen=new Set();
 for(const f of archive.manifest.files){
  const key=f.tf+':'+f.year;
  if(seen.has(key)||!Object.values(mapping).includes(f.tf)||!Number.isSafeInteger(f.first)||!Number.isSafeInteger(f.last)||f.first>f.last||!aligned(f.first,f.tf)||!aligned(f.last,f.tf))throw Error('Invalid manifest index');
  seen.add(key);
 }
 let active=0;
 return async function read({credential,query}={}){
  if(!enabled)return failure(503,'Historical archive disabled');
  if(typeof credential!=='string'||!credential||credential.length>8192)return failure(401,'Sign in required');
  let owner;
  const allowed=async()=>await authorizeDisplay({owner,...sourceIdentity,manifestSha256})===true;
  try{owner=await verifyOwner(credential);if(typeof owner!=='string'||!owner||!await allowed())return failure(403,'Access denied');}catch{return failure(403,'Access denied');}
  if(!query||typeof query!=='object'||Array.isArray(query)||Object.keys(query).some(k=>!['symbol','resolution','before','limit'].includes(k))||query.symbol!=='XAUUSD'||!Object.hasOwn(mapping,query.resolution))return failure(400,'Invalid historical query');
  const tf=mapping[query.resolution], now=clock(), before=query.before??Math.floor(now/1000)*1000, limit=query.limit??500;
  if(!Number.isSafeInteger(before)||before<=0||before>now||before%1000!==0||!Number.isInteger(limit)||limit<1||limit>1000)return failure(400,'Invalid historical page');
  if(active>=2)return failure(429,'Historical archive busy');
  active++;
  try{
   const cutoff=Math.min(before/1000,closedCutoff(now/1000,tf));
   const page=await archive.page({timeframe:tf,before:cutoff,limit});
   let prior=0;
   const bars=[];
   for(const r of page.candles){
    const end=endTime(r.time,tf), expected=(end-r.time)/60;
    if(!Number.isSafeInteger(r.time)||r.time<=prior||r.time*1000>=before||!aligned(r.time,tf)||![r.open,r.high,r.low,r.close].every(n=>Number.isFinite(n)&&n>0)||r.high<Math.max(r.open,r.low,r.close)||r.low>Math.min(r.open,r.high,r.close)||!Number.isInteger(r.observations)||r.observations<1||r.observations>expected)throw Error('Invalid candle');
    prior=r.time;
    if(end*1000>now)continue;
    bars.push({time:r.time*1000,open:r.open,high:r.high,low:r.low,close:r.close,volume:null,observedMinutes:r.observations,expectedMinutes:expected,complete:false});
   }
   if(await verifyOwner(credential)!==owner||!await allowed())return failure(403,'Access denied');
   return {status:200,headers,body:{...sourceIdentity,resolution:query.resolution,mode:'historical-only',live:false,continuityGuaranteed:false,calendar:'provisional UTC',bars,nextBefore:bars[0]?.time??null}};
  }catch{return failure(503,'Historical archive unavailable');}
  finally{active--;}
 };
}
