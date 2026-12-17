import './private-history-collector.test.mjs';
import './private-history-archive.test.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {renderWorkspace} from '../api/private-chart.mjs';
const h=renderWorkspace('https://www.pipsepaisa.com','test-nonce');const start=h.indexOf('const INDICATOR_DEFS='),end=h.indexOf('const trustedIndicators=new Map()',start);assert.ok(start>0&&end>start);const ctx=vm.runInNewContext(h.slice(start,end)+';({calculateIndicator,calculateIndicatorPlots,INDICATOR_DEFS,indicatorPlotDelta,latestSmaPoint})');const calc=ctx.calculateIndicator,plots=ctx.calculateIndicatorPlots;
const rows=[1,2,3,7,5,8].map((close,i)=>({time:i+1,close,high:close+1,low:close-0.5}));const values=(a)=>Array.from(a,p=>p.value);const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' != '+b);
test('SMA, EMA, WMA and Wilder RMA exact seeds, values and insufficient warmup',()=>{assert.deepEqual(values(calc(rows,'SMA',3)),[2,4,5,20/3]);assert.deepEqual(values(calc(rows,'EMA',3)),[2,4.5,4.75,6.375]);close(calc(rows,'WMA',3)[0].value,14/6);close(calc(rows,'RMA',3)[1].value,11/3);assert.equal(calc(rows,'SMA',7).length,0);assert.equal(calc(rows,'EMA',7).length,0);assert.equal(calc(rows,'EMA',3)[0].time,3);});
test('Bollinger population standard deviation, Donchian high/low, momentum, ROC and Williams',()=>{const bb=plots(rows,'Bollinger',3);close(bb[0].points[0].value,2);close(bb[1].points[0].value,2+2*Math.sqrt(2/3));close(bb[2].points[0].value,2-2*Math.sqrt(2/3));const d=plots(rows,'Donchian',3);close(d[1].points[0].value,4);close(d[2].points[0].value,.5);close(calc(rows,'Momentum',3)[0].value,6);close(calc(rows,'ROC',3)[0].value,600);close(calc(rows,'Williams',3)[0].value,-100/3.5);});
test('constant and trending fixture: RSI neutral/up, ATR gap semantics, MACD warmup and all registered plots',()=>{const flat=Array.from({length:100},(_,i)=>({time:i+1,close:10,high:11,low:9})),up=flat.map((r,i)=>({...r,open:9+i,close:10+i,high:11+i,low:9+i,tickVolume:10+i}));assert.equal(calc(flat,'RSI',14)[0].value,50);assert.equal(calc(up,'RSI',14)[0].value,100);assert.equal(calc(flat,'ATR',14)[0].value,2);assert.equal(calc(rows,'ATR',3)[0].time,3);const m=plots(up,'MACD',20);assert.equal(m[0].points[0].time,26);assert.equal(m[1].points[0].time,34);assert.ok(m[2].points.every(p=>Number.isFinite(p.value)));for(const [kind,def] of Object.entries(ctx.INDICATOR_DEFS)){const p=plots(up,kind,14);assert.equal(p.length,def.plots.length);assert.ok(p.every(q=>q.points.every((v,i)=>Number.isFinite(v.value)&&(!i||v.time>q.points[i-1].time))));if(!['StochRSI','Fractals','Swings'].includes(kind))assert.ok(p[0].points.length>0,kind);}});

test('additional indicators: exact pivot, moving averages, directional index and warmup, confirmed extrema',()=>{const q=plots(rows,'Pivot',20);close(q[0].points[0].value,(2+.5+1)/3);close(q[1].points[0].value,2*((2+.5+1)/3)-.5);assert.equal(q[0].points[0].time,2);const ma=plots(rows,'MACross',2);assert.equal(ma[0].points[0].time,2);close(ma[1].points[0].value,3.25);const trend=Array.from({length:100},(_,i)=>({time:i+1,close:100+i,high:101+i,low:99+i}));const adx=plots(trend,'ADX',14);assert.equal(adx[0].points[0].time,28);close(adx[0].points[0].value,100);close(adx[1].points[0].value,50);close(adx[2].points[0].value,0);const fr=[1,2,5,2,1,3,5].map((v,i)=>({time:i+1,close:v,high:v+.5,low:v-.5}));assert.equal(plots(fr.slice(0,4),'Fractals',20)[0].points.length,0);assert.equal(plots(fr.slice(0,5),'Fractals',20)[0].points[0].time,3);assert.equal(plots(fr,'Swings',2)[0].points[0].time,3);const ichi=plots(trend,'Ichimoku',20);assert.equal(ichi[0].points[0].time,9);assert.equal(ichi[1].points[0].time,26);assert.equal(ichi[2].points[0].time,52);assert.equal(ichi[3].points[0].time,78);assert.equal(ichi[4].points.at(-1).time,74);close(ichi[3].points[0].value,125.5);const sar=plots(trend,'SAR',20);assert.equal(sar[0].points[0].time,2);close(sar[0].points[0].value,99);const st=plots(trend,'Supertrend',14);assert.equal(st[0].points[0].time,14);close(st[0].points[0].value,119);const wave=trend.map((r,i)=>{const v=100+10*Math.sin(i*.3);return {...r,close:v,high:v+1,low:v-1};});const sr=plots(wave,'StochRSI',14);assert.ok(sr.every(p=>p.points.length>0&&p.points.every(x=>x.value>=-1e-9&&x.value<=100+1e-9)));});

const geometryStart=h.indexOf('function regressionFit('),geometryEnd=h.indexOf('function drawChartGeometry(',geometryStart);assert.ok(geometryStart>0&&geometryEnd>geometryStart);const geometry=vm.runInNewContext(h.slice(geometryStart,geometryEnd)+';advancedDrawingSegments');
test('advanced Fibonacci time zones, fan and Andrews pitchfork numerical geometry',()=>{const project=p=>({x:p.time,y:200-p.price}),a={time:10,price:100},b={time:20,price:120},c={time:30,price:80};const zones=geometry({kind:'fib-time-zones',points:[a,b]},project,100,200);assert.deepEqual(Array.from(zones,z=>z.a.x),[10,20,30,40,60,90]);const fan=geometry({kind:'fib-fan',points:[a,b]},project,100,200);assert.equal(fan.length,4);close((fan[0].b.y-fan[0].a.y)/(fan[0].b.x-fan[0].a.x),-20*.382/10);const fork=geometry({kind:'pitchfork',points:[a,b,c]},project,100,200);assert.equal(fork.length,4);assert.deepEqual(Array.from(fork.slice(1),v=>v.b.y-v.a.y),[0,0,0]);assert.equal(geometry({kind:'fib-time-zones',points:[a,a]},project,100,200).length,0);});

