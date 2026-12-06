// Isolated spot-data candidate. No production registration, automatic connection or trading.
const pairs=Object.freeze({'BTC/USD':{rest:'XBTUSD',keys:['XXBTZUSD','XBTUSD']},'ETH/USD':{rest:'ETHUSD',keys:['XETHZUSD','ETHUSD']}});
const intervals=Object.freeze({'1':1,'5':5,'15':15,'30':30,'60':60,'240':240,'D':1440});
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const price=x=>finite(x)&&x>0;
function pair(symbol){if(!Object.hasOwn(pairs,symbol))throw Error('Unsupported Kraken spot pair');return pairs[symbol];}
function permission(authorize,symbol){pair(symbol);if(typeof authorize!=='function'||authorize({provider:'kraken',instrument:'KRAKEN:'+symbol,purpose:'private-chart-display'})!==true)throw Error('Kraken display permission not verified');}
export function decodeKrakenTicker(message,symbol,now=Date.now()){
 pair(symbol);
 if(message?.channel!=='ticker'||message.type!=='update'||!Array.isArray(message.data)||message.data.length>16)return [];
 return message.data.flatMap(r=>{
  if(r?.symbol!==symbol||!price(r.bid)||!price(r.ask)||r.ask<r.bid||typeof r.timestamp!=='string'||!r.timestamp.endsWith('Z'))return [];
  const time=Date.parse(r.timestamp);
  if(!Number.isSafeInteger(time)||time>now+1000||now-time>15000)return [];
  return [{provider:'kraken',instrument:'KRAKEN:'+symbol,providerSymbol:symbol,symbol,time,bid:r.bid,ask:r.ask,mid:r.bid+(r.ask-r.bid)/2,priceBasis:'midpoint-derived',sourceProvenance:'kraken-spot-bbo',marketState:'open',stale:false}];
 });
}
export function decodeKrakenOHLC(payload,symbol,resolution,now=Date.now()){
 const p=pair(symbol),minutes=intervals[resolution],width=minutes*60000;
 if(!Object.hasOwn(intervals,resolution)||!Array.isArray(payload?.error)||payload.error.length||!payload.result||typeof payload.result!=='object')throw Error('Invalid Kraken OHLC response');
 const keys=Object.keys(payload.result).filter(k=>k!=='last');
 if(keys.length!==1||!p.keys.includes(keys[0]))throw Error('Unexpected Kraken instrument');
 const rows=payload.result[keys[0]];
 if(!Array.isArray(rows)||rows.length<1||rows.length>720)throw Error('Invalid Kraken OHLC count');
 let previous=-Infinity;
 return rows.map((row,i)=>{
  if(!Array.isArray(row)||row.length!==8||!Number.isSafeInteger(row[0]))throw Error('Invalid Kraken OHLC row');
  const openTime=row[0]*1000,closeTime=openTime+width-1;
  const decimal=x=>typeof x==='string'&&/^\d+(?:\.\d+)?$/.test(x)?Number(x):NaN;
  const [open,high,low,close,volume]=[row[1],row[2],row[3],row[4],row[6]].map(decimal);
  if(!Number.isSafeInteger(openTime)||openTime<=0||openTime%width!==0||openTime<=previous||openTime>now||![open,high,low,close].every(price)||low>Math.min(open,close)||high<Math.max(open,close,low)||!finite(volume)||volume<0||!Number.isSafeInteger(row[7])||row[7]<0||i<rows.length-1&&closeTime>=now)throw Error('Invalid Kraken OHLC row');
  previous=openTime;
  // REST documents the last row as the current uncommitted interval.
  const isOpen=i===rows.length-1;
  return {provider:'kraken',instrument:'KRAKEN:'+symbol,providerSymbol:symbol,symbol,resolution,openTime,closeTime,open,high,low,close,volume,actualVolume:volume,volumeType:'actual',tickVolume:null,isOpen,completion:isOpen?'open':'closed',priceBasis:'provider-ohlc',source:'kraken-spot-trades',sourceProvenance:'kraken-spot-rest'};
 });
}
export function createKrakenSpotCandidate({authorize,fetcher=globalThis.fetch,clock=Date.now,makeSocket=url=>new WebSocket(url)}={}){
 let pending=false,blockedUntil=0,active=false;
 async function candles(symbol,resolution,count=500,signal){
  permission(authorize,symbol);if(!Object.hasOwn(intervals,resolution)||!Number.isInteger(count)||count<1||count>720)throw Error('Invalid Kraken history request');
  if(signal?.aborted||pending||clock()<blockedUntil)throw Error('Kraken history unavailable or cooling down');
  pending=true;try{
   const deadline=AbortSignal.timeout(10000),combined=signal?AbortSignal.any([signal,deadline]):deadline;
   const url='https://api.kraken.com/0/public/OHLC?'+new URLSearchParams({pair:pair(symbol).rest,interval:String(intervals[resolution])});
   const res=await fetcher(url,{signal:combined,credentials:'omit',cache:'no-store',redirect:'error'});
   if(!res.ok){if(res.status===429||res.status===503)blockedUntil=clock()+60000;throw Error('Kraken history HTTP '+res.status);}
   const payload=await res.json();if(combined.aborted)throw Error('Cancelled');
   if(payload?.error?.some?.(e=>typeof e==='string'&&/rate limit|throttled/i.test(e)))blockedUntil=clock()+60000;
   permission(authorize,symbol);return decodeKrakenOHLC(payload,symbol,resolution,clock()).slice(-count);
  }finally{pending=false;}
 }
 function subscribe(symbol,{onTick,signal,onStatus=()=>{}}={}){
  permission(authorize,symbol);if(active||signal?.aborted||typeof onTick!=='function')throw Error('Invalid Kraken subscription');
  const ws=makeSocket('wss://ws.kraken.com/v2');active=true;let stopped=false,ack=false,last=-Infinity;
  let timeout;
  function stop(){if(stopped)return;stopped=true;active=false;clearTimeout(timeout);signal?.removeEventListener('abort',stop);ws.removeEventListener('open',opened);ws.removeEventListener('message',message);ws.removeEventListener('error',failed);ws.removeEventListener('close',closed);try{ws.close();}catch{}}
  function failed(){stop();onStatus('error');}
  function closed(){stop();onStatus('disconnected');}
  function opened(){try{permission(authorize,symbol);ws.send(JSON.stringify({method:'subscribe',params:{channel:'ticker',symbol:[symbol],event_trigger:'bbo',snapshot:false},req_id:1}));}catch{failed();}}
  function message(e){if(stopped||typeof e.data!=='string'||e.data.length>65536)return;try{
   permission(authorize,symbol);const msg=JSON.parse(e.data);
   if(msg.method==='subscribe'&&msg.req_id===1){if(msg.success!==true||msg.result?.channel!=='ticker'||msg.result.symbol!==symbol){failed();return;}ack=true;clearTimeout(timeout);onStatus('subscribed');return;}
   if(!ack)return;for(const tick of decodeKrakenTicker(msg,symbol,clock())){if(tick.time<last)continue;last=tick.time;onTick(tick);}
  }catch{failed();}}
  ws.addEventListener('open',opened);ws.addEventListener('message',message);ws.addEventListener('error',failed);ws.addEventListener('close',closed);signal?.addEventListener('abort',stop,{once:true});
  timeout=setTimeout(failed,10000);timeout.unref?.();if(signal?.aborted)stop();return stop;
 }
 return Object.freeze({candles,subscribe});
}
