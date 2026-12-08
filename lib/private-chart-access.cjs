const {createGoldHistoryProxy}=require('./gold-history-proxy.cjs');
const BASE='https://etfolhinohgmskbfjoyh.supabase.co';
const PUB=process.env.SUPABASE_PUBLISHABLE_KEY||'sb_publishable_LgmfuH2ePiY8fxNGs7nTTA_FSS_oPBw';
const ORIGINS=new Set(['https://www.pipsepaisa.com','https://pipsepaisa.com']);
async function verifyOwner(header,fetcher=fetch){
 if(typeof header!=='string'||header.length>8192||!/^Bearer [A-Za-z0-9._-]+$/.test(header))return false;
 const headers={apikey:PUB,Authorization:header,'Content-Type':'application/json'};
 const user=await fetcher(BASE+'/auth/v1/user',{headers,redirect:'error',signal:AbortSignal.timeout(8000)});
 if(!user.ok)return false;
 const identity=await user.json();
 if(typeof identity.id!=='string'||identity.is_anonymous===true||!identity.email_confirmed_at)return false;
 const gate=await fetcher(BASE+'/rest/v1/rpc/psp_private_chart_access_v1',{method:'POST',headers,body:'{}',redirect:'error',signal:AbortSignal.timeout(8000)});
 return gate.ok&&(await gate.json())===true;
}
function createHandler({authorize=verifyOwner,workspace=null,history=createGoldHistoryProxy(),centralHistory=null}={}){
 return async(req,res)=>{
 const origin=String(req.headers.origin||'');
 res.setHeader('Cache-Control','private, no-store, max-age=0');res.setHeader('Vary','Origin, Authorization');
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
 if(ORIGINS.has(origin))res.setHeader('Access-Control-Allow-Origin',origin);
 res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
 if(origin&&!ORIGINS.has(origin))return res.status(403).json({error:'Access denied'});
 if(req.method==='OPTIONS')return res.status(204).end();
 if(req.method!=='POST')return res.status(405).json({error:'Method not allowed'});
 const header=String(req.headers.authorization||'');
 if(!/^Bearer [A-Za-z0-9._-]+$/.test(header)||header.length>8192)return res.status(401).json({error:'Sign in required'});
 if(Number(req.headers['content-length']||0)>4096)return res.status(413).json({error:'Request too large'});
 try{
  if(!await authorize(header))return res.status(403).json({error:'Access denied'});
  const body=typeof req.body==='string'?JSON.parse(req.body):req.body||{};
  if(body.mode==='check')return res.status(200).json({allowed:true});
  if(body.mode==='central-history'){
   if(!ORIGINS.has(origin)||Object.keys(body).some(k=>!['mode','query'].includes(k)))return res.status(400).json({error:'Invalid historical request'});
   if(typeof centralHistory!=='function')return res.status(503).json({error:'Central history not activated'});
   const result=await centralHistory({query:body.query});
   return res.status(result.status).json(result.body);
  }
  if(body.mode==='gold-history'){if(!ORIGINS.has(origin)||Object.keys(body).some(k=>!['mode','query'].includes(k)))return res.status(400).json({error:'Invalid historical request'});const result=await history({credential:header,query:body.query});return res.status(result.status).json(result.body);}
  if(body.mode!=='workspace'||!workspace||!ORIGINS.has(origin)||typeof body.nonce!=='string'||!/^[a-zA-Z0-9-]{20,80}$/.test(body.nonce))return res.status(400).json({error:'Invalid workspace request'});
  return res.status(200).json({html:workspace(origin,body.nonce),...(typeof centralHistory==='function'?{centralHistoryAvailable:true}:{})});
 }catch{return res.status(503).json({error:'Private workspace unavailable'});}
 };
}

module.exports={verifyOwner,createHandler};