// Text written by the real painter, through a recording 2D context.
const paintStart=h.indexOf('function positionTradeMetrics('),painter=vm.runInNewContext(h.slice(Math.min(paintStart,geometryStart),h.indexOf('function captureHistoryViewport(',geometryEnd))+';drawChartGeometry');
function painted(row){const texts=[],ctx=new Proxy({},{get:(_,k)=>k==='fillText'?t=>texts.push(t):k==='measureText'?t=>({width:t.length*7}):k==='globalAlpha'?1:()=>{},set:()=>true});painter(ctx,[{id:'x',color:'#2962ff',...row}],p=>({x:p.time,y:400-p.price}),500,.12,500);return texts;}
test('a drawing looks the same before and after its style is stored',()=>{
 const look=style=>{const log=[],ctx=new Proxy({},{get:(_,k)=>k==='measureText'?t=>({width:t.length*7}):k==='globalAlpha'?1:(...a)=>log.push([k,...a]),set:(_,k,v)=>{log.push([k,v]);return true;}}),p=(time,price)=>({time,price});for(const [kind,n] of [['trendline',2],['rectangle',2],['circle',2],['channel',3],['fibonacci',2],['brush',4],['highlighter',4],['note',1],['price-range',2]])painter(ctx,[{id:'x',kind,color:'#2962ff',points:[p(150,100),p(300,200),p(350,150),p(380,180)].slice(0,n),...(style?{style}:{})}],q=>({x:q.time,y:400-q.price}),500,.12,500);return JSON.stringify(log);};
 assert.equal(look(),look({opacity:.12,borderWidth:1,borderStyle:'solid',extension:'none',text:'',locked:false,hidden:false}));});
test('retracement counts from the end of the move and extension from the third anchor',()=>{
 const p=(time,price)=>({time,price}),move=[p(150,100),p(300,200)];
 assert.deepEqual(painted({kind:'fibonacci',points:move}),['0 (200)','0.236 (176.4)','0.382 (161.8)','0.5 (150)','0.618 (138.2)','0.786 (121.4)','1 (100)']);
 assert.deepEqual(painted({kind:'fibonacci',points:move,style:{reverse:true,levelLabels:'price'}})[4],'161.8');
 assert.deepEqual(painted({kind:'fibonacci',points:move,style:{levelLabels:'level',levels:[{value:.5,color:'#ffffff',on:true},{value:.7,color:'#ffffff',on:false}]}}),['0.5']);
 assert.deepEqual(painted({kind:'fib-extension',points:[...move,p(350,150)]}).slice(0,3),['0 (150)','0.618 (211.8)','1 (250)']);});
test('info line, view angle, disjoint and flat channel geometry',()=>{const project=p=>({x:p.time,y:200-p.price}),a={time:10,price:100},b={time:20,price:110},c={time:30,price:90};const info=geometry({kind:'info-line',points:[a,b]},project,100,200);assert.equal(info.length,1);assert.match(painted({kind:'info-line',points:[a,b]}).join('|'),/\+10 \(\+10\.00%\)\|10s\|45\.0°/);const angle=geometry({kind:'trend-angle',points:[a,b]},project,100,200);assert.ok(painted({kind:'trend-angle',points:[a,b]}).includes('45.0°'));assert.equal(angle[1].a.y,angle[1].b.y);const disjoint=geometry({kind:'disjoint-channel',points:[a,b,c]},project,100,200);assert.equal(disjoint.length,2);assert.equal(disjoint[1].a.x,30);assert.equal(disjoint[1].b.x,40);close(disjoint[1].b.y-disjoint[1].a.y,disjoint[0].b.y-disjoint[0].a.y);const flat=geometry({kind:'flat-channel',points:[a,b,c]},project,100,200);assert.equal(flat.length,2);assert.equal(flat[1].a.y,110);assert.equal(flat[1].b.y,110);assert.equal(geometry({kind:'disjoint-channel',points:[a,a,c]},project,100,200).length,0);});

test('regression channel fits only selected genuine closes and rejects insufficient coverage',()=>{const project=p=>({x:p.time,y:200-p.price}),points=[{time:10,price:100},{time:40,price:150}],candles=[{time:10,close:100},{time:20,close:102},{time:30,close:101},{time:40,close:105}];const g=geometry({kind:'regression-trend',points},project,100,200,candles);assert.equal(g.length,3);close(g[0].a.y,100.1);close(g[0].b.y,95.9);close(g[0].a.y-g[1].a.y,2*Math.sqrt(1.05));close(g[2].a.y-g[0].a.y,2*Math.sqrt(1.05));assert.equal(geometry({kind:'regression-trend',points:[{time:1,price:100},points[1]]},project,100,200,candles).length,0);assert.equal(geometry({kind:'regression-trend',points},project,100,200,candles.slice(0,2)).length,0);});

test('seven Fibonacci geometries use bounded independent anchors, levels and golden-ratio growth',()=>{const project=p=>({x:p.time,y:200-p.price}),a={time:100,price:100},b={time:120,price:100},c={time:110,price:80},g=(kind,points=[a,b,c])=>geometry({kind,points},project,400,300);const channel=g('fib-channel');assert.equal(channel.length,8);close(channel[0].a.y,100);close(channel[3].a.y,110);close(channel[6].a.y,132.36);assert.ok(channel.every(q=>q.a.y===q.b.y));const circles=g('fib-circles',[a,b]);assert.equal(circles.length,288);close(Math.hypot(circles[0].a.x-100,circles[0].a.y-100),4.72);const arcs=g('fib-arcs',[a,b]);assert.equal(arcs.length,144);close(Math.hypot(arcs[0].a.x-120,arcs[0].a.y-100),4.72);const spiral=g('fib-spiral',[a,b]);assert.equal(spiral.length,96);const r=p=>Math.hypot(p.x-100,p.y-100);close(r(spiral[64].a),20);close(r(spiral[80].a)/r(spiral[64].a),(1+Math.sqrt(5))/2);const wedge=g('fib-wedge');assert.equal(wedge.length,7);close(Math.atan2(wedge[3].b.y-wedge[3].a.y,wedge[3].b.x-wedge[3].a.x),Math.atan2(20,10)/2);const times=g('fib-trend-time');assert.deepEqual(Array.from(times,q=>q.a.x),[110,118,122,130,138,142,150,162,195]);const fan=g('fib-pitchfan');assert.equal(fan.length,8);assert.equal(fan[4].label,'Median');for(const kind of ["fib-channel","fib-circles","fib-spiral","fib-arcs","fib-wedge","fib-trend-time","fib-pitchfan"]){const points={"fib-channel":3,"fib-circles":2,"fib-spiral":2,"fib-arcs":2,"fib-wedge":3,"fib-trend-time":3,"fib-pitchfan":3}[kind]===3?[a,a,a]:[a,a];assert.equal(g(kind,points).length,0,kind);assert.ok(g(kind,{"fib-channel":3,"fib-circles":2,"fib-spiral":2,"fib-arcs":2,"fib-wedge":3,"fib-trend-time":3,"fib-pitchfan":3}[kind]===3?[a,b,c]:[a,b]).every(q=>[q.a.x,q.a.y,q.b.x,q.b.y].every(Number.isFinite)));}});

