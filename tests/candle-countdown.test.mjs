import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {renderWorkspace} from '../api/private-chart.mjs';
// Runs the exact shipped countdown code. Expected closes were worked out by hand from archived provider minutes:
// in winter the last Gold minute is 21:57 UTC and trading resumes at 23:00 UTC; in summer both are one hour earlier.
const html=renderWorkspace('https://www.pipsepaisa.com','fixture-1234567890123456');
const coreStart=html.lastIndexOf("(()=>{'use strict';",html.indexOf('const intervals=Object.freeze')),coreEnd=html.indexOf('})();',html.indexOf("Object.defineProperty(globalThis,'PSPBiquoteCore'"))+5;
const start=html.indexOf("const newYork=new Intl"),end=html.indexOf('function renderWorkspaceQuote(',start);assert.ok(coreStart>=0&&start>0&&end>start);
const ctx=vm.createContext({AbortController,AbortSignal,Intl});vm.runInContext(html.slice(coreStart,coreEnd)+html.slice(start,end)+';globalThis.api={candleCountdown,goldTrading};',ctx);
const {candleCountdown,goldTrading}=ctx.api,left=(at,resolution,{symbol='XAUUSD',age=0,marketState='open',behind=0}={})=>{const t=Date.parse(at);return candleCountdown(symbol,resolution,{symbol,time:t-age,marketState,behind},t);};
test('every timeframe counts down to its own close on an ordinary trading day',()=>{
 const at='2026-12-16T09:07:20Z',expected={1:'00:40',2:'00:40',3:'01:40',5:'02:40',10:'02:40',15:'07:40',20:'12:40',30:'22:40',45:'37:40',60:'52:40',120:'52:40',180:'02:52:40',240:'02:52:40',360:'02:52:40',480:'06:52:40',720:'02:52:40',D:'14:52:40',W:'4d 14:52:40',M:'15d 14:52:40'};
 const offered=[...html.match(/<select class="?resolution-compact"? id="?resolution"?.*?<\/select>/s)[0].matchAll(/value="?(\w+)"?/g)].map(m=>m[1]);assert.deepEqual(offered.sort(),Object.keys(expected).sort(),'every offered timeframe is covered');
 for(const [resolution,text] of Object.entries(expected))assert.equal(left(at,resolution),text,resolution);});
test('a candle that trading stops inside ends at that stop',()=>{
 assert.equal(left('2026-12-16T21:30:00Z','60'),'28:00','daily stop 21:58 UTC in winter');
 assert.equal(left('2026-12-16T21:50:00Z','15'),'08:00');assert.equal(left('2026-12-16T21:57:15Z','1'),'00:45');
 assert.equal(left('2026-12-16T21:00:00Z','240'),'03:00:00','trading resumes at 23:00 inside this candle');
 assert.equal(left('2026-12-18T21:00:00Z','240'),'58:00','Friday close');assert.equal(left('2026-12-18T20:58:00Z','D'),'01:00:00');
 assert.equal(left('2026-07-17T20:00:00Z','60'),'58:00','one hour earlier in summer time');
 assert.equal(left('2026-10-30T12:00:00Z','M'),'08:58:00','the month ends on a Saturday, so its last trade is on Friday');});
test('no running countdown while the market is closed or silent',()=>{
 for(const at of ['2026-12-16T22:30:00Z','2026-12-18T22:00:00Z','2026-12-19T12:00:00Z','2026-12-20T22:59:59Z'])assert.equal(left(at,'D'),'Closed',at);
 assert.equal(left('2026-12-20T23:00:00Z','60'),'01:00:00','Sunday open');assert.equal(left('2026-12-16T09:00:00Z','60',{marketState:'closed'}),'Closed');
 assert.equal(left('2026-12-25T09:00:00Z','60',{age:3600000}),'','a holiday without quotes shows nothing');assert.equal(left('2026-12-16T09:00:00Z','60',{age:60000}),'01:00:00','a short reconnect keeps counting');
 assert.equal(candleCountdown('XAUUSD','60',null,Date.now()),'');assert.equal(candleCountdown('XAUUSD','60',{symbol:'EURUSD',time:Date.now(),behind:0},Date.now()),'');});
test('a new candle restarts the countdown and a slow computer clock is corrected',()=>{
 assert.equal(left('2026-12-16T09:59:59.200Z','60'),'00:01');assert.equal(left('2026-12-16T10:00:00Z','60'),'01:00:00');assert.equal(left('2026-12-16T09:59:50Z','60',{behind:5000}),'00:05');});
test('the trading week matches the archived provider candles',()=>{
 const open=['2026-12-16T21:57:00Z','2026-12-16T23:00:00Z','2026-12-11T21:57:00Z','2026-12-13T23:01:00Z','2026-12-04T21:56:00Z'],closed=['2026-12-16T21:58:00Z','2026-12-16T22:59:00Z','2026-12-11T21:58:00Z','2026-12-13T22:59:00Z'];
 for(const t of open)assert.equal(goldTrading(Date.parse(t)),true,t);for(const t of closed)assert.equal(goldTrading(Date.parse(t)),false,t);});
test('the small derived timeframes are built only from complete native candles',()=>{
 const core=vm.runInContext('globalThis.PSPBiquoteCore',ctx),base=Date.UTC(2026,11,16,9),row=(i,open=false)=>({provider:'biquote',symbol:'XAUUSD',instrument:'BIQUOTE:XAUUSD',providerSymbol:'XAUUSD',resolution:'1',priceBasis:'provider-ohlc',openTime:base+i*60000,closeTime:base+(i+1)*60000-1,open:100+i,high:102+i,low:99+i,close:101+i,isOpen:open,providerClosed:!open,volumeType:'tick',tickVolume:5,volume:5});
 const out=core.aggregateGoldNative([row(0),row(1),row(2),row(4),row(5),row(6,true)],'3',base+6*60000+30000);assert.equal(out.length,3);
 assert.deepEqual([out[0].open,out[0].high,out[0].low,out[0].close,out[0].partial,out[0].tickVolume],[100,104,99,103,false,15]);assert.equal(out[1].partial,true,'a missing minute is marked, not invented');assert.equal(out[2].isOpen,true);assert.equal(out[0].timeframe,'M3');
 assert.deepEqual(JSON.parse(JSON.stringify(core.derivedGoldResolutions)),{2:'1',3:'1',10:'5',20:'5',45:'15',120:'60',180:'60',360:'60',480:'60',720:'60',W:'D',M:'D'});});
