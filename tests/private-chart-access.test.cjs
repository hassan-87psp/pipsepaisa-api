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

test('production route imports the same CommonJS authorization module',async()=>{const actual=require('../lib/private-chart-access.cjs');assert.equal(typeof actual.createHandler,'function');const route=await import('../api/private-chart.js');assert.equal(typeof route.default,'function');});