test('Gann grid, nine anchor-scaled angles and distinct Schiff origins',()=>{const project=p=>({x:p.time,y:200-p.price}),a={time:20,price:100},b={time:60,price:120},c={time:100,price:80},g=(kind,points)=>geometry({kind,points},project,400,400);const box=g('gann-box',[a,b]);assert.equal(box.length,20);close(box[2].a.x,25);close(box[3].a.y,97.5);const fan=g('gann-fan',[a,b]);assert.equal(fan.length,9);assert.equal(fan[4].label,'1×1');for(let i=0;i<9;i++){const q=fan[i],ratios=[1/8,1/4,1/3,1/2,1,2,3,4,8];close((q.b.y-q.a.y)/(q.b.x-q.a.x),-.5*ratios[i]);}const schiff=g('schiff-pitchfork',[a,b,c]),modified=g('modified-schiff',[a,b,c]);assert.equal(schiff.length,4);assert.equal(modified.length,4);close(schiff[1].a.x,20);close(schiff[1].a.y,90);close(modified[1].a.x,40);close(modified[1].a.y,90);for(const fork of [schiff,modified]){const slope=q=>(q.b.y-q.a.y)/(q.b.x-q.a.x);close(slope(fork[1]),slope(fork[2]));close(slope(fork[1]),slope(fork[3]));}for(const [kind,n] of Object.entries({"gann-box":2,"gann-fan":2,"schiff-pitchfork":3,"modified-schiff":3}))assert.equal(g(kind,Array(n).fill(a)).length,0,kind);});

test('anchor-normalized Gann square grid/fans/arcs and inside pitchfork inner/outer rails',()=>{const project=p=>({x:p.time,y:200-p.price}),a={time:20,price:100},b={time:100,price:140},c={time:140,price:80},g=(kind,points)=>geometry({kind,points},project,400,400);const square=g('gann-square',[a,b]);assert.equal(square.length,123);close(square[2].a.x,30);close(square[3].a.y,95);close(square[22].b.x,100);close(square[22].b.y,60);const fork=g('inside-pitchfork',[a,b,c]);assert.equal(fork.length,6);close(fork[1].a.x,60);close(fork[1].a.y,80);const slope=q=>(q.b.y-q.a.y)/(q.b.x-q.a.x);for(const q of fork.slice(2))close(slope(q),slope(fork[1]));assert.equal(g('gann-square',[a,a]).length,0);assert.equal(g('inside-pitchfork',[a,a,a]).length,0);});

test('fixed Gann square captures 144 interval and price-increment dimensions and reuses saved size',()=>{const endpoint=vm.runInNewContext(h.slice(h.indexOf('function fixedSquareEndpoint('),h.indexOf('function advancedDrawingSegments('))+';fixedSquareEndpoint');const a={time:100000,price:2000},b={time:100010,price:2010},end=endpoint(a,b,'5',2);assert.equal(end.time,143200);close(end.price,2001.44);const moved={time:200000,price:2100},next=endpoint(moved,{time:199999,price:2099},'60',3,[a,end]);assert.equal(next.time,156800);close(next.price,2098.56);assert.equal(endpoint(a,b,'invalid',2),null);const project=p=>({x:(p.time-100000)/432,y:200-(p.price-2000)*50}),g=geometry({kind:'gann-fixed-square',points:[a,end]},project,400,400);assert.ok(g.length>=100);});

test('manual Elliott and chart pattern geometry preserves every ordered anchor and labels',()=>{const project=p=>({x:p.time,y:400-p.price}),defs={"elliott-impulse":6,"elliott-correction":4,"elliott-triangle":6,"elliott-double":4,"elliott-triple":6,"xabcd-pattern":5,"abcd-pattern":4,"cypher-pattern":5,"head-shoulders":7,"three-drives":6},points=Array.from({length:7},(_,i)=>({time:20+i*40,price:100+(i%2?20:0)+i})),labels=["0","1","2","3","4","5"],g=(kind,p)=>geometry({kind,points:p},project,500,500);for(const [kind,n] of Object.entries(defs)){const row=points.slice(0,n),segments=g(kind,row),legs=segments.filter(q=>!q.guide);assert.equal(legs.length,n-1,kind);for(let i=0;i<legs.length;i++){assert.equal(legs[i].a.x,row[i].time);assert.equal(legs[i].b.x,row[i+1].time);assert.equal(legs[i].b.y,400-row[i+1].price);assert.ok(legs[i].anchorLabel);}assert.equal(g(kind,row.slice(0,2)).filter(q=>!q.guide).length,1);assert.equal(g(kind,Array(n).fill(points[0])).length,0);}const impulse=g('elliott-impulse',points.slice(0,6));assert.equal(impulse[0].startLabel,labels[0]);assert.deepEqual(Array.from(impulse,q=>q.anchorLabel),labels.slice(1));assert.equal(g('head-shoulders',points).filter(q=>q.guide)[0].label,'Neckline');assert.equal(g('xabcd-pattern',points.slice(0,5)).filter(q=>q.guide).length,4);const swings=[[10,100],[20,200],[30,150],[40,180],[50,120]].map(([time,price])=>({time,price}));assert.deepEqual(Array.from(g('xabcd-pattern',swings).filter(q=>q.guide),q=>q.label),['0.500','0.600','2.000','0.800'],'XB, AC, BD and XD ratios');});

test('three-point arcs and quadratic/cubic curves preserve endpoints and bounded geometry',()=>{const project=p=>({x:p.time,y:400-p.price}),a={time:100,price:100},b={time:150,price:150},c={time:200,price:100},d={time:250,price:150},g=(kind,points)=>geometry({kind,points},project,500,500);const arc=g('arc',[a,b,c]);assert.equal(arc.length,64);close(arc[0].a.x,100);close(arc.at(-1).b.x,200);close(arc[31].b.x,150);close(arc[31].b.y,250);for(const q of arc)close(Math.hypot(q.a.x-150,q.a.y-300),50);const quad=g('curve',[a,b,c]);assert.equal(quad.length,48);close(quad[23].b.x,150);close(quad[23].b.y,275);const cubic=g('double-curve',[a,b,c,d]);assert.equal(cubic.length,64);close(cubic[31].b.x,175);close(cubic[31].b.y,275);close(cubic.at(-1).b.x,250);for(const q of [...arc,...quad,...cubic])assert.ok([q.a.x,q.a.y,q.b.x,q.b.y].every(Number.isFinite));assert.equal(g('arc',[a,a,a]).length,0);});

