import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {mkdir} from 'node:fs/promises';
import {renderWorkspace} from '../api/private-chart.mjs';
import access from '../lib/private-chart-access.cjs';
// This test switches between provider symbols; the released chart offers Gold only.
process.env.PSP_CHART_SYMBOLS='*';
const {createHandler}=access;
const nonce='fixture-owner-1234567890',origin='https://www.pipsepaisa.com';
function response(){return{code:0,body:null,headers:{},setHeader(k,v){this.headers[k]=v},status(v){this.code=v;return this},json(v){this.body=v;return this},end(){return this}}}
const handler=createHandler({authorize:async h=>h==='Bearer fixture.owner.token',workspace:renderWorkspace});
for(const [header,expected] of [['Bearer fixture.other.token',403],['',401],['Bearer fixture.owner.token',200]]){
 const res=response();await handler({method:'POST',headers:{origin,authorization:header},body:{mode:'workspace',nonce}},res);assert.equal(res.code,expected);if(expected!==200)assert.equal(res.body?.html,undefined);
}
const res=response();await handler({method:'POST',headers:{origin,authorization:'Bearer fixture.owner.token'},body:{mode:'workspace',nonce}},res);
const html=res.body.html;assert.match(html,/psp-drawing-nonce/);assert.doesNotMatch(html,/Bearer fixture.owner.token/);
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:900}});const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('Browser error stack:',e.stack);});
 // Capture from startup: context-menu Fit can exhaust an earlier boundary before the All-range test.
 const earlierRequests=[];page.on('request',r=>{const u=new URL(r.url());if(u.pathname.endsWith('/XAUUSD/ohlc')&&u.searchParams.get('interval')==='5m'&&u.searchParams.has('to'))earlierRequests.push(r.url());});
 await page.route(origin+'/__private-chart-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><iframe id="chartframe" sandbox="allow-scripts allow-popups" allowfullscreen style="width:1400px;height:840px;border:0"></iframe>'}));
 const captured=new Map(),responsesByLimit=new Map(),firstResponseTimes=new Map(),requests=new Map();let delaySymbol=null,failSymbol=null;
 await page.route('https://biquote.io/api/*/ohlc?**',async route=>{
  const u=new URL(route.request().url()),sym=u.pathname.split('/')[2],interval=u.searchParams.get('interval'),key=sym+':'+interval;
  if(u.searchParams.has('to'))return route.continue();
  requests.set(key,(requests.get(key)||0)+1);
  if(sym===delaySymbol)await new Promise(r=>setTimeout(r,850));
  if(sym===failSymbol){await route.abort('failed').catch(()=>{});return;}
  try{const requestKey=key+':'+u.searchParams.get('limit');let data=responsesByLimit.get(requestKey);if(!data){const res=await route.fetch({timeout:12000,maxRetries:0});if(!res.ok())return route.fulfill({response:res});data=await res.json();assert.equal(data.symbol,sym);assert.equal(data.interval,interval);assert.ok(data.bars?.length);responsesByLimit.set(requestKey,data);}if(!captured.has(key)||data.bars.length>captured.get(key).bars.length)captured.set(key,data);if(!firstResponseTimes.has(key))firstResponseTimes.set(key,new Set());for(const row of data.bars)firstResponseTimes.get(key).add(Date.parse(row.openTime));await route.fulfill({status:200,headers:{'access-control-allow-origin':'*','content-type':'application/json'},json:data});}catch{await route.abort('failed').catch(()=>{});}
 });
 await page.goto(origin+'/__private-chart-fixture');
 await page.evaluate(({html,nonce})=>{
  window.fixtureRows=[];window.fixtureBooks={};window.fixtureWrites=0;window.fixturePrefs={version:1,theme:'light',favoriteTools:[],favoriteIntervals:['1','5','15','30','60','240','D'],favoriteSymbols:[],recentSymbols:[],watchlists:[],activeWatchlist:null,layouts:[],activeLayout:null};const frame=document.getElementById('chartframe');
  window.addEventListener('message',e=>{
   if(e.origin!=='null'||e.source!==frame.contentWindow||e.data?.nonce!==nonce)return;if(['psp-preferences-load','psp-preferences-save'].includes(e.data.type)){if(e.data.type==='psp-preferences-save')window.fixturePrefs=e.data.value;frame.contentWindow.postMessage({type:'psp-preferences-result',nonce,requestId:e.data.requestId,ok:true,value:window.fixturePrefs},'*');return;}if(e.data.type==='psp-biquote-archive-request'){const q=e.data.query;window.archiveRequests=(window.archiveRequests||0)+1;frame.contentWindow.postMessage({type:'psp-biquote-archive-result',nonce,requestId:e.data.requestId,ok:true,value:{compatible:true,provider:'biquote',symbol:q.symbol,interval:q.interval,continuityGuaranteed:false,bars:[]}},'*');return;} if(e.data.type!=='psp-drawing-ready')return;
   const channel=new MessageChannel();channel.port1.onmessage=({data:m})=>{
    if(m.op==='load')channel.port1.postMessage({id:m.id,ok:true,rows:window.fixtureBooks[m.symbol]||[]});
    else if(m.op==='save'){window.fixtureBooks[m.symbol]=m.rows;window.fixtureRows=m.rows;window.fixtureWrites++;channel.port1.postMessage({id:m.id,ok:true});}
   };channel.port1.start();frame.contentWindow.postMessage({type:'psp-drawing-connect',nonce},'*',[channel.port2]);
  });frame.srcdoc=html;
 },{html,nonce});


 const f=page.frameLocator('#chartframe'),display=f.locator('#displayed-timeframe'),hist=f.locator('#history-status'),ohlc=f.locator('#ohlc'),area=f.locator('#chart');
 await f.locator('#displayed-timeframe[data-symbol="XAUUSD"]').waitFor({timeout:45000});await f.locator('#history-status[data-first]').waitFor({state:'attached',timeout:45000});
 await f.locator('.drawing-note').filter({hasText:'Cloud saved'}).waitFor({state:'attached',timeout:30000});
 await f.locator('[data-drawing="rectangle"]').click();await area.click({position:{x:180,y:130}});await area.click({position:{x:320,y:240}});await page.waitForFunction(()=>window.fixtureBooks.XAUUSD?.length===1);
 const gold=await page.evaluate(()=>window.fixtureBooks.XAUUSD);
 await f.locator('#indicators-open').click();await f.locator('[data-study="SMA"]').click();await f.locator('[data-study-section="chart"]').click();await f.locator('.indicator-row').waitFor();await f.locator('#indicator-dialog .dialog-close').click();
 const inventory=[];const operational=[];const unavailable=[];let selected='XAUUSD';
 async function choose(sym){await f.locator('#symbol-open').click();await f.locator('#instrument-search').fill(sym);const item=f.locator('#symbol-results [data-symbol="'+sym+'"]');if(!await item.count()){await f.locator('#symbol-dialog .dialog-close').click();return null;}const t=performance.now();await item.click();selected=sym;return t;}
 async function accept(sym,t){await f.locator('#displayed-timeframe[data-symbol="'+sym+'"][data-displayed-resolution="1"]').waitFor({timeout:25000});await f.locator('#history-status[data-first][data-last]').waitFor({state:'attached',timeout:25000});const data=captured.get(sym+':1m');assert.ok(data,'missing source response '+sym);const first=Number(await hist.getAttribute('data-first'));assert.ok(firstResponseTimes.get(sym+':1m')?.has(first),'first candle identity '+sym);const v=await ohlc.evaluate(e=>({...e.dataset}));assert.ok(Number(v.time)%60===0&&Number(v.low)>0&&Number(v.high)>=Math.max(Number(v.open),Number(v.close),Number(v.low)));const min=Math.min(...data.bars.map(r=>r.low)),max=Math.max(...data.bars.map(r=>r.high));assert.ok(Number(v.close)>=min*.95&&Number(v.close)<=max*1.05,'price outside actual source range '+sym);return {symbol:sym,ms:Math.round(performance.now()-t),mode:await display.getAttribute('data-mode'),bars:Number(await hist.getAttribute('data-available')),first};}
 for(const sym of ['EURUSD','GBPUSD','USDJPY','AUDUSD','USDCAD','USDCHF','NZDUSD','BTCUSD','ETHUSD','US30','NAS100']){
  const t=await choose(sym);if(t===null){unavailable.push({symbol:sym,reason:'not in current active selector'});continue;}inventory.push(sym);
  try{const result=await accept(sym,t);operational.push(result);if(sym==='EURUSD'){await f.locator('.drawing-note').filter({hasText:'Cloud saved'}).waitFor({state:'attached',timeout:30000});assert.equal(await f.locator('#draw-select option[value="'+gold[0].id+'"]').count(),0,'Gold drawing leaked into EURUSD');await f.locator('[data-drawing="rectangle"]').click();await area.click({position:{x:190,y:150}});await area.click({position:{x:340,y:220}});await page.waitForFunction(()=>window.fixtureBooks.EURUSD?.length===1);}}catch(e){if(!captured.has(sym+':1m')){unavailable.push({symbol:sym,reason:'no genuine rolling response accepted'});continue;}throw e;}
 }
 assert.ok(operational.some(r=>r.symbol==='EURUSD')&&operational.some(r=>r.symbol==='BTCUSD')&&operational.some(r=>r.symbol==='ETHUSD'),'representative genuine instruments missing');
 const returnGold=await accept('XAUUSD',await choose('XAUUSD'));const eurReturn=await accept('EURUSD',await choose('EURUSD'));const cachedGold=await accept('XAUUSD',await choose('XAUUSD'));assert.equal(cachedGold.mode,'memory');await f.locator('#draw-select option[value="'+gold[0].id+'"]').waitFor({state:'attached',timeout:30000});assert.deepEqual(await page.evaluate(()=>window.fixtureBooks.XAUUSD),gold);
 // Immediate switch while previous symbol refresh is delayed. Old symbol must not overwrite active candles.
 delaySymbol='EURUSD';await choose('EURUSD');await choose('XAUUSD');await accept('XAUUSD',performance.now());await page.waitForTimeout(1000);assert.equal(await display.getAttribute('data-symbol'),'XAUUSD');delaySymbol=null;
 failSymbol='BTCUSD';await choose('BTCUSD');await choose('XAUUSD');await accept('XAUUSD',performance.now());await page.waitForTimeout(500);assert.equal(await display.getAttribute('data-symbol'),'XAUUSD');failSymbol=null;
 await f.locator('#indicators-open').click();assert.equal(await f.locator('.indicator-row').count(),1);await f.locator('#indicator-dialog .dialog-close').click();
 await f.locator('#symbol-open').click();await f.locator('#instrument-search').fill('XAUUSD');await f.locator('[aria-label="Favorite XAUUSD"]').click();await page.waitForFunction(()=>window.fixturePrefs.favoriteSymbols.includes('XAUUSD')&&window.fixturePrefs.recentSymbols.includes('EURUSD'));await f.locator('#symbol-dialog .dialog-close').click();
 assert.deepEqual(errors,[]);console.log('NATIVE_SYMBOL_SWITCH_ACCEPTANCE',JSON.stringify({inventory,operational,unavailable,returnGold,eurReturn,cachedGold,drawingsIsolated:true,indicatorPreserved:true,rapidSwitch:true,networkInterruption:true}));
}finally{await browser.close();}
