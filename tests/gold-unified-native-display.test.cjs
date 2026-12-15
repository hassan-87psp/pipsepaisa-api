const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../api/private-chart.js'),'utf8');
const line=source.split('\n').find(s=>s.startsWith('const TEMPLATE='));
const html=JSON.parse(line.slice(15,-1));
const merge=html.split('\n').find(s=>s.trim().startsWith('function combined(s,live=s.rows)'));
const combine=vm.runInNewContext(merge+'\ncombined');
const row=(openTime,provider,open)=>({openTime,provider,open,high:open+2,low:open-1,close:open+1});
test('unified display preserves whole source bars, native overlap priority, and chronological order',()=>{
 const old=row(1,'owner-upload',100),overlap=row(2,'owner-upload',102),native=row(2,'biquote',201),live=row(3,'biquote',203);
 const state={goldRows:[old,overlap],rows:[native,live]};
 const actual=Array.from(combine(state));
 assert.deepEqual(actual,[old,native,live]);
 assert.deepEqual(state.rows,[native,live]);
 assert.deepEqual(state.goldRows,[old,overlap]);
});
test('central history never puts the chart ahead of its native live engine',()=>{
 const old=row(1,'owner-upload',100),native=row(2,'biquote',201),future=row(3,'biquote',203);
 const state={goldRows:[old,future],rows:[native]};
 assert.deepEqual(Array.from(combine(state)),[old,native]);
 assert.deepEqual(Array.from(combine(state,[native,future])),[old,native,future]);
 assert.equal(combine(state,[]).length,0);
});
test('unified Gold pagination, quote updates and date navigation are wired to the native chart',()=>{
 assert.match(html,/if\(current\(s\)&&unified\(s\)\)\{const loaded=await loadGoldArchive\(s\)/);
 assert.match(html,/chart\.prependCandles\(next\)/);
 assert.match(html,/goldHistory:requestUnifiedGold/);
 assert.match(html,/chart\.updateCandle\(next\)/);
 assert.match(html,/function offerDeepHistory\(s,before\)\{if\(goldHistory&&s.symbol==='XAUUSD'&&goldTarget\(s.resolution\)\)return/);
 assert.doesNotMatch(html,/if\(shown&&valid\(\).*openGoldDeepHistory/);
});

const coreStart=html.indexOf("const intervals=Object.freeze(");
const coreEnd=html.indexOf("function bar(row,interval)",coreStart);
const engineStart=html.indexOf("function applyTick(previous,tick,resolution)");
const engineEnd=html.indexOf("function reconcileHistory(previous",engineStart);
assert.ok(coreStart>=0&&coreEnd>coreStart&&engineStart>=0&&engineEnd>engineStart);
const calendar=vm.runInNewContext(html.slice(coreStart,coreEnd)+html.slice(engineStart,engineEnd)+"\n({candleStart,candleEnd,aggregateGoldNative,createIncrementalEngine})",{PSPMarketData:{TF:{W:'W1',M:'MN1'}}});
const hour=3600000,day=24*hour,base=Date.UTC(2024,1,26);
const nativeRow=(t,res='60',n=0,source='provider-a')=>({openTime:t,closeTime:t+(res==='D'?day:hour)-1,provider:'biquote',instrument:'BIQUOTE:XAUUSD',providerSymbol:'XAUUSD',symbol:'XAUUSD',resolution:res,priceBasis:'provider-ohlc',source,open:100+n,high:104+n,low:99+n,close:102+n,isOpen:false,providerClosed:true,partial:false});
for(const [res,width] of [['120',2],['180',3],['360',6],['480',8],['720',12]]){
 test(res+' aggregates genuine native hours and advances live tick within the same UTC bucket',()=>{
  const rows=Array.from({length:width},(_,i)=>nativeRow(base+i*hour,'60',i));
  const result=calendar.aggregateGoldNative(rows,res,base+width*hour);
  assert.equal(result.length,1);assert.equal(result[0].open,100);assert.equal(result[0].high,103+width);assert.equal(result[0].low,99);assert.equal(result[0].close,101+width);
  assert.equal(result[0].providerClosed,true);assert.equal(result[0].closeTime,base+width*hour-1);
  const engine=calendar.createIncrementalEngine({symbol:'XAUUSD',resolution:res});engine.replace(result);
  const t=base+width*hour+1234,q={provider:'biquote',instrument:'BIQUOTE:XAUUSD',providerSymbol:'XAUUSD',symbol:'XAUUSD',time:t,mid:230,bid:229,ask:231,marketState:'open'};
  const next=engine.ingest(q);assert.equal(next.openTime,base+width*hour);assert.equal(next.closeTime,base+2*width*hour-1);assert.equal(next.close,230);assert.equal(next.isOpen,true);
  assert.equal(engine.ingest({...q,time:t+1000,mid:231}).close,231);
  const incomplete=calendar.aggregateGoldNative(rows.slice(1),res,base+width*hour);
  assert.equal(incomplete[0].providerClosed,false);assert.equal(incomplete[0].partial,true);
  assert.equal(calendar.aggregateGoldNative([rows[0],nativeRow(base+hour,'60',1,'other-source')],res,base+width*hour).length,0);
 });
}
test('W1 starts Monday UTC; MN1 uses real month length and leap year, never a fixed 30-day bucket',()=>{
 const sunday=Date.UTC(2024,1,25,23,59),monday=Date.UTC(2024,1,26);
 assert.equal(calendar.candleStart(sunday,'W'),Date.UTC(2024,1,19));
 assert.equal(calendar.candleStart(monday,'W'),monday);assert.equal(calendar.candleEnd(monday,'W'),Date.UTC(2024,2,4));
 assert.equal(calendar.candleStart(Date.UTC(2024,1,29,23,59),'M'),Date.UTC(2024,1,1));
 assert.equal(calendar.candleEnd(Date.UTC(2024,1,1),'M'),Date.UTC(2024,2,1));
 assert.equal(calendar.candleEnd(Date.UTC(2025,11,1),'M'),Date.UTC(2026,0,1));
 for(const res of ['W','M']){
  const rows=[nativeRow(base,'D',0),nativeRow(base+day,'D',1)];
  const result=calendar.aggregateGoldNative(rows,res,base+day+hour);
  assert.equal(result.length,1);assert.equal(result[0].isOpen,true);assert.equal(result[0].providerClosed,false);
  const engine=calendar.createIncrementalEngine({symbol:'XAUUSD',resolution:res});engine.replace(result);
  const q={provider:'biquote',instrument:'BIQUOTE:XAUUSD',providerSymbol:'XAUUSD',symbol:'XAUUSD',time:base+day+hour,mid:220,marketState:'open'};
  const next=engine.ingest(q);assert.equal(next.openTime,calendar.candleStart(q.time,res));assert.equal(next.close,220);
  assert.equal(calendar.aggregateGoldNative(rows,res,calendar.candleEnd(next.openTime,res))[0].providerClosed,false);
 }
});
test('65,000 genuine display-row fixture remains unique across pagination and live overlap',()=>{
 const goldRows=Array.from({length:52000},(_,i)=>row(i,'owner-upload',100));
 const live=Array.from({length:12000},(_,i)=>row(52000+i,'biquote',200));
 const rows=combine({goldRows,rows:live});
 assert.equal(rows.length,64000);assert.equal(rows[0],goldRows[0]);assert.equal(rows.at(-1),live.at(-1));
 assert.equal(new Set(rows.map(r=>r.openTime)).size,rows.length);
 assert.match(html,/createFrameScheduler\(\{limit:65000/);
});

test('watchlist shares chart connection, never subscribes primary twice, filters unauthorized symbols and stale ticks',async()=>{
 const start=html.indexOf('function createSharedWatchChannel('),end=html.indexOf('function createBiquoteStream(',start);
 assert.ok(start>=0&&end>start);
 const clock=()=>1704067200000;
 const create=vm.runInNewContext(html.slice(start,end)+'\ncreateSharedWatchChannel',{normalizeTick:(raw,symbol)=>raw.symbol===symbol?raw:null,isFreshQuote:(q,now)=>q.time<=now&&now-q.time<=15000});
 const channel=create({clock}),invocations=[],received=[],status=[];
 const conn={invoke:async(method,names)=>invocations.push([method,Array.from(names)])};
 channel.set(['XAUUSD','EURUSD','EURUSD','GBPUSD','UNAPPROVED'],q=>received.push(q),s=>status.push(s));
 const handle=channel.attach(conn,'XAUUSD');await handle.sync();
 assert.deepEqual(invocations,[['Subscribe',['EURUSD','GBPUSD']]]);
 assert.equal(handle.tick({symbol:'EURUSD',time:clock(),mid:1.1,bid:1.09,ask:1.11}),true);
 assert.equal(received.length,1);assert.equal(received[0].provider,'biquote');assert.equal(received[0].transport,'stream');
 handle.tick({symbol:'EURUSD',time:clock()-1000,mid:1.2});handle.tick({symbol:'GBPUSD',time:clock()-20000,mid:1.3});handle.tick({symbol:'UNAPPROVED',time:clock(),mid:1});
 assert.equal(received.length,1);
 channel.set(['XAUUSD','GBPUSD'],q=>received.push(q),s=>status.push(s));await handle.sync();
 assert.deepEqual(invocations.at(-1),['Unsubscribe',['EURUSD']]);
 assert.equal(handle.tick({symbol:'EURUSD',time:clock(),mid:1.1}),false);
 handle.reset();await handle.sync();assert.deepEqual(invocations.at(-1),['Subscribe',['GBPUSD']]);
 handle.close();assert.equal(handle.tick({symbol:'GBPUSD',time:clock(),mid:1.2}),false);
 const next=channel.attach(conn,'GBPUSD');await next.sync();assert.deepEqual(invocations.at(-1),['Subscribe',['XAUUSD']]);next.close();
});

const simStart=html.indexOf('function runSmaStrategy('),simEnd=html.indexOf('function simRows()',simStart);
const sim=vm.runInNewContext(html.slice(simStart,simEnd)+'\n({runSmaStrategy,paperFillPrice,paperNet})');
test('strategy uses only next observed open after a close signal, charges both sides and never forces an end fill',()=>{
 const closes=[10,9,8,12,13,7,6,5],rows=closes.map((close,i)=>({openTime:1704067200000+i*60000,open:i===4?20:i===6?10:close,close}));
 const params={fast:2,slow:3,capital:1000,feeBps:0,slipBps:0};
 const r=sim.runSmaStrategy(rows,params);assert.equal(r.trades.length,1);assert.equal(r.trades[0].entryTime,rows[4].openTime);assert.equal(r.trades[0].entry,20);assert.equal(r.trades[0].exitTime,rows[6].openTime);assert.equal(r.trades[0].exit,10);assert.equal(r.equity,500);assert.equal(r.returnPct,-50);
 const costs=sim.runSmaStrategy(rows,{...params,feeBps:10,slipBps:10});assert.ok(costs.equity<r.equity);
 const open=sim.runSmaStrategy(rows.slice(0,5),params);assert.equal(open.trades.length,0);assert.equal(open.open,true);assert.equal(open.equity,650);
 assert.throws(()=>sim.runSmaStrategy(rows,{...params,fast:3}),/Invalid/);assert.throws(()=>sim.runSmaStrategy(rows.slice().reverse(),params),/unordered/);
});
test('paper fills use exact streamed ask and bid, disallow stale/rest/unknown-market and compute fee-aware P/L',()=>{
 const now=1704067200000,q={provider:'biquote',transport:'stream',live:true,marketState:'open',providerTime:now,received:now,bid:99,ask:100};
 assert.equal(sim.paperFillPrice(q,'buy',now),100);assert.equal(sim.paperFillPrice(q,'sell',now),99);
 for(const changed of [{transport:'rest'},{marketState:'closed'},{marketState:null},{providerTime:now-6000},{received:now-6000},{provider:'other'},{ask:98}])assert.equal(sim.paperFillPrice({...q,...changed},'buy',now),null);
 assert.equal(sim.paperNet({side:'long',entry:100,quantity:2,feeBps:0},99),-2);assert.equal(sim.paperNet({side:'short',entry:100,quantity:2,feeBps:0},90),20);assert.ok(Math.abs(sim.paperNet({side:'long',entry:100,quantity:2,feeBps:10},110)-19.58)<1e-9);
});
