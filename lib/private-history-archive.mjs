// Private product archive foundation. No HTTP endpoint, no public export, no automatic collector.
import { DatabaseSync } from 'node:sqlite';
export const nativeWidths=Object.freeze({'1m':60000,'5m':300000,'15m':900000,'30m':1800000,'1h':3600000,'4h':14400000,'1d':86400000});
export const targets=Object.freeze({'1m':12000,'5m':12000,'15m':12000,'30m':12000,'1h':12000,'4h':12000,'1d':5000});
const symbolOk=s=>typeof s==='string'&&/^[A-Z0-9._-]{1,32}$/.test(s);
const seriesOk=s=>typeof s==='string'&&/^[A-Za-z0-9._:-]{1,100}$/.test(s);
const sourceOk=s=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=120;
const positive=x=>typeof x==='number'&&Number.isFinite(x)&&x>0;
function key(k){if(k?.provider!=='biquote'||!symbolOk(k.symbol)||!Object.hasOwn(nativeWidths,k.interval)||!seriesOk(k.series)||!sourceOk(k.upstreamSource))throw Error('Invalid archive identity');return [k.provider,k.symbol,k.interval,k.series];}
function allowed(policy,k){if(typeof policy!=='function'||policy({...k})!==true)throw Error('Archive rights not confirmed for this series');}
function canonical(raw,width,now,upstreamSource){
 if(raw?.source!==upstreamSource)throw Error('Upstream source changed or unverified');
 if(!raw||raw.isOpen!==false||raw.partial===true||typeof raw.openTime!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(raw.openTime))throw Error('Only completed provider OHLC bars are accepted');
 const time=Date.parse(raw.openTime);if(!Number.isSafeInteger(time)||time<=0||!Number.isSafeInteger(now)||time%width!==0||time+width>now)throw Error('Invalid or unclosed bar time');
 const exact=raw.openTime.replace(/(?:\.(\d{1,3}))?Z$/,(_,fraction)=>'.'+(fraction??'').padEnd(3,'0')+'Z');
 if(new Date(time).toISOString()!==exact)throw Error('Invalid or unclosed bar time');
 const {open,high,low,close}=raw;if(![open,high,low,close].every(positive)||high<Math.max(open,close,low)||low>Math.min(open,close))throw Error('Invalid OHLC');
 const volume=v=>v==null?null:typeof v==='number'&&Number.isFinite(v)&&v>=0?v:(()=>{throw Error('Invalid reported volume');})();
 return {openTime:time,closeTime:time+width-1,open,high,low,close,volume:volume(raw.volume),tickVolume:volume(raw.tickVolume),isOpen:false,priceBasis:'provider-ohlc',source:upstreamSource};
}
export function openPrivateArchive({path,authorize,clock=Date.now}={}){
 if(typeof path!=='string'||!path||typeof authorize!=='function')throw Error('Explicit path and rights policy required');
 const db=new DatabaseSync(path);db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
 db.exec(`CREATE TABLE IF NOT EXISTS bars(provider TEXT NOT NULL,symbol TEXT NOT NULL,interval TEXT NOT NULL,series TEXT NOT NULL,open_ms INTEGER NOT NULL,ohlc TEXT NOT NULL,observed_ms INTEGER NOT NULL,PRIMARY KEY(provider,symbol,interval,series,open_ms)) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS series_registry(provider TEXT NOT NULL,symbol TEXT NOT NULL,interval TEXT NOT NULL,series TEXT NOT NULL,upstream_source TEXT NOT NULL,PRIMARY KEY(provider,symbol,interval,series)) WITHOUT ROWID;`);
 const registered=db.prepare('SELECT upstream_source FROM series_registry WHERE provider=? AND symbol=? AND interval=? AND series=?');
 const register=db.prepare('INSERT INTO series_registry VALUES(?,?,?,?,?)');
 const existing=db.prepare('SELECT DISTINCT json_extract(ohlc,\'$.source\') AS upstream_source FROM bars WHERE provider=? AND symbol=? AND interval=? AND series=? LIMIT 2');
 const find=db.prepare('SELECT ohlc FROM bars WHERE provider=? AND symbol=? AND interval=? AND series=? AND open_ms=?');
 const insert=db.prepare('INSERT INTO bars(provider,symbol,interval,series,open_ms,ohlc,observed_ms) VALUES(?,?,?,?,?,?,?)');
 const update=db.prepare('UPDATE bars SET ohlc=?,observed_ms=? WHERE provider=? AND symbol=? AND interval=? AND series=? AND open_ms=?');
 const beforeStmt=db.prepare('SELECT ohlc FROM bars WHERE provider=? AND symbol=? AND interval=? AND series=? AND open_ms<? ORDER BY open_ms DESC LIMIT ?');
 const coverageStmt=db.prepare('SELECT COUNT(*) AS count, MIN(open_ms) AS earliest,MAX(open_ms) AS latest FROM bars WHERE provider=? AND symbol=? AND interval=? AND series=?');
 const prune=db.prepare('DELETE FROM bars WHERE provider=? AND symbol=? AND interval=? AND series=? AND open_ms < (SELECT open_ms FROM bars WHERE provider=? AND symbol=? AND interval=? AND series=? ORDER BY open_ms DESC LIMIT 1 OFFSET ?)');
 let closed=false;
 function guard(k){if(closed)throw Error('Archive closed');const identity=key(k);allowed(authorize,k);const stored=registered.get(...identity);if(stored&&stored.upstream_source!==k.upstreamSource)throw Error('Archive series source mismatch');if(!stored&&existing.all(...identity).some(r=>r.upstream_source!==k.upstreamSource))throw Error('Unverified legacy archive source');return identity;}
 function ingest(k,payload){
  const identity=guard(k),now=clock(),width=nativeWidths[k.interval];
  if(payload?.symbol!==k.symbol||payload.interval!==k.interval||!Array.isArray(payload.bars)||payload.bars.length>1001)throw Error('Provider response identity or limit mismatch');
  const rows=new Map();let openIgnored=0;
  for(const raw of payload.bars){if(raw?.isOpen===true){openIgnored++;continue;}const row=canonical(raw,width,now,k.upstreamSource),encoded=JSON.stringify(row);if(rows.has(row.openTime)&&rows.get(row.openTime)!==encoded)throw Error('Conflicting duplicate bars');rows.set(row.openTime,encoded);}
  const result={inserted:0,unchanged:0,revised:0,openIgnored,retained:0};db.exec('BEGIN IMMEDIATE');
  try{guard(k);if(!registered.get(...identity))register.run(...identity,k.upstreamSource);for(const [time,value] of rows){const previous=find.get(...identity,time);if(!previous){insert.run(...identity,time,value,now);result.inserted++;}else if(previous.ohlc===value){result.unchanged++;}else{const old=JSON.parse(previous.ohlc),next=JSON.parse(value);if(old.source!==next.source)throw Error('Upstream source changed within archive series');update.run(value,now,...identity,time);result.revised++;}}
   prune.run(...identity,...identity,targets[k.interval]-1);result.retained=coverageStmt.get(...identity).count;db.exec('COMMIT');return result;
  }catch(e){db.exec('ROLLBACK');throw e;}
 }
 function coverage(k){const i=guard(k),r=coverageStmt.get(...i);return {...r,target:targets[k.interval],continuityGuaranteed:false};}
 function readBefore(k,{before=Number.MAX_SAFE_INTEGER,limit=1000}={}){const i=guard(k);if(!Number.isSafeInteger(before)||before<=0||!Number.isInteger(limit)||limit<1||limit>1000)throw Error('Invalid archive page');return beforeStmt.all(...i,before,limit).reverse().map(r=>({...JSON.parse(r.ohlc),provider:k.provider,symbol:k.symbol,interval:k.interval,series:k.series,sourceProvenance:'private-provider-archive'}));}
 function close(){if(!closed){closed=true;db.close();}}
 return Object.freeze({ingest,coverage,readBefore,close});
}
// One bounded refresh; no scheduler or network action runs by importing this module.
export async function refreshPrivateArchive({archive,identity,authorize,fetcher=fetch,signal}){
 key(identity);allowed(authorize,identity);if(signal?.aborted)throw Error('Cancelled');
 const url='https://biquote.io/api/'+encodeURIComponent(identity.symbol)+'/ohlc?'+new URLSearchParams({interval:identity.interval,limit:'1000'});
 const deadline=AbortSignal.timeout(10000),response=await fetcher(url,{signal:signal?AbortSignal.any([signal,deadline]):deadline,credentials:'omit',cache:'no-store',redirect:'error'});
 if(!response.ok)throw Error('Provider request failed: '+response.status);
 const data=await response.json();if(signal?.aborted)throw Error('Cancelled');if(deadline.aborted)throw Error('Provider request timed out');
 allowed(authorize,identity);
 return archive.ingest(identity,data);
}

