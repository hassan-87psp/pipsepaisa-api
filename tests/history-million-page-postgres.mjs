// Real PostgreSQL million-observation paging fixture. No market data or production credentials.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import os from 'node:os';
import pg from 'pg';
const {Pool}=pg;
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright';
import {createCentralResolutionRepository} from '../lib/history-central-resolution-reader.mjs';
import {createCentralChartHistory} from '../lib/history-central-chart-service.mjs';
import access from '../lib/private-chart-access.cjs';
assert.equal(process.env.PGHOST,'127.0.0.1');assert.equal(process.env.PGDATABASE,'history_fixture');assert.equal(process.env.PGUSER,'postgres');
function psql(sql,params=[]){
 const input=sql.replace(/\$(\d+)/g,(_,n)=>"convert_from(decode('"+Buffer.from(String(params[Number(n)-1]),'utf8').toString('base64')+"','base64'),'UTF8')")+';\n';
 const r=spawnSync('psql',['-X','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',maxBuffer:96*1024*1024});if(r.status!==0)throw Error(r.stderr);return r.stdout.trim();
}
assert.equal(psql('SELECT current_database()'),'history_fixture');
const base=Date.UTC(2000,0,1),min=60000,count=1000000,end=base+count*min,asOf=Date.UTC(2025,0,1),iso=t=>new Date(t).toISOString();
const id=Number(psql("INSERT INTO psp_history_v2.series(collection_provider,upstream_source,instrument,source_symbol,timeframe,price_basis,source_timezone,volume_type,calendar_id,origin,rights_state,rights_evidence_ref) VALUES('million-fixture','fixture-source','XAUUSD','GOLD','M1','bid','UTC','tick','fixture-calendar','native','approved','fixture-only') RETURNING id").split('\n')[0]);assert.ok(Number.isSafeInteger(id)&&id>0);
const loaded=performance.now();
psql("INSERT INTO psp_history_v2.candles(series_id,open_time,end_time,open_price,high_price,low_price,close_price,volume,is_closed,is_incomplete,source_revision) SELECT "+id+",t,t+interval '1 minute',100+(i%41)::numeric/10,103+(i%41)::numeric/10,99+(i%41)::numeric/10,102+(i%41)::numeric/10,2,true,false,'fixture-only' FROM generate_series(0,999999) i CROSS JOIN LATERAL (SELECT '2000-01-01 UTC'::timestamptz+i*interval '1 minute' AS t) x");
const loadMs=performance.now()-loaded;psql('ANALYZE psp_history_v2.candles');assert.equal(psql('SELECT count(*) FROM psp_history_v2.candles WHERE series_id='+id),String(count));
const a={seriesId:id,provider:'million-fixture',upstreamSource:'fixture-source',instrument:'XAUUSD',sourceSymbol:'GOLD',timeframe:'M1',priceBasis:'bid',volumeType:'tick',sourceTimezone:'UTC',calendarId:'fixture-calendar',rightsEvidence:'fixture-only',availabilityEvidence:'fixture-availability'};
const registry=[{providerId:a.provider,instrument:a.instrument,sourceSymbol:a.sourceSymbol,nativeTimeframe:a.timeframe,claimedEarliestDate:null,observedEarliestDate:iso(base),observedLatestDate:iso(end-min),observedRows:count,upstreamSource:a.upstreamSource,priceBasis:a.priceBasis,volumeType:a.volumeType,sourceTimezone:a.sourceTimezone,calendarId:a.calendarId,rightsStatus:'approved',rightsEvidenceRef:a.rightsEvidence,availabilityEvidenceRef:a.availabilityEvidence,verifiedAt:'2026-12-08',activationStatus:'enabled',collectionLimits:{maxBarsPerRequest:1000,requestsPerMinute:60,bulkDownload:'no',authentication:'none',updateFrequency:'fixture'}}];
const measured=[];const query=async(sql,params)=>{const started=performance.now(),out=psql(sql,params),rows=out?out.split('\n').map(row=>({row:JSON.parse(row)})):[];if(sql.includes('ORDER BY c.open_time'))measured.push({ms:performance.now()-started,limit:params[3],rows:rows.length,sql,params});return {rows};};
const repo=createCentralResolutionRepository({query}),calendar={id:a.calendarId,bucketFor(t){const start=Math.floor(t/(5*min))*5*min;return {start,end:start+5*min,expectedOpenTimes:Array.from({length:5},(_,i)=>start+i*min)};}};
const service=createCentralChartHistory({repo,approvals:[a],registry,calendars:{[a.calendarId]:calendar},clock:()=>asOf,derivedSourceRows:6000});
const handler=access.createHandler({authorize:async h=>h==='Bearer fixture.owner.token',centralHistory:service});
const fetchPage=async(q,token='Bearer fixture.owner.token')=>{const res={statusCode:0,body:null,setHeader(){},status(n){this.statusCode=n;return this;},json(b){this.body=b;return this;},end(){return this;}};await handler({method:'POST',headers:{origin:'https://www.pipsepaisa.com',authorization:token},body:{mode:'central-history',query:q}},res);return res;};
const q={symbol:'XAUUSD',target:'M1',start:base,end,limit:1000,direction:'backward'};
const recent=await fetchPage(q);assert.equal(recent.statusCode,200);assert.equal(recent.body.bars.length,1000);assert.equal(recent.body.bars[0].openTime,end-1000*min);assert.equal(recent.body.bars.at(-1).endTime,end);
const older=await fetchPage({...q,cursor:recent.body.previousCursor});assert.equal(older.body.bars.at(-1).endTime,recent.body.bars[0].openTime);
const roundtrip=await fetchPage({...q,direction:'forward',cursor:older.body.nextCursor});assert.deepEqual(roundtrip.body.bars,recent.body.bars);
for(const offset of [0,100000,250000,500000,750000,998000]){
 const direct=await fetchPage({...q,start:base+offset*min,direction:'forward'});assert.equal(direct.statusCode,200);assert.equal(direct.body.bars[0].openTime,base+offset*min);assert.equal(direct.body.bars.length,1000);assert.equal(direct.body.bars.at(-1).openTime,base+(offset+999)*min);
}
assert.ok(measured.every(r=>r.limit===1001&&r.rows<=1001));
const plans=[];
for(const r of [measured[0],measured.at(-1)]){
 const sql=r.sql.replace('SELECT to_jsonb(c) AS row','SELECT c.open_time');const plan=JSON.parse(psql('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) '+sql,r.params))[0];
 function inspect(node){if(node['Relation Name']==='candles')assert.match(node['Node Type'],/Index/);for(const child of node.Plans??[])inspect(child);}
 inspect(plan.Plan);assert.ok(plan.Plan['Actual Rows']<=1001);plans.push({executionMs:plan['Execution Time'],sharedHitBlocks:plan.Plan['Shared Hit Blocks'],sharedReadBlocks:plan.Plan['Shared Read Blocks']});
}
const nativeTimings=measured.map(r=>r.ms).sort((a,b)=>a-b);measured.length=0;
const d=await fetchPage({...q,target:'M5'});assert.equal(d.statusCode,200);assert.equal(d.body.bars.length,1000);assert.equal(d.body.bars.at(-1).endTime,end);assert.ok(d.body.bars.every(b=>b.sourceCount===5&&b.volume===10&&b.closed));assert.ok(measured.every(r=>r.limit===6001&&r.rows<=6001));
const d2=await fetchPage({...q,target:'M5',cursor:d.body.previousCursor});assert.equal(d2.body.bars.at(-1).endTime,d.body.bars[0].openTime);
assert.equal((await fetchPage(q,'Bearer fixture.other.token')).statusCode,403);
assert.equal((await fetchPage({...q,cursor:{...recent.body.previousCursor,seriesId:id+1}})).statusCode,400);
assert.equal(psql('SELECT count(*) FROM psp_history_v2.candles WHERE series_id='+id),String(count));
const size=Number(psql("SELECT pg_total_relation_size('psp_history_v2.candles')"));
console.log('STEP11_MILLION_POSTGRES_PASS',JSON.stringify({fixtureOnly:true,rows:count,loadMs,relationBytes:size,nativePageLimit:1001,nativePageMedianMs:nativeTimings[Math.floor(nativeTimings.length/2)],nativePageMaxMs:nativeTimings.at(-1),indexedPlans:plans,derivedPageLimit:6001,derivedPageMaxMs:Math.max(...measured.map(r=>r.ms)),backwardForwardRoundtrip:true,directDeepSeek:true,ownerGate:true,cpu:os.cpus()[0]?.model}));

