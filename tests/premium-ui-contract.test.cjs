const { test }=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const source=readFileSync(resolve(__dirname,'../api/private-chart.mjs'),'utf8');
const template=JSON.parse(source.slice(source.indexOf('const TEMPLATE=')+15,source.indexOf(';\nexport function renderWorkspace')));
test('premium chrome retains all 71 drawing tools and protected render path',()=>{
 const types=new Set([...template.matchAll(/<button[^>]+data-drawing="([^"]+)"/g)].map(m=>m[1]));
 assert.equal(types.size,71);
 for(const id of ['symbol-open','compare-top','interval-open','chart-type-open','indicators-open','study-templates-top','alerts-top','replay-top','draw-undo','draw-redo','layout-open','quick-search-top','settings-open','chart-theme','record-mode','chart-fullscreen','capture-top','more-open','draw-cancel','watch-open','tree-open','calendar-open','favorite-toolbar','drawing-floating','range-bar']) assert.ok(template.includes('id="'+id+'"'),id);
 assert.ok(source.includes('createHandler({workspace:renderWorkspace'));
 for(const token of ['__DRAW_NONCE__','__CSP_NONCE__','__PARENT_ORIGIN__']) assert.ok(source.includes(token));
});
test('premium chart remains responsive, independently styled and carries all indicator definitions',()=>{
 assert.match(template,/--rail:48px/);
 assert.match(template,/@media\(max-width:720px\)/);
 assert.match(template,/@media\(pointer:coarse\)/);
 assert.match(template,/data-theme=dark/);
 const defs=template.match(/const INDICATOR_DEFS=Object\.freeze\((\{[^\n]+?\})\);/);
 assert.ok(defs);
 assert.equal(Object.keys(JSON.parse(defs[1])).length,37);assert.ok(JSON.parse(defs[1]).Volume.pane);
});
test('workspace stylesheet stays consolidated with one token source and no repeated selector blocks',()=>{
 const css=template.slice(template.indexOf('<style>')+7,template.indexOf('</style>'));
 // The indicator library has its own budget; the rest of the workspace keeps the original one.
 const from=css.indexOf('#indicator-dialog[open]{'),to=css.indexOf('#study-sections .gap{margin:0}\n}\n')+33,library=css.slice(from,to);
 assert.ok(from>0&&to>from&&library.length<2700,'indicator library styles grew to '+library.length);
 assert.ok(css.length-library.length<32000,'stylesheet grew to '+(css.length-library.length));
 assert.equal((css.match(/--toolbar-h:42px/g)||[]).length,1);assert.equal((css.match(/--accent:/g)||[]).length,2);
 const seen=new Map();let context='';
 for(const line of css.split('\n')){if(line.startsWith('@media')){context=line;continue;}if(line==='}'){context='';continue;}const m=/^([^{]+)\{(.+)\}$/.exec(line);if(!m)continue;
  for(const prop of m[2].split(';').map(d=>d.split(':')[0])){const key=context+m[1]+'|'+prop;assert.ok(!seen.has(key),'repeated declaration '+key);seen.set(key,true);}}
 assert.ok(seen.size>500);
});
test('the rendered workspace stays well inside the 900,000 characters the released shell accepts',async()=>{
 const {renderWorkspace}=await import('../api/private-chart.mjs'),size=renderWorkspace('https://www.pipsepaisa.com','n'.repeat(36)).length;assert.ok(size<840000,'rendered workspace is '+size+' characters');
});
test('stream retry is never abandoned and initial density follows pane width',()=>{
 assert.doesNotMatch(template,/s\.failures>=4/);assert.match(template,/Math\.min\(60000,/);assert.match(template,/silent&&\(s\.marketClosed\|\|s\.silentRetries>=4\)/);
 assert.match(template,/function recentDensity\(\)/);assert.doesNotMatch(template,/fitRecent\(count=110\)/);
 assert.match(template,/worker-src blob:/);assert.doesNotMatch(template,/unsafe-eval/);
});
