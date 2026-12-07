// Offline importer for explicitly licensed, locally supplied HistData Gold ASCII files.
import {createReadStream,readFileSync,lstatSync,realpathSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {dirname,join,isAbsolute,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openGoldHistory,parseHistDataGoldMinute} from '../lib/gold-deep-history.mjs';
const identity=Object.freeze({provider:'histdata',symbol:'XAUUSD',basis:'bid',series:'histdata-xauusd-bid-m1'});
function privatePath(path,dir=false){
 const s=lstatSync(path);
 if(!isAbsolute(path)||realpathSync(path)!==resolve(path)||s.isSymbolicLink()||(dir?!s.isDirectory():!s.isFile())||(s.mode&0o077)||(process.getuid&&s.uid!==process.getuid()))throw Error('Owner-only non-symlinked local path required');
 return s;
}
export function validateGoldImportApproval(cfg){
 if(cfg?.version!==1||cfg.provider!==identity.provider||cfg.symbol!==identity.symbol||cfg.series!==identity.series||cfg.basis!==identity.basis||cfg.storageApproved!==true||typeof cfg.rightsEvidence!=='string'||cfg.rightsEvidence.trim().length<20||cfg.rightsEvidence.length>2000)throw Error('Documented storage approval required before import');
 return identity;
}
export async function importGoldLines({lines,archive,signal,clock=Date.now}){
 let batch=[],inserted=0,duplicates=0,read=0;const flush=()=>{if(!batch.length)return;const r=archive.ingest(batch);inserted+=r.inserted;duplicates+=r.duplicates;batch=[];};
 for await(const line of lines){if(signal?.aborted)throw Error('Import cancelled');if(!line.trim())continue;parseHistDataGoldMinute(line,clock());batch.push(line);read++;if(batch.length===5000)flush();}
 if(signal?.aborted)throw Error('Import cancelled');flush();return {read,inserted,duplicates,coverage:archive.coverage()};
}
// Preflight all local paths before opening any input stream; no network or implicit discovery.
export function validateGoldInputFiles(files){
 if(!Array.isArray(files)||files.length<1||files.length>1200)throw Error('Provide 1–1200 explicit local CSV files');
 const seen=new Set();
 return files.map(path=>{
  if(typeof path!=='string'||!path.toLowerCase().endsWith('.csv'))throw Error('Explicit CSV path required');
  const st=privatePath(path),key=st.dev+':'+st.ino;
  if(seen.has(key))throw Error('Duplicate input file');
  seen.add(key);return path;
 });
}
export async function importGoldFiles({files,archive,signal,clock=Date.now,onFile=()=>{}}){
 const checked=validateGoldInputFiles(files);
 const totals={files:0,read:0,inserted:0,duplicates:0};
 for(const file of checked){
  if(signal?.aborted)throw Error('Import cancelled');
  privatePath(file);
  const stream=createReadStream(file,{encoding:'utf8'}),lines=createInterface({input:stream,crlfDelay:Infinity});
  try{
   const result=await importGoldLines({lines,archive,signal,clock});
   totals.files++;for(const k of ['read','inserted','duplicates'])totals[k]+=result[k];
   onFile({fileNumber:totals.files,...result});
  }finally{lines.close();stream.destroy();}
 }
 return {...totals,coverage:archive.coverage()};
}
async function main(){
 const [mode,configPath,...files]=process.argv.slice(2);
 if(!['check','import'].includes(mode)||!configPath||(mode==='import'&&!files.length)||(mode==='check'&&files.length))throw Error('Usage: node scripts/import-gold-history.mjs check|import /private/approval.json [/private/gold1.csv /private/gold2.csv ...]');
 if(process.env.VERCEL||process.env.GITHUB_ACTIONS)throw Error('Durable private host required');
 process.umask(0o077);const folder=dirname(configPath);privatePath(folder,true);privatePath(configPath);
 const approved=()=>{privatePath(configPath);validateGoldImportApproval(JSON.parse(readFileSync(configPath,'utf8')));return true;};approved();
 const path=join(folder,'gold-histdata-bid.sqlite');for(const p of [path,path+'-wal',path+'-shm']){try{privatePath(p);}catch(e){if(e.code!=='ENOENT')throw e;}}
 if(mode==='import')validateGoldInputFiles(files);
 const archive=openGoldHistory({path,identity,authorize:approved});
 try{if(mode==='check'){console.log(JSON.stringify(archive.coverage()));return;}
 const controller=new AbortController();const stop=()=>controller.abort();process.once('SIGINT',stop);process.once('SIGTERM',stop);
 try{console.log(JSON.stringify(await importGoldFiles({files,archive,signal:controller.signal,onFile:report=>console.log(JSON.stringify({type:'file-complete',...report}))})));}finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);}
 }finally{archive.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(e=>{console.error('Gold import stopped: '+e.message);process.exitCode=1;});
