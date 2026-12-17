const {createGoldHistoryProxy}=require('./gold-history-proxy.cjs');
const BASE='https://etfolhinohgmskbfjoyh.supabase.co';
const PUB=process.env.SUPABASE_PUBLISHABLE_KEY||'sb_publishable_LgmfuH2ePiY8fxNGs7nTTA_FSS_oPBw';
const ORIGINS=new Set(['https://www.pipsepaisa.com','https://pipsepaisa.com']);
async function verifyOwner(header,fetcher=fetch){
 if(typeof header!=='string'||header.length>8192||!/^Bearer [A-Za-z0-9._-]+$/.test(header))return false;
 const headers={apikey:PUB,Authorization:header,'Content-Type':'application/json'};
 // Independent checks run together; both must still pass before access is granted.
 const [user,gate]=await Promise.all([
  fetcher(BASE+'/auth/v1/user',{headers,redirect:'error',signal:AbortSignal.timeout(8000)}),
  fetcher(BASE+'/rest/v1/rpc/psp_private_chart_access_v1',{method:'POST',headers,body:'{}',redirect:'error',signal:AbortSignal.timeout(8000)})
 ]);
 if(!user.ok||!gate.ok)return false;
 const [identity,allowed]=await Promise.all([user.json(),gate.json()]);
 return typeof identity.id==='string'&&identity.is_anonymous!==true&&!!identity.email_confirmed_at&&allowed===true;
}
// The existing end-user JWT is forwarded only to the trusted project RPC.
// No service role key, raw table grants, or credentials in response/cache.
function createCentralRpc(fetcher=fetch){
 const valid=credential=>typeof credential==='string'&&credential.length<=8192&&/^Bearer [A-Za-z0-9._-]+$/.test(credential);
 async function rpc(name,credential,body,signal){
  return fetcher(BASE+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:PUB,Authorization:credential,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',cache:'no-store',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(8000)});
 }
 return {
  centralAvailable:async credential=>{try{if(!valid(credential))return false;const r=await rpc('psp_central_chart_available_v1',credential,{});return r.ok&&(await r.json())===true;}catch{return false;}},
  centralHistory:async({query,credential,signal})=>{
   if(!valid(credential))return {status:403,body:{error:'Access denied'}};
   if(!query||typeof query!=='object'||Array.isArray(query))return {status:400,body:{error:'Invalid central historical request'}};
   try{
    const r=await rpc('psp_central_chart_page_v1',credential,{q:query},signal);
    if(r.status===401||r.status===403)return {status:403,body:{error:'Access denied'}};
    if(r.status===400)return {status:400,body:{error:'Invalid central historical request'}};
    if(!r.ok||signal?.aborted)return {status:503,body:{error:'Historical archive unavailable'}};
    const page=await r.json();
    if(!page||page.symbol!==query.symbol||page.target!==query.target||page.continuityGuaranteed!==false||!Array.isArray(page.bars)||page.bars.length>query.limit)return {status:503,body:{error:'Invalid historical response'}};
    return {status:200,body:page};
   }catch{return {status:503,body:{error:'Historical archive unavailable'}};}
  }
 };
}
// Read only after the token was accepted by the identity service; used as a key for request limits, never for permission.
function tokenSubject(header){try{return String(JSON.parse(Buffer.from(header.split('.')[1],'base64url').toString('utf8')).sub||'');}catch{return '';}}
// Per-runtime admission. A timed-out operation retains its slot until it actually
// settles; this avoids admitting unlimited work when an underlying driver hangs.
function requestedMode(body){try{return (typeof body==='string'?JSON.parse(body):body)?.mode;}catch{return null;}}
function createHandler({authorize=verifyOwner,workspace=null,history=createGoldHistoryProxy(),centralHistory=null,centralAvailable=null,centralConcurrency=8,centralQueue=48,centralDeadlineMs=20000,protectedIndicators=null}={}){
 if(!Number.isInteger(centralConcurrency)||centralConcurrency<1||centralConcurrency>16||!Number.isInteger(centralQueue)||centralQueue<0||centralQueue>64||!Number.isInteger(centralDeadlineMs)||centralDeadlineMs<10||centralDeadlineMs>25000)throw Error('Invalid history admission limits');
 let active=0;const waiting=[];
 function schedule(){
  while(active<centralConcurrency&&waiting.length){const job=waiting.shift();if(job.signal.aborted){job.resolve({status:503,body:{error:'Historical request cancelled'}});continue;}active++;
   Promise.resolve().then(()=>centralHistory({query:job.query,signal:job.signal,credential:job.credential})).then(job.resolve,()=>job.resolve({status:503,body:{error:'Historical archive unavailable'}})).finally(()=>{active--;schedule();});
  }
 }
 async function admitted(query,req,res,credential){
  if(active>=centralConcurrency&&waiting.length>=centralQueue)return {status:429,body:{error:'Historical request capacity reached'}};
  const ctl=new AbortController(),signal=ctl.signal;const abort=()=>ctl.abort();const close=()=>{if(!res.writableEnded)abort();};req.once?.('aborted',abort);res.once?.('close',close);
  const deadline=setTimeout(abort,centralDeadlineMs);
  let job,listener;
  try{
   const cancelled=new Promise(resolve=>{listener=()=>{const i=waiting.indexOf(job);if(i>=0)waiting.splice(i,1);resolve({status:503,body:{error:'Historical request deadline or cancellation'}});};signal.addEventListener('abort',listener,{once:true});});
   const work=new Promise(resolve=>{job={query,signal,resolve,credential};waiting.push(job);schedule();});
   if(req.aborted||res.destroyed)abort();
   return await Promise.race([work,cancelled]);
  }finally{clearTimeout(deadline);signal.removeEventListener('abort',listener);req.removeListener?.('aborted',abort);res.removeListener?.('close',close);}
 }
 return async(req,res)=>{
 const origin=String(req.headers.origin||'');
 res.setHeader('Cache-Control','private, no-store, max-age=0');res.setHeader('Vary','Origin, Authorization');
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
 if(ORIGINS.has(origin))res.setHeader('Access-Control-Allow-Origin',origin);
 res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
 // Lets the browser reuse one preflight; every POST is still authorized on its own.
 if(ORIGINS.has(origin))res.setHeader('Access-Control-Max-Age','7200');
 if(origin&&!ORIGINS.has(origin))return res.status(403).json({error:'Access denied'});
 if(req.method==='OPTIONS')return res.status(204).end();
 if(req.method!=='POST')return res.status(405).json({error:'Method not allowed'});
 const header=String(req.headers.authorization||'');
 if(!/^Bearer [A-Za-z0-9._-]+$/.test(header)||header.length>8192)return res.status(401).json({error:'Sign in required'});
 if(Number(req.headers['content-length']||0)>4096)return res.status(413).json({error:'Request too large'});
 try{
  const authStart=performance.now();
  // Availability is checked by the database with the caller's own token, so it can run beside authorization. Its answer is used only after access is granted.
  const availability=typeof centralHistory==='function'&&centralAvailable&&requestedMode(req.body)==='workspace'?Promise.resolve().then(()=>centralAvailable(header)):null;availability?.catch(()=>{});
  if(!await authorize(header))return res.status(403).json({error:'Access denied'});const authMs=performance.now()-authStart;
  const body=typeof req.body==='string'?JSON.parse(req.body):req.body||{};
  if(body.mode==='check')return res.status(200).json({allowed:true});
  if(body.mode==='central-history'){
   if(!ORIGINS.has(origin)||Object.keys(body).some(k=>!['mode','query'].includes(k)))return res.status(400).json({error:'Invalid historical request'});
   if(typeof centralHistory!=='function')return res.status(503).json({error:'Central history not activated'});
   const readStart=performance.now();const result=await admitted(body.query,req,res,header);const readMs=performance.now()-readStart;
   if(res.destroyed||req.aborted)return;
   res.setHeader('Server-Timing','auth;dur='+authMs.toFixed(1)+', history;dur='+readMs.toFixed(1));
   if(result.status===429)res.setHeader('Retry-After','2');
   return res.status(result.status).json(result.body);
  }
  if(body.mode==='protected-indicator'){
   if(!ORIGINS.has(origin)||Object.keys(body).some(k=>!['mode','query'].includes(k))||JSON.stringify(body).length>4096)return res.status(400).json({error:'Invalid indicator request'});
   if(!protectedIndicators)return res.status(503).json({error:'Protected indicators are not activated'});
   const ctl=new AbortController(),close=()=>{if(!res.writableEnded)ctl.abort();};req.once?.('aborted',close);res.once?.('close',close);
   try{const result=await protectedIndicators.handle({query:body.query,credential:header,user:tokenSubject(header),signal:ctl.signal});if(res.destroyed||req.aborted)return;if(result.retry)res.setHeader('Retry-After',String(result.retry));return res.status(result.status).json(result.body);}
   finally{req.removeListener?.('aborted',close);res.removeListener?.('close',close);}
  }
  if(body.mode==='gold-history'){if(!ORIGINS.has(origin)||Object.keys(body).some(k=>!['mode','query'].includes(k)))return res.status(400).json({error:'Invalid historical request'});const result=await history({credential:header,query:body.query});return res.status(result.status).json(result.body);}
  if(body.mode!=='workspace'||!workspace||!ORIGINS.has(origin)||typeof body.nonce!=='string'||!/^[a-zA-Z0-9-]{20,80}$/.test(body.nonce))return res.status(400).json({error:'Invalid workspace request'});
  const central=typeof centralHistory==='function'&&(centralAvailable===null||await (availability??centralAvailable(header)));
  const readyMs=performance.now()-authStart,renderStart=performance.now(),html=workspace(origin,body.nonce);
  res.setHeader('Server-Timing','auth;dur='+authMs.toFixed(1)+', access;dur='+readyMs.toFixed(1)+', render;dur='+(performance.now()-renderStart).toFixed(1));
  return res.status(200).json({html,...(central?{centralHistoryAvailable:true}:{}),...(protectedIndicators?{protectedIndicators:true}:{})});
 }catch{return res.status(503).json({error:'Private workspace unavailable'});}
 };
}

module.exports={verifyOwner,createHandler,createCentralRpc,BASE,PUB};