test('bounded variable paths produce exact line anchors, polygon closure and smooth path endpoints',()=>{const points=[{time:10,price:100},{time:20,price:120},{time:30,price:110},{time:40,price:130}],project=p=>({x:p.time,y:200-p.price}),g=(kind,p=points)=>geometry({kind,points:p},project,500,500);for(const k of ['brush','highlighter','polyline'])assert.equal(g(k).length,3);const polygon=g('polygon');assert.equal(polygon.length,4);close(polygon.at(-1).b.x,10);close(polygon.at(-1).b.y,100);const path=g('path');assert.equal(path.length,18);close(path[0].a.x,10);close(path.at(-1).b.x,40);close(path.at(-1).b.y,70);assert.equal(g('brush',Array.from({length:129},(_,i)=>({time:i+1,price:100}))).length,0);});

test('annotation geometry uses bounded editable text boxes and independent anchors',()=>{const layout=vm.runInNewContext(h.slice(h.indexOf('function annotationGeometry('),h.indexOf('function drawChartGeometry('))+';annotationGeometry'),project=p=>({x:p.time,y:300-p.price}),a={time:100,price:100},b={time:200,price:150};for(const [kind,n] of Object.entries({"note":1,"anchored-text":2,"callout":2,"flag":1,"pin":1})){const g=layout({kind,points:[a,b].slice(0,n),style:{text:'Market note',textSize:14}},project,500,400);assert.equal(g.value,'Market note');assert.equal(g.target.x,n===2?200:100);assert.ok(g.x>=0&&g.y>=0&&g.x+g.w<=500&&g.y+g.h<=400);assert.equal(g.linked,n===2);assert.equal(g.marker,['flag','pin'].includes(kind));}assert.equal(layout({kind:'trendline',points:[a,b]},project,500,400),null);});

test('historical scenario uses only selected closed source bars and shifts real OHLC',()=>{const project=p=>({x:p.time,y:400-p.price}),points=[{time:10,price:100},{time:30,price:110},{time:100,price:200}],candles=[{time:10,open:100,high:110,low:95,close:105},{time:20,open:105,high:115,low:100,close:110},{time:30,open:110,high:120,low:105,close:115},{time:40,open:115,high:125,low:110,close:120}];const g=(kind,p=points,rows=candles)=>geometry({kind,points:p},project,500,500,rows);const bars=g('bars-pattern'),ghost=g('ghost-projection');assert.equal(bars.length,9);assert.equal(ghost.length,2);assert.equal(bars[0].label,'Historical scenario');close(bars[0].a.x,100);close(bars[0].a.y,190);close(bars[0].b.y,205);close(ghost[0].a.y,195);close(ghost.at(-1).b.y,185);assert.equal(g('bars-pattern',[points[0],{time:40,price:120},points[2]]).length,0);assert.equal(g('ghost-projection',points,candles.slice(1)).length,0);const forecast=g('forecast',points.slice(0,2),[]);assert.equal(forecast.length,3);assert.equal(forecast[0].label,'Manual scenario');});

test('drawing session clipboard and group actions are atomic, scoped and undoable',()=>{const start=h.indexOf('const drawingArities='),end=h.indexOf('function mountSessionDrawings(',start);assert.ok(start>0&&end>start);let id=0;const create=vm.runInNewContext(h.slice(start,end)+';createDrawingSession',{crypto:{randomUUID:()=>('test-'+(++id))},document:{getElementById:()=>({textContent:''})}});const s=create();s.open('XAUUSD','1');for(const p of [100,200]){s.select('horizontal');assert.equal(s.add({time:1000,price:p}),true);}const ids=Array.from(s.rows(),r=>r.id);for(const id of ids)s.toggleGroup(id,true);assert.equal(s.copySelection(s.groupIds()),2);const copies=Array.from(s.pasteSelection());assert.equal(copies.length,2);assert.equal(s.rows().length,4);assert.equal(new Set(Array.from(s.rows(),r=>r.id)).size,4);assert.equal(s.applyGroup('lock'),true);assert.ok(s.rows().slice(2).every(r=>r.style.locked));assert.ok(s.rows().slice(0,2).every(r=>!r.style?.locked));s.undo();assert.ok(s.rows().every(r=>!r.style?.locked));s.undo();assert.equal(s.rows().length,2);s.open('EURUSD','1');assert.equal(s.canPaste(),false);assert.equal(s.groupIds().length,0);assert.equal(s.pasteSelection().length,0);});

test('per-tool defaults strip object content and timeframe visibility is opt-in',()=>{const start=h.indexOf('const drawingArities='),end=h.indexOf('function mountSessionDrawings(',start);let id=0;const c=vm.runInNewContext(h.slice(start,end)+';({createDrawingSession,drawingVisible})',{crypto:{randomUUID:()=>('default-'+(++id))},document:{getElementById:()=>({textContent:''})}});const s=c.createDrawingSession();s.open('XAUUSD','1');s.setDefaults({horizontal:{color:'#ff9800',style:{borderWidth:3,hidden:true,text:'private',visibleResolutions:['D']}}});s.select('horizontal');assert.equal(s.add({time:1000,price:2000}),true);const r=s.rows()[0];assert.equal(r.color,'#ff9800');assert.equal(r.style.borderWidth,3);assert.equal(r.style.text,undefined);assert.equal(r.style.hidden,undefined);assert.equal(c.drawingVisible(r,'5'),true);assert.equal(s.patch(r.id,{style:{visibleResolutions:['D']}}),true);assert.equal(c.drawingVisible(s.rows()[0],'5'),false);assert.equal(c.drawingVisible(s.rows()[0],'D'),true);assert.equal(c.drawingVisible({...r,style:{hidden:true}},'D'),false);assert.equal(s.resetDefault(r.id),true);assert.equal(Object.keys(s.getDefaults()).length,0);});

