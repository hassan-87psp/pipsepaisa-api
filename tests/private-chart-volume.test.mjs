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
