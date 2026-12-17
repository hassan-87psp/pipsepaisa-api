import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {renderWorkspace} from '../api/private-chart.mjs';
// Exercise the exact shipped controller, not a parallel reimplementation.
// All numbers below are synthetic fixtures for lifecycle tests only.
function harness({nativeSeed=null,goldHistory=null,onDeepHistory=()=>{},quickGoldStart=false,retain=false,latest=null}={}){
 const html=renderWorkspace('https://www.pipsepaisa.com','fixture-1234567890123456');
 const coreStart=html.lastIndexOf("(()=>{'use strict';",html.indexOf('const intervals=Object.freeze'));
 const coreEnd=html.indexOf('})();',html.indexOf("Object.defineProperty(globalThis,'PSPBiquoteCore'"))+5;
 const controllerStart=html.indexOf('async function backfillToDate('),controllerEnd=html.indexOf('// Session-only drawings:',controllerStart);
 assert.ok(coreStart>=0&&coreEnd>coreStart&&controllerEnd>controllerStart);
 let clock=Date.UTC(2026,11,7,6),seq=0;const timers=new Map();
 const ctx=vm.createContext({PSPMarketData:{TF:{'1':'M1','5':'M5'}},AbortController,AbortSignal,document:{hidden:false},console,setTimeout:(fn,ms)=>{const id=++seq;timers.set(id,{fn,at:clock+ms});return id;},clearTimeout:id=>timers.delete(id),setInterval:()=>++seq,clearInterval:()=>{}});
 vm.runInContext(html.slice(coreStart,coreEnd),ctx);
 vm.runInContext('const {timeframe,durations,historyCaps,historyRequestCap,createIncrementalEngine,reconcileHistory,reconcileClosedCandle,isFreshQuote}=PSPBiquoteCore;'+html.slice(controllerStart,controllerEnd)+';globalThis.controllerFactory=createLiveChartController;',ctx);
 const requests=[],pending=[],subscriptions=[],paints=[],displays=[],quotes=[],histories=[],statuses=[],quoteRequests=[],tailUpdates=[];let viewport={time:1,index:0,from:0,to:10},restored=[],rangeCb,hold=null,olderHold=false,fail=null,blocked=0;
 const row=(symbol,resolution,offset=0)=>{const width=ctx.PSPBiquoteCore.durations[ctx.PSPBiquoteCore.timeframe(resolution)],openTime=Math.floor(clock/width)*width-2*width+offset*width;const base=symbol==='XAUUSD'?2500:1.2;return {symbol,resolution,provider:'biquote',instrument:'BIQUOTE:'+symbol,providerSymbol:symbol,openTime,closeTime:openTime+width-1,open:base,high:base+.1,low:base-.1,close:base,volume:1,priceBasis:'provider-ohlc',isOpen:false,providerClosed:true};};
 const feed={candles(symbol,resolution,count,signal,range){const q={symbol,resolution,count,signal,range};requests.push(q);if(fail===resolution)return Promise.reject(Error('fixture network'));if(hold===resolution||range&&olderHold)return new Promise(resolve=>pending.push({q,resolve}));return Promise.resolve(range?[]:[row(symbol,resolution)]);},subscribe:async(symbol,o)=>{subscriptions.push({symbol,...o});return async()=>{};},latest:async(symbol,signal)=>{quoteRequests.push(signal);if(latest)return latest(symbol,signal);throw Error('fixture quote unavailable');},...(retain?{retain:()=>()=>{}}:{}),restBlockedUntil:()=>blocked};
 const chart={setCandles:r=>paints.push(Array.from(r)),refreshCandles:r=>paints.push(Array.from(r)),prependCandles:r=>paints.push(Array.from(r)),updateCandle:r=>{tailUpdates.push(r);paints.push([r]);},captureViewport:()=>viewport,restoreViewport:v=>{restored.push(v);return true;},onVisibleRange:f=>{rangeCb=f;return()=>{};}};
 const controller=ctx.controllerFactory({feed,chart,nativeSeed,goldHistory,onDeepHistory,quickGoldStart,now:()=>clock,onDisplay:d=>displays.push(d),onQuote:q=>quotes.push(q),onStatus:s=>statuses.push(s.state),onHistory:(state,c)=>histories.push({state,...c})});
 const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
 const advance=async ms=>{clock+=ms;for(const [id,t] of [...timers])if(t.at<=clock){timers.delete(id);void t.fn();}await flush();};
 return {controller,requests,pending,subscriptions,paints,displays,quotes,histories,statuses,quoteRequests,tailUpdates,restored,viewport:v=>viewport=v,row,advance,flush,range:r=>rangeCb(r),hold:r=>hold=r,older:v=>olderHold=v,fail:r=>fail=r,block:v=>blocked=v,now:()=>clock,jump:ms=>{clock+=ms;}};
}
test('bounded idle preload after active display; cached switch, expiry, global budget',async()=>{const h=harness();try{
 await h.controller.open('XAUUSD','1');assert.equal(h.requests.length,1);assert.equal(h.displays.at(-1).resolution,'1');const painted=h.paints.length;
 await h.advance(1800);assert.equal(h.requests.length,2);assert.equal(h.requests[1].resolution,'5');assert.equal(h.displays.at(-1).resolution,'1');assert.equal(h.paints.length,painted,'preload repainted active chart');
 await h.controller.open('XAUUSD','5');assert.equal(h.displays.findLast(d=>d.mode!=='refresh').mode,'memory');await h.advance(1800);assert.equal(h.requests.filter(q=>q.resolution==='60').length,1);
 await h.controller.open('EURUSD','1');const n=h.requests.length;await h.advance(1800);assert.equal(h.requests.length,n,'minute preload budget');
 await h.advance(31000);await h.controller.open('XAUUSD','5');assert.equal(h.displays.findLast(d=>d.mode!=='refresh').mode,'provider','expired cache reused');
 }finally{await h.controller.dispose();}});
