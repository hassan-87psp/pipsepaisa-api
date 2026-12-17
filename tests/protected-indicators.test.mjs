import {test} from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFileSync} from 'node:fs';
import {createPineRuntime} from '../lib/pine-runtime.mjs';import {createProtectedIndicators,createProtectedSource} from '../lib/protected-indicators.mjs';import {createProtectedCandles,SECONDS} from '../lib/protected-candles.mjs';import access from '../lib/private-chart-access.cjs';
const NOW=Date.UTC(2026,5,17,10,7,30),runtime=createPineRuntime(),ID='11111111-1111-4111-8111-111111111111',KEY='k'.repeat(48),ORIGIN='https://pipsepaisa.com';
// A public example with everything that must stay on the server: names, comments, a hidden plot, a log, an alert text and a warning-prone request.
const SOURCE=`//@version=6
indicator("Secret Edge", overlay=true, max_boxes_count=20)
// confidential comment about the edge
secretLength = input.int(5, "Length", minval=2, maxval=50, group="Main", tooltip="Bars")
showBox = input.bool(true, "Show zones")
secretAverage = ta.sma(close, secretLength)
higherSecret = request.security(syminfo.tickerid, "60", close[1], lookahead=barmerge.lookahead_on)
plot(secretAverage, "Average", color=close > secretAverage ? color.green : color.red)
plot(higherSecret * 1.2345, "internal score", display=display.none)
if showBox and ta.crossover(close, secretAverage)
    box.new(bar_index - 1, high, bar_index + 2, low, text="Zone")
    log.info("secret reason " + str.tostring(secretAverage))
alertcondition(ta.crossover(close, secretAverage), "Secret alert", "secret alert text")
var table t = table.new(position.top_right, 1, 1)
table.cell(t, 0, 0, "Score " + str.tostring(math.round(higherSecret)))`;
const PRIVATE=['secretLength','secretAverage','higherSecret','confidential','internal score','secret reason','secret alert','Secret alert','ta.sma','request.security','//@version','barmerge','1.2345','indicator('];
const W={'1m':6e4,'5m':3e5,'15m':9e5,'30m':18e5,'1h':36e5,'4h':144e5,'1d':864e5},price=t=>4000+Math.round(1000*(40*Math.sin(t/9e6)+15*Math.sin(t/13e5)))/1000;
function provider(now){const calls=[];const f=async(url,{signal}={})=>{const u=new URL(url);calls.push(u.searchParams.get('interval')+(u.searchParams.get('to')?'<':''));if(f.delay)await new Promise(r=>setTimeout(r,f.delay));if(signal?.aborted)throw Object.assign(Error('aborted'),{name:'AbortError'});const i=u.searchParams.get('interval'),w=W[i],limit=+u.searchParams.get('limit'),to=u.searchParams.get('to')?Date.parse(u.searchParams.get('to')):now(),bars=[];
 for(let t=Math.floor(to/w)*w,n=0;n<limit;n++,t-=w){const o=price(t),c=price(Math.min(t+w,now())),open=t+w>now();bars.unshift({openTime:new Date(t).toISOString(),open:o,high:Math.max(o,c)+1,low:Math.min(o,c)-1,close:c,tickVolume:open?50:100,isOpen:open,source:'s'});}
 return {ok:true,status:200,json:async()=>({symbol:'XAUUSD',interval:i,bars})};};f.calls=calls;return f;}
