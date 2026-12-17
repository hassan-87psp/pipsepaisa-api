import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPineRuntime,orderPineOverlay} from '../lib/pine-runtime.mjs';
const p=createPineRuntime();
const bars=Array.from({length:10},(_,i)=>({time:100+i,open:i+1,high:i+2,low:i,close:i+1}));
const run=(s,inputs)=>p.run(p.compile(s),bars,inputs).plots.map(x=>x.points.map(p=>p.value));
test('v5 input, SMA, history, real numeric output',()=>{const s='//@version=5\nindicator("SMA", overlay=true)\nn = input.int(3, "Length", minval=1)\nplot(ta.sma(close,n), "MA", color.blue)\nplot(close[1], "Previous")';const [a,b]=run(s);assert.deepEqual(a.slice(0,5),[undefined,undefined,2,3,4]);assert.deepEqual(b.slice(0,3),[undefined,1,2]);assert.equal(run(s,{Length:2})[0][1],1.5);});
test('v6 EMA, conditions, math and independent pane',()=>{const s='//@version=6\nindicator("Test")\nx = ta.ema(close, 3)\nplot(close > x ? math.abs(close - x) : 0)';assert.deepEqual(run(s)[0].slice(0,4),[0,.5,.75,.875]);assert.equal(p.run(p.compile(s),bars).overlay,false);});
test('host access, local plots, unknown namespaces and libraries fail closed',()=>{for(const s of ['indicator("x")','indicator("x")\nplot(window.fetch("x"))','indicator("x")\nplot(globalThis)','indicator("x")\nplot(close.constructor)','indicator("x")\nfor i = 0 to 3\n    plot(i)','indicator("x")\nplot(request.financial("X","EPS","FQ"))','import a/b/1','library("x")'])assert.throws(()=>p.compile('//@version=6\n'+s),/unsupported|expected|unknown|no field/i,s);});
test('budget and malformed source rejected',()=>{assert.throws(()=>p.compile('//@version=6\n'+'x'.repeat(17000)),/Identifier length limit/);assert.throws(()=>p.compile('//@version=6\n'+'x'.repeat(262145)),/runtime limit/);assert.throws(()=>p.compile('//@version=6\nindicator("x")\nplot(close[foo])'),/Unknown or unsupported variable/);});
test('live last bar replacement and parameter changes calculate again',()=>{const c=p.compile('//@version=6\nindicator("Live", overlay=true)\nplot(ta.sma(close, 2))');const a=p.run(c,bars).plots[0].points.at(-1).value;const next=bars.map(x=>({...x}));next.at(-1).close=20;assert.equal(p.run(c,next).plots[0].points.at(-1).value,a+5);});
test('WMA, ATR, RSI and cross calculation on deterministic candles',()=>{
 const [w,a,r,c]=run('//@version=6\nindicator("Math")\nplot(ta.wma(close,3))\nplot(ta.atr(3))\nplot(ta.rsi(close,3))\nplot(ta.crossover(close, 3) ? 1 : 0)');
 assert.equal(w[2],14/6);assert.equal(a[2],2);assert.equal(r[3],100);assert.equal(c[3],1);assert.equal(c[4],0);
});
test('expression functions, array access and aggregates are generic per bar',()=>{
 const [a,b]=run('//@version=6\nindicator("Functions")\nspread(x,y) => (x-y)/2\nv = array.from(high, low, close)\nplot(spread(array.get(v,0),array.get(v,1)))\nplot(array.avg(v))');
 assert.deepEqual(a.slice(0,3),[1,1,1]);assert.deepEqual(b.slice(0,3),[1,2,3]);
 assert.throws(()=>run('//@version=5\nindicator("Bounds")\na = array.from(close)\nplot(array.get(a,1))'),/out of bounds/);
});
test('strategy next-bar fills, realized P/L, open P/L and last-bar exclusion',()=>{
 const source='//@version=6\nstrategy("Independent Strategy", initial_capital=1000)\nif bar_index == 1\n    strategy.entry("L", strategy.long, qty=2)\nif bar_index == 4\n    strategy.close("L")\nif bar_index == 5\n    strategy.entry("S", strategy.short)\nif bar_index == 8\n    strategy.close("S")';
 const r=p.run(p.compile(source),bars).strategy;
 assert.equal(r.closedTrades,1);assert.equal(r.netProfit,6);assert.equal(r.openProfit,-2);assert.equal(r.equity,1004);assert.deepEqual(r.fills.map(x=>[x.kind,x.time,x.price]),[['long',102,3],['exit',105,6],['short',106,7]]);
 assert.equal(r.evaluatedBars,9);assert.equal(r.openPosition,-1);
});
test('alertcondition reports historical confirmed-bar matches, not notification delivery',()=>{
 const r=p.run(p.compile('//@version=5\nindicator("Alerts")\nalertcondition(close > 7, "High","Condition")'),bars);
 assert.deepEqual(r.alerts,[{title:'High',message:'Condition',count:2,last:108}]);
});
test('recursive functions and unemulated account rules fail closed',()=>{
 for(const s of ['indicator("x")\nf(x) => f(x)\nplot(f(close))','strategy("x")\nstrategy.risk.max_drawdown(5,"shares")\nrequest.seed("a","b",close)','indicator("x")\nstrategy.entry("L",strategy.long)'])assert.throws(()=>p.compile('//@version=6\n'+s),/unsupported|requires a strategy/i);
});