// Internal read adapter only. No network endpoint, no credential forwarding.
// A live anchor must match the approved native price series exactly.
export function readCompatibleArchivePage({archive,identity,anchor,before,limit=1000}){
 key(identity);const resolution=Object.keys({'1':'1m','5':'5m','15':'15m','30':'30m','60':'1h','240':'4h','D':'1d'}).find(r=>({'1':'1m','5':'5m','15':'15m','30':'30m','60':'1h','240':'4h','D':'1d'})[r]===identity.interval);
 const width=nativeWidths[identity.interval],timeframe=({1:'M1',5:'M5',15:'M15',30:'M30',60:'H1',240:'H4',D:'D1'})[resolution];
 if(!anchor||anchor.provider!==identity.provider||anchor.symbol!==identity.symbol||anchor.providerSymbol!==identity.symbol||anchor.instrument!=='BIQUOTE:'+identity.symbol||anchor.resolution!==resolution||anchor.priceBasis!=='provider-ohlc'||anchor.source!==identity.upstreamSource||anchor.partial===true||!Number.isSafeInteger(anchor.openTime)||anchor.openTime!==before||before<=0||before%width!==0)throw Error('Live candle source is incompatible with archive');
 if(!Number.isInteger(limit)||limit<1||limit>1000)throw Error('Invalid archive page');
 const rows=archive.readBefore(identity,{before,limit});
 if(!Array.isArray(rows)||rows.length>limit)throw Error('Invalid archive page');
 let prev=-Infinity;
 return rows.map(r=>{
  const volume=r.tickVolume??r.volume;
  if(r.provider!==identity.provider||r.symbol!==identity.symbol||r.interval!==identity.interval||r.series!==identity.series||r.source!==identity.upstreamSource||r.priceBasis!=='provider-ohlc'||r.isOpen!==false||r.partial===true||!Number.isSafeInteger(r.openTime)||r.openTime<=prev||r.openTime>=before||r.openTime<=0||r.openTime%width!==0||r.closeTime!==r.openTime+width-1||![r.open,r.high,r.low,r.close].every(positive)||r.high<Math.max(r.open,r.close,r.low)||r.low>Math.min(r.open,r.close)||!Number.isFinite(volume)||volume<0)throw Error('Invalid or incompatible archive row');
  prev=r.openTime;
  return {provider:r.provider,instrument:anchor.instrument,providerSymbol:anchor.providerSymbol,symbol:r.symbol,resolution,timeframe,openTime:r.openTime,closeTime:r.closeTime,open:r.open,high:r.high,low:r.low,close:r.close,volume,volumeType:r.tickVolume!=null?'tick':'unknown',tickVolume:r.tickVolume??null,actualVolume:null,isOpen:false,completion:'closed',priceBasis:'provider-ohlc',source:r.source,sourceProvenance:'private-provider-archive'};
 });
}
