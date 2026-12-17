// Choice between several market data providers, with qualified failover. The chart has one provider, so the page embeds only the
// connection monitor and a direct route (see the Biquote router in the page). Use this module again when a second provider is approved.
export function installProviderSelection(globalThis){
/* Step 05. Bounded observed quality, explicit unknown metrics and symbol-specific selection.
* No provider endpoints, credentials, fixture definitions, or permission grants.
*/
(()=>{'use strict';
const M=globalThis.PSPMarketData;
const fail=(code)=>Object.assign(Error(code),{code});
const monoDefault=()=>globalThis.performance?.now?.()??Date.now();
const weights=Object.freeze({freshness:.35,integrity:.25,stability:.20,completeness:.10,history:.10});
const defaults=Object.freeze({version:'5.0.0',weights,minSamples:20,maxSamples:512,windowMs:60000,warmupMs:10000,staleMs:15000,minCoverage:.65,minIntegrity:90,minStability:80,minImprovement:8,sustainMs:10000,minRetentionMs:30000,cooldownMs:30000,recoveryMs:10000,evaluateMs:1000,maxRecords:64,maxRoutes:16,maxDecisions:128});
function config(input={}){
const c={...defaults,...input,weights:{...weights,...input.weights}};
if(Object.keys(c.weights).length!==5||Object.values(c.weights).some(x=>!Number.isFinite(x)||x<0||x>1)||Math.abs(Object.values(c.weights).reduce((a,b)=>a+b,0)-1)>1e-9)throw fail('INVALID_WEIGHTS');
for(const k of ['minSamples','maxSamples','windowMs','warmupMs','staleMs','sustainMs','minRetentionMs','cooldownMs','recoveryMs','evaluateMs','maxRecords','maxRoutes','maxDecisions'])if(!Number.isSafeInteger(c[k])||c[k]<1)throw fail('INVALID_CONFIGURATION');
if(c.minSamples>c.maxSamples||c.maxSamples>4096||c.maxRecords>128||c.maxRoutes>32||c.maxDecisions>256||c.warmupMs>c.windowMs||c.windowMs>3600000||c.evaluateMs<100||c.staleMs>c.windowMs||['minCoverage','minIntegrity','minStability','minImprovement'].some(k=>!Number.isFinite(c[k])||c[k]<0||c[k]>(k==='minCoverage'?1:100))||typeof c.version!=='string'||c.version.length>40)throw fail('INVALID_CONFIGURATION');
return Object.freeze({...c,weights:Object.freeze(c.weights)});
}
function ring(cap){const a=new Array(cap);let head=0,n=0;return {push(v){a[head]=v;head=(head+1)%cap;n=Math.min(n+1,cap);},values(){const out=[];for(let i=0;i<n;i++)out.push(a[(head-n+i+cap)%cap]);return out;},size:()=>n,clear(){a.fill(undefined);head=n=0;}};}
const validDuration=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
function stats(values){
const a=values.filter(validDuration).sort((a,b)=>a-b),n=a.length;if(!n)return {count:0,min:null,median:null,mean:null,p95:null,p99:null,max:null};
const pct=p=>a[Math.max(0,Math.ceil(p*n)-1)];
return {count:n,min:a[0],median:n%2?a[(n-1)/2]:(a[n/2-1]+a[n/2])/2,mean:a.reduce((x,y)=>x+y,0)/n,p95:n>=20?pct(.95):null,p99:n>=100?pct(.99):null,max:a[n-1]};
}
function timestampQuality(q,offset=null){
const has=q?.originalTimestamp!=null,src=q?.time,received=q?.receivedAt;
if(!has)return {state:'missing',ageMs:null,estimatedDelayMs:null,confidence:'unavailable',precisionMs:null};
try{if(!Number.isSafeInteger(src)||!Number.isSafeInteger(received)||M.timestamp(q.originalTimestamp,q.timestampUnit??'iso')!==src)throw Error('Invalid source timestamp');}catch{return {state:'invalid',ageMs:null,estimatedDelayMs:null,confidence:'unavailable',precisionMs:null};}
const precision=typeof q.originalTimestamp==='string'?(/\.(\d+)(?:Z|[+-]\d\d:\d\d)$/.exec(q.originalTimestamp)?.[1]?.length??0):null;
const precisionMs=precision===null?(q.timestampUnit==='milliseconds'?1:q.timestampUnit==='seconds'?1000:null):Math.max(.001,1000/10**precision);
const age=received-src;
if(age< -10000)return {state:'future',ageMs:null,estimatedDelayMs:null,confidence:'unavailable',precisionMs};
// Only a documented independently supplied clock calibration may estimate one-way delay.
// No production provider currently supplies this calibration.
const calibrated=offset?.verified===true&&offset?.method==='documented-clock-calibration'&&Number.isFinite(offset.offsetMs)&&validDuration(offset.uncertaintyMs)&&offset.uncertaintyMs<=1000&&precisionMs!==null;
const estimate=calibrated?age+offset.offsetMs:null;
return {state:age<0?'clock-skew':precisionMs!==null&&precisionMs>=1000?'coarse':'observed',ageMs:age,estimatedDelayMs:estimate!==null&&estimate>=0?estimate:null,confidence:calibrated&&estimate>=0?'estimated':'unsynchronized',precisionMs,uncertaintyMs:calibrated?offset.uncertaintyMs:null};
}
function createMonitor({clock=Date.now,mono=monoDefault,configuration={},offsetFor=()=>null}={}){
const c=config(configuration),records=new Map();let disposed=false;
const key=(p,i)=>JSON.stringify([p,i]);
function record(p,i,basis='unknown'){
if(disposed)throw fail('DISPOSED');
if(typeof p!=='string'||typeof i!=='string'||p.length>80||i.length>160)throw fail('INVALID_IDENTITY');
const k=key(p,i);let x=records.get(k);if(x)return x;
if(records.size>=c.maxRecords){const evict=[...records].find(([,v])=>!v.session);if(!evict)throw fail('MONITOR_LIMIT');records.delete(evict[0]);}
const now=mono();x={provider:p,instrument:i,basis,session:null,started:now,changed:now,state:'unknown',market:null,last:null,lastMono:null,quality:null,sequence:null,samples:ring(c.maxSamples),requests:ring(c.maxSamples),states:ring(c.maxSamples),errors:ring(c.maxSamples),history:ring(32),counts:{valid:0,invalid:0,duplicate:0,outOfOrder:0,stale:0,missingSequence:0,missingTicks:0,interruptions:0,reconnects:0,rateLimits:0,requestErrors:0,overflow:0,consumerErrors:0,distinctChanges:0},lastPrice:null,connectedSince:null,recoveredAt:null};records.set(k,x);return x;
}
function open(p,i,session,basis='unknown'){const x=record(p,i,basis);if(x.session===session)return;x.session=session;x.started=mono();x.changed=x.started;x.state='connecting';x.lastMono=null;x.firstValid=null;x.last=null;x.market=x.lastQuoteReceipt!=null?x.market:null;x.quality=x.lastQuoteReceipt!=null?x.quality:null;x.delivery?.clear();x.authAt=null;x.rateAt=null;x.sequence=null;x.lastPrice=null;x.connectedSince=null;x.recoveredAt=null;x.samples.clear();x.states.clear();x.errors.clear();x.counts={valid:0,invalid:0,duplicate:0,outOfOrder:0,stale:0,missingSequence:0,missingTicks:0,interruptions:0,reconnects:0,rateLimits:0,requestErrors:0,overflow:0,consumerErrors:0,distinctChanges:0};}
function current(p,i,s){const x=records.get(key(p,i));return x&&x.session===s?x:null;}
function close(p,i,s){const x=current(p,i,s);if(!x)return;x.session=null;x.state='disconnected';x.changed=mono();x.samples.clear();x.errors.clear();x.states.clear();x.requests.clear();x.history.clear();x.delivery?.clear();x.lastMono=null;x.lastPrice=null;x.sequence=null;}
function state(p,i,s,value){const x=current(p,i,s);if(!x)return;const now=mono(),old=x.state;
if(old===value)return;
if(['connected','subscribed'].includes(old)&&!['connected','subscribed'].includes(value))x.counts.interruptions++;
if(value==='connected'||value==='subscribed'){if(old==='reconnecting'||old==='disconnected'||old==='degraded'){x.counts.reconnects++;x.recoveredAt=now;}x.connectedSince=now;}
x.states.push({at:now,prior:old,duration:Math.max(0,now-x.changed)});x.state=value;x.changed=now;
}
function issue(p,i,s,kind){const x=current(p,i,s);if(!x)return;if(!['invalid','duplicate','outOfOrder','overflow','consumerErrors'].includes(kind))return;x.counts[kind]++;x.errors.push({at:mono(),kind});}
function tick(p,i,s,q,timing={}){
const x=current(p,i,s);if(!x)return;
if(!q||q.provider!==p||q.instrument!==i){issue(p,i,s,'invalid');return;}
const now=mono(),quality=timestampQuality(q,offsetFor(p,i));if(['invalid','missing','future'].includes(quality.state)){issue(p,i,s,'invalid');return;}
x.market=q.marketState??null;x.quality=quality;x.basis=q.priceBasis??'unknown';
if(q.stale===true||quality.ageMs>c.staleMs){x.counts.stale++;}
const interval=x.lastMono===null?null:Math.max(0,now-x.lastMono),price=q.mid??q.lastTraded??q.reportedLast??null;
if(x.lastPrice!==null&&price!==x.lastPrice)x.counts.distinctChanges++;x.lastPrice=price;
// Sequence continuity is unknown unless provider explicitly documents contiguous integer sequence semantics.
let gap=null;if(timing.contiguousSequence===true&&Number.isSafeInteger(q.sequence)){gap=x.sequence===null?0:Math.max(0,q.sequence-x.sequence-1);x.sequence=q.sequence;x.counts.missingTicks+=gap;}else{x.counts.missingSequence++;}
x.counts.valid++;x.last=q.receivedAt;if(x.firstValid==null||x.lastMono!==null&&now-x.lastMono>c.staleMs)x.firstValid=now;x.lastMono=now;
x.samples.push({at:now,interval,age:quality.ageMs,delay:quality.estimatedDelayMs,normalization:timing.normalizationMs??null,spread:q.bid!=null&&q.ask!=null?q.ask-q.bid:null,gap,stale:q.stale===true||quality.ageMs>c.staleMs,queue:null,delivery:null});
}
function delivery(p,i,s,queue,elapsed){const x=current(p,i,s);if(!x)return; // separate per-delivery ring, not additional quote samples
if(!x.delivery)x.delivery=ring(c.maxSamples);x.delivery.push({at:mono(),queue,elapsed});
}
function request(p,i,type,elapsed,result,error,requested,resolution){
if(disposed||!i)return;const x=record(p,i);const at=mono();
if(error){if(error.code==='CANCELLED'||error.name==='AbortError')return;x.counts.requestErrors++;if(error.status===429||error.status===503){x.counts.rateLimits++;x.rateAt=at;}if(error.status===401||error.status===403)x.authAt=at;if(type==='history')x.history.push({at,available:false,invalid:null,reason:'request-error'});}
else if(type==='quote'&&result){x.market=result.marketState??null;x.quality=timestampQuality(result,offsetFor(p,i));x.lastQuoteReceipt=result.receivedAt;x.lastQuoteSource=result.time;x.lastReportedMarketState=result.marketState??null;}
else if(type==='history'&&Array.isArray(result)){
const seen=new Set();let invalid=0,duplicates=0,gaps=0,prior=null;const width=M.WIDTH[M.TF[resolution]];
for(const row of result){if(row.provider!==p||row.instrument!==i||row.resolution!==resolution||!width||row.openTime%width!==0||row.closeTime!==row.openTime+width-1||![row.open,row.high,row.low,row.close].every(Number.isFinite)||row.low>Math.min(row.open,row.close)||row.high<Math.max(row.open,row.close))invalid++;if(seen.has(row.openTime))duplicates++;seen.add(row.openTime);if(prior!==null&&row.openTime>prior+width)gaps++;prior=row.openTime;}
x.history.push({at,available:result.length>0,returned:result.length,requested,invalid:invalid+(result.quality?.rejected??0),duplicates:duplicates+(result.quality?.duplicates??0),rawCount:result.quality?.rawCount??null,unclassifiedGaps:gaps,coverage:Number.isFinite(requested)&&requested>0?Math.min(1,result.length/requested):null,priceBasis:result[0]?.priceBasis??null});
}
x.requests.push({at,type,elapsed,ok:!error});
}
function snapshot(p,i){
const x=records.get(key(p,i));if(!x)return null;const now=mono(),cut=now-c.windowMs,filter=a=>a.values().filter(v=>v.at>=cut);
const rows=filter(x.samples),errors=filter(x.errors),req=filter(x.requests),hist=filter(x.history),deliver=x.delivery?filter(x.delivery):[];
const n=rows.length,span=n>1?Math.max(0,rows.at(-1).at-Math.max(cut,x.firstValid??rows[0].at)):0,age=x.lastMono===null?null:Math.max(0,now-x.lastMono),closed=['closed','halted','preopen','postclose','non-tradeable','holiday','maintenance'].includes(x.market);
const hard=['authentication-required','rate-limited','unavailable','disconnected','disposed','degraded','error','reconnecting'].includes(x.state);
const healthy=['connected','subscribed'].includes(x.state);
const auth=x.authAt!=null&&x.authAt>=cut,rate=x.rateAt!=null&&x.rateAt>=cut;
const invalid=errors.filter(v=>v.kind==='invalid').length,out=errors.filter(v=>v.kind==='outOfOrder').length,dup=errors.filter(v=>v.kind==='duplicate').length,overflow=errors.filter(v=>v.kind==='overflow'||v.kind==='consumerErrors').length;
const lastHistory=hist.at(-1)??null;
const corrupt=!!lastHistory&&(lastHistory.invalid>0||lastHistory.duplicates>0);
let quality=auth?'authentication-required':rate?'rate-limited':corrupt||invalid>0?'invalid-data':closed?'closed-market':hard?x.state:age!==null&&age>c.staleMs||rows.at(-1)?.stale?'stale':overflow?'degraded':!healthy?'unknown':n<c.minSamples||span<c.warmupMs?'warming-up':'healthy';
const duration=Math.min(c.windowMs,Math.max(0,now-x.started));let up=healthy?Math.min(duration,now-x.changed):0;
for(const v of filter(x.states))if(['connected','subscribed'].includes(v.prior))up+=Math.min(v.duration,Math.max(0,v.at-cut));
const sequenceKnown=n>0&&rows.every(v=>v.gap!==null),gaps=sequenceKnown?rows.reduce((a,v)=>a+v.gap,0):null;
return {provider:p,instrument:i,priceBasis:x.basis,sessionActive:x.session!==null,marketState:x.market,lastReportedMarketState:x.lastReportedMarketState??null,state:x.state,quality,clockQuality:x.quality,lastValidAt:x.last,lastQuoteReceipt:x.lastQuoteReceipt??null,lastQuoteSource:x.lastQuoteSource??null,ageMs:age,sampleCount:n,observationMs:span,windowMs:c.windowMs,counts:{...x.counts},rolling:{invalid,outOfOrder:out,duplicate:dup,overflow,stale:rows.filter(v=>v.stale).length},uptime:duration>0?Math.min(1,up/duration):null,recoveredMs:x.recoveredAt===null?null:now-x.recoveredAt,completeness:sequenceKnown?n/(n+gaps):null,history:lastHistory,interArrival:stats(rows.map(v=>v.interval)),quoteAge:stats(rows.map(v=>v.age)),estimatedDelay:stats(rows.map(v=>v.delay)),normalization:stats(rows.map(v=>v.normalization)),spread:stats(rows.map(v=>v.spread)),queue:stats(deliver.map(v=>v.queue)),delivery:stats(deliver.map(v=>v.elapsed)),requestResponse:stats(req.filter(v=>v.type==='quote'&&v.ok).map(v=>v.elapsed)),historyDuration:stats(req.filter(v=>v.type==='history'&&v.ok).map(v=>v.elapsed)),startupMs:x.startupMs??null};
}
function startup(p,i,s,ms){const x=current(p,i,s);if(x&&validDuration(ms))x.startupMs=ms;}
return Object.freeze({open,close,state,issue,tick,delivery,request,startup,snapshot,all:()=>[...records.values()].map(x=>snapshot(x.provider,x.instrument)),size:()=>records.size,dispose(){disposed=true;records.clear();}});
}
const clamp=x=>Math.max(0,Math.min(100,x));
function score(observation,eligible,configuration={},at=Date.now()){
const c=config(configuration),o=observation,reason=[];
if(eligible!==true)reason.push('ineligible');
if(!o)reason.push('no-observation');
else {if(o.quality!=='healthy')reason.push(o.quality);if(o.sampleCount<c.minSamples||o.observationMs<c.warmupMs)reason.push('insufficient-observation');if(o.recoveredMs!==null&&o.recoveredMs<c.recoveryMs)reason.push('recovery-qualification');}
const components={freshness:null,integrity:null,stability:null,completeness:null,history:null};
if(o){
// Arrival freshness is not network latency. Missing calibrated delay reduces coverage.
if(o.ageMs!==null&&o.clockQuality?.confidence==='estimated'&&o.estimatedDelay.median!==null)components.freshness=clamp(100*(1-Math.max(o.ageMs,o.estimatedDelay.median)/c.staleMs));
if(o.sampleCount>0)components.integrity=clamp(100*(1-(o.rolling.invalid+o.rolling.outOfOrder+o.rolling.overflow+o.rolling.stale)/Math.max(1,o.sampleCount+o.rolling.invalid+o.rolling.outOfOrder)));
if(o.uptime!==null)components.stability=clamp(100*o.uptime);
if(o.completeness!==null)components.completeness=clamp(o.completeness*100);
if(o.history?.available&&o.history.invalid===0&&o.history.duplicates===0&&o.history.coverage!==null)components.history=clamp(o.history.coverage*100);
}
if(components.integrity!==null&&components.integrity<c.minIntegrity)reason.push('integrity-threshold');
if(components.stability!==null&&components.stability<c.minStability)reason.push('stability-threshold');
const missing=Object.keys(components).filter(k=>components[k]===null),coverage=Object.keys(components).filter(k=>components[k]!==null).reduce((a,k)=>a+c.weights[k],0);
// Unknown components contribute no points, with no renormalization or perfect imputations.
const composite=o&&reason.length===0&&coverage+1e-9>=c.minCoverage?Object.keys(components).reduce((a,k)=>a+(components[k]??0)*c.weights[k],0):null;
if(coverage+1e-9<c.minCoverage)reason.push('insufficient-coverage');
return {provider:o?.provider??null,instrument:o?.instrument??null,eligible:eligible===true,components,composite,coverage,confidence:composite===null?'insufficient':coverage>=.999999?'high':'partial',quality:o?.quality??'unknown',sampleCount:o?.sampleCount??0,observationMs:o?.observationMs??0,lastValidAt:o?.lastValidAt??null,missing,reasons:reason,at,version:c.version};
}
function sameContract(a,b){return !!a&&!!b&&['instrument','assetClass','marketType','contractType','currency','quoteBasis','historyBasis','precision','session'].every(k=>a[k]!=null&&a[k]===b[k]);}
function createSelector({configuration={},clock=Date.now,mono=monoDefault,authorize=()=>false}={}){
const c=config(configuration),routes=new Map(),log=ring(c.maxDecisions);
function eligible(candidate,contract){try{return typeof candidate.provider==='string'&&typeof candidate.instrument==='string'&&typeof candidate.alias==='string'&&authorize(candidate)===true&&sameContract(candidate.contract,contract)&&(!candidate.observation||candidate.observation.provider===candidate.provider&&candidate.observation.instrument===candidate.instrument);}catch{return false;}}
function evaluate(contract,candidates){
if(!contract||typeof contract.instrument!=='string')throw fail('INVALID_CONTRACT');
const key=JSON.stringify(['instrument','assetClass','marketType','contractType','currency','quoteBasis','historyBasis','precision','session'].map(k=>contract[k])),now=mono();let route=routes.get(key);if(!route){if(routes.size>=c.maxRoutes){const inactive=[...routes].find(([,v])=>!v.pins&&!v.committing);if(!inactive)throw fail('ROUTE_LIMIT');routes.delete(inactive[0]);}route={provider:null,selectedAt:now,challenger:null,since:now,lastSwitch:null};routes.set(key,route);}
if(route.committing)return route.pending;const suitable=candidates.filter(x=>eligible(x,contract));
const ranked=suitable.map(x=>({candidate:x,result:score(x.observation,true,c,clock())})).sort((a,b)=>(b.result.composite??-1)-(a.result.composite??-1)||a.candidate.provider.localeCompare(b.candidate.provider));
const incumbent=ranked.find(x=>x.candidate.provider===route.provider),best=ranked.find(x=>x.result.composite!==null);
let target=route.provider,reason='retain',proposed=false;
if(!incumbent){target=route.provider!==null?null:suitable.length===1?suitable[0].provider:best?.candidate.provider??suitable.find(x=>x.incumbent===true)?.provider??null;reason=target?'initial-selection':'unavailable';}
else if(suitable.length===1){reason='only-eligible-source';}
else if(best&&best.candidate.provider!==route.provider&&incumbent.result.composite===null&&['stale','unavailable','disconnected','degraded','error','reconnecting','invalid-data','rate-limited'].includes(incumbent.result.quality)){target=best.candidate.provider;reason='qualified-outage-failover';proposed=true;route.challenger=null;}
else if(best&&best.candidate.provider!==route.provider&&incumbent.result.composite!==null&&best.result.composite>=incumbent.result.composite+c.minImprovement){
if(route.challenger!==best.candidate.provider){route.challenger=best.candidate.provider;route.since=now;}
if(now-route.since>=c.sustainMs&&now-route.selectedAt>=c.minRetentionMs&&(route.lastSwitch===null||now-route.lastSwitch>=c.cooldownMs)){target=best.candidate.provider;reason='sustained-improvement';proposed=true;}else reason='hysteresis';
}else{route.challenger=null;}
// Even outage failover requires an eligible contract, qualified observation, validated snapshot and explicit commit.
if(route.provider!==null&&target!==route.provider)proposed=true;
if(route.provider===null&&target!==null){route.provider=target;route.selectedAt=now;}
const decision={instrument:contract.instrument,previous:route.provider,selected:route.provider,candidate:target,proposed,reason,at:clock(),version:c.version,scores:candidates.map(x=>score(x.observation,eligible(x,contract),c,clock()))};route.pending=decision;log.push(decision);return decision;
}
function routeKey(contract){return JSON.stringify(['instrument','assetClass','marketType','contractType','currency','quoteBasis','historyBasis','precision','session'].map(k=>contract[k]));}
function pin(contract){const route=routes.get(routeKey(contract));if(!route)throw fail('INVALID_ROUTE');route.pins=(route.pins??0)+1;let released=false;return ()=>{if(released)return;released=true;route.pins--;};}
function commit(contract,decision,accept=()=>true){const route=routes.get(routeKey(contract));if(!route||route.committing||route.pending!==decision||!decision.proposed||decision.previous!==route.provider||decision.candidate===null)throw fail('OBSOLETE_TRANSITION');route.committing=true;
try{if(accept()!==true)return false;route.provider=decision.candidate;route.selectedAt=mono();route.lastSwitch=route.selectedAt;route.challenger=null;log.push({instrument:contract.instrument,selected:route.provider,previous:decision.previous,reason:'validated-transition',at:clock(),version:c.version});return true;}finally{route.committing=false;}
}
return Object.freeze({evaluate,commit,pin,eligible,decisions:()=>log.values(),dispose(){routes.clear();log.clear();}});
}
// The router uses actual manager views. Multi-source transitions require a consumer-owned synchronous
// snapshot replacement boundary; no mixed candle history or unqualified outage failover.
function createRouter({manager,candidatesFor,authorize,configuration={},clock=Date.now,mono=monoDefault}){
const c=config(configuration),selector=createSelector({configuration:c,clock,mono,authorize});const views=new Map(),active=new Set(),transitionOwners=new Set();let disposed=false;
function view(id){if(!views.has(id))views.set(id,manager.view(id));return views.get(id);}
function candidates(symbol){if(disposed)throw fail('DISPOSED');const rows=candidatesFor(symbol);if(!Array.isArray(rows)||rows.length>3||new Set(rows.map(x=>x.provider)).size!==rows.length)throw fail('INVALID_CANDIDATES');return rows;}
function choose(symbol){const rows=candidates(symbol),contract=rows[0]?.contract;if(!contract)throw fail('NO_ELIGIBLE_PROVIDER');const inputs=rows.map(x=>({...x,observation:manager.observation(x.provider,x.instrument)}));const d=selector.evaluate(contract,inputs),selected=rows.find(x=>x.provider===d.selected&&selector.eligible(x,contract));if(!selected)throw fail('NO_ELIGIBLE_PROVIDER');return {contract,rows,selected,decision:d};}
function source(symbol){return choose(symbol).selected;}
function assertQuote(q,x){if(q.provider!==x.provider||q.instrument!==x.instrument||q.priceBasis!==x.contract.quoteBasis)throw fail('SOURCE_MISMATCH');return q;}
function assertHistory(rows,x){if(!Array.isArray(rows)||!rows.length||rows.some(y=>y.provider!==x.provider||y.instrument!==x.instrument||y.priceBasis!==x.contract.historyBasis))throw fail('HISTORY_SOURCE_MISMATCH');return rows;}
async function latest(symbol,signal,options){const x=source(symbol),q=assertQuote(await view(x.provider).latest(x.alias,signal,options),x);if(signal?.aborted||source(symbol).provider!==x.provider)throw fail('OBSOLETE_QUOTE');return q.symbol===symbol?q:{...q,symbol};}
async function candles(symbol,resolution,count,signal,range){const x=source(symbol),raw=await view(x.provider).candles(x.alias,resolution,count,signal,range);if(signal?.aborted||source(symbol).provider!==x.provider)throw fail('OBSOLETE_HISTORY');return range&&Array.isArray(raw)&&raw.length===0?[]:assertHistory(raw,x);}
async function subscribe(symbol,opts={}){
const initial=choose(symbol);if(opts.signal?.aborted)throw fail('CANCELLED');if(initial.rows.length>1&&transitionOwners.has(symbol))throw fail('ROUTE_ALREADY_OWNED');if(initial.rows.length>1)transitionOwners.add(symbol);const unpin=selector.pin(initial.contract);let selected=initial.selected,closed=false,lastEval=-Infinity,busy=false,evaluationQueued=false,stopPromise;
const abort=new AbortController(),handles=new Map(),signal=AbortSignal.any([abort.signal,...(opts.signal?[opts.signal]:[])]);
async function stop(){if(stopPromise)return stopPromise;closed=true;abort.abort();opts.signal?.removeEventListener('abort',cancel);active.delete(stop);transitionOwners.delete(symbol);unpin();stopPromise=Promise.allSettled([...handles.values()].map(fn=>fn())).then(()=>{});return stopPromise;}
function cancel(){void stop();}opts.signal?.addEventListener('abort',cancel,{once:true});active.add(stop);
async function evaluate(){
if(closed||signal.aborted||busy||!opts.onTransition||mono()-lastEval<c.evaluateMs)return;lastEval=mono();busy=true;
try{const d=choose(symbol).decision;if(!d.proposed||d.candidate===null)return;const next=candidates(symbol).find(x=>x.provider===d.candidate);
if(!next||!handles.has(next.provider)||!selector.eligible(next,initial.contract)||!opts.resolution)return;
const rows=assertHistory(await view(next.provider).candles(next.alias,opts.resolution,opts.historyCount??50,signal),next);if(rows.quality?.rejected>0||rows.quality?.duplicates>0)return;
if(closed||signal.aborted||!selector.eligible(next,initial.contract))return;const latestDecision=choose(symbol).decision;if(!latestDecision.proposed||latestDecision.candidate!==next.provider)return;
// Synchronous acceptance is required: caller atomically resets history/indicator generation before source commit.
if(!selector.commit(initial.contract,latestDecision,()=>opts.onTransition({previous:selected.provider,provider:next.provider,providerInstrument:next.instrument,instrument:symbol,resolution:opts.resolution,rows,decision:latestDecision})))return;
// Retain bounded eligible standby handles for recovery/failback; only selected ticks are delivered.
selected=next;
}catch{/* retain old source when transition prerequisites fail */}finally{busy=false;}
}
function scheduleEvaluation(){if(evaluationQueued||closed||busy||mono()-lastEval<c.evaluateMs)return;evaluationQueued=true;void Promise.resolve().then(()=>{evaluationQueued=false;return evaluate();});}
async function start(x){const off=await view(x.provider).subscribe(x.alias,{...opts,signal,onTick:q=>{if(closed||signal.aborted)return;if(!selector.eligible(x,initial.contract)){if(x.provider===selected.provider)opts.onStatus?.('unavailable');return;}try{assertQuote(q,x);}catch{return;}if(initial.rows.length>1)scheduleEvaluation();if(x.provider===selected.provider)return opts.onTick?.(q.symbol===symbol?q:{...q,symbol});},onCandle:row=>{if(!closed&&!signal.aborted&&x.provider===selected.provider&&selector.eligible(x,initial.contract)&&row.provider===x.provider&&row.instrument===x.instrument&&row.priceBasis===x.contract.historyBasis)return opts.onCandle?.(row.symbol===symbol?row:{...row,symbol});},onStatus:v=>{if(!closed){if(initial.rows.length>1)scheduleEvaluation();if(x.provider===selected.provider)opts.onStatus?.(v);}},onResync:()=>!closed&&x.provider===selected.provider?opts.onResync?.():undefined,onOverflow:e=>{if(x.provider===selected.provider)opts.onOverflow?.(e);}});if(closed||signal.aborted){await off();throw fail('CANCELLED');}handles.set(x.provider,off);}
try{
const selectedStart=start(selected);
const others=opts.onTransition?initial.rows.filter(x=>x.provider!==selected.provider&&selector.eligible(x,initial.contract)).map(x=>start(x).catch(()=>{})):[];
void Promise.allSettled(others);await selectedStart;return stop;
}catch(e){await stop();throw e;}
}
return Object.freeze({latest,candles,subscribe,retain:symbol=>{const x=source(symbol);return view(x.provider).retain(x.alias);},active:(signal,options)=>{const x=source(null);return view(x.provider).active(signal,options);},metadata:async(symbol,signal)=>{const x=source(symbol),detail=await view(x.provider).metadata(x.alias,signal);if(signal?.aborted||source(symbol).provider!==x.provider||detail.providerSymbol!==x.alias||detail.instrument!==x.instrument)throw fail('INVALID_IDENTITY');return detail;},restBlockedUntil:()=>Math.max(0,...[...views.values()].map(v=>v.restBlockedUntil())),selection:symbol=>choose(symbol).decision,health:()=>manager.health(),observations:()=>manager.observations(),decisions:selector.decisions,async dispose(){if(disposed)return;disposed=true;await Promise.allSettled([...active].map(fn=>fn()));selector.dispose();await manager.dispose();}});
}
function createExistingBiquoteRouter(options={}){
const manager=globalThis.PSPParallelMarket.createExistingBiquoteManager(options);
// Provider-specific identity only: these are not cross-provider equivalence assertions.
const candidatesFor=symbol=>{const alias=symbol??'XAUUSD';globalThis.PSPBiquoteCore.symbolName(alias);const instrument='BIQUOTE:'+alias;return [{provider:'biquote',instrument,alias,contract:{instrument,assetClass:'provider-specific',marketType:'provider-specific',contractType:'provider-specific',currency:'provider-specific',quoteBasis:'midpoint-derived',historyBasis:'provider-ohlc',precision:'provider-specific',session:'provider-specific'}}];};
return createRouter({manager,candidatesFor,authorize:x=>x.provider==='biquote',clock:options.clock??Date.now});
}
Object.defineProperty(globalThis,'PSPProviderSelection',{value:Object.freeze({defaults,config,stats,timestampQuality,createMonitor,score,sameContract,createSelector,createRouter,createExistingBiquoteRouter}),configurable:false,writable:false});
})();

;
return globalThis.PSPProviderSelection;
}
