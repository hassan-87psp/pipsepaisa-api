import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPineRuntime} from '../lib/pine-runtime.mjs';
// Deterministic engineering fixtures only: these candles are never presented as market data.
const p=createPineRuntime(),MIN=60;
let seed=11;const random=()=>{seed=(seed*1103515245+12345)%2147483648;return seed/2147483648;};
const walk=(n,base=MIN,start=Date.UTC(2026,11,7)/1000)=>{let c=100;return Array.from({length:n},(_,i)=>{const open=c,close=+(c+(random()-.5)*2).toFixed(2);c=close;return {time:start+i*base,open,high:+(Math.max(open,close)+random()).toFixed(2),low:+(Math.min(open,close)-random()).toFixed(2),close,volume:100+Math.floor(random()*900)};});};
const bars=walk(300),closes=bars.map(b=>b.close),v6='//@version=6\nindicator("T")\n',v5='//@version=5\nindicator("T")\n';
const values=(src,rows=bars,opt={},inputs={})=>p.run(p.compile(src),rows,inputs,opt).plots.map(x=>x.points.map(q=>q.value));
const last=(body,rows,opt)=>values((body.startsWith('//')?'':v6)+body,rows,opt).map(x=>x.at(-1));
const near=(a,b,e=1e-9)=>{assert.equal(a.length,b.length);a.forEach((x,i)=>{const y=b[i];if(y===undefined||Number.isNaN(y))assert.ok(x===undefined,'index '+i+' expected na, got '+x);else assert.ok(Math.abs(x-y)<=e*Math.max(1,Math.abs(y)),'index '+i+': '+x+' != '+y);});};
const meanOf=(a,i,n)=>i+1<n?NaN:a.slice(i+1-n,i+1).reduce((x,y)=>x+y,0)/n;

