import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {renderWorkspace} from '../api/private-chart.mjs';
// The shipped connection pool with a controlled provider double.
const html=renderWorkspace('https://www.pipsepaisa.com','fixture-1234567890123456'),start=html.indexOf('function createHubPool('),end=html.indexOf('const hubPool=',start);assert.ok(start>0&&end>start);assert.ok(html.includes('psp-shared-stream-v1'));
const ctx=vm.createContext({setTimeout,clearTimeout,queueMicrotask});vm.runInContext(html.slice(start,end)+';globalThis.api={createHubPool,createRemoteHub};',ctx);const {createHubPool,createRemoteHub}=ctx.api;
const tickOf=symbol=>({symbol,bid:1,ask:2}),wait=ms=>new Promise(r=>setTimeout(r,ms));
function provider(){const hubs=[];let fail=0;class Hub{constructor(){this.handlers={};this.calls=[];this.running=false;hubs.push(this);}on(k,f){this.handlers[k]=f;}onclose(f){this.closed=f;}async start(){await wait(1);if(fail>0){fail--;throw Error('outage');}this.running=true;}async stop(){const was=this.running;this.running=false;if(was)this.closed?.();}async invoke(...a){this.calls.push(JSON.stringify(a));}emit(k,v){if(this.running)this.handlers[k]?.(v);}}
 return {hubs,failNext(n){fail=n;},running:()=>hubs.filter(h=>h.running).length,client:{HubConnectionBuilder:class{withUrl(){return this;}build(){return new Hub();}}}};}
const chart=async(make,symbol='XAUUSD',interval='1m')=>{const c=make(),got=[];c.on('ReceiveTick',v=>got.push(v.symbol));c.on('ReceiveCandle',v=>got.push(v.interval));let closed=0;c.onclose(()=>closed++);await c.start();await c.invoke('Subscribe',[symbol]);await c.invoke('SubscribeCandles',[symbol],interval);return {c,got,closed:()=>closed};};
test('four charts of one symbol use one connection and one subscription each kind',async()=>{
 const p=provider(),pool=createHubPool(p.client,{lingerMs:20}),a=await chart(pool.virtual),b=await chart(pool.virtual),c=await chart(pool.virtual,'XAUUSD','5m'),d=await chart(pool.virtual,'EURUSD');assert.equal(p.hubs.length,1);
 assert.deepEqual(p.hubs[0].calls,['["Subscribe",["XAUUSD"]]','["SubscribeCandles",["XAUUSD"],"1m"]','["SubscribeCandles",["XAUUSD"],"5m"]','["Subscribe",["EURUSD"]]','["SubscribeCandles",["EURUSD"],"1m"]']);
 p.hubs[0].emit('ReceiveTick',tickOf('XAUUSD'));p.hubs[0].emit('ReceiveCandle',{symbol:'XAUUSD',interval:'5m'});assert.deepEqual([a,b,c,d].map(x=>x.got),[['XAUUSD'],['XAUUSD'],['XAUUSD','5m'],[]]);
 await a.c.stop();assert.equal(p.hubs[0].calls.length,5,'others still need it');await b.c.stop();await c.c.stop();assert.ok(p.hubs[0].calls.includes('["Unsubscribe",["XAUUSD"]]'));
 const again=await chart(pool.virtual);assert.equal(p.hubs.length,1,'a quick change reuses the open connection');await again.c.stop();await d.c.stop();await wait(40);assert.equal(p.running(),0,'closed once nobody uses it');});
test('failure reaches every chart and a silent connection is replaced',async()=>{
 const p=provider();let now=1000;const pool=createHubPool(p.client,{clock:()=>now,lingerMs:20});p.failNext(1);await assert.rejects(chart(pool.virtual),/outage/);const a=await chart(pool.virtual),b=await chart(pool.virtual);assert.equal(p.running(),1);
 await p.hubs[1].stop();assert.equal(a.closed(),1);assert.equal(b.closed(),1);await assert.rejects(a.c.invoke('Subscribe',['XAUUSD']),/closed/);
 const c=await chart(pool.virtual);now+=16000;const d=await chart(pool.virtual);assert.equal(c.closed(),1,'told to reconnect');assert.equal(p.running(),1);p.hubs.at(-1).emit('ReceiveTick',tickOf('XAUUSD'));assert.deepEqual(d.got,['XAUUSD']);pool.close();await wait(5);assert.equal(p.running(),0);});
test('another chart frame is served through its port and falls back to its own connection',async()=>{
 const p=provider(),pool=createHubPool(p.client,{lingerMs:20}),own=await chart(pool.virtual),{port1,port2}=new MessageChannel(),frame=provider();pool.serve(port1);
 const second=createHubPool(frame.client),remote=createRemoteHub(second.virtual,Promise.resolve(port2),{waitMs:200}),x=await chart(remote);assert.equal(p.hubs.length,1);assert.equal(frame.hubs.length,0,'no second provider connection');
 p.hubs[0].emit('ReceiveTick',tickOf('XAUUSD'));await wait(10);assert.deepEqual(x.got,['XAUUSD']);assert.deepEqual(own.got,['XAUUSD']);await p.hubs[0].stop();await wait(10);assert.equal(x.closed(),1);
 port1.close();const y=await chart(remote);assert.equal(frame.running(),1,'the first chart is gone, so this one connects itself');frame.hubs[0].emit('ReceiveTick',tickOf('XAUUSD'));assert.deepEqual(y.got,['XAUUSD']);port2.close();second.close();pool.close();});
test('a port accepts only stream requests',async()=>{const p=provider(),pool=createHubPool(p.client),{port1,port2}=new MessageChannel(),replies=[];pool.serve(port1);port2.onmessage=e=>replies.push(e.data);port2.postMessage({id:1,call:1,op:'invoke',name:'DeleteEverything',args:[['XAUUSD']]});port2.postMessage({id:1,call:2,op:'eval'});port2.postMessage('x');await wait(20);assert.deepEqual(replies.map(r=>r.ok),[false,false]);assert.equal(p.hubs.length,0);port1.close();port2.close();});
