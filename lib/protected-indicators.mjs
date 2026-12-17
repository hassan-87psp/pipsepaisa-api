// Protected indicators run here, on the server. A subscriber receives computed drawings and input settings only:
// the source, the compiled program, logs, warnings, line numbers and engine errors never leave this module.
import {createHash} from 'node:crypto';
import {createPineService} from './pine-chart.mjs';
import {loadPineHistory} from './pine-history.mjs';
import {createProtectedCandles,SECONDS} from './protected-candles.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,SYMBOLS=Object.freeze({XAUUSD:Object.freeze({ticker:'XAUUSD',prefix:'BIQUOTE',description:'XAUUSD',type:'commodity',mintick:.01})});
const reply=(status,body)=>({status,body}),denied=()=>reply(403,{error:'Access denied'}),busy=retry=>({...reply(429,{error:'Indicator server is busy. It retries by itself.'}),retry});
// Only what the settings window needs. Internal ids and source line numbers are left out.
const inputOf=({key,type,title,def,options,min,max,step,group,inline,tooltip})=>({key,type,title,def,options,min,max,step,group,inline,tooltip});
const pick=(o,names)=>Object.fromEntries(names.map(k=>[k,o[k]]));
const COMMON=['id','display','offset','showLast','forceOverlay','title'];
const DRAW={lines:['id','force','x1','y1','x2','y2','xloc','extend','color','style','width'],boxes:['id','force','left','top','right','bottom','border_color','border_width','border_style','extend','xloc','bgcolor','text','text_size','text_color','text_halign','text_valign','text_wrap','text_font_family','text_formatting'],
 labels:['id','force','x','y','text','xloc','yloc','color','style','textcolor','size','textalign','tooltip','text_font_family','text_formatting'],polylines:['id','force','points','curved','closed','xloc','line_color','fill_color','line_style','line_width'],
 tables:['id','force','position','columns','rows','bgcolor','frame_color','frame_width','border_color','border_width','cells','merges']};
