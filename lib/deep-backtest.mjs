// Internal trusted strategy execution. No untrusted Pine/JS execution or order routing.
export async function runHistoricalBacktest({pages,decide,series,intervalMs,initialCapital=10000,feeBps=0,slippageBps=0,maxBars=5000000,signal}={}){
 if(!pages?.[Symbol.asyncIterator]&&!pages?.[Symbol.iterator]||typeof decide!=='function'||typeof series!=='string'||!series||series.length>128||!Number.isSafeInteger(intervalMs)||intervalMs<60000||!Number.isFinite(initialCapital)||initialCapital<=0||![feeBps,slippageBps].every(v=>Number.isFinite(v)&&v>=0&&v<=1000)||!Number.isSafeInteger(maxBars)||maxBars<1||maxBars>5000000)throw Error('Invalid backtest configuration');
 let cash=initialCapital,units=0,peak=initialCapital,drawdown=0,lastTime=null,lastClose=null,pending=null,entryCost=0,trades=0,wins=0,count=0,gaps=0,fees=0,firstTime=null;
 const fee=feeBps/10000,slip=slippageBps/10000;
 const mark=price=>{const equity=cash+units*price;if(!Number.isFinite(equity))throw Error('Invalid equity');peak=Math.max(peak,equity);drawdown=Math.max(drawdown,(peak-equity)/peak);return equity;};
 for await(const page of pages){
  if(signal?.aborted)throw Error('Cancelled');
  if(!Array.isArray(page)||!page.length||page.length>1000)throw Error('Invalid backtest page');
  for(const row of page){
   if(signal?.aborted)throw Error('Cancelled');
   if(count>=maxBars)throw Error('Backtest candle limit exceeded');
   if(!row||row.series!==series||row.isOpen!==false||row.partial===true||!Number.isSafeInteger(row.openTime)||row.openTime<=0||row.openTime%intervalMs!==0||lastTime!==null&&row.openTime<=lastTime||![row.open,row.high,row.low,row.close].every(v=>Number.isFinite(v)&&v>0)||row.high<Math.max(row.open,row.close,row.low)||row.low>Math.min(row.open,row.close))throw Error('Invalid or incompatible historical candle');
   if(lastTime!==null&&row.openTime-lastTime!==intervalMs){gaps++;pending=null;} // Never fill a pending order across missing windows.
   if(pending==='enter'&&!units){const px=row.open*(1+slip);entryCost=cash;const notional=cash/(1+fee);units=notional/px;fees+=notional*fee;cash=0;}
   else if(pending==='exit'&&units){const notional=units*row.open*(1-slip);fees+=notional*fee;cash=notional*(1-fee);units=0;trades++;if(cash>entryCost)wins++;}
   pending=null;firstTime??=row.openTime;lastTime=row.openTime;lastClose=row.close;count++;
   const equity=mark(row.close);
   const action=decide(Object.freeze({openTime:row.openTime,open:row.open,high:row.high,low:row.low,close:row.close}),Object.freeze({count,inPosition:units>0,equity}));
   if(!['hold','enter','exit'].includes(action))throw Error('Invalid strategy decision');pending=action;
  }
 }
 if(!count)throw Error('No historical candles');
 const endingEquity=mark(lastClose);
 return Object.freeze({series,intervalMs,count,firstTime,lastTime,gaps,initialCapital,endingEquity,netReturn:endingEquity/initialCapital-1,maxCloseDrawdown:drawdown,closedTrades:trades,wins,fees,openPosition:units>0,unfilledFinalSignal:pending!=='hold',execution:'next-observed-open-no-gap-fill',syntheticExecution:true,observedContinuous:gaps===0,continuityGuaranteed:false});
}