test('loops, break, continue, while, descending ranges and loop results',()=>{
 assert.deepEqual(last('s=0\nfor i=1 to 10\n    if i==3\n        continue\n    if i>6\n        break\n    s+=i\nplot(s)\nd=0\nfor i=5 to 1 by 2\n    d:=d*10+i\nplot(d)\nw=0\nwhile w<7\n    w+=2\nplot(w)\nr=for i=0 to 3\n    i*i\nplot(r)'),[18,531,8,9]);
 assert.deepEqual(last('a=array.from(3,1,2)\ns=0\nfor [i,v] in a\n    s+=i*v\nplot(s)\nt=0\nfor v in a\n    t:=t*10+v\nplot(t)'),[5,312]);
 assert.throws(()=>p.compile(v6+'x=0\nbreak\nplot(x)'),/only allowed inside a loop/);
 assert.throws(()=>p.compile(v6+'for i=0 to 2\n    i := 4\nplot(close)'),/Cannot modify loop variable/);
});
test('switch forms, default cases, else-if chains and conditional expression blocks',()=>{
 const src='k=bar_index%4\na=switch k\n    0 => 10\n    1 => 20\n    => 99\nplot(a)\nb=switch\n    k==2 => 1\n    k==3 =>\n        z=k*2\n        z+1\nplot(b)\nc=if k==0\n    5\nelse if k==1\n    6\nelse\n    7\nplot(c)';
 const [a,b,c]=values(v6+src);assert.deepEqual(a.slice(0,4),[10,20,99,99]);assert.deepEqual(b.slice(0,4),[undefined,undefined,1,7]);assert.deepEqual(c.slice(0,4),[5,6,7,7]);
});
test('line wrapping, comments, comma statements and string escapes',()=>{
 assert.deepEqual(last('x = close > 0 and\n     open > 0 ? // wrapped\n     1 : 2\ny=1, z=2\nplot(x+y+z)\nf(a,\n  b) => a +\n   b\nplot(f(\n  1,\n 2))\nplot(str.length("a\\"b\\n"))\nplot(str.length(\'say "hi"\'))'),[4,3,4,8]);
});
test('each call site keeps independent state and history; functions see prior executions',()=>{
 const src='count()=>\n    var n=0\n    n+=1\n    n\nprev(x)=>x[1]\nplot(count())\nplot(count()+count())\nplot(prev(close))\ng(x)=>\n    y=x*2\n    y-y[1]\nplot(g(close))\nif bar_index%2==0\n    count()\nplot(close)';
 const r=values(v6+src);assert.deepEqual(r[0],bars.map((_,i)=>i+1));assert.deepEqual(r[1],bars.map((_,i)=>2*(i+1)));near(r[2],[NaN,...closes.slice(0,-1)]);near(r[3],closes.map((v,i)=>i?2*v-2*closes[i-1]:NaN));
});
test('methods, overloads, named and default arguments, enums and nested user types',()=>{
 const src='enum Side\n    buy="Long side"\n    sell\ntype Leg\n    float price\n    Side side=Side.buy\ntype Trade\n    Leg leg\n    array<float> marks\nmethod add(Trade t,float v)=>\n    t.marks.push(v)\n    t.marks.size()\nmethod twice(float x)=>x*2\nmethod twice(string x)=>x+x\nf(float a,float b=3,float c=1)=>a*b+c\nt=Trade.new(Leg.new(5),array.new<float>())\nn=t.add(1)\nn:=t.add(v=2)\nplot(n)\nplot(f(2))\nplot(f(2,c=5))\nplot(t.leg.side==Side.buy?1:0)\nplot(str.length(str.tostring(t.leg.side)))\nv=2.5\nplot(v.twice())\ns="ab"\nplot(str.length(s.twice()))\nc=t.copy()\nc.leg:=Leg.new(9)\nplot(t.leg.price)';
 assert.deepEqual(last(src),[2,7,11,1,9,5,4,5]);
});
test('maps, matrices and array statistics match direct calculation',()=>{
 assert.deepEqual(last('m=map.new<string,float>()\nm.put("a",1)\nm.put("b",2)\nold=m.put("a",5)\nplot(old)\nplot(m.get("a")+m.size())\nplot(na(m.get("x"))?1:0)\ns=0.0\nfor [k,v] in m\n    s+=v\nplot(s)\nplot(m.keys().size())\nm.remove("a")\nplot(m.contains("a")?1:0)'),[1,7,1,7,2,0]);
 assert.deepEqual(last('m=matrix.new<float>(2,2,0)\nm.set(0,0,4)\nm.set(0,1,7)\nm.set(1,0,2)\nm.set(1,1,6)\nplot(m.det())\ni=m.inv()\nplot(math.round(i.get(0,0),6))\nq=m.mult(i)\nplot(math.round(q.get(0,0)+q.get(0,1),6))\nt=m.transpose()\nplot(t.get(0,1))\nplot(m.row(1).sum())').map(v=>+v.toFixed(6)),[10,.6,1,2,8]);
 const a=[4,1,3,3,9],mean=4,variance=a.reduce((s,x)=>s+(x-mean)**2,0)/5;
 near(last('a=array.from(4.0,1,3,3,9)\nplot(a.avg())\nplot(a.variance())\nplot(a.stdev(false))\nplot(a.median())\nplot(a.mode())\nplot(a.max(1))\nplot(a.percentile_linear_interpolation(25))\na.sort(order.descending)\nplot(a.first()*10+a.last())\nplot(a.indexof(3))\nplot(a.slice(1,3).sum())'),[4,variance,Math.sqrt(variance*5/4),3,3,4,3,91,2,7]);
});
test('moving averages and oscillators match independent reference formulas',()=>{
 const n=14,r=values(v6+'plot(ta.sma(close,14))\nplot(ta.rma(close,14))\nplot(ta.rsi(close,14))\nplot(ta.stdev(close,14))\nplot(ta.atr(14))\nplot(ta.linreg(close,14,0))\nplot(ta.cci(hlc3,14))\nplot(ta.vwma(close,14))\nplot(ta.hma(close,16))');
 near(r[0],closes.map((_,i)=>meanOf(closes,i,n)));
 const rma=a=>{let p=NaN,k=0,s=0;return a.map(v=>{if(Number.isNaN(v))return NaN;if(Number.isNaN(p)){s+=v;if(++k===n)p=s/n;return p;}return p=(v+(n-1)*p)/n;});};near(r[1],rma(closes));
 const d=closes.map((v,i)=>i?v-closes[i-1]:NaN),u=rma(d.map(v=>Math.max(v,0))),l=rma(d.map(v=>Math.max(-v,0)));near(r[2],u.map((v,i)=>100-100/(1+v/l[i])));
 near(r[3],closes.map((_,i)=>{if(i+1<n)return NaN;const w=closes.slice(i+1-n,i+1),m=meanOf(closes,i,n);return Math.sqrt(w.reduce((s,x)=>s+(x-m)**2,0)/n);}));
 const tr=bars.map((b,i)=>i?Math.max(b.high-b.low,Math.abs(b.high-closes[i-1]),Math.abs(b.low-closes[i-1])):b.high-b.low);near(r[4],rma(tr));
 near(r[5],closes.map((_,i)=>{if(i+1<n)return NaN;const w=closes.slice(i+1-n,i+1),mx=(n-1)/2,my=meanOf(closes,i,n);let a=0,b=0;w.forEach((y,x)=>{a+=(x-mx)*(y-my);b+=(x-mx)**2;});return my+a/b*(n-1-mx);}));
 const h=bars.map(b=>(b.high+b.low+b.close)/3);near(r[6],h.map((v,i)=>{if(i+1<n)return NaN;const m=meanOf(h,i,n),q=h.slice(i+1-n,i+1).reduce((s,x)=>s+Math.abs(x-m),0)/n;return (v-m)/(.015*q);}),1e-7);
 const vol=bars.map(b=>b.volume);near(r[7],closes.map((_,i)=>meanOf(closes.map((c,j)=>c*vol[j]),i,n)/meanOf(vol,i,n)));
 const wma=(a,k)=>a.map((_,i)=>{let s=0;for(let j=0;j<k;j++)s+=(a[i-j]??NaN)*(k-j);return s/(k*(k+1)/2);}),w1=wma(closes,8),w2=wma(closes,16);near(r[8],wma(w1.map((v,i)=>2*v-w2[i]),4));
});
test('MACD, Bollinger, stochastic, extremes, DMI, Supertrend and SAR are causal tuples with reference values',()=>{
 const r=values(v6+'[m,s,h]=ta.macd(close,12,26,9)\nplot(m)\nplot(h)\n[b,u,l]=ta.bb(close,20,2)\nplot(u-l)\nplot(ta.stoch(close,high,low,14))\nplot(ta.highestbars(high,10))\n[st,dir]=ta.supertrend(3,10)\nplot(st)\nplot(dir)\nplot(ta.sar(.02,.02,.2))\n[dp,dm,adx]=ta.dmi(14,14)\nplot(adx)\nplot(ta.percentrank(close,20))');
 const ema=(a,n)=>{let e=NaN;return a.map(v=>e=Number.isNaN(e)?v:e+2/(n+1)*(v-e));},m=ema(closes,12).map((v,i)=>v-ema(closes,26)[i]);near(r[0],m);near(r[1],m.map((v,i)=>v-ema(m,9)[i]));
 near(r[2],closes.map((_,i)=>{if(i<19)return NaN;const w=closes.slice(i-19,i+1),a=meanOf(closes,i,20);return 4*Math.sqrt(w.reduce((s,x)=>s+(x-a)**2,0)/20);}));
 near(r[3],closes.map((c,i)=>{if(i<13)return NaN;const h=Math.max(...bars.slice(i-13,i+1).map(b=>b.high)),l=Math.min(...bars.slice(i-13,i+1).map(b=>b.low));return 100*(c-l)/(h-l);}));
 near(r[4].map(v=>v===undefined?v:v+0),closes.map((_,i)=>{if(i<9)return NaN;const w=bars.slice(i-9,i+1).map(b=>b.high).reverse();return 0-w.indexOf(Math.max(...w));}));
 for(let i=30;i<bars.length;i++){assert.ok(r[6][i]===-1?r[5][i]<=closes[i]:r[5][i]>=closes[i]);assert.ok(r[7][i]<=bars[i].low||r[7][i]>=bars[i].high);assert.ok(r[8][i]>=0&&r[8][i]<=100);}
 for(const n of [40,120,250])assert.deepEqual(values(v6+'[st,dir]=ta.supertrend(3,10)\nplot(st)\nplot(ta.sar(.02,.02,.2))',bars.slice(0,n)),[r[5].slice(0,n),r[7].slice(0,n)]);
});
test('barssince, valuewhen, pivots, rising, cumulative and crossing primitives',()=>{
 const r=values(v6+'c=bar_index%5==2\nplot(ta.barssince(c))\nplot(ta.valuewhen(c,bar_index,1))\nplot(ta.cum(1))\nplot(ta.rising(bar_index,3)?1:0)\nplot(ta.change(c)?1:0)');
 assert.deepEqual(r[0].slice(0,9),[undefined,undefined,0,1,2,3,4,0,1]);assert.deepEqual(r[1].slice(6,13),[undefined,2,2,2,2,2,7]);assert.equal(r[2].at(-1),300);assert.deepEqual(r[3].slice(0,5),[0,0,0,1,1]);assert.deepEqual(r[4].slice(0,9),[0,0,1,1,0,0,0,1,1]);
});
test('v5 evaluates both logical operands and integer constants divide to int; v6 is lazy and fractional',()=>{
 const body='f()=>\n    var n=0\n    n+=1\n    n>0\nvar k=0\ng=close<0 and f()\nplot(5/2)\nplot(true and not na(close)?1:0)';
 assert.deepEqual(last(v5+body),[2,1]);assert.deepEqual(last(v6+body),[2.5,1]);
 assert.throws(()=>p.compile(v6+'plot(bar_index ? 1 : 0)'),/does not cast/);assert.equal(last(v5+'plot(bar_index ? 1 : 0)')[0],1);
});
test('string formatting, conversion, regular expressions and bounded text',()=>{
 const text=e=>{const r=p.run(p.compile(v6+'label.new(bar_index,close,'+e+')'),bars.slice(0,1));return r.labels[0].text;};
 for(const [e,x] of [['str.tostring(3.14159,"#.##")','3.14'],['str.tostring(5.0,"#.0")','5.0'],['str.tostring(1234567.891,"#,###.##")','1,234,567.89'],['str.tostring(0.5,"0.00")','0.50'],['str.tostring(12,"000")','012'],['str.tostring(1.0)','1'],['str.tostring(na)','NaN'],['str.tostring(0.12345,format.percent)','0.12%'],['str.format("{0} {1,number,#.#} {2}","x",2.345,true)','x 2.3 true'],['str.upper("ab")+str.replace("aXbX","X","-",1)','ABaXb-'],['str.join(str.split("a,b,c",","),"|")'.replace('str.join(','array.join('),'a|b|c'],['str.match("EURUSD:15","[A-Z]+")','EURUSD'],['str.format_time(timestamp("2026-07-01T12:05:00"),"yyyy-MM-dd HH:mm","America/New_York")','2026-07-01 08:05']])assert.equal(text(e),x,e);
 assert.throws(()=>text('str.match("aaaaaaaaaaaaaaaaaaaaaaaa!","(a|aa)+$")'),/Regular expression is unsupported/);assert.throws(()=>text('str.repeat("abcdefgh",4096)+str.repeat("abcdefgh",4096)'),/String length limit/);
});
test('IANA sessions follow daylight saving and timestamps resolve in their own zone',()=>{
 const hour=3600,row=t=>({time:t/1000,open:1,high:1,low:1,close:1}),at=(y,m,d,h)=>Date.UTC(y,m,d,h);
 const src=v6+'plot(na(time(timeframe.period,"0800-1700","America/New_York"))?0:1)\nplot(na(time("60","0900-1800:23456","Asia/Tokyo"))?0:1)\nplot(hour(time,"Europe/London"))';
 const rows=[...Array.from({length:24},(_,h)=>row(at(2026,0,14,h))),...Array.from({length:24},(_,h)=>row(at(2026,6,15,h)))];const [ny,tk,ld]=values(src,rows,{timeframe:'60'});
 assert.deepEqual(ny.flatMap((v,i)=>v?[i]:[]),[...Array(9)].map((_,i)=>13+i).concat([...Array(9)].map((_,i)=>24+12+i)));assert.deepEqual(tk.slice(0,24).flatMap((v,i)=>v?[i]:[]),[0,1,2,3,4,5,6,7,8]);assert.equal(ld[10],10);assert.equal(ld[34],11);
 assert.deepEqual(last('plot(timestamp("America/New_York",2026,7,1,8,0))\nplot(timestamp("01 Jul 2026 12:00 +0000"))'),[Date.UTC(2026,6,1,12),Date.UTC(2026,6,1,12)]);
});
test('requested contexts: lookahead, gaps, developing live candle, lower timeframe arrays and parameters',()=>{
 const rows=Array.from({length:12},(_,i)=>({time:i*60,open:i,high:i+1,low:i-1,close:i+.5}));
 const q=(a,opt)=>values(v6+'plot(request.security(syminfo.tickerid,"3",'+a+'))',rows,opt)[0];
 assert.deepEqual(q('close'),[undefined,undefined,2.5,2.5,2.5,5.5,5.5,5.5,8.5,8.5,8.5,11.5]);
 assert.deepEqual(q('close,gaps=barmerge.gaps_on'),[undefined,undefined,2.5,undefined,undefined,5.5,undefined,undefined,8.5,undefined,undefined,11.5]);
 assert.deepEqual(q('close[1],lookahead=barmerge.lookahead_on'),[undefined,undefined,undefined,2.5,2.5,2.5,5.5,5.5,5.5,8.5,8.5,8.5]);
 const live=p.start(p.compile(v6+'plot(request.security(syminfo.tickerid,"3",high))'),{timeframe:'1',live:true});live.update(rows.slice(0,11));assert.equal(live.result(0).plots[0].points.at(-1).value,11,'open candle exposes only the developing requested candle');assert.equal(live.result(0).plots[0].points.at(-2).value,9);
 const minute=Array.from({length:15},(_,i)=>({time:i*60,open:i,high:i,low:i,close:i})),five=[0,1,2].map(i=>({time:i*300,open:i*5,high:i*5+4,low:i*5,close:i*5+4})),opt={timeframe:'5',symbol:{ticker:'EURUSD'},securitySeries:new Map([['EURUSD:1',{rows:minute}]])};
 assert.deepEqual(values(v6+'a=request.security_lower_tf(syminfo.tickerid,"1",close)\nplot(a.size())\nplot(a.sum())\nplot(request.security(syminfo.tickerid,"1",close))',five,opt),[[5,5,5],[10,35,60],[4,9,14]]);
 const dependent='avg(src,len)=>\n    s=ta.sma(src,len)\n    request.security(syminfo.tickerid,"3",s)\nx=close*2\nx:=x+1\nplot(avg(x,2))\n[a,b]=request.security(syminfo.tickerid,"3",[open,timeframe.multiplier])\nplot(a)\nplot(b)';
 const [x,a,b]=values(v6+dependent,rows);assert.deepEqual(x.slice(5),[9,9,9,15,15,15,21]);assert.deepEqual(a.slice(2,6),[0,0,0,3]);assert.equal(b[3],3);
 assert.throws(()=>p.run(p.compile(v6+'plot(request.security("GBPUSD","60",close))'),rows),/Line 3, column 6: Authorized symbol history unavailable: GBPUSD 60/);
 try{p.start(p.compile(v6+'plot(request.security("OANDA:GBPUSD","60",close)+request.security(syminfo.tickerid,"D",close))'),{resolve:true,timeframe:'1',symbol:{ticker:'EURUSD'}}).update(rows);assert.fail();}catch(e){assert.deepEqual(e.needSeries,[{symbol:'GBPUSD',timeframe:'60'},{symbol:'EURUSD',timeframe:'D'}]);}
});
test('realtime ticks roll back var state, arrays, objects and drawings; varip persists',()=>{
 const src=v6+'type Z\n    int hits\nvar a=array.new<float>()\nvar z=Z.new(0)\nvar n=0\nvarip t=0\nn+=1\nt+=1\nz.hits+=1\na.push(close)\nline.new(bar_index,low,bar_index,high)\nplot(n)\nplot(a.size()*1000+z.hits)\nplot(t)\nplot(ta.ema(close,5))';
 const g=p.compile(src),s=p.start(g,{live:true,timeframe:'1'});s.update(bars.slice(0,50));
 for(let i=50;i<60;i++)for(const close of [bars[i].open,bars[i].high,bars[i].close]){const u=s.update([...bars.slice(0,i),{...bars[i],close}]);assert.ok(u.from>=i-1,'only the newly closed and open candles recalculate');}
 const r=s.result(0),full=p.run(g,bars.slice(0,60));for(const k of [0,1,3])assert.deepEqual(r.plots[k].points,full.plots[k].points);assert.deepEqual(r.lines.map(l=>[l.x1,l.y1,l.y2]),full.lines.map(l=>[l.x1,l.y1,l.y2]));assert.equal(r.lines.length,50);assert.ok(r.plots[2].points.at(-1).value>full.plots[2].points.at(-1).value);
 const revised=bars.slice(0,60).map(b=>({...b}));revised[20].close+=1;const u=s.update(revised);assert.equal(u.from,0,'a corrected historical candle forces a full recalculation');
});
test('lines, boxes, labels, fills, polylines and tables expose exact final objects and limits',()=>{
 const src='//@version=6\nindicator("D",overlay=true,max_lines_count=5)\nvar b=box.new(0,2,1,1,bgcolor=color.new(color.red,50),text="zone")\nb.set_right(bar_index)\nl=line.new(bar_index,1,bar_index+5,2,color=color.lime,style=line.style_dashed,width=3)\nif bar_index==299\n    lb=label.new(bar_index,high,"tip",style=label.style_label_left,tooltip="more")\n    lb.set_text(lb.get_text()+"!")\n    k=line.new(0,0,1,1)\n    line.delete(k)\n    linefill.new(l,l[1],color.new(color.blue,80))\n    polyline.new(array.from(chart.point.from_index(1,2),chart.point.from_index(3,4)),closed=true)\nvar t=table.new(position.top_right,2,2,bgcolor=#101010)\nif barstate.islast\n    t.cell(0,0,"A",text_color=color.white)\n    t.cell(1,1,"B")\n    t.merge_cells(0,0,1,0)\nplot(line.all.size())';
 const r=p.run(p.compile(src),bars);assert.equal(r.boxes.length,1);assert.equal(r.boxes[0].right,299);assert.equal(r.boxes[0].bgcolor,'#f2364580');assert.ok(r.lines.length<=5);assert.equal(r.lines.at(-1).x2,304);assert.equal(r.lines.at(-1).style,'dashed');assert.equal(r.labels[0].text,'tip!');assert.equal(r.linefills.length,1);assert.equal(r.polylines[0].points.length,2);assert.deepEqual(r.tables[0].cells.map(c=>[c.column,c.row,c.text]),[[0,0,'A'],[1,1,'B']]);assert.deepEqual(r.tables[0].merges,[[0,0,1,0]]);
 assert.throws(()=>p.run(p.compile(v6+'t=table.new(position.top_left,1,1)\nt.cell(1,0,"x")'),bars),/cell index out of bounds/);
});
test('shapes, characters, arrows, candles, backgrounds, bar colors and fills carry per-bar data',()=>{
 const r=p.run(p.compile(v6+'u=close>open\nplotshape(u,"Up",shape.triangleup,location.belowbar,color.green,text="U",size=size.small)\nplotchar(not u,char="x",location=location.abovebar)\nplotarrow(close-open)\nplotcandle(open,high,low,close,color=u?color.lime:color.maroon)\nbgcolor(u?color.new(color.green,90):na)\nbarcolor(u?color.white:na)\na=plot(high,style=plot.style_stepline,linewidth=3)\nb=plot(low)\nfill(a,b,color.new(color.blue,90))\nhline(100,"Mid",color.gray,hline.style_dotted)'),bars);
 const up=bars.filter(b=>b.close>b.open).length;assert.equal(r.shapes[0].marks.length,up);assert.equal(r.shapes[0].style,'triangleup');assert.equal(r.shapes[1].marks.length,bars.length-up);assert.ok(r.shapes[2].marks.every(m=>Math.abs(m.value-(bars[m.index].close-bars[m.index].open))<1e-9));assert.equal(r.candles[0].points[7].close,bars[7].close);assert.equal(r.backgrounds[0].colors.filter(Boolean).length,up);assert.equal(r.barColors[0].colors.filter(Boolean).length,up);assert.equal(r.plots[0].style,'stepline');assert.equal(r.plots[0].width,3);assert.deepEqual([r.fills[0].from,r.fills[0].to],[r.plots[0].id,r.plots[1].id]);assert.equal(r.plots[2].lineStyle,'dotted');
});
test('input schema exposes groups, inline rows, tooltips, options and independent overrides',()=>{
 const g=p.compile(v6+'len=input.int(5,"Length",minval=1,maxval=50,step=1,group="Core",inline="a",tooltip="Bars")\nsrc=input.source(hl2,"Source")\nmode=input.string("A","Mode",options=["A","B"])\nflag=input.bool(true,"Show")\nc=input.color(color.red,"Color")\nx=input(2.5)\nLen2=input.int(7,"Length",group="Other")\nplot(mode=="B"?-1:flag?ta.sma(src,len)+x+Len2:0,color=c)');
 assert.deepEqual(g.inputs.map(i=>[i.key,i.type,i.def]),[['Length','int',5],['Source','source','hl2'],['Mode','string','A'],['Show','bool',true],['Color','color','#f23645'],['x','float',2.5],['Length #2','int',7]]);assert.deepEqual([g.inputs[0].group,g.inputs[0].inline,g.inputs[0].tooltip,g.inputs[0].max],['Core','a','Bars',50]);
 const a=p.run(g,bars,{Length:1,Source:'close','Length #2':1}),b=p.run(g,bars,{Mode:'B'});assert.equal(a.plots[0].points.at(-1).value,bars.at(-1).close+3.5);assert.equal(b.plots[0].points.at(-1).value,-1);assert.throws(()=>p.run(g,bars,{Length:51}),/Invalid input override/);assert.throws(()=>p.run(g,bars,{Mode:'C'}),/Invalid input override/);
});
test('alert() and alertcondition events expand placeholders and replace the open candle only',()=>{
 const g=p.compile(v6+'if close>open\n    alert("up "+str.tostring(close),alert.freq_once_per_bar_close)\nalertcondition(close>open,"Up","{{ticker}} {{interval}} at {{close}}")\nplot(close)'),s=p.start(g,{live:true,timeframe:'1',symbol:{ticker:'XAUUSD'}});
 const rows=bars.slice(0,20),up={...bars[20],open:100,high:102,low:99,close:101},down={...up,close:99.5};s.update([...rows,up]);let r=s.result(20);assert.deepEqual(r.alertEvents.map(e=>[e.type,e.message,e.confirmed]),[['alert','up 101',false],['alertcondition','XAUUSD 1 at 101',false]]);s.update([...rows,down]);r=s.result(20);assert.deepEqual(r.alertEvents,[]);
});
const strategy=(head,body,rows)=>p.run(p.compile('//@version=6\nstrategy("S",initial_capital=10000'+head+')\n'+body),rows,{}, {symbol:{ticker:'XAUUSD',mintick:.01}}).strategy,flat=(...o)=>o.map(([open,high,low,close],i)=>({time:i*60,open,high,low,close}));
test('strategy market, limit, stop, bracket exits and intrabar ordering',()=>{
 const rows=flat([100,101,99,100],[100,102,99,101],[101,110,100,108],[108,109,90,95],[95,96,94,95],[95,96,94,95]);
 let r=strategy('','if bar_index==0\n    strategy.entry("L",strategy.long,2)\n    strategy.exit("X","L",limit=107,stop=95)',rows);assert.deepEqual(r.trades.map(t=>[t.entry,t.exit,t.profit,t.exitBar]),[[100,107,14,2]]);
 r=strategy('','if bar_index==0\n    strategy.entry("L",strategy.long)\nstrategy.exit("X","L",loss=800,profit=5000)',rows.map(b=>({...b})));assert.deepEqual(r.trades.map(t=>[t.exit,t.exitBar]),[[92,3]]);
 r=strategy('','if bar_index==1\n    strategy.entry("L",strategy.long,limit=93)\n    strategy.entry("S",strategy.short,stop=92)',rows);assert.deepEqual(r.fills.map(f=>[f.kind,f.price,f.bar]),[['long',93,3],['exit',92,3],['short',92,3]]);
 r=strategy('','if bar_index==0\n    strategy.entry("L",strategy.long)\nif bar_index==1\n    strategy.cancel_all()\n    strategy.order("half",strategy.short,0.5)\nif bar_index==3\n    strategy.close_all()',rows);assert.deepEqual(r.trades.map(t=>[t.qty,t.entry,t.exit]),[[.5,100,101],[.5,100,95]]);
});
test('strategy sizing, pyramiding, commission, slippage, partial and trailing exits',()=>{
 const rows=flat([100,100,100,100],[100,104,100,104],[104,108,104,108],[108,112,108,112],[112,112,106,106],[106,106,104,104],[104,104,104,104]);
 let r=strategy(',pyramiding=2,default_qty_value=3,commission_type=strategy.commission.percent,commission_value=1','if bar_index<4\n    strategy.entry("L",strategy.long)\nif bar_index==4\n    strategy.close("L")',rows);assert.equal(r.closedTrades,2);assert.deepEqual(r.trades.map(t=>t.entry),[100,104]);assert.ok(Math.abs(r.commissionPaid-(3*100+3*104+6*106)*.01)<1e-9);assert.ok(Math.abs(r.netProfit-(3*6+3*2-r.commissionPaid))<1e-9);assert.ok(Math.abs(r.equity-(10000+r.netProfit))<1e-9);
 r=strategy(',slippage=5','if bar_index==0\n    strategy.entry("L",strategy.long)\nif bar_index==2\n    strategy.close("L")',rows.map(b=>({...b,close:b.close+.01,high:b.high+.02})));assert.deepEqual(r.trades.map(t=>[t.entry,t.exit]),[[100.05,107.95]]);
 r=strategy('','if bar_index==0\n    strategy.entry("L",strategy.long,4)\nstrategy.exit("T","L",qty_percent=50,trail_points=500,trail_offset=300)\nif bar_index==4\n    strategy.close_all()',rows.map(b=>({...b,high:b.high+.01})));assert.deepEqual(r.trades.map(t=>t.qty),[2,2]);assert.ok(Math.abs(r.trades[0].exit-109.01)<1e-9,String(r.trades[0].exit));
 r=strategy(',default_qty_type=strategy.percent_of_equity,default_qty_value=50','if bar_index==0\n    strategy.entry("L",strategy.long)',rows);assert.equal(r.openTrades[0].qty,50);assert.equal(r.openPosition,1);assert.equal(r.evaluatedBars,6);assert.ok(r.limitations.length>=3);
 r=strategy('','if bar_index==0\n    strategy.entry("L",strategy.long,1000)',rows);assert.equal(r.fills.length,0,'orders above available margin are rejected in v6');
});
test('strategy state, trade queries and realtime recalculation agree with a full backtest',()=>{
 const src='//@version=6\nstrategy("S",initial_capital=1000,commission_type=strategy.commission.cash_per_order,commission_value=.1)\nf=ta.ema(close,5)\ns=ta.ema(close,13)\nif ta.crossover(f,s)\n    strategy.entry("L",strategy.long)\nif ta.crossunder(f,s)\n    strategy.entry("S",strategy.short)\nplot(strategy.position_size)\nplot(strategy.equity)\nplot(strategy.closedtrades>0?strategy.closedtrades.profit(strategy.closedtrades-1):0)';
 const g=p.compile(src),a=p.run(g,bars),s=p.start(g,{live:true,timeframe:'1'});s.update(bars.slice(0,200));for(let i=200;i<300;i++)for(const c of [bars[i].low,bars[i].close])s.update([...bars.slice(0,i),{...bars[i],close:c}]);const b=s.result(0);
 assert.ok(a.strategy.closedTrades>5);assert.deepEqual(b.strategy.trades,a.strategy.trades);assert.equal(b.strategy.netProfit,a.strategy.netProfit);assert.deepEqual(b.strategy.equityCurve,a.strategy.equityCurve);assert.ok(Math.abs(a.strategy.trades.reduce((x,t)=>x+t.profit,0)-a.strategy.netProfit)<1e-9);assert.equal(a.strategy.evaluatedBars,299);
});
test('resource exhaustion, hostile names and unbounded allocation are contained',()=>{
 const tight={timeLimit:400};assert.throws(()=>p.run(p.compile(v6+'x=0\nwhile true\n    x+=1\nplot(x)'),bars,{},tight),/Line 4, column 1: Execution (time )?limit/);
 assert.throws(()=>p.run(p.compile(v6+'for i=0 to 100000000\n    a=array.new<float>(100000,1)\nplot(close)'),bars,{},{timeLimit:5000}),/Memory limit|Execution/);
 assert.throws(()=>p.run(p.compile(v6+'var a=array.new<float>()\nfor i=0 to 200000\n    a.push(i)\nplot(a.size())'),bars),/Array size limit/);
 for(const s of ['plot(constructor)','plot(close.__proto__)','x=array.new<float>()\nplot(x.constructor)','plot(fetch("x"))','plot(eval("1"))','plot(process.env)','plot(document.cookie)','plot(localStorage.getItem("x"))'])assert.throws(()=>p.compile(v6+s),/Unknown|Unsupported|no field/,s);
 const r=p.run(p.compile(v6+'m=map.new<string,float>()\nm.put("__proto__",5)\nm.put("constructor",6)\nplot(m.get("__proto__")+m.get("constructor"))\nplot(na(m.get("toString"))?1:0)'),bars);assert.equal(r.plots[0].points[0].value,11);assert.equal(r.plots[1].points[0].value,1);assert.equal({}.polluted,undefined);
 const lines=p.run(p.compile(v6+'for i=0 to 5000\n    line.new(i,1,i,2)'),bars.slice(0,20));assert.equal(lines.lines.length,50);
});
test('diagnostics identify line, column and cause; inventory lists supported and refused functions',()=>{
 const bad=(s,m)=>assert.throws(()=>p.compile(v6+s),m,s);
 bad('x=close+\nplot(x)',/Line \d, column \d+/);bad('x="a"+1\nplot(close)',/Line 3, column 6: Operator \+ cannot combine/);bad('plot(ta.sma(close))',/Line 3, column \d+: Missing required parameter length/);bad('plot(ta.sma(close,5,6))',/Too many arguments/);bad('plot(ta.sma(src=close,length=3))',/Unexpected parameter src/);bad('plot(ta.sma("x",3))',/Argument type mismatch/);bad('int x="a"\nplot(close)',/Cannot assign string to int/);bad('x=1\nx=2\nplot(x)',/already declared/);bad('y:=2\nplot(close)',/Unknown or unsupported variable y/);bad('if close>open\nplot(close)',/Expected an indented block/);bad('x="abc\nplot(close)',/Unterminated string/);bad('f(x)=>\n    g := x\nplot(f(1))',/Unknown or unsupported variable g/);bad('g=1\nf(x)=>\n    g := x\n    x\nplot(f(1))',/Cannot modify global variable/);bad('unused(x)=>missing(x)\nplot(close)',/Unsupported function missing/);
 const i=p.inventory();assert.ok(i.functions.length>380);for(const n of ['ta.supertrend','request.security_lower_tf','strategy.exit','matrix.inv','polyline.new'])assert.ok(i.functions.includes(n));assert.ok(i.unsupported['request.financial']&&!i.functions.includes('request.financial'));
});
test('nested request machines charge only the current execution, even after idle time',()=>{
 const src=v6+'f() =>\n    float n = 0\n    for i = 1 to 100\n        n += close\n    n\nplot(request.security(syminfo.tickerid,"3",request.security(syminfo.tickerid,"6",f())))';
 const run=p.start(p.compile(src),{live:true,timeframe:'1',symbol:{ticker:'XAUUSD'}});
 const rows=walk(60);run.update(rows);assert.equal(run.machine.children.size,2);
 const old=run.machine.budget;old.deadline=Date.now()-1;old.next=old.ops;
 const spent=old.ops;rows.at(-1).close+=.01;
 assert.equal(run.update(rows).from,59);assert.equal(old.ops,spent);
 for(const m of run.machine.children.values())assert.equal(m.budget,run.machine.budget);
 assert.equal(run.machine.budget.limit,20000);assert.ok(run.machine.budget.ops>=100);
 const hostile=p.start(p.compile(v6+'f() =>\n    int x = 0\n    while true\n        x += 1\n    x\nplot(request.security(syminfo.tickerid,"3",f()))'),{timeframe:'1',timeLimit:5});
 assert.throws(()=>hostile.update(rows),/time limit/);
});
test('cached HTF extremes roll back, and revisions, gaps and changed trading schedules recalculate',()=>{
 const program=p.compile(v6+'[h,l,c]=request.security(syminfo.tickerid,"15",[high,low,close])\nplot(h)\nplot(l)\nplot(c)\nplot(volume)');
 const opts={timeframe:'1',live:true,symbol:{ticker:'XAUUSD'}},s=p.start(program,opts),rows=walk(299);
 const check=()=>{const u=s.update(rows,opts);assert.deepEqual(s.result().plots,p.run(program,rows,{},opts).plots);return u;};
 check();const cold=s.machine.budget.ops,original={...rows.at(-1)};
 Object.assign(rows.at(-1),{high:2000,low:1});assert.equal(check().from,298);
 assert.ok(s.machine.budget.ops<cold);Object.assign(rows.at(-1),original);check();
 rows[7].volume++;assert.equal(check().from,0);const [gap]=rows.splice(-3,1);check();
 opts.tradingSchedule={closedIntervals:[[gap.time,gap.time+60]]};assert.equal(check().from,0);check();
});
