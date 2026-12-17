import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {renderWorkspace} from '../api/private-chart.mjs';
// Exercise the exact shipped controller, not a parallel reimplementation.
// All numbers below are synthetic fixtures for lifecycle tests only.
function harness({archive=true,initialArchivePrefetch=false,initialCount=1}={}){
 const html=renderWorkspace('https://www.pipsepaisa.com','fixture-1234567890123456');
 const coreStart=html.lastIndexOf("(()=>{'use strict';",html.indexOf('const intervals=Object.freeze'));
 const coreEnd=html.indexOf('})();',html.indexOf("Object.defineProperty(globalThis,'PSPBiquoteCore'"))+5;
 const controllerStart=html.indexOf('async function backfillToDate('),controllerEnd=html.indexOf('// Session-only drawings:',controllerStart);
 assert.ok(coreStart>=0&&coreEnd>coreStart&&controllerEnd>controllerStart);
 let clock=Date.UTC(2026,11,7,6),seq=0;const timers=new Map();
 const ctx=vm.createContext({AbortController,AbortSignal,document:{hidden:false},console,setTimeout:(fn,ms)=>{const id=++seq;timers.set(id,{fn,at:clock+ms});return id;},clearTimeout:id=>timers.delete(id),setInterval:()=>++seq,clearInterval:()=>{}});
 vm.runInContext(html.slice(coreStart,coreEnd),ctx);
 const marketEnd=html.indexOf('})();',html.indexOf("Object.defineProperty(globalThis,'PSPMarketData'"))+5;
 const marketStart=html.lastIndexOf("(()=>{'use strict';",html.indexOf('const TF=Object.freeze'));
 assert.ok(marketStart>=coreEnd&&marketEnd>marketStart);vm.runInContext(html.slice(marketStart,marketEnd),ctx);
 vm.runInContext('const {timeframe,durations,historyCaps,historyRequestCap,createIncrementalEngine,reconcileHistory,reconcileClosedCandle,isFreshQuote}=PSPBiquoteCore;'+html.slice(controllerStart,controllerEnd)+';globalThis.controllerFactory=createLiveChartController;',ctx);
 const requests=[],pending=[],subscriptions=[],paints=[],displays=[],quotes=[],histories=[];let rangeCb,hold=null,olderHold=false,fail=null,blocked=0,archiveMode='empty';const archiveRequests=[],archivePending=[];
 const row=(symbol,resolution,offset=0)=>{const width=ctx.PSPBiquoteCore.durations[ctx.PSPBiquoteCore.timeframe(resolution)],openTime=Math.floor(clock/width)*width-2*width+offset*width;const base=symbol==='XAUUSD'?2500:1.2;return {symbol,resolution,provider:'biquote',instrument:'BIQUOTE:'+symbol,providerSymbol:symbol,openTime,closeTime:openTime+width-1,open:base,high:base+.1,low:base-.1,close:base,volume:1,priceBasis:'provider-ohlc',isOpen:false,providerClosed:true};};
 const feed={candles(symbol,resolution,count,signal,range){const q={symbol,resolution,count,signal,range};requests.push(q);if(fail===resolution)return Promise.reject(Error('fixture network'));if(hold===resolution||range&&olderHold)return new Promise(resolve=>pending.push({q,resolve}));return Promise.resolve(range?[]:Array.from({length:initialCount},(_,i)=>row(symbol,resolution,i-initialCount+1)));},subscribe:async(symbol,o)=>{subscriptions.push({symbol,...o});return async()=>{};},latest:async()=>{throw Error('fixture quote unavailable');},restBlockedUntil:()=>blocked};
 const chart={setCandles:r=>paints.push(Array.from(r)),refreshCandles:r=>paints.push(Array.from(r)),prependCandles:r=>paints.push(Array.from(r)),updateCandle:r=>paints.push([r]),captureViewport:()=>({time:1,index:0,from:0,to:10}),restoreViewport:()=>true,onVisibleRange:f=>{rangeCb=f;return()=>{};}};
 const archiveOlder=archive?((anchor,resolution,limit,signal)=>{const q={anchor,resolution,limit,signal};archiveRequests.push(q);if(['overlap','conflict','missing-overlap'].includes(archiveMode)){const first=row(anchor.symbol,resolution,1-initialCount);if(anchor.openTime===first.openTime)return Promise.reject(Object.assign(Error('boundary'),{code:'ARCHIVE_BOUNDARY'}));const older={...first,openTime:first.openTime-60000,closeTime:first.openTime-1};const match=row(anchor.symbol,resolution,2-initialCount);if(archiveMode==='conflict')match.close+=.01;return Promise.resolve(archiveMode==='missing-overlap'?[older]:[older,match]);}if(archiveMode==='hold')return new Promise(resolve=>archivePending.push({q,resolve}));if(archiveMode==='fail')return Promise.reject(Error('archive fixture failure'));if(archiveMode==='duplicate')return Promise.resolve([anchor]);if(archiveMode==='wrong-source')return Promise.resolve([{...row(anchor.symbol,resolution,-1),provider:'other'}]);if(archiveMode==='older'){const width=ctx.PSPBiquoteCore.durations[ctx.PSPBiquoteCore.timeframe(resolution)];return Promise.resolve([{...anchor,openTime:anchor.openTime-width,closeTime:anchor.openTime-1}]);}return Promise.resolve([]);}):null;
 const controller=ctx.controllerFactory({feed,chart,archiveOlder,initialArchivePrefetch,now:()=>clock,onDisplay:d=>displays.push(d),onQuote:q=>quotes.push(q),onHistory:(state,c)=>histories.push({state,...c})});
 const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
 const advance=async ms=>{clock+=ms;for(const [id,t] of [...timers])if(t.at<=clock){timers.delete(id);void t.fn();}await flush();};
 return {controller,requests,pending,subscriptions,paints,displays,quotes,histories,row,advance,flush,archiveRequests,archivePending,archiveMode:v=>archiveMode=v,range:r=>rangeCb(r),hold:r=>hold=r,older:v=>olderHold=v,fail:r=>fail=r,block:v=>blocked=v,now:()=>clock};
}

