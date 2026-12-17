import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../api/private-chart.mjs',import.meta.url),'utf8');
const start=source.indexOf('function positionTradeMetrics('),end=source.indexOf('function drawChartGeometry(',start);
assert.ok(start>=0&&end>start);
const geometry=vm.runInNewContext(JSON.parse('"'+source.slice(start,end)+'"')+';({positionTradeMetrics,positionBounds,positionHandleHit,positionDragPoints,positionStored,positionSettings,positionSizing,positionTicks,positionOutcome,positionRound,positionDefault,positionLayout,positionTexts})');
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

const plain=v=>JSON.parse(JSON.stringify(v));
const trade=dir=>[{time:1000,price:100},{time:1060,price:100+dir*8},{time:1060,price:100-dir*4}];
test('separate handles exist for target, stop, entry, both edges and the body',()=>{
 const p=[{x:100,y:100},{x:220,y:60},{x:220,y:140}],hit=(x,y,...rest)=>{const h=geometry.positionHandleHit(p,{x,y},...rest);return h&&plain(h);};
 assert.deepEqual(hit(101,61),{xi:null,yi:1});assert.deepEqual(hit(100,139),{xi:null,yi:2});assert.deepEqual(hit(100,100),{xi:0,yi:0});assert.deepEqual(hit(221,101),{edge:'right'});
 assert.deepEqual(hit(160,61),{xi:null,yi:1});assert.deepEqual(hit(160,139),{xi:null,yi:2});assert.deepEqual(hit(160,100),{xi:null,yi:0});
 assert.deepEqual(hit(221,80),{edge:'right'});assert.deepEqual(hit(99,80),{edge:'left'});assert.deepEqual(hit(160,80),{body:true});
 assert.equal(hit(160,80,true),null);assert.deepEqual(hit(100,60,false,true),{body:true},'a locked position can only be selected');assert.equal(hit(300,100),null);
 assert.equal(hit(232,120),null);assert.deepEqual(hit(230,120,false,false,1.9),{edge:'right'},'touch gets a larger target');
});
test('each handle changes only its own value, in both directions',()=>{for(const [kind,dir] of [['long-position',1],['short-position',-1]]){const o=trade(dir),from={time:1020,price:100},move=(h,dt,dp,magnet)=>geometry.positionDragPoints(kind,o,h,from,{time:1020+dt,price:100+dp},magnet,.01);
 let n=plain(move({xi:null,yi:1},30,dir*4));assert.equal(n[1].price,100+dir*12);assert.deepEqual([n[0],n[2],n[1].time],[o[0],o[2],o[1].time]);assert.equal(geometry.positionTradeMetrics(kind,n).ratio,3);
 n=plain(move({xi:null,yi:2},30,-dir*4));assert.equal(n[2].price,100-dir*8);assert.deepEqual(n.slice(0,2),o.slice(0,2));assert.equal(geometry.positionTradeMetrics(kind,n).ratio,1);
 n=plain(move({edge:'right'},45,9));assert.deepEqual(n.map(v=>v.time),[1000,1105,1105]);assert.deepEqual(n.map(v=>v.price),o.map(v=>v.price));
 n=plain(move({edge:'left'},-45,9));assert.deepEqual(n.map(v=>v.time),[955,1060,1060]);assert.equal(move({edge:'left'},61,0),null);assert.equal(move({edge:'right'},-60,0),null);
 n=plain(move({body:true},500,-dir*3.004));assert.deepEqual(n.map(v=>v.time),[1500,1560,1560]);assert.equal(geometry.positionTradeMetrics(kind,n).ratio,2);
 assert.equal(move({xi:null,yi:2},0,dir*4),null,'zero risk is refused');assert.equal(move({xi:null,yi:1},0,-dir*9),null,'a target on the wrong side is refused');
 n=plain(geometry.positionDragPoints(kind,o,{xi:null,yi:1},from,{time:1030,price:100+dir*6},true,.01));assert.equal(n[1].price,100+dir*6,'a magnet uses the candle price');}
});
test('one click creates a valid position on the price step with the requested ratio',()=>{for(const [kind,dir] of [['long-position',1],['short-position',-1]])for(const ratio of [1,2,3]){const p=geometry.positionDefault(kind,{time:5000,price:3690.123},{risk:4.004,duration:1800,ratio,step:.01});assert.deepEqual(plain(p.map(v=>v.price)),[3690.12,Number((3690.12+dir*4*ratio).toFixed(2)),Number((3690.12-dir*4).toFixed(2))]);assert.deepEqual(plain(p.map(v=>v.time)),[5000,6800,6800]);}
 assert.equal(geometry.positionDefault('short-position',{time:5000,price:1},{risk:2,duration:60}),null,'no target below zero');
});
const gold={tick:.01,size:100,currency:'USD'},levels=(kind,entry,risk,ratio)=>geometry.positionTradeMetrics(kind,points(entry,entry+(kind==='long-position'?1:-1)*risk*ratio,entry-(kind==='long-position'?1:-1)*risk));
test('position size, leverage limit, balances and ticks follow the documented formulas',()=>{for(const kind of ['long-position','short-position']){
 const size=(position,contract=gold)=>geometry.positionSizing(levels(kind,3690,4,3),geometry.positionSettings({position}),contract),near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,a+' '+b);
 let q=size({});near(q.quantity,.25);near(q.profit,300);near(q.loss,100);near(q.balanceTarget,10300);near(q.balanceStop,9900);assert.equal(q.limit,'risk');
 q=size({leverage:5});assert.equal(q.limit,'leverage');near(q.quantity,.13);near(q.margin,3690*.13*100/5);
 q=size({riskMode:'money',risk:250});near(q.quantity,.62);assert.ok(q.loss<=250,'rounding never raises the planned risk');
 q=size({lot:1,precision:0});near(q.quantity,25);q=size({},null);near(q.quantity,25);assert.equal(q.lots,false,'without a reported contract size the quantity is in units');
 assert.equal(size({riskMode:'money',risk:20000}),null,'risk above the account is refused');}
 assert.equal(geometry.positionTicks(4,gold),400);assert.equal(geometry.positionTicks(4,{tick:null}),null,'an unreported tick size stays unknown');
});
test('stored settings accept only known values inside their limits',()=>{assert.deepEqual(plain(geometry.positionStored({account:-1,risk:101,lot:0,leverage:Infinity,precision:9,targetColor:'red',compact:1,other:5})),{});assert.deepEqual(plain(geometry.positionStored({account:500,risk:2,precision:3,always:false,riskMode:'percent'})),{account:500,risk:2,precision:3,always:false});assert.deepEqual(plain(geometry.positionStored({riskMode:'money',risk:500})),{risk:500,riskMode:'money'});assert.deepEqual(plain(geometry.positionStored(null)),{});});
test('the simulated result uses loaded candles only and is conservative inside one candle',()=>{const c=(time,low,high,close)=>({time,low,high,close}),t=levels('long-position',100,4,2),run=(rows,start=0,end=1e9)=>{const v=geometry.positionOutcome('long-position',t,start,end,rows);return v&&plain(v);};
 assert.equal(run([c(60,99,101,100)]),null,'history that starts later is not judged');assert.equal(run([]),null);
 assert.deepEqual(run([c(0,101,102,101),c(60,101,103,102)]),{state:'waiting'});
 assert.equal(run([c(0,99,101,100),c(60,99,109,108)]).state,'target');assert.equal(run([c(0,99,101,100),c(60,95,101,96)]).state,'stop');
 assert.deepEqual([run([c(0,99,101,100),c(60,95,109,100)]).state,run([c(0,99,101,100),c(60,95,109,100)]).both],['stop',true]);
 assert.equal(run([c(0,90,120,100),c(60,99,103,102)]).state,'open','the entry candle itself decides nothing');assert.equal(run([c(0,99,101,100),c(60,99,103,102)]).move,2);assert.equal(run([c(0,99,101,100),c(60,99,103,102),c(120,90,91,90)],0,100).state,'open','candles after the drawing are ignored');
 const s=levels('short-position',100,4,2);assert.equal(geometry.positionOutcome('short-position',s,0,1e9,[c(0,99,101,100),c(60,91,99,92)]).move,8);
});
test('labels never overlap or leave the pane, or are left out when they cannot fit',()=>{const size={target:{w:300,h:20},card:{w:180,h:42},stop:{w:300,h:20}};let placed=0;for(const [w,h] of [[1400,800],[360,420],[900,160]])for(let x=-100;x<w+100;x+=55)for(let y=-50;y<h+50;y+=23)for(const [up,down] of [[2,1],[60,30],[300,150]])for(const dir of [1,-1]){const l=geometry.positionLayout({left:x,right:x+120,entryY:y,targetY:y-dir*up,stopY:y+dir*down},size,{width:w,height:h});assert.ok(l);placed++;const b=Object.values(l);for(const q of b)assert.ok(q.x>=0&&q.y>=0&&q.x+q.w<=w&&q.y+q.h<=h,JSON.stringify([w,h,x,y,l]));for(let i=0;i<3;i++)for(let j=i+1;j<3;j++)assert.ok(b[i].y+b[i].h<=b[j].y||b[j].y+b[j].h<=b[i].y);}
 assert.ok(placed>1000);assert.equal(geometry.positionLayout({left:0,right:50,entryY:40,targetY:20,stopY:60},size,{width:900,height:80}),null);assert.equal(geometry.positionLayout({left:0,right:50,entryY:40,targetY:20,stopY:60},size,{width:200,height:800}),null);
});
test('label text reports distance, percent, ticks, money and balance, with compact wording',()=>{const t=levels('long-position',3690,4,2),settings=geometry.positionSettings({}),text=geometry.positionTexts('long-position',t,geometry.positionSizing(t,settings,gold),{state:'open',move:1},settings,gold,v=>v.toFixed(2));assert.equal(text.target[0],'Target 3698.00 · +8.00 · 0.22% · 800 ticks · +200.00 USD → 10,200.00');assert.match(text.stop[0],/^Stop 3686\.00 · −4\.00 · 0\.11% · 400 ticks · −100\.00 USD → 9,900\.00$/);assert.deepEqual(plain(text.card),['Long · R:R 1:2.00 · 0.25 lots','Open P&L +25.00 USD']);
 const compact=geometry.positionSettings({position:{compact:true}});assert.deepEqual(plain(geometry.positionTexts('long-position',t,null,null,compact,null,String)),{target:['+8 · 0.22%'],stop:['−4 · 0.11%'],card:['R:R 1:2.00 · Qty n/a']});
});
