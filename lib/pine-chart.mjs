// Pine execution service and chart renderer for the protected workspace.
// Every exported function is self-contained: renderWorkspace embeds them in the chart sandbox via toString().

// Owns compiled programs, sessions and candle stores. Runs inside a sandboxed worker, or inline when workers are unavailable.
export function createPineService(runtime){
 const programs=new Map(),sessions=new Map(),stores=new Map();let context={live:false};
 const program=source=>{let p=programs.get(source);if(!p){p=runtime.compile(source);if(programs.size>=8)programs.delete(programs.keys().next().value);programs.set(source,p);}else{programs.delete(source);programs.set(source,p);}return p;};
 const rowsOf=(c,n)=>{const r=new Array(n);for(let i=0;i<n;i++)r[i]={time:c.t[i],open:c.o[i],high:c.h[i],low:c.l[i],close:c.c[i],volume:c.v?c.v[i]:NaN};return r;};
 function feed(m){if(m.reset&&m.key==='')stores.clear();if(m.unavailable){stores.set(m.key,{rows:[],unavailable:true});return {};}let s=stores.get(m.key);if(!s||s.unavailable){s={rows:[]};stores.set(m.key,s);}s.rows.length=Math.min(s.rows.length,m.keep??0);const add=rowsOf(m.columns,m.columns.t.length);for(const r of add)s.rows.push(r);if(m.key===''&&m.reset)for(const x of sessions.values())x.run=null;return {rows:s.rows.length};}
 // Provider history supplies closed candles. The open requested candle follows genuine chart candles and observed closes only.
 function develop(){
  const chart=stores.get('')?.rows,last=chart?.at(-1);if(!last||!context.live||!context.timeframe)return;const base=runtime.timeframe(context.timeframe),ticker=context.symbol?.ticker;
  for(const [key,s] of stores){const at=key.lastIndexOf(':');if(key===''||s.unavailable||!s.rows.length||key.slice(0,at)!==ticker)continue;const tf=runtime.timeframe(key.slice(at+1)),tail=s.rows.at(-1);
   if(tf.sec>base.sec){for(const b of chart.slice(-3)){const start=runtime.bounds(tf,b.time*1000)[0]/1000,row=s.rows.at(-1);if(start===row.time){row.high=Math.max(row.high,b.high);row.low=Math.min(row.low,b.low);row.close=b.close;}else if(start>row.time){let i=chart.length-1;while(i>0&&chart[i-1].time>=start)i--;let h=-Infinity,l=Infinity;for(let k=i;k<chart.length;k++){h=Math.max(h,chart[k].high);l=Math.min(l,chart[k].low);}s.rows.push({time:start,open:chart[i].open,high:h,low:l,close:chart.at(-1).close,volume:NaN});}}}
   else if(tf.sec<base.sec){const t=Math.floor((context.now??Date.now())/1000/tf.sec)*tf.sec;if(t<last.time||t>=last.time+base.sec)continue;if(tail.time===t){tail.high=Math.max(tail.high,last.close);tail.low=Math.min(tail.low,last.close);tail.close=last.close;}else if(t>tail.time)s.rows.push({time:t,open:last.close,high:last.close,low:last.close,close:last.close,volume:NaN});}
  }
 }
 const options=style=>({...style,resolve:true,symbol:context.symbol,symbols:context.symbols,timeframe:context.timeframe,tradingSchedule:context.schedule??undefined,live:context.live,view:context.view,now:context.now,securitySeries:stores,timeLimit:context.timeLimit??20000});
 function calculate(run,from){const chart=stores.get('')?.rows??[];if(!chart.length)throw Error('No candles are loaded for this chart yet');develop();try{const u=run.update(chart,options({}));const r=run.result(from===undefined?0:Math.min(from,u.from));r.offset=u.offset;r.full=r.from===0;r.truncated=u.offset>0;return r;}catch(e){if(e.needSeries)return {needSeries:e.needSeries};throw e;}}
 const describe=p=>({title:p.declaration.title,kind:p.declaration.kind,overlay:p.declaration.overlay===true,inputs:p.inputs,conditions:p.outputs.filter(o=>o.kind==='alertcondition').map(o=>o.titleConst??'Alert'),version:p.version,outputs:p.outputs.length,lines:p.lines});
 function handle(m){
  switch(m.op){
   case 'context':context={...context,...m.context};return {};
   case 'feed':return feed(m);
   case 'describe':return describe(program(m.source));
   case 'check':{const p=program(m.source),s=runtime.start(p,options({...m.style,overrides:m.overrides??{}})),r=calculate(s);return r.needSeries?r:{...describe(p),result:r};}
   case 'open':{const p=program(m.source),s={run:null,source:m.source,overrides:m.overrides??{},style:m.style??{}};s.run=runtime.start(p,options({...s.style,overrides:s.overrides}));const r=calculate(s.run);if(r.needSeries)return r;sessions.set(m.id,s);return {...describe(p),result:r};}
   // Live updates carry only the trade list; the complete strategy report is produced on request.
   case 'calc':{const s=sessions.get(m.id);if(!s)throw Error('Indicator session is closed');let fresh=false;if(!s.run){s.run=runtime.start(program(s.source),options({...s.style,overrides:s.overrides}));fresh=true;}let r;try{r=calculate(s.run,fresh||m.full?undefined:Infinity);}catch(e){s.run=null;throw e;}if(r.needSeries)s.run=null;if(r.strategy)r.strategy={trades:r.strategy.trades,openTrades:r.strategy.openTrades};return r.needSeries?r:{result:r};}
   case 'rename':{const s=sessions.get(m.from);if(s){sessions.delete(m.from);sessions.set(m.id,s);}return {};}
   case 'close':sessions.delete(m.id);return {};
   case 'inventory':return runtime.inventory();
  }
  throw Error('Invalid Pine operation');
 }
 return {handle};
}

// Message transport. Scripts cannot reach it: the engine exposes no host objects to Pine code.
export function createPineTransport({workerSource,createService,limitMs=45000}){
 let worker=null,local=null,sequence=0,broken=false,onReset=null;const pending=new Map();
 const settle=(id,ok,value)=>{const p=pending.get(id);if(!p)return;pending.delete(id);clearTimeout(p.timer);ok?p.resolve(value):p.reject(Object.assign(Error(value.message),{line:value.line,column:value.column}));};
 function stop(reason){worker?.terminate();worker=null;for(const id of [...pending.keys()])settle(id,false,{message:reason});}
 function connect(){if(worker||broken)return;try{const url=URL.createObjectURL(new Blob([workerSource()],{type:'text/javascript'}));worker=new Worker(url);URL.revokeObjectURL(url);worker.onmessage=e=>settle(e.data.id,e.data.ok,e.data.value);const active=worker;worker.onerror=e=>{e.preventDefault?.();if(worker!==active)return;stop('Pine worker stopped.');onReset?.('Pine worker stopped.');};}catch{broken=true;worker=null;}}
 return {
  get mode(){return worker?'worker':'inline';},
  async call(message,transfer){connect();if(!worker){local??=createService();return local.handle(message);}const id=++sequence;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{stop('Pine execution exceeded '+limitMs/1000+' seconds and was stopped.');onReset?.();},limitMs);pending.set(id,{resolve,reject,timer,op:message.op});try{worker.postMessage({id,message},transfer??[]);}catch(e){settle(id,false,e);}});},
  // A synchronous calculation cannot process a queued cancel message. Retire
  // only a busy worker. An idle one retains its bounded compiled-program cache.
  cancel(){if(!worker||![...pending.values()].some(p=>['calc','check','open'].includes(p.op)))return false;stop('Chart changed during calculation.');return true;},
  stop,set onReset(fn){onReset=fn;}
 };
}