async function trigger(h){h.range({from:0,to:50});await h.advance(220);await h.flush();}
test('duplicate boundary and incompatible source are refused; safe retry after cache expiry',async()=>{const h=harness();try{
 await h.controller.open('XAUUSD','1');const before=h.controller.candles()[0].openTime;
 h.archiveMode('duplicate');await trigger(h);assert.equal(h.histories.at(-1).older,'unavailable');assert.equal(h.controller.candles().length,1);
 const n=h.archiveRequests.length;await trigger(h);assert.equal(h.archiveRequests.length,n,'failed boundary retried too soon');
 await h.advance(60001);h.archiveMode('wrong-source');await trigger(h);assert.equal(h.histories.at(-1).older,'unavailable');assert.equal(h.controller.candles()[0].openTime,before);
 await h.advance(60001);h.archiveMode('older');await trigger(h);assert.equal(h.histories.at(-1).older,'loaded');assert.equal(h.controller.candles().length,2);assert.equal(h.controller.candles()[0].openTime,before-60000);assert.equal(h.controller.candles()[1].openTime,before);
 h.archiveMode('empty');await trigger(h);assert.equal(h.histories.at(-1).older,'exhausted');const count=h.archiveRequests.length;await trigger(h);assert.equal(h.archiveRequests.length,count);await h.advance(300001);await trigger(h);assert.equal(h.archiveRequests.length,count+1);
 }finally{await h.controller.dispose();}});
test('archive error and provider fallback error preserve visible history; retry can load after expiry',async()=>{const h=harness();try{
 await h.controller.open('XAUUSD','1');h.archiveMode('fail');h.fail('1');await trigger(h);assert.equal(h.histories.at(-1).older,'unavailable');assert.equal(h.controller.candles().length,1);assert.ok(h.requests.some(x=>x.range));
 await h.advance(60001);h.fail(null);h.archiveMode('older');await trigger(h);assert.equal(h.histories.at(-1).older,'loaded');assert.equal(h.controller.candles().length,2);
 }finally{await h.controller.dispose();}});
test('old symbol, sign-out and chart closure abort actual archive request and discard late response',async()=>{const h=harness();try{
 await h.controller.open('XAUUSD','1');h.archiveMode('hold');await trigger(h);const first=h.archivePending[0];await h.controller.open('EURUSD','1');assert.ok(first.q.signal.aborted);first.resolve([{...first.q.anchor,openTime:first.q.anchor.openTime-60000,closeTime:first.q.anchor.openTime-1}]);await h.flush();assert.ok(h.controller.candles().every(x=>x.symbol==='EURUSD'));
 await trigger(h);const second=h.archivePending.at(-1);h.controller.suspend();assert.ok(second.q.signal.aborted);second.resolve([second.q.anchor]);await h.flush();assert.equal(h.controller.candles().length,0);
 await h.controller.open('XAUUSD','1');await trigger(h);const third=h.archivePending.at(-1);await h.controller.dispose();assert.ok(third.q.signal.aborted);third.resolve([third.q.anchor]);await h.flush();assert.equal(h.controller.candles().length,0);
 }finally{await h.controller.dispose();}});
