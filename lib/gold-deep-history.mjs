// Separate licensed historical series; never substitute this data for Biquote.
import {DatabaseSync} from 'node:sqlite';
const MINUTE=60000;
export const HISTORY_WIDTHS=Object.freeze({'1':MINUTE,'5':5*MINUTE,'15':15*MINUTE,'30':30*MINUTE,'60':60*MINUTE,'240':240*MINUTE,'D':1440*MINUTE});
const positive=v=>typeof v==='number'&&Number.isFinite(v)&&v>0;
function guardIdentity(k,authorize){
 if(k?.provider!=='histdata'||k.symbol!=='XAUUSD'||k.basis!=='bid'||k.series!=='histdata-xauusd-bid-m1'||typeof authorize!=='function'||authorize({...k})!==true)throw Error('Historical storage rights or identity not approved');
}
// Generic ASCII M1: YYYYMMDD HHMMSS;Open;High;Low;Close;Volume.
// HistData uses UTC-05:00 year round; no daylight saving conversion.
export function parseHistDataGoldMinute(line,now=Date.now()){
 if(typeof line!=='string'||line.length>200)throw Error('Invalid historical record');
 const m=/^(\d{4})(\d{2})(\d{2}) (\d{2})(\d{2})00;([0-9]+(?:\.[0-9]+)?);([0-9]+(?:\.[0-9]+)?);([0-9]+(?:\.[0-9]+)?);([0-9]+(?:\.[0-9]+)?);0(?:\.0+)?$/.exec(line.trim());
 if(!m)throw Error('Invalid HistData M1 record');
 const stamp=m[1]+'-'+m[2]+'-'+m[3]+'T'+m[4]+':'+m[5]+':00.000Z',local=Date.parse(stamp);
 if(!Number.isSafeInteger(local)||new Date(local).toISOString()!==stamp)throw Error('Invalid historical date');
 const time=local+5*60*MINUTE,[open,high,low,close]=m.slice(6,10).map(Number);
 if(time<=0||!Number.isSafeInteger(now)||time+MINUTE>now||![open,high,low,close].every(positive)||high<Math.max(open,low,close)||low>Math.min(open,high,close))throw Error('Invalid closed OHLC bar');
 return {time,open,high,low,close,volume:null};
}
export function openGoldHistory({path,identity,authorize,clock=Date.now}={}){
 guardIdentity(identity,authorize);
 if(typeof path!=='string'||!path)throw Error('Private database path required');
 const k=Object.freeze({...identity});const db=new DatabaseSync(path);
 db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS gold_bid_minutes(time INTEGER PRIMARY KEY,open REAL NOT NULL,high REAL NOT NULL,low REAL NOT NULL,close REAL NOT NULL);');
 const lookup=db.prepare('SELECT open,high,low,close FROM gold_bid_minutes WHERE time=?'),insert=db.prepare('INSERT INTO gold_bid_minutes VALUES(?,?,?,?,?)');
 const coverageStmt=db.prepare('SELECT COUNT(*) AS count, MIN(time) AS first, MAX(time) AS last FROM gold_bid_minutes');
 const rawPage=db.prepare('SELECT time,open,high,low,close FROM gold_bid_minutes WHERE time<? ORDER BY time DESC LIMIT ?');
 const buckets=db.prepare(`WITH recent AS (SELECT CAST(time / ? AS INTEGER) * ? AS bucket FROM gold_bid_minutes WHERE time<? GROUP BY bucket ORDER BY bucket DESC LIMIT ?), stats AS (SELECT r.bucket, MIN(m.time) AS first, MAX(m.time) AS last, MAX(m.high) AS high, MIN(m.low) AS low, COUNT(*) AS observedMinutes FROM recent r JOIN gold_bid_minutes m ON m.time>=r.bucket AND m.time<r.bucket+? GROUP BY r.bucket) SELECT s.bucket AS time, o.open,s.high,s.low,c.close,s.observedMinutes FROM stats s JOIN gold_bid_minutes o ON o.time=s.first JOIN gold_bid_minutes c ON c.time=s.last ORDER BY s.bucket`);
 let closed=false;function guard(){if(closed)throw Error('History closed');guardIdentity(k,authorize);}
 // At most 5,000 records per transaction; conflicting revisions require explicit review.
 function ingest(lines){
  guard();if(!Array.isArray(lines)||lines.length<1||lines.length>5000)throw Error('Invalid import batch');
  const now=clock(),rows=lines.map(l=>parseHistDataGoldMinute(l,now));let inserted=0,duplicates=0;db.exec('BEGIN IMMEDIATE');
  try{for(const r of rows){const old=lookup.get(r.time);if(old){if(['open','high','low','close'].some(n=>old[n]!==r[n]))throw Error('Conflicting source candle; import rolled back');duplicates++;continue;}insert.run(r.time,r.open,r.high,r.low,r.close);inserted++;}guard();db.exec('COMMIT');return {inserted,duplicates};}catch(e){db.exec('ROLLBACK');throw e;}
 }
 function readBefore({resolution='1',before,limit=1000}={}){
  guard();const w=HISTORY_WIDTHS[resolution];if(!Object.hasOwn(HISTORY_WIDTHS,resolution)||!Number.isSafeInteger(before)||before<=0||before%w!==0||!Number.isInteger(limit)||limit<1||limit>1000)throw Error('Invalid historical page');
  const rows=resolution==='1'?rawPage.all(before,limit).reverse().map(r=>({...r,observedMinutes:1})):buckets.all(w,w,before,limit,w);
  return rows.map(r=>({...r,closeTime:r.time+w-1,volume:null,provider:k.provider,symbol:k.symbol,series:k.series,priceBasis:'bid',resolution,expectedMinutes:w/MINUTE,complete:r.observedMinutes===w/MINUTE,sourceProvenance:resolution==='1'?'licensed-native-m1':'licensed-m1-utc-aggregation'}));
 }
 return Object.freeze({ingest,readBefore,coverage(){guard();return {...coverageStmt.get(),continuityGuaranteed:false};},close(){if(!closed){closed=true;db.close();}}});
}
