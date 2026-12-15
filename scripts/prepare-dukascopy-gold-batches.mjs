// Local-only conversion into bounded canonical CSV batches for the existing importer.
// No database credentials, upload, deployment or implicit source approval.
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdtemp,open,rename,rm,lstat,writeFile} from 'node:fs/promises';
import {createGunzip} from 'node:zlib';
import {createInterface} from 'node:readline';
import {dirname,resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {inspectGoldGzip,parseDukascopyGoldLine,HEADER} from '../lib/history-dukascopy-gold-intake.mjs';
const canonical='symbol,timeframe,openTime,open,high,low,close,volume\n';
export async function prepareGoldBatches(source,destination,options){
 if(process.env.GITHUB_ACTIONS||process.env.VERCEL)throw Error('Local private preparation only');
 const dest=resolve(destination);
 try{await lstat(dest);throw Error('Destination already exists');}catch(e){if(e.code!=='ENOENT')throw e;}
 const verified=await inspectGoldGzip(source,options);
 const temp=await mkdtemp(join(dirname(dest),'.gold-intake-'));
 const input=createReadStream(source),zip=createGunzip();
 const forward=e=>zip.destroy(e);input.on('error',forward);input.pipe(zip);
 const reader=createInterface({input:zip,crlfDelay:Infinity});
 let header=false,prev=-1,idx=0,n=0,fd,hash,outputHash,first=null,last=null,lines=[];
 const records=[];
 const flush=async()=>{if(lines.length){await fd.writeFile(lines.join(''));lines=[];}};
 const finish=async()=>{
  if(!fd)return;
  const expected=verified.chunks[idx];
  if(!expected||n!==expected.rows||first!==expected.first||last!==expected.last||hash.digest('hex')!==expected.sha256)throw Error('Batch source identity changed');
  await flush();await fd.sync();await fd.close();fd=null;
  records.push({...expected,file:'gold-'+String(idx+1).padStart(3,'0')+'.csv',canonicalSha256:outputHash.digest('hex')});idx++;n=0;first=null;
 };
 try{
  for await(const line of reader){
   if(!header){if(line!==HEADER)throw Error('Source header changed');header=true;continue;}
   const row=parseDukascopyGoldLine(line,prev,options.now??Date.now());prev=row.ms;
   if(!fd){fd=await open(join(temp,'gold-'+String(idx+1).padStart(3,'0')+'.csv'),'wx',0o600);hash=createHash('sha256');outputHash=createHash('sha256');outputHash.update(canonical);await fd.writeFile(canonical);first=row.ms;}
   hash.update(line+'\n');last=row.ms;n++;
   const normalized=['XAUUSD','M1',new Date(row.ms).toISOString().replace('.000Z','Z'),row.open,row.high,row.low,row.close,row.volume].join(',')+'\n';
   outputHash.update(normalized);lines.push(normalized);if(lines.length===1000)await flush();
   if(n===verified.chunks[idx]?.rows)await finish();
  }
  if(fd||idx!==verified.chunks.length||prev!==verified.last)throw Error('Incomplete second pass');
  await writeFile(join(temp,'manifest.json'),JSON.stringify({sourceSha256:options.expectedSha256,rows:verified.rows,priceBasis:'bid',volumeSemantics:'unverified',authorizedForDatabase:false,batches:records},null,2),{mode:0o600,flag:'wx'});
  await rename(temp,dest);return {rows:verified.rows,batches:records.length};
 }finally{reader.close();input.destroy();zip.destroy();await fd?.close().catch(()=>{});await rm(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [source,dest,expectedSha256]=process.argv.slice(2);
 prepareGoldBatches(source,dest,{expectedSha256,expectedRows:8021808,expectedLast:1797321300000}).then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(e.message);process.exitCode=1;});
}
