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
async function main(){
 const [mode,configPath,csv,...extra]=process.argv.slice(2);
 if(extra.length||!['check','import'].includes(mode)||!configPath||(mode==='import'&&!csv)||(mode==='check'&&csv))throw Error('Usage: node scripts/import-gold-history.mjs check|import /private/approval.json [/private/gold.csv]');
 if(process.env.VERCEL||process.env.GITHUB_ACTIONS)throw Error('Durable private host required');
 process.umask(0o077);const folder=dirname(configPath);privatePath(folder,true);privatePath(configPath);
 const approved=()=>{privatePath(configPath);validateGoldImportApproval(JSON.parse(readFileSync(configPath,'utf8')));return true;};approved();
 const path=join(folder,'gold-histdata-bid.sqlite');for(const p of [path,path+'-wal',path+'-shm']){try{privatePath(p);}catch(e){if(e.code!=='ENOENT')throw e;}}
 const archive=openGoldHistory({path,identity,authorize:approved});
 try{if(mode==='check'){console.log(JSON.stringify(archive.coverage()));return;}
 privatePath(csv);const controller=new AbortController();const stop=()=>controller.abort();process.once('SIGINT',stop);process.once('SIGTERM',stop);
 const stream=createReadStream(csv,{encoding:'utf8'}),lines=createInterface({input:stream,crlfDelay:Infinity});
 try{console.log(JSON.stringify(await importGoldLines({lines,archive,signal:controller.signal})));}finally{lines.close();stream.destroy();process.off('SIGINT',stop);process.off('SIGTERM',stop);}
 }finally{archive.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(e=>{console.error('Gold import stopped: '+e.message);process.exitCode=1;});
