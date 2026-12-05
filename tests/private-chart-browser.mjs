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
const html=res.body.html;assert.match(html,/psp-drawing-nonce/);assert.doesNotMatch(html,/Bearer fixture.owner.token/);
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:900}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route(origin+'/__private-chart-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><iframe id="chartframe" sandbox="allow-scripts allow-popups" allowfullscreen style="width:1400px;height:840px;border:0"></iframe>'}));
 await page.goto(origin+'/__private-chart-fixture');
 await page.evaluate(({html,nonce})=>{
  window.fixtureRows=[];window.fixtureWrites=0;window.fixturePrefs={version:1,theme:'light',favoriteTools:[],favoriteIntervals:['1','5','15','30','60','240','D'],favoriteSymbols:[],recentSymbols:[],watchlists:[],activeWatchlist:null,layouts:[],activeLayout:null};const frame=document.getElementById('chartframe');
  window.addEventListener('message',e=>{
   if(e.origin!=='null'||e.source!==frame.contentWindow||e.data?.nonce!==nonce)return;if(['psp-preferences-load','psp-preferences-save'].includes(e.data.type)){if(e.data.type==='psp-preferences-save')window.fixturePrefs=e.data.value;frame.contentWindow.postMessage({type:'psp-preferences-result',nonce,requestId:e.data.requestId,ok:true,value:window.fixturePrefs},'*');return;}if(e.data.type!=='psp-drawing-ready')return;
   const channel=new MessageChannel();channel.port1.onmessage=({data:m})=>{
    if(m.op==='load')channel.port1.postMessage({id:m.id,ok:true,rows:window.fixtureRows});
    else if(m.op==='save'){window.fixtureRows=m.rows;window.fixtureWrites++;channel.port1.postMessage({id:m.id,ok:true});}
   };channel.port1.start();frame.contentWindow.postMessage({type:'psp-drawing-connect',nonce},'*',[channel.port2]);
  });frame.srcdoc=html;
 },{html,nonce});
 const f=page.frameLocator('#chartframe');
 await f.locator('#history-status[data-state="available"]').waitFor({state:'attached',timeout:45000});
 await f.locator('.drawing-note').filter({hasText:'Cloud saved'}).waitFor({state:'attached',timeout:30000});await mkdir('premium-evidence',{recursive:true});
 await page.screenshot({path:'premium-evidence/white-1440.png'});
 await f.locator('#symbol-open').click();await f.locator('#instrument-search').fill('gold');await f.locator('#symbol-results [data-symbol="XAUUSD"]').waitFor();await page.screenshot({path:'premium-evidence/symbol-search.png'});await f.locator('#symbol-results [data-symbol="XAUUSD"]').click();
 await f.locator('#history-status[data-state="available"]').waitFor({state:'attached',timeout:45000});
 await f.locator('[data-drawing="rectangle"]').click();const area=f.locator('#chart');
 const overlay=f.locator('#chart canvas[aria-hidden="true"]');const empty=await overlay.evaluate(c=>c.toDataURL());
 await area.click({position:{x:180,y:130}});const box=await area.boundingBox();await page.mouse.move(box.x+320,box.y+240);
 await overlay.evaluate(c=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 assert.notEqual(await overlay.evaluate(c=>c.toDataURL()),empty,'Live rectangle preview must draw before commit');
 assert.equal(await page.evaluate(()=>window.fixtureRows.length),0);
 await area.click({position:{x:320,y:240}});
 await page.waitForFunction(()=>window.fixtureRows.length===1);
 const before=(await page.evaluate(()=>window.fixtureRows))[0];
 const picker=f.locator('#draw-select');await f.locator('#drawing-floating').waitFor();assert.equal(await picker.inputValue(),before.id);await page.screenshot({path:'premium-evidence/rectangle-selected.png'});
 const rect=await area.boundingBox();assert.ok(rect);
 const drag=async(x,y,dx,dy)=>{await page.mouse.move(rect.x+x,rect.y+y);await page.mouse.down();await page.mouse.move(rect.x+x+dx,rect.y+y+dy,{steps:8});await page.mouse.up();};
 const writes=await page.evaluate(()=>window.fixtureWrites);
 await drag(250,185,30,20);await page.waitForFunction(n=>window.fixtureWrites>n,writes);
 const moved=(await page.evaluate(()=>window.fixtureRows))[0];
 assert.notDeepEqual(moved.points,before.points);
 assert.equal(moved.points[1].time-moved.points[0].time,before.points[1].time-before.points[0].time);
 assert.ok(Math.abs((moved.points[1].price-moved.points[0].price)-(before.points[1].price-before.points[0].price))<1e-7);
 const handles=async()=>{await f.locator('canvas[data-selection-handles]').waitFor({state:'attached'});await f.locator('canvas[data-selection-handles]').evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));return JSON.parse(await f.locator('canvas[data-selection-handles]').getAttribute('data-selection-handles'));};
 const count=await page.evaluate(()=>window.fixtureWrites);const corner=(await handles())[1];
 await drag(corner.x,corner.y,28,18);await page.waitForFunction(n=>window.fixtureWrites>n,count);
 const resized=(await page.evaluate(()=>window.fixtureRows))[0];assert.deepEqual(resized.points[0],moved.points[0]);assert.notDeepEqual(resized.points[1],moved.points[1]);
 const sideCount=await page.evaluate(()=>window.fixtureWrites);const [ha,hb]=await handles();await drag(hb.x,(ha.y+hb.y)/2,20,0);await page.waitForFunction(n=>window.fixtureWrites>n,sideCount);
 const sided=(await page.evaluate(()=>window.fixtureRows))[0];assert.deepEqual(sided.points[0],resized.points[0]);assert.equal(sided.points[1].price,resized.points[1].price);assert.notEqual(sided.points[1].time,resized.points[1].time);
 await f.locator('#draw-magnet').click();assert.equal(await f.locator('#draw-magnet').getAttribute('aria-pressed'),'true');await f.locator('#draw-magnet').click();await f.locator('#draw-magnet').click();
 await f.locator('#draw-stay').click();assert.equal(await f.locator('#draw-stay').getAttribute('aria-pressed'),'true');await f.locator('#draw-stay').click();
 await f.locator('#floating-settings').click();await f.locator('#drawing-dialog').waitFor();await f.locator('[data-color-target="draw-fill"][data-color="#089981"]').click();await f.locator('#draw-extend').selectOption('right');await page.screenshot({path:'premium-evidence/rectangle-settings.png'});await f.locator('[data-drawing-tab="text"]').click();await f.locator('#draw-text').fill('Support');await f.locator('#draw-text').blur();await f.locator('[data-drawing-tab="coordinates"]').click();assert.equal(await f.locator('#coordinate-fields input').count(),4);await page.screenshot({path:'premium-evidence/rectangle-coordinates.png'});
 await page.waitForFunction(()=>window.fixtureRows[0]?.style?.text==='Support'&&window.fixtureRows[0]?.style?.extension==='right');
 await f.locator('#drawing-dialog .dialog-close').click();const saved=await page.evaluate(()=>window.fixtureRows);
 await f.locator('button[data-resolution="5"]').click();await f.locator('#displayed-timeframe[data-displayed-resolution="5"]').waitFor({timeout:30000});
 await f.locator('#draw-select option[value="'+before.id+'"]').waitFor({state:'attached',timeout:30000});
 assert.deepEqual(await page.evaluate(()=>window.fixtureRows),saved);
 for(const [group,kind,n] of [["lines","horizontal-ray",1],["lines","vertical",1],["lines","ray",2],["lines","extended",2],["shapes","ellipse",2],["shapes","triangle",3],["fibs","fib-extension",3],["fibs","channel",3],["annotations","text",1],["annotations","price-label",1],["annotations","arrow",2],["measure","price-range",2],["measure","date-range",2],["measure","date-price-range",2],["lines","crossline",1],["shapes","circle",2],["shapes","rotated-rectangle",3],["measure","long-position",3],["measure","short-position",3]]){
  await f.locator('[data-tool-group="'+group+'"]').click();await f.locator('[data-drawing="'+kind+'"]').click();
  for(const p of (kind==='long-position'?[{x:180,y:210},{x:300,y:130},{x:245,y:290}]:kind==='short-position'?[{x:180,y:210},{x:300,y:290},{x:245,y:130}]:[{x:180,y:135},{x:300,y:225},{x:245,y:290}]).slice(0,n))await area.click({position:p});
  await page.waitForFunction(k=>window.fixtureRows.some(r=>r.kind===k),kind);
  const actual=await page.evaluate(k=>window.fixtureRows.find(r=>r.kind===k),kind);assert.equal(actual.points.length,n);assert.ok(actual.points.every(p=>Number.isFinite(p.price)&&Number.isSafeInteger(p.time)));
  await f.locator('#floating-delete').click();await page.waitForFunction(k=>!window.fixtureRows.some(r=>r.kind===k),kind);
  console.log('PASS actual drawing tool anchors/persistence',kind);
 }
 for(const kind of ['bars','line','area','heikin','hollow','step','baseline','markers','candles']){await f.locator('#chart-type-open').click();await f.locator('[data-chart-type="'+kind+'"]').click();assert.equal(await area.getAttribute('data-chart-type'),kind);}
 await f.locator('#more-open').click();await f.locator('#capture-chart').click();assert.match(await f.locator('#captured-chart').getAttribute('src'),/^data:image\/png;base64,/);await f.locator('#capture-dialog .dialog-close').click();
 await f.locator('#bulk-open').click();await f.locator('#bulk-hide').click();await page.waitForFunction(()=>window.fixtureRows.every(r=>r.style.hidden));await f.locator('#bulk-show').click();await page.waitForFunction(()=>window.fixtureRows.every(r=>!r.style.hidden));await f.locator('#bulk-lock').click();await page.waitForFunction(()=>window.fixtureRows.every(r=>r.style.locked));await f.locator('#bulk-unlock').click();await page.waitForFunction(()=>window.fixtureRows.every(r=>!r.style.locked));await page.screenshot({path:'premium-evidence/bulk-drawings.png'});await f.locator('#bulk-remove').click();await f.locator('#bulk-confirm-remove').click();await page.waitForFunction(()=>window.fixtureRows.length===0);await f.locator('#bulk-dialog .dialog-close').click();await f.locator('#draw-undo').click();await page.waitForFunction(()=>window.fixtureRows.length===1);
 await f.locator('#indicators-open').click();await f.locator('#indicator-add').click();await f.locator('#active-indicators .indicator-row').waitFor();assert.match(await f.locator('#active-indicators').innerText(),/SMA 20 · \d+ points/);await f.locator('#indicator-kind').selectOption('EMA');await f.locator('#indicator-add').click();assert.equal(await f.locator('.indicator-row').count(),2);await page.screenshot({path:'premium-evidence/indicators.png'});await f.locator('.indicator-row').first().getByText('Hide',{exact:true}).click();await f.locator('.indicator-row').first().getByText('Show',{exact:true}).click();await f.locator('.indicator-row').last().getByText('Remove',{exact:true}).click();
 for(const kind of ["WMA","RMA","HMA","DEMA","TEMA","Bollinger","Donchian","Keltner","RSI","ATR","Momentum","ROC","Williams","Stochastic","CCI","StdDev","MACD","MACross","StochRSI","Supertrend","ADX","SAR","Ichimoku","Pivot","Fractals","Swings"]){
  await f.locator('#indicator-kind').selectOption(kind);await f.locator('#indicator-add').click();const row=f.locator('.indicator-row[data-kind="'+kind+'"]');await row.waitFor();assert.match(await row.innerText(),/\d+ points/);assert.equal(await row.getAttribute('data-pane'),String({"SMA":false,"EMA":false,"WMA":false,"RMA":false,"HMA":false,"DEMA":false,"TEMA":false,"Bollinger":false,"Donchian":false,"Keltner":false,"RSI":true,"ATR":true,"Momentum":true,"ROC":true,"Williams":true,"Stochastic":true,"CCI":true,"StdDev":true,"MACD":true,"MACross":false,"StochRSI":true,"Supertrend":false,"ADX":true,"SAR":false,"Ichimoku":false,"Pivot":false,"Fractals":false,"Swings":false}[kind]));if(kind==='RSI'||kind==='MACD'){await f.locator('#indicator-dialog .dialog-close').click();await page.screenshot({path:'premium-evidence/indicator-'+kind+'.png'});await f.locator('#indicators-open').click();}await row.getByText('Remove',{exact:true}).click();console.log('PASS actual genuine indicator plot',kind);
 }
 for(let n=0;n<9;n++){await f.locator('#indicator-kind').selectOption('SMA');await f.locator('#indicator-length').fill(String(5+n));await f.locator('#indicator-add').click();}
 assert.equal(await f.locator('.indicator-row').count(),10);await f.locator('#indicator-add').click();assert.match(await f.locator('#indicator-status').innerText(),/ten-instance/);while(await f.locator('.indicator-row').count()>1)await f.locator('.indicator-row').last().getByText('Remove',{exact:true}).click();
 await f.locator('#indicator-dialog .dialog-close').click();
 const earlierRequests=[];page.on('request',r=>{const u=new URL(r.url());if(u.pathname.endsWith('/ohlc')&&u.searchParams.has('to'))earlierRequests.push(r.url());});await f.locator('[data-range="All"]').click();assert.equal(await f.locator('#range-bar').getAttribute('data-range-status'),'available');await f.locator('#history-status[data-older-state="exhausted"]').waitFor({state:'attached',timeout:30000});const olderCount=earlierRequests.length;assert.ok(olderCount>=1);await f.locator('[data-range="All"]').click();await f.locator('#coverage-open').click();assert.match(await f.locator('#history-coverage').innerText(),/No earlier candles returned/);await f.locator('#coverage-dialog .dialog-close').click();await page.waitForTimeout(500);assert.equal(earlierRequests.length,olderCount);assert.ok(Number(await f.locator('#history-status').getAttribute('data-available'))>=289);console.log('PASS actual older history exhaustion, bounded request deduplication, complete native snapshot');await page.screenshot({path:'premium-evidence/max-history.png'});
 await f.locator('#date-open').click();await f.locator('#date-start').fill('2000-01-01T00:00');await f.locator('#date-apply').click();assert.match(await f.locator('#date-error').innerText(),/outside available history/);await page.screenshot({path:'premium-evidence/go-to-date.png'});await f.locator('#date-dialog .dialog-close').click();
 await f.locator('[data-range="5Y"]').click();await f.locator('#displayed-timeframe[data-displayed-resolution="D"]').waitFor({timeout:45000});await f.locator('#range-bar[data-range-status="partial"]').waitFor();assert.match(await f.locator('#coverage-open').innerText(),/partial/);await page.screenshot({path:'premium-evidence/partial-five-year.png'});
 await f.locator('#more-open').click();await f.locator('#replay-open').click();await f.locator('#replay-bar').waitFor();assert.match(await f.locator('#status').innerText(),/Historical replay/);const n=Number(await area.getAttribute('data-replay-count'));assert.ok(n>0);await f.locator('#replay-step').click();assert.equal(Number(await area.getAttribute('data-replay-count')),n+1);await f.locator('#replay-position').fill('10');assert.equal(await area.getAttribute('data-replay-count'),'10');await f.locator('#replay-speed').selectOption('200');await f.locator('#replay-play').click();await f.locator('#chart[data-replay-count="11"]').waitFor({state:'attached',timeout:5000});await f.locator('#replay-play').click();await page.screenshot({path:'premium-evidence/replay.png'});await f.locator('#replay-exit').click();await f.locator('#history-status[data-state="available"]').waitFor({state:'attached',timeout:45000});assert.equal(await f.locator('#replay-bar').isVisible(),false);assert.equal(await area.getAttribute('data-replay-count'),null);console.log('PASS genuine closed-candle replay step, seek, speed, play/pause and live restoration');
 await f.locator('#tree-open').click();await f.locator('.tree-item').first().waitFor();await f.locator('.tree-item').first().getByRole('textbox',{name:'Object name'}).fill('Forecast zone');await f.locator('.tree-item').first().getByRole('textbox',{name:'Object name'}).blur();await page.waitForFunction(()=>window.fixtureRows[0]?.style?.name==='Forecast zone');await page.screenshot({path:'premium-evidence/object-tree.png'});await f.locator('#side-close').click();
 await f.locator('#data-open').click();const chartBox=await area.boundingBox();await page.mouse.move(chartBox.x+220,chartBox.y+160);assert.match(await f.locator('#data-window').innerText(),/open:.*\n/);await page.screenshot({path:'premium-evidence/data-window.png'});await f.locator('#side-close').click();
 await f.locator('#more-open').click();await f.locator('#favorites-open').click();await f.getByRole('button',{name:'Favorite Rectangle',exact:true}).click();await page.waitForFunction(()=>window.fixturePrefs.favoriteTools.includes('rectangle'));await f.locator('#favorite-dialog .dialog-close').click();await f.locator('#favorite-toolbar').waitFor();
 await f.locator('#watch-open').click();await f.locator('#watch-name').fill('Gold watch');await f.locator('#watch-new').click();await f.locator('#watch-add').click();await page.waitForFunction(()=>window.fixturePrefs.watchlists.some(w=>w.name==='Gold watch'&&w.symbols.includes('XAUUSD')));await f.locator('#watch-refresh').click();await f.locator('#watch-status').filter({hasText:'Snapshots updated'}).waitFor({timeout:30000});assert.doesNotMatch(await f.locator('.watch-item').innerText(),/Unavailable/);await page.screenshot({path:'premium-evidence/watchlist.png'});await f.locator('#side-close').click();
 await f.locator('#layout-open').click();await f.locator('#layout-name').fill('Gold forecast');await f.locator('#layout-save-as').click();await page.waitForFunction(()=>window.fixturePrefs.layouts.some(x=>x.name==='Gold forecast'));await page.screenshot({path:'premium-evidence/layouts.png'});await f.locator('#layout-dialog .dialog-close').click();await f.locator('#chart-theme').click();assert.equal(await f.locator('body').getAttribute('data-theme'),'dark');
 await page.screenshot({path:'premium-evidence/dark-1440.png'});
 await f.locator('#settings-open').click();await f.locator('#grid-visible').uncheck();await f.locator('#apply-chart-settings').click();assert.equal(await f.locator('#settings-dialog').isVisible(),false);
 await f.locator('#record-mode').click();assert.equal(await f.locator('#drawing-floating').isVisible(),false);assert.equal(await f.locator('#draw-select').inputValue(),'');await page.screenshot({path:'premium-evidence/recording.png'});
 for(const [width,height] of [[1920,1080],[1600,900],[1366,768],[1280,720],[768,1024],[390,844],[412,915]]){
  await page.setViewportSize({width,height});await page.locator('#chartframe').evaluate((e)=>{e.style.width='100vw';e.style.height='100vh';});
  const metrics=await f.locator('body').evaluate(b=>({width:b.clientWidth,scroll:b.scrollWidth,toolbar:b.querySelector('.toolbar').getBoundingClientRect().height,rail:b.querySelector('.drawing-rail').getBoundingClientRect().width}));
  assert.ok(metrics.scroll<=metrics.width+1,JSON.stringify(metrics));assert.equal(metrics.toolbar,46);assert.ok(metrics.rail<=46);
  await page.screenshot({path:'premium-evidence/viewport-'+width+'x'+height+'.png'});await f.locator('#record-mode').click();const standard=await f.locator('body').evaluate(b=>({width:b.clientWidth,scroll:b.scrollWidth,toolbar:b.querySelector('.toolbar').getBoundingClientRect().height}));assert.ok(standard.scroll<=standard.width+1,JSON.stringify(standard));await f.locator('#record-mode').click();
 }
 assert.deepEqual(errors,[]);
 console.log('PASS protected workspace actual Gold history, sandbox port, rectangle live preview/body drag/corner and side resize and exact persisted coordinates, style, cross-timeframe retention, dark theme and recording mode');
}finally{await browser.close();}
