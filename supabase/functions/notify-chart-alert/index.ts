// Based on the approved proposal. Deployment requires authorization; never send to a segment or browser-supplied recipient.
type AlertEvent={id:string;user_id:string;kind:'cross'|'above'|'below';price:number;name:string;message:string;attempts:number};
const env=(name:string)=>Deno.env.get(name)??"";
const reply=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
async function same(a:string,b:string){const hash=async(v:string)=>new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(v)));const [x,y]=await Promise.all([hash(a),hash(b)]);let d=0;for(let i=0;i<x.length;i++)d|=x[i]^y[i];return d===0;}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function handle(request:Request,send:typeof fetch=fetch):Promise<Response>{
 const secret=env("PSP_CHART_ALERT_HOOK_SECRET");
 if(request.method!=="POST"||!secret||!(await same(request.headers.get("x-hook-secret")??"",secret)))return reply(403,{error:"Forbidden"});
 const key=env("SUPABASE_SERVICE_ROLE_KEY"),base=env("SUPABASE_URL"),app=env("ONESIGNAL_APP_ID"),pushKey=env("ONESIGNAL_REST_API_KEY");
 if(!key||!base||!app||!pushKey)return reply(503,{error:"Background delivery is not configured"});
 const table=base+"/rest/v1/psp_chart_alert_events",headers={apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json"};
 const call=(url:string,options:RequestInit={})=>send(url,{...options,signal:AbortSignal.timeout(7000)});
 // A new request for a premium indicator. The database hands each notice out once; the administrators come from the database, never from the request.
 const body=await request.json().catch(()=>null),notice=body?.indicator_request;
 if(notice!==undefined){
  if(typeof notice!=="string"||!uuid.test(notice))return reply(400,{error:"Invalid notice"});
  try{
   const claimed=await call(base+"/rest/v1/rpc/psp_claim_indicator_request_notice_v1",{method:"POST",headers,body:JSON.stringify({p_notice:notice})}),row=claimed.ok?await claimed.json():null,admins=Array.isArray(row?.admins)?row.admins.filter((v:unknown)=>typeof v==="string"&&uuid.test(v)).slice(0,20):[];
   if(!admins.length)return reply(200,{sent:0});
   const push=await call("https://api.onesignal.com/notifications",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Key "+pushKey},body:JSON.stringify({app_id:app,target_channel:"push",include_aliases:{external_id:admins},idempotency_key:notice,headings:{en:"New indicator request"},contents:{en:"A member asks for access to "+String(row.title).slice(0,120)+"."},url:"https://pipsepaisa.com/admin/#indicator-requests"})});
   return reply(push.ok?200:502,{sent:push.ok?1:0});
  }catch{return reply(502,{error:"Notice delivery unavailable"});}
 }
 let found:Response;
 try{found=await call(table+"?push_state=eq.queued&attempts=lt.6&queued_at=gte."+encodeURIComponent(new Date(Date.now()-86400000).toISOString())+"&select=id,user_id,kind,price,name,message,attempts&order=queued_at.asc,id.asc&limit=12",{headers});}catch{return reply(502,{error:"Alert queue unavailable"});}
 if(!found.ok)return reply(502,{error:"Alert queue unavailable"});
 let events:AlertEvent[];try{events=await found.json();if(!Array.isArray(events))throw Error();}catch{return reply(502,{error:"Alert queue unavailable"});}
 let sent=0,failed=0,retry=0,unconfirmed=0;
 async function deliver(a:AlertEvent){
  if(!uuid.test(a.id)||!uuid.test(a.user_id)||!Number.isInteger(a.attempts)||a.attempts<0||a.attempts>=6||!['cross','above','below'].includes(a.kind)||!Number.isFinite(Number(a.price))){unconfirmed++;return;}
  let outcome:'queued'|'sent'|'failed'='queued';
  try{
   const text={cross:"crossed",above:"reached or exceeded",below:"reached or fell below"}[a.kind];
   const push=await call("https://api.onesignal.com/notifications",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Key "+pushKey},body:JSON.stringify({app_id:app,target_channel:"push",include_aliases:{external_id:[a.user_id]},idempotency_key:a.id,headings:{en:"XAUUSD "+text+" "+Number(a.price).toFixed(2)},contents:{en:a.message||a.name||"Your chart alert was triggered."},url:"https://www.pipsepaisa.com/advancedcharts/"})});
   if(push.ok){const result=await push.json();outcome=typeof result?.id==="string"&&result.id.length>0&&result.recipients!==0?"sent":"failed";}
   else if(push.status!==429&&push.status!==408&&push.status<500)outcome="failed";
  }catch{/* No response: retry this exact occurrence key, never generate a new one. */}
  const attempts=a.attempts+1;if(outcome==="queued"&&attempts>=6)outcome="failed";
  try{const saved=await call(table+"?id=eq."+a.id+"&push_state=eq.queued&attempts=eq."+a.attempts,{method:"PATCH",headers:{...headers,Prefer:"return=representation"},body:JSON.stringify({push_state:outcome,attempts})});if(!saved.ok){unconfirmed++;return;}const rows=await saved.json();if(!Array.isArray(rows)||rows.length!==1){unconfirmed++;return;}}catch{unconfirmed++;return;}
  if(outcome==="sent")sent++;else if(outcome==="failed")failed++;else retry++;
 }
 // A short bounded batch; concurrent calls still use the same stable OneSignal idempotency key and conditional acknowledgement.
 for(let i=0;i<events.length;i+=4)await Promise.all(events.slice(i,i+4).map(deliver));
 return reply(unconfirmed?502:200,{sent,failed,retry,unconfirmed});
}
if(typeof Deno!=="undefined"&&"serve" in Deno)Deno.serve(r=>handle(r));