// The database as the migration defines it; tests/protected-indicators-proposal.mjs runs the real SQL.
const token=sub=>'Bearer h.'+Buffer.from(JSON.stringify({sub})).toString('base64url')+'.s';
function database(){const db={chart:new Set(['owner','subscriber','other']),grants:new Map([['subscriber',Infinity]]),source:SOURCE,revision:1,enabled:true,calls:[]};
 db.fetcher=async(url,o)=>{const sub=JSON.parse(Buffer.from(o.headers.Authorization.split('.')[1],'base64url')).sub,name=url.split('/').at(-1),body=JSON.parse(o.body??'{}'),ok=v=>({ok:true,status:200,json:async()=>v}),no=()=>({ok:false,status:403,json:async()=>({})});db.calls.push([name,sub]);
  const may=db.enabled&&(sub==='owner'||db.chart.has(sub)&&db.grants.get(sub)>Date.now());
  if(name==='user')return sub==='forged'?{ok:false,status:401,json:async()=>({})}:ok({id:sub,email_confirmed_at:'x'});if(name==='psp_private_chart_access_v1')return ok(db.chart.has(sub));
  if(name==='psp_protected_indicator_source_v1')return body.p_key===KEY&&(body.p_manage?sub==='owner':may)&&body.p_indicator===ID?ok({id:ID,title:'Edge',revision:db.revision,source:body.p_revision===db.revision?null:db.source}):no();throw Error(name);};return db;}
function setup({now=NOW,db=database(),rt=runtime,...options}={}){const t={now},clock=()=>t.now,web=provider(clock),service=createProtectedIndicators({...createProtectedSource({base:'https://db.test',apikey:'p',key:KEY,fetcher:db.fetcher}),runtime:rt,candles:createProtectedCandles({fetcher:web,clock}),clock,...options});
 const handler=access.createHandler({authorize:h=>access.verifyOwner(h,db.fetcher),protectedIndicators:service,workspace:()=>'<html>'});
 const call=async(sub,query,{origin=ORIGIN,mode='protected-indicator',extra={}}={})=>{const out={headers:{}},res={setHeader(k,v){out.headers[k]=v;},status(c){out.status=c;return res;},json(b){out.text=JSON.stringify(b);out.body=JSON.parse(out.text);res.writableEnded=true;return res;},end(){return res;},once(){},removeListener(){}};await handler({method:'POST',headers:{origin,...(sub?{authorization:token(sub)}:{})},body:{mode,query,...extra},once(){},removeListener(){}},res);return out;};
 return {t,db,web,service,call};}
const RUN={op:'run',id:ID,symbol:'XAUUSD',resolution:'15'},clean=text=>{for(const p of PRIVATE)assert.ok(!text.includes(p),'response contains '+p);};

