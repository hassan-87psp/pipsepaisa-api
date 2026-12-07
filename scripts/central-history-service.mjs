// Run on an approved server only. The runtime module and configuration are operator-managed.
import {readFile,lstat,realpath} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {runScheduledHistoryTick} from './central-history-tick.mjs';
const root='/etc/psp-central-history';
async function protectedPath(path,directory=false){
 const st=await lstat(path);
 if(st.isSymbolicLink()||st.uid!==0||(st.mode&0o027)!==0||(directory?!st.isDirectory():!st.isFile())||await realpath(path)!==path)throw Error('Root-controlled runtime path required');
}
const controller=new AbortController();
process.once('SIGTERM',()=>controller.abort());
process.once('SIGINT',()=>controller.abort());
try{
 if(process.env.PSP_CENTRAL_HISTORY_ENABLED!=='1'){
  console.log(JSON.stringify({state:'disabled'}));
 }else{
  await protectedPath(root,true);
  const marker=root+'/production-approved';
  const configPath=root+'/config.json',runtimePath=root+'/runtime.mjs';
  for(const p of [marker,configPath,runtimePath])await protectedPath(p);
  const config=JSON.parse(await readFile(configPath,'utf8'));
  const runtime=await import(pathToFileURL(runtimePath).href);
  const result=await runScheduledHistoryTick({enabled:true,config,connect:runtime.connect,signal:controller.signal});
  console.log(JSON.stringify(result));
  if(result.state==='cancelled'||result.counts['settlement-unknown'])process.exitCode=1;
 }
}catch{
 // Never emit database credentials, provider URLs or raw candle records.
 console.error('Central history scheduler stopped; inspect approved runtime configuration privately.');
 process.exitCode=1;
}
