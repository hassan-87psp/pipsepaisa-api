import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeKrakenTicker,decodeKrakenOHLC,createKrakenSpotCandidate} from '../lib/kraken-spot-candidate.mjs';
const symbol='BTC/USD',time=Date.UTC(2026,0,1,0,2),clock=()=>time+500;
const row=(t)=>[t/1000,'100','110','90','105','102','2.5',3];
const response={error:[],result:{XXBTZUSD:[row(time-60000),row(time)],last:time/1000}};
const ticker={channel:'ticker',type:'update',data:[{symbol,bid:100,ask:102,timestamp:new Date(time).toISOString()}]};
test('ticker validates pair, source, timestamp, bid/ask and rejects snapshots',()=>{
 const [q]=decodeKrakenTicker(ticker,symbol,clock());assert.equal(q.mid,101);assert.equal(q.instrument,'KRAKEN:BTC/USD');assert.equal(q.priceBasis,'midpoint-derived');
 assert.deepEqual(decodeKrakenTicker({...ticker,type:'snapshot'},symbol,clock()),[]);
 assert.deepEqual(decodeKrakenTicker(ticker,symbol,time+20000),[]);
 assert.deepEqual(decodeKrakenTicker({...ticker,data:[{...ticker.data[0],ask:99}]},symbol,clock()),[]);
 assert.deepEqual(decodeKrakenTicker(ticker,'ETH/USD',clock()),[]);
 assert.throws(()=>decodeKrakenTicker(ticker,'XAUUSD',clock()),/Unsupported/);
});
test('OHLC preserves distinct spot identity, volume and uncommitted candle',()=>{
 const rows=decodeKrakenOHLC(response,symbol,'1',clock());assert.equal(rows.length,2);assert.equal(rows[0].isOpen,false);assert.equal(rows[1].isOpen,true);assert.equal(rows[0].actualVolume,2.5);assert.equal(rows[0].instrument,'KRAKEN:BTC/USD');
 assert.throws(()=>decodeKrakenOHLC(response,'ETH/USD','1',clock()),/instrument/);
 assert.throws(()=>decodeKrakenOHLC({error:[],result:{XXBTZUSD:[row(time),row(time-60000)]}},symbol,'1',clock()),/row/);
});
test('history is fail closed by default, verifies rights again and bounds cooldown',async()=>{
 let requests=0,allowed=false,status=200;const adapter=createKrakenSpotCandidate({authorize:()=>allowed,clock,fetcher:async()=>{requests++;return {ok:status===200,status,json:async()=>response};}});
 await assert.rejects(adapter.candles(symbol,'1'),/permission/);assert.equal(requests,0);
 allowed=true;assert.equal((await adapter.candles(symbol,'1',1)).length,1);
 status=429;await assert.rejects(adapter.candles(symbol,'1'),/429/);await assert.rejects(adapter.candles(symbol,'1'),/cooling/);assert.equal(requests,2);
 const revoke=createKrakenSpotCandidate({authorize:()=>allowed,clock,fetcher:async()=>({ok:true,json:async()=>{allowed=false;return response;}})});
 await assert.rejects(revoke.candles(symbol,'1'),/permission/);
});
test('WebSocket candidate requires approval and acknowledgement, cancels and revokes',()=>{
 class Socket extends EventTarget{sent=[];closed=false;send(v){this.sent.push(JSON.parse(v));}close(){this.closed=true;}emit(msg){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(msg)}));}}
 let permitted=false,created=0;const ws=new Socket(),ticks=[],statuses=[];
 const adapter=createKrakenSpotCandidate({authorize:()=>permitted,clock,makeSocket:url=>{assert.equal(url,'wss://ws.kraken.com/v2');created++;return ws;}});
 assert.throws(()=>adapter.subscribe(symbol,{onTick:()=>{}}),/permission/);assert.equal(created,0);
 permitted=true;const stop=adapter.subscribe(symbol,{onTick:q=>ticks.push(q),onStatus:s=>statuses.push(s)});
 ws.dispatchEvent(new Event('open'));assert.equal(ws.sent[0].params.snapshot,false);
 ws.emit(ticker);assert.equal(ticks.length,0);
 ws.emit({method:'subscribe',req_id:1,success:true,result:{channel:'ticker',symbol}});ws.emit(ticker);assert.equal(ticks.length,1);
 permitted=false;ws.emit(ticker);assert.equal(ws.closed,true);assert.equal(ticks.length,1);assert.equal(statuses.at(-1),'error');stop();
});