test('obsolete background, live and earlier requests cannot replace next series; suspend clears cache',async()=>{const h=harness();try{
 await h.controller.open('XAUUSD','1');h.hold('5');await h.advance(1800);const background=h.pending[0];assert.equal(background.q.resolution,'5');
 const old=h.subscriptions.at(-1);await h.controller.open('EURUSD','1');assert.ok(background.q.signal.aborted);background.resolve([h.row('XAUUSD','5')]);await h.flush();
 old.onTick({symbol:'XAUUSD',time:h.now(),mid:2500,provider:'biquote'});assert.ok(h.paints.at(-1).every(r=>r.symbol==='EURUSD'));
 h.hold(null);h.older(true);h.range({from:0,to:50});await h.advance(220);const earlier=h.pending.at(-1);assert.ok(earlier.q.range);
 await h.controller.open('EURUSD','15');assert.ok(earlier.q.signal.aborted);earlier.resolve([h.row('EURUSD','1',-1)]);await h.flush();assert.ok(h.paints.at(-1).every(r=>r.resolution==='15'));
 h.controller.suspend();await h.controller.open('EURUSD','1');assert.equal(h.displays.findLast(d=>d.mode!=='refresh').mode,'provider');assert.ok(h.paints.at(-1).every(r=>r.symbol==='EURUSD'));
 }finally{await h.controller.dispose();}});
test('hidden tab and provider cooldown suppress background requests',async()=>{const h=harness();try{await h.controller.open('XAUUSD','1');h.block(h.now()+60000);await h.advance(1800);assert.equal(h.requests.length,1);}finally{await h.controller.dispose();}});

test('recent instrument prefetch reuses common budget and preserves active instrument',async()=>{const h=harness();try{
 await h.controller.open('XAUUSD','1');await h.controller.open('EURUSD','1');const painted=h.paints.length;
 await h.advance(31000);assert.equal(h.requests.at(-1).symbol,'XAUUSD');assert.equal(h.requests.at(-1).resolution,'1');assert.equal(h.paints.length,painted);assert.equal(h.displays.at(-1).symbol,'EURUSD');
 await h.controller.open('XAUUSD','1');assert.equal(h.displays.findLast(d=>d.mode!=='refresh').mode,'memory');
 }finally{await h.controller.dispose();}});

test('reselecting the same series keeps the exact active subscription and pending request; explicit retry restarts',async()=>{const h=harness();try{
 h.hold('1');const initial=h.controller.open('XAUUSD','1');await h.flush();const request=h.pending[0],sub=h.subscriptions.at(-1);assert.ok(request&&sub);const calls=h.requests.length,subs=h.subscriptions.length;
 await h.controller.open('XAUUSD','1');assert.equal(h.requests.length,calls);assert.equal(h.subscriptions.length,subs);assert.equal(request.q.signal.aborted,false);
 request.resolve([h.row('XAUUSD','1')]);await initial;await h.flush();assert.equal(h.displays.at(-1).symbol,'XAUUSD');const painted=h.paints.length;
 await h.controller.open('XAUUSD','1');assert.equal(h.paints.length,painted);assert.equal(h.requests.length,calls);assert.equal(h.subscriptions.length,subs);
 h.hold(null);await h.controller.open('XAUUSD','1',{force:true});assert.ok(request.q.signal.aborted);assert.ok(h.requests.length>calls);assert.equal(h.displays.at(-1).symbol,'XAUUSD');
 }finally{await h.controller.dispose();}});

