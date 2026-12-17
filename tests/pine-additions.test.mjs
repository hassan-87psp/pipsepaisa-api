import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPineRuntime} from '../lib/pine-runtime.mjs';
// Engineering candles only. Every expected number is worked out by hand in the comments.
const p=createPineRuntime(),DAY=86400,start=Date.UTC(2026,11,7)/1000,bar=(t,o,h,l,c)=>({time:t,open:o,high:h,low:l,close:c}),run=(src,rows,opt={})=>p.run(p.compile('//@version=6\n'+src),rows,{},opt),near=(a,b,e=1e-9)=>assert.ok(Math.abs(a-b)<=e*Math.max(1,Math.abs(b)),a+' != '+b);
const last=(src,rows,opt)=>run('indicator("T")\n'+src,rows,opt).plots.map(x=>x.points.at(-1).value);
test('pivot levels of the finished period for every type',()=>{
 // Period 1: open 100, high 110, low 95, close 105. Period 2 opens at 106.
 const rows=[bar(start,100,108,95,107),bar(start+3600,107,110,101,105),bar(start+DAY,106,107,104,106),bar(start+DAY+3600,106,112,103,111)],get=(type,n)=>last('a=ta.pivot_point_levels("'+type+'",timeframe.change("D"))\n'+n.map(i=>'plot(array.get(a,'+i+'))').join('\n'),rows),P=310/3;
 get('Traditional',[0,1,2,3,4,5,6,7,9]).forEach((v,i)=>near(v,[P,2*P-95,2*P-110,P+15,P-15,2*P+110-190,2*P-(220-95),3*P+110-285,4*P+110-380][i]));
 get('Fibonacci',[1,4,5]).forEach((v,i)=>near(v,[P+5.73,P-9.27,P+15][i]));get('Classic',[3,5,8]).forEach((v,i)=>near(v,[P+15,P+30,P-45][i]));
 get('Woodie',[0,1,5,6]).forEach((v,i)=>near(v,[(205+212)/4,208.5-95,110+2*(104.25-95),95-2*(110-104.25)][i]));
 get('DM',[0,1,2]).forEach((v,i)=>near(v,[420/4,210-95,210-110][i]));/* close above open: 2·110+95+105 = 420 */
 get('Camarilla',[1,8,9]).forEach((v,i)=>near(v,[105+16.5/12,105-16.5/2,110/95*105][i]));
 near(last('a=ta.pivot_point_levels("Traditional",timeframe.change("D"),true)\nplot(array.get(a,0))',rows)[0],(112+103+111)/3);assert.throws(()=>last('a=ta.pivot_point_levels("Woodie",timeframe.change("D"),true)\nplot(array.get(a,0))',rows),/Woodie/);});
test('eigenvalues and eigenvectors of symmetric matrices',()=>{
 const rows=[bar(start,1,1,1,1)],m='m=matrix.new<float>(2,2,2.0)\nmatrix.set(m,0,1,1.0)\nmatrix.set(m,1,0,1.0)\n';/* [[2,1],[1,2]]: 3 and 1, first direction (1,1)/√2 */
 const [a,b,x,y]=last(m+'e=matrix.eigenvalues(m)\nv=matrix.eigenvectors(m)\nplot(array.get(e,0))\nplot(array.get(e,1))\nplot(matrix.get(v,0,0))\nplot(matrix.get(v,1,0))',rows);near(a,3);near(b,1);near(Math.abs(x),Math.SQRT1_2);near(x,y);
 assert.throws(()=>last('m=matrix.new<float>(2,2,1.0)\nmatrix.set(m,0,1,5.0)\nplot(array.get(matrix.eigenvalues(m),0))',rows),/symmetric/);});