test('delayed compatible archive prepends without replacing newer live price or closed candle',async()=>{const h=harness();try{
 await h.controller.open('XAUUSD','1');h.archiveMode('hold');await trigger(h);const p=h.archivePending[0],anchor=p.q.anchor,sub=h.subscriptions.at(-1);
 const currentTime=h.now(),q={symbol:'XAUUSD',provider:'biquote',instrument:'BIQUOTE:XAUUSD',providerSymbol:'XAUUSD',priceBasis:'midpoint-derived',time:currentTime,mid:2510,bid:2509,ask:2511,stale:false,marketState:'open',quoteAgeSeconds:0};
 sub.onTick(q);const latest=h.controller.candles().at(-1);assert.equal(latest.close,2510);
 p.resolve([{...anchor,openTime:anchor.openTime-60000,closeTime:anchor.openTime-1}]);await h.flush();const rows=h.controller.candles();assert.equal(rows[0].openTime,anchor.openTime-60000);assert.equal(rows.at(-1).openTime,latest.openTime);assert.equal(rows.at(-1).close,2510);assert.equal(rows.find(x=>x.openTime===anchor.openTime).close,anchor.close);
 }finally{await h.controller.dispose();}});

test('missing first boundary uses exact later overlap and prepends only genuine older fixture rows',async()=>{const h=harness({initialCount:4});try{await h.controller.open('XAUUSD','1');const before=h.controller.candles()[0].openTime;h.archiveMode('overlap');await trigger(h);assert.equal(h.histories.at(-1).older,'loaded');assert.equal(h.controller.candles().length,5);assert.equal(h.controller.candles()[0].openTime,before-60000);assert.equal(h.archiveRequests.length,2);}finally{await h.controller.dispose();}});
test('conflicting or absent extra overlap is not exhaustion and cannot merge',async()=>{for(const mode of ['conflict','missing-overlap']){const h=harness({initialCount:4});try{await h.controller.open('XAUUSD','1');h.archiveMode(mode);await trigger(h);assert.equal(h.histories.at(-1).older,'unavailable');assert.equal(h.controller.candles().length,4);}finally{await h.controller.dispose();}}});
test('initial archive prefetch appends no conflicting live data and preserves viewport path',async()=>{const h=harness({initialCount:4,initialArchivePrefetch:true});try{h.archiveMode('overlap');await h.controller.open('XAUUSD','1');assert.equal(h.controller.candles().length,4);await h.advance(600);assert.equal(h.controller.candles().length,5);assert.equal(h.histories.at(-1).older,'loaded');assert.equal(h.requests.filter(q=>q.range).length,0);}finally{await h.controller.dispose();}});

test('a derived small timeframe is extended from stored native candles only',async()=>{const h=harness();try{
 await h.controller.open('XAUUSD','3');const at=m=>Date.UTC(2026,11,7,5,m);assert.equal(h.controller.candles()[0].openTime,at(54));h.archiveMode('hold');await trigger(h);const p=h.archivePending[0];assert.equal(p.q.resolution,'1');assert.equal(p.q.anchor.openTime,at(58));
 const minute=m=>({...h.row('XAUUSD','1'),openTime:at(m),closeTime:at(m)+59999,open:2000+m,high:2010+m,low:1990+m,close:2001+m,volumeType:'tick',tickVolume:2});p.resolve(Array.from({length:12},(_,i)=>minute(46+i)));await h.flush();
 const rows=h.controller.candles();assert.deepEqual(Array.from(rows,r=>r.openTime),[at(45),at(48),at(51),at(54)]);assert.deepEqual([rows[1].open,rows[1].high,rows[1].low,rows[1].close,rows[1].tickVolume,rows[1].partial],[2048,2060,2038,2051,6,false]);assert.equal(rows[0].partial,true,'05:45 is missing in storage and is marked, not invented');assert.equal(rows[3].close,2057,'the first shown candle is completed');assert.equal(h.histories.at(-1).older,'loaded');
 await trigger(h);const next=h.archivePending[1];assert.equal(next.q.anchor.openTime,at(46),'continues from the oldest native candle');next.resolve([]);await h.flush();assert.equal(h.histories.at(-1).older,'exhausted');await trigger(h);assert.equal(h.archivePending.length,2);
 }finally{await h.controller.dispose();}});