test('coordinate translation preserves all offsets and rejects invalid inputs',()=>{const start=h.indexOf('const drawingArities='),end=h.indexOf('function mountSessionDrawings(',start);const translate=vm.runInNewContext(h.slice(start,end)+';translateDrawingPoints');const p=[{time:1000,price:2000},{time:1300,price:2010}],q=translate(p,60,1.25);assert.equal(q[0].time,1060);assert.equal(q[1].time,1360);close(q[1].price-q[0].price,10);assert.equal(translate(p,-1000,0),null);assert.equal(translate(p,0,-2001),null);assert.equal(translate(p,.5,0),null);});
test('cloud queue coalesces only superseded snapshots, preserves latest dirty state and retries',async()=>{const start=h.indexOf('const arities=Object.freeze('),end=h.indexOf('window.PSPCloudDrawings=',start);assert.ok(start>0&&end>start);const create=vm.runInNewContext(h.slice(start,end)+';createCloudDrawingSession');let writes=[],fail=false,release;const first=new Promise(r=>{release=r});const statuses=[];const client={load:async()=>[],save:async(symbol,resolution,rows)=>{writes.push({symbol,rows});if(writes.length===1)await first;if(fail)throw Error('fixture failed');},close(){}};const session=create({client,onStatus:s=>statuses.push(s)}),row=n=>[{id:'r',kind:'horizontal',points:[{time:1000,price:n}],color:'#2962ff'}];await session.open('XAUUSD','1');const a=session.replace(row(100));await Promise.resolve();const b=session.replace(row(101)),c=session.replace(row(102));release();await Promise.all([a,b,c]);assert.equal(writes.length,2);assert.equal(writes[1].rows[0].points[0].price,102);assert.equal(statuses.at(-1),'Cloud saved');fail=true;await assert.rejects(session.replace(row(103)),/fixture failed/);await session.flush();assert.equal(statuses.at(-1),'Unsaved drawings');assert.equal(session.rows()[0].points[0].price,103);fail=false;await session.retry();assert.equal(writes.at(-1).rows[0].points[0].price,103);assert.equal(statuses.at(-1),'Cloud saved');session.close();});

test('deep chart capacity keeps provider page bounded and preserves 12000 actual fixture rows',async()=>{const start=h.indexOf('const intervals=Object.freeze('),end=h.indexOf('function retryDelayMs(',start);assert.ok(start>0&&end>start);const {createIncrementalEngine,historyCaps,historyRequestCap,reconcileHistory}=vm.runInNewContext(h.slice(start,end)+';({createIncrementalEngine,historyCaps,historyRequestCap,reconcileHistory})');assert.equal(historyRequestCap,1000);assert.equal(historyCaps['1m'],12000);assert.equal(historyCaps['1d'],5000);const engine=createIncrementalEngine({symbol:'XAUUSD',resolution:'1'});const bars=Array.from({length:12000},(_,i)=>({openTime:(i+1)*60000,closeTime:(i+2)*60000-1,open:100,high:101,low:99,close:100,isOpen:false,provider:'biquote',instrument:'BIQUOTE:XAUUSD',providerSymbol:'XAUUSD',symbol:'XAUUSD',resolution:'1'}));engine.replace(bars.slice(-1000));for(let i=11000;i>0;i-=1000)engine.replace(reconcileHistory(engine.rows(),bars.slice(i-1000,i),'1'));assert.equal(engine.rows().length,12000);assert.equal(engine.rows()[0].openTime,60000);assert.equal(engine.rows().at(-1).openTime,720000000);assert.throws(()=>engine.replace([...bars.slice(0,11999),{...bars.at(-1),provider:'other'}]),/Invalid candle history/);assert.equal(engine.rows().length,12000);const a=h.indexOf('function createFrameScheduler('),b=h.indexOf('Object.defineProperty(globalThis,\'PSPChartCore\'',a);const scheduler=vm.runInNewContext(h.slice(a,b)+';createFrameScheduler');let rendered=[];const frame=scheduler({limit:12000,set:v=>rendered=v.slice(),update:()=>{}});frame.reset(bars.map(r=>({time:r.openTime/1000,close:r.close})));assert.equal(frame.size(),12000);assert.equal(frame.findTime(600).time,600);assert.equal(frame.findTime(601),undefined);frame.push({time:720060,close:100});assert.equal(frame.size(),12000);assert.equal(frame.at(0).time,120);assert.equal(rendered.length,12000);assert.equal(rendered.at(-1).time,720060);});

test('historical boundary negative cache expires, separates sources and bounds entries',()=>{
 const start=h.indexOf('function createOlderHistoryCache('),end=h.indexOf('function createLiveChartController(',start);
 assert.ok(start>0&&end>start);
 const create=vm.runInNewContext(h.slice(start,end)+';createOlderHistoryCache');
 let now=1000;const cache=create(()=>now),a=cache.key('XAUUSD','1',60000,'biquote','source-a'),b=cache.key('XAUUSD','1',60000,'biquote','source-b');
 cache.set(a,'unavailable');assert.equal(cache.get(a),'unavailable');assert.equal(cache.get(b),null);
 now+=59999;assert.equal(cache.get(a),'unavailable');now++;assert.equal(cache.get(a),null);
 cache.set(a,'exhausted');now+=299999;assert.equal(cache.get(a),'exhausted');now++;assert.equal(cache.get(a),null);
 cache.set(a,'exhausted');cache.set(a,'loaded');assert.equal(cache.get(a),null);
 cache.set(a,'session-limit');assert.equal(cache.get(a),null);
 cache.set(a,'exhausted');for(let i=0;i<64;i++)cache.set('boundary-'+i,'unavailable');
 assert.equal(cache.get(a),null);assert.equal(cache.get('boundary-63'),'unavailable');
 cache.clear();assert.equal(cache.get('boundary-63'),null);
});

test('history viewport preserves exact visible timestamp and zoom through prepend and trimming',()=>{
 const start=h.indexOf('function captureHistoryViewport('),end=h.indexOf('function createFrameScheduler(',start);
 assert.ok(start>0&&end>start);
 const {captureHistoryViewport:capture,restoreHistoryViewport:restore}=vm.runInNewContext(h.slice(start,end)+';({captureHistoryViewport,restoreHistoryViewport})');
 const frames=times=>({size:()=>times.length,at:i=>({time:times[i]})});
 const initial=frames([100,200,300,400,500,600]);
 const anchor=capture(initial,{from:1.25,to:4.75});assert.equal(anchor.time,400);
 const result=restore(frames([0,50,100,200,300,400,500,600]),anchor);assert.equal(result.from,3.25);assert.equal(result.to,6.75);
 const trimmed=restore(frames([300,400,500,600,700]),anchor);assert.equal(trimmed.from,-.75);assert.equal(trimmed.to,2.75);
 assert.equal(restore(frames([500,600]),anchor),null);
 assert.equal(capture(initial,{from:2,to:1}),null);
 assert.equal(capture(frames([]),{from:0,to:1}),null);
 assert.equal(restore(initial,null),null);
});

test('date backfill stops at coverage, empty page, cancellation, cooldown or three pages',async()=>{
 const start=h.indexOf('async function backfillToDate('),end=h.indexOf('function createOlderHistoryCache(',start);
 assert.ok(start>0&&end>start);
 const run=vm.runInNewContext(h.slice(start,end)+';backfillToDate');
 let earliest=1000,calls=0,active=true,blocked=false;
 const opts={target:800,first:()=>earliest,load:async()=>{calls++;earliest-=100;},current:()=>active,blocked:()=>blocked};
 assert.equal(await run(opts),'covered');assert.equal(calls,2);
 earliest=1000;calls=0;assert.equal(await run({...opts,target:100}),'partial');assert.equal(calls,3);
 earliest=1000;calls=0;assert.equal(await run({...opts,load:async()=>{calls++;}}),'unavailable');assert.equal(calls,1);
 calls=0;blocked=true;assert.equal(await run(opts),'unavailable');assert.equal(calls,0);
 blocked=false;assert.equal(await run({...opts,load:async()=>{calls++;active=false;}}),'cancelled');assert.equal(calls,1);
 active=true;assert.equal(await run({...opts,maxPages:4}),'invalid');
});

