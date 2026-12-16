const { test }=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const source=readFileSync(resolve(__dirname,'../api/private-chart.js'),'utf8');
const template=JSON.parse(source.slice(source.indexOf('const TEMPLATE=')+15,source.indexOf(';\nexport function renderWorkspace')));
test('premium chrome retains all 71 drawing tools and protected render path',()=>{
 const types=new Set([...template.matchAll(/<button[^>]+data-drawing="([^"]+)"/g)].map(m=>m[1]));
 assert.equal(types.size,71);
 for(const id of ['symbol-open','compare-top','interval-open','chart-type-open','indicators-open','study-templates-top','alerts-top','replay-top','draw-undo','draw-redo','layout-open','quick-search-top','settings-open','chart-theme','record-mode','chart-fullscreen','capture-top','more-open','draw-cancel','watch-open','tree-open','calendar-open','favorite-toolbar','drawing-floating','range-bar']) assert.ok(template.includes('id="'+id+'"'),id);
 assert.ok(source.includes('createHandler({workspace:renderWorkspace'));
 for(const token of ['__DRAW_NONCE__','__CSP_NONCE__','__PARENT_ORIGIN__']) assert.ok(source.includes(token));
});
test('premium chart remains responsive, independently styled and carries all indicator definitions',()=>{
 assert.match(template,/--rail:50px/);
 assert.match(template,/@media\(max-width:720px\)/);
 assert.match(template,/@media\(pointer:coarse\)/);
 assert.match(template,/data-theme=dark/);
 const defs=template.match(/const INDICATOR_DEFS=Object\.freeze\((\{[^\n]+?\})\);/);
 assert.ok(defs);
 assert.equal(Object.keys(JSON.parse(defs[1])).length,36);
});
