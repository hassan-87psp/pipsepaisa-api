import test from 'node:test';
import assert from 'node:assert/strict';
import {createPineLayer} from '../lib/pine-chart.mjs';

const node=()=>({style:{},dataset:{},append(){},replaceChildren(){},setAttribute(){},addEventListener(){},removeEventListener(){},remove(){}});
const candles=(step,base)=>Array.from({length:4},(_,i)=>({time:1700000000+i*step,open:base+i,high:base+i+1,low:base+i-1,close:base+i}));
function fixture(){
 const saved=globalThis.document;globalThis.document={createElement:node};
 let rows=candles(60,100),tf='1',hold=null,fail=null,errors=[],closed=[],feedTimes=[],sentAlerts=[];
 const series=()=>({data:[],options:{},attachPrimitive(){},setData(x){this.data=x;},applyOptions(x){Object.assign(this.options,x);},update(q){this.data.push(q);}});
 const price=series(),pane={attachPrimitive(){}},chart={panes:()=>[pane],timeScale:()=>({}),addSeries:(t,opts)=>Object.assign(series(),{options:opts}),removeSeries(){},subscribeCrosshairMove(){}};
 const result=()=>({title:'Test',shortTitle:'Test',overlay:true,from:0,full:true,bars:rows.length,plots:[{title:'Test',kind:'plot',display:15,style:'line',offset:0,showLast:null,color:'#000000',width:2,points:rows.map(r=>({time:r.time,value:r.close}))}],shapes:[],candles:[],fills:[],backgrounds:[],barColors:[],lines:[],boxes:[],labels:[],polylines:[],linefills:[],tables:[],warnings:[],logs:[],alerts:[],alertEvents:rows.map((r,i)=>({type:'alertcondition',title:'Every candle',message:'',freq:'condition',time:r.time,confirmed:i<rows.length-1}))});
 const transport={mode:'fixture',stop(){},async call(m){if(m.op==='feed'){feedTimes.push([...m.columns.t]);return {};}if(m.op==='open'||m.op==='calc'){if(hold&&hold.op===m.op){const h=hold;hold=null;h.started();await h.wait;}if(m.op==='open')return {result:result(),kind:'indicator',conditions:[]};if(fail){const e=fail;fail=null;throw Error(e);}return {result:result()};}if(m.op==='close')closed.push(m.id);return {};}};
 const layer=createPineLayer({chart,LWC:{LineSeries:'line'},root:node(),transport,rows:()=>rows,context:()=>({symbol:{ticker:'XAUUSD'},timeframe:tf,seconds:60}),indexOf:t=>rows.findIndex(r=>r.time===t),rowAt:i=>rows[i],timeAt:i=>rows[i]?.time,size:()=>rows.length,priceSeries:()=>price,header:()=>null,formatPrice:v=>String(v),barColors(){},dropBarColors(){},onError:(id,e)=>errors.push(e),onAlert:a=>sentAlerts.push(a.time)});
 return {transport,layer,errors,closed,feedTimes,sentAlerts,next(change){const l=rows.at(-1);rows=rows.map((r,i)=>i===rows.length-1&&change?{...r,close:r.close+change}:r);rows=[...rows,{...l,time:l.time+60}];return l.time+60;},replace(){rows=rows.map((r,i)=>i===rows.length-2?{...r,close:r.close+.01}:r);layer.dataChanged();},switchTo(t,step,base){rows=candles(step,base);tf=t;layer.dataChanged();},delay(op='calc'){let started,release;const entered=new Promise(r=>started=r),wait=new Promise(r=>release=r);hold={started,wait,op};return {entered,release};},fail(e){fail=e;},dispose(){layer.dispose();globalThis.document=saved;}};
}
test('superseded failing calculation must not remove the active instance',async()=>{const h=fixture();try{
 await h.layer.apply({id:'one',source:'fixture'});const d=h.delay(),running=h.layer.refresh();await d.entered;
 h.switchTo('5',300,200);h.fail('obsolete calculation failed');d.release();await running;
 assert.equal(h.layer.items().length,1);assert.equal(h.closed.length,0);assert.equal(h.errors.length,0);
 await h.layer.refresh();assert.equal(h.layer.items()[0].plots[0].values.at(-1),203);assert.equal(h.layer.items()[0].id,'one');
 }finally{h.dispose();}
});
test('an alert for a new candle survives a rebuild that happens at the same moment, and old candles stay silent',async()=>{const h=fixture();try{
 const draft=rule=>({id:'one',source:'fixture',display_settings:{alerts:{'Every candle':rule}}});
 await h.layer.apply(draft('bar'));await h.layer.refresh();assert.deepEqual(h.sentAlerts,[],'nothing for candles that were already there');
 const first=h.next();h.replace();await h.layer.refresh();assert.deepEqual(h.sentAlerts,[first]);
 h.replace();await h.layer.refresh();assert.deepEqual(h.sentAlerts,[first],'once per candle');
 const second=h.next();await h.layer.refresh();assert.deepEqual(h.sentAlerts,[first,second]);
 h.switchTo('5',300,200);await h.layer.refresh();assert.equal(h.sentAlerts.length,2,'a timeframe change reports nothing');
 // Once per candle close: the open candle is not reported early and not forgotten by a rebuild.
 await h.layer.apply(draft('close'));h.sentAlerts.length=0;h.replace();await h.layer.refresh();assert.deepEqual(h.sentAlerts,[]);
 const open=h.next()-60;await h.layer.refresh();assert.deepEqual(h.sentAlerts,[open]);
 }finally{h.dispose();}
});
test('hidden instance remains hidden when timeframe rebuilds series',async()=>{const h=fixture();try{
 await h.layer.apply({id:'one',source:'fixture'});h.layer.hide('one',true);h.switchTo('60',3600,300);await h.layer.refresh();
 const item=h.layer.items()[0];assert.equal(item.hidden,true);assert.equal(item.series[0].options.visible,false);assert.equal(item.plots[0].values.at(-1),303);
 }finally{h.dispose();}
});

