import test from 'node:test';
import assert from 'node:assert/strict';
import {createPineLayer} from '../lib/pine-chart.mjs';

const node=()=>({style:{},dataset:{},append(){},replaceChildren(){},setAttribute(){},addEventListener(){},removeEventListener(){},remove(){}});
const candles=(step,base)=>Array.from({length:4},(_,i)=>({time:1700000000+i*step,open:base+i,high:base+i+1,low:base+i-1,close:base+i}));
function fixture(){
 const saved=globalThis.document;globalThis.document={createElement:node};
 let rows=candles(60,100),tf='1',hold=null,fail=null,errors=[],closed=[],feedTimes=[];
 const series=()=>({data:[],options:{},attachPrimitive(){},setData(x){this.data=x;},applyOptions(x){Object.assign(this.options,x);},update(q){this.data.push(q);}});
 const price=series(),pane={attachPrimitive(){}},chart={panes:()=>[pane],timeScale:()=>({}),addSeries:(t,opts)=>Object.assign(series(),{options:opts}),removeSeries(){},subscribeCrosshairMove(){}};
 const result=()=>({title:'Test',shortTitle:'Test',overlay:true,from:0,full:true,bars:rows.length,plots:[{title:'Test',kind:'plot',display:15,style:'line',offset:0,showLast:null,color:'#000000',width:2,points:rows.map(r=>({time:r.time,value:r.close}))}],shapes:[],candles:[],fills:[],backgrounds:[],barColors:[],lines:[],boxes:[],labels:[],polylines:[],linefills:[],tables:[],warnings:[],logs:[],alerts:[],alertEvents:[]});
 const transport={mode:'fixture',stop(){},async call(m){if(m.op==='feed'){feedTimes.push([...m.columns.t]);return {};}if(m.op==='open'||m.op==='calc'){if(hold&&hold.op===m.op){const h=hold;hold=null;h.started();await h.wait;}if(m.op==='open')return {result:result(),kind:'indicator',conditions:[]};if(fail){const e=fail;fail=null;throw Error(e);}return {result:result()};}if(m.op==='close')closed.push(m.id);return {};}};
 const layer=createPineLayer({chart,LWC:{LineSeries:'line'},root:node(),transport,rows:()=>rows,context:()=>({symbol:{ticker:'XAUUSD'},timeframe:tf,seconds:60}),indexOf:t=>rows.findIndex(r=>r.time===t),rowAt:i=>rows[i],timeAt:i=>rows[i]?.time,size:()=>rows.length,priceSeries:()=>price,header:()=>null,formatPrice:v=>String(v),barColors(){},dropBarColors(){},onError:(id,e)=>errors.push(e),onAlert(){}});
 return {layer,errors,closed,feedTimes,switchTo(t,step,base){rows=candles(step,base);tf=t;layer.dataChanged();},delay(op='calc'){let started,release;const entered=new Promise(r=>started=r),wait=new Promise(r=>release=r);hold={started,wait,op};return {entered,release};},fail(e){fail=e;},dispose(){layer.dispose();globalThis.document=saved;}};
}
test('superseded failing calculation must not remove the active instance',async()=>{const h=fixture();try{
 await h.layer.apply({id:'one',source:'fixture'});const d=h.delay(),running=h.layer.refresh();await d.entered;
 h.switchTo('5',300,200);h.fail('obsolete calculation failed');d.release();await running;
 assert.equal(h.layer.items().length,1);assert.equal(h.closed.length,0);assert.equal(h.errors.length,0);
 await h.layer.refresh();assert.equal(h.layer.items()[0].plots[0].values.at(-1),203);assert.equal(h.layer.items()[0].id,'one');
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
