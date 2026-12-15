import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {mkdir} from 'node:fs/promises';
import {renderWorkspace} from '../api/private-chart.js';
import access from '../lib/private-chart-access.cjs';
const {createHandler}=access;
const nonce='fixture-owner-1234567890',origin='https://www.pipsepaisa.com';
function response(){return{code:0,body:null,headers:{},setHeader(k,v){this.headers[k]=v},status(v){this.code=v;return this},json(v){this.body=v;return this},end(){return this}}}
const handler=createHandler({authorize:async h=>h==='Bearer fixture.owner.token',workspace:renderWorkspace});
for(const [header,expected] of [['Bearer fixture.other.token',403],['',401],['Bearer fixture.owner.token',200]]){
 const res=response();await handler({method:'POST',headers:{origin,authorization:header},body:{mode:'workspace',nonce}},res);assert.equal(res.code,expected);if(expected!==200)assert.equal(res.body?.html,undefined);
}
const res=response();await handler({method:'POST',headers:{origin,authorization:'Bearer fixture.owner.token'},body:{mode:'workspace',nonce}},res);
const html=res.body.html.replace("const chart=createPineChart(document.getElementById('chart'));","const chart=createPineChart(document.getElementById('chart'));globalThis.__fixtureChart=chart;");assert.match(html,/psp-drawing-nonce/);assert.doesNotMatch(html,/Bearer fixture.owner.token/);
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:900}});const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('Browser error stack:',e.stack);});
 // Real provider-only observation. No provider routes, fabricated ticks, or price changes.
 const wire={connections:0,active:0,peak:0,subscriptions:[],unsubscriptions:[],ticks:[],closed:0};
 page.on('websocket',ws=>{if(!ws.url().includes('biquote.io'))return;const id=++wire.connections;wire.active++;wire.peak=Math.max(wire.peak,wire.active);
 ws.on('close',()=>{wire.active--;wire.closed++;});
 ws.on('framesent',({payload})=>{for(const p of String(payload).split('\x1e'))try{const m=JSON.parse(p);if(m.target==='Subscribe'||m.target==='Unsubscribe')wire[m.target==='Subscribe'?'subscriptions':'unsubscriptions'].push({id,names:m.arguments?.[0]});}catch{}});
 ws.on('framereceived',({payload})=>{for(const p of String(payload).split('\x1e'))try{const m=JSON.parse(p),v=m.arguments?.[0];if(m.target==='ReceiveTick'&&['EURUSD','XAUUSD'].includes(v?.symbol)){wire.ticks.push({id,received:Date.now(),raw:v});if(wire.ticks.length>4000)wire.ticks.shift();}}catch{}});
 });
 await page.route(origin+'/__private-chart-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><style>body{margin:0;overflow:hidden}</style><iframe id="chartframe" sandbox="allow-scripts allow-popups" allowfullscreen style="display:block;width:100vw;height:100vh;border:0"></iframe>'}));
 await page.goto(origin+'/__private-chart-fixture');
 await page.evaluate(({html,nonce})=>{
  const frame=document.getElementById('chartframe');
  window.addEventListener('message',e=>{
   if(e.origin!=='null'||e.source!==frame.contentWindow||e.data?.nonce!==nonce)return;
   if(e.data.type==='psp-preferences-load')frame.contentWindow.postMessage({type:'psp-preferences-result',nonce,requestId:e.data.requestId,ok:true,value:{version:1,theme:'light'}},'*');
   if(e.data.type==='psp-drawing-ready'){const ch=new MessageChannel();ch.port1.onmessage=({data:m})=>ch.port1.postMessage({id:m.id,ok:true,rows:[]});ch.port1.start();frame.contentWindow.postMessage({type:'psp-drawing-connect',nonce},'*',[ch.port2]);}
   if(e.data.type==='psp-biquote-archive-request')frame.contentWindow.postMessage({type:'psp-biquote-archive-result',nonce,requestId:e.data.requestId,ok:true,value:{compatible:true,provider:'biquote',symbol:e.data.query.symbol,interval:e.data.query.interval,continuityGuaranteed:false,bars:[]}},'*');
  });frame.srcdoc=html;
 },{html,nonce});
 const f=page.frameLocator('#chartframe'),area=f.locator('#chart');
 await f.locator('#history-status[data-first]').waitFor({state:'attached',timeout:45000});
 await f.locator('.drawing-note').filter({hasText:'Cloud saved'}).waitFor({state:'attached',timeout:30000});
 await f.locator('#catalogue-status[title^="Listing verified"]').waitFor({state:'attached',timeout:30000}).catch(async e=>{console.log('GENUINE_CATALOGUE_STATUS',await f.locator('#catalogue-status').textContent());throw e;});
 await f.locator('#compare-top').click();await f.locator('#compare-symbol option[value="EURUSD"]').waitFor({state:'attached',timeout:10000}).catch(async e=>{console.log('GENUINE_COMPARISON_OPTIONS',await f.locator('#compare-symbol option').allTextContents());throw e;});
 await f.locator('#compare-symbol').selectOption('EURUSD');await f.locator('#compare-load').click();
 await area.locator('xpath=self::*[@data-compare-symbol="EURUSD"]').waitFor({state:'attached',timeout:30000});
 await f.locator('#compare-dialog .dialog-close').click();
 const observe=async(seconds)=>{const out=[];for(let i=0;i<seconds;i++){const recent=wire.ticks.slice(-120);out.push(await area.evaluate((e,raw)=>{
  const c=window.__fixtureChart,rows=c.displayedRows(),last=rows.at(-1),now=Date.now(),normalized=raw.map(x=>{const q=window.PSPBiquoteCore.normalizeTick(x.raw,x.raw.symbol);return q?{symbol:q.symbol,mid:q.mid,time:q.time,received:x.received,fresh:window.PSPBiquoteCore.isFreshQuote(q,now),aligned:window.PSPBiquoteCore.candleStart(q.time,document.getElementById('resolution').value)/1000===last?.time}:null;}).filter(Boolean);
  const fresh=normalized.filter(q=>q.symbol==='EURUSD'&&q.fresh&&q.aligned),label=document.getElementById('compare-summary').textContent,live=label.includes('Live midpoint'),value=Number(e.dataset.compareLast);
  return {now,label,live,value,primaryLast:last?.time,primaryClose:last?.close,eligible:fresh.length,priceMatches:fresh.some(q=>Math.abs(q.mid-value)<=Math.max(.00000000001,Math.abs(value)*.000000001)||q.mid.toFixed((e.dataset.compareLast.split('.')[1]||'').length)===e.dataset.compareLast),latestWireTime:fresh.at(-1)?.time??null};
 },recent));await page.waitForTimeout(1000);}return out;};
 const initial=await observe(30);
 await mkdir('history-interface-evidence',{recursive:true});await page.screenshot({path:'history-interface-evidence/genuine-comparison-observation.png'});
 const beforeDisconnect=wire.connections;
 await page.context().setOffline(true);await page.waitForTimeout(18000);
 const stale=await f.locator('#compare-summary').innerText();assert.doesNotMatch(stale,/Live midpoint/,'Stale/disconnected observations must not be labeled live');
 await page.context().setOffline(false);
 const recovered=await observe(30);
 await page.screenshot({path:'history-interface-evidence/genuine-comparison-recovery.png'});
 const count=xs=>({samples:xs.length,liveSamples:xs.filter(x=>x.live).length,alignedLiveSamples:xs.filter(x=>x.live&&x.priceMatches).length,eligibleSamples:xs.filter(x=>x.eligible>0).length,distinctLivePrices:new Set(xs.filter(x=>x.live).map(x=>x.value)).size,distinctPrimaryCloses:new Set(xs.map(x=>x.primaryClose)).size,distinctPrimaryTimes:new Set(xs.map(x=>x.primaryLast)).size});
 const summary={initial:count(initial),recovered:count(recovered),disconnectLabel:stale,connectionsBeforeDisconnect:beforeDisconnect,connections:wire.connections,peak:wire.peak,subscriptions:wire.subscriptions,closed:wire.closed,wireTicks:{XAUUSD:wire.ticks.filter(x=>x.raw.symbol==='XAUUSD').length,EURUSD:wire.ticks.filter(x=>x.raw.symbol==='EURUSD').length},errors,observations:[...initial,...recovered]};
 console.log('GENUINE_COMPARISON_PROBE',JSON.stringify(summary));
 await f.locator('#compare-top').click();await f.locator('#compare-remove').click();await f.locator('#compare-dialog .dialog-close').click();assert.equal(await area.getAttribute('data-compare-symbol'),null);
 assert.deepEqual(errors,[]);console.log('GENUINE_COMPARISON_RESULT',JSON.stringify({continuous:summary.initial.alignedLiveSamples>=10&&summary.initial.distinctLivePrices>=2,reconnected:summary.recovered.alignedLiveSamples>=5,staleFallback:true,removed:true,fixtureAuthentication:true,realProvider:true}));
}finally{await browser.close();}
