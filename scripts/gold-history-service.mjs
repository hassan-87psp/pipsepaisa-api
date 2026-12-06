// Loopback-only service for a durable, approved private host. No public listener or CORS.
import {createServer} from 'node:http';
import {readFileSync,lstatSync,realpathSync} from 'node:fs';
import {dirname,join,isAbsolute,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openGoldHistory} from '../lib/gold-deep-history.mjs';
import {createGoldHistoryGateway} from '../lib/gold-history-gateway.mjs';
import {validateGoldImportApproval} from './import-gold-history.mjs';
import {verifyOwner} from '../lib/private-chart-access.mjs';

export function validateDisplayApproval(cfg){
 const identity=validateGoldImportApproval(cfg);
 if(cfg.displayApproved!==true||typeof cfg.displayRightsEvidence!=='string'||cfg.displayRightsEvidence.trim().length<20||cfg.displayRightsEvidence.length>2000)throw Error('Documented display approval required');
 return identity;
}
function privatePath(path,dir=false){
 const s=lstatSync(path);
 if(!isAbsolute(path)||realpathSync(path)!==resolve(path)||s.isSymbolicLink()||(dir?!s.isDirectory():!s.isFile())||(s.mode&0o077)||(process.getuid&&s.uid!==process.getuid()))throw Error('Owner-only non-symlinked archive path required');
 return s;
}
export function createPrivateGoldServer({read,maxActive=4}={}){
 if(typeof read!=='function'||!Number.isInteger(maxActive)||maxActive<1||maxActive>8)throw Error('Invalid service configuration');
 let active=0;
 const server=createServer(async(req,res)=>{
  const send=(status,body)=>{if(res.destroyed||res.writableEnded)return;res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});res.end(JSON.stringify(body));};
  if(req.url!=='/gold-history')return send(404,{error:'Not found'});
  if(req.headers.origin)return send(403,{error:'Access denied'});
  if(req.method!=='POST')return send(405,{error:'Method not allowed'});
  const credential=req.headers.authorization;
  if(typeof credential!=='string'||credential.length>8192||!/^Bearer [A-Za-z0-9._-]+$/.test(credential))return send(401,{error:'Sign in required'});
  if(!/^application\/json(?:\s*;.*)?$/i.test(req.headers['content-type']||''))return send(415,{error:'JSON required'});
  if(Number(req.headers['content-length']||0)>2048)return send(413,{error:'Request too large'});
  if(active>=maxActive)return send(429,{error:'Service busy'});
  active++;
  try{
   const chunks=[];let length=0;
   for await(const chunk of req){length+=chunk.length;if(length>2048){send(413,{error:'Request too large'});return;}chunks.push(chunk);}
   let query;try{query=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'Invalid historical query'});}
   const result=await read({credential,query});
   if(!Number.isInteger(result?.status)||result.status<200||result.status>599)throw Error('Invalid gateway result');
   return send(result.status,result.body);
  }catch{return send(503,{error:'Historical archive unavailable'});}
  finally{active--;}
 });
 server.requestTimeout=10000;server.headersTimeout=5000;server.keepAliveTimeout=1000;server.maxConnections=16;server.maxHeadersCount=32;
 return server;
}
async function main(){
 const [configPath,...extra]=process.argv.slice(2);
 if(extra.length||!configPath||!isAbsolute(configPath))throw Error('Usage: node scripts/gold-history-service.mjs /private/approval.json');
 if(process.env.VERCEL||process.env.GITHUB_ACTIONS)throw Error('Durable private host required');
 process.umask(0o077);const folder=dirname(configPath);
 const config=()=>{privatePath(folder,true);privatePath(configPath);return JSON.parse(readFileSync(configPath,'utf8'));};
 const identity=validateDisplayApproval(config()),path=join(folder,'gold-histdata-bid.sqlite');
 privatePath(path);for(const p of [path+'-wal',path+'-shm']){try{privatePath(p);}catch(e){if(e.code!=='ENOENT')throw e;}}
 const archive=openGoldHistory({path,identity,readOnly:true,authorize:()=>{try{validateGoldImportApproval(config());return true;}catch{return false;}}});
 const read=createGoldHistoryGateway({archive,verifyOwner:async credential=>await verifyOwner(credential)?'verified-private-chart-owner':null,displayApproved:()=>{try{validateDisplayApproval(config());return true;}catch{return false;}}});
 const server=createPrivateGoldServer({read});
 server.on('error',()=>{archive.close();process.exitCode=1;});
 const stop=()=>server.close(()=>archive.close());
 process.once('SIGTERM',stop);process.once('SIGINT',stop);
 server.listen(8766,'127.0.0.1',()=>console.log('Private Gold history listening on loopback only'));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(()=>{console.error('Private Gold history startup refused');process.exitCode=1;});
