// Schedule is trusted instrument metadata, never inferred from missing prices.
// closed intervals are UTC epoch seconds [start,end); only fully closed slots are exempt.
export function aggregateConfirmedCandles(rows,base,bounds,schedule,charge=()=>{}){
 const intervals=schedule?.closedIntervals??[];
 if(!Array.isArray(intervals)||intervals.length>10000||intervals.some(x=>!Array.isArray(x)||x.length!==2||!x.every(Number.isSafeInteger)||x[0]>=x[1]))throw Error('Invalid trading schedule');
 const sorted=intervals.slice().sort((a,b)=>a[0]-b[0]),merged=[];
 for(const x of sorted){const last=merged.at(-1);if(last&&x[0]<=last[1])last[1]=Math.max(last[1],x[1]);else merged.push(x.slice());}
 function closedSlot(t){let lo=0,hi=merged.length;while(lo<hi){charge();const mid=(lo+hi)>>1;if(merged[mid][0]<=t)lo=mid+1;else hi=mid;}return lo>0&&merged[lo-1][1]>=t+base;}
 const groups=new Map();for(const b of rows){charge();const [start,end]=bounds(b.time);let g=groups.get(start);if(!g){g={time:start,end,open:b.open,high:b.high,low:b.low,close:b.close,slots:new Set(),valid:true};groups.set(start,g);}if((b.time-start)%base!==0||g.slots.has(b.time))g.valid=false;g.slots.add(b.time);g.high=Math.max(g.high,b.high);g.low=Math.min(g.low,b.low);g.close=b.close;}
 const result=[];for(const g of groups.values()){if(!g.valid||g.end>rows.at(-1).time)continue;let complete=true;for(let t=g.time;t<g.end;t+=base){charge();if(!g.slots.has(t)&&!closedSlot(t)){complete=false;break;}}if(complete)result.push({time:g.time,end:g.end,open:g.open,high:g.high,low:g.low,close:g.close});}return result;
}
// Independent bounded Pine subset interpreter. No dynamic JS execution, network, DOM or storage.
export function createPineRuntime(){
 const MAX_BARS=5000,MAX_NODES=300,MAX_OPS=2500000;
 const sources=new Set(['open','high','low','close','hl2','hlc3','ohlc4','bar_index','time','syminfo.tickerid','na','true','false']);
 const colors={red:'#f23645',green:'#089981',blue:'#2962ff',orange:'#f59e0b',yellow:'#eab308',purple:'#9333ea',white:'#ffffff',black:'#000000',gray:'#787b86',teal:'#089981',lime:'#65a30d',aqua:'#06b6d4',fuchsia:'#d946ef',navy:'#172554',maroon:'#881337',silver:'#b4b8c0'};
 const ta=new Set(['sma','ema','wma','rma','rsi','atr','tr','highest','lowest','crossover','crossunder','change','stdev','barssince','roc','mom','cum','cross','pivothigh','pivotlow']);
 const math=new Set(['abs','sqrt','log','exp','floor','ceil','round','min','max','pow','sign']);
 const finite=Number.isFinite, err=(line,col,m)=>{throw Error('Line '+line+', column '+col+': '+m);};
 function compile(source){
  if(typeof source!=='string'||source.length>16000)throw Error('Script exceeds 16,000-character runtime limit.');
  const lines=source.replace(/\r/g,'').split('\n');if(!/^\s*\/\/@version\s*=\s*[56]\s*$/.test(lines[0]))throw Error('Line 1: Expected //@version=5 or //@version=6');
  const vars=new Set(),statements=[],functions=new Map();let nodes=0,checks=0,decl=null,plots=0,orders=0,alerts=0;
  for(let index=1;index<lines.length;index++){
   const line=index+1,raw=lines[index];if(!raw.trim()||raw.trim().startsWith('//'))continue;
   if(/^\s/.test(raw))err(line,1,'Unsupported indented block');
   const tokens=[];const rx=/\s*(?:(\/\/.*)|(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\.\d+)|("(?:[^"\\]|\\.)*")|(#[0-9a-fA-F]{6})|([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)|(=>|==|!=|<=|>=|:=|[+\-*/%<>=!?:(),\[\]]))/y;
   let p=0;while(p<raw.length){if(!raw.slice(p).trim())break;rx.lastIndex=p;const m=rx.exec(raw);if(!m)err(line,p+1,'Unsupported syntax');if(m[1])break;const val=m[2]??m[3]??m[4]??m[5]??m[6];tokens.push({v:val,k:m[2]?'num':m[3]?'str':m[4]?'color':m[5]?'id':'op',col:p+1});p=rx.lastIndex;}
   let i=0;const peek=()=>tokens[i]?.v, pop=()=>tokens[i++],need=v=>{if(peek()!==v)err(line,tokens[i]?.col??raw.length+1,'Expected '+v);return pop();};const node=(x)=>{if(++nodes>MAX_NODES)err(line,1,'Expression complexity limit exceeded');return {...x,line};};
   const precedence={'or':1,'and':2,'==':3,'!=':3,'<':4,'>':4,'<=':4,'>=':4,'+':5,'-':5,'*':6,'/':6,'%':6};
   function expr(min=0,depth=0){if(depth>30)err(line,1,'Expression nesting limit');const t=pop();if(!t)err(line,raw.length+1,'Expected expression');let a;
    if(t.v==='('){a=expr(0,depth+1);need(')');}
    else if(['-','+','not','!'].includes(t.v))a=node({type:'unary',op:t.v,a:expr(7,depth+1)});
    else if(t.k==='num')a=node({type:'literal',value:Number(t.v)});
    else if(t.k==='str'){let v;try{v=JSON.parse(t.v);}catch{err(line,t.col,'Invalid string');}a=node({type:'literal',value:v});}
    else if(t.k==='color')a=node({type:'literal',value:t.v});
    else if(t.k==='id'){
     if(peek()==='('){pop();const args=[],named=Object.create(null);if(peek()!==')')while(true){if(tokens[i]?.k==='id'&&tokens[i+1]?.v==='='){const k=pop().v;pop();if(Object.hasOwn(named,k))err(line,t.col,'Duplicate parameter');named[k]=expr(0,depth+1);}else{if(Object.keys(named).length)err(line,t.col,'Positional arguments must precede named arguments');args.push(expr(0,depth+1));}if(peek()!==',')break;pop();}need(')');a=node({type:'call',name:t.v,args,named});if(functions.has(t.v)){const f=functions.get(t.v);if(args.length!==f.params.length||Object.keys(named).length)err(line,t.col,'Incorrect user function arguments');const bindings=new Map(f.params.map((p,j)=>[p,args[j]]));const expand=n=>{if(n.type==='ref'&&bindings.has(n.name))return bindings.get(n.name);const q={...n};for(const k of ['a','b','yes','no'])if(q[k])q[k]=expand(q[k]);if(q.args)q.args=q.args.map(expand);if(q.named)q.named=Object.fromEntries(Object.entries(q.named).map(([k,v])=>[k,expand(v)]));return node(q);};a=expand(f.body);}}
     else if(t.v==='strategy.long'||t.v==='strategy.short')a=node({type:'literal',value:t.v==='strategy.long'?1:-1});
     else if(t.v==='true'||t.v==='false')a=node({type:'literal',value:t.v==='true'});
     else if(t.v.startsWith('color.')&&Object.hasOwn(colors,t.v.slice(6)))a=node({type:'literal',value:colors[t.v.slice(6)]});
     else{if(!vars.has(t.v)&&!sources.has(t.v))err(line,t.col,'Unknown or unsupported variable '+t.v);a=node({type:'ref',name:t.v});}
    }else err(line,t.col,'Unsupported expression');
    while(peek()==='['){pop();const n=pop();if(!n||n.k!=='num'||!Number.isInteger(Number(n.v))||Number(n.v)>5000)err(line,n?.col??1,'History index must be a constant integer 0–5000');need(']');a=node({type:'history',a,n:Number(n.v)});}
    while(precedence[peek()]&&precedence[peek()]>=min){const op=pop().v;a=node({type:'binary',op,a,b:expr(precedence[op]+1,depth+1)});}
    if(min===0&&peek()==='?'){pop();const yes=expr(0,depth+1);need(':');a=node({type:'conditional',a,yes,no:expr(0,depth+1)});}
    return a;
   }
   let functionName=null,params=[];if(tokens[0]?.k==='id'&&tokens[1]?.v==='('&&tokens.some(t=>t.v==='=>')){functionName=pop().v;if(functionName.includes('.')||vars.has(functionName)||sources.has(functionName)||functions.has(functionName)||['indicator','strategy','plot','hline','na','nz'].includes(functionName))err(line,1,'Invalid function name');need('(');if(peek()!==')')while(true){const p=pop();if(p?.k!=='id'||p.v.includes('.')||params.includes(p.v)||vars.has(p.v)||sources.has(p.v))err(line,1,'Unsupported or shadowed function parameter');params.push(p.v);if(params.length>8)err(line,1,'Function parameter limit');if(peek()!==',')break;pop();}need(')');need('=>');for(const p of params)vars.add(p);}
   let assign=null;if(['float','int','bool','string','color'].includes(peek()))pop();if(tokens[i]?.k==='id'&&tokens[i+1]?.v==='='){assign=pop().v;pop();if(vars.has(assign)||sources.has(assign)||assign.includes('.'))err(line,1,'Invalid or duplicate declaration');}
   let condition=null;if(peek()==='if'){pop();condition=expr();if(i!==tokens.length)err(line,1,'Invalid if condition');const following=lines[index+1];if(!following||!/^\s+strategy\.(entry|close)\(/.test(following))err(line,1,'Only a single indented strategy order is supported');lines[index+1]=following.trim();statements.push({conditionOnly:condition});continue;}const ast=expr();if(i!==tokens.length)err(line,tokens[i].col,'Unsupported syntax or statement');
   function check(n,top=false){if(!n)return;if(++checks>1200)err(line,1,'Expanded expression complexity limit');if(n.type==='call'){
    const name=n.name,keys=Object.keys(n.named),allow=(allowed)=>{for(const k of keys)if(!allowed.includes(k))err(line,1,'Unsupported parameter '+k+' in '+name);};
    const arity=(min,max=min)=>{if(n.args.length<min||n.args.length>max)err(line,1,'Incorrect number of arguments for '+name);};
    if(name==='indicator'||name==='strategy'){if(!top||decl||assign||functionName)err(line,1,'One top-level script declaration required');arity(1);allow(name==='strategy'?['overlay','shorttitle','initial_capital']:['overlay','shorttitle']);decl=n;}
    else if(name==='strategy.entry'||name==='strategy.close'){if(!top||assign||functionName||decl?.name!=='strategy')err(line,1,'Strategy order requires a strategy declaration');arity(name==='strategy.entry'?2:1);allow(name==='strategy.entry'?['qty']:[]);if(++orders>16)err(line,1,'Strategy order limit');}
    else if(name==='alertcondition'){if(!top||assign||functionName||decl?.name!=='indicator')err(line,1,'Alert condition requires indicator declaration');arity(1,3);allow(['title','message']);if(++alerts>8)err(line,1,'Alert condition limit');}
    else if(name==='array.from'){arity(1,32);allow([]);}
    else if(['array.get','array.size','array.sum','array.avg','array.min','array.max'].includes(name)){arity(name==='array.get'?2:1);allow([]);}
    else if(name==='plot'||name==='hline'){if(!top||assign)err(line,1,'Only top-level plot/hline supported');arity(1,3);allow(['title','color','linewidth']);if(++plots>8)err(line,1,'Maximum eight plots');}
    else if(['input.int','input.float','input.bool','input.string','input.color','input.source','input.timeframe'].includes(name)){arity(1,2);allow(['title','minval','maxval','step']);}
    else if(name==='request.security'){arity(3);allow([]);if(n.args[0].type!=='ref'||n.args[0].name!=='syminfo.tickerid')err(line,1,'Only current-symbol security requests supported');}
    else if(name.startsWith('ta.')&&ta.has(name.slice(3))){allow([]);const fn=name.slice(3);if(['atr','barssince','cum','tr'].includes(fn))arity(1);else if(['change','roc','mom'].includes(fn))arity(1,2);else if(['pivothigh','pivotlow'].includes(fn))arity(3);else arity(2);}
    else if(name.startsWith('math.')&&math.has(name.slice(5))){allow([]);arity(['min','max','pow'].includes(name.slice(5))?2:1);}
    else if(name==='na'){allow([]);arity(1);}else if(name==='nz'){allow([]);arity(1,2);}
    else err(line,1,'Unsupported function '+name);
    for(const a of [...n.args,...Object.values(n.named)])check(a);
   }else for(const k of ['a','b','yes','no'])if(n[k])check(n[k]);}
   if(functionName){if(assign)err(line,1,'Only expression-bodied functions supported');check(ast,false);for(const p of params)vars.delete(p);functions.set(functionName,{params,body:ast});continue;}check(ast,true);if(assign){if(ast.type==='call'&&['indicator','strategy','plot','hline','strategy.entry','strategy.close','alertcondition'].includes(ast.name))err(line,1,'Invalid assignment');vars.add(assign);}else if(ast.type!=='call'||!['indicator','strategy','plot','hline','strategy.entry','strategy.close','alertcondition'].includes(ast.name))err(line,1,'Only declarations and plotting statements are supported');
   const pending=statements.at(-1)?.conditionOnly;if(pending){if(!['strategy.entry','strategy.close'].includes(ast.name))err(line,1,'Expected strategy order');check(pending,false);statements.pop();}statements.push({assign,ast,condition:pending});
  }
  if(!decl||(decl.name==='strategy'?!orders:!plots&&!alerts)||statements.at(-1)?.conditionOnly)throw Error('Expected indicator plots or alerts, or strategy orders.');return {statements,decl};
 }
 function run(program,bars,overrides={},style={},internal=null){
  if(!Array.isArray(bars)||!bars.length)throw Error('No chart candles loaded.');const rows=bars.slice(-MAX_BARS),n=rows.length;const budget=internal?.budget??{ops:0};const charge=(k=1)=>{budget.ops+=k;if(budget.ops>MAX_OPS)throw Error('Indicator calculation budget exceeded.');};
  const env=new Map(),cache=new Map(),plots=[],signals=[],orderSignals=[];const vec=f=>{charge(n);return Array.from({length:n},(_,i)=>f(i));},constant=v=>vec(()=>v);
  for(const name of ['open','high','low','close','time'])env.set(name,vec(i=>name==='time'?rows[i].time*1000:rows[i][name]));env.set('hl2',vec(i=>(rows[i].high+rows[i].low)/2));env.set('hlc3',vec(i=>(rows[i].high+rows[i].low+rows[i].close)/3));env.set('ohlc4',vec(i=>(rows[i].open+rows[i].high+rows[i].low+rows[i].close)/4));env.set('bar_index',vec(i=>i+bars.length-n));env.set('na',constant(NaN));env.set('true',constant(true));env.set('false',constant(false));
  const literal=(a,fallback)=>{if(!a)return fallback;if(a.type!=='literal')err(a.line,1,'Expected a constant parameter');return a.value;};
  function smooth(a,len,alpha,seed){let prev=NaN,sum=0,count=0;return vec(i=>{const v=a[i];if(!finite(v))return prev;if(!finite(prev)){if(!seed)return prev=v;sum+=v;if(++count===len)prev=sum/len;return prev;}return prev=alpha*v+(1-alpha)*prev;});}
  function length(a){const v=a[0];if(!Number.isInteger(v)||v<1||v>500||a.some(x=>x!==v))throw Error('TA length must be a constant integer 1–500');return v;}
  function evaluate(a){if(cache.has(a))return cache.get(a);let out;
   if(a.type==='literal')out=constant(a.value);else if(a.type==='ref')out=env.get(a.name);else if(a.type==='history'){const x=evaluate(a.a);out=vec(i=>i>=a.n?x[i-a.n]:NaN);}
   else if(a.type==='unary'){const x=evaluate(a.a);out=vec(i=>a.op==='not'||a.op==='!'?!x[i]:a.op==='-'?-x[i]:+x[i]);}
   else if(a.type==='conditional'){const c=evaluate(a.a),y=evaluate(a.yes),z=evaluate(a.no);out=vec(i=>c[i]?y[i]:z[i]);}
   else if(a.type==='binary'){const x=evaluate(a.a),y=evaluate(a.b);out=vec(i=>{const u=x[i],v=y[i];switch(a.op){case '+':return u+v;case '-':return u-v;case '*':return u*v;case '/':return v===0?NaN:u/v;case '%':return v===0?NaN:u%v;case '==':return u===v;case '!=':return u!==v;case '<':return u<v;case '>':return u>v;case '<=':return u<=v;case '>=':return u>=v;case 'and':return Boolean(u&&v);case 'or':return Boolean(u||v);}});}
   else if(a.type==='call'){const name=a.name;
    if(name==='array.from'){const args=a.args.map(evaluate);out=vec(i=>{const v=args.map(a=>a[i]);if(v.some(x=>typeof x!==typeof v[0])||v.some(Array.isArray))err(a.line,1,'Only homogeneous primitive arrays supported');return v;});}
    else if(name.startsWith('array.')){const lists=evaluate(a.args[0]),index=a.args[1]?evaluate(a.args[1]):null;out=vec(i=>{const v=lists[i];if(!Array.isArray(v))err(a.line,1,'Expected array');charge(v.length);const fn=name.slice(6);if(fn==='size')return v.length;if(fn==='get'){const j=index[i];if(!Number.isInteger(j)||j<0||j>=v.length)err(a.line,1,'Array index out of bounds');return v[j];}if(v.some(x=>typeof x!=='number'))err(a.line,1,'Numeric array required');const values=v.filter(finite);if(!values.length)return NaN;return fn==='sum'?values.reduce((a,b)=>a+b,0):fn==='avg'?values.reduce((a,b)=>a+b,0)/values.length:fn==='min'?Math.min(...values):Math.max(...values);});}
    else if(name==='request.security'){
     if(internal)err(a.line,1,'Nested security requests unsupported');
     const tf=evaluate(a.args[1]),v=tf[0];if(typeof v!=='string'||tf.some(x=>x!==v))err(a.line,1,'Constant timeframe required');
     const match=/^([1-9]\d*)$/.exec(v),day=/^([1-9]\d*)?D$/.exec(v),week=/^([1-9]\d*)?W$/.exec(v),month=/^([1-9]\d*)?M$/.exec(v);
     const seconds=match?Number(match[1])*60:day?Number(day[1]??1)*86400:week?Number(week[1]??1)*604800:NaN;
     const months=month?Number(month[1]??1):0,offset=week?345600:0;
     const diffs=rows.slice(1).map((b,i)=>b.time-rows[i].time);const base=Math.min(...diffs.filter(d=>d>0));
     if(!Number.isFinite(base)||(!months&&(!Number.isFinite(seconds)||seconds<base||seconds%base!==0))||(months&&(months>12||base>86400||86400%base!==0)))err(a.line,1,'Unsupported or unaligned higher timeframe');
     function bounds(t){if(!months){const start=Math.floor((t-offset)/seconds)*seconds+offset;return [start,start+seconds];}const d=new Date(t*1000),index=d.getUTCFullYear()*12+d.getUTCMonth(),first=Math.floor(index/months)*months;const stamp=i=>Date.UTC(Math.floor(i/12),i%12,1)/1000;return [stamp(first),stamp(first+months)];}
     const closed=aggregateConfirmedCandles(rows,base,bounds,style.tradingSchedule,charge);if(!closed.length)out=constant(NaN);else{const values=run(program,closed,overrides,style,{budget,target:a.args[2],stop:a});let j=-1;out=vec(i=>{while(j+1<closed.length&&closed[j+1].end<=rows[i].time)j++;return j<0?NaN:values[j];});}
    }
    else if(name.startsWith('input.')){const def=evaluate(a.args[0]),title=literal(a.named.title??a.args[1],'Input'),v=Object.hasOwn(overrides,title)?overrides[title]:undefined;if(v===undefined)out=def;else if(name==='input.source'){if(!['open','high','low','close','hl2','hlc3','ohlc4'].includes(v))err(a.line,1,'Invalid source override');out=env.get(v);}else{const type=name.slice(6),valid=type==='int'?Number.isInteger(v):type==='float'?finite(v):type==='bool'?typeof v==='boolean':type==='timeframe'?typeof v==='string'&&/^(?:|[1-9]\d{0,3}|(?:[1-9]\d{0,2})?[SDWM])$/.test(v):type==='color'?typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v):typeof v==='string';if(!valid||typeof v==='number'&&(v<literal(a.named.minval,-Infinity)||v>literal(a.named.maxval,Infinity)))err(a.line,1,'Invalid input override');out=constant(v);}}
    else{const x=evaluate(a.args[0]),y=a.args[1]?evaluate(a.args[1]):null;
     if(name==='na')out=vec(i=>x[i]===undefined||Number.isNaN(x[i]));else if(name==='nz')out=vec(i=>x[i]===undefined||Number.isNaN(x[i])?(y?y[i]:0):x[i]);
     else if(name.startsWith('math.')){const f=Math[name.slice(5)];out=vec(i=>y?f(x[i],y[i]):f(x[i]));}
     else{const fn=name.slice(3),tr=()=>vec(i=>i===0?rows[i].high-rows[i].low:Math.max(rows[i].high-rows[i].low,Math.abs(rows[i].high-rows[i-1].close),Math.abs(rows[i].low-rows[i-1].close)));
      if(fn==='tr'){if(x.some(v=>typeof v!=='boolean'))err(a.line,1,'ta.tr requires a boolean');const values=tr();out=vec(i=>i===0&&!x[i]?NaN:values[i]);}
      else if(fn==='atr'){const len=length(x);out=smooth(tr(),len,1/len,true);}
      else if(fn==='crossover'||fn==='crossunder'||fn==='cross')out=vec(i=>i>0&&((fn!=='crossunder'&&x[i]>y[i]&&x[i-1]<=y[i-1])||(fn!=='crossover'&&x[i]<y[i]&&x[i-1]>=y[i-1])));
      else if(fn==='barssince'){let last=-1;out=vec(i=>{if(x[i])last=i;return last<0?NaN:i-last;});}
      else if(fn==='cum'){let sum=0;out=vec(i=>finite(x[i])?(sum+=x[i]):NaN);}
      else{const len=y?length(y):1;if(fn==='ema'||fn==='rma')out=smooth(x,len,fn==='ema'?2/(len+1):1/len,fn==='rma');
       else if(fn==='rsi'){const up=vec(i=>i?Math.max(0,x[i]-x[i-1]):NaN),dn=vec(i=>i?Math.max(0,x[i-1]-x[i]):NaN),u=smooth(up,len,1/len,true),d=smooth(dn,len,1/len,true);out=vec(i=>!finite(u[i])||!finite(d[i])?NaN:d[i]===0?(u[i]===0?NaN:100):100-100/(1+u[i]/d[i]));}
       else if(['change','roc','mom'].includes(fn))out=vec(i=>i<len?NaN:fn==='roc'?(x[i-len]===0?NaN:100*(x[i]-x[i-len])/x[i-len]):x[i]-x[i-len]);
       else if(fn==='pivothigh'||fn==='pivotlow'){const right=length(evaluate(a.args[2]));out=vec(i=>{if(i<len+right)return NaN;charge(len+right+1);const at=i-right,v=x[at];if(!finite(v))return NaN;for(let j=at-len;j<=i;j++)if(j!==at&&(!finite(x[j])||(fn==='pivothigh'?x[j]>=v:x[j]<=v)))return NaN;return v;});}
       else out=vec(i=>{if(i<len-1)return NaN;charge(len);let sum=0,weighted=0,lo=Infinity,hi=-Infinity,sq=0;for(let j=0;j<len;j++){const v=x[i-len+1+j];if(!finite(v))return NaN;sum+=v;sq+=v*v;weighted+=v*(j+1);lo=Math.min(lo,v);hi=Math.max(hi,v);}if(fn==='sma')return sum/len;if(fn==='wma')return weighted/(len*(len+1)/2);if(fn==='highest')return hi;if(fn==='lowest')return lo;if(fn==='stdev')return Math.sqrt(Math.max(0,sq/len-(sum/len)**2));throw Error('Unsupported TA '+fn);});
      }
     }
    }
   }if(!out)err(a.line,1,'Unsupported expression');cache.set(a,out);return out;
  }
  const title=literal(program.decl.args[0]);if(typeof title!=='string'||title.length>120)throw Error('Indicator title must be a string of at most 120 characters');const overlay=literal(program.decl.named.overlay,false);if(typeof overlay!=='boolean')throw Error('overlay must be true or false');
  for(const {assign,ast,condition} of program.statements){if(internal){const contains=n=>n===internal.stop||!!n&&(['a','b','yes','no'].some(k=>n[k]&&contains(n[k]))||(n.args??[]).some(contains)||Object.values(n.named??{}).some(contains));if(contains(ast))return evaluate(internal.target);if(assign)env.set(assign,evaluate(ast));continue;}if(assign)env.set(assign,evaluate(ast));else if(ast.name==='strategy.entry'||ast.name==='strategy.close'){const id=literal(ast.args[0]),direction=ast.name==='strategy.entry'?literal(ast.args[1]):0,qty=literal(ast.named.qty,1);if(typeof id!=='string'||!id||id.length>80||!([1,-1].includes(direction)||direction===0)||!finite(qty)||qty<=0||qty>1000000)err(ast.line,1,'Unsupported order parameters');const when=condition?evaluate(condition):constant(true);if(when.some(v=>typeof v!=='boolean'))err(ast.line,1,'Strategy order condition must be boolean');orderSignals.push({id,direction,qty,when});}else if(ast.name==='alertcondition'){const title=literal(ast.named.title??ast.args[1],'Alert'),message=literal(ast.named.message??ast.args[2],'');if(typeof title!=='string'||typeof message!=='string'||title.length>120||message.length>1000)err(ast.line,1,'Invalid alert metadata');const values=evaluate(ast.args[0]);if(values.some(v=>typeof v!=='boolean'))err(ast.line,1,'Alert condition must be boolean');let count=0,last=null;for(let i=0;i<n-1;i++)if(values[i]){count++;last=rows[i].time;}signals.push({title,message,count,last});}else if(ast.name==='plot'||ast.name==='hline'){const label=literal(ast.named.title??ast.args[1],title),color=style.lineColor??literal(ast.named.color??ast.args[2],'#2962ff'),width=style.lineWidth??literal(ast.named.linewidth,2);if(typeof label!=='string'||label.length>120||typeof color!=='string'||!/^#[0-9a-f]{6}$/i.test(color)||![1,2,3,4].includes(width))err(ast.line,1,'Unsupported plot styling');const values=evaluate(ast.args[0]);if(values.some(v=>typeof v!=='number'))err(ast.line,1,'Plot requires numeric values');if(ast.name==='hline'&&(!finite(values[0])||values.some(v=>v!==values[0])))err(ast.line,1,'hline requires a constant price');plots.push({title:label,color,width,points:vec(i=>finite(values[i])?{time:rows[i].time,value:values[i]}:{time:rows[i].time})});}}
  let strategy=null;if(program.decl.name==='strategy'){const capital=literal(program.decl.named.initial_capital,100000);if(!finite(capital)||capital<=0)throw Error('Invalid initial capital');let position=null,pending=null,realized=0,peak=capital,drawdown=0,wins=0,trades=0;const fills=[];const close=(price,time)=>{const pnl=(price-position.price)*position.direction*position.qty;realized+=pnl;trades++;if(pnl>0)wins++;fills.push({id:position.id,time,price,kind:'exit',pnl});position=null;};for(let i=0;i<n-1;i++){const b=rows[i];if(pending){if(position&&((pending.direction===0&&pending.id===position.id)||(pending.direction!==0&&pending.direction!==position.direction)))close(b.open,b.time);if(pending.direction!==0&&!position){position={id:pending.id,direction:pending.direction,qty:pending.qty,price:b.open};fills.push({id:position.id,time:b.time,price:b.open,kind:pending.direction===1?'long':'short'});}pending=null;}const equity=capital+realized+(position?(b.close-position.price)*position.direction*position.qty:0);peak=Math.max(peak,equity);drawdown=Math.max(drawdown,peak-equity);const candidates=orderSignals.filter(o=>o.when[i]&&(o.direction!==0&&(!position||o.direction!==position.direction)||o.direction===0&&position?.id===o.id));if(candidates.length>1)throw Error('Multiple simultaneous actionable orders are unsupported');pending=candidates[0]??null;}const last=rows[Math.max(0,n-2)],openProfit=position?(last.close-position.price)*position.direction*position.qty:0;strategy={initialCapital:capital,netProfit:realized,openProfit,equity:capital+realized+openProfit,maxCloseDrawdown:drawdown,closedTrades:trades,winningTrades:wins,openPosition:position?.direction??0,fills:fills.slice(-100),evaluatedBars:Math.max(0,n-1),execution:'Next closed-bar open; fixed units; zero fees/slippage; last bar excluded'};}return {title,overlay,plots,alerts:signals,strategy,bars:n,truncated:bars.length>n};
 }
 return Object.freeze({compile,run,maxBars:MAX_BARS});
}
