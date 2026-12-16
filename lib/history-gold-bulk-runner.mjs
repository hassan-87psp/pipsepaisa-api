// Server-only orchestration. Caller must supply trusted approval and DB repository.
// No credentials, network calls, deployment or production activation on module load.
import {readFile,lstat,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {importHistoricalDataset,importLimits} from './history-universal-import.mjs';
const SOURCE='d6ef2e127dcd7f7b76f4c502701bbbb694183dc33a9b06ae2f71777318bccfc5';
const TOTAL=8021808,FIRST=1052092860000,LAST=1797321300000;
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function normalizeGoldManifest(m){
 if((m.sourceSha256??m.source_sha256)!==SOURCE||m.rows!==TOTAL||!Array.isArray(m.batches)||m.batches.length!==33)throw Error('Pinned Gold dataset mismatch');
 let prev=-1,total=0;
 const batches=m.batches.map((b,i)=>{
  const file='gold-'+String(i+1).padStart(3,'0')+'.csv';
  const hash=b.canonicalSha256??b.sha256,sourceHash=b.canonicalSha256?b.sha256:b.source_line_sha256;
  if(b.file!==file||b.rows!==Math.min(250000,TOTAL-total)||!hex(hash)||!hex(sourceHash)||!Number.isSafeInteger(b.first)||!Number.isSafeInteger(b.last)||b.first%60000||b.last%60000||b.first<=prev||b.last<b.first)throw Error('Invalid Gold batch manifest');
  total+=b.rows;prev=b.last;return {file,rows:b.rows,first:b.first,last:b.last,hash,sourceHash};
 });
 if(total!==TOTAL||batches[0].first!==FIRST||prev!==LAST)throw Error('Incomplete Gold batch manifest');
 const fingerprint=createHash('sha256').update(batches.map(b=>[b.file,b.rows,b.first,b.last,b.hash,b.sourceHash].join('|')+'\n').join('')).digest('hex');
 if(fingerprint!=='7a3e22588273a86e6e199a9d051729223da644682f8853e34f581b33aec608b8')throw Error('Unreviewed Gold batch manifest');
 return batches;
}
export async function runPreparedGoldImport({directory,manifest,repo,owner,authorize,approveRun,signal,onProgress=()=>{}}={}){
 if(typeof approveRun!=='function'||typeof authorize!=='function'||typeof owner!=='string'||!owner||manifest?.provider!=='dukascopy'||manifest?.instrument!=='XAUUSD'||manifest?.sourceSymbol!=='XAUUSD'||manifest?.timeframe!=='M1'||manifest?.priceBasis!=='bid'||manifest?.inputTimezone!=='UTC'||manifest?.volumeType!=='actual')throw Error('Exact approved source and decimal volume semantics required');
 const dir=resolve(directory);
 if(await realpath(dir)!==dir||(await lstat(dir)).isDirectory()!==true)throw Error('Explicit local private directory required');
 const batches=normalizeGoldManifest(JSON.parse(await readFile(join(dir,'manifest.json'),'utf8')));
 const check=async()=>{if(signal?.aborted||await approveRun({owner,manifest,sourceSha256:SOURCE,rows:TOTAL})!==true||signal?.aborted)throw Error('Gold import authorization or admission denied');};
 const guardAuthorization=async context=>{await check();return await authorize(context)===true&&!signal?.aborted;};
 await check();
 // Verify every bounded file before any DB writes; recheck bytes at use.
 async function load(b){
  const path=join(dir,b.file),s=await lstat(path);
  if(!s.isFile()||s.isSymbolicLink()||s.size>importLimits.inputBytes)throw Error('Unsafe batch file');
  const raw=await readFile(path);
  if(createHash('sha256').update(raw).digest('hex')!==b.hash)throw Error('Gold batch checksum mismatch');
  let count=0;for(const byte of raw)if(byte===10)count++;
  if(count!==b.rows+1||raw.at(-1)!==10)throw Error('Gold batch row count mismatch');
  return raw;
 }
 for(const b of batches){if(signal?.aborted)throw Error('Import cancelled');await load(b);}
 let committed=0;
 for(const [index,b] of batches.entries()){
  await check();
  const input=await load(b);
  const result=await importHistoricalDataset({owner,manifest,repo,authorize:guardAuthorization,signal,input,filename:b.file});
  if(result.state!=='committed'||Number(result.processed_rows)!==b.rows)throw Error('Gold batch not committed');
  committed+=b.rows;
  await onProgress({batches:index+1,rows:committed,total:TOTAL});
 }
 return {rows:committed,batches:batches.length};
}