test('historical same-symbol timeframe switch passes time-based viewport without applying it to another instrument',async()=>{const h=harness();try{
 await h.controller.open('XAUUSD','1');h.viewport({time:1796680000,index:5,from:1,to:9,firstTime:1796679700,lastTime:1796680300,following:false});
 await h.controller.open('XAUUSD','5');assert.equal(h.restored.at(-1).approximate,true);assert.equal(h.restored.at(-1).firstTime,1796679700);const n=h.restored.length;
 await h.controller.open('EURUSD','1');assert.equal(h.restored.length,n);
 }finally{await h.controller.dispose();}});

test('central closed starter paints while provider request is pending, then native provider replaces it atomically',async()=>{
 let h;h=harness({nativeSeed:async(symbol,resolution)=>[h.row(symbol,resolution,-1)]});try{
 h.hold('1');const work=h.controller.open('XAUUSD','1');await h.flush();assert.equal(h.displays.at(-1).mode,'central-snapshot');assert.equal(h.paints.at(-1).length,1);assert.equal(h.requests.length,1);
 const old=h.pending[0];old.resolve([h.row('XAUUSD','1')]);await work;await h.flush();assert.equal(h.paints.at(-1).length,1);assert.equal(h.paints.at(-1)[0].openTime,h.row('XAUUSD','1').openTime);
 }finally{await h.controller.dispose();}
});
test('late starter cannot paint a superseded resolution or replace live provider candles',async()=>{
 let release;const h=harness({nativeSeed:()=>new Promise(r=>{release=r;})});try{
 await h.controller.open('XAUUSD','1');await h.flush();release([h.row('XAUUSD','1',-1)]);await h.flush();assert.equal(h.displays.at(-1).mode,'provider');
 }finally{await h.controller.dispose();}
});

 test('Gold native historical boundary offers deep history without touching the live subscription',async()=>{const offers=[];const h=harness({onDeepHistory:q=>offers.push(q)});try{await h.controller.open('XAUUSD','60');const sub=h.subscriptions.at(-1);h.range({from:0,to:50});await h.advance(220);assert.equal(offers.length,1);assert.equal(offers[0].symbol,'XAUUSD');assert.equal(offers[0].resolution,'60');assert.equal(sub.signal.aborted,false);await h.controller.open('XAUUSD','5');h.range({from:0,to:50});await h.advance(220);assert.equal(offers.length,1);}finally{await h.controller.dispose();}});

test('Gold archives survive switching and 30-second native expiry while remaining owner-session scoped',async()=>{
 let h,archiveCalls=0;
 h=harness({goldHistory:async(symbol,res,target,before,limit,signal)=>{
  assert.equal(symbol,'XAUUSD');assert.equal(target,'H1');assert.ok(limit<=1000);assert.equal(signal.aborted,false);archiveCalls++;
  const old=h.row(symbol,res,-10);
  return {rows:[{...old,provider:'owner-upload',priceBasis:'bid'}],before:null};
 }});
 try{
  await h.controller.open('XAUUSD','60');h.range({from:0,to:50});await h.advance(100);
  assert.equal(archiveCalls,1);const old=h.controller.candles()[0];assert.equal(old.provider,'owner-upload');
  await h.controller.open('XAUUSD','240');h.jump(31000);
  await h.controller.open('XAUUSD','60');assert.equal(h.displays.findLast(d=>d.mode!=='refresh').mode,'memory');
  assert.equal(h.controller.candles()[0].openTime,old.openTime);assert.equal(archiveCalls,1);
  await h.controller.open('XAUUSD','240');h.jump(121000);
  await h.controller.open('XAUUSD','60');assert.equal(h.displays.findLast(d=>d.mode!=='refresh').mode,'provider');
  assert.equal(h.controller.candles()[0].openTime,old.openTime);
  h.controller.suspend();await h.controller.open('XAUUSD','60');assert.equal(h.controller.candles()[0].provider,'biquote');
 }finally{await h.controller.dispose();}
});

test('cold Gold draws the small batch first, then expands; slow M5 retains M1 until ready',async()=>{
 const base=harness(),h=harness({quickGoldStart:true});
 try{
  base.hold('1');const before=base.controller.open('XAUUSD','1');await base.flush();
  assert.equal(base.pending[0].q.count,1000);base.jump(3200);base.pending.shift().resolve([base.row('XAUUSD','1')]);await before;
  h.hold('1');const first=h.controller.open('XAUUSD','1');await h.flush();
  assert.equal(h.pending[0].q.count,50);assert.equal(h.controller.displayed(),null);
  h.jump(600);h.pending.shift().resolve([h.row('XAUUSD','1')]);await first;
  assert.equal(base.displays[0].firstRenderMs,3200);assert.equal(h.displays[0].firstRenderMs,600);assert.equal(h.displays.at(-1).mode,'provider-quick');
  await h.advance(150);assert.equal(h.pending[0].q.count,1000);h.pending.shift().resolve([h.row('XAUUSD','1',-1),h.row('XAUUSD','1')]);await h.flush();assert.equal(h.controller.candles().length,2);
  const painted=h.paints.length;h.hold('5');const switching=h.controller.open('XAUUSD','5');await h.flush();
  assert.equal(h.controller.displayed().resolution,'1');assert.equal(h.paints.length,painted);assert.equal(h.histories.at(-1).state,'loading');assert.equal(h.pending[0].q.resolution,'5');
  h.pending.shift().resolve([h.row('XAUUSD','5')]);await switching;assert.equal(h.controller.displayed().resolution,'5');assert.ok(h.paints.at(-1).every(r=>r.resolution==='5'));
  h.hold(null);await h.controller.open('XAUUSD','1');assert.equal(h.controller.displayed().resolution,'1');
 }finally{await base.controller.dispose();await h.controller.dispose();}
});

