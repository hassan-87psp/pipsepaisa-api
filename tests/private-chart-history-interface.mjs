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
const html=res.body.html.replace("const chart=createPineChart(document.getElementById('chart'));","const chart=createPineChart(document.getElementById('chart'));globalThis.__fixtureChart=chart;");assert.match(html,/psp-drawing-nonce/);assert.doesNotMatch(html,/Bearer fixture.owner.token/);
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:900}});const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('Browser error stack:',e.stack);});
 // Capture from startup: context-menu Fit can exhaust an earlier boundary before the All-range test.
 const comparisonWire={connections:0,subscriptions:[],ticks:0};page.on('websocket',ws=>{if(!ws.url().includes('biquote.io'))return;comparisonWire.connections++;ws.on('framesent',({payload})=>{for(const p of String(payload).split('\x1e'))try{const m=JSON.parse(p);if(m.target==='Subscribe')comparisonWire.subscriptions.push(m.arguments?.[0]);}catch{}});ws.on('framereceived',({payload})=>{for(const p of String(payload).split('\x1e'))try{const m=JSON.parse(p);if(m.target==='ReceiveTick'&&m.arguments?.[0]?.symbol==='EURUSD')comparisonWire.ticks++;}catch{}});});const earlierRequests=[];page.on('request',r=>{const u=new URL(r.url());if(u.pathname.endsWith('/XAUUSD/ohlc')&&u.searchParams.get('interval')==='5m'&&u.searchParams.has('to'))earlierRequests.push(r.url());});
 await page.route(origin+'/__private-chart-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><style>body{margin:0;overflow:hidden}</style><iframe id="chartframe" sandbox="allow-scripts allow-popups" allowfullscreen style="display:block;width:100vw;height:100vh;border:0"></iframe>'}));
 let releaseCatalogue;const catalogueGate=new Promise(resolve=>{releaseCatalogue=resolve;});
 await page.route('https://biquote.io/api/symbols?quotedWithinDays=7',async route=>{await catalogueGate;return route.fulfill({status:200,headers:{'access-control-allow-origin':'*'},json:[{name:'XAUUSD',description:'Gold fixture',type:'metal',isActive:true},{name:'EURUSD',description:'EURUSD fixture',type:'forex',isActive:true},{name:'GBPUSD',description:'Inactive fixture',type:'forex',isActive:false}]});});
 const captured=new Map(),requests=new Map();let failInterval=null,delayInterval=null;
 await page.route('https://biquote.io/api/XAUUSD/ohlc?**',async route=>{
  const u=new URL(route.request().url()),interval=u.searchParams.get('interval');
  if(u.searchParams.has('to'))return route.fulfill({status:200,headers:{'access-control-allow-origin':'*'},json:{symbol:'XAUUSD',interval,bars:[]}});
  requests.set(interval,(requests.get(interval)||0)+1);
  if(interval===failInterval){await route.abort('failed').catch(()=>{});return;}
  if(interval===delayInterval)await new Promise(r=>setTimeout(r,800));
  try{
   let data=captured.get(interval);
   if(!data){const res=await route.fetch({timeout:12000,maxRetries:0});if(!res.ok())return route.fulfill({response:res});data=await res.json();assert.equal(data.symbol,'XAUUSD');assert.equal(data.interval,interval);assert.ok(data.bars?.length);captured.set(interval,data);}
   await route.fulfill({status:200,headers:{'access-control-allow-origin':'*','content-type':'application/json'},json:data});
  }catch(e){await route.abort('failed').catch(()=>{});}
 });
 // Controlled comparison-only fixture: actual native timestamps, explicit fixture prices, no claimed live data.
 let comparisons=0;await page.route('https://biquote.io/api/EURUSD/ohlc?**',async route=>{const u=new URL(route.request().url()),interval=u.searchParams.get('interval');if(interval!=='1m'||!captured.has('1m'))return route.continue();comparisons++;const bars=captured.get('1m').bars.filter(r=>r.isOpen!==true&&Date.parse(r.openTime)+60000<Date.now()).slice(-50).map((r,i)=>({...r,open:1+i/10000,high:1.001+i/10000,low:.999+i/10000,close:1.0001+i/10000,isOpen:false}));return route.fulfill({status:200,headers:{'access-control-allow-origin':'*'},json:{symbol:'EURUSD',interval,bars}});});
 await page.goto(origin+'/__private-chart-fixture');
 await page.evaluate(({html,nonce})=>{
  window.fixtureRows=[];window.fixtureWrites=0;window.derivedRequests=[];window.archiveRequests=[];window.archiveCancels=[];window.archiveMode='pages';window.fixturePrefs={version:1,theme:'light',favoriteTools:[],favoriteIntervals:['1','5','15','30','60','240','D'],favoriteSymbols:[],recentSymbols:[],watchlists:[],activeWatchlist:null,layouts:[],activeLayout:null};const frame=document.getElementById('chartframe');
  window.addEventListener('message',e=>{
   if(e.origin!=='null'||e.source!==frame.contentWindow||e.data?.nonce!==nonce)return;if(e.data.type==='psp-unified-gold-request'){
    const q=e.data.query;window.unifiedRequests??=[];window.unifiedRequests.push(q);
    const start=q.target==='MN1'?Date.UTC(2020,0,1):Date.UTC(2020,0,6);
    const width={H1:1,H2:2,H3:3,H4:4,H6:6,H8:8,H12:12,D1:24,W1:168}[q.target];
    const end=q.target==='MN1'?Date.UTC(2020,1,1):start+width*3600000;
    const bars=end<=q.before?[{instrument:'XAUUSD',resolution:q.target,provider:'owner-upload',upstreamSource:'fixture-only',priceBasis:'bid',openTime:start,endTime:end,open:1500,high:1510,low:1490,close:1505,closed:true,completion:'closed',volume:null}]:[];
    frame.contentWindow.postMessage({type:'psp-unified-gold-result',nonce,requestId:e.data.requestId,ok:true,bars,before:null},'*');return;
   }if(e.data.type==='psp-archive-view-open'){window.derivedRequests.push(e.data.query);return;}if(['psp-preferences-load','psp-preferences-save'].includes(e.data.type)){if(e.data.type==='psp-preferences-save')window.fixturePrefs=e.data.value;frame.contentWindow.postMessage({type:'psp-preferences-result',nonce,requestId:e.data.requestId,ok:true,value:window.fixturePrefs},'*');return;}if(e.data.type==='psp-biquote-archive-cancel'){window.archiveCancels.push(e.data.requestId);return;}if(e.data.type==='psp-biquote-archive-request'){const q=e.data.query,id=e.data.requestId;window.archiveRequests.push({id,...q});const count=window.archiveRequests.filter(r=>r.interval===q.interval).length,width={'1m':60000,'5m':300000,'15m':900000,'30m':1800000,'1h':3600000,'4h':14400000,'1d':86400000}[q.interval];const rows=window.archiveMode==='pages'&&count<=2?Array.from({length:120},(_,i)=>({openTime:new Date(q.before-(120-i)*width).toISOString(),open:q.open,high:q.high,low:q.low,close:q.close,tickVolume:i===0?null:1,source:q.source,isOpen:false})):[];const send=()=>frame.contentWindow.postMessage({type:'psp-biquote-archive-result',nonce,requestId:id,ok:true,value:{compatible:true,provider:'biquote',symbol:q.symbol,interval:q.interval,continuityGuaranteed:false,bars:rows}},'*');if(window.archiveMode==='slow')setTimeout(send,1200);else send();return;} if(e.data.type!=='psp-drawing-ready')return;
   const channel=new MessageChannel();channel.port1.onmessage=({data:m})=>{
    if(m.op==='load')channel.port1.postMessage({id:m.id,ok:true,rows:window.fixtureRows});
    else if(m.op==='save'){window.fixtureRows=m.rows;window.fixtureWrites++;channel.port1.postMessage({id:m.id,ok:true});}
   };channel.port1.start();frame.contentWindow.postMessage({type:'psp-drawing-connect',nonce},'*',[channel.port2]);
  });frame.srcdoc=html;
 },{html,nonce});



 const f=page.frameLocator('#chartframe'),hist=f.locator('#history-status'),area=f.locator('#chart'),date=f.locator('#date-dialog'),cover=f.locator('#coverage-dialog');
 const chartFrame=await (await page.locator('#chartframe').elementHandle()).contentFrame();{let ready=false;for(let i=0;i<100&&!ready;i++){ready=await chartFrame.locator('#compare-top').evaluate(e=>typeof e.onclick==='function');if(!ready)await page.waitForTimeout(50);}assert.ok(ready,'comparison handler must initialize');}await f.locator('#compare-top').click();await f.locator('#compare-dialog').waitFor();assert.equal(await f.locator('#compare-symbol option[value="EURUSD"]').count(),0,'comparison must not invent unverified options');assert.equal(await f.locator('#compare-load').isDisabled(),true);releaseCatalogue();await f.locator('#compare-symbol option[value="EURUSD"]').waitFor({state:'attached'});assert.equal(await f.locator('#compare-symbol option[value="GBPUSD"]').count(),0,'inactive symbol must not be offered');console.log('COMPARISON_CATALOGUE_LATE_ARRIVAL_FIXTURE passed');
 await f.locator('#history-status[data-first]').waitFor({state:'attached',timeout:45000});
 await f.locator('.drawing-note').filter({hasText:'Cloud saved'}).waitFor({state:'attached',timeout:30000});
 await f.locator('#compare-symbol').selectOption('EURUSD');await f.locator('#compare-load').click();await area.locator('xpath=self::*[@data-compare-symbol="EURUSD"]').waitFor({state:'attached',timeout:30000});assert.ok(Number(await area.getAttribute('data-compare-count'))>=2);assert.match(await f.locator('#compare-status').innerText(),/snapshot|Live midpoint/);assert.ok(comparisons>=1);await f.locator('#compare-dialog .dialog-close').click();assert.match(await f.locator('#compare-summary').innerText(),/Historical snapshot|Live midpoint/);for(let i=0;i<100&&comparisonWire.ticks===0;i++)await page.waitForTimeout(100);comparisonWire.displayed=await f.locator('#compare-summary').innerText();console.log('COMPARISON_PROVIDER_WIRE_OBSERVATION',JSON.stringify(comparisonWire));await f.locator('#compare-top').click();await f.locator('#compare-remove').click();assert.equal(await area.getAttribute('data-compare-symbol'),null);await f.locator('#compare-dialog .dialog-close').click();
 await f.locator('#more-open').click();await f.locator('#quick-search-more').click();await f.locator('#quick-query').fill('chart settings');assert.equal(await f.locator('#quick-results button').count(),1);await f.locator('#quick-query').press('Enter');await f.locator('#settings-dialog').waitFor();await f.locator('#settings-dialog .dialog-close').click();
 assert.equal(await f.locator('[data-drawing]').evaluateAll(xs=>new Set(xs.map(x=>x.dataset.drawing)).size),71);
 await f.locator('[data-drawing="rectangle"]').click();const rectBox=await area.boundingBox();await page.mouse.move(rectBox.x+180,rectBox.y+130);await page.mouse.down();await page.mouse.move(rectBox.x+320,rectBox.y+240,{steps:12});await page.mouse.up();await page.waitForFunction(()=>window.fixtureRows.length===1);assert.equal(await page.evaluate(()=>window.fixtureRows[0].points.length),2);await f.locator('#draw-undo').click();await page.waitForFunction(()=>window.fixtureRows.length===0);console.log('RECTANGLE_DRAG_CREATION_FIXTURE passed');
 await f.locator('[data-drawing="rectangle"]').click();await area.click({position:{x:180,y:130}});await area.click({position:{x:320,y:240}});await page.waitForFunction(()=>window.fixtureRows.length===1);const drawings=await page.evaluate(()=>window.fixtureRows);
 await f.locator('#indicators-open').click();await f.locator('#indicator-add').click();await f.locator('.indicator-row').waitFor();await f.locator('#indicator-dialog .dialog-close').click();
 await page.waitForFunction(()=>window.archiveRequests.some(r=>r.interval==='1m'));
 const first=await page.evaluate(()=>window.archiveRequests.find(r=>r.interval==='1m').before),genuine=captured.get('1m').bars;assert.ok(genuine.some(b=>Date.parse(b.openTime)===first));
 await f.locator('#history-status[data-first="'+(first-120*60000)+'"]').waitFor({state:'attached',timeout:15000});
 async function navigate(mode,time,end){await f.locator('#date-open').click();await f.locator('#date-mode').selectOption(mode);if(time!==undefined)await f.locator('#date-start').fill(new Date(time).toISOString().slice(0,16));if(end!==undefined)await f.locator('#date-end').fill(new Date(end).toISOString().slice(0,16));if(mode==='go')await f.locator('#date-start').press('Enter');else await f.locator('#date-apply').click();}
 async function selected(t){await f.locator('#chart[data-navigation-time="'+t/1000+'"]').waitFor({state:'attached',timeout:15000});const x=Number(await area.getAttribute('data-navigation-x')),box=await area.boundingBox();assert.ok(Number.isFinite(x)&&x>=0&&x<=box.width,'selected point outside chart '+x);await f.locator('#ohlc[data-time="'+t/1000+'"]').waitFor({state:'attached',timeout:10000});}
 const target=first-60*60000;await navigate('go',target);await selected(target);assert.ok(Number(await hist.getAttribute('data-first'))<=target);assert.ok(await page.evaluate(()=>window.archiveRequests.length>=1));
 await navigate('oldest');await selected(Number(await hist.getAttribute('data-first')));
 await navigate('latest');await area.locator('xpath=self::*[@data-navigation-requested]').waitFor({state:'attached'});const latestOpen=Number(await area.getAttribute('data-navigation-requested'))*1000;assert.ok(latestOpen>first&&latestOpen%60000===0);await selected(latestOpen);
 await navigate('go',Date.UTC(2000,0,1));await date.locator('#date-error').filter({hasText:'outside available history'}).waitFor();await date.locator('.dialog-close').click();
 await navigate('range',first,first+600000);await f.locator('#range-bar[data-range-status="available"]').waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.fixtureRows),drawings);await f.locator('#indicators-open').click();assert.equal(await f.locator('.indicator-row').count(),1);await f.locator('#indicator-dialog .dialog-close').click();
 await mkdir('history-interface-evidence',{recursive:true});
 async function toggleTheme(){if(await f.locator('#chart-theme').isVisible())await f.locator('#chart-theme').click();else{await f.locator('#more-open').click();await f.locator('#theme-more').click();}}
 const sizes=[];
 for(const width of [1440,768,390]){
  await page.setViewportSize({width,height:900});await f.locator('#coverage-open').click();await cover.waitFor();
  assert.match(await f.locator('#history-identity').innerText(),/XAUUSD · 1m/);assert.match(await f.locator('#history-source').innerText(),/biquote/i);assert.equal(Number(await f.locator('#history-loaded').innerText()),Number(await hist.getAttribute('data-available')));assert.match(await f.locator('#history-first').innerText(),/^20/);
  const dims=await f.locator('body').evaluate(e=>({scroll:e.scrollWidth,width:e.clientWidth,dialog:document.querySelector('#coverage-dialog').getBoundingClientRect().width,chart:document.querySelector('#chart').clientWidth}));assert.ok(dims.scroll<=dims.width+1&&dims.dialog<=width&&dims.chart>0,JSON.stringify(dims));await page.screenshot({path:'history-interface-evidence/'+width+'-light.png'});await cover.locator('.dialog-close').click();
  await toggleTheme();assert.equal(await f.locator('body').getAttribute('data-theme'),'dark');await f.locator('#coverage-open').click();await page.screenshot({path:'history-interface-evidence/'+width+'-dark.png'});await cover.locator('.dialog-close').click();await toggleTheme();sizes.push({width,...dims});
 }
 await page.setViewportSize({width:1440,height:900});
 await f.locator('#interval-open').click();
 assert.deepEqual(await f.locator('[data-archive-resolution]').evaluateAll(nodes=>nodes.map(n=>n.dataset.archiveResolution)),['2','3','10','20','45']);
 await f.locator('[data-archive-resolution="20"]').click();await page.waitForFunction(()=>window.derivedRequests.length===1);
 assert.deepEqual(await page.evaluate(()=>window.derivedRequests[0]),{symbol:'XAUUSD',resolution:'20'});
 await page.evaluate(()=>window.derivedRequests.length=0);
 const nativeFrame=await page.locator('#chartframe').elementHandle();
 await f.locator('body').evaluate(e=>{e.dataset.unifiedInstance='retained';});
 const unifiedResults=[];
 for(const [res,label,targetName] of [['60','1h','H1'],['120','2h','H2'],['180','3h','H3'],['240','4h','H4'],['360','6h','H6'],['480','8h','H8'],['720','12h','H12'],['D','1d','D1'],['W','1w','W1'],['M','1mo','MN1']]){
  await f.locator('#interval-open').click();await f.locator('#interval-list').getByRole('button',{name:label,exact:true}).click();
  await f.locator('#displayed-timeframe[data-displayed-resolution="'+res+'"]').waitFor({timeout:45000});
  const old=targetName==='MN1'?Date.UTC(2020,0,1):Date.UTC(2020,0,6);
  await f.locator('#history-status[data-first="'+old+'"]').waitFor({state:'attached',timeout:45000});
  assert.ok(await page.evaluate(t=>window.unifiedRequests.some(q=>q.target===t),targetName));
  assert.ok(Number(await hist.getAttribute('data-available'))>1);
  await navigate('go',old);await selected(old);
  await f.locator('#latest-bottom').click();const recent=await area.evaluate(e=>({from:Number(e.dataset.recentFrom),to:Number(e.dataset.recentTo)}));assert.ok(recent.from>old/1000&&recent.to>=recent.from,JSON.stringify({res,old,recent}));const actual=await area.evaluate(async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return window.__fixtureChart.visibleDates();});assert.ok(actual?.from>old/1000&&actual.to>=recent.to,JSON.stringify({res,old,recent,actual}));assert.equal(Number(await hist.getAttribute('data-first')),old);
  assert.equal(await f.locator('#displayed-timeframe').getAttribute('data-displayed-resolution'),res);
  assert.equal(await f.locator('body').getAttribute('data-unified-instance'),'retained');
  assert.equal(await nativeFrame.evaluate(e=>e.isConnected),true);
  assert.equal(await page.evaluate(()=>window.derivedRequests.length),0);
  assert.match(await f.locator('#price').innerText(),/\d/);
  assert.deepEqual(await page.evaluate(()=>window.fixtureRows),drawings);
  unifiedResults.push(targetName);
 }
 assert.equal(unifiedResults.length,10);
 // Independent UI phase 01 regression: real existing actions, no fake feature buttons.
 await f.locator('#interval-open').click();
 assert.deepEqual(await f.locator('#interval-list .interval-heading').allTextContents(),['Minutes','Hours','Days','Weeks','Months']);
 await f.getByRole('button',{name:'Favorite 2h',exact:true}).click();
 await page.waitForFunction(()=>window.fixturePrefs.favoriteIntervals.includes('120'));
 await f.locator('#interval-dialog .dialog-close').click();
 await f.locator('button[data-resolution="120"]').waitFor();
 await f.locator('button[data-resolution="120"]').click();
 await f.locator('#displayed-timeframe[data-displayed-resolution="120"]').waitFor({timeout:45000});
 assert.equal(await f.locator('button[data-resolution="120"]').getAttribute('aria-pressed'),'true');
 assert.equal(await f.locator('.timeframes [data-resolution]').count(),14);
 assert.equal(await f.locator('#capture-top').isVisible(),true);
 await f.locator('#capture-top').click();assert.match(await f.locator('#captured-chart').getAttribute('src'),/^data:image\/png;base64,/);await f.locator('#capture-dialog .dialog-close').click();
 await f.locator('#chart-type-open').click();assert.equal(await f.locator('[data-chart-type] svg').count(),9);
 await f.locator('[data-chart-type="line"]').click();assert.equal(await f.locator('#chart').getAttribute('data-chart-type'),'line');
 assert.equal(await f.locator('#chart-type-open svg path').getAttribute('d'),'m3 18 6-8 5 5 7-11');
 await f.locator('#chart-type-open').click();await f.locator('[data-chart-type="candles"]').click();
 await f.locator('#replay-top').click();await f.locator('#replay-bar').waitFor();assert.match(await f.locator('#status').innerText(),/Historical replay/);
 await f.locator('#replay-exit').click();await f.locator('#history-status[data-state="available"]').waitFor({state:'attached',timeout:45000});
 // Presentation precision changes must not modify the raw OHLC readout datasets.
 async function setGoldDecimals(value){
  await f.locator('#settings-open').click();
  await f.locator('[data-chart-settings-tab="scales"]').click();
  await f.locator('#gold-price-precision').selectOption(value);
  await f.locator('#apply-chart-settings').click();
 }
 async function checkGoldDecimals(digits){
  await f.locator('#ohlc[data-open]').waitFor({state:'attached',timeout:15000});
  const result=await f.locator('#ohlc').evaluate((e,n)=>({
   actual:e.textContent,expected:'O '+new Intl.NumberFormat('en-US',{minimumFractionDigits:n,maximumFractionDigits:n}).format(Number(e.dataset.open)),
   raw:['open','high','low','close'].map(k=>Number(e.dataset[k]))
  }),digits);
  assert.ok(result.raw.every(Number.isFinite)&&result.actual.startsWith(result.expected),JSON.stringify(result));
  assert.match(result.actual,/\([+-]?\d+\.\d{2}%\)/);
 }
 await checkGoldDecimals(2);
 await f.locator('#rail-lock').click();await page.waitForFunction(()=>window.fixtureRows.length===1&&window.fixtureRows.every(r=>r.style.locked));await f.locator('#rail-lock').click();await page.waitForFunction(()=>window.fixtureRows.every(r=>!r.style.locked));await f.locator('#rail-hide').click();await page.waitForFunction(()=>window.fixtureRows.every(r=>r.style.hidden));await f.locator('#rail-hide').click();await page.waitForFunction(()=>window.fixtureRows.every(r=>!r.style.hidden));await f.locator('#rail-remove').click();await f.locator('#bulk-confirm-remove').waitFor();await f.locator('#bulk-cancel-remove').click();await f.locator('#bulk-dialog .dialog-close').click();await page.waitForFunction(()=>window.fixtureRows.length===1);for(let i=0;i<4;i++)await f.locator('#draw-undo').click();await page.waitForFunction(original=>JSON.stringify(window.fixtureRows)===JSON.stringify(original),drawings);await setGoldDecimals('4');await checkGoldDecimals(4);
 await setGoldDecimals('2');await checkGoldDecimals(2);
 assert.deepEqual(await page.evaluate(()=>window.fixtureRows),drawings);
 async function boundedDialog(id){
  const dialog=f.locator('#'+id);await dialog.waitFor();
  const fit=await dialog.evaluate(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1;});
  assert.equal(fit,true,id+' outside viewport');
  await dialog.locator('.dialog-close').click();await dialog.waitFor({state:'hidden'});
 }
 async function openSettings(){if(await f.locator('#settings-open').isVisible())await f.locator('#settings-open').click();else{await f.locator('#more-open').click();await f.locator('#settings-more').click();}}
 const visual=[];
 for(const [width,height] of [[1920,1080],[1440,900],[1366,768],[1024,768],[768,1024],[430,932],[390,844],[360,800],[844,390]]){
  await page.setViewportSize({width,height});
  for(const theme of ['light','dark']){
   if(await f.locator('body').getAttribute('data-theme')!==theme)await toggleTheme();
   const d=await f.locator('body').evaluate(b=>({width:b.clientWidth,scroll:b.scrollWidth,toolbar:b.querySelector('.toolbar').getBoundingClientRect().height,rail:b.querySelector('.drawing-rail').getBoundingClientRect().width,chart:b.querySelector('#chart').clientWidth,icons:[...b.querySelectorAll('.toolbar button svg,.drawing-rail button svg')].filter(x=>x.getBoundingClientRect().width>0).every(x=>x.getAttribute('viewBox')==='0 0 24 24'),more:b.querySelector('#more-open').getBoundingClientRect().right}));
   assert.ok(d.scroll<=d.width+1&&d.chart>0&&d.toolbar===(height<=480?40:42)&&d.rail===(width>720?48:44)&&d.icons&&d.more<=d.width+1,JSON.stringify({width,height,theme,...d}));
   await page.screenshot({path:'history-interface-evidence/ui-'+width+'x'+height+'-'+theme+'.png'});
   if(width===1440){for(const [selector,name] of [['.toolbar','top-toolbar'],['.drawing-rail','left-rail'],['.right-rail','right-rail']])await f.locator(selector).screenshot({path:'history-interface-evidence/'+name+'-'+theme+'.png'});}
   visual.push({width,height,theme,...d});
   // Exercise the existing controls, not mock-up-only markup.
   await f.locator('#symbol-open').click();await boundedDialog('symbol-dialog');
   if(await f.locator('#compare-top').isVisible())await f.locator('#compare-top').click();else{await f.locator('#more-open').click();await f.locator('#compare-more').click();}await boundedDialog('compare-dialog');
   await f.locator('#more-open').click();await f.locator('#quick-search-more').click();await boundedDialog('quick-search-dialog');
   await f.locator('#interval-open').click();await boundedDialog('interval-dialog');
   await f.locator('#chart-type-open').click();await boundedDialog('chart-type-dialog');
   await f.locator('#indicators-open').click();if(width===1440)await page.screenshot({path:'history-interface-evidence/indicator-menu-'+theme+'.png'});await boundedDialog('indicator-dialog');
   await openSettings();await f.locator('[data-chart-settings-tab="scales"]').click();assert.equal(await f.locator('#gold-price-precision').inputValue(),'2');if(width===1440)await page.screenshot({path:'history-interface-evidence/chart-settings-'+theme+'.png'});await boundedDialog('settings-dialog');
   await f.locator('#more-open').click();await f.locator('#favorites-open').click();await boundedDialog('favorite-dialog');
   await f.locator('#objects-open').click();await boundedDialog('objects-dialog');
   await f.locator('#date-open').click();await boundedDialog('date-dialog');
   for(const id of ['watch-open','alerts-open','tree-open','data-open','details-open','calendar-open','notifications-open']){
    await f.locator('#'+id).click();const panel=f.locator('#side-panel');await panel.waitFor();
    assert.equal(await f.locator('#'+id).getAttribute('aria-pressed'),'true');if(width===1440&&['watch-open','tree-open'].includes(id))await page.screenshot({path:'history-interface-evidence/'+id+'-'+theme+'.png'});
    await f.locator('#side-close').click();await panel.waitFor({state:'hidden'});
   }
   // Actual native popover positioning and keyboard dismissal.
   const group=f.locator('[data-tool-group="lines"]');await group.click();
   const menu=f.locator('#group-lines');await menu.waitFor();
   assert.equal(await menu.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1;}),true);
   if(width===1440){await page.screenshot({path:'history-interface-evidence/drawing-menu-'+theme+'.png'});const star=menu.locator('[data-favorite-menu]').first();await star.click();await f.locator('#favorite-toolbar').waitFor();await page.screenshot({path:'history-interface-evidence/favorite-toolbar-'+theme+'.png'});await star.click();}
   await group.click();await menu.waitFor({state:'hidden'});

  }
 }
 await page.setViewportSize({width:1440,height:900});if(await f.locator('body').getAttribute('data-theme')!=='light')await toggleTheme();
 console.log('PSP_COMPACT_WORKSPACE_ACCEPTANCE',JSON.stringify({visual,liveFavorites:14,styleIcons:9,directCapture:true,directReplay:true,archiveFixtureOnly:true}));

 console.log('UNIFIED_BROWSER_FIXTURE_ACCEPTANCE',JSON.stringify({unifiedResults,realNativeHistory:true,controlledArchive:true,retainedIframe:true}));
 await f.locator('#record-mode').click();assert.match(await f.locator('body').getAttribute('class'),/recording/);await f.locator('#record-mode').click();await f.locator('#chart-fullscreen').click();await page.waitForFunction(()=>!!document.fullscreenElement);await f.locator('#chart-fullscreen').click();
 assert.deepEqual(errors,[]);console.log('HISTORY_INTERFACE_ACCEPTANCE',JSON.stringify({sizes,genuineInitial:true,archiveFixtureOnly:true,actualSelectedCoordinates:true,keyboard:true,oldestLatest:true,customRange:true,drawingsPreserved:true,indicatorPreserved:true,recording:true,fullscreen:true}));

 // Position-only acceptance: actual placement, level dragging and retained anchors across viewport/timeframe changes.
 await f.locator('#interval-open').click();await f.locator('#interval-list').getByRole('button',{name:'5m',exact:true}).click();await f.locator('#displayed-timeframe[data-displayed-resolution="5"]').waitFor({timeout:45000});await f.locator('#latest-bottom').click();
 const readTrade=kind=>page.evaluate(kind=>window.fixtureRows.find(r=>r.kind===kind),kind);
 const projectTrade=row=>area.evaluate((_,points)=>points.map(p=>window.__fixtureChart.project(p)),row.points);
 for(const [kind,dir] of [['long-position',1],['short-position',-1]]){
  await f.locator('[data-tool-group="measure"]').click();await f.locator('[data-drawing="'+kind+'"]').click();
  const box=await area.boundingBox(),mid=Math.round(box.height*.48);await area.click({position:{x:400,y:mid}});
  await page.waitForFunction(kind=>window.fixtureRows.some(r=>r.kind===kind),kind);let trade=await readTrade(kind);assert.ok((trade.points[1].price-trade.points[0].price)*dir>0&&(trade.points[0].price-trade.points[2].price)*dir>0);
  for(const [index,dy] of [[1,-dir*20],[2,dir*15],[0,-dir*10]]){
   const before=trade,ps=await projectTrade(trade),x=(ps[0].x+ps[1].x)/2,y=ps[index].y;const bounds=await area.boundingBox();await page.mouse.move(bounds.x+x,bounds.y+y);await page.mouse.down();await page.mouse.move(bounds.x+x,bounds.y+y+dy,{steps:6});await page.mouse.up();
   await page.waitForFunction(({kind,index,price})=>window.fixtureRows.find(r=>r.kind===kind)?.points[index].price!==price,{kind,index,price:before.points[index].price});trade=await readTrade(kind);assert.equal(trade.points[index].time,before.points[index].time);for(let i=0;i<3;i++)if(i!==index)assert.deepEqual(trade.points[i],before.points[i]);assert.ok((trade.points[index].price-before.points[index].price)*(-dy)>0);
  }
  const ratio=await area.evaluate((_,row)=>window.PSPChartCore.positionTradeMetrics(row.kind,row.points)?.ratio,trade);assert.ok(Number.isFinite(ratio)&&ratio>0);
 }
 const positions=await page.evaluate(()=>window.fixtureRows.filter(r=>r.kind.endsWith('-position')));assert.equal(positions.length,2);
 await area.evaluate(()=>{window.__fixtureChart.zoom(.8);window.__fixtureChart.pan(-1);});await page.waitForTimeout(100);for(const row of positions){const projected=await projectTrade(row);assert.ok(projected.every(p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)));}assert.deepEqual(await page.evaluate(()=>window.fixtureRows.filter(r=>r.kind.endsWith('-position'))),positions);
 await f.locator('#interval-open').click();await f.locator('#interval-list').getByRole('button',{name:'1m',exact:true}).click();await f.locator('#displayed-timeframe[data-displayed-resolution="1"]').waitFor({timeout:45000});assert.deepEqual(await page.evaluate(()=>window.fixtureRows.filter(r=>r.kind.endsWith('-position'))),positions);for(const row of positions){const projected=await projectTrade(row);assert.ok(projected.every(p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)));}assert.deepEqual(errors,[]);console.log('LONG_SHORT_POSITION_BROWSER_ACCEPTANCE passed');
}finally{await browser.close();}