test('provider outage failover requires a qualified compatible standby and explicit acceptance',()=>{
 const start=h.indexOf('/* Step 05. Bounded observed quality'),end=h.indexOf('/* Generic chart rendering helpers',start);
 assert.ok(start>0&&end>start);
 const {createSelector}=vm.runInNewContext(h.slice(start,end)+';globalThis.PSPProviderSelection');
 let now=100000;
 const contract={instrument:'TEST:FX',assetClass:'forex',marketType:'spot',contractType:'spot',currency:'USD',quoteBasis:'midpoint-derived',historyBasis:'provider-ohlc',precision:5,session:'24x5'};
 const observation=(p,quality='healthy')=>({provider:p,instrument:p+':FX',quality,sampleCount:40,observationMs:20000,recoveredMs:null,ageMs:10,clockQuality:{confidence:'estimated'},estimatedDelay:{median:10},rolling:{invalid:0,outOfOrder:0,overflow:0,stale:0},uptime:1,completeness:1,history:{available:true,invalid:0,duplicates:0,coverage:1}});
 const candidate=(p,quality='healthy',c=contract)=>({provider:p,instrument:p+':FX',alias:'FX',contract:c,observation:observation(p,quality)});
 let deny=false;
 const s=createSelector({clock:()=>now,mono:()=>now,authorize:x=>!deny||x.provider!=='b'});
 const a=candidate('a'),b=candidate('b');
 assert.equal(s.evaluate(contract,[a]).selected,'a');
 let d=s.evaluate(contract,[candidate('a','stale'),b]);
 assert.equal(d.reason,'qualified-outage-failover');assert.equal(d.selected,'a');assert.equal(d.candidate,'b');assert.equal(d.proposed,true);
 assert.equal(s.commit(contract,d,()=>false),false);
 deny=true;d=s.evaluate(contract,[candidate('a','stale'),b]);assert.equal(d.proposed,false);
 deny=false;d=s.evaluate(contract,[candidate('a','stale'),candidate('b','healthy',{...contract,marketType:'cfd'})]);assert.equal(d.proposed,false);
 d=s.evaluate(contract,[candidate('a','stale'),candidate('b','warming-up')]);assert.equal(d.proposed,false);
 d=s.evaluate(contract,[candidate('a','closed-market'),b]);assert.equal(d.proposed,false);
 d=s.evaluate(contract,[candidate('a','disconnected'),b]);assert.equal(s.commit(contract,d,()=>true),true);
 assert.equal(s.evaluate(contract,[a,b]).selected,'b');
 d=s.evaluate(contract,[a,candidate('b','error')]);assert.equal(d.candidate,'a');assert.equal(s.commit(contract,d,()=>true),true);
 assert.equal(s.evaluate(contract,[a,b]).selected,'a');s.dispose();
});

test('drawing selection follows visible shape boundaries, interiors and extended rays',()=>{
 const start=h.indexOf('function drawingShapeHit('),end=h.indexOf('function drawChartGeometry(',start);
 assert.ok(start>0&&end>start);
 const hit=vm.runInNewContext(h.slice(start,end)+';drawingShapeHit');
 const p=(x,y)=>({x,y}),outline={fillVisible:false},filled={fillVisible:true},none={fillVisible:false,borderVisible:false};
 assert.equal(hit('rotated-rectangle',[p(50,50),p(100,100),p(20,80)],p(105,95),filled,1),false);
 assert.equal(hit('rotated-rectangle',[p(50,50),p(100,100),p(20,80)],p(45,105),filled,1),true);
 assert.equal(hit('circle',[p(50,50),p(90,50)],p(50,50),outline,1),false);
 assert.equal(hit('circle',[p(50,50),p(90,50)],p(50,50),filled,1),true);
 assert.equal(hit('circle',[p(50,50),p(90,50)],p(90,50),outline,1),true);
 assert.equal(hit('ellipse',[p(10,10),p(110,70)],p(12,12),filled,1),false);
 assert.equal(hit('ellipse',[p(10,10),p(110,70)],p(60,40),outline,1),false);
 assert.equal(hit('ellipse',[p(10,10),p(110,70)],p(60,10),outline,1),true);
 const triangle=[p(0,0),p(80,0),p(40,80)];
 assert.equal(hit('triangle',triangle,p(40,25),filled,1),true);
 assert.equal(hit('triangle',triangle,p(40,25),none,1),false);
 assert.equal(hit('polygon',[p(0,0),p(100,0),p(100,100),p(0,100)],p(50,50),filled,1),true);
 assert.equal(hit('ray',[p(10,10),p(20,20)],p(100,100),{},1),true);
 assert.equal(hit('ray',[p(10,10),p(20,20)],p(0,0),{},1),false);
 assert.equal(hit('extended',[p(10,10),p(20,20)],p(0,0),{},1),true);
 assert.equal(hit('extended',[p(10,10),p(20,20)],p(100,50),{},1),false);
});

test('late cloud read cannot replace a newer drawing session for the same key',async()=>{
 const start=h.indexOf('const arities=Object.freeze('),end=h.indexOf('window.PSPCloudDrawings=',start);
 const create=vm.runInNewContext(h.slice(start,end)+';createCloudDrawingSession');
 const reads=[],statuses=[],row=n=>[{id:'r',kind:'horizontal',points:[{time:1000,price:n}],color:'#2962ff'}];
 const session=create({client:{load:()=>new Promise((resolve,reject)=>reads.push({resolve,reject})),save:async()=>{},close(){}},onStatus:s=>statuses.push(s)});
 const a=session.open('XAUUSD','1');await Promise.resolve();
 const b=session.open('XAUUSD','1');await Promise.resolve();
 assert.equal(reads.length,2);reads[1].resolve(row(200));await b;reads[0].resolve(row(100));await a;
 assert.equal(session.rows()[0].points[0].price,200);
 const c=session.open('XAUUSD','1');await Promise.resolve();const d=session.open('XAUUSD','1');await Promise.resolve();
 reads[3].resolve(row(300));await d;reads[2].reject(Error('stale error'));await c;
 assert.equal(session.rows()[0].points[0].price,300);assert.equal(statuses.at(-1),'Cloud saved');session.close();
});
test('empty undo never deletes a restored drawing and remote changes invalidate old undo history',async()=>{
 const start=h.indexOf('const drawingArities='),end=h.indexOf('function mountSessionDrawings(',start);
 const create=vm.runInNewContext(h.slice(start,end)+';createDrawingSession',{crypto:{randomUUID:()=> 'new-id'},document:{getElementById:()=>({textContent:''})}});
 const row=n=>[{id:'saved',kind:'horizontal',points:[{time:1000,price:n}],color:'#2962ff'}];
 let remote=row(100),writes=0;
 const s=create();s.setCloud({open:async()=>JSON.parse(JSON.stringify(remote)),replace:async()=>{writes++;},close(){}});
 s.open('XAUUSD','1');await Promise.resolve();assert.equal(s.ready(),true);
 s.undo();assert.equal(s.rows().length,1);assert.equal(writes,0);
 s.patch('saved',{color:'#ffffff'});assert.equal(writes,1);
 s.open('EURUSD','1');await Promise.resolve();remote=row(200);s.open('XAUUSD','5');await Promise.resolve();
 s.undo();assert.equal(s.rows()[0].points[0].price,200);assert.equal(writes,1);
 s.close();assert.equal(s.ready(),false);assert.equal(s.rows().length,0);
});