test('a quote-only 503 leaves the separate candle request available and backs off quotes',async()=>{
 const html=renderWorkspace('https://www.pipsepaisa.com','fixture-1234567890123456'),start=html.lastIndexOf("(()=>{'use strict';",html.indexOf('const intervals=Object.freeze')),end=html.indexOf('})();',html.indexOf("Object.defineProperty(globalThis,'PSPBiquoteCore'"))+5;
 const ctx=vm.createContext({URLSearchParams,AbortController,AbortSignal});vm.runInContext(html.slice(start,end),ctx);
 let quotes=0,histories=0;const now=Date.UTC(2026,11,17,15);
 const feed=ctx.PSPBiquoteCore.createBiquoteRest({clock:()=>now,fetcher:async url=>{
  if(!url.includes('/ohlc?')){quotes++;return {ok:false,status:503,headers:new Headers()};}
  histories++;return {ok:true,json:async()=>({symbol:'XAUUSD',interval:'1m',bars:[{openTime:new Date(now-60000).toISOString(),open:2500,high:2501,low:2499,close:2500,volume:1,isOpen:false}]})};
 }});
 await assert.rejects(()=>feed.latest('XAUUSD'),{status:503});assert.equal(feed.restBlockedUntil(),0);
 assert.equal((await feed.candles('XAUUSD','1',50)).length,1);
 await assert.rejects(()=>feed.latest('XAUUSD'),{status:503});assert.equal(quotes,1);assert.equal(histories,1);
});

test('fresh native stream cancels obsolete REST and same-symbol switch skips redundant startup REST',async()=>{
 const h=harness({retain:true,latest:(_symbol,signal)=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))});
 const q=(extra={})=>({symbol:'XAUUSD',provider:'biquote',instrument:'BIQUOTE:XAUUSD',providerSymbol:'XAUUSD',priceBasis:'midpoint-derived',time:h.now(),mid:2500,bid:2499.9,ask:2500.1,marketState:'open',quoteAgeSeconds:0,...extra});
 try{
  await h.controller.open('XAUUSD','1');assert.equal(h.quoteRequests.length,1);
  h.subscriptions.at(-1).onTick(q({time:h.now()-16000}));assert.equal(h.quoteRequests[0].aborted,false,'stale stream must not suppress fallback');
  h.subscriptions.at(-1).onTick(q());await h.flush();assert.equal(h.quoteRequests[0].aborted,true);assert.equal(h.statuses.at(-1),'live');
  await h.controller.open('XAUUSD','5');assert.equal(h.quoteRequests.length,1);
  h.subscriptions.at(-1).onTick(q());assert.equal(h.statuses.at(-1),'live');
  await h.controller.open('EURUSD','5');assert.equal(h.quoteRequests.length,2,'different symbol keeps immediate fallback');
 }finally{await h.controller.dispose();}
});

test('provider OHLC tail revisions update in place; append still reconciles whole series',async()=>{
 const h=harness();try{
  await h.controller.open('XAUUSD','1');
  const start=h.paints.length,tail=h.row('XAUUSD','1');
  const revised={...tail,high:2503,close:2502};
  h.subscriptions.at(-1).onCandle(revised);
  assert.equal(h.paints.length,start+1);assert.equal(h.tailUpdates.length,1);assert.equal(h.paints.at(-1).length,1);
  const result=h.controller.candles().at(-1);assert.deepEqual([result.open,result.high,result.low,result.close],[2500,2503,2499.9,2502]);
  assert.equal(result.correctionProvenance,'provider-closed-candle-revision');
  assert.equal(result.providerClosed,true);
  h.subscriptions.at(-1).onCandle(revised);assert.equal(h.paints.length,start+1,'identical close was redrawn');
  h.subscriptions.at(-1).onCandle(h.row('XAUUSD','1',1));assert.equal(h.tailUpdates.length,1);assert.equal(h.paints.at(-1).length,2);
 }finally{await h.controller.dispose();}
});