// Draws Pine outputs with chart series plus pane primitives, so visuals stay aligned while panning, zooming and resizing.
export function createPineLayer(host){
 const {chart,LWC,root,transport}=host,items=new Map(),series=new Map(),loading=new Map(),DASH={solid:0,dotted:1,dashed:2},FONT='-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif',SIZE={auto:0,tiny:8,small:10,normal:14,large:20,huge:36};
 let sent={first:null,count:0,last:null,identity:null,offset:0},disposed=false,timer=null,running=false,again=false,colorMap=null,retry=null,generation=0,lastRefresh=0;const metrics={calculations:0,lastMs:0,maxMs:0,fullMs:0,draws:0,drawMs:0,seriesFetchMs:0,workerMs:0,seriesFetches:0,seriesReused:0};
 let controller=new AbortController();
 const timeScale=()=>chart.timeScale(),finite=Number.isFinite,seen=new Map();
 const columns=rows=>{const n=rows.length,c={};for(const [k,p] of [['t','time'],['o','open'],['h','high'],['l','low'],['c','close'],['v','volume']]){const a=c[k]=new Float64Array(n);for(let i=0;i<n;i++)a[i]=rows[i][p]??NaN;}return c;};
 const feed=(key,keep,rows,reset)=>{const c=columns(rows);return transport.call({op:'feed',key,keep,columns:c,reset},Object.values(c).map(a=>a.buffer));};
 // ---- Candle synchronisation: only changed candles are transferred.
 const LIMIT=5000;
 const sameCandle=(a,b)=>a==null||b==null?a==null&&b==null:['time','open','high','low','close','volume'].every(k=>Object.is(a[k],b[k]));
 function context(){const x=host.context();return {symbol:x.symbol,timeframe:x.timeframe,schedule:x.schedule,live:true,now:Date.now()};}
 async function sync(rows){
  const x=host.context(),identity=x.symbol.ticker+'|'+x.timeframe,first=Math.max(0,rows.length-LIMIT);await transport.call({op:'context',context:context()});
  let at=sent.identity===identity&&sent.first!==null?host.indexOf(sent.first):-1;const count=at<0?0:rows.length-at,known=at>=0&&count>=sent.count&&rows[at+sent.count-1]?.time===sent.last?.time&&sameCandle(rows[at+sent.count-2],sent.prior)&&count<=LIMIT+1000&&(at===0||sent.count>=LIMIT);
  if(known){sent.offset=at;if(count!==sent.count||!sameCandle(rows.at(-1),sent.last))await feed('',Math.max(0,sent.count-2),rows.slice(at+Math.max(0,sent.count-2)));sent.count=count;}
  else{if(sent.identity!==identity)for(const s of series.values()){s.ready=false;s.sent=null;}sent={identity,first:rows[first].time,count:rows.length-first,offset:first};await feed('',0,rows.slice(first),true);for(const [key,s] of series)if(s.ready)await push(key,s,true);}
  sent.last={...rows.at(-1)};sent.prior=rows.length>1?{...rows.at(-2)}:null;
 }
 // Requested history does not depend on the chart timeframe, only its depth does. Fresh history that is deep enough is reused
 // at exactly the depth a new request would return, so results stay identical; anything else is requested again.
 function reuse(s){const bars=host.seriesBars?.(s.timeframe,{first:sent.first,count:sent.count});if(!s.rows?.length||!Number.isFinite(bars)||bars>s.bars||Date.now()-s.at>55000)return false;s.view=bars;s.unavailable=false;s.ready=true;metrics.seriesReused++;return true;}
 const view=s=>s.view&&s.rows.length>s.view?s.rows.slice(-s.view-Math.max(0,s.rows.length-(s.history?.raw?.length??s.rows.length))):s.rows;
 async function push(key,s,full){if(s.unavailable)return transport.call({op:'feed',key,unavailable:true});const rows=view(s);let keep=0;if(!full&&s.sent){while(keep<s.sent.length&&keep<rows.length&&sameCandle(s.sent[keep],rows[keep]))keep++;}await feed(key,keep,rows.slice(keep));s.sent=rows;}
 // A refused, limited or interrupted request says nothing about the market. The script waits and retries; it never calculates with the gap.
 const temporary=e=>/BUDGET|LIMIT|CANCEL|COOLDOWN|cooldown|timed? ?out|network|fetch|abort/i.test((e?.code??'')+' '+(e?.name??'')+' '+(e?.message??''))||e?.status===429||e?.status>=500;
 async function fetchSeries({symbol,timeframe},signal){signal.throwIfAborted();const key=symbol+':'+timeframe;if(loading.has(key))return loading.get(key);const job=(async()=>{const s=series.get(key)??{symbol,timeframe},identity=sent.identity;if(!s.ready&&reuse(s)){await push(key,s,true);return;}try{const started=performance.now();const h=await host.loadSeries(symbol,timeframe,s.history,{first:sent.first,count:sent.count,signal});signal.throwIfAborted();metrics.seriesFetchMs+=performance.now()-started;metrics.seriesFetches++;s.rows=h.rows;s.history=h.history;s.bars=s.view=h.bars??h.rows.length;s.unavailable=!h.rows.length;s.ready=true;s.failures=0;}catch(e){signal.throwIfAborted();s.failures=(s.failures??0)+1;if(!s.ready&&temporary(e)){series.set(key,s);throw Error('Waiting for '+symbol+' '+timeframe+' history');}if(!s.ready){s.unavailable=true;s.ready=true;s.rows=[];s.reason=String(e.message).slice(0,160);}}s.at=Date.now();series.delete(key);series.set(key,s);while(series.size>40)series.delete(series.keys().next().value);if(identity!==sent.identity){s.ready=false;return;}await push(key,s,!s.sent);})().finally(()=>{if(loading.get(key)===job)loading.delete(key);});loading.set(key,job);return job;}
 async function ensure(list,signal=controller.signal){const queue=list.slice();await Promise.all(Array.from({length:3},async()=>{for(let q;(q=queue.shift());)try{await fetchSeries(q,signal);}catch(e){if(disposed||signal.aborted)throw e;await new Promise(r=>setTimeout(r,1200));await fetchSeries(q,signal);}}));}
 async function resolved(message){const signal=controller.signal;for(let round=0;round<6;round++){signal.throwIfAborted();const started=performance.now(),r=await transport.call(message);metrics.workerMs+=performance.now()-started;if(!r.needSeries)return r;await ensure(r.needSeries,signal);}throw Error('Requested series could not be resolved');}

 // ---- Coordinates and drawing helpers.
 // The library answers 0 for a position between two candles, so those are interpolated.
 const X=i=>{const at=sent.offset+i,base=Math.floor(at),x=timeScale().logicalToCoordinate(base);return x===null||!Number.isFinite(at)?null:at===base?x:x+(at-base)*timeScale().options().barSpacing;};
 const indexAt=ms=>{const t=ms/1000,n=host.size(),first=sent.offset,step=host.context().seconds;if(!finite(t))return NaN;if(t>=host.timeAt(n-1))return n-1-first+(t-host.timeAt(n-1))/step;if(t<=host.timeAt(first))return (t-host.timeAt(first))/step;let lo=first,hi=n-1;while(hi-lo>1){const m=lo+hi>>1;if(host.timeAt(m)<=t)lo=m;else hi=m;}return lo-first+(t-host.timeAt(lo))/(host.timeAt(hi)-host.timeAt(lo));};
 const place=(v,xloc)=>X(xloc==='bar_time'?indexAt(v):v);
 const priceY=item=>{const s=item.overlay?host.priceSeries():item.scale;return p=>finite(p)&&s?s.priceToCoordinate(p):null;};
 const widths=new Map(),measure=(ctx,text)=>{const k=ctx.font+'|'+text;let w=widths.get(k);if(w===undefined){if(widths.size>5000)widths.clear();w=ctx.measureText(text).width;widths.set(k,w);}return w;};
 const font=(size,family,format)=>(format&2?'italic ':'')+(format&1?'bold ':'')+size+'px '+(family==='family_monospace'?'ui-monospace,Consolas,monospace':FONT);
 const stroke=(ctx,color,width,style)=>{ctx.strokeStyle=color;ctx.lineWidth=width;ctx.setLineDash(style==='dashed'?[width*4+2,width*3+2]:style==='dotted'?[width,width*2+1]:[]);};
 function segment(x1,y1,x2,y2,extend,w){if(x1===x2){if(extend==='none')return [x1,y1,x2,y2];return null;}const k=(y2-y1)/(x2-x1),l=x1<x2;let a=[x1,y1],b=[x2,y2];const at=x=>[x,y1+k*(x-x1)];if(extend==='both'||extend==='right'){const p=at(l?Math.max(w+20,x2):Math.max(w+20,x1));if(l)b=p;else a=p;}if(extend==='both'||extend==='left'){const p=at(l?Math.min(-20,x1):Math.min(-20,x2));if(l)a=p;else b=p;}return [...a,...b];}
 function arrow(ctx,x,y,angle,size){ctx.setLineDash([]);ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x-size*Math.cos(angle-.45),y-size*Math.sin(angle-.45));ctx.moveTo(x,y);ctx.lineTo(x-size*Math.cos(angle+.45),y-size*Math.sin(angle+.45));ctx.stroke();}
 function lineShape(l,y,w,h){let x1=place(l.x1,l.xloc),x2=place(l.x2,l.xloc);const y1=y(l.y1),y2=y(l.y2);if(x1===null||x2===null||y1===null||y2===null||!finite(x1)||!finite(x2))return null;if(Math.abs(x1-x2)<1e-6&&l.extend!=='none'){const up=Math.min(y1,y2),down=Math.max(y1,y2);return y1===y2?[l.extend==='right'?x1:0,y1,l.extend==='left'?x1:w,y2]:[x1,l.extend==='left'?up:0,x2,l.extend==='right'&&y2<y1?down:h];}return segment(x1,y1,x2,y2,l.extend,w);}
 function drawLine(ctx,l,y,w,h){const s=lineShape(l,y,w,h);if(!s||!l.color||Math.max(s[0],s[2])<-5||Math.min(s[0],s[2])>w+5)return;stroke(ctx,l.color,l.width,l.style);const half=l.width%2/2;const flat=s[1]===s[3]?Math.round(s[1])+half-s[1]:0,erect=s[0]===s[2]?Math.round(s[0])+half-s[0]:0;ctx.beginPath();ctx.moveTo(s[0]+erect,s[1]+flat);ctx.lineTo(s[2]+erect,s[3]+flat);ctx.stroke();const a=Math.atan2(s[3]-s[1],s[2]-s[0]),size=6+l.width*2;if(l.style==='arrow_right'||l.style==='arrow_both')arrow(ctx,s[2],s[3],a,size);if(l.style==='arrow_left'||l.style==='arrow_both')arrow(ctx,s[0],s[1],a+Math.PI,size);}
 function wrap(ctx,text,width){const out=[];for(const raw of text.split('\n')){let line='';for(const word of raw.split(' ')){const next=line?line+' '+word:word;if(line&&measure(ctx,next)>width){out.push(line);line=word;}else line=next;}out.push(line);}return out;}
 function drawBox(ctx,b,y,w,h){
  let l=place(b.left,b.xloc),r=place(b.right,b.xloc),t=y(b.top),d=y(b.bottom);if([l,r,t,d].some(v=>v===null||!finite(v)))return;if(l>r)[l,r]=[r,l];if(t>d)[t,d]=[d,t];if(b.extend==='left'||b.extend==='both')l=-20;if(b.extend==='right'||b.extend==='both')r=w+20;if(r<0||l>w||d<0||t>h)return;
  if(b.bgcolor){ctx.fillStyle=b.bgcolor;ctx.fillRect(l,t,r-l,Math.max(1,d-t));}if(b.border_color&&b.border_width>0){stroke(ctx,b.border_color,b.border_width,b.border_style);ctx.strokeRect(l,t,r-l,d-t);}
  if(!b.text||!b.text_color)return;const bw=r-l,bh=d-t;let size=typeof b.text_size==='number'?b.text_size:SIZE[b.text_size]??14,rows;
  if(size)(ctx.font=font(size,b.text_font_family,b.text_formatting),rows=b.text_wrap==='auto'?wrap(ctx,b.text,Math.max(8,bw-6)):b.text.split('\n'));else{size=36;for(;size>=6;size-=size>14?2:1){ctx.font=font(size,b.text_font_family,b.text_formatting);rows=b.text.split('\n');if(rows.length*size*1.25<=bh&&rows.every(x=>measure(ctx,x)<=bw-4))break;}if(size<6)return;}
  const height=rows.length*size*1.25,x=b.text_halign==='left'?l+4:b.text_halign==='right'?r-4:l+bw/2,top=b.text_valign==='top'?t+2:b.text_valign==='bottom'?d-height-2:t+(bh-height)/2;ctx.fillStyle=b.text_color;ctx.textAlign=b.text_halign==='left'?'left':b.text_halign==='right'?'right':'center';ctx.textBaseline='middle';rows.forEach((x1,i)=>ctx.fillText(x1,x,top+size*1.25*(i+.5)));
 }
 const ROUND=3,round=(ctx,x,y,w,h)=>{const r=Math.min(ROUND,w/2,h/2);ctx.beginPath();ctx.moveTo(x+r,y);ctx.arcTo(x+w,y,x+w,y+h,r);ctx.arcTo(x+w,y+h,x,y+h,r);ctx.arcTo(x,y+h,x,y,r);ctx.arcTo(x,y,x+w,y,r);ctx.closePath();};
 function symbol(ctx,kind,x,y,s,color){ctx.fillStyle=color;ctx.beginPath();const h=s/2;switch(kind){case 'triangleup':ctx.moveTo(x,y-h);ctx.lineTo(x+h,y+h);ctx.lineTo(x-h,y+h);break;case 'triangledown':ctx.moveTo(x,y+h);ctx.lineTo(x+h,y-h);ctx.lineTo(x-h,y-h);break;case 'circle':ctx.arc(x,y,h,0,7);break;case 'square':ctx.rect(x-h,y-h,s,s);break;case 'diamond':ctx.moveTo(x,y-h);ctx.lineTo(x+h,y);ctx.lineTo(x,y+h);ctx.lineTo(x-h,y);break;case 'arrowup':case 'arrowdown':{const k=kind==='arrowup'?1:-1;ctx.moveTo(x,y-h*k);ctx.lineTo(x+h,y);ctx.lineTo(x+h*.35,y);ctx.lineTo(x+h*.35,y+h*k);ctx.lineTo(x-h*.35,y+h*k);ctx.lineTo(x-h*.35,y);ctx.lineTo(x-h,y);break;}case 'flag':ctx.rect(x-h,y-h,s*.16,s);ctx.moveTo(x-h,y-h);ctx.lineTo(x+h,y-h*.45);ctx.lineTo(x-h,y+h*.1);break;case 'cross':case 'xcross':{const a=s*.14,q=kind==='xcross';ctx.save();ctx.translate(x,y);if(q)ctx.rotate(Math.PI/4);ctx.fillRect(-a,-h,a*2,s);ctx.fillRect(-h,-a,s,a*2);ctx.restore();return;}}ctx.closePath();ctx.fill();}
 function drawLabel(ctx,l,y,w,h,regions){
  const x=place(l.x,l.xloc);if(x===null||!finite(x)||x<-400||x>w+400)return;let py;if(l.yloc==='price')py=y(l.y);else{const row=host.rowAt(sent.offset+Math.round(l.xloc==='bar_time'?indexAt(l.x):l.x));if(!row)return;py=y(l.yloc==='abovebar'?row.high:row.low);if(py!==null)py+=l.yloc==='abovebar'?-8:8;}if(py===null||!finite(py)||py<-200||py>h+200)return;
  const size=typeof l.size==='number'?l.size||12:SIZE[l.size]||12,style=String(l.style).replace(/^label_/,''),bubble=String(l.style).startsWith('label_');ctx.font=font(size,l.text_font_family,l.text_formatting);const rows=l.text?l.text.split('\n'):[],tw=rows.length?Math.max(...rows.map(r=>measure(ctx,r))):0,lh=size*1.25,pad=Math.max(3,size*.35),bw=Math.max(tw+pad*2,size),bh=Math.max(rows.length*lh+pad,size),tip=Math.max(4,size*.45);ctx.textBaseline='middle';
  let bx=x-bw/2,by=py-bh/2;
  if(bubble){const dir={down:[0,-1],up:[0,1],left:[1,0],right:[-1,0],lower_left:[1,-1],lower_right:[-1,-1],upper_left:[1,1],upper_right:[-1,1],center:[0,0]}[style]??[0,-1];bx=dir[0]===0?x-bw/2:dir[0]>0?x+(dir[1]?0:tip):x-bw-(dir[1]?0:tip);by=dir[1]===0?py-bh/2:dir[1]<0?py-bh-tip:py+tip;if(l.color){ctx.fillStyle=l.color;round(ctx,bx,by,bw,bh);ctx.fill();if(style!=='center'){ctx.beginPath();ctx.moveTo(x,py);if(dir[1]){const e=dir[1]<0?by+bh:by,c=dir[0]===0?x:x+dir[0]*tip;ctx.lineTo(c-tip*.8,e);ctx.lineTo(c+tip*.8,e);}else{const e=dir[0]>0?bx:bx+bw;ctx.lineTo(e,py-tip*.8);ctx.lineTo(e,py+tip*.8);}ctx.closePath();ctx.fill();}}}
  else if(style!=='none'&&style!=='text_outline'){if(l.color)symbol(ctx,style,x,py,Math.max(8,size*1.1),l.color);by=l.yloc==='belowbar'||style==='arrowup'||style==='triangleup'?py+size*.6:py-size*.6-bh;}
  if(rows.length&&l.textcolor){const align=l.textalign==='left'?'left':l.textalign==='right'?'right':'center';ctx.textAlign=align;const tx=align==='left'?bx+pad:align==='right'?bx+bw-pad:bx+bw/2,ty=by+(bh-rows.length*lh)/2;if(style==='text_outline'&&l.color){ctx.strokeStyle=l.color;ctx.lineWidth=3;ctx.setLineDash([]);rows.forEach((r,i)=>ctx.strokeText(r,tx,ty+lh*(i+.5)));}ctx.fillStyle=l.textcolor;rows.forEach((r,i)=>ctx.fillText(r,tx,ty+lh*(i+.5)));}
  if(l.tooltip)regions.push({x:bx,y:by,w:bw,h:bh,text:l.tooltip});
 }
 function drawTable(ctx,t,w,h,regions,header){
  if(!t.cells.length)return;const cover=new Set(),span=new Map();for(const [a,b,c,d] of t.merges){for(let r=b;r<=d;r++)for(let k=a;k<=c;k++)if(r!==b||k!==a)cover.add(r*t.columns+k);span.set(b*t.columns+a,[c-a+1,d-b+1]);}
  const cw=Array(t.columns).fill(0),rh=Array(t.rows).fill(0),layout=[];for(const c of t.cells){const key=c.row*t.columns+c.column;if(cover.has(key))continue;const size=typeof c.text_size==='number'?c.text_size||12:SIZE[c.text_size]||12,rows=c.text?c.text.split('\n'):[];ctx.font=font(size,c.text_font_family,c.text_formatting);const [sx,sy]=span.get(key)??[1,1],need=c.width>0?w*c.width/100:(rows.length?Math.max(...rows.map(r=>measure(ctx,r)))+size*.7:0),tall=c.height>0?h*c.height/100:rows.length*size*1.3+size*.35;layout.push({c,size,rows,sx,sy});if(sx===1)cw[c.column]=Math.max(cw[c.column],need);if(sy===1)rh[c.row]=Math.max(rh[c.row],tall);}
  for(const q of layout)if(q.sx>1){ctx.font=font(q.size,q.c.text_font_family,q.c.text_formatting);const need=q.rows.length?Math.max(...q.rows.map(r=>measure(ctx,r)))+q.size*.7:0,have=cw.slice(q.c.column,q.c.column+q.sx).reduce((a,b)=>a+b,0);if(need>have)for(let k=0;k<q.sx;k++)cw[q.c.column+k]+=(need-have)/q.sx;}
  const line=t.border_color?t.border_width:0,frame=t.frame_color?t.frame_width:0,tw=cw.reduce((a,b)=>a+b,0)+line*Math.max(0,t.columns-1)+frame*2,th=rh.reduce((a,b)=>a+b,0)+line*Math.max(0,t.rows-1)+frame*2;if(!tw||!th)return;
  const scale=Math.min(1,(w-4)/tw,(h-4)/th),[v,hz]=String(t.position).split('_'),ox=hz==='left'?2:hz==='right'?w-tw*scale-2:(w-tw*scale)/2,oy=v==='top'?(header&&ox<header.right&&header.bottom+th*scale<h?header.bottom+4:2):v==='bottom'?h-th*scale-2:(h-th*scale)/2;
  ctx.save();ctx.translate(ox,oy);ctx.scale(scale,scale);ctx.setLineDash([]);if(t.bgcolor){ctx.fillStyle=t.bgcolor;ctx.fillRect(0,0,tw,th);}const xs=[frame],ys=[frame];for(let i=0;i<t.columns;i++)xs.push(xs[i]+cw[i]+line);for(let i=0;i<t.rows;i++)ys.push(ys[i]+rh[i]+line);
  for(const {c,size,rows,sx,sy} of layout){const x=xs[c.column],y=ys[c.row],cellW=xs[c.column+sx]-x-line,cellH=ys[c.row+sy]-y-line;if(c.bgcolor){ctx.fillStyle=c.bgcolor;ctx.fillRect(x,y,cellW+.5,cellH+.5);}if(line){ctx.strokeStyle=t.border_color;ctx.lineWidth=line;ctx.strokeRect(x-line/2,y-line/2,cellW+line,cellH+line);}if(rows.length&&c.text_color){ctx.font=font(size,c.text_font_family,c.text_formatting);ctx.fillStyle=c.text_color;ctx.textBaseline='middle';const a=c.text_halign==='left'?'left':c.text_halign==='right'?'right':'center';ctx.textAlign=a;const total=rows.length*size*1.3,top=c.text_valign==='top'?y+2:c.text_valign==='bottom'?y+cellH-total-2:y+(cellH-total)/2;rows.forEach((r,i)=>ctx.fillText(r,a==='left'?x+size*.35:a==='right'?x+cellW-size*.35:x+cellW/2,top+size*1.3*(i+.5)));}if(c.tooltip)regions.push({x:ox+x*scale,y:oy+y*scale,w:cellW*scale,h:cellH*scale,text:c.tooltip});}
  if(frame){ctx.strokeStyle=t.frame_color;ctx.lineWidth=frame;ctx.strokeRect(frame/2,frame/2,tw-frame,th-frame);}ctx.restore();
 }
 function drawPolyline(ctx,p,y){const q=p.points.map(v=>[place(v.x,p.xloc),y(v.y)]).filter(v=>v[0]!==null&&v[1]!==null&&finite(v[0])&&finite(v[1]));if(q.length<2)return;ctx.beginPath();ctx.moveTo(...q[0]);if(p.curved&&q.length>2){for(let i=1;i<q.length-1;i++)ctx.quadraticCurveTo(q[i][0],q[i][1],(q[i][0]+q[i+1][0])/2,(q[i][1]+q[i+1][1])/2);ctx.lineTo(...q.at(-1));}else for(const v of q.slice(1))ctx.lineTo(...v);if(p.closed)ctx.closePath();if(p.fill_color){ctx.fillStyle=p.fill_color;ctx.fill();}if(p.line_color){stroke(ctx,p.line_color,p.line_width,p.line_style);ctx.stroke();}}
 const range=(item,pad=2)=>{const v=timeScale().getVisibleLogicalRange();if(!v)return [0,-1];return [Math.max(0,Math.floor(v.from)-sent.offset-pad),Math.min(item.n-1,Math.ceil(v.to)-sent.offset+pad)];};
 const spacing=()=>timeScale().options().barSpacing||6;
 function under(ctx,item,w,h){ // backgrounds and fills
  const [a,b]=range(item),y=priceY(item),step=spacing();
  for(const g of item.backgrounds){let start=null,color=null;const flush=i=>{if(color){const x=X(start+g.offset)-step/2;ctx.fillStyle=color;ctx.fillRect(x,0,(i-start)*step,h);}};for(let i=Math.max(0,a-g.offset);i<=Math.min(item.n-1,b-Math.min(0,g.offset))+1;i++){const c=i<item.n&&!(g.showLast&&i<item.n-g.showLast)?g.colors[i]??null:null;if(c!==color){flush(i);start=i;color=c;}}flush(Math.min(item.n,b+2));}
  for(const f of item.fills){const p=item.plots.find(q=>q.id===f.from),q=item.plots.find(q=>q.id===f.to);if(!p||!q)continue;const at=(s,i)=>{const v=s.values[i-(s.offset||0)];return finite(v)?y(v):null;};
   for(let i=Math.max(1,a);i<=b;i++){const y1=at(p,i-1),y2=at(p,i),z1=at(q,i-1),z2=at(q,i),c=f.colors[i];if(y1===null||y2===null||z1===null||z2===null||!c)continue;let x1=X(i-1),x2=X(i)+.4;if(f.gradient){const [tv,bv,tc,bc]=c,g1=y(tv),g2=y(bv);if(g1===null||g2===null||g1===g2)continue;const g=ctx.createLinearGradient(0,g1,0,g2);g.addColorStop(0,tc??'#00000000');g.addColorStop(1,bc??'#00000000');ctx.fillStyle=g;}else ctx.fillStyle=c;ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.lineTo(x2,z2);ctx.lineTo(x1,z1);ctx.closePath();ctx.fill();}}
 }
 function plotted(ctx,item,y){ // plot styles that the chart library does not provide natively
  for(const p of item.plots){if(!p.custom||!(p.display&1))continue;const [a,b]=range(item,Math.abs(p.offset)+2),value=i=>p.values[i],color=i=>p.colors?.[i]??p.color,step=/^step/.test(p.style),breaks=/br$/.test(p.style);let last=null;ctx.lineJoin='round';
   for(let i=Math.max(0,a-Math.max(0,p.offset));i<=Math.min(item.n-1,b-Math.min(0,p.offset));i++){const v=value(i);if(p.showLast&&i<item.n-p.showLast)continue;if(!finite(v)){if(breaks)last=null;continue;}const x=X(i+p.offset),q=y(v);if(q===null)continue;const c=color(i);
    if(p.style==='circles'){ctx.fillStyle=c;ctx.beginPath();ctx.arc(x,q,Math.max(1.5,p.width*1.2),0,7);ctx.fill();}else if(p.style==='cross'){const s=Math.max(2.5,p.width*2);ctx.fillStyle=c;ctx.fillRect(x-s,q-p.width/2,s*2,p.width);ctx.fillRect(x-p.width/2,q-s,p.width,s*2);}
    else if(last){if(/^area/.test(p.style)){const base=y(p.histogramBase)??ctx.canvas.height;ctx.fillStyle=c.slice(0,7)+'33';ctx.beginPath();ctx.moveTo(last[0],base);ctx.lineTo(last[0],last[1]);ctx.lineTo(x,q);ctx.lineTo(x,base);ctx.closePath();ctx.fill();}stroke(ctx,c,p.width,p.lineStyle);ctx.beginPath();ctx.moveTo(last[0],last[1]);if(step)ctx.lineTo(x,last[1]);ctx.lineTo(x,q);ctx.stroke();}
    if(p.style==='stepline_diamond')symbol(ctx,'diamond',x,q,p.width*4+2,c);last=[x,q];}
  }
 }
 function marks(ctx,item,y,h,regions){
  const [a,b]=range(item,4),step=spacing();for(const s of item.shapes){if(!(s.display&1))continue;const size={auto:Math.max(6,Math.min(14,step*1.2)),tiny:7,small:10,normal:14,large:20,huge:30}[s.size]??12,max=s.kind==='arrow'?Math.max(...s.marks.map(m=>Math.abs(m.value)),1e-12):1;
   for(const m of s.marks){const i=m.index+s.offset;if(i<a||i>b||s.showLast&&m.index<item.n-s.showLast)continue;const row=host.rowAt(sent.offset+m.index);if(!row)continue;const x=X(i);let q,below=false;if(s.kind==='arrow'){const up=m.value>0,len=s.minHeight+(Math.min(s.maxHeight,60)-s.minHeight)*Math.abs(m.value)/max,base=y(up?row.low:row.high);if(base===null||!m.color)continue;ctx.save();ctx.translate(x,base+(up?6+len/2:-6-len/2));ctx.scale(Math.min(1,Math.max(4,Math.min(14,step))/len),1);symbol(ctx,up?'arrowup':'arrowdown',0,0,len,m.color);ctx.restore();continue;}
    if(s.location==='abovebar'){q=y(row.high);if(q===null)continue;q-=size*.5+5;}else if(s.location==='belowbar'){q=y(row.low);if(q===null)continue;q+=size*.5+5;below=true;}else if(s.location==='top'){q=size;}else if(s.location==='bottom'){q=h-size;below=true;}else{q=y(m.value);if(q===null)continue;}
    const label=/^label(up|down)$/.exec(s.style),text=s.text||'';if(label){ctx.font=font(Math.max(9,size*.8));const rows=text?text.split('\n'):[''],tw=Math.max(...rows.map(r=>measure(ctx,r)))+8,bh=rows.length*size+6,top=label[1]==='up'?q:q-bh;if(m.color){ctx.fillStyle=m.color;round(ctx,x-tw/2,top,tw,bh);ctx.fill();ctx.beginPath();const e=label[1]==='up'?top:top+bh,d=label[1]==='up'?-4:4;ctx.moveTo(x,e+d);ctx.lineTo(x-4,e);ctx.lineTo(x+4,e);ctx.fill();}if(m.textColor&&text){ctx.fillStyle=m.textColor;ctx.textAlign='center';ctx.textBaseline='middle';rows.forEach((r,k)=>ctx.fillText(r,x,top+3+size*(k+.5)));}continue;}
    if(s.kind==='char'){if(m.color){ctx.font=font(size*1.3);ctx.fillStyle=m.color;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText([...String(s.char)][0]??'',x,q);}}else if(m.color)symbol(ctx,s.style,x,q,size,m.color);
    if(text&&m.textColor){ctx.font=font(11);ctx.fillStyle=m.textColor;ctx.textAlign='center';ctx.textBaseline='middle';text.split('\n').forEach((r,k,all)=>ctx.fillText(r,x,below?q+size*.5+8+k*13:q-size*.5-8-(all.length-1-k)*13));}
   }}
 }
 function executions(ctx,item,y){const [a,b]=range(item,3);ctx.font=font(10);ctx.textAlign='center';ctx.textBaseline='middle';const mark=(i,price,up,text)=>{if(i===null||i<a||i>b)return;const row=host.rowAt(sent.offset+i);if(!row)return;const x=X(i),at=y(price),q=y(up?row.low:row.high);if(q===null||at===null)return;const s=up?1:-1,color=up?'#2962ff':'#f23645';symbol(ctx,up?'arrowup':'arrowdown',x,q+s*12,11,color);ctx.fillStyle=color;ctx.fillRect(x-4,at-.75,8,1.5);if(spacing()>=5)ctx.fillText(text,x,q+s*25);};for(const t of item.trades){mark(t.entryBar,t.entry,t.dir>0,(t.id||'')+' '+(t.dir>0?'+':'-')+t.qty);if(t.exitBar!==null)mark(t.exitBar,t.exit,t.dir<0,(t.exitId||'exit').slice(0,24)+' '+(t.dir>0?'-':'+')+t.qty);}}
 function over(ctx,item,w,h,regions){
  const y=priceY(item);plotted(ctx,item,y);for(const f of item.linefills){const a=lineShape(f.line1,y,w,h),b=lineShape(f.line2,y,w,h);if(!a||!b||!f.color)continue;ctx.fillStyle=f.color;ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(a[2],a[3]);ctx.lineTo(b[2],b[3]);ctx.lineTo(b[0],b[1]);ctx.closePath();ctx.fill();}
  for(const b of item.boxes)drawBox(ctx,b,y,w,h);for(const p of item.polylines)drawPolyline(ctx,p,y);for(const l of item.lines)drawLine(ctx,l,y,w,h);marks(ctx,item,y,h,regions);if(item.trades.length)executions(ctx,item,y);for(const l of item.labels)drawLabel(ctx,l,y,w,h,regions);ctx.setLineDash([]);
 }
 // Backgrounds and fills sit below the candles as a pane primitive; objects and tables attach to a series so they paint above it.
 function primitive(select){const updates=new Set(),regions=[];let queued=false;
  const paint=(phase)=>({draw(target){target.useMediaCoordinateSpace(({context:ctx,mediaSize})=>{const t=performance.now(),{width:w,height:h}=mediaSize;ctx.save();if(phase==='over')regions.length=0;for(const item of select()){if(item.hidden||!item.ready)continue;try{if(phase==='under'){under(ctx,item,w,h);if(item.behindChart)over(ctx,item,w,h,regions);}else{if(!item.behindChart)over(ctx,item,w,h,regions);}}catch(e){root.dataset.pineDrawError=String(e.message).slice(0,160);}}if(phase==='over')for(const item of select())if(!item.hidden&&item.ready)for(const q of item.tables)drawTable(ctx,q,w,h,regions,item.overlay?host.header():null);ctx.restore();metrics.draws++;metrics.drawMs+=performance.now()-t;});}});
  const layer=(phase,zOrder)=>{const views=[{zOrder:()=>zOrder,renderer:()=>paint(phase)}];let update=null;return {attached(p){update=p.requestUpdate;updates.add(update);},detached(){updates.delete(update);update=null;},updateAllViews(){},paneViews:()=>views};};
  return {under:layer('under','bottom'),over:layer('over','normal'),request(){if(queued)return;queued=true;queueMicrotask(()=>{queued=false;if(!disposed)for(const f of updates)f();});},regions};
 }
 // force_overlay sends individual outputs of a separate-pane script to the price pane.
 const route=(item,forced)=>{const pick=(a,k)=>a.filter(x=>(x[k]===true)===forced);return {...item,overlay:forced||item.overlay,lines:pick(item.lines,'force'),boxes:pick(item.boxes,'force'),labels:pick(item.labels,'force'),polylines:pick(item.polylines,'force'),tables:pick(item.tables,'force'),linefills:item.linefills.filter(f=>f.line1.force===forced),shapes:pick(item.shapes,'forceOverlay'),backgrounds:pick(item.backgrounds,'forceOverlay'),fills:forced?[]:item.fills,plots:item.plots.map(p=>p.custom&&p.forceOverlay!==forced?{...p,custom:false}:p),trades:forced?item.trades:[]};};
 const main=primitive(()=>[...items.values()].filter(i=>i.ready).map(i=>i.overlay?i:route(i,true)));let mainAttached=false,bound=null;
 function attachMain(){if(!mainAttached){chart.panes()[0].attachPrimitive(main.under);mainAttached=true;}rebind();}
 // The price series is recreated when the chart type changes; objects move to its replacement.
 function rebind(){const price=host.priceSeries();if(!mainAttached||bound===price)return;bound=price;price.attachPrimitive(main.over);main.request();}
 const tip=document.createElement('div');tip.className='psp-pine-tooltip';tip.style.cssText='position:absolute;z-index:6;display:none;pointer-events:none;max-width:260px;padding:6px 8px;border-radius:4px;background:#131722;color:#fff;font:12px/16px '+FONT+';white-space:pre-wrap;box-shadow:0 2px 8px #0006';root.append(tip);
 const pointer=e=>{const r=root.getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top,hit=main.regions.findLast(q=>x>=q.x&&x<=q.x+q.w&&y>=q.y&&y<=q.y+q.h);if(!hit){tip.style.display='none';return;}tip.textContent=hit.text;tip.style.display='block';tip.style.left=Math.min(x+12,r.width-270)+'px';tip.style.top=y+14+'px';};root.addEventListener('pointermove',pointer,{passive:true});root.addEventListener('pointerleave',()=>{tip.style.display='none';});
 let hover=null;chart.subscribeCrosshairMove?.(e=>{hover=typeof e.time==='number'?e.time:null;renderLegend();});
 function renderLegend(){const at=hover===null?null:host.indexOf(hover)-sent.offset;host.legend?.([...items.values()].map(i=>{const k=at===null||at<0||at>=i.n?i.n-1:at;return {id:i.id,...(i.draft.protected?{protected:true}:{}),title:i.shortTitle||i.draft?.name||'Indicator',hidden:i.hidden,error:i.error?'Paused · '+i.error:null,busy:!i.ready&&!i.error,values:i.plots.filter(p=>p.kind==='plot'&&p.display&8).slice(0,8).map(p=>{const v=p.values[k];return [finite(v)?host.formatPrice(v,i.precision):'∅',(p.colors?.[k]??p.color).slice(0,7)];})};}));}

 // ---- Instance lifecycle.
 const NATIVE=new Set(['line','stepline','histogram','columns']);
 function build(item,r){ // creates chart series for a full result
  const pane=item.overlay?null:(item.pane??=chart.addPane());const target=force=>pane&&!force?pane:chart,add=(type,opts,force)=>{const s=target(force)===chart?chart.addSeries(type,opts):pane.addSeries(type,opts);item.series.push(s);return s;};
  const base={priceLineVisible:false,crosshairMarkerVisible:false},digits=Number.isInteger(r.precision)?r.precision:null,format=digits===null?{}:{priceFormat:{type:'price',precision:digits,minMove:10**-digits}};
  for(const p of item.plots){p.custom=p.kind==='plot'&&(!NATIVE.has(p.style)||p.offset!==0||p.showLast!==null);if(p.display===0)continue;const visible=(p.display&1)>0,lv=(p.display&4)>0,title=p.title===r.title?r.shortTitle:p.title,opts={...base,...format,title:lv&&p.kind==='plot'?title:'',color:p.color,lastValueVisible:lv&&p.kind==='plot',priceLineVisible:p.trackPrice};
   if(p.style==='histogram'||p.style==='columns')p.series=add(LWC.HistogramSeries,{...opts,base:p.histogramBase,visible},p.forceOverlay);else p.series=add(LWC.LineSeries,{...opts,lineWidth:Math.min(4,p.width),lineStyle:DASH[p.lineStyle]??0,lineType:p.style==='stepline'?1:0,lineVisible:visible&&!p.custom},p.forceOverlay);}
  for(const c of item.candles)if(c.display&1)c.series=add(c.kind==='bar'?LWC.BarSeries:LWC.CandlestickSeries,{...format,priceLineVisible:false,lastValueVisible:false,title:''},c.forceOverlay);
  if(pane){if(!item.series.length)item.series.push(pane.addSeries(LWC.LineSeries,{lineVisible:false,lastValueVisible:false,priceLineVisible:false,crosshairMarkerVisible:false,autoscaleInfoProvider:()=>{const v=[...item.lines.flatMap(l=>[l.y1,l.y2]),...item.boxes.flatMap(b=>[b.top,b.bottom]),...item.labels.map(l=>l.y)].filter(finite);return v.length?{priceRange:{minValue:Math.min(...v),maxValue:Math.max(...v)}}:null;}}));item.scale=item.series[0];item.primitive=primitive(()=>item.ready?[route(item,false)]:[]);pane.attachPrimitive(item.primitive.under);item.series.at(-1).attachPrimitive(item.primitive.over);pane.setStretchFactor?.(.25);}
 }
 function merge(item,r){ // folds a full or tail result into the retained per-bar arrays
  const from=r.from;item.n=r.bars;item.title=r.title;item.shortTitle=r.shortTitle;item.overlay=r.overlay;item.behindChart=r.behindChart;item.precision=r.precision;
  const spec=({points,marks,colors,...x})=>x;if(r.full||item.blank){item.blank=false;item.plots=r.plots.map(p=>({...spec(p),values:[],colors:null}));item.shapes=r.shapes.map(s=>({...spec(s),marks:[]}));item.candles=r.candles.map(c=>({...spec(c),points:[]}));item.fills=r.fills.map(f=>({...spec(f),colors:[]}));item.backgrounds=r.backgrounds.map(b=>({...spec(b),colors:[]}));item.barColors=r.barColors.map(b=>({...spec(b),colors:[]}));}
  r.plots.forEach((p,k)=>{const q=item.plots[k];q.values.length=from;const dynamic=p.points.some(x=>x.color!==undefined);if(dynamic)q.colors??=[];for(let i=0;i<p.points.length;i++){const x=p.points[i];q.values[from+i]=x.value;if(q.colors)q.colors[from+i]=x.color;}});
  r.shapes.forEach((s,k)=>{const m=item.shapes[k].marks;while(m.length&&m.at(-1).index>=from)m.pop();for(const x of s.marks)m.push(x);});r.candles.forEach((c,k)=>{const q=item.candles[k].points;q.length=from;for(const x of c.points)q.push(x);});
  for(const key of ['fills','backgrounds','barColors'])r[key].forEach((g,k)=>{const q=item[key][k].colors;q.length=from;for(const c of g.colors)q.push(c);});
  for(const key of ['lines','boxes','labels','polylines','linefills','tables'])item[key]=r[key];item.trades=r.strategy?[...r.strategy.trades,...r.strategy.openTrades.map(t=>({id:t.id,dir:t.dir,qty:t.qty,entry:t.price,entryBar:t.bar,exitBar:null}))]:[];item.warnings=r.warnings;item.logs=r.logs;item.alerts=r.alerts;item.ready=true;
 }
 function paint(item,r){
  for(const [k,p] of r.plots.entries()){const s=item.plots[k].series;if(!s)continue;if(r.full)s.setData(p.points);else for(const q of p.points)s.update(q);}
  for(const [k,c] of r.candles.entries()){const s=item.candles[k].series;if(!s)continue;const one=q=>q.open===undefined?{time:q.time}:{time:q.time,open:q.open,high:q.high,low:q.low,close:q.close,color:q.color,wickColor:q.wickColor,borderColor:q.borderColor};if(r.full)s.setData(c.points.map(one));else for(const q of c.points)s.update(one(q));}
  if(!item.overlay&&!item.plots.some(p=>p.series)&&!item.candles.some(c=>c.series)){const rows=[];for(let i=Math.max(0,r.full?0:r.from);i<r.bars;i++)rows.push({time:host.timeAt(sent.offset+i),value:item.lines[0]?.y1??item.boxes[0]?.top??0});if(r.full)item.scale.setData(rows);else for(const q of rows)item.scale.update(q);}
  main.request();item.primitive?.request();
 }
 function barColors(changedFrom){const owners=[...items.values()].filter(i=>i.ready&&!i.hidden&&i.barColors?.length);if(!owners.length){if(colorMap){colorMap=null;host.barColors(null);}return;}const fresh=!colorMap||changedFrom===0;if(fresh)colorMap=new Map();let first=Infinity;for(const item of owners)for(const b of item.barColors){for(let i=fresh?0:Math.max(0,changedFrom);i<item.n;i++){const t=host.timeAt(sent.offset+i+b.offset);if(t===undefined)continue;const c=b.colors[i];if(c)colorMap.set(t,c);else if(!fresh)colorMap.delete(t);if(!fresh&&t<first)first=t;}}host.barColors(colorMap,fresh?null:first);}
 function clear(item){for(const s of item.series.splice(0))try{chart.removeSeries(s);}catch{/* the owning pane was already removed */}if(item.pane){try{item.pane.detachPrimitive?.(item.primitive.under);}catch{/* pane closed */}const index=chart.panes().indexOf(item.pane);if(index>0&&typeof chart.removePane==='function')try{chart.removePane(index);}catch{/* empty panes are removed by the chart library */}item.pane=item.primitive=null;}item.scale=null;item.ready=false;}
 function reset(item){for(const key of ['plots','shapes','candles','fills','backgrounds','barColors','lines','boxes','labels','polylines','linefills','tables','trades'])item[key]=[];item.blank=true;item.n=0;}
 function show(item,r){const full=r.full||!item.series.length&&!item.ready;if(full){clear(item);merge(item,r);barColors(0);build(item,r);if(item.hidden)for(const s of item.series)s.applyOptions({visible:false});paint(item,{...r,full:true});}else{merge(item,r);paint(item,r);barColors(r.from);}host.order?.([...items.values()]);renderLegend();}
 async function apply(draft){
  if(typeof draft.id!=='string'||draft.id.length>100)throw Error('Invalid indicator instance');if(!items.has(draft.id)&&items.size>=(host.maxInstances??10))throw Error('Maximum '+(host.maxInstances??10)+' custom indicator instances on one chart');
  return exclusive(async()=>{let q,t,stable=false;for(let attempt=0;attempt<3;attempt++){const epoch=generation,rows=host.rows();if(!rows.length)throw Error('Chart candles are still loading.');await sync(rows);if(epoch!==generation)continue;t=performance.now();try{q=await resolved({op:'open',id:draft.id+'#next',source:draft.source,overrides:draft.input_overrides??{},style:styleOf(draft)});}catch(e){if(epoch===generation)throw e;continue;}if(epoch===generation){stable=true;break;}await transport.call({op:'close',id:draft.id+'#next'});}if(!stable)throw Error('Chart changed repeatedly while applying the indicator.');
   const r=q.result;if(!visible(r)){await transport.call({op:'close',id:draft.id+'#next'});throw Error('This script produced no chart output for the loaded candles.');}const paintEpoch=generation,old=items.get(draft.id),item={id:draft.id,draft,series:[],hidden:old?.hidden??false,conditions:q.conditions,kind:q.kind};reset(item);attachMain();try{show(item,r);}catch(e){clear(item);await transport.call({op:'close',id:draft.id+'#next'});throw e;}if(old)clear(old);await transport.call({op:'rename',from:draft.id+'#next',id:draft.id});items.set(draft.id,item);seen.set(draft.id,new Set());if(paintEpoch!==generation){clear(item);reset(item);schedule(0);}else prime(item,r);barColors(0);main.request();host.order?.([...items.values()]);renderLegend();status();metrics.fullMs=performance.now()-t;return summary(q);});
 }
 const styleOf=d=>{const s=d.display_settings??{};return {...(s.lineColor?{lineColor:s.lineColor}:{}),...(s.lineWidth?{lineWidth:s.lineWidth}:{})};};
 const visible=r=>r.plots.length||r.shapes.length||r.candles.length||r.backgrounds.length||r.barColors.length||r.lines.length||r.boxes.length||r.labels.length||r.polylines.length||r.tables.length||r.alerts.length||r.strategy;
 const summary=q=>{const r=q.result;return {title:r.title,kind:q.kind,plots:r.plots.length,outputs:{plots:r.plots.length,shapes:r.shapes.length,candles:r.candles.length,fills:r.fills.length,backgrounds:r.backgrounds.length,barColors:r.barColors.length,lines:r.lines.length,boxes:r.boxes.length,labels:r.labels.length,polylines:r.polylines.length,tables:r.tables.length},bars:r.bars,truncated:r.truncated,alerts:r.alerts,conditions:q.conditions,inputs:q.inputs,warnings:r.warnings,logs:r.logs.slice(-50)};};
 async function evaluate(draft){return exclusive(async()=>{const epoch=generation,rows=host.rows();if(!rows.length)throw Error('Chart candles are still loading.');await sync(rows);if(epoch!==generation)throw Error('Chart changed during evaluation.');const t=performance.now(),q=await resolved({op:'check',source:draft.source,overrides:draft.input_overrides??{},style:styleOf(draft)});if(epoch!==generation)throw Error('Chart changed during evaluation.');return {...summary(q),strategy:q.result.strategy,milliseconds:Math.round(performance.now()-t),engine:transport.mode};});}
 async function remove(id){const item=items.get(id);if(!item)return;items.delete(id);seen.delete(id);item.job?.abort();clear(item);if(![...items.values()].some(i=>i.error))clearError();barColors(0);main.request();renderLegend();status();await transport.call({op:'close',id}).catch(()=>{});}
 // ---- Protected indicators are calculated on the server; this page only receives drawings and places them on its own candles by time.
 const POLL=15000;
 function align(item){
  const q=item.raw,S=q.times,N=S.length,n=sent.count,at=i=>host.timeAt(sent.offset+i),map=new Array(N),back=new Array(n).fill(-1);let j=0,head=-1;
  for(let k=0;k<N;k++){while(j<n&&at(j)<S[k])j++;if(head<0&&S[k]>=at(0))head=k;if(j<n){map[k]=j;if(at(j)===S[k])back[j]=k;}else map[k]=k?map[k-1]+1:n;}
  if(head<0)throw Error('No matching candles');for(let k=head-1;k>=0;k--)map[k]=map[k+1]-1;
  const x=v=>{if(!finite(v))return v;const k=Math.floor(v);return (k<0?map[0]+k:k>=N?map[N-1]+k-N+1:map[k])+v-k;},from=item.ready&&item.base===sent.first?Math.max(0,Math.min(item.n,n)-2):0,bars=[];for(let i=from;i<n;i++)bars.push(i);
  const pull=a=>bars.map(i=>back[i]<0?null:a[back[i]]),move=(o,keys)=>o.xloc==='bar_time'?o:{...o,...Object.fromEntries(keys.map(k=>[k,x(o[k])]))},line=l=>move(l,['x1','x2']);
  return {...q,bars:n,from,full:from===0,truncated:false,strategy:null,alerts:[],alertEvents:[],logs:[],warnings:[],
   plots:q.plots.map(({values,colors,...p})=>{const v=pull(values),c=colors&&pull(colors);return {...p,points:bars.map((i,k)=>({time:at(i),...(finite(v[k])?{value:v[k],...(c?{color:c[k]}:{})}:{})}))};}),
   shapes:q.shapes.map(s=>({...s,marks:s.marks.map(m=>({...m,index:map[m.index]})).filter(m=>m.index>=from&&m.index<n).map(m=>({...m,time:at(m.index)}))})),
   candles:q.candles.map(c=>({...c,points:pull(c.points).map((p,k)=>p?{time:at(bars[k]),open:p[0],high:p[1],low:p[2],close:p[3],color:p[4],wickColor:p[5],borderColor:p[6]}:{time:at(bars[k])})})),
   ...Object.fromEntries(['fills','backgrounds','barColors'].map(k=>[k,q[k].map(g=>({...g,colors:pull(g.colors),start:from}))])),
   lines:q.lines.map(line),boxes:q.boxes.map(b=>move(b,['left','right'])),labels:q.labels.map(l=>move(l,['x'])),polylines:q.polylines.map(p=>p.xloc==='bar_time'?p:{...p,points:p.points.map(a=>({...a,x:x(a.x)}))}),linefills:q.linefills.map(f=>({...f,line1:line(f.line1),line2:line(f.line2)}))};
 }
 function step(item){
  const identity=sent.identity,now=Date.now();if(item.job&&item.job.identity!==identity){item.job.abort();item.job=null;item.retryAt=0;}
  if(item.raw?.identity===identity&&(item.fresh||!item.ready||item.base!==sent.first)){item.fresh=false;const r=align(item);show(item,r);item.base=sent.first;}
  if(!item.job&&now>=(item.retryAt??0)&&!(document.hidden&&item.ready)&&(item.raw?.identity!==identity||now>=item.next||sent.last.time!==item.bar&&now>=item.at+3000))ask(item,identity);
 }
 function ask(item,identity){
  const ctl=new AbortController(),job=item.job={identity,abort:()=>ctl.abort()},x=host.context();item.bar=sent.last.time;
  host.runProtected({id:item.draft.protected,symbol:x.symbol.ticker,resolution:x.timeframe,inputs:item.draft.input_overrides??{},...(item.raw?.identity===identity?{tag:item.tag}:{})},ctl.signal).then(v=>{if(item.job!==job||disposed)return;item.job=null;item.failures=0;item.at=Date.now();item.next=item.at+POLL;if(v.result){item.raw={...v.result,identity};item.tag=v.tag;item.fresh=true;}if(item.error){item.error=null;renderLegend();}schedule(0);},e=>{
   if(item.job!==job||disposed)return;item.job=null;if(e.denied){void remove(item.id);host.onError(item.id,'Access to this indicator has ended.');return;}item.failures=(item.failures??0)+1;const wait=Math.min(60000,2500*2**item.failures);item.retryAt=Date.now()+wait;if(item.raw?.identity!==identity){item.error=String(e.message).slice(0,120);renderLegend();}setTimeout(()=>schedule(0),wait+50);});
 }
 function applyProtected(draft){
  if(typeof draft.id!=='string'||draft.id.length>100||typeof draft.protected!=='string')throw Error('Invalid indicator instance');const old=items.get(draft.id);if(!old&&items.size>=(host.maxInstances??10))throw Error('Maximum '+(host.maxInstances??10)+' custom indicator instances on one chart');
  old?.job?.abort();if(old)clear(old);const item={id:draft.id,draft,series:[],hidden:old?.hidden??draft.hidden===true,conditions:[],kind:'indicator'};reset(item);items.set(item.id,item);seen.set(item.id,new Set());attachMain();barColors(0);main.request();renderLegend();status();schedule(0);return {title:draft.name};
 }
 let chain=Promise.resolve();const exclusive=fn=>{const next=chain.then(fn,fn);chain=next.catch(()=>{});return next;};
 const status=()=>{root.dataset.pineCount=String(items.size);root.dataset.pineEngine=transport.mode;root.dataset.pineMetrics=JSON.stringify(metrics);};
 // ---- Live recalculation. Requests are coalesced; a slow script never queues unbounded work.
 function schedule(delay=300){if(disposed||!items.size||timer!==null)return;timer=setTimeout(()=>{timer=null;void refresh();},delay);}
 async function refresh(){
  if(disposed||!items.size)return;if(running){again=true;return;}running=true;const epoch=generation;
  try{await exclusive(async()=>{const rows=host.rows();if(!rows.length||epoch!==generation)return;await sync(rows);if(epoch!==generation)return;const failed=[...series.values()].filter(s=>s.ready&&s.unavailable&&s.failures&&Date.now()-s.at>Math.min(60000,2500*2**s.failures));if(failed.length)await ensure(failed.map(({symbol,timeframe})=>({symbol,timeframe})));if(Date.now()-lastRefresh>60000&&series.size){lastRefresh=Date.now();await ensure([...series.values()].filter(s=>s.ready&&Date.now()-s.at>55000).map(({symbol,timeframe})=>({symbol,timeframe})));}
   for(const item of [...items.values()]){if(item.draft.protected){try{if(epoch===generation)step(item);}catch{item.error='Waiting for matching candles';renderLegend();}continue;}if(!items.has(item.id)||epoch!==generation||item.failedGeneration===epoch&&Date.now()<(item.retryAt??0))continue;try{const rebuilding=!item.ready,t=performance.now(),q=await resolved(item.reopen?
     {op:'open',id:item.id,source:item.draft.source,overrides:item.draft.input_overrides??{},style:styleOf(item.draft)}:
     {op:'calc',id:item.id,full:rebuilding||item.fullRefresh});
    if(items.get(item.id)!==item){if(item.reopen)await transport.call({op:'close',id:item.id});continue;}
    if(epoch!==generation){item.fullRefresh=true;continue;}
    item.reopen=false;item.fullRefresh=false;item.failures=0;const ms=performance.now()-t;metrics.calculations++;metrics.lastMs=ms;metrics.maxMs=Math.max(metrics.maxMs,ms);item.error=null;item.failedGeneration=null;item.retryAt=0;show(item,q.result);if(rebuilding)resume(item,q.result);else notify(item,q.result);if(![...items.values()].some(i=>i.error))clearError();}catch(e){if(epoch===generation&&items.get(item.id)===item)pause(item,e,epoch);}}status();});}
  catch(e){if(epoch===generation&&!disposed)for(const item of items.values())if(!item.draft.protected)pause(item,e,epoch);}
  finally{running=false;if(again){again=false;schedule(50);}}
 }
 function pause(item,e,epoch){const message=String(e.message||'calculation failed').slice(0,200);const changed=item.error!==message;item.error=message;item.failedGeneration=epoch;item.failures=(item.failures??0)+1;
  const delay=Math.min(60000,5000*2**Math.min(4,item.failures-1));item.retryAt=Date.now()+delay;clear(item);reset(item);barColors(0);main.request();renderLegend();root.dataset.pineError='Custom indicator paused: '+message;if(changed)host.onError(item.id,root.dataset.pineError);armRetry();}
 function armRetry(){
  clearTimeout(retry);
  const next=Math.min(...[...items.values()].filter(i=>i.error&&i.failedGeneration===generation).map(i=>i.retryAt));
  if(finite(next))retry=setTimeout(()=>schedule(0),Math.max(0,next-Date.now())+25);
 }
 function clearError(){if(root.dataset.pineError)host.onRecovered?.(root.dataset.pineError);delete root.dataset.pineError;}
 function forgetWorker(){
  sent={first:null,count:0,last:null,identity:null,offset:0};
  for(const s of series.values())s.sent=null;
  for(const item of items.values())item.reopen=true;
 }
 function cancelOld(){
  controller.abort();controller=new AbortController();loading.clear();
  if(transport.cancel?.())forgetWorker();
 }
 // Series of a replaced symbol or timeframe are removed first, so two incompatible time scales are never merged.
 function willReplace(rows){if(!items.size||sent.first===null)return;let lo=0,hi=rows.length-1,at=-1;while(lo<=hi){const m=lo+hi>>1;if(rows[m].time===sent.first){at=m;break;}if(rows[m].time<sent.first)lo=m+1;else hi=m-1;}if(at<0||!sameCandle(rows[at+sent.count-2],sent.prior))wipe();}
 function wipe(){generation++;cancelOld();for(const item of items.values()){clear(item);reset(item);}colorMap=null;host.dropBarColors();main.request();renderLegend();}
 // Candles were replaced: stale visuals never remain over a different symbol or timeframe.
 function dataChanged(){generation++;const x=host.context(),moved=sent.identity!==null&&sent.identity!==x.symbol.ticker+'|'+x.timeframe;
  if(moved)cancelOld();if(!items.size)return;const at=sent.first===null?-1:host.indexOf(sent.first);if(moved||at<0||!sameCandle(host.rowAt(at+sent.count-2),sent.prior)){if([...items.values()].some(i=>i.ready))wipe();schedule(0);}else{sent.offset=at;main.request();schedule(sent.count<LIMIT&&at>0?400:50);}}
 // ---- Browser-dependent alerts: evaluated only while this chart is open.
 const key=(e,freq)=>freq==='freq_all'?e.type+'|'+e.title+'|'+e.time+'|'+e.message:e.type+'|'+e.title+'|'+e.time+(e.type==='alert'?'|'+e.message:'');
 const ruleOf=(item,e)=>item.draft.display_settings?.alerts?.[e.type==='alert'?'alert()':e.title];
 const freqOf=(rule,e)=>e.type==='alert'?e.freq:rule==='bar'?'freq_once_per_bar':rule==='all'?'freq_all':'freq_once_per_bar_close';
 const mark=item=>{item.alerted={identity:sent.identity,time:sent.last?.time};};
 // Events that are already past stay silent. An alert that waits for the close of the open candle still has to come.
 function prime(item,r,before=Infinity){const s=seen.get(item.id);for(const e of r.alertEvents){const rule=ruleOf(item,e);if(e.time>before||rule&&!e.confirmed&&freqOf(rule,e)==='freq_once_per_bar_close')continue;s.add(key(e,e.freq));}mark(item);}
 // Replaced candles rebuild an indicator. A candle that began since the last calculation must not lose its alert.
 function resume(item,r){const was=item.alerted;if(was?.identity!==sent.identity)return prime(item,r);prime(item,r,Math.max(was.time,(sent.prior?.time??0)-1));notify(item,r);}
 function notify(item,r){const s=seen.get(item.id);if(!s)return;mark(item);for(const e of r.alertEvents){const rule=ruleOf(item,e);if(!rule)continue;const freq=freqOf(rule,e);if(freq==='freq_once_per_bar_close'&&!e.confirmed)continue;const k=key(e,freq);if(s.has(k))continue;s.add(k);if(s.size>5000)s.delete(s.values().next().value);const x=host.context();host.onAlert({id:item.id,script:item.title,title:e.title??'alert()',message:e.message,time:e.time,symbol:x.symbol.ticker,timeframe:x.timeframe,confirmed:e.confirmed});}}
 transport.onReset=reason=>{
  if(disposed)return;generation++;forgetWorker();
  for(const item of items.values())if(!item.draft.protected)pause(item,Error(reason||'Worker execution exceeded the time limit'),generation);
 };
 return {apply,applyProtected,evaluate,remove,rebind,schedule,willReplace,dataChanged,describe:source=>transport.call({op:'describe',source}),inventory:()=>transport.call({op:'inventory'}),updateStyle(draft){const i=items.get(draft.id);if(i)i.draft={...i.draft,display_settings:draft.display_settings};},hide(id,hidden){const i=items.get(id);if(i){i.hidden=hidden;for(const p of i.plots)if(p.series)p.series.applyOptions({visible:!hidden&&(p.display&1)>0});for(const c of i.candles)if(c.series)c.series.applyOptions({visible:!hidden});barColors(0);main.request();renderLegend();}},colorAt:t=>colorMap?.get(t)??null,items:()=>[...items.values()],metrics,refresh,
  dispose(){disposed=true;generation++;controller.abort();for(const i of items.values())i.job?.abort();if(timer!==null)clearTimeout(timer);clearTimeout(retry);root.removeEventListener('pointermove',pointer);transport.stop('Chart closed.');items.clear();series.clear();tip.remove();host.legend?.([]);}};
}