test('cross detects both directions and pivots appear only after confirmation',()=>{
 const candles=[1,3,1,0,2,0].map((v,i)=>({time:100+i,open:v,high:v,low:v,close:v}));
 const result=p.run(p.compile('//@version=6\nindicator("Cross and pivots")\nplot(ta.cross(close, 1) ? 1 : 0)\nplot(ta.pivothigh(close,1,1))\nplot(ta.pivotlow(close,1,1))'),candles);
 const [cross,high,low]=result.plots.map(x=>x.points.map(y=>y.value));
 assert.deepEqual(cross,[0,1,0,1,1,1]);
 assert.deepEqual(high,[undefined,undefined,3,undefined,undefined,2]);
 assert.deepEqual(low,[undefined,undefined,undefined,undefined,0,undefined]);
});

test('confirmed higher timeframe SMA and timeframe override never expose future candles',()=>{
 const candles=Array.from({length:9},(_,i)=>({time:i*60,open:i+1,high:i+2,low:i,close:i+1}));
 const program=p.compile('//@version=6\nindicator("HTF")\ntf = input.timeframe("2", "Timeframe")\nplot(request.security(syminfo.tickerid, tf, ta.sma(close, 2)))');
 const values=(rows,inputs)=>p.run(program,rows,inputs).plots[0].points.map(x=>x.value);
 assert.deepEqual(values(candles),[undefined,undefined,undefined,3,3,5,5,7,7]);
 assert.deepEqual(values(candles,{Timeframe:"3"}),[undefined,undefined,undefined,undefined,undefined,4.5,4.5,4.5,7.5]);
 for(let n=2;n<=candles.length;n++)assert.deepEqual(values(candles.slice(0,n)),values(candles).slice(0,n));
});

test('calendar weekly and monthly OHLC, year transition, gaps and confirmed mapping',()=>{
 const start=Date.UTC(2026,11,1)/1000, candles=Array.from({length:64},(_,i)=>({time:start+i*86400,open:i+1,high:i+3,low:i,close:i+2}));
 const program=p.compile('//@version=6\nindicator("Calendar")\ntf = input.timeframe("M", "TF")\nplot(request.security(syminfo.tickerid, tf, open))\nplot(request.security(syminfo.tickerid, tf, high))\nplot(request.security(syminfo.tickerid, tf, low))\nplot(request.security(syminfo.tickerid, tf, close))');
 const values=(rows,tf)=>p.run(program,rows,{TF:tf}).plots.map(p=>p.points.map(x=>x.value));
 const at=(v,i)=>v.map(p=>p[i]);const m=values(candles,"M"),w=values(candles,"W");
 assert.deepEqual(at(m,29),[undefined,undefined,undefined,undefined]);assert.deepEqual(at(m,30),[1,33,0,32]);assert.deepEqual(at(m,60),[1,33,0,32]);assert.deepEqual(at(m,61),[32,64,31,63]);
 assert.deepEqual(at(w,6),[undefined,undefined,undefined,undefined]);assert.deepEqual(at(w,11),[undefined,undefined,undefined,undefined]);assert.deepEqual(at(w,12),[7,15,6,14]);assert.deepEqual(at(w,33),[28,36,27,35]);
 for(const tf of ["W","M"])for(const n of [15,31,32,40,62,63])assert.deepEqual(values(candles.slice(0,n),tf),values(candles,tf).map(p=>p.slice(0,n)));
 const gap=candles.filter((_,i)=>i!==10);assert.deepEqual(at(values(gap,"M"),30),[undefined,undefined,undefined,undefined]);assert.deepEqual(at(values(gap,"W"),12),[undefined,undefined,undefined,undefined]);
});

