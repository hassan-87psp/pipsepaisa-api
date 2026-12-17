// Server-side candles for protected indicators: the same public provider and the same rules as the chart page
// (tests/protected-indicators.test.mjs compares both). Only public market data is handled or cached here.
const INTERVAL={'1':'1m','5':'5m','15':'15m','30':'30m','60':'1h','240':'4h',D:'1d'},WIDTH={'1':6e4,'5':3e5,'15':9e5,'30':18e5,'60':36e5,'240':144e5,D:864e5};
const DERIVED={'2':'1','3':'1','10':'5','20':'5','45':'15','120':'60','180':'60','360':'60','480':'60','720':'60',W:'D',M:'D'};
export const SECONDS={'1':60,'2':120,'3':180,'5':300,'10':600,'20':1200,'45':2700,'15':900,'30':1800,'60':3600,'120':7200,'180':10800,'240':14400,'360':21600,'480':28800,'720':43200,D:86400,W:604800,M:2628003};
const start=(t,r)=>{if(r==='W'){const d=new Date(t);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate())-(d.getUTCDay()+6)%7*864e5;}if(r==='M'){const d=new Date(t);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1);}const w=SECONDS[r]*1000;return Math.floor(t/w)*w;};
const end=(t,r)=>{if(r==='M'){const d=new Date(t);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1);}return t+SECONDS[r]*1000;};
export function createProtectedCandles({fetcher=fetch,clock=Date.now}={}){
 let blockedUntil=0;
 async function native(symbol,res,count,signal,range){
  const interval=INTERVAL[res];if(!interval||!/^[A-Z0-9._-]{1,32}$/.test(symbol)||!Number.isInteger(count)||count<1||count>1000)throw Error('Unsupported candle request');
  if(clock()<blockedUntil)throw Error('Provider REST cooldown');
  const q=new URLSearchParams({interval,limit:String(count)});if(range){q.set('to',new Date(range.before-1).toISOString());q.set('from',new Date(Math.max(0,range.before-WIDTH[res]*(range.span??1))).toISOString());}
  const r=await fetcher('https://biquote.io/api/'+encodeURIComponent(symbol)+'/ohlc?'+q,{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000),credentials:'omit',cache:'no-store',redirect:'error'});
  if(!r.ok){if(r.status===429||r.status===503)blockedUntil=clock()+(r.status===429?60000:10000);throw Error('Provider request failed '+r.status);}
  const data=await r.json();if(data.symbol!==symbol||data.interval!==interval||!Array.isArray(data.bars)||data.bars.length>1000)throw Error('Unexpected history response');
  if(range&&!data.bars.length)return [];
  const unique=new Map(),now=clock();let rejected=0;
  for(const b of data.bars){const openTime=typeof b.openTime==='string'?Date.parse(b.openTime):NaN,{open,high,low,close}=b,volume=b.tickVolume??b.volume;
   if(!Number.isSafeInteger(openTime)||openTime>now+10000||![open,high,low,close,volume].every(Number.isFinite)||low<=0||low>Math.min(open,close,high)||high<Math.max(open,close,low)||volume<0){rejected++;continue;}
   const row={openTime,closeTime:openTime+WIDTH[res]-1,open,high,low,close,volume,isOpen:b.isOpen===true,tickVolume:b.tickVolume??null,source:typeof b.source==='string'?b.source:null,provider:'biquote',instrument:'BIQUOTE:'+symbol,symbol,resolution:res,priceBasis:'provider-ohlc',partial:false},prior=unique.get(openTime);
   if(!prior||prior.isOpen&&!row.isOpen||prior.isOpen===row.isOpen&&row.volume>=prior.volume)unique.set(openTime,row);}
  if(!unique.size||rejected>Math.max(2,data.bars.length*.05))throw Error('Invalid provider OHLC response');
  const rows=[...unique.values()].sort((a,b)=>a.openTime-b.openTime);if(range&&rows.some(r=>r.openTime>=range.before))throw Error('Provider ignored history boundary');return rows;
 }
 function aggregate(rows,res){
  const base=DERIVED[res],now=clock(),groups=new Map();
  for(const r of rows){const at=start(r.openTime,res);let g=groups.get(at);if(!g)groups.set(at,g={rows:[],source:r.source});if(g.source!==r.source){g.conflict=true;continue;}g.rows.push(r);}
  const out=[];for(const [at,g] of groups){if(g.conflict||!g.rows.length)continue;const stop=end(at,res),isOpen=stop>now,width=base==='D'?0:WIDTH[base],full=width>0&&g.rows.length===(stop-at)/width&&g.rows.every(r=>!r.isOpen),complete=!isOpen&&full,ticks=complete&&g.rows.every(r=>Number.isSafeInteger(r.tickVolume))?g.rows.reduce((n,r)=>n+r.tickVolume,0):null;
   out.push({...g.rows[0],openTime:at,closeTime:stop-1,resolution:res,high:Math.max(...g.rows.map(r=>r.high)),low:Math.min(...g.rows.map(r=>r.low)),close:g.rows.at(-1).close,volume:ticks,tickVolume:ticks,isOpen,partial:!complete});}
  return out;
 }
 return {supports:res=>Object.hasOwn(SECONDS,res),async candles(symbol,res,count,signal,range){if(Object.hasOwn(INTERVAL,res))return native(symbol,res,count,signal,range);if(!Object.hasOwn(DERIVED,res))throw Error('Unsupported timeframe');return aggregate(await native(symbol,DERIVED[res],Math.min(1000,Math.max(count,60)),signal,range),res).slice(-count);}};
}
