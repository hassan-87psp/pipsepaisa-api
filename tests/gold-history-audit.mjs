// Read-only, bounded real-provider diagnostic. Never stores candle payloads.
import {mkdir,writeFile} from 'node:fs/promises';
const intervals=['1m','5m','15m','30m','1h','4h','1d'],results=[];
const widths={'1m':60,'5m':300,'15m':900,'30m':1800,'1h':3600,'4h':14400,'1d':86400};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function request(interval,params){
 const url=new URL('https://biquote.io/api/XAUUSD/ohlc');
 url.search=new URLSearchParams({interval,limit:'1000',...params});
 const r=await fetch(url,{signal:AbortSignal.timeout(15000),redirect:'error',cache:'no-store'});
 if(r.status===429||r.status===503)throw Error('Provider cooldown '+r.status);
 if(!r.ok)return {status:r.status};
 const data=await r.json();
 if(data.symbol!=='XAUUSD'||data.interval!==interval||!Array.isArray(data.bars)||data.bars.length>1001)throw Error('Unexpected provider identity or response size');
 const closed=new Map();let openIgnored=0,invalid=0,duplicate=0,spacingBreaks=0,last=null,direction=0;
 const sources=new Set();
 for(const b of data.bars){
  if(b?.isOpen===true){openIgnored++;continue;}
  const time=Date.parse(b?.openTime),ohlc=[b?.open,b?.high,b?.low,b?.close];
  if(b?.isOpen!==false||!Number.isSafeInteger(time)||time%1000!==0||time%(widths[interval]*1000)!==0||
   !ohlc.every(x=>typeof x==='number'&&Number.isFinite(x)&&x>0)||
   b.low>Math.min(b.open,b.close)||b.high<Math.max(b.open,b.close,b.low)||
   b.tickVolume!=null&&(!Number.isSafeInteger(b.tickVolume)||b.tickVolume<0)){
   invalid++;continue;
  }
  const value=JSON.stringify([b.open,b.high,b.low,b.close,b.source??null,b.tickVolume??null]);
  if(closed.has(time)){duplicate++;if(closed.get(time)!==value)throw Error('Conflicting duplicate candle');}
  closed.set(time,value);sources.add(b.source??'not-reported');
  if(last!==null&&time!==last){const nextDirection=Math.sign(time-last);if(direction&&nextDirection!==direction)throw Error('Provider candles not chronological');direction=nextDirection;}last=time;
 }
 const times=[...closed.keys()].sort((a,b)=>a-b);
 for(let i=1;i<times.length;i++)if(times[i]-times[i-1]>widths[interval]*1000)spacingBreaks++;
 return {status:r.status,closedCount:times.length,rawCount:data.bars.length,openIgnored,invalid,duplicates:duplicate,
  firstClosed:times.length?new Date(times[0]).toISOString():null,lastClosed:times.length?new Date(times.at(-1)).toISOString():null,
  responseOrder:direction<0?'newest-first':'oldest-first',spacingBreaks,spacingNote:'Unclassified until a provider-specific session calendar is verified',upstreamSources:[...sources]};
}
for(const interval of intervals){
 try{
  const latest=await request(interval,{});await sleep(500);
  let earlier=null;
  if(latest.firstClosed){
   const to=new Date(Date.parse(latest.firstClosed)-1000).toISOString();
   const from=new Date(Date.parse(latest.firstClosed)-widths[interval]*1000*1000).toISOString();
   earlier=await request(interval,{from,to});
  }
  results.push({provider:'biquote',symbol:'XAUUSD',interval,latest,earlier});
  console.log('GOLD_HISTORY '+JSON.stringify(results.at(-1)));
  await sleep(500);
 }catch(e){results.push({interval,error:e.message});console.log('GOLD_HISTORY '+JSON.stringify(results.at(-1)));if(/cooldown/.test(e.message))break;}
}
await mkdir('premium-evidence',{recursive:true});
await writeFile('premium-evidence/gold-history-audit.json',JSON.stringify({observedAt:new Date().toISOString(),results},null,2));
if(results.some(r=>r.error||r.latest?.invalid||r.latest?.duplicates))process.exitCode=1;
