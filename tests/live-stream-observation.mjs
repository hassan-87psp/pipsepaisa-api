// Observation of the genuine Biquote stream through the real protected renderer. Public market data only.
// Authentication and storage are not exercised. Market closure or provider outage is reported, never simulated.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {renderWorkspace} from '../api/private-chart.mjs';
const origin='https://www.pipsepaisa.com',nonce='live-observation-1234567890',seconds=45,recoveryBudgetMs=30000;
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:900}});const errors=[];page.on('pageerror',e=>errors.push(e.message));let rest=0;page.on('request',r=>{if(/biquote\.io\/api\/XAUUSD(\?|$)/.test(r.url()))rest++;});
 await page.addInitScript(()=>{const Native=window.WebSocket;if(!Native)return;window.__ws={opened:0,closed:0,peakActive:0,ticks:[],paint:[],accepted:[]};window.WebSocket=class extends Native{constructor(...a){super(...a);window.__ws.opened++;window.__ws.peakActive=Math.max(window.__ws.peakActive,window.__ws.opened-window.__ws.closed);this.addEventListener('close',()=>window.__ws.closed++);this.addEventListener('message',e=>{const at=performance.now();for(const raw of String(e.data).split('\x1e')){if(!raw)continue;try{const m=JSON.parse(raw);if(m.target==='ReceiveTick'&&m.arguments?.[0]?.symbol==='XAUUSD'){const q=m.arguments[0];window.__ws.ticks.push({at,id:q.bid+'/'+q.ask,source:Date.parse(q.lastQuoteAt||q.timestamp),now:Date.now()});}}catch{}}});}};});
 await page.route(origin+'/__live',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><iframe id="f" sandbox="allow-scripts" style="width:1400px;height:860px;border:0"></iframe>'}));await page.goto(origin+'/__live');
 await page.evaluate(({html,nonce})=>{const f=document.getElementById('f');window.addEventListener('message',e=>{if(e.source!==f.contentWindow||e.data?.nonce!==nonce||e.data.type!=='psp-drawing-ready')return;const c=new MessageChannel();c.port1.onmessage=({data:m})=>c.port1.postMessage({id:m.id,ok:true,...(m.op==='load'?{rows:[]}:{})});f.contentWindow.postMessage({type:'psp-drawing-connect',nonce},'*',[c.port2]);});f.srcdoc=html;},{html:renderWorkspace(origin,nonce).replace('onQuote:q=>{observeWorkspaceQuote(q);','onQuote:q=>{if(q.live&&q.transport===\"stream\")globalThis.__ws.accepted.push({at:performance.now(),age:q.ageMs??(Date.now()-q.providerTime)});observeWorkspaceQuote(q);'),nonce});
 const f=page.frameLocator('#f');await f.locator('#history-status[data-state="available"]').waitFor({state:'attached',timeout:45000});
 const frame=page.frames().find(x=>x!==page.mainFrame());
 await frame.evaluate(()=>{const el=document.getElementById('ohlc');new MutationObserver(()=>window.__ws.paint.push(performance.now())).observe(el,{childList:true,characterData:true,subtree:true});window.__ws.ticks.length=0;window.__ws.accepted.length=0;});rest=0;
 await page.waitForTimeout(seconds*1000);
 const read=()=>frame.evaluate(()=>({...window.__ws,status:document.getElementById('status').textContent,now:performance.now(),last:document.getElementById('ohlc').dataset.close}));
 const original=await read();
 const confirmsLive=()=>{const ticks=window.__ws.accepted;return document.getElementById('status').textContent==='Live'&&ticks.length>5&&performance.now()-ticks.at(-1).at<=3500;};
 let recoveryWaitMs=0;
 // A transient provider gap at the exact sample boundary must recover using genuine fresh stream quotes. Never count REST or a stale socket as live.
 if(original.status!=='Market closed'&&(original.status!=='Live'||original.accepted.length<=5||original.now-original.accepted.at(-1).at>3500)){
  const began=performance.now();
  await frame.waitForFunction(confirmsLive,null,{timeout:recoveryBudgetMs}).catch(e=>{if(e.name!=='TimeoutError')throw e;});
  recoveryWaitMs=Math.round(performance.now()-began);
 }
 const raw=await read();
 const stat=a=>{const s=a.filter(Number.isFinite).sort((x,y)=>x-y);return s.length?{n:s.length,median:+s[s.length>>1].toFixed(1),p95:+s[Math.min(s.length-1,Math.floor(s.length*.95))].toFixed(1),max:+s.at(-1).toFixed(1)}:null;};
 const unique=raw.ticks.filter((t,i)=>!i||t.id!==raw.ticks[i-1].id),latency=unique.map(t=>{const p=raw.paint.find(x=>x>=t.at);return p===undefined?NaN:p-t.at;}).filter(x=>x<250);
 const verified=raw.status==='Live'&&unique.length>5&&raw.accepted.length>5&&raw.now-raw.accepted.at(-1).at<=3500;
 const verdict=verified?'VERIFIED':raw.status==='Market closed'&&!raw.accepted.length?'MARKET CLOSED':'NOT VERIFIED';
 console.log('GENUINE_STREAM_OBSERVATION',JSON.stringify({verdict,seconds,recoveryWaitMs,initialEnd:original.status,acceptedStreamQuotes:raw.accepted.length,transport:raw.opened?'websocket':'none',sockets:{opened:raw.opened,closed:raw.closed,peakActive:raw.peakActive},status:raw.status,ticks:raw.ticks.length,ticksPerSecond:+(raw.ticks.length/seconds).toFixed(2),distinctQuotes:unique.length,tickIntervalMs:stat(raw.ticks.slice(1).map((t,i)=>t.at-raw.ticks[i].at)),providerAgeMs:stat(raw.ticks.map(t=>t.now-t.source)),tickToCandlePaintMs:stat(latency),candlePaints:raw.paint.length,restQuotesWhileObserved:rest}));
 assert.deepEqual(errors,[]);
 if(verdict!=='MARKET CLOSED'){
  assert.ok(verified,'Genuine fresh WebSocket quotes and Live status must be verified, including recovery after a provider gap');
  assert.equal(raw.opened-raw.closed,1,'exactly one active socket per pane');
  assert.equal(raw.peakActive,1,'never overlap active sockets per pane');
  assert.ok(raw.accepted.every(q=>q.age>=-10000&&q.age<=15000),'A stale quote was presented as live');
 }
}finally{await browser.close();}