export function publicResult(r,times){
 const edges=new Set(r.fills.flatMap(f=>[f.from,f.to])),n=times.length,column=(points,f)=>{const a=new Array(n).fill(null);points.forEach((p,i)=>{a[i]=f(p)??null;});return a;};
 // A hidden plot is an internal value of the script: it is sent only where a visible fill is drawn from it.
 const plots=r.plots.filter(p=>p.display!==0||edges.has(p.id)).map(p=>({...pick(p,[...COMMON,'color','width','kind','style','lineStyle','trackPrice','histogramBase','join']),values:column(p.points,x=>x.value),...(p.points.some(x=>x.color!==undefined)?{colors:column(p.points,x=>x.color)}:{})}));
 return {title:r.title,shortTitle:r.shortTitle,overlay:r.overlay,behindChart:r.behindChart,precision:r.precision,bars:n,times,plots,
  shapes:r.shapes.filter(s=>s.display!==0).map(s=>({...pick(s,[...COMMON,'kind','style','char','location','size','text','minHeight','maxHeight']),marks:s.marks.map(m=>pick(m,['index','value','color','textColor']))})),
  candles:r.candles.filter(c=>c.display!==0).map(c=>({...pick(c,[...COMMON,'kind']),points:c.points.map(p=>p.open===undefined?null:[p.open,p.high,p.low,p.close,p.color,p.wickColor,p.borderColor])})),
  fills:r.fills.filter(f=>f.display!==0).map(f=>({...pick(f,[...COMMON,'from','to','gradient','gaps']),colors:f.colors})),
  backgrounds:r.backgrounds.filter(b=>b.display!==0).map(b=>({...pick(b,COMMON),colors:b.colors})),barColors:r.barColors.filter(b=>b.display!==0).map(b=>({...pick(b,COMMON),colors:b.colors})),
  ...Object.fromEntries(Object.entries(DRAW).map(([k,names])=>[k,r[k].map(o=>pick(o,names))])),
  linefills:r.linefills.map(f=>({id:f.id,color:f.color,line1:pick(f.line1,DRAW.lines),line2:pick(f.line2,DRAW.lines)}))};
}
export function createProtectedIndicators({source,previewSource,runtime,candles=createProtectedCandles(),clock=Date.now,depth=2000,freshMs=8000,seriesMs=55000,timeLimit=20000,maxSessions=6,maxCalculations=4,perMinute=40,startsPerMinute=12,deadlineMs=45000,onMetric=()=>{}}={}){
 const compiled=new Map(),shared={...runtime,compile(text){let p=compiled.get(text);if(!p){p=runtime.compile(text);if(compiled.size>=6)compiled.delete(compiled.keys().next().value);compiled.set(text,p);}return p;}};
 const programs=new Map(),sessions=new Map(),market=new Map(),loads=new Map(),usage=new Map(),failed=new Map();let calculating=0;
 const metrics={requests:0,calculations:0,full:0,reused:0,cancelled:0,lastMs:0,maxMs:0};
 // Limits are per account. The account id comes from the token the caller was just authorized with.
 function allow(user,kind,limit){const now=clock(),key=kind+user,row=(usage.get(key)??[]).filter(t=>now-t<60000);if(row.length>=limit){usage.set(key,row);return false;}row.push(now);usage.delete(key);usage.set(key,row);if(usage.size>2000)usage.delete(usage.keys().next().value);return true;}
 function inputs(defs,given){
  if(given===undefined)return {};if(!given||typeof given!=='object'||Array.isArray(given)||Object.keys(given).length>250)return null;const out={};
  for(const k of Object.keys(given).sort()){const def=defs.find(d=>d.key===k),v=given[k];if(!def||!(typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v)||typeof v==='string'&&v.length<=2000)||typeof v!==typeof def.def||def.options&&!def.options.includes(v))return null;if(v!==def.def)out[k]=v;}return out;
 }
 const toBar=r=>({time:r.openTime/1000,open:r.open,high:r.high,low:r.low,close:r.close,volume:Number.isSafeInteger(r.tickVolume)?r.tickVolume:NaN});
 // Candles are public and identical for everyone, so they are shared between calculations.
 async function history(symbol,res,bars,maxAge,signal){
  const key=symbol+':'+res,old=market.get(key);if(old&&old.bars>=bars&&clock()-old.at<maxAge)return old;if(loads.has(key)&&loads.get(key).bars>=bars)return loads.get(key).job;
  const job=(async()=>{const h=await loadPineHistory({feed:candles,symbol,res,base:SECONDS[res],maxBars:Math.max(bars,old?.bars??0),signal,previous:old?.history,now:clock}),rows=h.raw.map(toBar);if(h.open&&h.open.openTime/1000>(rows.at(-1)?.time??0))rows.push(toBar(h.open));const entry={history:h,rows,bars:Math.max(bars,old?.bars??0),at:clock()};market.delete(key);market.set(key,entry);while(market.size>24)market.delete(market.keys().next().value);return entry;})().finally(()=>loads.delete(key));
  loads.set(key,{bars,job});return job;
 }
 const columns=rows=>{const c={t:[],o:[],h:[],l:[],c:[],v:[]};for(const r of rows){c.t.push(r.time);c.o.push(r.open);c.h.push(r.high);c.l.push(r.low);c.c.push(r.close);c.v.push(r.volume);}return c;};
 const same=(a,b)=>a&&b&&a.time===b.time&&a.open===b.open&&a.high===b.high&&a.low===b.low&&a.close===b.close&&Object.is(a.volume,b.volume);
 function feed(s,key,rows){const sent=s.sent.get(key)??[];let keep=0;while(keep<sent.length&&keep<rows.length&&same(sent[keep],rows[keep]))keep++;const reset=key===''&&(!sent.length||keep<sent.length-1);if(reset)keep=0;s.service.handle({op:'feed',key,keep,columns:columns(rows.slice(keep)),reset});s.sent.set(key,rows);}
 async function calculate(s,signal){
  const stop=()=>{if(signal.aborted)throw Object.assign(Error('cancelled'),{cancelled:true});};
  const main=await history(s.symbol,s.resolution,depth,freshMs,signal);stop();let rows=main.rows.slice(-depth);
  // The window keeps its first candle while new ones arrive, so a new candle never forces a complete recalculation.
  const prior=s.sent.get('');if(prior?.length){const at=main.rows.findIndex(r=>r.time===prior[0].time);if(at>=0&&main.rows.length-at<=depth+500)rows=main.rows.slice(at);else{const first=prior.findIndex(r=>r.time===main.rows[0].time);if(first>0&&prior.length-first+main.rows.length<=2*depth)rows=[...prior.slice(0,first),...main.rows];if(rows.length>depth+500)rows=rows.slice(-depth);}}
  const base=SECONDS[s.resolution],need=res=>SECONDS[res]<base?1000:Math.max(1000,Math.min(5000,Math.ceil((clock()/1000-rows[0].time)/SECONDS[res])+500));
  const load=async q=>{const key=q.symbol+':'+q.timeframe;s.needs.set(key,q);let entry=null;if(Object.hasOwn(SYMBOLS,q.symbol)&&candles.supports(q.timeframe)&&s.needs.size<=24){for(let i=0;i<2&&!entry;i++)try{entry=await history(q.symbol,q.timeframe,need(q.timeframe),seriesMs,signal);}catch(e){stop();if(i)throw e;}}stop();if(entry){const n=need(q.timeframe);s.series.set(key,entry.rows.slice(-n));}else s.series.set(key,null);};
  const all=async list=>{const queue=[...list];await Promise.all(Array.from({length:3},async()=>{for(let q;(q=queue.shift());)await load(q);}));};
  await all(s.needs.values());stop();
  s.service.handle({op:'context',context:{symbol:SYMBOLS[s.symbol],timeframe:s.resolution,live:true,now:clock(),timeLimit}});feed(s,'',rows);
  const push=key=>{const r=s.series.get(key);if(r)feed(s,key,r);else s.service.handle({op:'feed',key,unavailable:true});};for(const key of s.needs.keys())push(key);
  for(let round=0;round<6;round++){
   stop();const began=performance.now(),first=!s.open,out=s.service.handle(first?{op:'open',id:'x',source:s.source,overrides:s.inputs}:{op:'calc',id:'x',full:true}),ms=performance.now()-began;metrics.lastMs=ms;metrics.maxMs=Math.max(metrics.maxMs,ms);
   if(!out.needSeries){s.open=true;metrics.calculations++;if(first)metrics.full++;s.result=publicResult(out.result,rows.map(r=>r.time));s.at=clock();s.tag=createHash('sha256').update(JSON.stringify(s.result)).digest('base64url').slice(0,22);onMetric({ms,first,bars:rows.length});return;}
   await all(out.needSeries);for(const q of out.needSeries)push(q.symbol+':'+q.timeframe);
  }
  throw Error('Requested series could not be resolved');
 }
 // Identical requests share one calculation. It is cancelled as soon as nobody waits for it any more.
 function join(s,signal){
  if(!s.job){const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),deadlineMs);calculating++;s.waiting=0;s.abort=ctl;s.job=calculate(s,ctl.signal).catch(e=>{if(e.cancelled||ctl.signal.aborted)metrics.cancelled++;else{failed.set(s.key,clock()+15000);if(failed.size>200)failed.delete(failed.keys().next().value);}sessions.delete(s.key);throw e;}).finally(()=>{clearTimeout(timer);calculating--;s.job=null;});s.job.catch(()=>{});}
  const job=s.job,ctl=s.abort;s.waiting++;
  return new Promise((resolve,reject)=>{let done=false;const leave=()=>{if(done)return;done=true;signal?.removeEventListener('abort',leave);if(--s.waiting===0&&s.job===job)ctl.abort();reject(Object.assign(Error('cancelled'),{cancelled:true}));};if(signal?.aborted)return leave();signal?.addEventListener('abort',leave,{once:true});const settle=f=>v=>{if(done)return;done=true;s.waiting--;signal?.removeEventListener('abort',leave);f(v);};job.then(settle(resolve),settle(reject));});
 }
 async function run(q,{credential,user,signal}){
  if(Object.keys(q).some(k=>!['op','id','symbol','resolution','inputs','tag','previewPage'].includes(k))||!UUID.test(q.id??'')||!Object.hasOwn(SYMBOLS,q.symbol??'')||typeof q.resolution!=='string'||!candles.supports(q.resolution)||q.tag!==undefined&&typeof q.tag!=='string')return reply(400,{error:'Invalid indicator request'});
  // The entitlement is checked by the database on every request, before anything cached is read.
  const id=q.id.toLowerCase(),known=programs.get(id);
  if(q.previewPage!==undefined&&!UUID.test(q.previewPage))return reply(400,{error:'Invalid indicator request'});
  const args={credential,id,revision:known?.revision??null,signal};
  let grant=await source(args),preview=false;
  if(!grant&&q.previewPage&&previewSource){grant=await previewSource({...args,page:q.previewPage});preview=Boolean(grant);}
  if(!grant)return denied();
  let program=known;if(!known||grant.revision!==known.revision){if(typeof grant.source!=='string')return reply(503,{error:'Indicator unavailable'});program={revision:grant.revision,source:grant.source,title:grant.title};programs.set(id,program);for(const [k,s] of sessions)if(s.id===id&&!s.job)sessions.delete(k);}
  program.meta??=shared.compile(program.source).inputs.map(inputOf);const values=inputs(program.meta,q.inputs);if(!values)return reply(400,{error:'Invalid indicator settings',inputs:program.meta});
  const key=JSON.stringify([id,program.revision,q.symbol,q.resolution,values]);let s=sessions.get(key);
  if((failed.get(key)??0)>clock())return busy(15);
  if(!s){if(!allow(user,'s',startsPerMinute))return busy(20);if(calculating>=maxCalculations)return busy(3);s={key,id,source:program.source,inputs:values,symbol:q.symbol,resolution:q.resolution,service:createPineService(shared),sent:new Map(),series:new Map(),needs:new Map(),open:false,at:-Infinity,job:null};for(const [k,x] of sessions){if(sessions.size<maxSessions)break;if(!x.job)sessions.delete(k);}if(sessions.size>=maxSessions)return busy(3);}
  sessions.delete(key);sessions.set(key,s);
  if(s.result&&clock()-s.at<freshMs)metrics.reused++;else{if(!s.job&&calculating>=maxCalculations)return busy(3);await join(s,signal);}
  let window={};
  if(preview){
   // Start the clock only after the first successful calculation. Recheck after a slow or cached calculation.
   const lease=await previewSource({...args,page:q.previewPage,finish:true});
   if(!lease||!Number.isSafeInteger(lease.remainingMs)||lease.remainingMs<=0)return denied();
   window={previewRemainingMs:lease.remainingMs};
  }
  if(q.tag===s.tag)return reply(200,{unchanged:true,tag:s.tag,...window});
  return reply(200,{tag:s.tag,title:program.title,inputs:program.meta,result:s.result,...window});
 }
 // For administrators only, before an indicator is switched on. The database refuses everyone else, and the script itself is not returned.
 async function check(q,{credential,signal}){
  if(Object.keys(q).length!==2||!UUID.test(q.id??''))return reply(400,{error:'Invalid indicator request'});const row=await source({credential,id:q.id.toLowerCase(),revision:null,manage:true,signal});if(!row)return denied();
  try{const p=runtime.compile(row.source);return reply(200,{ok:true,revision:row.revision,title:p.declaration.title,inputs:p.inputs.length});}catch(e){return reply(200,{ok:false,revision:row.revision,line:Number.isInteger(e.line)?e.line:null,error:String(e.message).slice(0,240)});}
 }
 async function handle({query,credential,user,signal}){
  if(!query||typeof query!=='object'||Array.isArray(query)||typeof user!=='string'||!user)return reply(400,{error:'Invalid indicator request'});metrics.requests++;
  if(!allow(user,'r',perMinute))return busy(20);
  try{
   if(query.op==='check')return await check(query,{credential,signal});
   if(query.op==='run')return await run(query,{credential,user,signal});
   return reply(400,{error:'Invalid indicator request'});
  }catch(e){return e.cancelled?reply(499,{error:'Cancelled'}):reply(503,{error:'This indicator could not be calculated now. It retries by itself.'});}// Engine messages can quote the script, so they are never returned or logged.
 }
 return {handle,metrics:()=>({...metrics,sessions:sessions.size,calculating})};
}
// Database access with the caller's own token. Reading a source additionally needs the server key, so a subscriber's token alone is refused.
export function createProtectedSource({base,apikey,key,fetcher=fetch}){
 const rpc=(name,credential,body,signal)=>fetcher(base+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey,Authorization:credential,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',cache:'no-store',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000)});
 return {
  async previewSource({credential,id,revision,page,finish=false,signal}){
   const r=await rpc('psp_premium_preview_source_v1',credential,{p_indicator:id,p_revision:revision,p_key:key,p_page:page,p_finish:finish},signal);
   if(r.status===401||r.status===403||r.status===404)return null;if(!r.ok)throw Error('preview');
   const v=await r.json();return v&&v.id===id&&(finish||Number.isInteger(v.revision))?v:null;
  },
  async source({credential,id,revision,manage=false,signal}){const r=await rpc('psp_protected_indicator_source_v1',credential,{p_indicator:id,p_revision:revision,p_key:key,p_manage:manage},signal);if(r.status===401||r.status===403)return null;if(!r.ok)throw Error('source');const v=await r.json();return v&&v.id===id&&Number.isInteger(v.revision)?v:null;}
 };
}