test('Forex and XAUUSD explicit session closures versus missing active candles',()=>{
 const start=Date.UTC(2027,0,4)/1000, hour=3600, end=start+7*86400;
 const program=p.compile('//@version=6\nindicator("Session")\nplot(request.security(syminfo.tickerid, "W", close))');
 for(const symbol of ['EURUSD','XAUUSD']){
 const closedIntervals=[[start+4*86400+22*hour,end]];
 if(symbol==='XAUUSD')for(let d=0;d<4;d++)closedIntervals.push([start+d*86400+22*hour,start+d*86400+23*hour]);
 const rows=Array.from({length:169},(_,i)=>({time:start+i*hour,open:i,high:i+1,low:i-1,close:i})).filter(b=>!closedIntervals.some(([a,z])=>b.time>=a&&b.time<z));
 const calc=(bars,schedule)=>p.run(program,bars,{},schedule?{tradingSchedule:{closedIntervals}}:{}).plots[0].points;
 assert.equal(calc(rows,true).at(-1).value,117);assert.equal(calc(rows,false).at(-1).value,undefined);
 assert.equal(calc(rows.filter(b=>b.time!==start+10*hour),true).at(-1).value,undefined);
 assert.ok(calc(rows.slice(0,-1),true).every(x=>x.value===undefined));
 }
});

test('cross-symbol confirmed values, unavailable history and future prefix invariance',()=>{
 const chart=Array.from({length:9},(_,i)=>({time:i*60,open:i,high:i+1,low:i-1,close:i}));
 const foreign=Array.from({length:12},(_,i)=>({time:i*60,open:100+i,high:101+i,low:99+i,close:100+i}));
 const program=p.compile('//@version=6\nindicator("Cross symbol")\nplot(request.security("EURUSD", "2", close))');
 const calc=(rows,source)=>p.run(program,rows,{}, {securitySeries:new Map([['EURUSD',{rows:source,base:60}]])}).plots[0].points.map(x=>x.value);
 assert.deepEqual(calc(chart,foreign),[undefined,101,101,103,103,105,105,107,107]);
 for(let n=2;n<=chart.length;n++)assert.deepEqual(calc(chart.slice(0,n),foreign),calc(chart,foreign).slice(0,n));
 assert.throws(()=>p.run(program,chart),/Authorized symbol history unavailable/);
 assert.ok(calc(chart,foreign.filter(b=>b.time!==60)).slice(0,3).every(x=>x===undefined));
});

