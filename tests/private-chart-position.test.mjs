import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../api/private-chart.mjs',import.meta.url),'utf8');
const start=source.indexOf('function positionTradeMetrics('),end=source.indexOf('function drawChartGeometry(',start);
assert.ok(start>=0&&end>start);
const geometry=vm.runInNewContext(JSON.parse('"'+source.slice(start,end)+'"')+';({positionTradeMetrics,positionBounds})');
const points=(entry,target,stop)=>[entry,target,stop].map(price=>({price}));
test('long and short position ratios and percentages share directional validation',()=>{
 for(const ratio of [1,2,3,2.5])for(const [kind,dir] of [['long-position',1],['short-position',-1]]){
 const m=geometry.positionTradeMetrics(kind,points(100,100+dir*ratio*4,100-dir*4));
 assert.equal(m.ratio,ratio);assert.equal(m.risk,4);assert.equal(m.reward,ratio*4);
 assert.equal(m.riskPercent,4);assert.ok(Math.abs(m.rewardPercent-ratio*4)<1e-10);
 }
});
test('invalid position configurations are rejected',()=>{
 for(const p of [points(100,104,100),points(100,99,96),points(100,104,101),points(0,4,-4),points(100,Infinity,96),points(100,104,NaN)])assert.equal(geometry.positionTradeMetrics('long-position',p),null);
 assert.equal(geometry.positionTradeMetrics('short-position',points(100,104,96)),null);
});
test('same candle position gets a visible and hit-testable width',()=>{
 const b=geometry.positionBounds({x:80,y:30},{x:80,y:10},{x:80,y:40});assert.equal(b.left,80);assert.equal(b.right,104);assert.equal(b.top,10);assert.equal(b.bottom,40);
 const wide=geometry.positionBounds({x:5,y:30},{x:100,y:10},{x:80,y:40});assert.equal(wide.right,100);
});