test('server candles follow the chart page exactly',async()=>{
 const page=readFileSync(new URL('../api/private-chart.mjs',import.meta.url),'utf8').match(/const TEMPLATE=("(?:[^"\\]|\\.)*")/)[1],html=JSON.parse(page),from=html.indexOf('/* Shared Biquote protocol'),core=html.slice(from,html.indexOf('\n;\n',from)),box=vm.createContext({URLSearchParams,AbortSignal,AbortController,console,setTimeout,clearTimeout});box.window=box.globalThis=box;
 vm.runInContext(core,box);const api=vm.runInContext('PSPBiquoteCore',box),web=provider(()=>NOW),rest=api.createBiquoteRest({fetcher:web,clock:()=>NOW}),mine=createProtectedCandles({fetcher:web,clock:()=>NOW}),read=r=>[r.openTime,r.closeTime,r.open,r.high,r.low,r.close,r.tickVolume,r.isOpen,r.partial===true];
 for(const res of Object.keys(SECONDS)){const base=api.derivedGoldResolutions[res],native=(await rest.candles('XAUUSD',base??res,600)).map(r=>({...r,provider:'biquote',instrument:'BIQUOTE:XAUUSD',providerSymbol:'XAUUSD',symbol:'XAUUSD',resolution:base??res,priceBasis:'provider-ohlc',providerClosed:!r.isOpen}));
  const expected=base?api.aggregateGoldNative(native,res,NOW).slice(-600):native,actual=await mine.candles('XAUUSD',res,600);assert.ok(actual.length>5,res);assert.deepEqual(JSON.parse(JSON.stringify(actual.map(read))),JSON.parse(JSON.stringify(expected.map(read))),res);}
});
test('owner and subscriber receive outputs, nobody receives the script',async()=>{
 const {call,db}=setup();for(const who of ['owner','subscriber']){const r=await call(who,RUN);assert.equal(r.status,200,r.text);clean(r.text);assert.match(r.headers['Cache-Control'],/no-store/);
  assert.deepEqual(Object.keys(r.body).sort(),['inputs','result','tag','title']);assert.deepEqual(r.body.inputs.map(i=>[i.title,i.type,i.def]),[['Length','int',5],['Show zones','bool',true]]);assert.ok(!('line' in r.body.inputs[0]));
  assert.deepEqual(Object.keys(r.body.result).sort(),['backgrounds','barColors','bars','behindChart','boxes','candles','fills','labels','linefills','lines','overlay','plots','polylines','precision','shapes','shortTitle','tables','times','title']);
  assert.equal(r.body.result.plots.length,1,'the hidden plot stays on the server');assert.ok(r.body.result.boxes.length>3);assert.match(r.body.result.tables[0].cells[0].text,/^Score \d+$/);}
 assert.ok(db.calls.filter(c=>c[0]==='psp_protected_indicator_source_v1').length===2,'the entitlement is checked on every request, also for a cached result');
});
test('unauthorized account, visitor, forged token and direct manipulation are refused before any calculation',async()=>{
 const {call,db,service,web}=setup();await call('owner',RUN);const before=service.metrics().calculations,loads=web.calls.length;
 let r=await call('other',RUN);assert.equal(r.status,403);assert.deepEqual(r.body,{error:'Access denied'});
 r=await call(null,RUN);assert.equal(r.status,401);r=await call('forged',RUN);assert.equal(r.status,403);db.chart.delete('subscriber');r=await call('subscriber',RUN);assert.equal(r.status,403,'no chart permission');db.chart.add('subscriber');
 r=await call('subscriber',{...RUN,id:'22222222-2222-4222-8222-222222222222'});assert.equal(r.status,403,'unknown id looks the same as a forbidden one');assert.equal((await call('subscriber',RUN,{origin:'https://evil.test'})).status,403);assert.equal((await call('subscriber',RUN,{origin:''})).status,400);
 for(const bad of [{...RUN,source:'x'},{...RUN,bars:[]},{...RUN,symbol:'EURUSD'},{...RUN,resolution:'7'},{...RUN,resolution:'toString'},{...RUN,id:"1' or 1=1"},{...RUN,inputs:{secretLength:3}},{...RUN,inputs:{Length:{}}},{op:'describe',id:ID},{op:'list'},{op:'check',id:ID,source:'x'},{op:'source',id:ID},null,[]]){r=await call('subscriber',bad);assert.equal(r.status,400,JSON.stringify(bad));clean(r.text);}
 r=await call('subscriber',RUN,{extra:{debug:true}});assert.equal(r.status,400);assert.equal(service.metrics().calculations,before);assert.equal(web.calls.length,loads);
 // The key of the server is required as well: the subscriber's own token cannot read the source from the database.
 const own=createProtectedSource({base:'https://db.test',apikey:'p',key:'guess',fetcher:db.fetcher});assert.equal(await own.source({credential:token('subscriber'),id:ID,revision:null}),null);
});
test('revocation, expiry and switching off apply to the next request although the result is cached',async()=>{
 const {call,db}=setup();assert.equal((await call('subscriber',RUN)).status,200);db.grants.delete('subscriber');assert.equal((await call('subscriber',RUN)).status,403);db.grants.set('subscriber',Date.now()-1);assert.equal((await call('subscriber',RUN)).status,403);db.grants.set('subscriber',Infinity);db.enabled=false;assert.equal((await call('subscriber',RUN)).status,403);
});
test('the check before switching on belongs to administrators and returns no script',async()=>{
 const db=database();db.enabled=false;const {call,service}=setup({db});let r=await call('owner',{op:'check',id:ID});assert.deepEqual(r.body,{ok:true,revision:1,title:'Secret Edge',inputs:2});assert.equal((await call('owner',RUN)).status,403,'a disabled indicator is not calculated for anyone');
 for(const who of ['subscriber','other'])assert.equal((await call(who,{op:'check',id:ID})).status,403);db.source=SOURCE+'\nplot(ta.unknownThing(close))';db.revision=2;r=await call('owner',{op:'check',id:ID});assert.equal(r.body.ok,false);assert.equal(r.body.line,16);assert.equal(service.metrics().calculations,0);
});
test('engine failures, loops and timeouts never describe the script',async()=>{
 const db=database();db.source=SOURCE+'\nsecretAverage.foo()';let x=setup({db}),r=await x.call('subscriber',RUN);assert.equal(r.status,503);clean(r.text);assert.ok(!/line|column|foo/i.test(r.text));
 db.revision=2;db.source=SOURCE+'\nint secretCount = 0\nwhile true\n    secretCount += 1';x=setup({db,timeLimit:150});r=await x.call('subscriber',RUN);assert.equal(r.status,503);clean(r.text);r=await x.call('subscriber',RUN);assert.equal(r.status,429,'a failing script is not repeated at once');assert.ok(r.headers['Retry-After']);
 db.revision=3;db.source=SOURCE+'\nruntime.error("secret reason")';x=setup({db});r=await x.call('subscriber',RUN);assert.equal(r.status,503);clean(r.text);
});
test('results equal a direct calculation, stay correct while candles arrive and follow the settings',async()=>{
 const x=setup(),direct=async(now,first,inputs={})=>{const c=createProtectedCandles({fetcher:provider(()=>now),clock:()=>now}),bar=r=>({time:r.openTime/1000,open:r.open,high:r.high,low:r.low,close:r.close,volume:r.tickVolume}),older=async(res)=>{const a=await c.candles('XAUUSD',res,1000),b=await c.candles('XAUUSD',res,1000,null,{before:a[0].openTime,span:1000}),o=await c.candles('XAUUSD',res,1000,null,{before:b[0].openTime,span:1000});return [...o,...b,...a].map(bar);};
   const rows=(await older('15')).filter(r=>r.time>=first),hour=await older('60');return runtime.run(runtime.compile(SOURCE),rows,inputs,{symbol:{ticker:'XAUUSD',type:'commodity',mintick:.01,prefix:'BIQUOTE'},timeframe:'15',live:true,now,securitySeries:new Map([['XAUUSD:60',{rows:hour}]])});};
 const check=(body,r)=>{const p=body.result.plots[0];assert.equal(body.result.bars,r.bars);p.values.forEach((v,i)=>assert.equal(v,r.plots[0].points[i].value??null,'bar '+i));p.colors.forEach((v,i)=>assert.equal(v,r.plots[0].points[i].color??null));assert.deepEqual(body.result.boxes.map(b=>[b.left,b.top,b.right,b.bottom]),r.boxes.map(b=>[b.left,b.top,b.right,b.bottom]));assert.equal(body.result.tables[0].cells[0].text,r.tables[0].cells[0].text);};
 let r=await x.call('subscriber',RUN);const first=r.body.result.times[0];check(r.body,await direct(NOW,first));assert.equal(r.body.result.bars,2000);
 for(const step of [20000,15*60000,3*15*60000+20000]){x.t.now+=step;r=await x.call('subscriber',RUN);assert.equal(r.body.result.times[0],first,'the window keeps its first candle');check(r.body,await direct(x.t.now,first));}
 assert.equal(x.service.metrics().full,1,'new candles never repeat the complete calculation');
 const other=await x.call('subscriber',{...RUN,inputs:{Length:9}});check(other.body,await direct(x.t.now,other.body.result.times[0],{Length:9}));assert.notEqual(other.body.tag,r.body.tag);assert.deepEqual((await x.call('subscriber',{...RUN,tag:r.body.tag})).body,{unchanged:true,tag:r.body.tag});
 x.db.revision=2;x.db.source=SOURCE.replace('"Show zones"','"Zones"');r=await x.call('subscriber',RUN);assert.equal(r.body.inputs[1].title,'Zones','a newly published revision is used at once');
});
test('requests are shared, cancelled when nobody waits, and limited per account',async()=>{
 const x=setup();x.db.chart.add('second');x.db.grants.set('second',Infinity);const both=await Promise.all([x.call('subscriber',RUN),x.call('second',RUN)]);assert.equal(both[0].body.tag,both[1].body.tag);assert.equal(x.service.metrics().calculations,1);const loads=x.web.calls.length;await x.call('second',RUN);assert.equal(x.web.calls.length,loads);
 x.web.delay=8;const ctl=new AbortController(),job=x.service.handle({query:{...RUN,resolution:'5'},credential:token('subscriber'),user:'subscriber',signal:ctl.signal});await new Promise(r=>setImmediate(r));ctl.abort();assert.equal((await job).status,499);await new Promise(r=>setTimeout(r,60));x.web.delay=0;assert.equal(x.service.metrics().calculations,1,'an abandoned timeframe is not calculated');assert.equal(x.service.metrics().calculating,0);
 let last;for(let i=0;i<14;i++)last=await x.call('subscriber',{...RUN,inputs:{Length:10+i}});assert.equal(last.status,429);assert.equal((await x.call('second',RUN)).status,200,'another account is not affected');assert.ok(x.service.metrics().sessions<=6);
});
test('without the server key the feature does not exist',async()=>{
 const {default:handler}=await import('../api/private-chart.mjs');assert.equal(typeof handler,'function');const h=access.createHandler({authorize:async()=>true,workspace:()=>'<html>'}),send=async body=>{const out={},res={setHeader(){},status(c){out.status=c;return res;},json(b){out.body=b;return res;}};await h({method:'POST',headers:{origin:ORIGIN,authorization:token('a')},body},res);return out;};
 assert.equal((await send({mode:'protected-indicator',query:{op:'run'}})).status,503);assert.ok(!('protectedIndicators' in (await send({mode:'workspace',nonce:'n'.repeat(24)})).body));
});