import {loadPineHistory} from '../lib/pine-history.mjs';
const historyNow=Date.UTC(2026,11,16),historySymbol='EURUSD';
function historyFixture(res,base,size=5600){
 const width=base*1000,origin=Math.floor(historyNow/width)*width-size*width;
 return Array.from({length:size+1},(_,i)=>({provider:'biquote',instrument:'BIQUOTE:EURUSD',symbol:historySymbol,resolution:res,priceBasis:'provider-ohlc',source:'test',openTime:origin+i*width,closeTime:origin+(i+1)*width-1,open:i+1,high:i+2,low:i+0.5,close:i+1,isOpen:i===size}));
}
for(const [tf,res,base] of [['1','1',60],['5','5',300],['60','60',3600],['D','D',86400]])test('Paginated cross-symbol '+tf+' numerical lookback, bounds and no future leakage',async()=>{
 const all=historyFixture(res,base),calls=[];
 const feed={candles:async(s,r,n,signal,range)=>{assert.equal(s,historySymbol);assert.equal(r,res);assert.ok(n<=1000);calls.push(range);return all.filter(x=>!range||x.openTime<range.before&&x.openTime>=range.before-range.span*base*1000).slice(-n);}};
 const archive=async(anchor,r,n)=>{assert.equal(r,res);assert.ok(n<=1000);calls.push(anchor.openTime);return all.filter(x=>x.openTime<anchor.openTime).slice(-n);};
 const args={feed,archiveOlder:archive,symbol:historySymbol,res,base,now:()=>historyNow};
 const history=await loadPineHistory(args);assert.equal(history.raw.length,5000);assert.equal(history.raw.at(-1).close,5600);assert.equal(history.raw[0].close,601);assert.equal(calls.length,6);
 const chart=all.slice(-1410,-1401).map(r=>({time:r.openTime/1000,open:r.open,high:r.high,low:r.low,close:r.close}));
 const rows=history.raw.map(r=>({time:r.openTime/1000,open:r.open,high:r.high,low:r.low,close:r.close}));
 const program=p.compile('//@version=6\nindicator("Paginated")\nplot(request.security("EURUSD", "'+tf+'", ta.sma(close, 500)))');
 const calc=(bars,external)=>p.run(program,bars,{}, {securitySeries:new Map([[historySymbol+':'+tf,{rows:external,base}]])}).plots[0].points.map(x=>x.value);
 const expected=chart.map(x=>{const i=rows.findIndex(y=>y.time===x.time);return rows[i].close-249.5;});
 assert.deepEqual(calc(chart,rows),expected);
 for(let n=2;n<=chart.length;n++)assert.deepEqual(calc(chart.slice(0,n),rows),expected.slice(0,n));
 assert.ok(calc(chart,rows.slice(-1000)).every(x=>x===undefined));
 const cached=await loadPineHistory({...args,previous:history,now:()=>historyNow+30001});assert.equal(cached.raw.length,5000);assert.equal(calls.length,7);
});
test('Pine pagination uses bounded REST fallback and stops at exhaustion',async()=>{
 const all=historyFixture('1',60,2400),ranges=[];
 const feed={candles:async(s,r,n,signal,range)=>{if(range)ranges.push(range);return all.filter(x=>!range||x.openTime<range.before&&x.openTime>=range.before-range.span*60000).slice(-n);}};
 const args={feed,archiveOlder:async()=>[],symbol:historySymbol,res:'1',base:60,now:()=>historyNow};
 const history=await loadPineHistory(args);assert.equal(history.raw.length,2400);assert.equal(ranges.length,3);assert.ok(ranges.every(r=>r.span===1000));assert.ok(ranges.every((r,i)=>!i||r.before<ranges[i-1].before));
 await assert.rejects(loadPineHistory({...args,archiveOlder:async(anchor)=>[anchor]}),/boundary/);
 await assert.rejects(loadPineHistory({...args,archiveOlder:async(anchor)=>[{...all[0],symbol:'GBPUSD'}]}),/identity/);
 await assert.rejects(loadPineHistory({...args,archiveOlder:async()=>[{...all[0],source:'other'}]}),/source/);
 const unavailable=await loadPineHistory({...args,feed:{candles:async(s,r,n,signal,range)=>{if(range)throw Error('Provider unavailable');return all.slice(-n);}}});assert.equal(unavailable.raw.length,999);
});

test('Pine pagination enforces eight older-page budget and excludes open/future bars',async()=>{
 const all=historyFixture('1',60,6000);let calls=0;
 const feed={candles:async(s,r,n,signal,range)=>{calls++;return range?all.filter(x=>x.openTime<range.before).slice(-1):[all.at(-3),all.at(-2),all.at(-1),{...all.at(-1),isOpen:false,openTime:historyNow+60000,closeTime:historyNow+119999}];}};
 const history=await loadPineHistory({feed,symbol:historySymbol,res:'1',base:60,now:()=>historyNow});
 assert.equal(calls,9);assert.equal(history.raw.length,10);assert.ok(history.raw.every(x=>x.closeTime<historyNow&&x.isOpen===false));
});

test('grouped constant dropdown Pine inputs compile and recalculate with validated choices',()=>{
 const src='//@version=6\nindicator("Options")\nlen=input.int(defval=2,title="Length",options=[2,3],group="Calculation",tooltip="Choose length")\nplot(ta.sma(close,len))';
 assert.equal(run(src,{Length:3})[0].at(-1),9);assert.equal(run(src,{Length:2})[0].at(-1),9.5);assert.throws(()=>run(src,{Length:4}),/Invalid input override/);assert.throws(()=>p.compile(src.replace('[2,3]','[3,4]')),/Invalid constant input options/);
});
test('large private source comments do not trigger arbitrary 16k cap; actual unsupported syntax is diagnosed',()=>{
 const prefix='//@version=6\nindicator("Large")\n'+ '// private comment fixture only\n'.repeat(2400);
 const result=p.run(p.compile(prefix+'plot(close)'),bars);assert.equal(result.plots[0].points.at(-1).value,10);assert.throws(()=>p.compile(prefix+'plot(unsupported(close))'),/Line 2403, column 6: Unsupported function unsupported/);
});

