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
  window.fixtureRows=[];window.fixtureWrites=0;const frame=document.getElementById('chartframe');
  window.addEventListener('message',e=>{
   if(e.origin!=='null'||e.source!==frame.contentWindow||e.data?.type!=='psp-drawing-ready'||e.data.nonce!==nonce)return;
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
 const count=await page.evaluate(()=>window.fixtureWrites);
 await drag(350,260,28,18);await page.waitForFunction(n=>window.fixtureWrites>n,count);
 const resized=(await page.evaluate(()=>window.fixtureRows))[0];assert.deepEqual(resized.points[0],moved.points[0]);assert.notDeepEqual(resized.points[1],moved.points[1]);
 const sideCount=await page.evaluate(()=>window.fixtureWrites);await drag(378,214,20,0);await page.waitForFunction(n=>window.fixtureWrites>n,sideCount);
 const sided=(await page.evaluate(()=>window.fixtureRows))[0];assert.deepEqual(sided.points[0],resized.points[0]);assert.equal(sided.points[1].price,resized.points[1].price);assert.notEqual(sided.points[1].time,resized.points[1].time);
 await f.locator('#draw-magnet').click();assert.equal(await f.locator('#draw-magnet').getAttribute('aria-pressed'),'true');await f.locator('#draw-magnet').click();
 await f.locator('#draw-stay').click();assert.equal(await f.locator('#draw-stay').getAttribute('aria-pressed'),'true');await f.locator('#draw-stay').click();
 await f.locator('#floating-settings').click();await f.locator('#drawing-dialog').waitFor();await f.locator('[data-color-target="draw-fill"][data-color="#089981"]').click();await f.locator('#draw-extend').selectOption('right');await page.screenshot({path:'premium-evidence/rectangle-settings.png'});await f.locator('[data-drawing-tab="text"]').click();await f.locator('#draw-text').fill('Support');await f.locator('#draw-text').blur();await f.locator('[data-drawing-tab="coordinates"]').click();assert.equal(await f.locator('#coordinate-fields input').count(),4);await page.screenshot({path:'premium-evidence/rectangle-coordinates.png'});
 await page.waitForFunction(()=>window.fixtureRows[0]?.style?.text==='Support'&&window.fixtureRows[0]?.style?.extension==='right');
 await f.locator('#drawing-dialog .dialog-close').click();const saved=await page.evaluate(()=>window.fixtureRows);
 await f.locator('button[data-resolution="5"]').click();await f.locator('#displayed-timeframe[data-displayed-resolution="5"]').waitFor({timeout:30000});
 await f.locator('#draw-select option[value="'+before.id+'"]').waitFor({state:'attached',timeout:30000});
 assert.deepEqual(await page.evaluate(()=>window.fixtureRows),saved);
 await f.locator('#chart-theme').click();assert.equal(await f.locator('body').getAttribute('data-theme'),'dark');
 await page.screenshot({path:'premium-evidence/dark-1440.png'});
 await f.locator('#settings-open').click();await f.locator('#grid-visible').uncheck();await f.locator('#apply-chart-settings').click();assert.equal(await f.locator('#settings-dialog').isVisible(),false);
 await f.locator('#record-mode').click();assert.equal(await f.locator('#drawing-floating').isVisible(),false);await page.screenshot({path:'premium-evidence/recording.png'});
 for(const [width,height] of [[1920,1080],[1600,900],[1366,768],[1280,720],[768,1024],[390,844],[412,915]]){
  await page.setViewportSize({width,height});await page.locator('#chartframe').evaluate((e)=>{e.style.width='100vw';e.style.height='100vh';});
  const metrics=await f.locator('body').evaluate(b=>({width:b.clientWidth,scroll:b.scrollWidth,toolbar:b.querySelector('.toolbar').getBoundingClientRect().height,rail:b.querySelector('.drawing-rail').getBoundingClientRect().width}));
  assert.ok(metrics.scroll<=metrics.width+1,JSON.stringify(metrics));assert.equal(metrics.toolbar,46);assert.ok(metrics.rail<=46);
  await page.screenshot({path:'premium-evidence/viewport-'+width+'x'+height+'.png'});
 }
 assert.deepEqual(errors,[]);
 console.log('PASS protected workspace actual Gold history, sandbox port, rectangle live preview/body drag/corner and side resize and exact persisted coordinates, style, cross-timeframe retention, dark theme and recording mode');
}finally{await browser.close();}