test('preview starts only after calculation; expiry is checked even for cached results',async()=>{
 const db=database(),original=db.fetcher;
 const page='4efbed30-774b-4507-8d91-3353284a9859',steps=[];let remaining=10000;
 db.fetcher=async(url,o)=>{
  if(!url.endsWith('/psp_premium_preview_source_v1'))return original(url,o);
  const sub=JSON.parse(Buffer.from(o.headers.Authorization.split('.')[1],'base64url')).sub,b=JSON.parse(o.body);
  steps.push([sub,b.p_finish]);
  if(sub!=='other'||b.p_key!==KEY||b.p_page!==page||remaining===0&&b.p_finish)return {ok:false,status:403};
  return {ok:true,status:200,json:async()=>b.p_finish?{id:ID,remainingMs:remaining}:{id:ID,revision:1,source:SOURCE,title:'Edge'}};
 };
 const {call}=setup({db});
 let r=await call('other',{...RUN,previewPage:page});
 assert.equal(r.status,200);assert.equal(r.body.previewRemainingMs,10000);assert.deepEqual(steps,[['other',false],['other',true]]);clean(r.text);
 const tag=r.body.tag;remaining=0;
 r=await call('other',{...RUN,previewPage:page,tag});assert.equal(r.status,403);assert.ok(!('result' in r.body));
 steps.length=0;
 r=await call('subscriber',{...RUN,previewPage:page});assert.equal(r.status,200);assert.ok(!('previewRemainingMs' in r.body));assert.deepEqual(steps,[]);
});
