import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../api/private-chart.mjs',import.meta.url),'utf8');
const start=source.indexOf('function positionTradeMetrics('),end=source.indexOf('function drawChartGeometry(',start);
assert.ok(start>=0&&end>start);
const geometry=vm.runInNewContext(JSON.parse('"'+source.slice(start,end)+'"')+';({positionTradeMetrics,positionBounds,positionHandleHit,positionDragPoints})');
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

const trade=(dir)=>[{time:1000,price:100},{time:1060,price:100+dir*8},{time:1060,price:100-dir*4}];
test('position hit testing selects nearest anchor and price-only levels, with a stable body',()=>{const p=[{x:100,y:100},{x:220,y:60},{x:220,y:140}];assert.deepEqual({...geometry.positionHandleHit(p,{x:219,y:61})},{xi:1,yi:1});assert.deepEqual({...geometry.positionHandleHit(p,{x:160,y:61})},{xi:null,yi:1});assert.deepEqual({...geometry.positionHandleHit(p,{x:160,y:100})},{xi:null,yi:0});assert.deepEqual({...geometry.positionHandleHit(p,{x:160,y:139})},{xi:null,yi:2});assert.deepEqual({...geometry.positionHandleHit(p,{x:160,y:80})},{body:true});assert.equal(geometry.positionHandleHit(p,{x:160,y:80},true),null);assert.deepEqual({...geometry.positionHandleHit(p,{x:220,y:60},false,true)},{body:true});});
test('both directions adjust entry, target and stop without jumping or shifting other anchors',()=>{for(const [kind,dir] of [['long-position',1],['short-position',-1]]){const o=trade(dir),start={time:1020,price:100+dir*7.5},current={time:1050,price:100+dir*11.5};const target=geometry.positionDragPoints(kind,o,{xi:null,yi:1},start,current);assert.equal(target[1].price,100+dir*12);assert.equal(target[1].time,o[1].time);assert.equal(geometry.positionTradeMetrics(kind,target).ratio,3);const stop=geometry.positionDragPoints(kind,target,{xi:null,yi:2},{time:1020,price:100-dir*4},{time:1020,price:100-dir*6});assert.equal(geometry.positionTradeMetrics(kind,stop).ratio,2);const entry=geometry.positionDragPoints(kind,stop,{xi:0,yi:0},{time:1010,price:100-dir*.5},{time:1040,price:100+dir*.5});assert.equal(entry[0].price,100+dir);assert.equal(entry[0].time,1030);assert.equal(geometry.positionTradeMetrics(kind,entry).ratio,11/7);assert.equal(geometry.positionDragPoints(kind,o,{xi:null,yi:1},start,{time:1050,price:100-dir*10}),null);assert.deepEqual(o,trade(dir));}});
test('pan, zoom and timeframe projection preserve price/time anchors and body translation preserves ratio',()=>{for(const [kind,dir] of [['long-position',1],['short-position',-1]]){const o=trade(dir),m=geometry.positionTradeMetrics(kind,o);for(const [scale,offset,seconds] of [[1,0,60],[2,-300,60],[.5,100,300],[3,-50,3600]]){const projected=o.map(p=>({x:(p.time-1000)/seconds*60*scale+offset,y:500-p.price*3*scale}));const a=projected[0],hit=geometry.positionHandleHit(projected,a,true);assert.equal(hit.yi,0);assert.equal(geometry.positionTradeMetrics(kind,o).ratio,m.ratio);}const moved=geometry.positionDragPoints(kind,o,{body:true},{time:1000,price:100},{time:1100,price:110});assert.equal(geometry.positionTradeMetrics(kind,moved).ratio,m.ratio);assert.equal(moved[0].time,1100);assert.equal(moved[1].price,o[1].price+10);}});
