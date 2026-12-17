// Deterministic Pine strategy broker emulator operating on confirmed OHLC candles.
// Self-contained: renderWorkspace embeds this function in the chart sandbox via toString().
export function createPineBroker(){
 const isNa=v=>v===null||v===undefined||v!==v,EPS=1e-9;
 const fail=m=>{throw Error(m);};
 function create(o){return {k:'broker',capital:o.initial_capital,realized:0,commission:0,trades:[],closed:[],closedCount:0,orders:new Map(),seq:0,peak:o.initial_capital,trough:o.initial_capital,drawdown:0,closeDrawdown:0,runup:0,peakClose:o.initial_capital,grossProfit:0,grossLoss:0,wins:0,losses:0,even:0,fills:[],done:{},allow:'all',maxHeld:0,exposed:0,evaluated:0};}
 // Closed trades are append-only; snapshots keep only the count so realtime rollback stays cheap.
 const position=b=>b.trades.reduce((s,t)=>s+t.dir*t.qty,0),average=b=>{let q=0,v=0;for(const t of b.trades){q+=t.qty;v+=t.qty*t.price;}return q?v/q:NaN;};
 const open=(b,price,pv)=>b.trades.reduce((s,t)=>s+(price-t.price)*t.dir*t.qty*pv,0);
 const fee=(o,qty,price,pv)=>o.commission_type==='cash_per_contract'?o.commission_value*qty:o.commission_type==='cash_per_order'?o.commission_value:qty*price*pv*o.commission_value/100;
 const tickSize=m=>m.info.mintick,pointValue=m=>m.info.pointvalue??1;
 function quantity(m,b,o,price){const pv=pointValue(m);if(o.default_qty_type==='fixed')return o.default_qty_value;const cash=o.default_qty_type==='cash'?o.default_qty_value:(b.capital+b.realized+open(b,price,pv))*o.default_qty_value/100;const raw=cash/(price*pv),step=m.info.mincontract??1e-6;return Math.floor(raw/step+EPS)*step;}
 function closeTrades(m,b,o,qty,price,exitId,comment,from,at){
  const pv=pointValue(m);let left=qty;const any=o.close_entries_rule==='ANY';
  for(let i=0;i<b.trades.length&&left>EPS;){const t=b.trades[i];if(from&&any&&t.id!==from){i++;continue;}
   const q=Math.min(left,t.qty),share=q/t.qty,entryFee=t.fee*share,exitFee=fee(o,q,price,pv),gross=(price-t.price)*t.dir*q*pv,net=gross-entryFee-exitFee;
   b.realized+=gross-exitFee;b.commission+=exitFee;if(net>EPS){b.wins++;b.grossProfit+=net;}else if(net<-EPS){b.losses++;b.grossLoss-=net;}else b.even++;
   b.closed[b.closedCount++]={id:t.id,exitId,dir:t.dir,qty:q,entry:t.price,exit:price,entryTime:t.time,exitTime:m.T[m.i],entryBar:t.bar,exitBar:m.i,profit:net,percent:100*net/(t.price*q*pv),commission:entryFee+exitFee,runup:t.runup*share,drawdown:t.drawdown*share,entryComment:t.comment,exitComment:comment??''};
   record(b,{id:t.id,time:m.T[m.i]/1000,price,kind:'exit',pnl:net,qty:q,bar:m.i,reason:exitId??''});left-=q;if(q>=t.qty-EPS)b.trades.splice(i,1);else{t.qty-=q;t.fee-=entryFee;t.runup*=1-share;t.drawdown*=1-share;}
  }
  return qty-left;
 }
 const record=(b,f)=>{b.fills=b.fills.length>=2000?[...b.fills.slice(-1999),f]:[...b.fills,f];};
 function enter(m,b,o,x,dir,qty,price){const pv=pointValue(m),margin=dir>0?o.margin_long:o.margin_short,equity=b.capital+b.realized+open(b,price,pv),held=b.trades.reduce((s,t)=>s+t.qty*price*pv,0);if(margin>0&&(held+qty*price*pv)*margin/100>equity*(1+1e-9)){m.warn('An order was rejected because its required margin exceeded available strategy equity.');return false;}const f=fee(o,qty,price,pv);b.realized-=f;b.commission+=f;b.trades=[...b.trades,{id:x.id,dir,qty,price,time:m.T[m.i],bar:m.i,fee:f,runup:0,drawdown:0,comment:x.comment??''}];record(b,{id:x.id,time:m.T[m.i]/1000,price,kind:dir>0?'long':'short',qty,bar:m.i});return true;}
 function fill(m,b,o,x,price,slip){
  if(b.risk?.halted){b.orders.delete(x.key);return;}const filled=b.fills.length;trade(m,b,o,x,price,slip);if(b.risk?.dayOrders&&b.fills.at(-1)&&(b.fills.length!==filled||b.fills.length>=2000)){b.risk={...b.risk,dayFills:b.risk.dayFills+1};if(b.risk.dayFills>=b.risk.dayOrders)halt(m,b,price,'day','Max intraday orders');}
 }
 function trade(m,b,o,x,price,slip){
  const dir=x.dir,market=slip?(dir>0?1:-1)*o.slippage*tickSize(m):0;price=m.lib.roundTick(price+market,tickSize(m));b.orders.delete(x.key);const pos=position(b);
  if(x.kind==='exit'){const target=b.trades.filter(t=>!x.from||t.id===x.from).reduce((s,t)=>s+t.qty,0);const q=Math.min(target,x.left??target);const done=closeTrades(m,b,o,q,price,x.id,x.comment,x.from);if(done>0){b.done={...b.done,[x.key+'|'+x.bound]:1};oca(b,x,done);}return;}
  if(x.kind==='close'){const target=x.all?Math.abs(pos):b.trades.filter(t=>t.id===x.id).reduce((s,t)=>s+t.qty,0);const q=x.qtyPercent!=null?target*x.qtyPercent/100:x.qty!=null?Math.min(target,x.qty):target;if(q>EPS)closeTrades(m,b,o,q,price,x.all?'Close position order':'Close entry(s) order '+x.id,x.comment,x.all?null:x.id);return;}
  let qty=x.qty??quantity(m,b,o,price);if(!(qty>EPS))return;if(b.risk?.size&&pos*dir>=-EPS)qty=Math.min(qty,b.risk.size-Math.abs(pos));else if(b.risk?.size)qty=Math.min(qty,b.risk.size+(x.kind==='order'?Math.abs(pos):0));if(!(qty>EPS)){oca(b,x,0);return;}
  if(x.kind==='entry'){if(pos*dir<-EPS){closeTrades(m,b,o,Math.abs(pos),price,x.id,x.comment,null);if(b.allow!=='all'&&b.allow!==(dir>0?'long':'short')){oca(b,x,qty);return;}}else if(pos*dir>EPS&&b.trades.length>Math.max(0,o.pyramiding-1)&&b.trades.length>=Math.max(1,o.pyramiding))return;else if(b.allow!=='all'&&b.allow!==(dir>0?'long':'short'))return;enter(m,b,o,x,dir,qty,price);}
  else{if(pos*dir<-EPS){const c=Math.min(qty,Math.abs(pos));closeTrades(m,b,o,c,price,x.id,x.comment,null);qty-=c;}if(qty>EPS)enter(m,b,o,x,dir,qty,price);}
  oca(b,x,qty);
 }
 function oca(b,x,qty){if(!x.oca||x.ocaType==='none')return;for(const [k,y] of [...b.orders])if(y.oca===x.oca&&y.key!==x.key){if(x.ocaType==='cancel')b.orders.delete(k);else{const left=(y.left??y.qty??Infinity)-qty;if(left<=EPS)b.orders.delete(k);else b.orders.set(k,{...y,left,qty:y.kind==='exit'?y.qty:left});}}}
 // TradingView's documented intrabar assumption: open → nearer extreme → farther extreme → close.
 function path(m,i){const o=m.O[i],h=m.H[i],l=m.L[i],c=m.C[i];return Math.abs(h-o)<=Math.abs(o-l)?[o,h,l,c]:[o,l,h,c];}
 function excursions(m,b,price){const pv=pointValue(m);for(const t of b.trades){const p=(price-t.price)*t.dir*t.qty*pv;if(p>t.runup)t.runup=p;if(-p>t.drawdown)t.drawdown=-p;}const e=b.capital+b.realized+open(b,price,pv);if(e>b.peak){b.peak=e;}if(b.peak-e>b.drawdown)b.drawdown=b.peak-e;if(e<b.trough)b.trough=e;if(e-b.trough>b.runup)b.runup=e-b.trough;}
 function bind(m,b,o,x){ // resolves exit prices from the matched entry
  if(x.kind!=='exit')return x;const trades=b.trades.filter(t=>!x.from||t.id===x.from);if(!trades.length){if(x.bound)b.orders.delete(x.key);return null;}const dir=trades[0].dir,tick=tickSize(m),base=trades.reduce((s,t)=>s+t.price*t.qty,0)/trades.reduce((s,t)=>s+t.qty,0);
  const y=x.bound===dir+':'+trades[0].bar?x:{...x,bound:dir+':'+trades[0].bar,trail:null,left:x.qtyPercent!=null?trades.reduce((s,t)=>s+t.qty,0)*x.qtyPercent/100:x.qty??null};
  y.dir=-dir;y.limit=!isNa(x.limitIn)?x.limitIn:!isNa(x.profit)?base+dir*x.profit*tick:NaN;y.stop=!isNa(x.stopIn)?x.stopIn:!isNa(x.loss)?base-dir*x.loss*tick:NaN;y.activate=!isNa(x.trailPrice)?x.trailPrice:!isNa(x.trailPoints)?base+dir*x.trailPoints*tick:NaN;b.orders.set(y.key,y);return y;
 }
 // strategy.risk rules. A money limit is hit at an exact price, because the result of the open trades is linear in price.
 function riskDay(m,b){const day=Math.floor(m.T[m.i]/864e5);if(b.risk.day===day)return;const before=b.capital+b.realized+(m.i?open(b,m.C[m.i-1],pointValue(m)):0),r=b.risk;b.risk={...r,day,dayStart:before,dayFills:0,halted:r.halted==='day'?null:r.halted,lossDays:r.day===undefined?0:before<r.dayStart-EPS?r.lossDays+1:before>r.dayStart+EPS?0:r.lossDays};if(b.risk.consDays&&b.risk.lossDays>=b.risk.consDays)halt(m,b,m.O[m.i],'all','Max cons loss days');}
 function halt(m,b,price,until,reason){b.risk={...b.risk,halted:until};b.orders.clear();if(b.trades.length)closeTrades(m,b,m.so,Math.abs(position(b)),m.lib.roundTick(price,tickSize(m)),'Close position ('+reason+')',null,null);}
 function riskFloor(b){const r=b.risk,floors=[];if(r.drawdown)floors.push([b.peak-(r.drawdown.percent?b.peak*r.drawdown.value/100:r.drawdown.value),'all','Max drawdown']);if(r.dayLoss)floors.push([r.dayStart-(r.dayLoss.percent?r.dayStart*r.dayLoss.value/100:r.dayLoss.value),'day','Max intraday loss']);return floors.sort((x,y)=>y[0]-x[0])[0]??null;}
 function riskPrice(m,b,from,to){if(!b.risk||b.risk.halted||!b.trades.length)return null;const floor=riskFloor(b);if(!floor)return null;const pv=pointValue(m),slope=b.trades.reduce((s,t)=>s+t.dir*t.qty*pv,0),at=p=>b.capital+b.realized+open(b,p,pv);if(at(from)<=floor[0]+EPS)return {price:from,until:floor[1],reason:floor[2]};if(!slope||at(to)>floor[0]+EPS)return null;return {price:from+(floor[0]-at(from))/slope,until:floor[1],reason:floor[2]};}
 function segment(m,b,o,from,to,first){ // walk one straight price segment, filling orders in touch order
  for(let guard=0;guard<500;guard++){
   let best=null;const up=to>=from,touch=p=>up?p>=from-EPS&&p<=to+EPS:p<=from+EPS&&p>=to-EPS;
   for(const raw of b.orders.values()){if(raw.placed>=m.i&&!raw.sameBar)continue;const x=bind(m,b,o,raw);if(!x)continue;const take=(price,slip)=>{const d=Math.abs(price-from);if(!best||d<best.d-EPS||Math.abs(d-best.d)<=EPS&&x.seq<best.x.seq)best={x,price,slip,d};};
    const hasLimit=!isNa(x.limit),hasStop=!isNa(x.stop),buy=x.dir>0;
    if(x.kind!=='exit'&&!hasLimit&&!hasStop){if(first)take(from,true);continue;}
    if(x.kind!=='exit'&&hasLimit&&hasStop&&!x.armed){if(buy?from>=x.stop:from<=x.stop)b.orders.set(x.key,{...x,armed:true});else if(touch(x.stop)){const d=Math.abs(x.stop-from);if(!best||d<best.d)best={x,arm:true,price:x.stop,d};}if(!b.orders.get(x.key)?.armed)continue;}
    if(hasStop&&!(x.kind!=='exit'&&x.armed)){if(first&&(buy?from>=x.stop:from<=x.stop))take(from,true);else if((buy?up:!up)&&touch(x.stop))take(x.stop,true);}
    if(hasLimit){const need=o.backtest_fill_limits_assumption*tickSize(m),line=buy?x.limit-need:x.limit+need;if(buy?from<=line:from>=line)take(buy?Math.min(from,x.limit):Math.max(from,x.limit),false);else if((buy?!up:up)&&touch(line))take(x.limit,false);}
    if(x.kind==='exit'&&!isNa(x.trailOffset)){const dir=-x.dir,off=x.trailOffset*tickSize(m);let t=x.trail;if(t==null){const reached=isNa(x.activate)?false:dir>0?Math.max(from,to)>=x.activate:Math.min(from,to)<=x.activate;if(reached){t=dir>0?Math.max(x.activate,up?to:from)-off:Math.min(x.activate,up?from:to)+off;if((dir>0)===up){x.trail=t;b.orders.set(x.key,x);continue;}}}else if((dir>0)===up){const v=to-dir*off;if(dir*(v-t)>0){x.trail=v;b.orders.set(x.key,x);}continue;}if(t!=null){if(dir*(from-t)<=0)take(from,true);else if(touch(t))take(t,true);}}
   }
   const limit=riskPrice(m,b,from,best?best.price:to);if(limit){excursions(m,b,limit.price);halt(m,b,limit.price,limit.until,limit.reason);return;}
   if(!best)break;if(best.arm){b.orders.set(best.x.key,{...best.x,armed:true});from=best.price;first=false;excursions(m,b,from);continue;}
   excursions(m,b,best.price);fill(m,b,o,best.x,best.price,best.slip);from=best.price;
  }
  excursions(m,b,to);
 }
 function process(m,b,o){if(b.risk){riskDay(m,b);if(b.risk.halted)b.orders.clear();}const p=path(m,m.i);for(let i=0;i<3;i++)segment(m,b,o,p[i],p[i+1],i===0);}
 function afterScript(m,b,o){
  if(o.process_orders_on_close)for(const x of [...b.orders.values()])if(x.placed===m.i&&x.kind!=='exit'&&isNa(x.limit)&&isNa(x.stop))fill(m,b,o,x,m.C[m.i],true);
  const e=equity(m,b);b.evaluated++;if(b.trades.length)b.exposed++;b.maxHeld=Math.max(b.maxHeld,Math.abs(position(b)));b.peakClose=Math.max(b.peakClose,e);b.closeDrawdown=Math.max(b.closeDrawdown,b.peakClose-e);return e;
 }
 const equity=(m,b)=>b.capital+b.realized+open(b,m.C[m.i],pointValue(m));
 function place(m,b,o,x){x.placed=m.i;x.seq=++b.seq;const old=b.orders.get(x.key);if(old&&x.kind==='exit'&&old.bound)Object.assign(x,{bound:old.bound,trail:old.trail,left:old.left,placed:old.placed});b.orders.set(x.key,x);if(b.orders.size>1000)fail('Pending strategy order limit exceeded');if(x.immediate)fill(m,b,o,x,m.C[m.i],true);}
 const side=d=>d==='long'?1:d==='short'?-1:fail('Order direction must be strategy.long or strategy.short'),name=v=>typeof v==='string'&&v.length<=160?v:fail('Order id must be a string of at most 160 characters'),amount=q=>q===undefined||isNa(q)?null:q>0&&q<=1e12?q:fail('Order quantity must be positive');
 const limitOf=v=>v>0&&v<=1e12?v:fail('Risk limit must be positive'),moneyLimit=(v,t)=>({value:limitOf(v),percent:t==='percent_of_equity'||(t!=='cash'&&fail('Risk limit type must be strategy.cash or strategy.percent_of_equity'))}),rule=(b,x)=>{b.risk={dayFills:0,dayStart:b.capital+b.realized,lossDays:0,halted:null,...b.risk,...x};};
 const api={
  'strategy.entry(id:string,direction,qty?:float,limit?:float,stop?:float,oca_name?:string,oca_type?,comment?:string,alert_message?:string,disable_alert?:bool):void':(m,b,o,id,d,q,l,s,on,ot,c)=>place(m,b,o,{kind:'entry',key:'e:'+name(id),id,dir:side(d),qty:amount(q),limit:l,stop:s,oca:on||null,ocaType:ot??'none',comment:c}),
  'strategy.order(id:string,direction,qty?:float,limit?:float,stop?:float,oca_name?:string,oca_type?,comment?:string,alert_message?:string,disable_alert?:bool):void':(m,b,o,id,d,q,l,s,on,ot,c)=>place(m,b,o,{kind:'order',key:'e:'+name(id),id,dir:side(d),qty:amount(q),limit:l,stop:s,oca:on||null,ocaType:ot??'none',comment:c}),
  'strategy.exit(id:string,from_entry?:string,qty?:float,qty_percent?:float,profit?:float,limit?:float,loss?:float,stop?:float,trail_price?:float,trail_points?:float,trail_offset?:float,oca_name?:string,comment?:string,comment_profit?:string,comment_loss?:string,comment_trailing?:string,alert_message?:string,alert_profit?:string,alert_loss?:string,alert_trailing?:string,disable_alert?:bool):void':(m,b,o,id,from,q,qp,profit,limit,loss,stop,tp,tpts,toff,on,c)=>{if([profit,limit,loss,stop].every(isNa)&&(isNa(toff)||isNa(tp)&&isNa(tpts)))return;const held=b.trades.find(t=>!from||t.id===from);if(!held&&![...b.orders.values()].some(x=>(x.kind==='entry'||x.kind==='order')&&(!from||x.id===from)))return;if(held&&b.done['x:'+id+':'+(from||'')+'|'+held.dir+':'+held.bar])return;place(m,b,o,{kind:'exit',key:'x:'+name(id)+':'+(from||''),id,from:from||null,qty:amount(q),qtyPercent:isNa(q)?(isNa(qp)?100:qp):null,profit,limitIn:limit,loss,stopIn:stop,trailPrice:tp,trailPoints:tpts,trailOffset:toff,oca:on||'exit:'+(from||''),ocaType:'reduce',comment:c});},
  'strategy.close(id:string,comment?:string,qty?:float,qty_percent?:float,alert_message?:string,immediately?:bool,disable_alert?:bool):void':(m,b,o,id,c,q,qp,am,now)=>{const t=b.trades.find(t=>t.id===id);if(t)place(m,b,o,{kind:'close',key:'c:'+name(id),id,dir:-t.dir,qty:amount(q),qtyPercent:isNa(qp)?null:qp,comment:c,immediate:now===true});},
  'strategy.close_all(comment?:string,alert_message?:string,immediately?:bool,disable_alert?:bool):void':(m,b,o,c,am,now)=>{if(b.trades.length)place(m,b,o,{kind:'close',key:'c:*all',id:'',all:true,dir:-b.trades[0].dir,qty:null,comment:c,immediate:now===true});},
  'strategy.cancel(id:string):void':(m,b,o,id)=>{for(const [k,x] of b.orders)if(x.id===id&&x.kind!=='close')b.orders.delete(k);},'strategy.cancel_all():void':(m,b)=>b.orders.clear(),
  'strategy.risk.allow_entry_in(value):void':(m,b,o,v)=>{b.allow=v;},
  'strategy.risk.max_position_size(contracts:float):void':(m,b,o,v)=>rule(b,{size:limitOf(v)}),
  'strategy.risk.max_drawdown(value:float,type:string,alert_message?:string):void':(m,b,o,v,t)=>rule(b,{drawdown:moneyLimit(v,t)}),
  'strategy.risk.max_intraday_loss(value:float,type:string,alert_message?:string):void':(m,b,o,v,t)=>rule(b,{dayLoss:moneyLimit(v,t)}),
  'strategy.risk.max_intraday_filled_orders(count:int,alert_message?:string):void':(m,b,o,v)=>rule(b,{dayOrders:limitOf(v)}),
  'strategy.risk.max_cons_loss_days(count:int,alert_message?:string):void':(m,b,o,v)=>rule(b,{consDays:limitOf(v)})
 };
 const closedAt=(b,i)=>i>=0&&i<b.closedCount?b.closed[i]:null,openAt=(b,i)=>b.trades[i]??null;
 const tradeFields={entry_price:'entry',exit_price:'exit',profit:'profit',profit_percent:'percent',commission:'commission',max_runup:'runup',max_drawdown:'drawdown',entry_bar_index:'entryBar',exit_bar_index:'exitBar',entry_time:'entryTime',exit_time:'exitTime',entry_id:'id',exit_id:'exitId',entry_comment:'entryComment',exit_comment:'exitComment'};
 const type=k=>/_id$|comment$/.test(k)?'string':/index$|time$/.test(k)?'int':'float';
 function install(lib){
  const {C,V}=lib.define,guard=(m)=>m.st.br??fail('strategy.* functions require a strategy() declaration');
  for(const [sig,fn] of Object.entries(api))C(sig,(m,...a)=>{const b=guard(m);if(m.main&&m.i<m.lastOrderBar)fn(m,b,m.so,...a);return NaN;},{strategy:true});
  for(const [k,f] of Object.entries(tradeFields)){C('strategy.closedtrades.'+k+'(trade_num:int):'+type(k),(m,i)=>closedAt(guard(m),i)?.[f]??(type(k)==='string'?'':NaN),{strategy:true});}
  C('strategy.closedtrades.size(trade_num:int):float',(m,i)=>{const t=closedAt(guard(m),i);return t?t.dir*t.qty:NaN;},{strategy:true});
  const openFields={entry_price:t=>t.price,entry_bar_index:t=>t.bar,entry_time:t=>t.time,entry_id:t=>t.id,entry_comment:t=>t.comment,commission:t=>t.fee,max_runup:t=>t.runup,max_drawdown:t=>t.drawdown,size:t=>t.dir*t.qty};
  for(const [k,f] of Object.entries(openFields))C('strategy.opentrades.'+k+'(trade_num:int):'+type(k),(m,i)=>{const t=openAt(guard(m),i);return t?f(t):type(k)==='string'?'':NaN;},{strategy:true});
  C('strategy.opentrades.profit(trade_num:int):float',(m,i)=>{const t=openAt(guard(m),i);return t?(m.C[m.i]-t.price)*t.dir*t.qty*pointValue(m)-t.fee:NaN;},{strategy:true});C('strategy.opentrades.profit_percent(trade_num:int):float',(m,i)=>{const t=openAt(guard(m),i);return t?100*(m.C[m.i]-t.price)*t.dir/t.price:NaN;},{strategy:true});
  C('strategy.default_entry_qty(fill_price:float):float',(m,p)=>quantity(m,guard(m),m.so,p),{strategy:true});C('strategy.convert_to_account(value:float):float',(m,v)=>v,{strategy:true});C('strategy.convert_to_symbol(value:float):float',(m,v)=>v,{strategy:true});
  const vars={position_size:b=>position(b),position_avg_price:b=>average(b),position_entry_name:b=>b.trades[0]?.id??'',equity:(b,m)=>equity(m,b),initial_capital:b=>b.capital,netprofit:b=>b.grossProfit-b.grossLoss,netprofit_percent:b=>100*(b.grossProfit-b.grossLoss)/b.capital,openprofit:(b,m)=>open(b,m.C[m.i],pointValue(m)),openprofit_percent:(b,m)=>100*open(b,m.C[m.i],pointValue(m))/(b.capital+b.realized),grossprofit:b=>b.grossProfit,grossloss:b=>b.grossLoss,grossprofit_percent:b=>100*b.grossProfit/b.capital,grossloss_percent:b=>100*b.grossLoss/b.capital,closedtrades:b=>b.closedCount,opentrades:b=>b.trades.length,wintrades:b=>b.wins,losstrades:b=>b.losses,eventrades:b=>b.even,max_drawdown:b=>b.drawdown,max_drawdown_percent:b=>100*b.drawdown/b.peak,max_runup:b=>b.runup,max_runup_percent:b=>100*b.runup/Math.max(b.trough,1e-9),avg_trade:b=>(b.grossProfit-b.grossLoss)/(b.closedCount||NaN),avg_winning_trade:b=>b.grossProfit/(b.wins||NaN),avg_losing_trade:b=>b.grossLoss/(b.losses||NaN),max_contracts_held_all:b=>b.maxHeld,account_currency:(b,m)=>m.info.currency??'USD','closedtrades.first_index':()=>0,'opentrades.capital_held':(b,m)=>b.trades.reduce((s,t)=>s+t.qty*m.C[m.i]*pointValue(m),0)};
  for(const [k,f] of Object.entries(vars))V('strategy.'+k,/name|currency/.test(k)?'string':/trades$|first_index/.test(k)?'int':'float',m=>f(guard(m),m));
 }
 function report(m,b,o,curve){
  const n=b.closedCount,trades=b.closed.slice(0,n),net=b.grossProfit-b.grossLoss,last=m.i,pv=pointValue(m),op=open(b,m.C[last]??NaN,pv);
  const returns=[];let prev=b.capital;for(const e of curve){if(Number.isFinite(e)){returns.push(prev?e/prev-1:0);prev=e;}}const avg=returns.reduce((a,x)=>a+x,0)/(returns.length||1),sd=Math.sqrt(returns.reduce((a,x)=>a+(x-avg)**2,0)/(returns.length||1));
  let streakWin=0,streakLoss=0,w=0,l=0;for(const t of trades){if(t.profit>EPS){w++;l=0;}else if(t.profit<-EPS){l++;w=0;}else w=l=0;streakWin=Math.max(streakWin,w);streakLoss=Math.max(streakLoss,l);}
  const group=dir=>{const x=trades.filter(t=>t.dir===dir),p=x.reduce((s,t)=>s+t.profit,0);return {trades:x.length,wins:x.filter(t=>t.profit>EPS).length,netProfit:p};};
  return {initialCapital:b.capital,netProfit:net,openProfit:op,equity:b.capital+b.realized+op,maxCloseDrawdown:b.closeDrawdown,closedTrades:n,winningTrades:b.wins,openPosition:Math.sign(position(b)),fills:b.fills.slice(-2000),evaluatedBars:b.evaluated,execution:'Confirmed candles only; market orders fill at the next bar open'+(o.process_orders_on_close?' or the same close when process_orders_on_close is set':'')+'; the open realtime bar is excluded',
   losingTrades:b.losses,evenTrades:b.even,grossProfit:b.grossProfit,grossLoss:b.grossLoss,profitFactor:b.grossLoss?b.grossProfit/b.grossLoss:null,winRate:n?100*b.wins/n:null,netProfitPercent:100*net/b.capital,maxDrawdown:b.drawdown,maxDrawdownPercent:b.peak?100*b.drawdown/b.peak:0,maxRunup:b.runup,commissionPaid:b.commission,averageTrade:n?net/n:null,averageWin:b.wins?b.grossProfit/b.wins:null,averageLoss:b.losses?b.grossLoss/b.losses:null,largestWin:trades.reduce((x,t)=>Math.max(x,t.profit),0),largestLoss:trades.reduce((x,t)=>Math.min(x,t.profit),0),averageBars:n?trades.reduce((s,t)=>s+t.exitBar-t.entryBar,0)/n:null,maxConsecutiveWins:streakWin,maxConsecutiveLosses:streakLoss,perBarSharpe:sd?avg/sd:null,exposurePercent:b.evaluated?100*b.exposed/b.evaluated:0,long:group(1),short:group(-1),buyAndHold:m.n>1?b.capital*(m.C[last]/m.O[0]-1):0,
   trades,openTrades:b.trades.map(t=>({...t,profit:(m.C[last]-t.price)*t.dir*t.qty*pv-t.fee})),settings:{pyramiding:o.pyramiding,slippage:o.slippage,commissionType:o.commission_type,commissionValue:o.commission_value,quantityType:o.default_qty_type,quantityValue:o.default_qty_value,marginLong:o.margin_long,marginShort:o.margin_short},
   limitations:['Intrabar order is inferred from candle OHLC (open, nearer extreme, farther extreme, close); tick and Bar Magnifier data are not used.','Spread, swap/rollover, financing and margin-call liquidation are not simulated.','Account currency conversion is not applied; results are in the quoted price multiplied by point value.','Historical simulation is not a guarantee of future results.']};
 }
 return {create,process,afterScript,install,report,equity,position};
}
