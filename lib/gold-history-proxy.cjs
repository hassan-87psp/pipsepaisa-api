// Disabled by default. A separately approved, operator-controlled HTTPS host is required.
// Never accept a client-supplied URL or send credentials to a fallback provider.
const ENDPOINT='https://history.pipsepaisa.com/gold-history';
const widths=Object.freeze({'1':60000,'5':300000,'15':900000,'30':1800000,'60':3600000,'240':14400000,D:86400000});
function createGoldHistoryProxy({fetcher=fetch,env=process.env,clock=Date.now}={}){
 return async function read({credential,query}={}){
  const fail=(status,error)=>({status,body:{error}});
  if(env.PSP_GOLD_HISTORY_ENABLED!=='true'||env.PSP_GOLD_HISTORY_ORIGIN!=='https://history.pipsepaisa.com'||env.PSP_GOLD_HISTORY_DISPLAY_APPROVED!=='true')return fail(503,'Deep historical archive is not enabled');
  if(typeof credential!=='string'||credential.length>8192||!/^Bearer [A-Za-z0-9._-]+$/.test(credential))return fail(401,'Sign in required');
  if(!query||typeof query!=='object'||Array.isArray(query)||Object.keys(query).some(k=>!['symbol','resolution','before','limit'].includes(k))||query.symbol!=='XAUUSD'||!Object.hasOwn(widths,query.resolution))return fail(400,'Invalid historical query');
  const w=widths[query.resolution],now=clock(),before=query.before??Math.floor(now/w)*w,limit=query.limit??500;
  if(!Number.isSafeInteger(before)||before<=0||before>now||before%w!==0||!Number.isInteger(limit)||limit<1||limit>1000)return fail(400,'Invalid historical page');
  try{
   const res=await fetcher(ENDPOINT,{method:'POST',headers:{Authorization:credential,'Content-Type':'application/json'},body:JSON.stringify({symbol:'XAUUSD',resolution:query.resolution,before,limit}),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(25000)});
   if(res.status===401||res.status===403)return fail(403,'Access denied');
   if(res.status===429)return fail(429,'Historical archive busy');
   if(!res.ok||!res.body)return fail(503,'Historical archive unavailable');
   const reader=res.body.getReader();let size=0,chunks=[];
   try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>512000){await reader.cancel();throw Error('Oversized history');}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}
   const d=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   if(d.symbol!=='XAUUSD'||d.provider!=='histdata'||d.priceBasis!=='bid'||d.resolution!==query.resolution||d.mode!=='historical-only'||d.live!==false||d.continuityGuaranteed!==false||!Array.isArray(d.bars)||d.bars.length>limit)throw Error('Incompatible series');
   let previous=0;const bars=d.bars.map(r=>{
    if(!Number.isSafeInteger(r.time)||r.time<=previous||r.time>=before||r.time%w!==0||![r.open,r.high,r.low,r.close].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>0)||r.high<Math.max(r.open,r.low,r.close)||r.low>Math.min(r.open,r.high,r.close)||r.volume!==null||r.expectedMinutes!==w/60000||!Number.isInteger(r.observedMinutes)||r.observedMinutes<1||r.observedMinutes>r.expectedMinutes||r.complete!==(r.observedMinutes===r.expectedMinutes))throw Error('Invalid historical candle');
    previous=r.time;return {time:r.time,open:r.open,high:r.high,low:r.low,close:r.close,volume:null,observedMinutes:r.observedMinutes,expectedMinutes:r.expectedMinutes,complete:r.complete};
   });
   const nextBefore=bars[0]?.time??null;if(d.nextBefore!==nextBefore)throw Error('Invalid historical cursor');
   return {status:200,body:{symbol:'XAUUSD',provider:'histdata',priceBasis:'bid',resolution:query.resolution,mode:'historical-only',live:false,continuityGuaranteed:false,bars,nextBefore}};
  }catch{return fail(503,'Historical archive unavailable');}
 };
}
module.exports={createGoldHistoryProxy};
