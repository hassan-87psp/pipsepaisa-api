import {parsePine} from './pine-parser.mjs';
import {createPineLibrary} from './pine-library.mjs';
import {createPineBroker} from './pine-broker.mjs';
export function orderPineOverlay(price,items){if(price.seriesOrder?.()===undefined)return;for(const item of items)if(item.overlay&&item.behindChart)for(const line of item.series)if(line.seriesOrder()>price.seriesOrder())line.setSeriesOrder(price.seriesOrder());for(const item of items)if(item.overlay&&!item.behindChart)for(const line of item.series)if(line.seriesOrder()<price.seriesOrder())line.setSeriesOrder(price.seriesOrder());}
// Schedule is trusted instrument metadata, never inferred from missing prices.
// closed intervals are UTC epoch seconds [start,end); only fully closed slots are exempt.
export function aggregateConfirmedCandles(rows,base,bounds,schedule,charge=()=>{},developing=false){
 const intervals=schedule?.closedIntervals??[];
 if(!Array.isArray(intervals)||intervals.length>10000||intervals.some(x=>!Array.isArray(x)||x.length!==2||!x.every(Number.isSafeInteger)||x[0]>=x[1]))throw Error('Invalid trading schedule');
 const sorted=intervals.slice().sort((a,b)=>a[0]-b[0]),merged=[];
 for(const x of sorted){const last=merged.at(-1);if(last&&x[0]<=last[1])last[1]=Math.max(last[1],x[1]);else merged.push(x.slice());}
 function closedSlot(t){let lo=0,hi=merged.length;while(lo<hi){charge();const mid=(lo+hi)>>1;if(merged[mid][0]<=t)lo=mid+1;else hi=mid;}return lo>0&&merged[lo-1][1]>=t+base;}
 const groups=new Map();for(const b of rows){charge();const [start,end]=bounds(b.time);let g=groups.get(start);if(!g){g={time:start,end,open:b.open,high:b.high,low:b.low,close:b.close,slots:new Set(),valid:true};groups.set(start,g);}if((b.time-start)%base!==0||g.slots.has(b.time))g.valid=false;g.slots.add(b.time);g.high=Math.max(g.high,b.high);g.low=Math.min(g.low,b.low);g.close=b.close;}
 const result=[],edge=rows.at(-1).time+base;for(const g of groups.values()){const open=g.end>edge;if(!g.valid||open&&!developing)continue;let complete=true;for(let t=g.time;t<Math.min(g.end,edge);t+=base){charge();if(!g.slots.has(t)&&!closedSlot(t)){complete=false;break;}}if(complete)result.push({time:g.time,end:g.end,open:g.open,high:g.high,low:g.low,close:g.close});}return result;
}
// Bounded Pine Script v5/v6 compiler and bar-by-bar execution engine.
// Source is parsed to a syntax tree and compiled to closures: no eval, no dynamic JavaScript, network, DOM or storage.
// Depends only on parsePine, createPineLibrary, createPineBroker and aggregateConfirmedCandles, which are embedded beside it.
export function createPineRuntime(){
 const MAX_BARS=5000,MAX_OPS=300000000,MAX_INSTANCES=4000,MAX_FRAMES=60000,MAX_CELLS=30000000,MAX_SERIES=40;
 const L=createPineLibrary(),BROKER=createPineBroker();BROKER.install(L);
 const {Buf,PineObject,isNa}=L,finite=Number.isFinite;
 const PRIMITIVES=new Set(['int','float','bool','string','color']),HANDLES=new Set(['line','box','label','table','linefill','polyline','chart.point','plot','hline']);
 const SOURCES=['open','high','low','close','hl2','hlc3','ohlc4','hlcc4','volume'];
 const located=(node,message)=>{const e=Error('Line '+node.line+', column '+node.col+': '+message);e.line=node.line;e.column=node.col;return e;};
 const err=(node,message)=>{throw located(node,message);};

 // ======================== Compiler ========================
 function compile(source){
  const tree=parsePine(source),v6=tree.version===6;
  const history=new Set(),assigned=new Set();
  (function scan(n){if(!n||typeof n!=='object')return;if(Array.isArray(n)){for(const x of n)scan(x);return;}if(n.type==='index'&&n.object.type==='id')history.add(n.object.name);if(n.type==='assign'&&n.target.type==='id')assigned.add(n.target.name);for(const k in n)if(k!=='type'&&typeof n[k]==='object')scan(n[k]);})(tree.body);
  const types=new Map(),enums=new Map(),functionDefs=new Map(),instances=new Map(),inputs=[],outputs=[],sites=[],trackers=[],definers=[],compiling=new Set();
  let declaration=null,emits=false,currentDecl=null,varip=false;
  const context=(fn)=>({shared:true,fn,slots:0,calls:0,states:0,varips:[],scope:{vars:new Map(),parent:null},blocks:[],depth:0,loops:0});
  const globals=context(null);
  const lookup=(ctx,name)=>{for(let s=ctx.scope;s;s=s.parent){const v=s.vars.get(name);if(v)return v;}return ctx===globals?null:globals.scope.root?.vars.get(name)??globals.scope.vars.get(name)??null;};
  const rootScope=globals.scope;globals.scope.root=rootScope;
  const find=(ctx,name)=>{const v=lookup(ctx,name);return v??(ctx!==globals?rootScope.vars.get(name)??null:null);};
  const declare=(ctx,name,type,mode,node)=>{if(ctx.scope.vars.has(name))err(node,'Variable '+name+' is already declared in this scope');if(['true','false','na','and','or','not'].includes(name))err(node,'Invalid variable name '+name);const v={name,slot:ctx.slots++,global:ctx===globals,ctx,type,mode,hist:history.has(name),konst:undefined,loop:false};ctx.scope.vars.set(name,v);if(mode==='varip'){ctx.varips.push(v.slot);varip=true;}return v;};
  const scoped=(ctx,fn)=>{const outer=ctx.scope;ctx.scope={vars:new Map(),parent:outer,root:outer.root};ctx.depth++;try{return fn();}finally{ctx.scope=outer;ctx.depth--;}};
  const use=v=>{for(const t of trackers)t.add(v);return v;},define=v=>{for(const t of definers)t.add(v);};
  const value=(c,t)=>({f:()=>c,t,c});
  const isConst=x=>x.c!==undefined;

  // ---- Static types. `null` means unknown and is checked at run time where it matters.
  const elem=t=>t?.endsWith('[]')?t.slice(0,-2):null,inner=t=>{const m=/^(?:map|matrix)<(.+)>$/.exec(t??'');if(!m)return [];let d=0,a=[],s='';for(const c of m[1]){if(c==='<')d++;if(c==='>')d--;if(c===','&&!d){a.push(s);s='';}else s+=c;}a.push(s);return a;};
  const numeric=t=>t==='int'||t==='float',join=(a,b)=>a===b?a:a==null||b==null?null:a==='na'?b:b==='na'?a:numeric(a)&&numeric(b)?'float':a.endsWith('[]')&&b.endsWith('[]')&&join(elem(a),elem(b))?join(elem(a),elem(b))+'[]':null;
  const fits=(to,from)=>{if(to==null||from==null||from==='na'||to===from||from==='const'||to==='const')return true;if(numeric(to)&&numeric(from))return true;if(to==='bool'&&numeric(from))return !v6;if(numeric(to)&&from==='bool')return false;if(to.endsWith('[]')&&from.endsWith('[]'))return fits(elem(to),elem(from));if(to.startsWith('map<')&&from.startsWith('map<')||to.startsWith('matrix<')&&from.startsWith('matrix<')){const a=inner(to),b=inner(from);return a.every((x,i)=>fits(x,b[i]));}return false;};
  const accepts=(p,from)=>{if(p==null||from==null||from==='na'||from==='const'||p.startsWith('@'))return true;if(p==='array')return from.endsWith('[]');if(p==='map'||p==='matrix')return from.startsWith(p+'<');return fits(p,from)||(p==='bool'&&numeric(from)&&!v6);};
  const known=(t,node)=>{if(t==null)return null;if(t.endsWith('[]')){known(elem(t),node);return t;}if(/^(map|matrix)</.test(t)){for(const x of inner(t))known(x,node);return t;}if(PRIMITIVES.has(t)||HANDLES.has(t)||types.has(t)||enums.has(t))return t;err(node,'Unknown type '+t);};

  // ---- Expression helpers.
  const path=(node,ctx)=>{if(node.type==='id')return find(ctx,node.name)?null:node.name;if(node.type!=='member')return null;const p=path(node.object,ctx);return p===null?null:p+'.'+node.name;};
  const rawPath=node=>node.type==='id'?node.name:node.type==='member'?(p=>p&&p+'.'+node.name)(rawPath(node.object)):null;
  const read=(ctx,v)=>{use(v);const k=v.slot;return v.konst!==undefined?{f:()=>v.konst,t:v.type,c:v.konst,items:v.items}:{f:v.global&&ctx!==globals?F=>F.g.s[k]:F=>F.s[k],t:v.type,items:v.items,v};};
  function builtin(name,node,ctx){
   const c=L.constants.get(name);if(c)return value(c.value,c.type);if(name==='na')return value(NaN,'na');
   const v=L.variables.get(name);if(v){if(v.state){const k=ctx.states++,fn=v.state;return {t:v.type,f:F=>{const m=F.m;let s=F.t[k];if(!s)s=F.t[k]={$b:-1};const fresh=s.$b!==m.i;s.$b=m.i;return fn(s,fresh,m);}};}const fn=v.fn;return {t:v.type,f:F=>fn(F.m),builtin:name};}
   const dot=name.lastIndexOf('.');if(dot>0){const e=enums.get(name.slice(0,dot));if(e){const x=e.fields.get(name.slice(dot+1));if(!x)err(node,'Unknown enum field '+name);return value(x,e.name);}}
   if(L.unsupported.has(name))err(node,'Unsupported built-in '+name+': '+L.unsupported.get(name));
   err(node,'Unknown or unsupported variable '+name);
  }
  function expr(node,ctx){
   switch(node.type){
    case 'num':return value(node.value,node.int?'int':'float');case 'str':return value(node.value,'string');case 'color':return value(node.value,'color');case 'bool':return value(node.value,'bool');
    case 'id':{const v=find(ctx,node.name);if(v)return read(ctx,v);if(functionDefs.has(node.name))err(node,'Function '+node.name+' must be called');return builtin(node.name,node,ctx);}
    case 'member':{const p=path(node,ctx);if(p!==null)return builtin(p,node,ctx);const o=expr(node.object,ctx),name=node.name;let t=null;if(o.t!=null&&o.t!=='na'){const d=types.get(o.t);if(!d){if(o.t==='chart.point'&&['time','index','price'].includes(name))return {t:name==='price'?'float':'int',f:F=>{const x=o.f(F);return isNa(x)?NaN:x[name];}};err(node,'Type '+o.t+' has no field '+name);}const f=d.fields.get(name);if(!f)err(node,'Unknown object field '+name);t=f.type;}return {t,f:F=>{const x=o.f(F);if(isNa(x)){F.m.at=node;throw Error('Cannot access field '+name+' of an na object');}return x.f[name];}};}
    case 'unary':{const a=expr(node.a,ctx),g=a.f;if(node.op==='not'){if(a.t==='string'||a.t==='color')err(node,'Operator not requires a bool value');const r={t:'bool',f:F=>{const v=g(F);return !(v&&v===v);}};return isConst(a)?value(r.f(),'bool'):r;}if(a.t!=null&&!numeric(a.t)&&a.t!=='na')err(node,'Unary '+node.op+' requires a numeric value');const r=node.op==='-'?{t:a.t,f:F=>-g(F)}:{t:a.t,f:g};return isConst(a)?value(r.f(),a.t):r;}
    case 'binary':return binary(node,ctx);
    case 'cond':{const c=expr(node.test,ctx),a=expr(node.yes,ctx),b=expr(node.no,ctx);boolean(c,node.test);const t=join(a.t,b.t);if(t==null&&a.t!=null&&b.t!=null&&a.t!=='const'&&b.t!=='const')err(node,'Conditional branches have incompatible types '+a.t+' and '+b.t);if(isConst(c)&&isConst(a)&&isConst(b))return value(truth(c.c)?a.c:b.c,t);const p=c.f,x=a.f,y=b.f;return {t,items:a.items??b.items,f:F=>{const v=p(F);return v&&v===v?x(F):y(F);}};}
    case 'tuple':{const a=node.items.map(x=>expr(x,ctx)),fs=a.map(x=>x.f);return {t:'tuple',items:a.map(x=>x.t),parts:a,f:F=>{const r=new Array(fs.length);for(let i=0;i<fs.length;i++)r[i]=fs[i](F);return r;}};}
    case 'index':return indexed(node,ctx);
    case 'call':return call(node,ctx);
    case 'if':case 'switch':case 'for':case 'forin':case 'while':return structure(node,ctx);
   }
   err(node,'Unsupported expression');
  }
  const truth=v=>!!v&&v===v,boolean=(x,node)=>{if(x.t==='string'||x.t==='color'||x.t==='tuple'||x.t!=null&&(x.t.endsWith('[]')||HANDLES.has(x.t)||types.has(x.t)))err(node,'Condition must be a bool value, not '+x.t);if(v6&&numeric(x.t))err(node,'Condition must be a bool value; Pine v6 does not cast '+x.t+' to bool');return x;};
  function binary(node,ctx){
   const op=node.op,a=expr(node.a,ctx),b=expr(node.b,ctx),x=a.f,y=b.f,done=(t,f)=>{if(!isConst(a)||!isConst(b))return {t,f};try{return value(f({m:{}}),t);}catch(e){err(node,e.message);}};
   if(op==='and'||op==='or'){boolean(a,node.a);boolean(b,node.b);
    if(v6)return done('bool',op==='and'?F=>{const p=x(F);if(!(p&&p===p))return false;const q=y(F);return !!(q&&q===q);}:F=>{const p=x(F);if(p&&p===p)return true;const q=y(F);return !!(q&&q===q);});
    return done('bool',op==='and'?F=>{const p=x(F),q=y(F);return !!(p&&p===p&&q&&q===q);}:F=>{const p=x(F),q=y(F);return !!(p&&p===p||q&&q===q);});}
   if(op==='=='||op==='!='){if(a.t!=null&&b.t!=null&&a.t!=='const'&&b.t!=='const'&&join(a.t,b.t)==null&&!(a.t==='bool'&&numeric(b.t)||b.t==='bool'&&numeric(a.t)))err(node,'Cannot compare '+a.t+' with '+b.t);return done('bool',op==='=='?F=>{const p=x(F);return p===y(F)&&p!==null;}:F=>{const p=x(F),q=y(F);return p!==q&&p===p&&q===q&&p!==null&&q!==null&&p!==undefined&&q!==undefined;});}
   for(const [z,n] of [[a,node.a],[b,node.b]])if(z.t!=null&&!numeric(z.t)&&z.t!=='na'&&!(op==='+'&&z.t==='string')&&z.t!=='const')err(node,'Operator '+op+' cannot be applied to '+z.t);
   if(op==='+'&&(a.t==='string'||b.t==='string')){if((a.t??'string')!=='string'&&a.t!=='na'||(b.t??'string')!=='string'&&b.t!=='na')err(node,'Operator + cannot combine '+a.t+' with '+b.t+'; use str.tostring()');return done('string',F=>{const p=x(F),q=y(F);if(isNa(p)||isNa(q))return isNa(p)&&isNa(q)?null:isNa(p)?q:p;const r=p+q;if(r.length>40960){F.m.at=node;throw Error('String length limit of 40,960 characters exceeded');}return r;});}
   const t=a.t==='int'&&b.t==='int'?'int':'float',k=b.c;
   switch(op){
    case '+':return done(t,k===undefined?F=>x(F)+y(F):F=>x(F)+k);case '-':return done(t,k===undefined?F=>x(F)-y(F):F=>x(F)-k);case '*':return done(t,k===undefined?F=>x(F)*y(F):F=>x(F)*k);
    case '/':if(!v6&&a.t==='int'&&b.t==='int'&&isConst(a)&&isConst(b))return value(b.c===0?NaN:Math.trunc(a.c/b.c),'int');return done('float',F=>{const q=y(F);return q===0?NaN:x(F)/q;});
    case '%':return done(t,F=>{const q=y(F);return q===0?NaN:x(F)%q;});
    case '<':return done('bool',k===undefined?F=>x(F)<y(F):F=>x(F)<k);case '>':return done('bool',k===undefined?F=>x(F)>y(F):F=>x(F)>k);case '<=':return done('bool',F=>x(F)<=y(F));case '>=':return done('bool',F=>x(F)>=y(F));
   }
   err(node,'Unsupported operator '+op);
  }
  const DIRECT={open:'O',high:'H',low:'L',close:'C',time:'T',time_close:'E',volume:'V'};
  function offsetCheck(F,node,k){if(Number.isInteger(k)&&k>=0&&k<=MAX_BARS)return true;if(isNa(k))return false;F.m.at=node;throw Error('History index must be an integer from 0 to '+MAX_BARS);}
  function indexed(node,ctx){
   const k=expr(node.index,ctx);if(k.t!=null&&!numeric(k.t)&&k.t!=='na')err(node.index,'History index must be an integer');const g=k.f;
   if(node.object.type==='id'){const v=find(ctx,node.object.name);
    if(v&&v.konst===undefined){use(v);const slot=v.slot,far=v.global&&ctx!==globals,isBool=v.type==='bool'&&v6,none=v.type==='bool'?(v6?false:NaN):NaN;return {t:v.type,items:v.items,f:F=>{const n=g(F);if(n===0)return far?F.g.s[slot]:F.s[slot];if(!offsetCheck(F,node,n))return none;const H=(far?F.g:F).h[slot];if(!H)return none;const i=H.n-n;return i>=0?H.v[i]:none;}};}
    if(!v){const d=DIRECT[node.object.name];if(d)return {t:d==='T'||d==='E'?'int':'float',f:F=>{const n=g(F);if(!offsetCheck(F,node,n))return NaN;const i=F.m.i-n;return i>=0?F.m[d][i]:NaN;}};const b=L.variables.get(node.object.name);if(b&&!b.state&&['hl2','hlc3','ohlc4','hlcc4','bar_index'].includes(node.object.name)){const fn=b.fn;return {t:b.type,f:F=>{const n=g(F),m=F.m;if(!offsetCheck(F,node,n))return NaN;const at=m.i;if(at-n<0)return NaN;m.i=at-n;const r=fn(m);m.i=at;return r;}};}}
   }
   const o=expr(node.object,ctx),fn=o.f;if(isConst(o))return o;const s=ctx.states++;return {t:o.t,items:o.items,f:F=>{const x=fn(F),n=g(F);let q=F.t[s];if(!q)q=F.t[s]={$b:-1,h:new Buf()};q.h.put(q.$b!==F.m.i,x);q.$b=F.m.i;return offsetCheck(F,node,n)?q.h.at(n):NaN;}};
  }

  // ---- Calls.
  const invoke=(node,fs,fn,lead)=>{ // lead: 0 pure, 1 context
   const n=fs.length,[a,b,c,d,e]=fs;
   if(lead)switch(n){case 0:return F=>{const m=F.m;m.at=node;return fn(m);};case 1:return F=>{const m=F.m,p=a(F);m.at=node;return fn(m,p);};case 2:return F=>{const m=F.m,p=a(F),q=b(F);m.at=node;return fn(m,p,q);};case 3:return F=>{const m=F.m,p=a(F),q=b(F),r=c(F);m.at=node;return fn(m,p,q,r);};default:return F=>{const m=F.m,v=new Array(n+1);v[0]=m;for(let i=0;i<n;i++)v[i+1]=fs[i](F);m.at=node;return fn.apply(null,v);};}
   switch(n){case 0:return F=>{F.m.at=node;return fn();};case 1:return F=>{const p=a(F);F.m.at=node;return fn(p);};case 2:return F=>{const p=a(F),q=b(F);F.m.at=node;return fn(p,q);};case 3:return F=>{const p=a(F),q=b(F),r=c(F);F.m.at=node;return fn(p,q,r);};case 4:return F=>{const p=a(F),q=b(F),r=c(F),s=d(F);F.m.at=node;return fn(p,q,r,s);};default:return F=>{const v=new Array(n);for(let i=0;i<n;i++)v[i]=fs[i](F);F.m.at=node;return fn.apply(null,v);};}
  };
  const UNDEF=()=>undefined;
  function match(entry,args){ // binds compiled arguments to a signature; returns {slots} or {error}
   const ps=entry.params,slots=new Array(ps.length),rest=ps.at(-1)?.rest?ps.length-1:-1;let i=0;const extra=[];
   for(const a of args){if(a.name===null){if(rest>=0&&i>=rest){extra.push(a);continue;}if(i>=ps.length)return {error:'Too many arguments for '+entry.name+'()'};slots[i++]=a;}else{let j=ps.findIndex(p=>p.name===a.name);if(j<0&&rest>=0&&/^(?:arg|number)\d+$/.test(a.name)){extra.push(a);continue;}if(j<0)return {error:'Unexpected parameter '+a.name+' for '+entry.name+'()',at:a.node};if(slots[j])return {error:'Duplicate parameter '+a.name+' for '+entry.name+'()',at:a.node};slots[j]=a;}}
   for(let j=0;j<ps.length;j++){const p=ps[j];if(p.rest){if(entry.name.startsWith('math.')&&extra.length<1)return {error:'Missing required parameter number0 for '+entry.name+'()'};for(const a of extra)if(p.type&&!accepts(p.type,a.x.t))return {error:'Argument type mismatch: '+entry.name+'() expects '+p.type+' but received '+a.x.t,at:a.node};continue;}if(!slots[j]){if(!p.opt)return {error:'Missing required parameter '+p.name+' for '+entry.name+'()'};continue;}if(!accepts(p.type,slots[j].x.t))return {error:'Argument type mismatch: parameter '+p.name+' of '+entry.name+'() expects '+p.type+' but received '+slots[j].x.t,at:slots[j].node,kind:true};}
   const first=slots[0]?.x.t;if(entry.first&&!entry.first(first)||!entry.first&&entry.alternateFirst?.(first))return {error:'Argument type mismatch for '+entry.name+'()'};
   return {slots,extra};
  }
  const compileArgs=(list,ctx)=>list.map(a=>({name:a.name,node:a.value,x:expr(a.value,ctx)}));
  function call(node,ctx){
   const callee=node.callee,full=rawPath(callee);let name=callee.type==='id'||callee.type==='member'?path(callee,ctx):null;
   if(name===null&&full&&full.includes('.')&&L.functions.has(full)&&!(callee.object?.type==='id'&&find(ctx,callee.object.name)?.type!=null&&methodTarget(find(ctx,callee.object.name).type,callee.name)))name=full;
   if(name!==null){
    if(functionDefs.has(name)){const args=compileArgs(node.args,ctx);return userCall(name,functionDefs.get(name),args,node,ctx);}
    const dot=name.lastIndexOf('.'),owner=dot>0?name.slice(0,dot):null,member=name.slice(dot+1);
    if(owner&&types.has(owner)){if(member==='new')return construct(types.get(owner),node,ctx);if(member==='copy'){const a=compileArgs(node.args,ctx);if(a.length!==1)err(node,owner+'.copy() requires one object');return copyObject(a[0].x,owner);}}
    const entries=L.functions.get(name);if(entries)return library(name,entries,node,compileArgs(special(entries[0])?[]:node.args,ctx),ctx);
    if(L.unsupported.has(name))err(node,'Unsupported function '+name+': '+L.unsupported.get(name));
    if(callee.type==='member'){const base=rawPath(callee.object);if(base&&(L.variables.has(base)||L.constants.has(base)))return method(node,ctx);}
    err(node,'Unsupported function '+name);
   }
   if(callee.type==='member')return method(node,ctx);
   if(callee.type==='id')err(node,'Variable '+callee.name+' is not a function');
   err(node,'Unsupported call expression');
  }
  const special=e=>e.kind==='special';
  const copyObject=(x,t)=>{const g=x.f;return {t,f:F=>{const o=g(F);return isNa(o)?null:new PineObject(o.def,{...o.f});}};};
  const methodTarget=(t,name)=>{if(t==null)return null;const ns=t.endsWith('[]')?'array':t.startsWith('map<')?'map':t.startsWith('matrix<')?'matrix':HANDLES.has(t)?t:null;return ns&&L.functions.has(ns+'.'+name)?ns+'.'+name:null;};
  function method(node,ctx){
   const callee=node.callee,self={name:null,node:callee.object,x:expr(callee.object,ctx)},args=[self,...compileArgs(node.args,ctx)],t=self.x.t,defs=functionDefs.get(callee.name)?.filter(d=>d.method);
   if(defs?.length){const own=defs.filter(d=>accepts(d.params[0]?.type??null,t)&&(t!=null||d.params[0]?.type==null||defs.length===1));if(own.length)return userCall(callee.name,own,args,node,ctx);}
   const target=methodTarget(t,callee.name);if(target)return library(target,L.functions.get(target),node,args,ctx);
   if(types.has(t)&&callee.name==='copy')return copyObject(self.x,t);
   if(t==null){ // dynamic receiver: resolve by runtime kind
    const choices={};for(const ns of ['array','map','matrix','line','label','box','table','linefill','polyline'])if(L.functions.has(ns+'.'+callee.name)){try{choices[ns]=library(ns+'.'+callee.name,L.functions.get(ns+'.'+callee.name),node,args,ctx).f;}catch{/* signature does not apply to this receiver kind */}}
    if(Object.keys(choices).length){const g=self.x.f;return {t:null,f:F=>{const o=g(F),f=choices[o?.k];if(!f){F.m.at=node;throw Error('Method '+callee.name+' is not available for this value');}return f(F);}};}
   }
   err(node,'Unsupported function '+(t&&t!=='na'?t+'.':'')+callee.name);
  }
  function returnType(entry,slots,extra,node){
   const r=entry.ret,at=i=>slots[i]?.x.t??null;if(r==null)return null;if(entry.ret1&&slots[1]===undefined)return entry.ret1;if(!r.includes('@'))return r.startsWith('tuple<')?'tuple':r;
   if(r==='@0'){const t=at(0);return t==='na'?at(1)??t:t;}if(r==='@1')return at(1);if(r==='@c')return at(0)==='bool'?'bool':at(0)==='int'?'int':'float';if(r==='@n')return extra.every(a=>a.x.t==='int')?'int':'float';
   if(r==='@e')return elem(at(0));if(r==='@m')return inner(at(0))[0]??null;if(r==='@m[]')return (inner(at(0))[0]??'float')+'[]';if(r==='@k')return inner(at(0))[0]??null;if(r==='@v')return inner(at(0))[1]??null;if(r==='@k[]')return (inner(at(0))[0]??'float')+'[]';if(r==='@v[]')return (inner(at(0))[1]??'float')+'[]';
   if(r==='@from'){let t='na';for(const a of extra)t=join(t,a.x.t);if(t==='na')t=null;if(t==null&&extra.length&&extra.every(a=>a.x.t!=null))err(node,'array.from() requires values of one type');return t?t+'[]':null;}
   if(r==='@g'){const g=node.generic;if(g){for(const x of g)known(x,node);if(entry.name==='map.new')return 'map<'+g.join(',')+'>';if(entry.name==='matrix.new')return 'matrix<'+g[0]+'>';return g[0]+'[]';}if(entry.name==='array.new'){const t=at(1);return t&&t!=='na'?t+'[]':null;}return null;}
   return null;
  }
  function library(name,entries,node,args,ctx){
   if(special(entries[0]))return form(name,entries,node,ctx);
   let found=null,failure=null;for(const e of entries){const r=match(e,args);if(!r.error&&(!e.when||e.when(args[1]?.x.t??null)||entries.length===1)){found={e,...r};break;}if(r.error&&(!failure||r.kind&&!failure.kind))failure=r;}
   if(!found)err(failure?.at??node,failure?.error??'No matching overload for '+name+'()');
   const {e,slots,extra}=found,t=returnType(e,slots,extra,node);
   for(const [i,p] of e.params.entries())if(p.type==='@e'&&slots[i]&&slots[0]){const want=elem(slots[0].x.t);if(want&&!fits(want,slots[i].x.t))err(slots[i].node,'Array value type mismatch: expected '+want+' but received '+slots[i].x.t);}
   if(node.generic&&slots.at(-1)&&/^(array|matrix)\.new$/.test(name)&&!fits(node.generic[0],slots.at(-1).x.t))err(node,'Array value type mismatch: expected '+node.generic[0]+' but received '+slots.at(-1).x.t);
   if(e.draws||e.main||e.strategy)emits=true;if(e.strategy&&declaration?.kind!=='strategy')err(node,name+'() requires a strategy() declaration');
   const all=e.params.at(-1)?.rest?[...slots.slice(0,-1),...extra]:slots;let last=all.length;while(last&&!all[last-1])last--;const used=Array.from(all.slice(0,last)),fs=used.map(a=>a?a.x.f:UNDEF),fn=e.fn,items=e.ret?.startsWith('tuple<')?e.ret.slice(6,-1).split(','):undefined;
   if(e.kind==='pure'){if(!e.fresh&&used.every(a=>!a||isConst(a.x))){let c;try{c=fn(...used.map(a=>a?.x.c));}catch(x){err(node,x.message);}if(c===null||typeof c!=='object')return value(c,t);}const g=invoke(node,fs,fn,0);if(e.fresh&&(t?.endsWith('[]')||/^(map|matrix)</.test(t??''))){const et=elem(t)??t;return {t,f:F=>{const o=g(F);o.t=et;return o;}};}return {t,f:g,items};}
   if(e.kind==='context')return {t,f:invoke(node,fs,fn,1),items};
   const k=ctx.states++,[a,b,c]=fs,n=fs.length;const state=F=>{let s=F.t[k];if(!s)s=F.t[k]={$b:-1};return s;};
   if(n===2)return {t,items,f:F=>{const m=F.m,p=a(F),q=b(F),s=state(F),fresh=s.$b!==m.i;s.$b=m.i;m.at=node;return fn(s,fresh,m,p,q);}};
   return {t,items,f:F=>{const m=F.m,v=[null,false,m];for(let i=0;i<n;i++)v.push(fs[i](F));const s=state(F);v[0]=s;v[1]=s.$b!==m.i;s.$b=m.i;m.at=node;return fn.apply(null,v);}};
  }
  function construct(def,node,ctx){
   const fields=[...def.fields.values()],slots=new Array(fields.length);let i=0;for(const a of compileArgs(node.args,ctx)){let j;if(a.name===null){if(i>=fields.length)err(a.node,'Too many constructor arguments for '+def.name);j=i++;}else{j=fields.findIndex(f=>f.name===a.name);if(j<0)err(a.node,'Unknown constructor field '+a.name+' for '+def.name);}if(slots[j])err(a.node,'Duplicate constructor argument '+fields[j].name);if(!fits(fields[j].type,a.x.t))err(a.node,'Object field type mismatch: '+fields[j].name+' expects '+fields[j].type+' but received '+a.x.t);slots[j]=a.x;}
   const names=fields.map(f=>f.name),fs=fields.map((f,j)=>(slots[j]??f.def).f),n=names.length;return {t:def.name,f:F=>{const o={};for(let j=0;j<n;j++)o[names[j]]=fs[j](F);return new PineObject(def,o);}};
  }
  const location=(ctx,node)=>({shared:true,ctx,node,blocks:ctx.blocks.map(b=>({list:b,at:b.length}))});
  const tracked=fn=>{const s=new Set();trackers.push(s);try{return [fn(),s];}finally{trackers.pop();}};
  function userCall(name,defs,args,node,ctx){
   const pick=[];for(const d of defs){const ps=d.params,slots=new Array(ps.length);let i=0,bad=null;for(const a of args){let j=a.name===null?i++:ps.findIndex(p=>p.name===a.name);if(j<0||j>=ps.length){bad=a.name===null?'Too many arguments for '+name+'()':'Unexpected parameter '+a.name+' for '+name+'()';break;}if(slots[j]){bad='Duplicate parameter '+ps[j].name;break;}if(!accepts(ps[j].type,a.x.t)){bad='Argument type mismatch: parameter '+ps[j].name+' of '+name+'() expects '+ps[j].type+' but received '+a.x.t;break;}slots[j]=a;}if(!bad)for(let j=0;j<ps.length;j++)if(!slots[j]&&!ps[j].def){bad='Missing required parameter '+ps[j].name+' for '+name+'()';break;}pick.push({d,slots,bad,exact:slots.filter((s,j)=>s&&ps[j].type===s.x.t).length});}
   const good=pick.filter(p=>!p.bad).sort((a,b)=>b.exact-a.exact)[0];if(!good)err(node,pick[0].bad);
   const {d,slots}=good,argTypes=d.params.map((p,j)=>p.type??(slots[j]?slots[j].x.t:null)),items=slots.map(s=>s?.x.items);
   const inst=instance(d,argTypes,items,node),k=ctx.calls++,names=inst.params,n=names.length,fs=names.map((p,j)=>slots[j]?slots[j].x.f:inst.defaults[j].f),own=names.map((p,j)=>!!slots[j]);
   for(const v of inst.uses)use(v);for(const v of inst.defines)define(v);
   const argUses=args.length?tracked(()=>0)[1]:new Set(),site={shared:true,inst,loc:location(ctx,node),args:slots.map(s=>s?{f:s.x.f,uses:usesOf(s.node,ctx)}:null)};
   const body=inst.body,slot=names.map(p=>p.slot),hist=names.map(p=>p.hist);
   // Explicit arguments only read the caller. Defaults can depend on the
   // callee frame and must retain the original evaluate-before-assign order.
   const direct=own.every(Boolean);
   return {t:inst.type,items:inst.items,f:F=>{const m=F.m;let N=F.c[k];if(!N)N=F.c[k]=frame(m,F,inst.ctx,site);const b=m.budget;if(++b.ops>b.next)budget(b);
    if(n===1){const v=fs[0](own[0]?F:N);if(hist[0])commit(N,slot[0],m.i);N.s[slot[0]]=v;}else if(direct){for(let j=0;j<n;j++){const v=fs[j](F);if(hist[j])commit(N,slot[j],m.i);N.s[slot[j]]=v;}}else if(n){const v=new Array(n);for(let j=0;j<n;j++)v[j]=fs[j](own[j]?F:N);for(let j=0;j<n;j++){if(hist[j])commit(N,slot[j],m.i);N.s[slot[j]]=v[j];}}
    return body(N);}};
  }
  // Variables referenced by an already-compiled argument expression, used to slice requested contexts.
  function usesOf(node,ctx){const s=new Set();(function walk(n){if(!n||typeof n!=='object')return;if(Array.isArray(n)){for(const x of n)walk(x);return;}if(n.type==='id'){const v=find(ctx,n.name);if(v)s.add(v);}if(n.type==='call'){const p=path(n.callee,ctx),d=p!==null?functionDefs.get(p):n.callee.type==='member'?functionDefs.get(n.callee.name):null;if(d)for(const x of d)for(const i of instances.values())if(i.def===x)for(const v of i.uses)s.add(v);}for(const k in n)if(k!=='type'&&typeof n[k]==='object')walk(n[k]);})(node);return s;}
  function instance(d,argTypes,items,node){
   const key=d.id+'|'+argTypes.map((t,j)=>t==='tuple'?'('+(items[j]??[]).join()+')':String(t)).join('|');let inst=instances.get(key);if(inst)return inst;
   if(compiling.has(d))err(node,'Unsupported recursive function '+d.name);if(instances.size>=MAX_INSTANCES)err(node,'Function specialization limit exceeded');
   compiling.add(d);const ctx=context(d.name);ctx.scope={vars:new Map(),parent:null};
   try{const params=d.params.map((p,j)=>declare(ctx,p.name,argTypes[j]==='na'?null:argTypes[j],null,d.node)),defaults=d.params.map(p=>p.def?expr(p.def,ctx):null);params.forEach((p,j)=>{p.param=j;p.items=items[j];});
    const uses=new Set(),defines=new Set();trackers.push(uses);definers.push(defines);let b;try{b=block(d.node.body,ctx,true);}finally{trackers.pop();definers.pop();}
    inst={shared:true,def:d,ctx,params,defaults,body:b.f,type:b.t,items:b.items,uses:new Set([...uses].filter(v=>v.global)),defines:new Set([...defines].filter(v=>v.global))};
   }finally{compiling.delete(d);}instances.set(key,inst);return inst;
  }

  // ---- Declarations, inputs, outputs and requests.
  const constant=(a,node,what)=>{if(!a)return undefined;if(!isConst(a.x))err(node,what+' must be a constant value');return a.x.c;};
  function form(name,entries,node,ctx){
   const entry=entries[0];
   if(name==='max_bars_back'){const a=compileArgs(node.args,ctx),n=a.find(x=>x.name==='num')??a[1];if(a.length!==2||!isConst(n.x)||!Number.isInteger(n.x.c)||n.x.c<0||n.x.c>MAX_BARS)err(node,'max_bars_back requires a constant integer from 0 to '+MAX_BARS);return value(NaN,'void');}
   if(name==='request.security'||name==='request.security_lower_tf')return request(name,entry,node,ctx);
   const args=compileArgs(node.args,ctx);let r,e;for(e of entries){r=match(e,args);if(!r.error)break;}if(r.error){if(entries.length>1&&args.some(a=>a.name==='top_color'||a.name==='bottom_color')===false)r=match(entries[0],args);if(r.error){const bad=/parameter (\w+) of (?:indicator|strategy)\(\) expects bool/.exec(r.error);err(r.at??node,bad?bad[1]+' must be a constant boolean':r.error);}}
   const get=n=>r.slots[e.params.findIndex(p=>p.name===n)];
   if(entry.declaration){
    if(declaration)err(node,'Only one indicator() or strategy() declaration is allowed');if(ctx!==globals||ctx.depth)err(node,'One top-level script declaration required');
    const o={kind:name};for(const p of e.params)if(get(p.name))o[p.name]=constant(get(p.name),node,p.name);
    if(typeof o.title!=='string'||o.title.length>240)err(node,'Script title must be a constant string');for(const k of ['overlay','behind_chart','process_orders_on_close'])if(o[k]!==undefined&&typeof o[k]!=='boolean')err(node,k+' must be a constant boolean');
    if(o.max_bars_back!==undefined&&!(Number.isInteger(o.max_bars_back)&&o.max_bars_back>=0&&o.max_bars_back<=MAX_BARS))err(node,'max_bars_back must be an integer 0–5000');for(const k of ['max_lines_count','max_boxes_count','max_labels_count'])if(o[k]!==undefined&&!(Number.isInteger(o[k])&&o[k]>=1&&o[k]<=500))err(node,k+' must be an integer 1–500');if(o.max_polylines_count!==undefined&&!(Number.isInteger(o.max_polylines_count)&&o.max_polylines_count>=1&&o.max_polylines_count<=100))err(node,'max_polylines_count must be an integer 1–100');
    if(o.timeframe)err(node,'Unsupported indicator timeframe argument; use request.security()');
    if(name==='strategy'){o.options={pyramiding:o.pyramiding??0,backtest_fill_limits_assumption:o.backtest_fill_limits_assumption??0,default_qty_type:o.default_qty_type??'fixed',default_qty_value:o.default_qty_value??1,initial_capital:o.initial_capital??1000000,slippage:o.slippage??0,commission_type:o.commission_type??'percent',commission_value:o.commission_value??0,process_orders_on_close:o.process_orders_on_close??false,close_entries_rule:o.close_entries_rule??'FIFO',margin_long:o.margin_long??(v6?100:0),margin_short:o.margin_short??(v6?100:0)};const q=o.options;if(!(q.initial_capital>0)||!(q.default_qty_value>0)||!(q.slippage>=0)||!(q.commission_value>=0)||!(q.pyramiding>=0))err(node,'Invalid strategy() numeric parameter');o.ignored=['calc_on_every_tick','calc_on_order_fills','use_bar_magnifier'].filter(k=>o[k]===true);}
    declaration=o;return value(NaN,'void');
   }
   if(entry.input)return input(name,node,ctx,get,e);
   // Output declarations.
   if(ctx!==globals||ctx.depth)err(node,'Cannot use '+name+'() in a local scope; loops, conditions and functions are unsupported for plots');
   emits=true;if(outputs.length>=200||outputs.filter(o=>!['alertcondition'].includes(o.kind)).length>=64&&e.output!=='alertcondition')err(node,'Output limit of 64 plots exceeded');
   const id=outputs.length,series=e.series.map(n=>({name:n,a:get(n)?.x??null})),meta={};
   for(const p of e.params)if(!e.series.includes(p.name)&&get(p.name))meta[p.name]=get(p.name).x;
   for(const n of ['title','text','char','message'])if(meta[n]?.t!=null&&meta[n].t!=='string'&&meta[n].t!=='na')err(node,n+' must be a string');
   const main=series[0].a;if(['plot','hline','arrow','candle','bar'].includes(e.output)&&main.t!=null&&!numeric(main.t)&&main.t!=='na')err(node,(e.output==='hline'?'hline':'Plot')+' requires numeric values');if(e.output==='alertcondition'&&main.t!=null&&main.t!=='bool'&&(v6||!numeric(main.t)))err(node,'Alert condition must be boolean');
   if(meta.title&&isConst(meta.title)&&String(meta.title.c).length>120||meta.message&&isConst(meta.message)&&String(meta.message.c).length>4096)err(node,e.output==='alertcondition'?'Invalid alert metadata':'Unsupported plot styling');
   if(meta.linewidth&&isConst(meta.linewidth)&&!(meta.linewidth.c>=1))err(node,'Unsupported plot styling: linewidth must be at least 1');
   const out={id,kind:e.output,node,series:series.map(s=>({name:s.name,f:s.a?.f??null,c:s.a?.c})),meta:Object.fromEntries(Object.entries(meta).map(([k,v])=>[k,v.f])),titleConst:meta.title?.c};outputs.push(out);const fs=series.map(s=>s.a?.f??null),n=fs.length,ref={k:e.output==='hline'?'hlineref':'plotref',id};
   return {t:e.output==='plot'?'plot':e.output==='hline'?'hline':'void',f:F=>{const m=F.m;if(!m.main)return ref;const o=m.out[id];if(!o.meta){o.meta={};for(const k in out.meta)o.meta[k]=out.meta[k](F);}for(let j=0;j<n;j++)if(fs[j])o.cols[j][m.i]=fs[j](F);return ref;}};
  }
  function input(name,node,ctx,get,e){
   const val=k=>{const a=get(k);return a?constant(a,node,'Input '+k):undefined;};let type=name==='input'?null:name.slice(6);const d=get('defval');
   const sourceName=n=>{const x=n.type==='id'&&!find(ctx,n.name)?n.name:null;return SOURCES.includes(x)?x:null;};let def;
   if(type==='source'||type===null&&d.x.c===undefined){def=sourceName(d.node);type='source';if(!def){const g=d.x.f;def='custom';inputs.custom=g;}}else{def=constant(d,node,'Input defval');if(type===null)type=typeof def==='number'?(d.x.t==='int'?'int':'float'):typeof def==='boolean'?'bool':d.x.t==='color'?'color':def?.k==='enum'?'enum':'string';}
   const title=val('title'),base=title??currentDecl??'Input',options=get('options')?get('options').x.parts?.map(p=>isConst(p)?p.c:err(node,'Invalid constant input options'))??err(node,'Invalid constant input options'):undefined;
   if(typeof base!=='string'||base.length>240)err(node,'Invalid input title');if(type==='int'&&!Number.isInteger(def)||['float','price','time'].includes(type)&&!finite(def)||type==='bool'&&typeof def!=='boolean'||['string','session','symbol','timeframe','text_area'].includes(type)&&typeof def!=='string')err(node,'Invalid constant input default for '+base);
   const list=type==='enum'?(options??[...enums.get(def.t).fields.values()]):options;if(list&&!list.includes(def))err(node,'Invalid constant input options: the default is not listed');const minval=val('minval'),maxval=val('maxval');if(typeof def==='number'&&(def<(minval??-Infinity)||def>(maxval??Infinity)))err(node,'Invalid constant input default: outside minval/maxval');
   if(inputs.length>=500)err(node,'Input limit of 500 exceeded');let key=base;for(let n=2;inputs.some(i=>i.key===key);n++)key=base+' #'+n;
   const id=inputs.length,custom=inputs.custom;delete inputs.custom;const item={id,key,type,title:title??currentDecl??'',def:type==='enum'?def.title:def,options:list?.map(o=>o?.k==='enum'?o.title:o),min:minval,max:maxval,step:val('step'),group:val('group')??'',inline:val('inline')??'',tooltip:val('tooltip')??'',confirm:val('confirm')===true,line:node.line};item.members=type==='enum'?list:null;inputs.push(item);
   const t={int:'int',float:'float',price:'float',time:'int',bool:'bool',color:'color',source:'float',enum:def?.t}[type]??'string';
   if(type==='source'){const native=Object.fromEntries(SOURCES.map(s=>[s,L.variables.get(s).fn]));return {t,f:F=>{const v=F.m.inputs[id];return v==='custom'?custom(F):native[v](F.m);}};}
   return {t,f:F=>F.m.inputs[id]};
  }
  function request(name,entry,node,ctx){
   const lower=name.endsWith('lower_tf'),ps=entry.params,raw={};let i=0;for(const a of node.args){const n=a.name??ps[i++]?.name;if(!n||!ps.some(p=>p.name===n))err(node,a.name?'Unexpected parameter '+a.name+' for '+name+'()':'Too many arguments for '+name+'()');raw[n]=a.value;}
   for(const n of ['symbol','timeframe','expression'])if(!raw[n])err(node,'Missing required parameter '+n+' for '+name+'()');const sym=expr(raw.symbol,ctx),tf=expr(raw.timeframe,ctx);if(!accepts('string',sym.t)||!accepts('string',tf.t))err(node,name+'() requires string symbol and timeframe values');
   const uses=new Set();trackers.push(uses);let x;try{x=expr(raw.expression,ctx);}finally{trackers.pop();}
   if(raw.currency&&!isNa(expr(raw.currency,ctx).c))err(node,'Unsupported request currency conversion: no conversion feed is connected');
   const opt=k=>raw[k]?expr(raw[k],ctx).f:null,gaps=opt('gaps'),look=opt('lookahead'),ignore=opt('ignore_invalid_symbol'),limit=opt('calc_bars_count'),id=sites.length,site={shared:true,id,node,f:x.f,uses,loc:location(ctx,node),count:x.items?.length??0};sites.push(site);const k=ctx.states++;
   const s=sym.f,q=tf.f,empty=x.t==='tuple'?()=>Array(site.count).fill(lower?null:NaN):()=>lower?L.A(x.t,[]):NaN;
   return {t:lower&&x.t!=='tuple'?(x.t??'float')+'[]':x.t,items:lower&&x.items?x.items.map(t=>(t??'float')+'[]'):x.items,f:F=>{const m=F.m,a=s(F),b=q(F);let st=F.t[k];if(!st||st.a!==a||st.b!==b)st=F.t[k]={a,b,j:-1,sub:null};m.at=node;return sample(F,site,st,{lower,gaps:gaps?.(F)==='gaps_on',ahead:look?.(F)==='lookahead_on',ignore:ignore?.(F)===true,limit:limit?.(F)},empty);}};
  }

  // ---- Statements.
  function block(list,ctx,isBody){
   const records=[];ctx.blocks.push(records);let last=null;
   try{for(const n of list){const uses=new Set(),defines=new Set();trackers.push(uses);definers.push(defines);let r;try{r=statement(n,ctx);}finally{trackers.pop();definers.pop();}last=r;records.push({f:r.f,uses,defines,signal:r.signal===true,node:n});}}finally{ctx.blocks.pop();}
   const fs=records.map(r=>r.f),n=fs.length,signal=records.some(r=>r.signal);let f;
   if(n===1)f=fs[0];else if(n===2&&!signal){const [a,b]=fs;f=F=>{a(F);return b(F);};}else if(!signal)f=F=>{let v;for(let i=0;i<n;i++)v=fs[i](F);return v;};else f=F=>{let v;for(let i=0;i<n;i++){v=fs[i](F);if(F.x)return v;}return v;};
   return {f,t:last?.t??null,items:last?.items,signal,records};
  }
  const commitAndSet=(v,g)=>{const k=v.slot;return v.hist?F=>{const x=g(F);commit(F,k,F.m.i);return F.s[k]=x;}:F=>F.s[k]=g(F);};
  function statement(n,ctx){
   switch(n.type){
    case 'expr':{const r=expr(n.value,ctx);return {f:r.f,t:r.t,items:r.items,signal:r.signal};}
    case 'break':case 'continue':{if(!ctx.loops)err(n,n.type+' is only allowed inside a loop');const c=n.type==='break'?1:2;return {f:F=>{F.x=c;return NaN;},t:null,signal:true};}
    case 'decl':{
     const declared=n.declared?known(n.declared,n):null;const outer=currentDecl;currentDecl=n.name;let x;try{x=expr(n.value,ctx);}finally{currentDecl=outer;}
     if(x.t==='void')err(n,'Cannot assign a void expression to '+n.name);if(x.t==='tuple')err(n,'Tuple values must be destructured');if(declared&&!fits(declared,x.t))err(n,'Cannot assign '+x.t+' to '+declared+' variable '+n.name);
     const v=declare(ctx,n.name,declared??(x.t==='na'?null:x.t),n.mode,n);v.items=x.items;define(v);const k=v.slot,g=x.f;
     if(!n.mode&&isConst(x)&&!assigned.has(n.name)&&!v.hist){v.konst=x.c;return {f:()=>x.c,t:v.type};}
     if(n.mode){const hist=v.hist;return {t:v.type,f:F=>{if(F.s[k]===undefined){const y=g(F);F.s[k]=y===undefined?NaN:y;}if(hist)commit(F,k,F.m.i);return F.s[k];}};}
     return {f:commitAndSet(v,g),t:v.type,items:x.items};}
    case 'tupledecl':{const x=expr(n.value,ctx);if(x.t!=null&&x.t!=='tuple'&&x.t!=='na')err(n,'Expected a tuple value');if(x.items&&x.items.length!==n.names.length)err(n,'Tuple arity mismatch: expected '+n.names.length+' values but received '+x.items.length);const vs=n.names.map((name,j)=>name==='_'?null:declare(ctx,name,x.items?.[j]==='na'?null:x.items?.[j]??null,null,n)),g=x.f,c=vs.length;for(const v of vs)if(v)define(v);
     return {t:'void',f:F=>{const t=g(F),ok=Array.isArray(t);if(ok&&t.length!==c){F.m.at=n;throw Error('Tuple arity mismatch');}for(let j=0;j<c;j++){const v=vs[j];if(!v)continue;if(v.hist)commit(F,v.slot,F.m.i);F.s[v.slot]=ok?t[j]:NaN;}return NaN;}};}
    case 'assign':{
     const x=expr(n.value,ctx);if(x.t==='void'||x.t==='tuple')err(n,'Cannot assign a '+x.t+' expression');
     if(n.target.type==='id'){const v=find(ctx,n.target.name);if(!v)err(n,'Unknown or unsupported variable '+n.target.name);if(v.global&&ctx!==globals)err(n,'Cannot modify global variable '+v.name+' inside a function');if(v.param!==undefined)err(n,'Cannot modify function parameter '+v.name);if(v.loop)err(n,'Cannot modify loop variable '+v.name);if(!fits(v.type,x.t))err(n,'Cannot assign '+x.t+' to '+v.type+' variable '+v.name);if(v.type==null&&x.t!=='na')v.type=x.t;else if(v.type==='int'&&x.t==='float')v.type='float';use(v);define(v);const k=v.slot,g=x.f;return {t:v.type,f:F=>F.s[k]=g(F)};}
     const o=expr(n.target.object,ctx),name=n.target.name,d=types.get(o.t);if(o.t!=null&&!d&&o.t!=='chart.point')err(n,'Type '+o.t+' has no assignable field '+name);if(d){const f=d.fields.get(name);if(!f)err(n,'Unknown object field '+name);if(!fits(f.type,x.t))err(n,'Object field type mismatch: '+name+' expects '+f.type+' but received '+x.t);}const a=o.f,g=x.f,point=o.t==='chart.point';if(n.target.object.type==='id'){const v=find(ctx,n.target.object.name);if(v)define(v);}
     return {t:x.t,f:F=>{const y=g(F),p=a(F);if(isNa(p)){F.m.at=n;throw Error('Cannot modify field '+name+' of an na object');}return (point?p:p.f)[name]=y;}};}
    case 'fn':{if(ctx!==globals||ctx.depth)err(n,'Functions must be declared in the global scope');if(L.functions.has(n.name)&&!n.method||n.name==='na')err(n,'Invalid function name '+n.name+': it is a built-in');for(const p of n.params)if(p.type)known(p.type,n);const d={id:n.name+':'+n.line,name:n.name,params:n.params,method:n.method,node:n};const l=functionDefs.get(n.name);if(l)l.push(d);else functionDefs.set(n.name,[d]);return {f:()=>NaN,t:'void'};}
    case 'typedef':{if(ctx!==globals||ctx.depth)err(n,'Types must be declared in the global scope');if(types.has(n.name)||PRIMITIVES.has(n.name)||HANDLES.has(n.name))err(n,'Duplicate type '+n.name);const d={shared:true,name:n.name,fields:new Map()};types.set(n.name,d);for(const f of n.fields){known(f.type,f);const x=f.def?expr(f.def,ctx):value(NaN,'na');if(!fits(f.type,x.t))err(f,'Object field type mismatch: '+f.name+' expects '+f.type+' but received '+x.t);d.fields.set(f.name,{name:f.name,type:f.type,def:x});}return {f:()=>NaN,t:'void'};}
    case 'enumdef':{if(enums.has(n.name)||types.has(n.name))err(n,'Duplicate type '+n.name);const e={name:n.name,fields:new Map()};for(const f of n.fields)e.fields.set(f.name,{shared:true,k:'enum',t:n.name,name:f.name,title:f.title});enums.set(n.name,e);return {f:()=>NaN,t:'void'};}
   }
   err(n,'Unsupported statement');
  }
  function structure(n,ctx){
   if(n.type==='if'){const c=boolean(expr(n.test,ctx),n.test).f,a=scoped(ctx,()=>block(n.body,ctx)),b=n.other?scoped(ctx,()=>block(n.other,ctx)):null,x=a.f,y=b?.f,t=b?join(a.t,b.t):a.t,none=t==='tuple'?undefined:t==='bool'&&v6?false:NaN;return {t:t??(b?null:a.t),items:a.items??b?.items,signal:a.signal||b?.signal,f:y?F=>{const v=c(F);return v&&v===v?x(F):y(F);}:F=>{const v=c(F);return v&&v===v?x(F):none;}};}
   if(n.type==='switch'){const s=n.subject?expr(n.subject,ctx):null,tests=n.cases.map(c=>{if(!c.test)return null;const t=expr(c.test,ctx);if(s){if(s.t!=null&&t.t!=null&&t.t!=='const'&&s.t!=='const'&&join(s.t,t.t)==null)err(c,'Switch case type '+t.t+' does not match '+s.t);}else boolean(t,c.test);return t.f;}),bodies=n.cases.map(c=>scoped(ctx,()=>block(c.body,ctx)));let t=bodies[0].t;for(const b of bodies.slice(1))t=join(t,b.t);const fs=bodies.map(b=>b.f),k=fs.length,g=s?.f;return {t,items:bodies.find(b=>b.items)?.items,signal:bodies.some(b=>b.signal),f:g?F=>{const v=g(F);for(let i=0;i<k;i++){const q=tests[i];if(q===null||v===q(F))return fs[i](F);}return NaN;}:F=>{for(let i=0;i<k;i++){const q=tests[i];if(q===null)return fs[i](F);const v=q(F);if(v&&v===v)return fs[i](F);}return NaN;}};}
   return scoped(ctx,()=>{
    if(n.type==='while'){const c=boolean(expr(n.test,ctx),n.test).f;ctx.loops++;let b;try{b=block(n.body,ctx);}finally{ctx.loops--;}const x=b.f;return {t:b.t,items:b.items,f:F=>{let v=NaN;const q=F.m.budget;for(;;){const t=c(F);if(!(t&&t===t))break;if(++q.ops>q.next){F.m.at=n;budget(q);}v=x(F);if(F.x){const s=F.x;F.x=0;if(s===1)break;}}return v;}};}
    if(n.type==='for'){const a=expr(n.from,ctx).f,z=expr(n.to,ctx).f,by=n.by?expr(n.by,ctx).f:null,v=declare(ctx,n.name,'int',null,n);v.loop=true;const k=v.slot;ctx.loops++;let b;try{b=block(n.body,ctx);}finally{ctx.loops--;}const x=b.f;
     return {t:b.t,items:b.items,f:F=>{let i=a(F),end=z(F),r=NaN;const step=by?Math.abs(by(F)):1;if(isNa(i)||isNa(end))return r;if(!(step>0)){F.m.at=n;throw Error('Loop step must be greater than zero');}const up=end>=i,q=F.m.budget;while(up?i<=end:i>=end){if(++q.ops>q.next){F.m.at=n;budget(q);}if(v.hist)commit(F,k,F.m.i);F.s[k]=i;r=x(F);if(F.x){const s=F.x;F.x=0;if(s===1)break;}i+=up?step:-step;if(v6)end=z(F);}return r;}};}
    const l=expr(n.list,ctx),isMap=l.t?.startsWith('map<'),isMatrix=l.t?.startsWith('matrix<');if(l.t!=null&&!isMap&&!isMatrix&&!l.t.endsWith('[]'))err(n,'for…in requires an array, matrix or map');if(isMap&&!n.index)err(n,'Map loops require [key, value]');const g=l.f,iv=n.index&&n.index!=='_'?declare(ctx,n.index,isMap?inner(l.t)[0]:'int',null,n):null,v=n.name==='_'?null:declare(ctx,n.name,isMap?inner(l.t)[1]:isMatrix?inner(l.t)[0]+'[]':elem(l.t),null,n);if(iv)iv.loop=true;if(v)v.loop=true;const a=iv?.slot,k=v?.slot;ctx.loops++;let b;try{b=block(n.body,ctx);}finally{ctx.loops--;}const x=b.f;
    return {t:b.t,items:b.items,f:F=>{const c=g(F),q=F.m.budget;let r=NaN;if(isNa(c)){F.m.at=n;throw Error('Cannot loop over an na collection');}const keys=c.k==='map'?[...c.m.keys()]:null;for(let i=0;i<(keys?keys.length:c.k==='matrix'?c.r:c.a.length);i++){if(++q.ops>q.next){F.m.at=n;budget(q);}if(iv)F.s[a]=keys?keys[i]:i;if(v)F.s[k]=keys?c.m.get(keys[i]):c.k==='matrix'?L.A(c.t,c.a[i].slice()):c.a[i];r=x(F);if(F.x){const s=F.x;F.x=0;if(s===1)break;}}return r;}};
   });
  }
  const body=block(tree.body,globals);
  // Unused functions are still checked so the editor reports their errors.
  for(const list of functionDefs.values())for(const d of list)if(![...instances.values()].some(i=>i.def===d))instance(d,d.params.map(p=>p.type??null),[],d.node);
  if(!declaration)throw Error('Line 1: Expected an indicator() or strategy() declaration');if(!emits&&declaration.kind==='indicator')throw Error('Line 1: Expected at least one plot, drawing, table or alert output');
  return {shared:true,version:tree.version,declaration,inputs:inputs.map(({members,...x})=>x),members:inputs.map(i=>i.members),outputs,statements:body.records,run:body.f,globals,varip,types,lines:tree.lineCount,functions:functionDefs.size,hasRequests:sites.length>0};
 }

 // ======================== Execution ========================
 const commit=(F,k,i)=>{let H=F.h[k];if(!H)H=F.h[k]=new Buf();if(H.b!==i){if(H.b>=0)H.v[H.n++]=F.s[k];H.b=i;}};
 function frame(m,parent,ctx,site){if(++m.budget.frames>MAX_FRAMES)throw Error('Function call-site limit exceeded');return new Frame(m,parent?.g,parent,ctx,site);}
 class Frame{constructor(m,g,p,ctx,site){this.m=m;this.g=g??this;this.p=p;this.ctx=ctx;this.site=site;this.s=[];this.h=[];this.c=[];this.t=[];this.x=0;}}
 function budget(b){if(b.ops>MAX_OPS)throw Error('Execution limit exceeded: too many loop iterations or function calls');if(b.ops>=b.next){b.next=b.ops+20000;if(Date.now()>b.deadline)throw Error('Execution time limit of '+Math.round(b.limit/1000)+' seconds exceeded');}}
 // Structural clone with identity preservation; shared compile-time records and child machines are never copied.
 function copy(root){const seen=new Map();return (function go(v){
   if(typeof v!=='object'||v===null||v.shared===true)return v;const old=seen.get(v);if(old)return old;let o;
   if(Array.isArray(v)){o=new Array(v.length);seen.set(v,o);for(let i=0;i<v.length;i++){const x=v[i];o[i]=typeof x==='object'&&x!==null?go(x):x;}return o;}
   if(v instanceof Buf){o=new Buf();o.v=v.v;o.n=v.n;o.b=v.b;seen.set(v,o);return o;}
   if(v instanceof Map){o=new Map();seen.set(v,o);for(const [k,x] of v)o.set(typeof k==='object'?go(k):k,typeof x==='object'?go(x):x);return o;}
   if(v instanceof Frame){o=Object.create(Frame.prototype);seen.set(v,o);o.m=v.m;o.ctx=v.ctx;o.site=v.site;o.x=0;o.g=go(v.g);o.p=v.p?go(v.p):v.p;o.s=go(v.s);o.h=go(v.h);o.t=go(v.t);o.c=go(v.c);return o;}
   if(v instanceof PineObject){o=new PineObject(v.def,null);seen.set(v,o);o.f=go(v.f);return o;}
   o={};seen.set(v,o);for(const k in v){const x=v[k];o[k]=typeof x==='object'&&x!==null?go(x):x;}return o;
  })(root);}
 // Append-only closed trades are excluded from deep copies.
 const snapshot=st=>{const closed=st.br?.closed;if(closed)closed.shared=true;return copy(st);};
 function keepVarip(from,to){if(!from||!to)return;for(const k of to.ctx?.varips??[])if(from.s[k]!==undefined)to.s[k]=from.s[k];for(let i=0;i<to.c.length;i++)if(to.c[i]&&from.c[i])keepVarip(from.c[i],to.c[i]);}
 const limitsOf=d=>({line:d.max_lines_count??50,box:d.max_boxes_count??50,label:d.max_labels_count??50,polyline:d.max_polylines_count??50,linefill:d.max_lines_count??50});

 class Machine{
  constructor(root,program,info,tf,main){this.shared=true;this.root=root??this;this.program=program;this.info=info;this.tf=tf;this.main=main;this.lib=L;this.limits=limitsOf(program.declaration);this.T=[];this.O=[];this.H=[];this.L=[];this.C=[];this.V=[];this.E=[];this.n=0;this.i=0;this.done=0;this.st=null;this.snap=null;this.live=false;this.closing=false;this.repeat=false;this.lastLive=-1;this.version=-1;this.at=null;this.from=0;}
  get now(){return this.root.clock;}
  warn(x){this.root.warnings.add(x);}
  log(level,message){if(!this.main)return;const l=this.root.logs;l.push({level,message,index:this.i,time:this.T[this.i]});if(l.length>500)l.splice(0,l.length-500);}
  event(type,title,message,freq){if(!this.main)return;const e=this.root.events;e.push({index:this.i,time:this.T[this.i]/1000,type,title,message,freq,confirmed:this.i<this.n-1||!this.live});if(e.length>1000)e.splice(0,e.length-1000);}
  fresh(){this.st={g:null,draw:{line:new Map(),box:new Map(),label:new Map(),polyline:new Map(),linefill:new Map(),table:new Map()},ids:0,br:this.main&&this.so?BROKER.create(this.so):null,chain:[]};this.st.g=frame(this,null,this.program.globals,null);this.snap=null;this.done=0;this.lastLive=-1;}
  load(rows,i){const r=rows[i],t=r.time*1000;this.T[i]=t;this.O[i]=r.open;this.H[i]=r.high;this.L[i]=r.low;this.C[i]=r.close;this.V[i]=finite(r.volume)?r.volume:NaN;this.E[i]=L.bounds(this.tf,t)[1];}
  same(rows,k){for(let i=0;i<k;i++){const r=rows[i];if(r.time*1000!==this.T[i]||r.close!==this.C[i]||r.high!==this.H[i]||r.low!==this.L[i]||r.open!==this.O[i]||!Object.is(finite(r.volume)?r.volume:NaN,this.V[i]))return false;}return true;}
  update(rows,live){
   const n=rows.length;let reset=false;if(!this.st||n<this.done+1&&n!==this.done||!this.main&&!this.same(rows,Math.min(this.done,n))||n<this.n){reset=true;this.fresh();this.T.length=0;}
   const start=this.done;for(const a of ['T','O','H','L','C','V','E'])this[a].length=Math.min(this[a].length,start);for(let i=start;i<n;i++)this.load(rows,i);
   this.n=n;this.live=live;this.from=start;if(!n)return reset;
   const previous=this.st;if(this.snap){this.st=copy(this.snap);if(this.program.varip&&this.lastLive===start)keepVarip(previous.g,this.st.g);}
   for(let i=start;i<n-1;i++){this.closing=i===this.lastLive;this.repeat=this.closing;this.step(i);this.done=i+1;}
   this.closing=false;if(this.done!==start||!this.snap)this.snap=snapshot(this.st);this.repeat=this.lastLive===n-1;this.step(n-1);this.lastLive=n-1;return reset;
  }
  step(i){this.i=i;this.exec(this.st.g,i);}
 }
 // ---- Requested contexts: a child machine evaluates only the program slice the expression depends on.
 const intersects=(a,b)=>{for(const x of a)if(b.has(x))return true;return false;};
 function slice(loc,need){const candidates=[];loc.blocks.forEach(({list,at},level)=>{list.forEach((r,i)=>{if(i<at)candidates.push({r,pre:true,level,i});else if(i>at&&level===0)candidates.push({r,pre:false,level,i});});});const chosen=new Set();for(let changed=true;changed;){changed=false;for(const c of candidates)if(!chosen.has(c)&&intersects(c.r.defines,need)){chosen.add(c);for(const v of c.r.uses)need.add(v);changed=true;}}return {pre:candidates.filter(c=>chosen.has(c)&&c.pre).map(c=>c.r.f),post:candidates.filter(c=>chosen.has(c)&&!c.pre).map(c=>c.r.f)};}
 function plan(F,site){
  const frames=[];for(let f=F;f;f=f.p)frames.unshift(f);const levels=[];let need=new Set(site.uses),loc=site.loc,shared=new Set([...site.uses].filter(v=>v.global));
  for(let l=frames.length-1;l>=0;l--){if(l===0)for(const v of shared)need.add(v);const s=slice(loc,need);for(const v of need){if(v.loop&&!v.global)err(site.node,'Unsupported request expression: it depends on loop variable '+v.name);if(v.global)shared.add(v);}const call=frames[l].site,params=[];if(call){const up=new Set();call.inst.params.forEach((p,j)=>{if(need.has(p)){if(call.args[j]){params.push([p,call.args[j].f,true]);for(const v of call.args[j].uses)up.add(v);}else params.push([p,call.inst.defaults[j].f,false]);}});need=up;loc=call.loc;}levels.unshift({...s,params,ctx:frames[l].ctx,site:call});}
  return levels;
 }
 function child(m,F,site,dataset){
  const M=new Machine(m.root,m.program,dataset.info,dataset.tf,false),levels=plan(F,site),value=site.f,top=levels.length-1;M.inputs=m.inputs;M.out=[];M.values=[];M.key=dataset.key;M.depth=(m.depth??0)+1;if(M.depth>8)throw Error('Nested request limit exceeded');
  M.exec=(R,i)=>{const chain=M.st.chain;chain[0]=R;for(let l=0;l<=top;l++){const v=levels[l];if(l){let N=chain[l];if(!N)N=chain[l]=frame(M,chain[l-1],v.ctx,v.site);for(const [p,f,own] of v.params){const x=f(own?chain[l-1]:N);if(p.hist)commit(N,p.slot,i);N.s[p.slot]=x;}}const G=chain[l];for(const f of v.pre){f(G);G.x=0;}}M.values[i]=value(chain[top]);for(const f of levels[0].post)f(R);};
  return M;
 }
 function sample(F,site,st,o,empty){
  const m=F.m,root=m.root;if(!st.sub||st.sub.epoch!==root.epoch){const dataset=root.dataset(m,st.a,st.b,o);if(!dataset)return empty();const key=m.uid+'/'+pathOf(F)+'/'+site.id+'|'+dataset.key;let sub=root.children.get(key);if(!sub){sub=child(m,F,site,dataset);sub.epoch=root.epoch;sub.uid=key;root.children.set(key,sub);}st.sub=sub;st.j=-1;}
  const M=st.sub;if(M.version!==root.version){const d=root.dataset(m,st.a,st.b,o);if(!d)return empty();const rows=o.limit>0?d.rows.slice(-o.limit):d.rows,at=m.at,first=M.st===null;// Child machines survive ticks. Charge this call (including nested requests) to
  // the current root calculation, never to the deadline of the creating tick.
  M.budget=root.budget;M.version=root.version;const reset=M.update(rows,m.live&&d.live);m.at=at;if(reset&&!first&&root.done>0)throw root.restart;if(reset)st.j=-1;}
  const i=m.i,end=m.E[i],start=m.T[i],open=m.live&&i===m.n-1&&!m.closing,n=M.n;
  if(o.lower){let a=0,b=n;while(a<b){const k=a+b>>1;if(M.T[k]<start)a=k+1;else b=k;}const list=[];for(;a<n&&M.T[a]<end;a++)list.push(M.values[a]);if(!site.count)return L.A(null,list);return Array.from({length:site.count},(_,q)=>L.A(null,list.map(v=>Array.isArray(v)?v[q]:NaN)));}
  let j=st.j>=n?-1:st.j;const before=j;if(o.ahead)while(j+1<n&&M.T[j+1]<=start)j++;else if(open)while(j+1<n&&M.T[j+1]<end)j++;else while(j+1<n&&M.E[j+1]<=end)j++;
  st.j=j;if(j<0||o.gaps&&j===before&&!open)return empty();const v=M.values[j];return v===undefined?empty():v;
 }
 const pathOf=F=>{let s='';for(let f=F;f.p;f=f.p)s=f.p.c.indexOf(f)+(f.p.c.indexOf(f)<0?'c'+f.p.m.st.chain.indexOf(f):'')+'.'+s;return s;};
 const cleanSymbol=s=>String(s).replace(/^.*:/,'').replace(/\//g,'').toUpperCase();
 const inferred=bars=>{let d=Infinity;for(let i=Math.max(1,bars.length-500);i<bars.length;i++){const x=bars[i].time-bars[i-1].time;if(x>0&&x<d)d=x;}if(!finite(d))d=60;return d>=2419200?'M':d>=604800?'W':d>=86400?Math.round(d/86400)+'D':d>=60?String(Math.max(1,Math.round(d/60))):Math.max(1,Math.round(d))+'S';};
 const tickOf=bars=>{let d=0;for(const b of bars.slice(-200))for(const v of [b.open,b.high,b.low,b.close]){const s=String(v),k=s.includes('.')&&!s.includes('e')?s.split('.')[1].length:0;if(k>d)d=k;}return 10**-Math.min(d,8);};

 function settle(program,overrides){
  return program.inputs.map((q,k)=>{const at={line:q.line,col:1},has=Object.hasOwn(overrides,q.key);if(!has){const d=q.type==='enum'?program.members[k].find(e=>e.title===q.def):q.def;return d;}
   const v=overrides[q.key];if(q.type==='source'){if(!SOURCES.includes(v)&&v!=='custom')err(at,'Invalid source override');return v;}if(q.type==='enum'){const e=program.members[k].find(e=>e.title===v||e.name===v);if(!e)err(at,'Invalid input override for '+q.title);return e;}
   const ok=q.type==='int'||q.type==='time'?Number.isInteger(v):q.type==='float'||q.type==='price'?finite(v):q.type==='bool'?typeof v==='boolean':q.type==='timeframe'?typeof v==='string'&&/^(?:|[1-9]\d{0,3}|(?:[1-9]\d{0,2})?[SDWM])$/.test(v):q.type==='color'?typeof v==='string'&&/^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v):typeof v==='string'&&v.length<=8192;
   if(!ok||q.options&&!q.options.includes(v)||typeof v==='number'&&(v<(q.min??-Infinity)||v>(q.max??Infinity)))err(at,'Invalid input override for '+(q.title||'input'));return q.type==='color'?v.toLowerCase():v;});
 }
 // A session keeps confirmed state between ticks; only the open candle and newly closed candles are recalculated.
 function start(program,options={}){
  const m=new Machine(null,program,null,null,true),limit=options.timeLimit??20000;m.inputs=settle(program,options.overrides??{});m.so=program.declaration.options??null;m.warnings=new Set((program.declaration.ignored??[]).map(k=>k+' is not emulated; the strategy is evaluated once per confirmed bar.'));m.logs=[];m.events=[];m.children=new Map();m.epoch=0;m.version=0;m.uid='';m.restart=Error('restart');m.missing=[];m.curve=[];
  let anchor=null,config=options,rows=[];const schedule=()=>config.tradingSchedule;
  const blank=()=>{m.out=program.outputs.map(o=>({meta:null,cols:o.series.map(()=>[])}));m.curve=[];m.events=[];m.logs=[];};
  m.exec=(R,i)=>{
   for(const l of [m.events,m.logs])while(l.length&&l.at(-1).index>=i)l.pop();const b=m.st.br,trading=b&&i<m.n-1;m.lastOrderBar=m.n-1;if(trading)BROKER.process(m,b,m.so);program.run(R);R.x=0;
   if(m.missing.length){const e=Error('Authorized symbol history unavailable: '+m.missing.map(x=>x.symbol+' '+x.timeframe).join(', '));e.needSeries=m.missing.slice();throw e;}
   if(trading)m.curve[i]=BROKER.afterScript(m,b,m.so);
  };
  m.dataset=(from,symbol,timeframe,o)=>{
   if(isNa(symbol)||isNa(timeframe))throw Error('request.security() received an na symbol or timeframe');
   // Heikin Ashi candles are calculated from the same provider candles.
   if(symbol.startsWith('HEIKINASHI:')){const inner=symbol.slice(11),d0=m.dataset(from,inner,timeframe,o),name='HA:'+inner+':'+timeframe+':'+from.tf.id;if(!d0)return null;if(m.cache.has(name))return m.cache.get(name);let p=null;const d={...d0,key:'HA:'+d0.key,rows:d0.rows.map(r=>{const close=(r.open+r.high+r.low+r.close)/4,open=p?(p.open+p.close)/2:(r.open+r.close)/2;return p={...r,open,close,high:Math.max(r.high,open,close),low:Math.min(r.low,open,close)};})};m.cache.set(name,d);return d;}
   const sym=symbol===''?cleanSymbol(from.info.ticker):cleanSymbol(symbol),tf=timeframe===''?from.tf:L.timeframe(timeframe),same=sym===cleanSymbol(m.info.ticker),key=sym+':'+tf.id;
   let d=m.cache.get(key);if(d!==undefined)return d;const info=same?m.info:describe({ticker:sym,...config.symbols?.[sym]});
   if(same&&tf.id===m.tf.id)d={key,tf,info,rows,live:true};
   else{const s=config.securitySeries,native=s?.get(key),loose=native?null:s?.get(sym),source=native??loose;
    if(source&&!source.unavailable){const base=source.base??L.timeframe(inferred(source.rows)).sec;d={key,tf,info,rows:base===tf.sec||native&&!source.base||'WM'.includes(tf.u)&&base>=tf.sec*0.9?source.rows:aggregate(source.rows,base,tf,source.tradingSchedule),live:true};if(!source.rows.length)d=null;}
    else if(same&&tf.sec>m.tf.sec&&(!config.resolve||source?.unavailable))d={key,tf,info,rows:aggregate(rows,m.tf.sec,tf,schedule()),live:true};
    else if(source?.unavailable||o.ignore){m.warnings.add('No authorized candle history is available for '+sym+' '+tf.id+'; the request returns na.');d=null;}
    else{if(!config.resolve)throw Error('Authorized symbol history unavailable: '+sym+' '+tf.id);if(!m.missing.some(x=>x.symbol===sym&&x.timeframe===tf.id))m.missing.push({symbol:sym,timeframe:tf.id});if(m.missing.length+(s?.size??0)>MAX_SERIES)throw Error('Requested series limit of '+MAX_SERIES+' exceeded');return null;}}
   m.cache.set(key,d);return d;
  };
  // Only the chart prefix has passed Machine.same. Never reuse this cache for
  // separately supplied history. A schedule change or revision invalidates it.
  const aggregates=new Map();
  function aggregate(r,base,tf,plan){
   if(!r.length)return [];
   const charge=()=>{const b=m.budget;if(++b.ops>b.next)budget(b);};
   const bounds=t=>L.bounds(tf,t*1000).map(x=>x/1000);
   if(r!==rows||!m.live)return aggregateConfirmedCandles(r,base,bounds,plan,charge,m.live);
   const last=r.at(-1),key=tf.id,old=aggregates.get(key);
   if(old&&old.base===base&&old.length===r.length&&old.time===last.time&&old.schedule===scheduleKey){
    // The set of trading slots and its completeness cannot change on a price tick.
    if(!old.tail)return old.bars;
    const bars=old.bars.slice(),p=old.prefix;
    bars[bars.length-1]={...old.tail,open:p?p.open:last.open,high:p?Math.max(p.high,last.high):last.high,low:p?Math.min(p.low,last.low):last.low,close:last.close};
    return bars;
   }
   const bars=aggregateConfirmedCandles(r,base,bounds,plan,charge,true);
   const start=bounds(last.time)[0],tail=bars.at(-1)?.time===start?bars.at(-1):null;
   let prefix=null;
   if(tail)for(let j=r.length-2;j>=0&&r[j].time>=start;j--){
    charge();const b=r[j];prefix??={high:b.high,low:b.low};
    prefix.open=b.open;prefix.high=Math.max(prefix.high,b.high);prefix.low=Math.min(prefix.low,b.low);
   }
   if(aggregates.size<MAX_SERIES||old)aggregates.set(key,{bars,tail,prefix,length:r.length,time:last.time,schedule:scheduleKey,base});
   return bars;
  }
  let scheduleKey;
  const describe=s=>{const ticker=s.ticker??'UNKNOWN',prefix=s.prefix??'BIQUOTE',tick=s.mintick??tickOf(rows);return {prefix,root:ticker,tickerid:prefix+':'+ticker,main_tickerid:prefix+':'+ticker,description:ticker,type:'forex',session:'regular',timezone:'Etc/UTC',currency:/^[A-Z]{6}$/.test(ticker)?ticker.slice(3):'USD',basecurrency:/^[A-Z]{6}$/.test(ticker)?ticker.slice(0,3):'',pointvalue:1,pricescale:Math.round(1/tick),minmove:1,volumetype:'tick',...s,ticker,mintick:tick};};
  function attempt(live){m.budget.frames=0;if(m.st===null||m.needsReset){m.needsReset=false;m.st=null;m.epoch++;m.children.clear();aggregates.clear();blank();}m.update(rows,live);}
  return {
   program,
   update(bars,next={}){
    config={...config,...next};const live=config.live===true;if(!Array.isArray(bars))throw Error('Pine execution requires candle rows');
    let at=0;if(anchor!==null){at=bars.findIndex(b=>b.time===anchor);if(at<0||bars.length-at>MAX_BARS+1000)at=-1;}if(anchor===null||at<0){at=Math.max(0,bars.length-MAX_BARS);anchor=bars[at]?.time??null;m.needsReset=true;}
    rows=bars.slice(at);const prior=m.n,oldTf=m.tf;m.tf=L.timeframe(config.timeframe??m.tf?.id??inferred(rows));if(oldTf&&oldTf.id!==m.tf.id||m.info&&next.symbol?.ticker&&next.symbol.ticker!==m.info.ticker)m.needsReset=true;if(!m.info||next.symbol)m.info=describe(config.symbol??{});m.clock=config.now??Date.now();m.view=config.view;m.cache=new Map();m.missing=[];m.version++;m.live=live;
    const b=m.budget={ops:0,next:20000,frames:0,cells:0,limit,deadline:Date.now()+limit};L.meter(n=>{if((b.cells+=n)>MAX_CELLS)throw Error('Memory limit exceeded: scripts may allocate at most 30,000,000 collection elements per calculation');b.ops+=n>>3;});
    const currentSchedule=JSON.stringify(schedule()?.closedIntervals??[]);
    if(scheduleKey!==currentSchedule){scheduleKey=currentSchedule;m.needsReset=true;}
    if(m.st&&!m.needsReset&&(rows.length<m.done+1||!m.same(rows,m.done)))m.needsReset=true;
    try{try{attempt(live);}catch(e){if(e!==m.restart)throw e;m.needsReset=true;m.version++;attempt(live);}}
    catch(e){m.needsReset=true;if(e.line||/^Line \d+/.test(e.message)||!m.at)throw e;const x=located(m.at,e.message);x.needSeries=e.needSeries;throw x;}
    return {from:m.from,offset:at,reset:m.from===0||prior===0};
   },
   result(from=0){return collect(m,program,config,from);},
   get machine(){return m;}
  };
 }
 const expand=(text,m,i,program)=>String(text??'').replace(/\{\{\s*([\w ."()]+?)\s*\}\}/g,(all,k)=>{const r={open:m.O,high:m.H,low:m.L,close:m.C,volume:m.V}[k];if(r)return L.text(r[i]);if(k==='ticker')return m.info.ticker;if(k==='exchange')return m.info.prefix;if(k==='interval')return m.tf.id;if(k==='time')return new Date(m.T[i]).toISOString();if(k==='timenow')return new Date(m.clock).toISOString();const plots=program.outputs.filter(o=>o.kind!=='alertcondition'&&o.kind!=='fill'),p=/^plot_(\d+)$/.exec(k)?plots[+k.slice(5)]:/^plot\("(.*)"\)$/.exec(k)?plots.find(o=>o.titleConst===/^plot\("(.*)"\)$/.exec(k)[1]):null;return p?L.text(m.out[p.id].cols[0][i]):all;});
 function collect(m,program,config,from=0){
  const d=program.declaration,n=m.n,title=d.title,style=config,plots=[],shapes=[],candles=[],fills=[],backgrounds=[],barColors=[],alerts=[],T=m.T;
  const isColor=v=>typeof v==='string'&&/^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v);
  for(const o of program.outputs){
   const c=m.out[o.id].cols,q=m.out[o.id].meta??{},name=q.title==null||isNa(q.title)||q.title===''?null:q.title,common={id:o.id,display:q.display??31,offset:q.offset??0,showLast:isNa(q.show_last)?null:q.show_last,forceOverlay:q.force_overlay===true};
   if(o.kind==='plot'||o.kind==='hline'){
    const color=o.series[1],dynamic=o.kind==='plot'&&!style.lineColor&&color?.f&&color.c===undefined,width=style.lineWidth??q.linewidth??(o.kind==='hline'?1:1);let base=style.lineColor??(o.kind==='hline'?(q.color===undefined?'#787b86':q.color):color?.c??'#2962ff');if(isNa(base))base='#00000000';if(!isColor(base)||!(width>=1&&width<=50))err(o.node,'Unsupported plot styling');
    const points=[],constantPrice=o.kind==='hline'?c[0][0]:null;if(o.kind==='hline')for(let i=0;i<n;i++)if(c[0][i]!==constantPrice||!finite(constantPrice))err(o.node,'hline requires a constant price');
    let lastColor=null;for(let i=from;i<n;i++){const v=c[0][i],k=dynamic?c[1][i]:null;if(dynamic&&isColor(k))lastColor=k;if(finite(v)&&!(dynamic&&isNa(k)))points.push(dynamic?{time:T[i]/1000,value:v,color:k}:{time:T[i]/1000,value:v});else points.push({time:T[i]/1000});}
    plots.push({title:name??title,color:dynamic?lastColor??'#2962ff':base,width,points,kind:o.kind,style:q.style??(o.kind==='hline'?'solid':'line'),lineStyle:(o.kind==='hline'?q.linestyle??'dashed':q.linestyle??'solid'),trackPrice:q.trackprice===true,histogramBase:q.histbase??0,join:q.join===true,...common});continue;
   }
   if(o.kind==='shape'||o.kind==='char'||o.kind==='arrow'){const marks=[];for(let i=from;i<n;i++){const v=c[0][i];if(v===undefined||isNa(v)||v===false||o.kind!=='arrow'&&v===0&&q.location!=='absolute')continue;if(o.kind==='arrow'){if(v)marks.push({index:i,time:T[i]/1000,value:v,color:v>0?c[1][i]??'#089981':c[2][i]??'#f23645'});continue;}const color=o.series[1].f?c[1][i]:'#2962ff';marks.push({index:i,time:T[i]/1000,value:typeof v==='number'?v:null,color:isNa(color)?null:color,textColor:o.series[2].f?(isNa(c[2][i])?null:c[2][i]):'#d1d4dc'});}shapes.push({kind:o.kind,title:name??title,style:o.kind==='arrow'?'arrow':q.style??(o.kind==='char'?'char':'xcross'),char:q.char??'★',location:q.location??'abovebar',size:q.size??'auto',text:isNa(q.text)?'':q.text,minHeight:q.minheight??5,maxHeight:q.maxheight??100,marks,...common});continue;}
   if(o.kind==='candle'||o.kind==='bar'){const points=[];for(let i=from;i<n;i++){const v=[c[0][i],c[1][i],c[2][i],c[3][i]];if(!v.every(finite)){points.push({time:T[i]/1000});continue;}const col=o.series[4].f?c[4][i]:'#2962ff';if(isNa(col)){points.push({time:T[i]/1000});continue;}points.push({time:T[i]/1000,open:v[0],high:Math.max(...v),low:Math.min(...v),close:v[3],color:col,wickColor:o.series[5]?.f?c[5][i]??col:col,borderColor:o.series[6]?.f?c[6][i]??col:col});}candles.push({kind:o.kind,title:name??title,points,...common});continue;}
   if(o.kind==='background'||o.kind==='barcolor'){const colors=[];for(let i=from;i<n;i++)colors.push(isColor(c[0][i])?c[0][i]:null);(o.kind==='background'?backgrounds:barColors).push({title:name??title,colors,start:from,...common});continue;}
   if(o.kind==='fill'){const a=q.plot1,b=q.plot2,gradient=o.series.length>1,colors=[];if(!a||!b)continue;for(let i=from;i<n;i++)colors.push(gradient?[c[0][i],c[1][i],c[2][i]??null,c[3][i]??null]:o.series[0].f?(isColor(c[0][i])?c[0][i]:null):'#2962ff33');fills.push({title:name??title,from:a.id,to:b.id,gradient,colors,start:from,gaps:q.fillgaps===true,...common});continue;}
   if(o.kind==='alertcondition'){const label=name??'Alert',message=isNa(q.message)?'':q.message??'';let count=0,last=null;const s=c[0];for(let i=0;i<n-1;i++)if(s[i]===true||typeof s[i]==='number'&&s[i]){count++;last=T[i]/1000;}alerts.push({title:label,message,count,last});}
  }
  const active=[];for(const o of program.outputs)if(o.kind==='alertcondition')for(let i=Math.max(from,0);i<n;i++)if(truthy(m.out[o.id].cols[0][i]))active.push({index:i,time:T[i]/1000,type:'alertcondition',title:m.out[o.id].meta?.title??'Alert',message:expand(m.out[o.id].meta?.message,m,i,program),freq:'condition',confirmed:i<n-1||!m.live});
  const draw=m.st?.draw,list=k=>draw?[...draw[k].values()]:[];
  let strategy=null;if(m.st?.br){const at=m.i;m.i=Math.max(0,n-2);strategy=BROKER.report(m,m.st.br,m.so,m.curve);m.i=at;strategy.equityCurve=m.curve.map((v,i)=>({time:T[i]/1000,value:v}));if(m.st.br.allow!=='all')strategy.restriction=m.st.br.allow;}
  return {title,shortTitle:d.shorttitle??title,overlay:d.overlay===true,behindChart:d.overlay===true&&d.behind_chart!==false,precision:d.precision??null,format:d.format??null,plots,alerts,strategy,bars:n,truncated:false,from,shapes,candles,fills,backgrounds,barColors,lines:list('line'),boxes:list('box'),labels:list('label'),polylines:list('polyline'),linefills:list('linefill'),tables:list('table').map(t=>({...t,cells:[...t.cells].map(([k,c])=>({row:Math.floor(k/t.columns),column:k%t.columns,...c}))})),alertEvents:[...m.events.filter(e=>e.index>=from),...active].slice(-1000),logs:m.logs.slice(-200),warnings:[...m.warnings]};
 }
 const truthy=v=>v===true||typeof v==='number'&&v===v&&v!==0;
 function run(program,bars,overrides={},style={}){const s=start(program,{...style,overrides});s.update(bars);const r=s.result(0);r.truncated=bars.length>MAX_BARS;return r;}
 return Object.freeze({compile,run,start,maxBars:MAX_BARS,inventory:L.inventory,timeframe:L.timeframe,bounds:L.bounds});
}
