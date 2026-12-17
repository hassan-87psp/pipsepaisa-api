import test from 'node:test';
import assert from 'node:assert/strict';
import {createDrawingAxis} from '../lib/drawing-axis.mjs';
const axis=createDrawingAxis({});
const entry=(price,id='item',priority=2)=>({id,price,priority,color:'#2962ff'});
const scene={height:480,market:240,occupied:[240,256],coordinate:price=>260-price,step:.01,digits:2};
test('round text to tick size without modifying anchor coordinates or collapsing distinct ticks',()=>{
 for(const [price,step,digits,text] of [[19.875,.25,2,'20.00'],[19.56,.05,2,'19.55'],[1.234567,.00001,5,'1.23457'],[2.675,.01,2,'2.68']]){
  const [view]=axis.select([entry(price)],{...scene,step,digits});
  assert.equal(view.text,text);assert.equal(view.price,price);assert.equal(view.y,260-price);
 }
});
test('same ticks coalesce with active priority, edges and dense rows use deterministic visible centres',()=>{
 const e=[entry(21,'old'),entry(21.001,'active',1),entry(259,'edge'),...Array.from({length:12},(_,i)=>entry(20+i*.02,'level-'+i))];
 const a=axis.select(e.slice(),scene),b=axis.select(e.slice().reverse(),scene);
 assert.deepEqual(a,b);assert.ok(a.some(l=>l.id==='active'));assert.ok(a.some(l=>l.id==='edge'));assert.ok(!a.some(l=>l.id==='old'));
 assert.equal(a.length,e.length-1);for(let i=0;i<a.length;i++){
  const y=a[i].fixed;assert.ok(y>=10&&y<=scene.height-10);
  assert.ok(scene.occupied.every(v=>Math.abs(v-y)>=19.9));
  if(i)assert.ok(y-a[i-1].fixed>=19.9);
 }
});
test('projection follows chart coordinates and left-facing rays do not reach the right scale',()=>{
 const opts={project:p=>({x:p.time,y:Math.log(p.price)}),width:30,height:500,priceAt:Math.exp};
 const points=[{time:10,price:10},{time:20,price:20}];
 const get=(kind,p,style={})=>axis.collect([{kind,points:p,style,id:'line'}],opts);
 const extended=get('extended',points);assert.ok(Math.abs(extended[2].price-40)<1e-8);
 assert.equal(get('ray',points.slice().reverse()).length,2);assert.equal(get('ray',points).length,3);
 assert.equal(get('trendline',points,{extension:'left'}).length,2);assert.equal(get('trendline',points,{extension:'both'}).length,3);
 assert.equal(get('rectangle',points,{priceLabels:false}).length,0);
 assert.equal(get('rectangle',points,{hidden:true}).length,0);
 assert.equal(get('vertical',points).length,0);assert.equal(get('long-position',points).length,0);
});