test('Aroon, CMO, Vortex and TRIX have independent numerical references and correct warmup',()=>{
 const trend=Array.from({length:50},(_,i)=>({time:i+1,close:100+i,high:101+i,low:99+i}));
 const a=plots(trend,'Aroon',3);assert.equal(a[0].points[0].time,4);close(a[0].points[0].value,100);close(a[1].points[0].value,0);
 const down=trend.map((r,i)=>({time:r.time,close:200-i,high:201-i,low:199-i}));close(plots(down,'Aroon',3)[1].points[0].value,100);
 const cmo=calc(rows,'CMO',3);assert.equal(cmo[0].time,4);close(cmo[0].value,100);close(cmo[1].value,100*(5-2)/7);close(calc(down,'CMO',3)[0].value,-100);
 const vi=plots(trend,'Vortex',3);assert.equal(vi[0].points[0].time,4);close(vi[0].points[0].value,1.5);close(vi[1].points[0].value,.5);
 const tx=calc(trend,'TRIX',3);assert.equal(tx[0].time,8);close(tx[0].value,100/103);
 const flat=trend.map(r=>({...r,close:100,high:100,low:100}));close(calc(flat,'CMO',3)[0].value,0);close(calc(flat,'TRIX',3)[0].value,0);assert.equal(plots(flat,'Vortex',3)[0].points.length,0);
 for(const k of ['Aroon','CMO','Vortex','TRIX'])assert.equal(calc(trend.slice(0,2),k,3).length,0,k);
});

test('opt-in 100k candle capacity keeps 1000-row pages and default live limits',()=>{
 const a=h.indexOf('const intervals=Object.freeze('),b=h.indexOf('function retryDelayMs(',a);
 const {createIncrementalEngine,historyCaps,historyRequestCap,reconcileHistory}=vm.runInNewContext(h.slice(a,b)+';({createIncrementalEngine,historyCaps,historyRequestCap,reconcileHistory})');
 assert.equal(historyRequestCap,1000);assert.equal(historyCaps['1m'],12000);
 const bars=Array.from({length:100000},(_,i)=>({openTime:(i+1)*60000,closeTime:(i+2)*60000-1,open:100,high:101,low:99,close:100,isOpen:false,provider:'biquote',instrument:'BIQUOTE:XAUUSD',providerSymbol:'XAUUSD',symbol:'XAUUSD',resolution:'1'}));
 const e=createIncrementalEngine({symbol:'XAUUSD',resolution:'1',limit:100000});e.replace(bars.slice(-1000));
 for(let i=99000;i>0;i-=1000)e.replace(reconcileHistory(e.rows(),bars.slice(i-1000,i),'1',100000));
 assert.equal(e.rows().length,100000);assert.equal(e.rows()[0].openTime,60000);assert.equal(e.rows().at(-1).openTime,6000000000);
 assert.throws(()=>createIncrementalEngine({symbol:'XAUUSD',resolution:'1',limit:100001}),/Invalid candle limit/);
 const start=h.indexOf('function createFrameScheduler('),end=h.indexOf("Object.defineProperty(globalThis,'PSPChartCore'",start);
 const scheduler=vm.runInNewContext(h.slice(start,end)+';createFrameScheduler');let rendered=[];
 const frame=scheduler({limit:100000,set:v=>rendered=v.slice(),update:()=>{}});
 frame.reset(bars.map(r=>({time:r.openTime/1000,close:r.close})));assert.equal(rendered.length,100000);
 assert.equal(frame.findTime(600).time,600);frame.push({time:6000060,close:100});
 assert.equal(frame.size(),100000);assert.equal(frame.at(0).time,120);assert.equal(rendered.at(-1).time,6000060);
});


test('timeframe refresh skips identical OHLC but repaints corrections and restores only target viewport',()=>{
 const start=h.indexOf('function sameChartHistory('),end=h.indexOf('function createLiveChartController(',start);assert.ok(start>0&&end>start);
 const {sameChartHistory,paintHistory}=vm.runInNewContext(h.slice(start,end)+';({sameChartHistory,paintHistory})');
 const rows=[{openTime:60000,open:100,high:102,low:99,close:101},{openTime:120000,open:101,high:103,low:100,close:102}];
 const refreshed=rows.map(r=>({...r,providerClosed:true}));
 const corrected=[rows[0],{...rows[1],close:103}];
 const calls=[],chart={setCandles:r=>calls.push(['set',r]),refreshCandles:r=>calls.push(['refresh',r]),restoreViewport:v=>calls.push(['viewport',v])};
 assert.equal(sameChartHistory(rows,refreshed),true);assert.equal(paintHistory(chart,refreshed,{sameSeries:true,previous:rows}),'unchanged');assert.equal(calls.length,0);
 assert.equal(sameChartHistory(rows,corrected),false);assert.equal(paintHistory(chart,corrected,{sameSeries:true,previous:rows}),'painted');assert.equal(calls[0][0],'refresh');
 const anchor={time:120,index:1,from:0,to:4};assert.equal(paintHistory(chart,rows,{sameSeries:false,previous:rows,viewport:anchor}),'painted');assert.equal(calls[1][0],'set');assert.equal(calls[2][1],anchor);
 assert.equal(sameChartHistory(rows,rows.slice(1)),false);assert.equal(sameChartHistory(rows,null),false);assert.equal(sameChartHistory(rows,[rows[1],rows[0]]),false);
});