test('Heikin Ashi requests are calculated from the provider candles',()=>{
 const rows=[bar(start,10,14,8,12),bar(start+60,12,16,11,15),bar(start+120,15,15.5,9,10)];
 // closes 11, 13.5, 12.375; opens 11, 11, 12.25; highs 14, 16, 15.5; lows 8, 11, 9
 const r=run('indicator("T")\n[o,h,l,c]=request.security(ticker.heikinashi(syminfo.tickerid),timeframe.period,[open,high,low,close])\nplot(o)\nplot(h)\nplot(l)\nplot(c)\nplot(close)',rows);assert.deepEqual(r.plots.map(q=>q.points.map(v=>v.value)),[[11,11,12.25],[14,16,15.5],[8,11,9],[11,13.5,12.375],[12,15,10]]);});
const strategy=(rules,rows,body='if bar_index==0\n    strategy.entry("L",strategy.long,qty=10)')=>run('strategy("S",initial_capital=1000,default_qty_type=strategy.fixed,default_qty_value=1,pyramiding=20,margin_long=0,margin_short=0)\n'+rules+'\n'+body,rows).strategy;
const flat=(t,o,h,l,c)=>bar(start+t*3600,o,h,l,c);
test('drawdown limit closes at the exact price and ends trading for good',()=>{
 // Long 10 from 100. Peak equity 1,050 at 105; a 100 cash limit allows 950, reached at 95.
 const rows=[flat(0,100,100,100,100),flat(1,100,105,99,104),flat(2,104,104,90,92),flat(3,92,99,91,98),flat(4,98,99,97,98.01)],s=strategy('strategy.risk.max_drawdown(100,strategy.cash)\nif bar_index==2\n    strategy.entry("L2",strategy.long,qty=1)',rows);
 assert.equal(s.closedTrades,1);near(s.trades[0].exit,95);near(s.netProfit,-50);assert.match(s.trades[0].exitId,/Max drawdown/);assert.equal(s.openPosition,0);
 near(strategy('strategy.risk.max_drawdown(10,strategy.percent_of_equity)',rows).trades[0].exit,94.5);/* 10 % of 1,050 is 105, so 945 */});
test('intraday loss stops only that day',()=>{
 const rows=[flat(0,100,100,100,100),flat(1,100,101,96,97),flat(2,97,98,96,97),flat(24,97,98,96,97),flat(25,97,99,97,98),flat(26,98,98,98,98)];
 const s=strategy('strategy.risk.max_intraday_loss(30,strategy.cash)',rows,'if bar_index==0 or bar_index==1 or bar_index==3\n    strategy.entry("L"+str.tostring(bar_index),strategy.long,qty=10)');
 near(s.trades[0].exit,97);assert.equal(s.closedTrades,1,'the order of bar 1 is cancelled that day');assert.equal(s.openTrades.length,1);assert.equal(s.openTrades[0].id,'L3','trading continues the next day');});
test('position size, filled orders and losing days',()=>{
 const rows=Array.from({length:8},(_,i)=>flat(i,100,100,100,100)),each='strategy.entry("L"+str.tostring(bar_index),strategy.long,qty=4)';
 assert.equal(strategy('strategy.risk.max_position_size(10)',rows,each).openTrades.reduce((n,t)=>n+t.qty,0),10);
 const few=strategy('strategy.risk.max_intraday_filled_orders(2)',rows,each);assert.equal(few.openPosition,0,'closed after the second order');assert.equal(few.closedTrades,2);
 // Three days losing 1 per unit: after two losing days the third day opens flat.
 const days=[0,1,2,3].flatMap(d=>[bar(start+d*DAY,100-d,100-d,100-d,100-d),bar(start+d*DAY+3600,100-d,100-d,99-d,99-d),bar(start+d*DAY+7200,99-d,99-d,99-d,99-d)]),lost=strategy('strategy.risk.max_cons_loss_days(2)',days);assert.equal(lost.closedTrades,1);near(lost.trades[0].exit,98);near(lost.netProfit,-20);});
test('limits must be sensible',()=>{const rows=[flat(0,1,1,1,1),flat(1,1,1,1,1)];assert.throws(()=>strategy('strategy.risk.max_drawdown(0,strategy.cash)',rows),/positive/);});
