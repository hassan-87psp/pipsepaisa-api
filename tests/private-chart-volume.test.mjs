import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../api/private-chart.mjs',import.meta.url),'utf8');
const index=source.indexOf('const TEMPLATE=')+'const TEMPLATE='.length;
const end=source.indexOf(';\nexport function renderWorkspace',index);
const h=JSON.parse(source.slice(index,end));
const code=(a,b)=>h.slice(h.indexOf(a),h.indexOf(b,h.indexOf(a)));
const {normalizeChartCandle}=vm.runInNewContext(code('function normalizeChartCandle(', 'function normalizeChartCandles(')+';({normalizeChartCandle})');
const {calculateIndicatorPlots}=vm.runInNewContext(code('const INDICATOR_DEFS=', 'const trustedIndicators=new Map()')+';({calculateIndicatorPlots})');
const raw={openTime:1700000000000,open:10,high:12,low:9,close:11};
test('Pine/chart normalization preserves only confirmed provider tick counts',()=>{
 assert.equal(normalizeChartCandle({...raw,volumeType:'tick',tickVolume:120}).volume,120);
 assert.equal(normalizeChartCandle({...raw,volumeType:'local-observation',volume:99}).volume,undefined);
 assert.equal(normalizeChartCandle({...raw,volumeType:'unknown',volume:99}).volume,undefined);
 assert.equal(normalizeChartCandle({...raw,volumeType:'local-observation',volume:999,providerReportedVolumeType:'tick',providerReportedTickVolume:42}).volume,42);
 assert.equal(normalizeChartCandle({...raw,volumeType:'tick',tickVolume:0}).volume,0);
});
test('volume histogram uses reported counts and MA refuses missing observations',()=>{
 const ticks=[10,20,null,40,60];
 const rows=ticks.map((tickVolume,i)=>({time:i+1,open:i%2?12:10,close:11,tickVolume}));
 const [hist,ma]=calculateIndicatorPlots(rows,'Volume',2);
 assert.deepEqual(Array.from(hist.points,p=>p.value),[10,20,40,60]);
 assert.deepEqual(Array.from(hist.points,p=>p.color),['#089981','#f23645','#f23645','#089981']);
 assert.deepEqual(Array.from(ma.points,p=>[p.time,p.value]),[[2,15],[5,50]]);
});
test('embedded chart scripts are syntactically valid without starting the DOM',()=>{
 for(const m of h.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)){if(m[1]&&m[1]!=='__PINE_RUNTIME__')new vm.Script(m[1]);}
});

const aggregate=vm.runInNewContext(code('const intervals=Object.freeze(', 'function bar(row,interval)')+';aggregateGoldNative',{PSPMarketData:{TF:{W:'W1',M:'MN1'}}});
test('derived H2 sums only complete compatible native tick volumes',()=>{
 const hour=3600000,base=Date.UTC(2024,1,26);
 const rows=[10,20].map((tickVolume,i)=>({provider:'biquote',symbol:'XAUUSD',instrument:'BIQUOTE:XAUUSD',providerSymbol:'XAUUSD',resolution:'60',priceBasis:'provider-ohlc',source:'fixture',openTime:base+i*hour,closeTime:base+(i+1)*hour-1,open:10,high:12,low:9,close:11,isOpen:false,providerClosed:true,volumeType:'tick',tickVolume}));
 assert.equal(aggregate(rows,'120',base+2*hour)[0].tickVolume,30);
 assert.equal(aggregate(rows.slice(1),'120',base+2*hour)[0].tickVolume,null);
 assert.equal(aggregate([{...rows[0],volumeType:'unknown'},rows[1]],'120',base+2*hour)[0].tickVolume,null);
 assert.throws(()=>aggregate([rows[0],rows[0]],'120',base+2*hour),/Invalid native/);
});
test('closed provider revision with unchanged OHLC replaces tick volume once',()=>{
 const calendar=vm.runInNewContext(code('const intervals=Object.freeze(', 'function bar(row,interval)')+code('function reconcileClosedCandle(', 'function retryDelayMs(')+';({reconcileClosedCandle})',{PSPMarketData:{TF:{W:'W1',M:'MN1'}}});
 const base=Date.UTC(2024,1,26);const one={provider:'biquote',instrument:'BIQUOTE:XAUUSD',providerSymbol:'XAUUSD',openTime:base,closeTime:base+3600000-1,providerClosed:true,isOpen:false,open:10,high:12,low:9,close:11,volume:0,tickVolume:20,volumeType:'tick'};
 const revised={...one,tickVolume:30};
 const rows=calendar.reconcileClosedCandle([one],revised,'60');
 assert.equal(rows.length,1);assert.equal(rows[0].tickVolume,30);
 assert.equal(calendar.reconcileClosedCandle(rows,revised,'60'),rows);
});