test('nested aligned confirmed higher-timeframe security is prefix invariant',()=>{
 const chart=Array.from({length:13},(_,i)=>({time:i*60,open:i+1,high:i+2,low:i,close:i+1}));
 const program=p.compile('//@version=6\nindicator("Nested")\nplot(request.security(syminfo.tickerid,"2",request.security(syminfo.tickerid,"4",close)))');
 const calc=rows=>p.run(program,rows).plots[0].points.map(x=>x.value);
 assert.deepEqual(calc(chart),[undefined,undefined,undefined,4,4,4,4,8,8,8,8,12,12]);for(let n=2;n<=chart.length;n++)assert.deepEqual(calc(chart.slice(0,n)),calc(chart).slice(0,n));
});

test('bounded generic Pine string operations and invalid substring diagnostics',()=>{
 const source='//@version=6\nindicator("Strings")\ns = str.replace_all("ab-ab", "ab", "XYZ")\nplot(str.length(s))\nplot(str.contains(str.substring(s, 0, 3), "XY") ? 1 : 0)';
 const out=run(source);assert.equal(out[0].at(-1),7);assert.equal(out[1].at(-1),1);assert.throws(()=>run(source.replace('0, 3','0, 99')),/Substring index outside string/);
});

test('explicit behind_chart metadata and bounded declaration object limits',()=>{const src='//@version=6\nindicator("Layer",overlay=true,behind_chart=true,max_lines_count=50)\nplot(close)';assert.equal(p.run(p.compile(src),bars).behindChart,true);assert.equal(p.run(p.compile(src.replace('behind_chart=true','behind_chart=false')),bars).behindChart,false);assert.throws(()=>p.compile(src.replace('behind_chart=true','behind_chart=1')),/constant boolean/);assert.throws(()=>p.compile(src.replace('max_lines_count=50','max_lines_count=501')),/integer 1–500/);});
test('state variables reassignment and conditional updates replay deterministically',()=>{const src='//@version=6\nindicator("State")\nvar float total=0\ntotal := total + close\nif close>5\n    total := total + 1\nplot(total)';const result=run(src)[0];assert.equal(result[0],bars[0].close);assert.equal(result.at(-1),bars.reduce((v,b)=>v+b.close+(b.close>5?1:0),0));for(let n=1;n<=bars.length;n++){const actual=p.run(p.compile(src),bars.slice(0,n)).plots[0].points.map(x=>x.value);assert.deepEqual(actual,result.slice(0,n));}});
test('persistent array mutations and bounds across bars',()=>{const src='//@version=6\nindicator("Array")\nvar float[] a=array.new_float()\narray.push(a,close)\narray.set(a,0,close*2)\nplot(array.get(a,0))\nplot(array.size(a))\narray.clear(a)';const out=run(src);assert.deepEqual(out[0],bars.map(b=>b.close*2));assert.deepEqual(out[1],bars.map(()=>1));assert.throws(()=>run(src.replace('array.get(a,0)','array.get(a,99)')),/index out of bounds/);assert.throws(()=>run(src.replace('array.push(a,close)','array.push(a,"bad")')),/type mismatch/);assert.equal(run(src.replace('plot(array.size(a))','plot(ta.rsi(close,2))'))[1].at(-1),100);});

test('behind_chart series ordering is preserved after candle series replacement',()=>{const pane=[];const make=name=>{const s={name,seriesOrder:()=>pane.indexOf(s),setSeriesOrder(i){pane.splice(pane.indexOf(s),1);pane.splice(i,0,s);}};pane.push(s);return s;};let price=make('price'),back=make('back'),front=make('front');const items=[{overlay:true,behindChart:true,series:[back]},{overlay:true,behindChart:false,series:[front]}];orderPineOverlay(price,items);assert.deepEqual(pane.map(s=>s.name),['back','price','front']);pane.splice(pane.indexOf(price),1);price=make('replacement');orderPineOverlay(price,items);assert.deepEqual(pane.map(s=>s.name),['back','replacement','front']);});

