const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../api/private-chart.js'),'utf8');
const line=source.split('\n').find(s=>s.startsWith('const TEMPLATE='));
const html=JSON.parse(line.slice(15,-1));
const merge=html.split('\n').find(s=>s.trim().startsWith('function combined(s,live=s.rows)'));
const combine=vm.runInNewContext(merge+'\ncombined');
const row=(openTime,provider,open)=>({openTime,provider,open,high:open+2,low:open-1,close:open+1});
test('unified display preserves whole source bars, native overlap priority, and chronological order',()=>{
 const old=row(1,'owner-upload',100),overlap=row(2,'owner-upload',102),native=row(2,'biquote',201),live=row(3,'biquote',203);
 const state={goldRows:[old,overlap],rows:[native,live]};
 const actual=Array.from(combine(state));
 assert.deepEqual(actual,[old,native,live]);
 assert.deepEqual(state.rows,[native,live]);
 assert.deepEqual(state.goldRows,[old,overlap]);
});
test('central history never puts the chart ahead of its native live engine',()=>{
 const old=row(1,'owner-upload',100),native=row(2,'biquote',201),future=row(3,'biquote',203);
 const state={goldRows:[old,future],rows:[native]};
 assert.deepEqual(Array.from(combine(state)),[old,native]);
 assert.deepEqual(Array.from(combine(state,[native,future])),[old,native,future]);
 assert.equal(combine(state,[]).length,0);
});
test('unified Gold pagination, quote updates and date navigation are wired to the native chart',()=>{
 assert.match(html,/if\(current\(s\)&&unified\(s\)\)\{const loaded=await loadGoldArchive\(s\)/);
 assert.match(html,/chart\.prependCandles\(next\)/);
 assert.match(html,/goldHistory:requestUnifiedGold/);
 assert.match(html,/chart\.updateCandle\(next\)/);
 assert.match(html,/function offerDeepHistory\(s,before\)\{if\(unified\(s\)\)return/);
 assert.doesNotMatch(html,/if\(shown&&valid\(\).*openGoldDeepHistory/);
});