test('temporary current-timeframe calculation failure retains the instance and recovers after switching',async()=>{const h=fixture();try{
 await h.layer.apply({id:'one',source:'fixture'});h.fail('history temporarily unavailable');await h.layer.refresh();
 assert.equal(h.layer.items().length,1);assert.equal(h.closed.length,0);assert.equal(h.errors.length,1);assert.equal(h.layer.items()[0].ready,false);
 h.switchTo('240',14400,400);await h.layer.refresh();assert.equal(h.layer.items()[0].plots[0].values.at(-1),403);assert.equal(h.layer.items()[0].error,null);
 }finally{h.dispose();}
});
test('first add retries against the new chart after a timeframe change during calculation',async()=>{const h=fixture();try{
 const d=h.delay('open'),pending=h.layer.apply({id:'one',source:'fixture'});await d.entered;h.switchTo('15',900,500);d.release();await pending;
 assert.equal(h.layer.items().length,1);assert.equal(h.layer.items()[0].plots[0].values.at(-1),503);assert.deepEqual(h.closed,['one#next']);
 }finally{h.dispose();}
});

// Requested history: reuse across timeframes, exact depth, and refused requests.
function seriesFixture(){
 const saved=globalThis.document;globalThis.document={createElement:node};let tf='1',ticker='XAUUSD',rows=candles(60,100),refuse=0;const requested=[],fed=new Map(),calcs=[];
 const all=Array.from({length:50},(_,i)=>({time:1699000000+i*900,open:i,high:i+1,low:i-1,close:i})),depths={'1':20,'5':12,'60':20,'240':40};
 const series=()=>({attachPrimitive(){},setData(){},applyOptions(){},update(){}}),pane={attachPrimitive(){}},price=series();
 const result=()=>({title:'T',shortTitle:'T',overlay:true,from:0,full:true,bars:rows.length,plots:[{title:'T',kind:'plot',display:15,style:'line',offset:0,showLast:null,color:'#000000',width:2,points:rows.map(r=>({time:r.time,value:r.close}))}],shapes:[],candles:[],fills:[],backgrounds:[],barColors:[],lines:[],boxes:[],labels:[],polylines:[],linefills:[],tables:[],warnings:[],logs:[],alerts:[],alertEvents:[]});
 const transport={mode:'fixture',stop(){},async call(m){if(m.op==='feed'){if(m.reset&&m.key==='')fed.clear();if(m.unavailable){fed.set(m.key,null);return {};}const old=fed.get(m.key)??[];fed.set(m.key,[...old.slice(0,m.keep??0),...m.columns.t]);return {};}if(m.op==='open'||m.op==='calc'){if(!fed.has('XAUUSD:15'))return {needSeries:[{symbol:'XAUUSD',timeframe:'15'}]};calcs.push({tf,series:fed.get('XAUUSD:15')});return {result:result(),kind:'indicator',conditions:[]};}return {};}};
 const layer=createPineLayer({chart:{panes:()=>[pane],timeScale:()=>({}),addSeries:series,removeSeries(){},subscribeCrosshairMove(){}},LWC:{LineSeries:'line'},root:node(),transport,rows:()=>rows,context:()=>({symbol:{ticker},timeframe:tf,seconds:60}),indexOf:t=>rows.findIndex(r=>r.time===t),rowAt:i=>rows[i],timeAt:i=>rows[i]?.time,size:()=>rows.length,priceSeries:()=>price,header:()=>null,formatPrice:String,barColors(){},dropBarColors(){},onError(){},onAlert(){},seriesBars:()=>depths[tf],
  async loadSeries(symbol,timeframe){requested.push(tf);if(refuse-->0)throw Object.assign(Error('REQUEST_RATE_BUDGET'),{code:'REQUEST_RATE_BUDGET',status:429});const raw=all.slice(-depths[tf]);return {rows:raw,history:{raw},bars:depths[tf]};}});
 return {layer,requested,calcs,refuse(n){refuse=n;},async to(t,step,base){tf=t;rows=candles(step,base);layer.dataChanged();await layer.refresh();},dispose(){layer.dispose();globalThis.document=saved;}};
}
test('history requested by a script is reused after a timeframe change at exactly the depth of a new request',async()=>{const h=seriesFixture();try{
 await h.layer.apply({id:'one',source:'x'});assert.equal(h.requested.length,1);assert.equal(h.calcs.at(-1).series.length,20);
 await h.to('5',300,200);assert.equal(h.requested.length,1,'fresh history is not downloaded again');assert.equal(h.calcs.at(-1).series.length,12,'only the depth a new request would return is used');
 await h.to('60',3600,300);assert.equal(h.requested.length,1);assert.equal(h.calcs.at(-1).series.length,20);
 await h.to('240',14400,400);assert.equal(h.requested.length,2,'a deeper window is requested');assert.equal(h.calcs.at(-1).series.length,40);
 }finally{h.dispose();}
});
test('a refused request never becomes missing market data',async()=>{const h=seriesFixture();try{
 await h.layer.apply({id:'one',source:'x'});h.refuse(2);await h.to('240',14400,400);
 const item=h.layer.items()[0];assert.match(item.error,/Waiting for XAUUSD 15 history/);assert.ok(h.calcs.every(c=>c.series),'the script never ran with the series marked unavailable');
 item.retryAt=0;await h.layer.refresh();assert.equal(h.layer.items()[0].error,null);assert.equal(h.calcs.at(-1).series.length,40);
 }finally{h.dispose();}
});

