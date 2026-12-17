// PROPOSAL ONLY. Not deployed. Sends fired chart alerts to their own user through the existing OneSignal app.
type Alert={id:string;user_id:string;kind:string;price:number;fired_price:number;message:string};
const env=(name:string)=>Deno.env.get(name)??"";
const reply=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}});
// Constant-time comparison of two secrets.
async function same(a:string,b:string){const hash=async(v:string)=>new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(v)));const [x,y]=await Promise.all([hash(a),hash(b)]);let d=0;for(let i=0;i<x.length;i++)d|=x[i]^y[i];return d===0;}
export async function handle(request:Request,send:typeof fetch=fetch):Promise<Response>{
 const secret=env("PSP_CHART_ALERT_HOOK_SECRET");
 if(request.method!=="POST"||!secret||!(await same(request.headers.get("x-hook-secret")??"",secret)))return reply(403,{error:"Forbidden"});
 const key=env("SUPABASE_SERVICE_ROLE_KEY"),table=env("SUPABASE_URL")+"/rest/v1/psp_chart_alerts",headers={apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json"};
 const found=await send(table+"?push_state=eq.queued&select=id,user_id,kind,price,fired_price,message&order=fired_at&limit=50",{headers});
 if(!found.ok)return reply(502,{error:"Alerts unavailable"});
 let sent=0;
 for(const a of await found.json() as Alert[]){
  const price=Number(a.fired_price).toFixed(2),text={cross:"crossed",above:"is above",below:"is below"}[a.kind]??"reached";
  const push=await send("https://api.onesignal.com/notifications",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Key "+env("ONESIGNAL_REST_API_KEY")},body:JSON.stringify({app_id:env("ONESIGNAL_APP_ID"),target_channel:"push",include_aliases:{external_id:[a.user_id]},idempotency_key:a.id,headings:{en:"XAUUSD "+text+" "+price},contents:{en:a.message||"Your chart alert was triggered."},url:"https://pipsepaisa.com/advancedcharts/"})}).catch(()=>null);
  const state=push?.ok?"sent":"failed";if(push?.ok)sent++;
  await send(table+"?id=eq."+a.id+"&push_state=eq.queued",{method:"PATCH",headers:{...headers,Prefer:"return=minimal"},body:JSON.stringify({push_state:state})});
 }
 return reply(200,{sent});
}
if(typeof Deno!=="undefined"&&"serve" in Deno)Deno.serve(r=>handle(r));
