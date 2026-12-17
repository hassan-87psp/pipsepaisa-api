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
 await page.goto(origin+'/__private-chart-fixture');
 await page.evaluate(({html,nonce})=>{
  window.fixtureRows=[];window.fixtureWrites=0;window.archiveRequests=[];window.archiveCancels=[];window.archiveMode='pages';window.fixturePrefs={version:1,theme:'light',favoriteTools:[],favoriteIntervals:['1','5','15','30','60','240','D'],favoriteSymbols:[],recentSymbols:[],watchlists:[],activeWatchlist:null,layouts:[],activeLayout:null};const frame=document.getElementById('chartframe');
  window.addEventListener('message',e=>{
   if(e.origin!=='null'||e.source!==frame.contentWindow||e.data?.nonce!==nonce)return;if(['psp-preferences-load','psp-preferences-save'].includes(e.data.type)){if(e.data.type==='psp-preferences-save')window.fixturePrefs=e.data.value;frame.contentWindow.postMessage({type:'psp-preferences-result',nonce,requestId:e.data.requestId,ok:true,value:window.fixturePrefs},'*');return;}if(e.data.type==='psp-biquote-archive-cancel'){window.archiveCancels.push(e.data.requestId);return;}if(e.data.type==='psp-biquote-archive-request'){const q=e.data.query,id=e.data.requestId;window.archiveRequests.push({id,...q});const count=window.archiveRequests.filter(r=>r.interval===q.interval).length,width={'1m':60000,'5m':300000,'15m':900000,'30m':1800000,'1h':3600000,'4h':14400000,'1d':86400000}[q.interval];const rows=window.archiveMode==='pages'&&count<=2?Array.from({length:120},(_,i)=>({openTime:new Date(q.before-(120-i)*width).toISOString(),open:q.open,high:q.high,low:q.low,close:q.close,tickVolume:i===0?null:1,source:q.source,isOpen:false})):[];const send=()=>frame.contentWindow.postMessage({type:'psp-biquote-archive-result',nonce,requestId:id,ok:true,value:{compatible:true,provider:'biquote',symbol:q.symbol,interval:q.interval,continuityGuaranteed:false,bars:rows}},'*');if(window.archiveMode==='slow')setTimeout(send,1200);else send();return;} if(e.data.type!=='psp-drawing-ready')return;
   const channel=new MessageChannel();channel.port1.onmessage=({data:m})=>{
    if(m.op==='load')channel.port1.postMessage({id:m.id,ok:true,rows:window.fixtureRows});
    else if(m.op==='save'){window.fixtureRows=m.rows;window.fixtureWrites++;channel.port1.postMessage({id:m.id,ok:true});}
   };channel.port1.start();frame.contentWindow.postMessage({type:'psp-drawing-connect',nonce},'*',[channel.port2]);
  });frame.srcdoc=html;
 },{html,nonce});


 const f=page.frameLocator('#chartframe'),hist=f.locator('#history-status'),area=f.locator('#chart'),display=f.locator('#displayed-timeframe');
 await f.locator('#history-status[data-first]').waitFor({state:'attached',timeout:45000});
 await f.locator('.drawing-note').filter({hasText:'Cloud saved'}).waitFor({state:'attached',timeout:30000});
 await f.locator('[data-drawing="rectangle"]').click();await area.click({position:{x:180,y:130}});await area.click({position:{x:320,y:240}});await page.waitForFunction(()=>window.fixtureRows.length===1);const drawings=await page.evaluate(()=>window.fixtureRows);
 await f.locator('#indicators-open').click();await f.locator('[data-study="SMA"]').click();await f.locator('[data-study-section="chart"]').click();await f.locator('.indicator-row').waitFor();await f.locator('#indicator-dialog .dialog-close').click();
 await page.waitForFunction(()=>window.archiveRequests.some(r=>r.interval==='1m'));
 const initial=await page.evaluate(()=>window.archiveRequests.find(r=>r.interval==='1m').before);assert.ok(captured.get('1m').bars.some(b=>Date.parse(b.openTime)===initial));
 await f.locator('#history-status[data-first="'+(initial-120*60000)+'"]').waitFor({state:'attached',timeout:15000});
 const box=await area.boundingBox();assert.ok(box);
 async function scrollUntil(n,tf='1m'){for(let i=0;i<40;i++){if(await page.evaluate(({n,tf})=>window.archiveRequests.filter(r=>r.interval===tf).length>=n,{n,tf}))return;let safeY=null;for(const fraction of [.5,.75,.2,.9,.1]){const y=box.y+box.height*fraction;await page.mouse.move(box.x+box.width*.12,y);if(await area.evaluate(e=>e.style.cursor!=='move')){safeY=y;break;}}assert.notEqual(safeY,null,'pan must start outside a drawing hit region');await page.mouse.down();await page.mouse.move(box.x+box.width*.82,safeY,{steps:8});await page.mouse.up();await page.waitForTimeout(260);}assert.fail('left scroll never requested page '+n);}
 const pages=[];
 for(let n=1;n<=2;n++){if(n>1)await scrollUntil(n);await f.locator('#history-status[data-first="'+(initial-n*120*60000)+'"][data-older-state="loaded"]').waitFor({state:'attached',timeout:10000});const first=Number(await hist.getAttribute('data-first'));assert.equal(first,initial-n*120*60000);const info=await area.evaluate(e=>({...e.dataset}));assert.equal(info.prependRestored,'true');const delta=Math.abs(Number(info.prependBeforeX)-Number(info.prependAfterX));assert.ok(Number.isFinite(delta)&&delta<=2,'visible anchor shifted '+delta);pages.push({page:n,first,available:Number(await hist.getAttribute('data-available')),anchor:Number(info.prependAnchor),deltaPx:delta});assert.deepEqual(await page.evaluate(()=>window.fixtureRows),drawings);}
 await scrollUntil(3);await f.locator('#history-status[data-older-state="exhausted"]').waitFor({state:'attached',timeout:15000});
 await scrollUntil(3);await page.waitForTimeout(500);assert.equal(await page.evaluate(()=>window.archiveRequests.filter(r=>r.interval==='1m').length),3);
 await page.evaluate(()=>window.archiveMode='slow');await f.locator('button[data-resolution="5"]').click();await f.locator('#displayed-timeframe[data-displayed-resolution="5"]').waitFor({timeout:30000});
 await scrollUntil(1,'5m');const slowId=await page.evaluate(()=>window.archiveRequests.find(r=>r.interval==='5m').id);
 await f.locator('button[data-resolution="15"]').click();await f.locator('#displayed-timeframe[data-displayed-resolution="15"]').waitFor({timeout:30000});await page.waitForFunction(id=>window.archiveCancels.includes(id),slowId);await page.waitForTimeout(1400);assert.equal(await display.getAttribute('data-displayed-resolution'),'15');
 await f.locator('#indicators-open').click();assert.equal(await f.locator('.indicator-row').count(),1);await f.locator('#indicator-dialog .dialog-close').click();assert.deepEqual(await page.evaluate(()=>window.fixtureRows),drawings);assert.deepEqual(errors,[]);
 console.log('PRIMARY_PROGRESSIVE_LOADING_ACCEPTANCE',JSON.stringify({initialProvider:'genuine Biquote rolling response',olderPages:'synthetic isolated archive fixtures only',pages,exhausted:true,cancelledRequest:slowId,drawingsPreserved:true,indicatorPreserved:true}));
}finally{await browser.close();}
