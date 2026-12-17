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
const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']}: {})});
try{
 const page=await browser.newPage({viewport:{width:1440,height:900}});const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('Browser error stack:',e.stack);});
 // Capture from startup: context-menu Fit can exhaust an earlier boundary before the All-range test.
 const comparisonWire={connections:0,subscriptions:[],ticks:0};page.on('websocket',ws=>{if(!ws.url().includes('biquote.io'))return;comparisonWire.connections++;ws.on('framesent',({payload})=>{for(const p of String(payload).split('\x1e'))try{const m=JSON.parse(p);if(m.target==='Subscribe')comparisonWire.subscriptions.push(m.arguments?.[0]);}catch{}});ws.on('framereceived',({payload})=>{for(const p of String(payload).split('\x1e'))try{const m=JSON.parse(p);if(m.target==='ReceiveTick'&&m.arguments?.[0]?.symbol==='EURUSD')comparisonWire.ticks++;}catch{}});});const earlierRequests=[];page.on('request',r=>{const u=new URL(r.url());if(u.pathname.endsWith('/XAUUSD/ohlc')&&u.searchParams.get('interval')==='5m'&&u.searchParams.has('to'))earlierRequests.push(r.url());});
 await page.route(origin+'/__private-chart-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><style>body{margin:0;overflow:hidden}</style><iframe id="chartframe" sandbox="allow-scripts allow-popups" allowfullscreen style="display:block;width:100vw;height:100vh;border:0"></iframe>'}));
 let releaseCatalogue;const catalogueGate=new Promise(resolve=>{releaseCatalogue=resolve;});
 await page.route('https://biquote.io/api/symbols?quotedWithinDays=7',async route=>{return route.fulfill({status:200,headers:{'access-control-allow-origin':'*'},json:[{name:'XAUUSD',description:'Gold fixture',type:'metal',isActive:true},{name:'EURUSD',description:'EURUSD fixture',type:'forex',isActive:true},{name:'GBPUSD',description:'Inactive fixture',type:'forex',isActive:false}]});});
 const captured=new Map(),requests=new Map();let failInterval=null,delayInterval=null;
 await page.route('https://biquote.io/api/XAUUSD/ohlc?**',async route=>{
  const u=new URL(route.request().url()),interval=u.searchParams.get('interval');
  if(u.searchParams.has('to'))return route.fulfill({status:200,headers:{'access-control-allow-origin':'*'},json:{symbol:'XAUUSD',interval,bars:[]}});
  requests.set(interval,(requests.get(interval)||0)+1);
  if(interval===failInterval){await route.abort('failed').catch(()=>{});return;}
  if(interval===delayInterval)await new Promise(r=>setTimeout(r,800));
  const step=({'1m':60000,'5m':300000,'15m':900000,'30m':1800000,'1h':3600000,'4h':14400000,'1d':86400000})[interval]||60000,end=Math.floor(Date.now()/step)*step;
  const bars=Array.from({length:480},(_,i)=>{const mid=2600+Math.sin(i/8)*9+i*.03;return {openTime:new Date(end-(480-i)*step).toISOString(),closeTime:new Date(end-(479-i)*step-1).toISOString(),source:'fixture',open:mid,high:mid+2,low:mid-2,close:mid+.5,tickVolume:10,isOpen:false};});captured.set(interval,{symbol:'XAUUSD',interval,bars});
  await route.fulfill({status:200,headers:{'access-control-allow-origin':'*'},json:{symbol:'XAUUSD',interval,bars}});
 });
 // Controlled comparison-only fixture: actual native timestamps, explicit fixture prices, no claimed live data.
 let comparisons=0;await page.route('https://biquote.io/api/EURUSD/ohlc?**',async route=>{const u=new URL(route.request().url()),interval=u.searchParams.get('interval');if(interval!=='1m'||!captured.has('1m'))return route.continue();comparisons++;const bars=captured.get('1m').bars.filter(r=>r.isOpen!==true&&Date.parse(r.openTime)+60000<Date.now()).slice(-50).map((r,i)=>({...r,open:1+i/10000,high:1.001+i/10000,low:.999+i/10000,close:1.0001+i/10000,isOpen:false}));return route.fulfill({status:200,headers:{'access-control-allow-origin':'*'},json:{symbol:'EURUSD',interval,bars}});});
 if(process.env.CHART_LIB_PATH){await page.route('https://cdn.jsdelivr.net/npm/lightweight-charts@**',r=>r.fulfill({path:process.env.CHART_LIB_PATH,contentType:'application/javascript'}));await page.route('https://cdn.jsdelivr.net/npm/@microsoft/signalr@**',r=>r.fulfill({path:process.env.SIGNALR_LIB_PATH,contentType:'application/javascript'}));}
 await page.goto(origin+'/__private-chart-fixture');
 await page.evaluate(({html,nonce})=>{
  window.fixtureRows=[];window.fixtureWrites=0;window.fixtureBackground=[];window.fixtureBackgroundHistory=[];window.fixtureBgAvailable=false;window.fixtureBgCalls=[];window.derivedRequests=[];window.archiveRequests=[];window.archiveCancels=[];window.archiveMode='pages';window.fixturePrefs={version:1,theme:'light',favoriteTools:[],favoriteIntervals:['1','5','15','30','60','240','D'],favoriteSymbols:[],recentSymbols:[],watchlists:[],activeWatchlist:null,layouts:[],activeLayout:null};const frame=document.getElementById('chartframe');
  window.addEventListener('message',e=>{
   if(e.origin!=='null'||e.source!==frame.contentWindow||e.data?.nonce!==nonce)return;
   if(e.data.type==='psp-background-alert-request'){const m=e.data;window.fixtureBgCalls.push({action:m.action,id:m.id,value:m.value});let result;
    if(!window.fixtureBgAvailable)result={ok:false,unavailable:true,error:'Background alerts are not activated yet.'};
    else if(m.action==='list')result={ok:true,rules:window.fixtureBackground,history:window.fixtureBackgroundHistory};
    else if(m.action==='create'){const rule={...m.value,id:m.id,symbol:'XAUUSD',active:true,created_at:new Date().toISOString(),armed_at:new Date().toISOString(),fired_at:null,fired_count:0};window.fixtureBackground.push(rule);result={ok:true,rule};}
    else if(m.action==='update'){const rule=window.fixtureBackground.find(a=>a.id===m.id);if(rule){Object.assign(rule,m.value);result={ok:true,rule};}else result={ok:false,error:'Not found'};}
    else if(m.action==='remove'){window.fixtureBackground=window.fixtureBackground.filter(a=>a.id!==m.id);result={ok:true};}
    frame.contentWindow.postMessage({type:'psp-background-alert-result',nonce,requestId:m.requestId,...result},'*');return;}
if(e.data.type==='psp-unified-gold-request'){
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





 const f=page.frameLocator('#chartframe');
 await f.locator('#history-status[data-first]').waitFor({state:'attached',timeout:30000});
 await f.locator('.drawing-note').filter({hasText:'Cloud saved'}).waitFor({state:'attached',timeout:30000});
 await f.locator('#alerts-open').click();await f.locator('#background-alert-status').filter({hasText:'not activated'}).waitFor();
 await f.locator('#alert-create').click();const dialog=f.locator('#alert-dialog');await dialog.waitFor();assert.equal(await dialog.locator('#alert-mode option[value="background"]').evaluate(e=>e.disabled),true);
 await dialog.locator('#alert-name').fill('Foreground remains');await dialog.locator('#alert-kind').selectOption('cross');await dialog.locator('#alert-value').fill('2650');await dialog.locator('#alert-save').click();
 await page.waitForFunction(()=>window.fixturePrefs.alerts?.some(a=>a.name==='Foreground remains'));assert.equal(await page.evaluate(()=>window.fixtureBackground.length),0);
 await page.evaluate(()=>{window.fixtureBgAvailable=true});await f.locator('#background-alert-refresh').click();await f.locator('#background-alert-status').filter({hasText:/^Background price alerts available\.$/}).waitFor();
 for(const [kind,price] of [['cross',2610],['above',2620],['below',2600]]){await f.locator('#alert-create').click();await dialog.locator('#alert-mode').selectOption('background');assert.equal(await dialog.locator('#alert-kind option[value="indicator"]').evaluate(e=>e.disabled),true);assert.match(await dialog.locator('#alert-mode-note').innerText(),/approx\. 6 minutes/);await dialog.locator('#alert-kind').selectOption(kind);await dialog.locator('#alert-value').fill(String(price));await dialog.locator('#alert-name').fill('Gold '+kind);await dialog.locator('#alert-message').fill('Test '+kind);await dialog.locator('#alert-frequency').selectOption('repeat');await dialog.locator('#alert-save').click();await page.waitForFunction(k=>window.fixtureBackground.some(a=>a.kind===k),kind);await f.locator('#background-alert-list .alert-row').filter({hasText:'Gold '+kind}).waitFor();}
 const row=()=>f.locator('#background-alert-list .alert-row').filter({hasText:'Gold cross'}).first();
 await row().getByRole('button',{name:'Pause',exact:true}).click();await row().getByRole('button',{name:'Resume',exact:true}).waitFor();await row().getByRole('button',{name:'Resume',exact:true}).click();await row().getByRole('button',{name:'Pause',exact:true}).waitFor();
 await row().getByRole('button',{name:'Edit',exact:true}).click();assert.equal(await dialog.locator('#alert-mode').inputValue(),'background');await dialog.locator('#alert-value').fill('2615');await dialog.locator('#alert-save').click();await page.waitForFunction(()=>window.fixtureBackground.some(a=>a.kind==='cross'&&a.price===2615));await row().filter({hasText:'2615'}).waitFor();
 await row().getByRole('button',{name:'Duplicate',exact:true}).click();await dialog.locator('#alert-name').fill('Cross copy');await dialog.locator('#alert-save').click();await f.locator('#background-alert-list .alert-row').filter({hasText:'Cross copy'}).waitFor();await f.locator('#background-alert-list .alert-row').filter({hasText:'Cross copy'}).getByRole('button',{name:'Delete',exact:true}).click();await page.waitForFunction(()=>!window.fixtureBackground.some(a=>a.name==='Cross copy'));
 await page.evaluate(()=>{const a=window.fixtureBackground.find(a=>a.kind==='above'),b=window.fixtureBackground.find(a=>a.kind==='below');a.frequency='once';a.active=false;a.fired_at=new Date().toISOString();a.fired_count=1;b.expires_at=new Date(Date.now()-1000).toISOString();b.active=false;window.fixtureBackgroundHistory=[{id:crypto.randomUUID(),alert_id:a.id,symbol:'XAUUSD',kind:a.kind,price:a.price,name:a.name,message:a.message,fired_at:a.fired_at,push_state:'sent'}];});
 await f.locator('#background-alert-refresh').click();await f.locator('#background-alert-list .alert-row[data-state="triggered"]').waitFor();await f.locator('#background-alert-list .alert-row[data-state="expired"]').waitFor();await f.locator('#notifications-open').click();await f.locator('#background-alert-history .alert-row').filter({hasText:'Push accepted'}).waitFor();assert.match(await f.locator('#side-notifications').innerText(),/not confirmation of phone delivery/);
 await page.evaluate(html=>{document.getElementById('chartframe').srcdoc=html},html);await f.locator('.drawing-note').filter({hasText:'Cloud saved'}).waitFor({state:'attached',timeout:30000});await f.locator('#alerts-open').click(); // may already be restored, reopen if needed
 if(!await f.locator('#side-alerts').isVisible())await f.locator('#alerts-open').click();await f.locator('#background-alert-list .alert-row').filter({hasText:'Gold cross'}).waitFor();
 assert.equal(await page.evaluate(()=>window.fixtureBackground.length),3);assert.deepEqual(errors,[]);await mkdir('background-alert-evidence',{recursive:true});await page.screenshot({path:'background-alert-evidence/alerts.png'});
 console.log('PASS background alert browser: unavailable fallback, foreground preservation, three price conditions, create/edit/pause/resume/duplicate/delete, triggered/expired, history, refresh');
}finally{await browser.close();}