test('drawing snapshots are reused through idle frames and invalidated on each revision',()=>{
 const start=h.indexOf('function createDrawingRevisionCache('),end=h.indexOf('function mountSessionDrawings(',start);assert.ok(start>0&&end>start);
 const create=vm.runInNewContext(h.slice(start,end)+';createDrawingRevisionCache');
 let revision=0,reads=0,rows=[{id:'a',points:[{time:1,price:100}]}];
 const cache=create({revision:()=>revision,rows:()=>{reads++;return rows.map(r=>({...r,points:r.points.map(p=>({...p}))}));}});
 const first=cache();for(let i=0;i<6000;i++)assert.equal(cache(),first);assert.equal(reads,1);
 rows=[{id:'b',points:[{time:2,price:200}]}];revision++;
 assert.notEqual(cache(),first);assert.equal(cache()[0].id,'b');assert.equal(reads,2);
 revision++;rows=[];assert.equal(cache().length,0);assert.equal(reads,3);
});


test('OHLC frame readout coalesces 6000 updates into 60 latest-value paints and cancels stale callbacks',()=>{
 const start=h.indexOf('function createFrameReadout('),end=h.indexOf('function createFrameScheduler(',start);assert.ok(start>=0&&end>start);
 const create=vm.runInNewContext(h.slice(start,end)+';createFrameReadout');
 const jobs=new Map(),renders=[];let id=0;
 const readout=create({render:r=>renders.push(r),request:f=>{jobs.set(++id,f);return id;},cancel:k=>jobs.delete(k)});
 for(let frame=0;frame<60;frame++){for(let i=0;i<100;i++)readout.queue({time:frame,close:i});assert.equal(jobs.size,1);const [key,callback]=jobs.entries().next().value;jobs.delete(key);callback();assert.equal(renders.at(-1).close,99);}
 assert.equal(renders.length,60);
 readout.queue({time:60});const stale=jobs.values().next().value;readout.immediate({time:100});stale();assert.equal(renders.length,61);assert.equal(renders.at(-1).time,100);
 readout.queue({time:101});const afterDispose=jobs.values().next().value;readout.dispose();afterDispose();readout.queue({time:102});assert.equal(renders.length,61);assert.equal(jobs.size,0);
});
test('pointAt uses indexed candle access instead of cloning all history and preserves out-of-range magnet semantics',()=>{
 const start=h.indexOf('function pointAt(x,y,magnet=false)'),end=h.indexOf('function theme(dark)',start);assert.ok(start>0&&end>start);
 const rows=[{time:100,open:10,high:12,low:9,close:11},{time:160,open:11,high:13,low:10,close:12},{time:220,open:12,high:14,low:11,close:13}];
 let spacing=10;const point=vm.runInNewContext(h.slice(start,end)+';pointAt',{paneBounds:()=>({width:100,height:100}),frames:{size:()=>rows.length,at:i=>rows.at(i),snapshot:()=>{throw Error('history clone forbidden');}},chart:{timeScale:()=>({getVisibleLogicalRange:()=>({from:0,to:3}),coordinateToLogical:x=>x/spacing-1,logicalToCoordinate:i=>(i+1)*spacing})},candleSeries:{coordinateToPrice:y=>y,priceToCoordinate:p=>p}});
 assert.equal(point(15,20).time,130);assert.equal(point(15,20).price,20);
 assert.equal(point(20,12,true).price,12);assert.equal(point(20,12,true).time,160);
 assert.equal(point(0,12,true).time,40);assert.equal(point(0,12,true).price,12);
 assert.equal(point(-1,12),null);
 spacing=40;assert.equal(point(60,12,true).time,130,'weak magnet must not jump horizontally across a wide gap');assert.equal(point(60,12,2).time,160,'strong magnet snaps to nearest bar');
});


test('four additional studies use genuine OHLC, exact warmup and denominator guards',()=>{
 const chop=plots(rows,'Choppiness',3)[0].points;
 assert.equal(chop[0].time,3);close(chop[0].value,100*Math.log10(5.5/3.5)/Math.log10(3));
 const elder=plots(rows,'ElderRay',3);close(elder[0].points[0].value,2);close(elder[1].points[0].value,.5);
 assert.deepEqual(values(calc(rows,'TrueRange',3)).slice(0,3),[1.5,2,2]);
 const trend=Array.from({length:100},(_,i)=>({time:i+1,close:100+i,high:101+i,low:99+i}));
 const p=plots(trend,'PPO',20);assert.equal(p[0].points[0].time,26);close(p[0].points[0].value,700/112.5);assert.equal(p[1].points[0].time,34);assert.ok(p[2].points.every(v=>Number.isFinite(v.value)));
 const zero=Array.from({length:40},(_,i)=>({time:i+1,close:10,high:10,low:10}));
 assert.equal(plots(zero,'Choppiness',3)[0].points.length,0);
 assert.equal(Object.keys(ctx.INDICATOR_DEFS).length,37);
});

test('indicator tail updates preserve every earlier point and fall back for history changes',()=>{const prev=[{time:1,value:10},{time:2,value:20}],delta=ctx.indicatorPlotDelta;assert.equal(delta(prev,prev).mode,'unchanged');const changed=[prev[0],{time:2,value:21}];assert.equal(delta(prev,changed).mode,'update');assert.equal(delta(prev,changed).points[0].value,21);const appended=[...changed,{time:3,value:22}];assert.equal(delta(prev,appended).points.length,2);assert.equal(delta(prev,[{time:1,value:99},prev[1]]).mode,'replace');assert.equal(delta(prev,[prev[1]]).mode,'replace');assert.equal(delta(prev,[{time:2,value:20},{time:3,value:30}]).mode,'replace');for(const n of [2,3,5,500]){const data=Array.from({length:1500},(_,i)=>({time:i+1,close:3700+Math.sin(i/10),high:3702,low:3698}));const last=calc(data,'SMA',n).at(-1),fast=ctx.latestSmaPoint(data,n);assert.equal(fast.time,last.time);assert.equal(fast.value,last.value);}assert.equal(ctx.latestSmaPoint(rows,7),null);});

test('bounded finite-window tail calculations equal exact full-history last points',()=>{
 const sample=Array.from({length:1200},(_,i)=>{const v=2000+Math.sin(i*.21)*12+i*.001;return {time:i+1,close:v,open:v-.2,high:v+1,low:v-1};});
 for(const length of [2,14,20,500]){
  const widths={WMA:length,Bollinger:length,Donchian:length,CCI:length,StdDev:length,Momentum:length+1,ROC:length+1,TrueRange:2,Williams:length,Stochastic:length+2,MACross:length*2};
  for(const [kind,width] of Object.entries(widths)){
   const full=plots(sample,kind,length),tail=plots(sample.slice(-width),kind,length);
   for(let i=0;i<full.length;i++){const a=full[i].points.at(-1),b=tail[i].points.at(-1);assert.equal(a?.time,b?.time,kind+' time');assert.equal(a?.value,b?.value,kind+' exact last value');}
  }
 }
});
