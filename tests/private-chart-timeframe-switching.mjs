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
const html=res.body.html.replace("const chart=createPineChart(document.getElementById('chart'));","const chart=createPineChart(document.getElementById('chart'));globalThis.__fixtureChart=chart;");assert.ok(html.includes('globalThis.__fixtureChart=chart;'));assert.match(html,/psp-drawing-nonce/);assert.doesNotMatch(html,/Bearer fixture.owner.token/);
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:900}});const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('Browser error stack:',e.stack);});
 // Capture from startup: context-menu Fit can exhaust an earlier boundary before the All-range test.
 const earlierRequests=[];page.on('request',r=>{const u=new URL(r.url());if(u.pathname.endsWith('/XAUUSD/ohlc')&&u.searchParams.get('interval')==='5m'&&u.searchParams.has('to'))earlierRequests.push(r.url());});
 await page.route(origin+'/__private-chart-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><iframe id="chartframe" sandbox="allow-scripts allow-popups" allowfullscreen style="width:1400px;height:840px;border:0"></iframe>'}));
 const captured=new Map(),requests=new Map();let failInterval=null,delayInterval=null;
 await page.route('https://biquote.io/api/XAUUSD/ohlc?**',async route=>{
  const u=new URL(route.request().url()),interval=u.searchParams.get('interval');
  if(u.searchParams.has('to'))return route.continue();
  requests.set(interval,(requests.get(interval)||0)+1);
  if(interval===failInterval){await route.abort('failed').catch(()=>{});return;}
  if(interval===delayInterval)await new Promise(r=>setTimeout(r,800));
  try{
   let data=captured.get(interval);
   if(!data){const res=await route.fetch({timeout:12000,maxRetries:0});if(!res.ok())return route.fulfill({response:res});data=await res.json();assert.equal(data.symbol,'XAUUSD');assert.equal(data.interval,interval);assert.ok(data.bars?.length);captured.set(interval,data);}
   await route.fulfill({status:200,headers:{'access-control-allow-origin':'*','content-type':'application/json'},json:data});
  }catch(e){await route.abort('failed').catch(()=>{});}
 });
 await page.goto(origin+'/__private-chart-fixture');
 await page.evaluate(({html,nonce})=>{
  window.fixtureRows=[];window.fixtureWrites=0;window.fixturePrefs={version:1,theme:'light',favoriteTools:[],favoriteIntervals:['1','5','15','30','60','240','D'],favoriteSymbols:[],recentSymbols:[],watchlists:[],activeWatchlist:null,layouts:[],activeLayout:null};const frame=document.getElementById('chartframe');
  window.addEventListener('message',e=>{
   if(e.origin!=='null'||e.source!==frame.contentWindow||e.data?.nonce!==nonce)return;if(['psp-preferences-load','psp-preferences-save'].includes(e.data.type)){if(e.data.type==='psp-preferences-save')window.fixturePrefs=e.data.value;frame.contentWindow.postMessage({type:'psp-preferences-result',nonce,requestId:e.data.requestId,ok:true,value:window.fixturePrefs},'*');return;}if(e.data.type==='psp-biquote-archive-request'){const q=e.data.query;window.archiveRequests=(window.archiveRequests||0)+1;frame.contentWindow.postMessage({type:'psp-biquote-archive-result',nonce,requestId:e.data.requestId,ok:true,value:{compatible:true,provider:'biquote',symbol:q.symbol,interval:q.interval,continuityGuaranteed:false,bars:[]}},'*');return;} if(e.data.type!=='psp-drawing-ready')return;
   const channel=new MessageChannel();channel.port1.onmessage=({data:m})=>{
    if(m.op==='load')channel.port1.postMessage({id:m.id,ok:true,rows:window.fixtureRows});
    else if(m.op==='save'){window.fixtureRows=m.rows;window.fixtureWrites++;channel.port1.postMessage({id:m.id,ok:true});}
   };channel.port1.start();frame.contentWindow.postMessage({type:'psp-drawing-connect',nonce},'*',[channel.port2]);
  });frame.srcdoc=html;
 },{html,nonce});

 const f=page.frameLocator('#chartframe'),display=f.locator('#displayed-timeframe'),hist=f.locator('#history-status'),ohlc=f.locator('#ohlc'),area=f.locator('#chart');
 const resolutions=[['1','1m',60],['5','5m',300],['15','15m',900],['30','30m',1800],['60','1h',3600],['240','4h',14400],['D','1d',86400]];
 async function waitSeries(id,interval,width){
  await display.filter({hasText:'XAUUSD · '+interval}).waitFor({timeout:45000});
  await f.locator('#displayed-timeframe[data-displayed-resolution="'+id+'"][data-symbol="XAUUSD"]').waitFor({timeout:45000});
  await f.locator('#history-status[data-first][data-last]').waitFor({state:'attached',timeout:45000});
  const data=captured.get(interval);assert.ok(data,'missing genuine provider response '+interval);
  const first=Number(await hist.getAttribute('data-first'));assert.ok(Number.isSafeInteger(first)&&first%(width*1000)===0,'timeframe first boundary '+interval);
  assert.ok(data.bars.some(r=>Date.parse(r.openTime)===first),'first displayed candle absent from genuine response '+interval);
  const value=await ohlc.evaluate(e=>({...e.dataset}));assert.ok(Number.isSafeInteger(Number(value.time))&&Number(value.time)%width===0,'displayed OHLC boundary '+interval);assert.ok(Number(value.high)>=Math.max(Number(value.open),Number(value.close),Number(value.low)));
  return {first,available:Number(await hist.getAttribute('data-available')),mode:await display.getAttribute('data-mode'),firstRenderMs:Number(await display.getAttribute('data-first-render-ms')),renderMs:Number(await display.getAttribute('data-render-ms'))};
 }
 async function change(id,interval,width){const started=performance.now();await f.locator('button[data-resolution="'+id+'"]').click();const result=await waitSeries(id,interval,width);return {...result,ms:Math.round(performance.now()-started)};}
 const initial=await waitSeries(...resolutions[0]);
 // Background request follows initial paint and must not change the active series.
 await page.waitForTimeout(2400);assert.ok(captured.has('5m'),'idle M5 preload missing');assert.equal(await display.getAttribute('data-displayed-resolution'),'1');
 const preloaded=await change(...resolutions[1]);assert.equal(preloaded.mode,'memory');await change(...resolutions[0]);
 await f.locator('.drawing-note').filter({hasText:'Cloud saved'}).waitFor({state:'attached',timeout:30000});
 await f.locator('[data-drawing="rectangle"]').click();await area.click({position:{x:180,y:130}});await area.click({position:{x:320,y:240}});await page.waitForFunction(()=>window.fixtureRows.length===1);
 const saved=await page.evaluate(()=>window.fixtureRows);
 await f.locator('#indicators-open').click();await f.locator('#indicator-add').click();await f.locator('.indicator-row').waitFor();await f.locator('#indicator-dialog .dialog-close').click();
 await f.locator('#chart-theme').click();assert.equal(await f.locator('body').getAttribute('data-theme'),'dark');
 const cold=[];for(const entry of resolutions.slice(1)){const x=await change(...entry);cold.push({resolution:entry[0],...x});assert.deepEqual(await page.evaluate(()=>window.fixtureRows),saved);assert.equal(await f.locator('body').getAttribute('data-theme'),'dark');}
 await change(...resolutions[0]);const d1=await change(...resolutions[6]);assert.equal(d1.mode,'memory');
 const cached=[];for(const entry of resolutions.slice(0,-1).reverse()){const x=await change(...entry);cached.push({resolution:entry[0],...x});assert.deepEqual(await page.evaluate(()=>window.fixtureRows),saved);}
 // Delayed response then rapid switch: old resolution must not reappear.
 delayInterval='5m';await f.locator('button[data-resolution="5"]').click();await f.locator('button[data-resolution="15"]').click();await waitSeries('15','15m',900);await page.waitForTimeout(1000);assert.equal(await display.getAttribute('data-displayed-resolution'),'15');delayInterval=null;
 failInterval='30m';await f.locator('button[data-resolution="30"]').click();await f.locator('button[data-resolution="1"]').click();await waitSeries('1','1m',60);await page.waitForTimeout(500);assert.equal(await display.getAttribute('data-displayed-resolution'),'1');failInterval=null;
 await f.locator('#indicators-open').click();assert.equal(await f.locator('.indicator-row').count(),1);assert.match(await f.locator('.indicator-row').innerText(),/SMA 20/);await f.locator('#indicator-dialog .dialog-close').click();
 assert.deepEqual(await page.evaluate(()=>window.fixtureRows),saved);assert.equal(await f.locator('body').getAttribute('data-theme'),'dark');assert.deepEqual(errors,[]);
 const phases=await area.evaluate(()=>globalThis.__fixtureChart.interactionMetrics());console.log('NATIVE_TIMEFRAME_SWITCH_ACCEPTANCE',JSON.stringify({initial,cold,cached,d1,preloaded,renderPhases:phases.resets,actualProviderIntervals:[...captured.keys()],requests:[...requests],drawingPreserved:true,indicatorPreserved:true,themePreserved:true,rapidStaleProtection:true,simulatedNetworkInterruption:true}));
}finally{await browser.close();}