test('worker reset retains the draft, identity and hidden state and opens a fresh session',async()=>{
 const h=fixture();try{
  await h.layer.apply({id:'one',source:'fixture',input_overrides:{n:8}});h.layer.hide('one',true);
  const item=h.layer.items()[0];h.transport.onReset();
  assert.equal(item.ready,false);assert.equal(item.reopen,true);assert.match(h.errors[0],/paused/i);
  item.retryAt=0;await h.layer.refresh();
  assert.equal(h.layer.items()[0],item);assert.equal(item.reopen,false);assert.equal(item.ready,true);
  assert.equal(item.draft.input_overrides.n,8);assert.equal(item.series[0].options.visible,false);assert.equal(item.error,null);
  assert.deepEqual(h.closed,[]);
 }finally{h.dispose();}
});
test('timeframe cancellation retires busy workers only and ignores late messages',async()=>{
 const {createPineTransport}=await import('../lib/pine-chart.mjs');
 const prior=globalThis.Worker,workers=[];
 globalThis.Worker=class {constructor(){workers.push(this);}postMessage(x){this.id=x.id;}terminate(){this.dead=true;}};
 const t=createPineTransport({workerSource:()=>''});
 try{
  const pending=t.call({op:'calc'});assert.ok(t.cancel());await assert.rejects(pending,/changed/);
  assert.ok(workers[0].dead);const current=t.call({op:'open'});
  for(const w of workers)w.onmessage({data:{id:w.id,ok:true,value:w===workers[1]?'current':'stale'}});
  assert.equal(await current,'current');assert.equal(t.cancel(),false);assert.ok(!workers[1].dead);
 }finally{t.stop();globalThis.Worker=prior;}
});
