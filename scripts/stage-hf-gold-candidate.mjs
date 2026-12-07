// Source-native quarantine archive for research validation, NOT a production chart source.
// The wall-clock ordinal is deliberately not represented as a UTC candle timestamp.
import {DatabaseSync} from 'node:sqlite';
import {createReadStream,existsSync,chmodSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {auditFile,parseHeader,parseCandidate} from './audit-hf-gold-candidate.mjs';
const PIN='d13b414b59ac60bdf79c1e65ee10a4713003e9a1bbe58667721e06423db2d19b';
export async function stageCandidate({file,path,expectedHash=PIN,expectedCount=4207608}){
 if(!/^[a-f0-9]{64}$/.test(expectedHash)||!Number.isSafeInteger(expectedCount)||expectedCount<1)throw Error('Invalid source pin');
 if(existsSync(path))throw Error('Quarantine path must be new');
 const report=await auditFile(file);
 if(!report.structuralPass||report.sha256!==expectedHash||report.uniqueRows!==expectedCount)throw Error('Candidate does not match audited source pin');
 const db=new DatabaseSync(path);chmodSync(path,0o600);
 let count=0,order=null,inTransaction=false;
 try{
  db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; CREATE TABLE candidate_minutes(wall_ordinal INTEGER PRIMARY KEY, source_stamp TEXT NOT NULL, open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, tick_count INTEGER NOT NULL); CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);");
  const insert=db.prepare('INSERT INTO candidate_minutes VALUES(?,?,?,?,?,?,?)');
  const stream=createReadStream(file),lines=createInterface({input:stream,crlfDelay:Infinity});
  try{
   for await(const line of lines){
    if(!order){order=parseHeader(line);continue;}if(!line.trim())continue;
    const x=parseCandidate(line,order);
    if(!inTransaction){db.exec('BEGIN IMMEDIATE');inTransaction=true;}
    insert.run(x.wall,x.stamp,x.open,x.high,x.low,x.close,x.tickvol);count++;
    if(count%5000===0){db.exec('COMMIT');inTransaction=false;}
   }
   if(inTransaction){db.exec('COMMIT');inTransaction=false;}
  }finally{lines.close();stream.destroy();}
  if(count!==expectedCount||(await auditFile(file)).sha256!==expectedHash)throw Error('Source changed during staging');
  const set=db.prepare('INSERT INTO metadata VALUES(?,?)');
  for(const [k,v] of Object.entries({sha256:expectedHash,source:'Pcitycrypto/xauusd via ta4500/xauusd',declared_license:'CC-BY-4.0',timezone:'unverified',price_basis:'unverified',upstream_rights:'unverified',production_ready:'false',state:'quarantine_complete'}))set.run(k,v);
  const coverage=db.prepare('SELECT COUNT(*) AS count,MIN(source_stamp) AS first,MAX(source_stamp) AS last FROM candidate_minutes').get();
  if(coverage.count!==expectedCount)throw Error('Count mismatch');
  return coverage;
 }catch(e){if(inTransaction)db.exec('ROLLBACK');throw e;}finally{db.close();}
}
export function verifyStagedCandidate(path,expectedCount=4207608){
 const db=new DatabaseSync(path,{readOnly:true});
 try{
  const state=db.prepare("SELECT value FROM metadata WHERE key='state'").get();
  if(state?.value!=='quarantine_complete')throw Error('Incomplete staging archive');
  const page=db.prepare('SELECT wall_ordinal FROM candidate_minutes WHERE wall_ordinal<? ORDER BY wall_ordinal DESC LIMIT 1000');
  let before=Number.MAX_SAFE_INTEGER,count=0,pages=0;
  for(;;){const rows=page.all(before);if(!rows.length)break;for(const r of rows){if(r.wall_ordinal>=before)throw Error('Page ordering violation');before=r.wall_ordinal;count++;}pages++;}
  if(count!==expectedCount)throw Error('Reopened count mismatch');
  return {count,pages,productionReady:false,timezoneVerified:false,priceBasisVerified:false,upstreamRightsVerified:false};
 }finally{db.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 if(process.argv.length!==4){console.error('Usage: node scripts/stage-hf-gold-candidate.mjs /local/source.csv /private/new-quarantine.sqlite');process.exitCode=1;}
 else stageCandidate({file:process.argv[2],path:process.argv[3]}).then(coverage=>console.log(JSON.stringify({coverage,reopened:verifyStagedCandidate(process.argv[3])}))).catch(e=>{console.error('Staging stopped: '+e.message);process.exitCode=1;});
}