if(process.env.PSP_INTEGRATED_BROWSER==='1'){
 const pool=new Pool({host:'127.0.0.1',database:'history_fixture',user:'postgres',password:process.env.PGPASSWORD,port:Number(process.env.PGPORT||5432),max:8,statement_timeout:8000,query_timeout:10000,connectionTimeoutMillis:5000});
 const timings=[];let peak=0,active=0;const sqlQuery=async(sql,params,{signal}={})=>{
  if(signal?.aborted)throw Error('Cancelled');
  const t=performance.now();active++;peak=Math.max(peak,active);
  try{const result=await pool.query(sql,params);if(signal?.aborted)throw Error('Cancelled');if(sql.includes('ORDER BY c.open_time'))timings.push({ms:performance.now()-t,rows:result.rowCount,limit:params[3]});return result;}
  finally{active--;}
 };
 const cal={id:a.calendarId,bucketFor(t,{source,target}){
  const widths={M1:1,M2:2,M3:3,M5:5,M10:10,M15:15,M30:30,M45:45,H1:60,H2:120,H3:180,H4:240,H6:360,H8:480,H12:720,D1:1440};
  const day=86400000,sw=widths[source]*min;let start,end;
  if(target==='W1'){const d=new Date(t);start=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()-(d.getUTCDay()+6)%7);end=start+7*day;}
  else if(target==='MN1'){const d=new Date(t);start=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1);end=Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1);}
  else{const width=widths[target]*min;start=Math.floor(t/width)*width;end=start+width;}
  return {start,end,expectedOpenTimes:Array.from({length:(end-start)/sw},(_,i)=>start+i*sw)};
 }};
 const sources=[a],regs=[...registry];
 // Real, independent fixture series for representative instruments and native source resolutions.
 for(const [instrument,frame,width,n] of [['XAUUSD','H1',60*min,16000],['XAUUSD','H4',240*min,4000],['XAUUSD','D1',1440*min,690],['EURUSD','M1',min,10000],['XAGUSD','M1',min,10000],['BTCUSD','M1',min,10000],['US30','M1',min,10000],['WTIUSD','M1',min,10000]]){
  const s={...a,instrument,sourceSymbol:instrument==='XAUUSD'?'GOLD':instrument,timeframe:frame};
  const r=await pool.query("INSERT INTO psp_history_v2.series(collection_provider,upstream_source,instrument,source_symbol,timeframe,price_basis,source_timezone,volume_type,calendar_id,origin,rights_state,rights_evidence_ref) VALUES($1,$2,$3,$4,$5,$6,'UTC','tick',$7,'native','approved','fixture-only') RETURNING id",[s.provider,s.upstreamSource,s.instrument,s.sourceSymbol,s.timeframe,s.priceBasis,s.calendarId]);s.seriesId=Number(r.rows[0].id);
  await pool.query("INSERT INTO psp_history_v2.candles(series_id,open_time,end_time,open_price,high_price,low_price,close_price,volume,is_closed,is_incomplete,source_revision) SELECT $1,t,t+$2::bigint*interval '1 millisecond',200+(i%41)::numeric/10,203+(i%41)::numeric/10,199+(i%41)::numeric/10,202+(i%41)::numeric/10,2,true,false,'fixture-only' FROM generate_series(0,$3::integer-1) i CROSS JOIN LATERAL (SELECT '2000-01-01 UTC'::timestamptz+i*$2::bigint*interval '1 millisecond' AS t) x",[s.seriesId,width,n]);
  sources.push(s);regs.push({...registry[0],instrument,sourceSymbol:s.sourceSymbol,nativeTimeframe:frame,observedRows:n,observedLatestDate:iso(base+(n-1)*width)});
 }
 const actual=createCentralChartHistory({repo:createCentralResolutionRepository({query:sqlQuery}),approvals:sources,registry:regs,calendars:{[a.calendarId]:cal},clock:Date.now,derivedSourceRows:60000});
 const api=access.createHandler({authorize:async h=>h==='Bearer fixture.owner.token',centralHistory:actual,history:async()=>({status:503,body:{error:'Legacy fixture intentionally unavailable'}})});
 const invoke=async(query,token='Bearer fixture.owner.token')=>{const r={code:0,body:null,setHeader(){},status(n){this.code=n;return this;},json(b){this.body=b;return this;},end(){return this;}};await api({method:'POST',headers:{origin:'https://www.pipsepaisa.com',authorization:token},body:{mode:'central-history',query}},r);return r;};
 const derived={};for(const target of ['M1','M2','M3','M5','M10','M15','M30','M45','H1','H2','H3','H4','H6','H8','H12','D1','W1','MN1']){
  timings.length=0;const t=performance.now(),query={...q,target,limit:50};const r=await invoke(query);assert.equal(r.code,200,target);assert.ok(r.body.bars.length>0,target);assert.ok(r.body.bars.every(b=>b.closed&&b.instrument==='XAUUSD'&&b.resolution===target&&b.endTime<=query.end),target);
  assert.ok(timings.every(x=>x.rows<=x.limit&&x.limit<=60001),target);if(['M2','M3','M5','M10','M15','M30','M45'].includes(target))assert.ok(timings.every(x=>x.limit<=3001),'small derived page must avoid full source cap '+target);
  derived[target]={bars:r.body.bars.length,source:r.body.sourceResolution,ms:performance.now()-t,maxSourceRows:Math.max(...timings.map(x=>x.rows))};
 }
 for(const instrument of ['EURUSD','XAGUSD','BTCUSD','US30','WTIUSD']){
  const r=await invoke({...q,symbol:instrument,limit:10});assert.equal(r.code,200);assert.equal(r.body.bars.length,10);assert.ok(r.body.bars.every(b=>b.instrument===instrument&&b.open>=200));const invalid=await invoke({...q,symbol:instrument,cursor:recent.body.previousCursor});assert.equal(invalid.code,400);
 }
 console.log('STEP11_ALL_RESOLUTIONS',JSON.stringify(derived));
 // Actual HTTP transport and bounded isolated connection pool.
 const server=createServer(async(req,res)=>{
  if(req.method!=='POST'||req.url!=='/api/private-chart'){res.writeHead(404).end();return;}
  let body='';for await(const chunk of req){body+=chunk;if(body.length>4096){res.writeHead(413).end();return;}}
  req.body=body;res.status=function(n){this.statusCode=n;return this;};res.json=function(v){this.setHeader('Content-Type','application/json');this.end(JSON.stringify(v));return this;};
  await api(req,res);
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const endpoint='http://127.0.0.1:'+server.address().port+'/api/private-chart';
 const call=async(query)=>{const t=performance.now();const response=await fetch(endpoint,{method:'POST',headers:{Origin:'https://www.pipsepaisa.com',Authorization:'Bearer fixture.owner.token','Content-Type':'application/json'},body:JSON.stringify({mode:'central-history',query})});const payload=await response.text();assert.equal(response.status,200,payload);return {ms:performance.now()-t,bytes:Buffer.byteLength(payload),body:JSON.parse(payload)};};
 try{
  for(const concurrency of [1,5,10,25,50]){
   peak=0;timings.length=0;const start=performance.now();const heapBefore=process.memoryUsage().heapUsed;const values=await Promise.all(Array.from({length:concurrency},(_,i)=>call({...q,limit:1000,start:base+i*1000*min,direction:'forward'})));
   const sorted=values.map(x=>x.ms).sort((a,b)=>a-b),p=p=>sorted[Math.floor((sorted.length-1)*p)];assert.ok(values.every(x=>x.body.bars.length===1000));assert.ok(pool.totalCount<=8);
   console.log('STEP11_CONCURRENT_HTTP',JSON.stringify({concurrency,medianMs:p(.5),p95Ms:p(.95),maxMs:sorted.at(-1),batchMs:performance.now()-start,connections:pool.totalCount,maxOutstandingQueries:peak,queryMaxMs:Math.max(...timings.map(x=>x.ms)),meanPayloadBytes:values.reduce((n,x)=>n+x.bytes,0)/values.length,heapBefore,heapAfter:process.memoryUsage().heapUsed,errors:0}));
  }
  const root='https://www.pipsepaisa.com/advancedcharts/',browser=await chromium.launch({headless:true});
  try{
   const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[],requests=[];let delayed=null;const seenPages=new Map();
   page.on('pageerror',e=>errors.push(e.message));
   const frontend=resolve('frontend/advancedcharts');
   const parentHtml=`<!doctype html><html><body><div id="host" style="height:95vh;display:flex;flex-direction:column"></div><style>iframe{width:100%;flex:1;min-height:0;border:0}</style><script type="module">import {mountGoldHistory} from './gold-history-bridge.mjs';const client={auth:{getSession:async()=>({data:{session:{user:{id:'fixture-owner'},access_token:'fixture.owner.token'}}})},rpc:async()=>({data:true})};window.dispose=mountGoldHistory({client,request:fetch,owner:'fixture-owner',isCurrent:()=>true,host:document.querySelector('#host'),win:window,doc:document,centralEnabled:true});</script></body></html>`;
   await page.route('https://pipsepaisa-api.vercel.app/api/private-chart',async route=>{
    const request=route.request();if(request.method()==='OPTIONS')return route.fulfill({status:204,headers:{'access-control-allow-origin':'https://www.pipsepaisa.com','access-control-allow-methods':'POST, OPTIONS','access-control-allow-headers':'authorization,content-type'}});
    const t=performance.now(),body=request.postData(),parsed=JSON.parse(body);if(delayed&&parsed.query?.symbol===delayed.symbol&&parsed.query?.target===delayed.target)await new Promise(r=>setTimeout(r,delayed.ms));const sqlStart=timings.length;const response=await fetch(endpoint,{method:'POST',headers:{Origin:'https://www.pipsepaisa.com',Authorization:request.headers().authorization||'','Content-Type':'application/json'},body});const payload=await response.text();
    const result=JSON.parse(payload);if(parsed.mode==='central-history'&&response.ok&&result.bars?.length){const key=result.symbol+':'+result.target,rows=result.bars;const verified=seenPages.get(key)??new Map();for(const b of rows)verified.set(b.openTime/1000,b.close);seenPages.set(key,verified);}requests.push({query:parsed.query,mode:parsed.mode,status:response.status,ms:performance.now()-t,bytes:Buffer.byteLength(payload),sqlMs:timings.slice(sqlStart).reduce((n,v)=>n+v.ms,0)});
    return route.fulfill({status:response.status,contentType:'application/json',headers:{'access-control-allow-origin':'https://www.pipsepaisa.com','cache-control':'no-store'},body:payload});
   });
   await page.route('https://cdn.jsdelivr.net/npm/lightweight-charts@5.0.8/dist/lightweight-charts.standalone.production.js',async r=>r.fulfill({contentType:'application/javascript',body:await readFile('node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js')}));
   await page.route(root+'**',async route=>{const name=new URL(route.request().url()).pathname.split('/').at(-1);if(name==='__db-fixture')return route.fulfill({contentType:'text/html',body:parentHtml});if(name==='__chart-probe.js')return route.fulfill({contentType:'application/javascript',body:`(()=>{const orig=window.LightweightCharts;window.LightweightCharts={...orig,createChart(...args){const chart=orig.createChart(...args);window.__chart=chart;window.__creates=(window.__creates||0)+1;const add=chart.addSeries.bind(chart);chart.addSeries=(...a)=>{const s=add(...a);window.__series=s;return s;};return chart;}};})();`});if(name==='gold-history.html')return route.fulfill({contentType:'text/html',body:(await readFile(resolve(frontend,name),'utf8')).replace('<script defer src="./central-history-bundle.js','<script defer src="./__chart-probe.js"></script><script defer src="./central-history-bundle.js')});if(!/^[a-zA-Z0-9._-]+$/.test(name))return route.abort();try{return route.fulfill({contentType:name.endsWith('.html')?'text/html':name.endsWith('.css')?'text/css':'application/javascript',headers:{'access-control-allow-origin':'*'},body:await readFile(resolve(frontend,name))});}catch{return route.abort();}});
   const t=performance.now();await page.goto(root+'__db-fixture');const f=page.frameLocator('iframe'),s=f.locator('#status');await f.locator('#status[data-central-rows]').waitFor({timeout:30000});await f.locator('#resolution').selectOption('M1');await f.locator('#status[data-central-rows]').waitFor({timeout:30000});const initialMs=performance.now()-t;
   assert.equal(Number(await s.getAttribute('data-central-last')),(end-min)/1000);assert.ok(requests.some(r=>r.mode==='central-history'&&r.status===200&&r.query.target==='M1'));
   const navigation=[];for(let i=0;i<13;i++){
    await f.locator('#status:not([data-central-pending])').waitFor();const before=Number(await s.getAttribute('data-central-first')),started=performance.now();await f.locator('#older').click();await s.evaluate((e,b)=>new Promise((ok,fail)=>{const k=setInterval(()=>{if(Number(e.dataset.centralFirst)<b){clearInterval(k);clearTimeout(timer);ok();}},20);const timer=setTimeout(()=>{clearInterval(k);fail(Error('database page missing'));},15000);}),before);navigation.push(performance.now()-started);
   }
   const cached=Number(await s.getAttribute('data-central-cached-rows')),packed=Number(await s.getAttribute('data-central-cache-bytes')),rendered=Number(await s.getAttribute('data-central-rows'));assert.ok(cached<=64000&&packed<=2560000&&rendered<=12000);
   await f.locator('#status:not([data-central-pending])').waitFor();const last=Number(await s.getAttribute('data-central-last'));await f.getByRole('button',{name:'Newer',exact:true}).click();await s.evaluate((e,b)=>new Promise((ok,fail)=>{const k=setInterval(()=>{if(Number(e.dataset.centralLast)>b){clearInterval(k);clearTimeout(timer);ok();}},20);const timer=setTimeout(()=>{clearInterval(k);fail(Error('database forward page missing'));},15000);}),last);
   await page.evaluate(()=>window.dispose());assert.equal(await page.locator('iframe').count(),0);assert.deepEqual(errors,[]);
   console.log('STEP11_POSTGRES_BROWSER_PASS',JSON.stringify({fixtureOnly:true,frontendRevision:'d898cbcb9a6f82b223fcc4da56e1402e1fbd54a1',initialMs,navMaxMs:Math.max(...navigation),httpMaxMs:Math.max(...requests.filter(r=>r.mode==='central-history').map(r=>r.ms)),cached,packed,rendered,requests:requests.length,forwardRefetch:true,authenticated:true,disposal:true}));
   // Step 13: same real database and authenticated endpoint, newly accepted frontend.
   // No mocked candle responses. Fresh iframe only between independent scenarios.
   await page.goto(root+'__db-fixture');await f.locator('#status[data-central-identity="XAUUSD:M5"]').waitFor({timeout:30000});const frame=page.frames().find(x=>x.url().includes('gold-history.html'));assert.ok(frame);await frame.waitForFunction(()=>window.__series?.data().length>0);
   const cdp=await page.context().newCDPSession(page);await cdp.send('Performance.enable');
   const memory=async()=>{const p=await cdp.send('Performance.getMetrics'),d=await cdp.send('Memory.getDOMCounters');return {heap:p.metrics.find(x=>x.name==='JSHeapUsedSize').value,nodes:d.nodes,listeners:d.jsEventListeners};};
   const beforeMemory=await memory(),samples=[];let peakHeap=beforeMemory.heap,maxRows=0,maxBytes=0,previous='XAUUSD:M5';
   await frame.evaluate(()=>{window.__canvas=document.querySelector('#chart canvas');window.__initialChart=window.__chart;});
   async function choose(symbol,target){
    const key=symbol+':'+target;if(key===previous)return;const n=requests.length;
    const result=await frame.evaluate(async({symbol,target,key})=>{
     const s=document.querySelector('#status'),input=document.querySelector('[aria-label="Historical instrument"]'),r=document.querySelector('#resolution'),t=performance.now();input.value=symbol;r.value=target;r.dispatchEvent(new Event('change'));const buttonResponseMs=performance.now()-t;
     await new Promise((ok,fail)=>{const deadline=performance.now()+20000;function check(){if(s.dataset.centralIdentity===key&&s.dataset.centralRows)return ok();if(performance.now()>deadline)return fail(Error('Missing actual database render '+key+' '+s.textContent));requestAnimationFrame(check);}check();});
     const rows=window.__series.data(),last=rows.at(-1);await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return {buttonResponseMs,firstRenderMs:Number(s.dataset.centralFirstRenderMs),paintReadyMs:performance.now()-t,cache:s.dataset.centralCacheHit==='true',first:rows[0]?.time,last:last?.time,close:last?.close,cached:Number(s.dataset.centralTotalCachedRows),bytes:Number(s.dataset.centralTotalCacheBytes),rendered:rows.length,stable:window.__chart===window.__initialChart&&document.querySelector('#chart canvas')===window.__canvas&&window.__creates===1};
    },{symbol,target,key});
    const expected=seenPages.get(key);assert.ok(expected?.has(result.last),key+' rendered timestamp must exist in actual HTTP response');assert.equal(result.close,expected.get(result.last),key+' OHLC');assert.ok(result.stable&&result.cached<=64000&&result.bytes<=2560000&&result.rendered<=12000);assert.ok(Number.isFinite(result.firstRenderMs));
    const work=requests.slice(n).filter(r=>r.mode==='central-history'&&r.query.symbol===symbol&&r.query.target===target);if(result.cache)assert.ok(work.every(r=>r.query.direction==='backward'&&r.query.end<=result.first*1000),key+' cached switch duplicated its initial query');else assert.ok(work.length&&work.every(x=>x.status===200),key+' uncached query missing');
    samples.push({...result,key,kind:previous.split(':')[0]===symbol?'timeframe':'instrument',httpMs:work.reduce((a,b)=>a+b.ms,0),dbMs:work.reduce((a,b)=>a+b.sqlMs,0)});previous=key;maxRows=Math.max(maxRows,result.cached);maxBytes=Math.max(maxBytes,result.bytes);peakHeap=Math.max(peakHeap,(await memory()).heap);
   }
   const all=['M1','M2','M3','M5','M10','M15','M30','M45','H1','H2','H3','H4','H6','H8','H12','D1','W1','MN1'];for(const target of all)await choose('XAUUSD',target);
   for(let i=0;i<100;i++){const [symbol,target]=[['XAUUSD','M1'],['XAUUSD','M5'],['EURUSD','M5'],['BTCUSD','M5']][i%4];await choose(symbol,target);}
   assert.equal(new Set(samples.filter(x=>x.key.startsWith('XAUUSD:')).map(x=>x.key.split(':')[1])).size,18);assert.ok(samples.length>=100&&samples.some(x=>x.cache&&x.kind==='timeframe')&&samples.some(x=>x.cache&&x.kind==='instrument'));
   delayed={symbol:'US30',target:'M1',ms:650};await frame.evaluate(()=>{const r=document.querySelector('#resolution');document.querySelector('[aria-label="Historical instrument"]').value='US30';r.value='M1';r.dispatchEvent(new Event('change'));});previous='US30:M1';await choose('XAUUSD','M5');await page.waitForTimeout(850);assert.equal(await s.getAttribute('data-central-identity'),'XAUUSD:M5');
   const retainedMemory=await memory();await page.evaluate(()=>window.dispose());assert.equal(await page.locator('iframe').count(),0);await cdp.send('HeapProfiler.collectGarbage');const disposedMemory=await memory();assert.deepEqual(errors,[]);
   const stat=xs=>{const a=xs.slice().sort((a,b)=>a-b);return a.length?{n:a.length,median:a[Math.floor((a.length-1)*.5)],p95:a[Math.ceil(a.length*.95)-1],max:a.at(-1)}:null;};
   const groups={};for(const kind of ['timeframe','instrument'])for(const cache of [true,false]){const a=samples.filter(x=>x.kind===kind&&x.cache===cache);groups[kind+(cache?'Cached':'Uncached')]={button:stat(a.map(x=>x.buttonResponseMs)),firstRender:stat(a.map(x=>x.firstRenderMs)),paintReady:stat(a.map(x=>x.paintReadyMs)),http:stat(a.map(x=>x.httpMs)),databasePageQueries:stat(a.map(x=>x.dbMs))};}
   console.log('STEP13_ACTUAL_POSTGRES_SWITCH_PASS',JSON.stringify({fixtureOnly:true,frontendRevision:'d898cbcb9a6f82b223fcc4da56e1402e1fbd54a1',switches:samples.length,all18:true,groups,maxRows,maxBytes,beforeMemory,peakHeap,retainedMemory,disposedMemory,staleProtected:true,chartRecreation:false,authenticated:true}));

  }finally{await browser.close();}
 }finally{await new Promise(r=>server.close(r));await pool.end();}
}
