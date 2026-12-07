import assert from 'node:assert/strict';
const api='https://pipsepaisa-api.vercel.app/api/private-chart';
const origin='https://www.pipsepaisa.com';
async function probe(label,init,expected){const r=await fetch(api,{...init,redirect:'error',signal:AbortSignal.timeout(15000)});assert.equal(r.status,expected,label);if(init.method!=='OPTIONS')assert.match(r.headers.get('cache-control')||'',/no-store/);if(init.method==='POST'){const j=await r.json();assert.ok(j.error&&!j.html&&!j.bars&&!j.allowed);}console.log('PRODUCTION_PRIVATE_API_GUARD',label,r.status);}
await probe('GET rejected',{method:'GET',headers:{origin}},405);
await probe('anonymous history',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({mode:'gold-history',query:{symbol:'XAUUSD',resolution:'1',limit:1000}})},401);
await probe('untrusted origin',{method:'POST',headers:{origin:'https://example.invalid','content-type':'application/json'},body:'{}'},403);
await probe('invalid token',{method:'POST',headers:{origin,authorization:'Bearer invalid.fixture.token','content-type':'application/json'},body:'{"mode":"check"}'},403);
await probe('trusted preflight',{method:'OPTIONS',headers:{origin,'access-control-request-method':'POST','access-control-request-headers':'authorization,content-type'}},204);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function history(interval,params={}){
 const url=new URL('https://biquote.io/api/XAUUSD/ohlc');url.search=new URLSearchParams({interval,limit:'1000',...params});
 const r=await fetch(url,{signal:AbortSignal.timeout(15000),redirect:'error',cache:'no-store'});
 if(!r.ok)return {status:r.status};
 const j=await r.json();assert.equal(j.symbol,'XAUUSD');assert.equal(j.interval,interval);assert.ok(Array.isArray(j.bars)&&j.bars.length<=1001);
 const rows=new Map();let openIgnored=0;const sources=new Set();
 for(const b of j.bars){if(b.isOpen===true){openIgnored++;continue;}const t=Date.parse(b.openTime);assert.ok(Number.isFinite(t)&&[b.open,b.high,b.low,b.close].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>0)&&b.high>=Math.max(b.open,b.low,b.close)&&b.low<=Math.min(b.open,b.high,b.close),'Invalid provider OHLC');const prior=rows.get(t);const val=JSON.stringify([b.open,b.high,b.low,b.close,b.source??null]);if(prior!==undefined)assert.equal(prior,val,'conflicting duplicate');rows.set(t,val);sources.add(typeof b.source==='string'&&b.source.trim()?b.source:'not-reported');}
 const ts=[...rows.keys()].sort((a,b)=>a-b);return {status:r.status,count:rows.size,raw:j.bars.length,openIgnored,first:ts[0]===undefined?null:new Date(ts[0]).toISOString(),last:ts.at(-1)===undefined?null:new Date(ts.at(-1)).toISOString(),upstreamSources:[...sources],priceBasis:j.priceBasis??'not-reported',stored:0};
}
for(const interval of ['1m','5m']){
 const latest=await history(interval);console.log('ACTUAL_BIQUOTE_DEPTH',JSON.stringify({interval,latest}));
 if([429,503].includes(latest.status))break;
 if(latest.first){await wait(1000);const end=Date.parse(latest.first)-1000,start=end-1000*(interval==='1m'?60:300)*1000;const earlier=await history(interval,{from:new Date(start).toISOString(),to:new Date(end).toISOString()});console.log('ACTUAL_BIQUOTE_OLDER_DEPTH',JSON.stringify({interval,requestedFrom:new Date(start).toISOString(),requestedTo:new Date(end).toISOString(),earlier}));if([429,503].includes(earlier.status))break;}
 await wait(1000);
}
console.log('PRODUCTION_API_NEGATIVE_AUTH_AND_BOUNDED_PROVIDER_PROBE_PASS');
