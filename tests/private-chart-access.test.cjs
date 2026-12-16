const test=require('node:test'),assert=require('node:assert/strict');
const load=async()=>require('../lib/private-chart-access.cjs');
const response=(value,ok=true)=>({ok,json:async()=>value});
test('verified identity and exact server-side active session permission required',async()=>{
 const {verifyOwner}=await load();
 const good={id:'fixture-owner',email_confirmed_at:'verified',is_anonymous:false};
 for(const [user,gate,expected] of [[good,true,true],[good,false,false],[{...good,is_anonymous:true},true,false],[{id:'other'},true,false],[good,'true',false]]){
  let calls=0;const fetcher=async()=>response(++calls===1?user:gate);
  assert.equal(await verifyOwner('Bearer fixture.jwt.token',fetcher),expected);
 }
 assert.equal(await verifyOwner('Bearer malformed token',()=>{throw Error('must not fetch')}),false);
 assert.equal(await verifyOwner('Bearer fixture.jwt.token',async()=>response({},false)),false);
});
function mock(){return {headers:{},code:0,body:null,setHeader(k,v){this.headers[k]=v},status(c){this.code=c;return this},json(v){this.body=v;return this},end(){return this}}}
test('protected route denies direct URL, guests, other accounts, forged origin and errors; no cache',async()=>{
 const {createHandler}=await load();
 const handler=createHandler({authorize:async h=>h==='Bearer owner',workspace:()=>'<html>private</html>'});
 const cases=[
  ['GET',{},null,405],['POST',{},null,401],['POST',{authorization:'Bearer other'},{mode:'workspace'},403],
  ['POST',{authorization:'Bearer owner',origin:'https://evil.example'},{mode:'workspace'},403],
  ['POST',{authorization:'Bearer owner'},{mode:'check'},200],
  ['POST',{authorization:'Bearer owner',origin:'https://www.pipsepaisa.com'},{mode:'workspace',nonce:'bad'},400],
  ['POST',{authorization:'Bearer owner',origin:'https://www.pipsepaisa.com'},{mode:'workspace',nonce:'12345678901234567890'},200]];
 for(const [method,headers,body,code] of cases){const res=mock();await handler({method,headers,body},res);assert.equal(res.code,code);assert.match(res.headers['Cache-Control'],/no-store/);if(code!==200)assert.equal(res.body?.html,undefined);}
 const res=mock();await createHandler({authorize:async()=>{throw Error('network')}})({method:'POST',headers:{authorization:'Bearer owner'},body:{mode:'check'}},res);assert.equal(res.code,503);
});

test('production route imports the same CommonJS authorization module',async()=>{const actual=require('../lib/private-chart-access.cjs');assert.equal(typeof actual.createHandler,'function');const route=await import('../api/private-chart.mjs');assert.equal(typeof route.default,'function');});

test('central RPC forwards the authorized user session, preserves owner capability and paginates all supported timeframes',async()=>{
 const {createHandler,createCentralRpc}=await load();let calls=0,seen=[];
 const rpc=createCentralRpc(async(url,init)=>{
  calls++;assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store');assert.match(init.headers.Authorization,/^Bearer (owner|guest)$/);
  const body=JSON.parse(init.body);seen.push(body);
  if(url.endsWith('/psp_central_chart_available_v1'))return response(init.headers.Authorization==='Bearer owner');
  assert.ok(url.endsWith('/psp_central_chart_page_v1'));if(init.headers.Authorization==='Bearer guest')return {ok:false,status:403};
  return response({symbol:body.q.symbol,target:body.q.target,bars:[],continuityGuaranteed:false,previousCursor:null,nextCursor:null});
 });
 const h=createHandler({authorize:async v=>['Bearer owner','Bearer guest'].includes(v),workspace:()=>'<html>owner</html>',...rpc});
 async function invoke(who,body){const res=mock();await h({method:'POST',headers:{origin:'https://www.pipsepaisa.com',authorization:'Bearer '+who},body},res);return res;}
 assert.equal((await invoke('owner',{mode:'workspace',nonce:'12345678901234567890'})).body.centralHistoryAvailable,true);
 assert.equal((await invoke('guest',{mode:'workspace',nonce:'12345678901234567890'})).body.centralHistoryAvailable,undefined);
 for(const target of ['M1','M2','M3','M5','M10','M15','M20','M30','H1','H2','H3','H4','H6','H8','H12','D1','W1','MN1']){
  const query={symbol:'XAUUSD',target,start:946684800000,end:Date.UTC(2026,0,1),limit:3,direction:'backward'};
  assert.equal((await invoke('owner',{mode:'central-history',query})).code,200);
  const cursor={seriesId:1,symbol:query.symbol,target,direction:'backward',rangeStart:query.start,rangeEnd:query.end,time:query.end-86400000};
  assert.equal((await invoke('owner',{mode:'central-history',query:{...query,cursor}})).code,200);assert.deepEqual(seen.at(-1).q.cursor,cursor);
 }
 const count=calls;assert.equal((await invoke('other',{mode:'central-history',query:{}})).code,403);assert.equal(calls,count);
 assert.equal((await invoke('guest',{mode:'central-history',query:{symbol:'XAUUSD',target:'M20',limit:3}})).code,403);
});
