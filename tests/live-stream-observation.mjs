// Observation of the genuine Biquote stream through the real protected renderer. Public market data only.
// Authentication and storage are not exercised. Market closure or provider outage is reported, never simulated.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {renderWorkspace} from '../api/private-chart.mjs';
const origin='https://www.pipsepaisa.com',nonce='live-observation-1234567890',seconds=600;
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:900}});const errors=[];page.on('pageerror',e=>errors.push(e.message));let rest=0;page.on('request',r=>{if(/biquote\.io\/api\/XAUUSD(\?|$)/.test(r.url()))rest++;});
 await page.addInitScript(()=>{const Native=window.WebSocket;if(!Native)return;window.__ws={opened:0,closed:0,ticks:[],paint:[]};window.WebSocket=class extends Native{constructor(...a){super(...a);window.__ws.opened++;this.addEventListener('close',()=>window.__ws.closed++);this.addEventListener('message',e=>{const at=performance.now();for(const raw of String(e.data).split('\x1e')){if(!raw)continue;try{const m=JSON.parse(raw);if(m.target==='ReceiveTick'&&m.arguments?.[0]?.symbol==='XAUUSD'){const q=m.arguments[0];window.__ws.ticks.push({at,id:q.bid+'/'+q.ask,source:Date.parse(q.lastQuoteAt||q.timestamp),provider:Date.parse(q.timestamp),stale:q.stale===true,now:Date.now()});}}catch{}}});}};});
 await page.route(origin+'/__live',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><iframe id="f" sandbox="allow-scripts" style="width:1400px;height:860px;border:0"></iframe>'}));await page.goto(origin+'/__live');
 await page.evaluate(({html,nonce})=>{const f=document.getElementById('f');window.addEventListener('message',e=>{if(e.source!==f.contentWindow||e.data?.nonce!==nonce||e.data.type!=='psp-drawing-ready')return;const c=new MessageChannel();c.port1.onmessage=({data:m})=>c.port1.postMessage({id:m.id,ok:true,...(m.op==='load'?{rows:[]}:{})});f.contentWindow.postMessage({type:'psp-drawing-connect',nonce},'*',[c.port2]);});f.srcdoc=html;},{html:renderWorkspace(origin,nonce),nonce});
 const f=page.frameLocator('#f');await f.locator('#history-status[data-state="available"]').waitFor({state:'attached',timeout:45000});
 const frame=page.frames().find(x=>x!==page.mainFrame());
 await frame.evaluate(()=>{const el=document.getElementById('ohlc');new MutationObserver(()=>window.__ws.paint.push(performance.now())).observe(el,{childList:true,characterData:true,subtree:true});window.__ws.ticks.length=0;});rest=0;
 const direct=await browser.newPage();
 await direct.goto('about:blank');
 await direct.addScriptTag({url:'https://cdn.jsdelivr.net/npm/@microsoft/signalr@8.0.7/dist/browser/signalr.min.js'});
 await direct.evaluate(async()=>{
  const directHub=new signalR.HubConnectionBuilder().withUrl('https://biquote.io/hubs/tick',{withCredentials:false,timeout:8000}).build();
  window.directTicks=[];window.directHub=directHub;
  directHub.on('ReceiveTick',q=>{if(q?.symbol==='XAUUSD')window.directTicks.push({at:performance.now(),source:Date.parse(q.lastQuoteAt||q.timestamp),provider:Date.parse(q.timestamp),stale:q.stale===true,now:Date.now()});});
  await directHub.start();await directHub.invoke('Subscribe',['XAUUSD']);
 });
 const started=new Date().toISOString();
 await frame.evaluate(()=>{
  const status=document.querySelector('#status');window.observationStates=[{t:Date.now(),s:status.textContent}];
  new MutationObserver(()=>{const s=status.textContent;if(window.observationStates.at(-1).s!==s)window.observationStates.push({t:Date.now(),s});}).observe(status,{childList:true,characterData:true,subtree:true});
  window.__ws.ticks.length=0;window.__ws.paint.length=0;
 });
 rest=0;
 await page.waitForTimeout(seconds*1000);
 const directRows=await direct.evaluate(()=>window.directTicks);
 const states=await frame.evaluate(()=>window.observationStates);
 const ended=new Date().toISOString();
 await direct.evaluate(()=>window.directHub.stop());
 const raw=await frame.evaluate(()=>({...window.__ws,status:document.getElementById('status').textContent,last:document.getElementById('ohlc').dataset.close}));
 const stat=a=>{const s=a.filter(Number.isFinite).sort((x,y)=>x-y);return s.length?{n:s.length,median:+s[s.length>>1].toFixed(1),p95:+s[Math.min(s.length-1,Math.floor(s.length*.95))].toFixed(1),max:+s.at(-1).toFixed(1)}:null;};
 const unique=raw.ticks.filter((t,i)=>!i||t.id!==raw.ticks[i-1].id),latency=unique.map(t=>{const p=raw.paint.find(x=>x>=t.at);return p===undefined?NaN:p-t.at;}).filter(x=>x<250);
 const summary=rows=>({count:rows.length,stale:rows.filter(t=>t.stale||t.now-t.source>15000).length,providerAgeMs:stat(rows.map(t=>t.now-t.source)),eventAgeMs:stat(rows.map(t=>t.now-t.provider)),maxSilenceMs:stat(rows.slice(1).map((t,i)=>t.at-rows[i].at)).max});
 console.log('GOLD_FEED_COMPARISON',JSON.stringify({started,ended,seconds,direct:summary(directRows),chartSocket:summary(raw.ticks),displayEnd:raw.status,stateChanges:states.length,states:states.slice(0,60),restQuoteCount:rest,paintMs:stat(latency),sockets:{opened:raw.opened,closed:raw.closed}}));
 assert.ok(directRows.length>5,'No usable direct Gold stream sample');
 const verdict=raw.ticks.length>5?'VERIFIED':raw.status==='Market closed'?'MARKET CLOSED':'NOT VERIFIED';
 console.log('GENUINE_STREAM_OBSERVATION',JSON.stringify({verdict,seconds,transport:raw.opened?'websocket':'none',sockets:{opened:raw.opened,closed:raw.closed},status:raw.status,ticks:raw.ticks.length,ticksPerSecond:+(raw.ticks.length/seconds).toFixed(2),distinctQuotes:unique.length,tickIntervalMs:stat(raw.ticks.slice(1).map((t,i)=>t.at-raw.ticks[i].at)),providerAgeMs:stat(raw.ticks.map(t=>t.now-t.source)),tickToCandlePaintMs:stat(latency),candlePaints:raw.paint.length,restQuotesWhileObserved:rest}));
 assert.deepEqual(errors,[]);if(verdict==='VERIFIED'){assert.equal(raw.opened-raw.closed,1,'exactly one active socket per pane');assert.equal(raw.status,'Live');}
}finally{await browser.close();}
