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




 const f=page.frameLocator('#chartframe'),area=f.locator('#chart');
 await f.locator('#history-status[data-first]').waitFor({state:'attached',timeout:30000});
 await f.locator('.drawing-note').filter({hasText:'Cloud saved'}).waitFor({state:'attached',timeout:30000});
 assert.equal(await f.locator('[data-drawing]').evaluateAll(xs=>new Set(xs.map(x=>x.dataset.drawing)).size),71);
 const read=()=>page.evaluate(()=>window.fixtureRows),row=async kind=>(await read()).find(r=>r.kind===kind);
 const waitRow=async(kind,text)=>page.waitForFunction(({kind,text})=>window.fixtureRows.some(r=>r.kind===kind&&r.style?.text===text),{kind,text});
 const select=async kind=>{const b=f.locator('[data-drawing="'+kind+'"]').first();if(!await b.isVisible()){const group=kind==='rectangle'?'shapes':kind==='trendline'?'lines':kind==='fibonacci'?'fibs':'annotations';await f.locator('[data-tool-group="'+group+'"]').click();}await b.click({timeout:5000});};
 // Activate via the real toolbar button, then type directly in the chart.
 const place=async(kind,x,y)=>{await select(kind);await area.click({position:{x,y}});if(kind==='callout')await area.click({position:{x:x+80,y:y-30}});const input=f.getByRole('textbox',{name:'Drawing text'});await input.waitFor({timeout:8000});await input.fill('First '+kind);await input.press('Enter');await waitRow(kind,'First '+kind);};
 for(const [kind,x,y] of [['text',250,260],['anchored-text',480,200],['note',700,330],['price-label',900,400],['callout',360,510]]){await place(kind,x,y);console.log('TEXT_CREATED',kind);}
 const first=await row('text'),anchors=await row('anchored-text');assert.ok(anchors.style.screenAnchor.every(n=>n>=0&&n<=1));
 const geo=async r=>area.evaluate((_,row)=>{const chart=window.__fixtureChart,b=chart.paneBounds();return window.PSPChartCore.annotationGeometry(row,chart.project,b.width,b.height,chart.formatPresentationPrice)},r);
 let g=await geo(first);await area.dblclick({position:{x:g.x+g.w/2,y:g.y+g.h/2}});const input=f.getByRole('textbox',{name:'Drawing text'});await input.fill('Edited text\nSecond line');await input.press('Enter'); // multiline accepted via paste, Enter saves
 await waitRow('text','Edited text\nSecond line');
 await f.locator('#floating-settings').click();await f.locator('#drawing-dialog').waitFor();await f.locator('#draw-text-font').selectOption('Georgia');await f.locator('#draw-text-bold').check();await f.locator('#draw-text-italic').check();await f.locator('#draw-text-size').selectOption('18');await f.locator('#draw-text-align').selectOption('left');await f.locator('#draw-text-width').fill('180');await f.locator('#draw-text-width').press('Tab');await f.locator('#drawing-dialog .dialog-close').click();
 const formatted=await row('text');assert.equal(formatted.style.fontFamily,'Georgia');assert.equal(formatted.style.bold,true);assert.equal(formatted.style.italic,true);assert.equal(formatted.style.textWidth,180);assert.equal((await geo(formatted)).lines.length,2);console.log('TEXT_FORMATTING_PASS');
 const drag=async (x,y,dx,dy)=>{const b=await area.boundingBox();await page.mouse.move(b.x+x,b.y+y);await page.mouse.down();await page.mouse.move(b.x+x+dx,b.y+y+dy,{steps:8});await page.mouse.up();};
 g=await geo(formatted);await drag(g.x+g.w,g.y+g.h/2,50,0);await page.waitForFunction(()=>window.fixtureRows.find(r=>r.kind==='text')?.style?.textWidth>180);
 const ag=await geo(anchors);await drag(ag.x+ag.w/2,ag.y+ag.h/2,35,40);await page.waitForFunction(a=>window.fixtureRows.find(r=>r.kind==='anchored-text')?.style.screenAnchor[0]>a,anchors.style.screenAnchor[0]);
 // Existing drawing infrastructure remains in use. Verify two-anchor creation and real cursor-to-price mapping.
 for(const [kind,x,y] of [['rectangle',155,150],['trendline',250,620],['fibonacci',650,530]]){await select(kind);await drag(x,y,120,-50);await page.waitForFunction(k=>window.fixtureRows.some(r=>r.kind===k),kind);assert.equal((await row(kind)).points.length,2);}
 const coordinates=await area.evaluate(()=>{const chart=window.__fixtureChart,b=chart.paneBounds(),x=b.width*.55,y=b.height*.5,p=chart.pointAt(x,y,false),q=chart.project(p),m=chart.pointAt(x,y,2),bars=chart.displayedRows();return {error:Math.hypot(q.x-x,q.y-y),snapped:bars.some(r=>r.time===m.time&&[r.open,r.high,r.low,r.close].includes(m.price))}});assert.ok(coordinates.error<2,JSON.stringify(coordinates));assert.ok(coordinates.snapped,JSON.stringify(coordinates));console.log('RECTANGLE_TRENDLINE_FIB_CURSOR_MAGNET_PASS');
 const saved=await read(),before=await geo(await row('anchored-text'));const box=await area.boundingBox();await page.mouse.move(box.x+box.width*.7,box.y+box.height*.5);await page.mouse.wheel(0,-350);await page.waitForTimeout(250);const after=await geo(await row('anchored-text'));assert.equal(before.x,after.x);assert.equal(before.y,after.y);assert.deepEqual(await read(),saved);
 await f.locator('#interval-open').click();await f.locator('#interval-list').getByRole('button',{name:'5m',exact:true}).click();await f.locator('#displayed-timeframe[data-displayed-resolution="5"]').waitFor({timeout:30000});assert.deepEqual(await read(),saved);
 await page.evaluate(html=>{document.getElementById('chartframe').srcdoc=html},html);await f.locator('.drawing-note').filter({hasText:'Cloud saved'}).waitFor({state:'attached',timeout:30000});assert.deepEqual(await read(),saved);console.log('ANCHOR_RESIZE_TIMEFRAME_REOPEN_PASS');
 await mkdir('text-tool-evidence',{recursive:true});await page.screenshot({path:'text-tool-evidence/annotations.png'});assert.deepEqual(errors,[]);
 console.log('PROFESSIONAL_TEXT_BROWSER_PASS');
}finally{await browser.close();}
