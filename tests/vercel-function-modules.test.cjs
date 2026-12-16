// Vercel compiles ESM syntax in api/*.js to CommonJS, where require() of a native .mjs file fails at start-up.
// Functions that depend on .mjs modules must therefore be native ES modules themselves.
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const api=path.resolve(__dirname,'../api');
test('serverless functions load their module graph in the deployed module format',()=>{
 for(const file of fs.readdirSync(api).filter(f=>f.endsWith('.js'))){const source=fs.readFileSync(path.join(api,file),'utf8');assert.doesNotMatch(source,/(?:^|\n)\s*(?:import|export)\b[^\n]*from\s*['"][^'"]+\.mjs['"]/,file+' imports a native ES module');assert.doesNotMatch(source,/require\(['"][^'"]+\.mjs['"]\)/,file);}
});
test('the private chart function is a native module with one route',async()=>{
 assert.ok(fs.existsSync(path.join(api,'private-chart.mjs')));assert.ok(!fs.existsSync(path.join(api,'private-chart.js')));
 const {default:handler}=await import('../api/private-chart.mjs');const out={headers:{}};const res={setHeader(k,v){out.headers[k]=v;},status(c){out.code=c;return res;},json(b){out.body=b;return res;},end(){return res;}};await handler({method:'GET',headers:{}},res);assert.equal(out.code,405);
});