test('volume colors and opacity are applied without altering numerical values',()=>{const rows=[{time:1,open:10,close:11,tickVolume:10},{time:2,open:12,close:11,tickVolume:20}];const [hist,ma]=calculateIndicatorPlots(rows,'Volume',2,{upColor:'#112233',downColor:'#445566',opacity:.5});assert.deepEqual(Array.from(hist.points,p=>[p.color,p.value]),[['rgba(17,34,51,0.5)',10],['rgba(68,85,102,0.5)',20]]);assert.equal(ma.points[0].value,15);});

test('configurable MACD/PPO and channel widths use numerical parameters while preserving defaults',()=>{const rows=[1,2,4,5,9,12,15,20].map((close,i)=>({time:i+1,open:close,high:close+1,low:close-1,close}));const style={parameters:{fast:2,slow:3,signal:2}};const [m,signal,hist]=calculateIndicatorPlots(rows,'MACD',20,style);assert.equal(m.points[0].time,3);assert.ok(Math.abs(m.points[0].value-5/6)<1e-10);assert.equal(signal.points[0].time,4);assert.ok(Math.abs(hist.points[0].value-(m.points[1].value-signal.points[0].value))<1e-10);const [ppo]=calculateIndicatorPlots(rows,'PPO',20,style);assert.ok(Math.abs(ppo.points[0].value-100*(5/6)/(7/3))<1e-10);const [mid,upper,lower]=calculateIndicatorPlots(rows,'Bollinger',3,{parameters:{multiplier:1}});assert.ok(Math.abs(mid.points[0].value-7/3)<1e-10);assert.ok(Math.abs(upper.points[0].value-mid.points[0].value-Math.sqrt(14/9))<1e-10);assert.ok(Math.abs(lower.points[0].value-mid.points[0].value+Math.sqrt(14/9))<1e-10);assert.throws(()=>calculateIndicatorPlots(rows,'MACD',20,{parameters:{fast:8,slow:4}}),/Fast length/);});
test('custom stochastic smooth and Ichimoku displacement honor lookback without fabricated values',()=>{const rows=Array.from({length:12},(_,i)=>({time:i+1,open:i+10,close:i+11,high:i+12,low:i+9}));const [k,d]=calculateIndicatorPlots(rows,'Stochastic',3,{parameters:{smooth:5}});assert.equal(k.points[0].time,3);assert.equal(d.points[0].time,7);assert.ok(Math.abs(d.points[0].value-80)<1e-10);const [conv,base,a,b,lag]=calculateIndicatorPlots(rows,'Ichimoku',20,{parameters:{conversion:2,base:3,span:4,displacement:2}});assert.equal(conv.points[0].time,2);assert.equal(base.points[0].time,3);assert.equal(a.points[0].time,5);assert.equal(b.points[0].time,6);assert.equal(lag.points[0].value,rows[2].close);});

test('sparse recent viewport does not inflate candle widths even with one latest bar',()=>{const rows=Array.from({length:900},(_,i)=>({time:1700000000+i*60+(i===899?10000000:0)}));let range;const width=1278,scale={width:()=>width,options:()=>({rightOffset:8}),setVisibleLogicalRange:r=>{range=r;}};const root={dataset:{},clientWidth:width};const fit=vm.runInNewContext(code('function recentDensity()', 'function captureViewport()')+';fitRecent',{frames:{flush(){},size:()=>rows.length,at:i=>rows.at(i)},chart:{timeScale:()=>scale},root,recentInterval:60});fit();assert.ok(width/(range.to-range.from)<=16.01);assert.equal(Number(root.dataset.recentFrom),rows.at(-1).time);assert.ok(range.from>898&&range.to>899);});

test('volume live tail handles color revision and append in bounded windows, never inventing absent ticks',()=>{const {volumeTailDelta}=vm.runInNewContext(code('function volumeTailDelta(', 'function latestSmaPoint(')+';({volumeTailDelta})');const rows=Array.from({length:10000},(_,i)=>({time:i+1,open:10,close:11,tickVolume:10+i%10}));const length=30,prev=calculateIndicatorPlots(rows,'Volume',length);const next=[...rows.slice(0,-1),{...rows.at(-1),close:9,tickVolume:27},{time:10001,open:10,close:11,tickVolume:32}];const tail=calculateIndicatorPlots(next.slice(-(length+1)),'Volume',length),exact=calculateIndicatorPlots(next,'Volume',length);for(let i=0;i<2;i++){const points=Array.from(prev[i].points),delta=volumeTailDelta(points,tail[i].points,10000);assert.ok(delta.length<=2);for(const p of delta){if(points.at(-1)?.time===p.time)points[points.length-1]=p;else points.push(p);}assert.deepEqual(points,Array.from(exact[i].points));}assert.equal(volumeTailDelta(prev[0].points,[],10000),null);assert.equal(volumeTailDelta(prev[1].points,[],10000),null);assert.deepEqual(Array.from(volumeTailDelta([],[],10000)),[]);});
