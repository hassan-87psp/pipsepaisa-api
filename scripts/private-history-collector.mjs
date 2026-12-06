// Explicitly invoked private host collector. No auto-start or public network listener.
import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { nativeWidths, openPrivateArchive, refreshPrivateArchive } from '../lib/private-history-archive.mjs';

export function validateCollectorConfig(raw){
 if(!raw||raw.version!==1||!Array.isArray(raw.series)||!raw.series.length||raw.series.length>7)throw Error('Config must contain 1–7 approved series');
 const seen=new Set();
 const series=raw.series.map(r=>{
  if(!r||r.provider!=='biquote'||typeof r.symbol!=='string'||!/^[A-Z0-9._-]{1,32}$/.test(r.symbol)||!Object.hasOwn(nativeWidths,r.interval)||typeof r.series!=='string'||!/^[A-Za-z0-9._:-]{1,100}$/.test(r.series)||typeof r.upstreamSource!=='string'||!r.upstreamSource.trim()||r.upstreamSource.trim()!==r.upstreamSource||r.upstreamSource.length>120||r.approved!==true||typeof r.rightsEvidence!=='string'||r.rightsEvidence.trim().length<12||r.rightsEvidence.length>1000)throw Error('Explicit rights approval and evidence required for each series');
  const key=JSON.stringify([r.provider,r.symbol,r.interval,r.series]);if(seen.has(key))throw Error('Duplicate approved series');seen.add(key);
  return Object.freeze({provider:r.provider,symbol:r.symbol,interval:r.interval,series:r.series,upstreamSource:r.upstreamSource});
 });
 return Object.freeze(series);
}
function privatePath(path,kind){
 const st=lstatSync(path);if(st.isSymbolicLink()||(kind==='dir'?!st.isDirectory():!st.isFile())||(st.mode&0o077)!==0||(process.getuid&&st.uid!==process.getuid()))throw Error('Collector requires owner-only '+kind);
 return st;
}
export function prepareCollector(configPath){
 if(!isAbsolute(configPath))throw Error('Absolute private config path required');
 const folder=dirname(configPath);privatePath(folder,'dir');privatePath(configPath,'file');
 if(realpathSync(folder)!==resolve(folder)||realpathSync(configPath)!==resolve(configPath))throw Error('No symlinked archive location');
 const cfg=JSON.parse(readFileSync(configPath,'utf8')),series=validateCollectorConfig(cfg);
 const path=join(folder,'history.sqlite');
 for(const name of [path,path+'-wal',path+'-shm']){try{privatePath(name,'file');}catch(e){if(e.code!=='ENOENT')throw e;}}
 const authorize=k=>series.some(r=>r.provider===k.provider&&r.symbol===k.symbol&&r.interval===k.interval&&r.series===k.series&&r.upstreamSource===k.upstreamSource);
 return {path,series,authorize};
}
export async function runCollector({archive,series,authorize,collect=false,fetcher=fetch,signal,pause=ms=>sleep(ms)}){
 const result=[];
 for(const identity of series){
  if(signal?.aborted)throw Error('Cancelled');
  if(!authorize(identity))throw Error('Unapproved series');
  const outcome=collect?await refreshPrivateArchive({archive,identity,authorize,fetcher,signal}):null;
  result.push({symbol:identity.symbol,interval:identity.interval,series:identity.series,coverage:archive.coverage(identity),...(outcome?{outcome}:{})});
  if(collect)await pause(1000);
 }
 return result;
}
async function main(){
 const [mode,configPath,...extra]=process.argv.slice(2);
 if(extra.length||!['check','collect'].includes(mode)||!configPath)throw Error('Usage: node scripts/private-history-collector.mjs check|collect /absolute/private/config.json');
 if(process.env.VERCEL||process.env.GITHUB_ACTIONS)throw Error('Durable private host required; no ephemeral production collection');
 process.umask(0o077);
 const setup=prepareCollector(configPath),archive=openPrivateArchive(setup);
 const controller=new AbortController(),stop=()=>controller.abort();process.once('SIGTERM',stop);process.once('SIGINT',stop);
 try{const result=await runCollector({...setup,archive,collect:mode==='collect',signal:controller.signal});console.log(JSON.stringify({mode,series:result}));}
 finally{archive.close();process.off('SIGTERM',stop);process.off('SIGINT',stop);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(e=>{console.error('Private collector stopped: '+e.message);process.exitCode=1;});