test('nested multi-statement conditions evaluate once per bar and preserve array aliases',()=>{
 const src='//@version=6\nindicator("Blocks")\nvar float total=0\nvar float[] a=array.new_float()\nb=a\nif total==0\n    total := 1\n    array.push(b,close)\n    if total==1\n        total := 2\n        array.push(a,close*2)\nplot(total)\nplot(array.sum(a))';
 assert.deepEqual(run(src),[bars.map(()=>2),bars.map(()=>3*bars[0].close)]);
 assert.throws(()=>p.compile(src.replace('    total := 1','    local=1')+'\nplot(local)'),/Unknown or unsupported variable local/);
});
test('stateful moving averages and changes are causal and deterministic',()=>{
 const src='//@version=6\nindicator("State TA")\nvar float total=0\ntotal := total+close\nplot(ta.sma(total,3))\nplot(ta.ema(total,3))\nplot(ta.change(total,1))';
 let sum=0,ema=NaN;const totals=bars.map(b=>sum+=b.close);const expected=[totals.map((v,i)=>i<2?undefined:(v+totals[i-1]+totals[i-2])/3),totals.map(v=>ema=Number.isNaN(ema)?v:(ema+v)/2),totals.map((v,i)=>i?v-totals[i-1]:undefined)];
 assert.deepEqual(run(src),expected);
 for(let n=1;n<=bars.length;n++)assert.deepEqual(p.run(p.compile(src),bars.slice(0,n)).plots.map(x=>x.points.map(y=>y.value)),expected.map(x=>x.slice(0,n)));
});
test('explicit max_bars_back declarations use the existing bounded full-series history',()=>{
 const src='//@version=6\nindicator("History",max_bars_back=5000)\nmax_bars_back(close,5000)\nplot(close[2])';
 assert.deepEqual(run(src)[0],bars.map((b,i)=>i<2?undefined:bars[i-2].close));
 assert.throws(()=>p.compile(src.replace('close,5000','close,5001')),/constant integer/);
 assert.throws(()=>p.compile(src.replace('max_bars_back=5000','max_bars_back=5001')),/integer 0–5000/);
});
test('Pine computed colors, transparency and stateful plot colors affect actual line points',()=>{
 const base='//@version=6\nindicator("Colors")\nc=close>5?color.rgb(255,0,0,50):color.new(color.blue,25)\nplot(close,color=c)';
 const expected=bars.map(b=>b.close>5?'#ff000080':'#2962ffbf');
 for(const src of [base,base.replace('c=','var float count=0\ncount := count+1\nc=')]){
 const result=p.run(p.compile(src),bars);assert.deepEqual(result.plots[0].points.map(x=>x.color),expected);
 assert.throws(()=>p.run(p.compile(src.replace('255,0,0','256,0,0')),bars),/Color channels/);
 }
});
test('explicit UTC timestamp calendar and string forms are deterministic across runtime modes',()=>{
 const src='//@version=6\nindicator("Timestamp")\nplot(timestamp("UTC+8",2026,12,16,8,0))\nplot(timestamp("2026-12-16T00:00:00"))';
 const expected=bars.map(()=>Date.UTC(2026,11,16));
 assert.deepEqual(run(src),[expected,expected]);
 assert.deepEqual(run(src.replace('plot(timestamp("UTC+8"','var x=0\nx := x+1\nplot(timestamp("UTC+8"')),[expected,expected]);
 assert.deepEqual(run(src.replace('UTC+8','Asia/Kuala_Lumpur')),[expected,expected]);
 assert.throws(()=>run(src.replace('UTC+8','Mars/Olympus')),/Unsupported timestamp timezone/);
});
test('UDT constructors, nested fields, reference alias mutation, distinct instances, deterministic replay',()=>{
 const src='//@version=6\nindicator("Objects")\ntype Counter\n    float value=2\n    int hits=0\ntype Holder\n    Counter inner\nvar Counter obj=Counter.new(hits=3)\nvar Holder holder=Holder.new(obj)\nvar Counter distinct=Counter.new(10)\nalias=holder.inner\nalias.value := alias.value+close\nobj.hits := obj.hits+1\nplot(holder.inner.value)\nplot(obj.hits)\nplot(distinct.value)';
 let total=2; const expected=[bars.map(b=>total+=b.close),bars.map((b,i)=>4+i),bars.map(()=>10)];assert.deepEqual(run(src),expected);
 for(let n=1;n<=bars.length;n++)assert.deepEqual(p.run(p.compile(src),bars.slice(0,n)).plots.map(x=>x.points.map(y=>y.value)),expected.map(x=>x.slice(0,n)));
 assert.throws(()=>run(src.replace('alias.value+close','"bad"')),/Object field type mismatch/);
 assert.throws(()=>run(src.replace('holder.inner.value','holder.inner.unknown')),/Unknown object field/);
 assert.throws(()=>p.compile(src.replace('Counter.new(hits=3)','Counter.new(2, value=3)')),/Duplicate constructor/);
});
test('UDT array fields retain typed object references and validate mutations',()=>{
 const src='//@version=6\nindicator("Typed arrays")\ntype Item\n    float value\n    box region\ntype Bag\n    array<Item> items\nvar array<Item> list=array.new<Item>()\nvar Bag bag=Bag.new(list)\narray.push(bag.items,Item.new(close))\nitem=array.get(bag.items,0)\nitem.value := item.value+1\nplot(item.value)\nplot(array.size(list))';
 assert.deepEqual(run(src),[bars.map((b,i)=>bars[0].close+i+1),bars.map((b,i)=>i+1)]);
 assert.throws(()=>run(src.replace('Item.new(close)','close')),/Array value type mismatch/);
});
test('multi-statement functions with typed parameters and isolated local scopes',()=>{
 const src='//@version=6\nindicator("Functions")\nmeasure(float x, float y) =>\n    sum=x+y\n    doubled=sum*2\n    doubled+1\nplot(measure(close,2))\nplot(measure(close,3))';
 const expected=[bars.map(b=>(b.close+2)*2+1),bars.map(b=>(b.close+3)*2+1)];assert.deepEqual(run(src),expected);
 assert.deepEqual(run(src.replace('plot(measure(close,2))','var float count=0\ncount := count+1\nplot(measure(close,2))')),expected);
 assert.deepEqual(run(src.replace('doubled+1','doubled+1\n    close')),[bars.map(b=>b.close),bars.map(b=>b.close)]);
 assert.throws(()=>p.compile(src+'\nplot(doubled)'),/Unknown or unsupported variable doubled/);
});
test('dynamic history offsets respect causality and reject invalid indices',()=>{
 const src='//@version=6\nindicator("History offsets")\nk=bar_index%3\nplot(close[k])';const expected=bars.map((b,i)=>bars[i-i%3].close);
 assert.deepEqual(run(src)[0],expected);assert.deepEqual(run(src.replace('k=','var x=0\nx := x+1\nk='))[0],expected);
 for(const k of ['-1','0.5','5001'])assert.throws(()=>run(src.replace('bar_index%3',k)),/History index/);
});
test('bounded large compiler programs accept independent expressions while rejecting expansion abuse',()=>{
 const header='//@version=6\nindicator("Complexity")\n';
 const declarations=Array.from({length:1000},(_,i)=>'v'+i+'=close+'+i).join('\n');
 assert.equal(run(header+declarations+'\nplot(v999)')[0].at(-1),bars.at(-1).close+999);
 const huge=Array.from({length:15000},(_,i)=>'v'+i+'=close+'+i).join('\n');
 assert.throws(()=>p.compile(header+huge.replaceAll('close+','close+close*close/close-close+open-high+low*2+1-')+'\nplot(close)'),/Expression complexity limit|runtime limit/);
 assert.throws(()=>p.compile(header+'plot('+Array(2000).fill('close').join('+')+')'),/Expanded expression nesting limit/);
});
test('tuple returns and destructuring preserve component values and arity',()=>{
 const src='//@version=6\nindicator("Tuple")\npair(x) =>\n    y=x*2\n    [x,y]\n[a,b]=pair(close)\nplot(a)\nplot(b)';
 const expected=[bars.map(b=>b.close),bars.map(b=>b.close*2)];assert.deepEqual(run(src),expected);assert.deepEqual(run(src.replace('[a,b]=','var counter=0\ncounter := counter+1\n[a,b]=')),expected);assert.throws(()=>run(src.replace('[a,b]=','[a,b,c]=')),/Tuple arity mismatch/);
});
test('multiline function if/else returns select the correct historical value',()=>{
 const src='//@version=6\nindicator("Conditional function")\nselect(float x) =>\n    if x>5\n        x*2\n    else\n        x-1\nplot(select(close))';
 const expected=bars.map(b=>b.close>5?b.close*2:b.close-1); assert.deepEqual(run(src)[0],expected);assert.deepEqual(run(src.replace('plot(select(close))','var s=0\ns := s+1\nplot(select(close))'))[0],expected);
});
