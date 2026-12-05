// PipSePaisa Economic Calendar — free, attributed data + official BLS release acceleration.
// Stable JSON array for existing website UI. Never manufacture forecasts or results.
// Finance Calendar: free commercial use with visible attribution https://www.financecalendar.com
// BLS: official US CPI, PPI and employment reports, queried only near scheduled releases.
const FC_BASE='https://www.financecalendar.com/wp-json/fc/v1/calendar';
const BLS={
 cpi:'https://www.bls.gov/news.release/cpi.nr0.htm',
 ppi:'https://www.bls.gov/news.release/ppi.nr0.htm',
 jobs:'https://www.bls.gov/news.release/empsit.nr0.htm'
};
const CURRENCY={US:'USD',GB:'GBP',UK:'GBP',EU:'EUR',DE:'EUR',FR:'EUR',IT:'EUR',JP:'JPY',CA:'CAD',AU:'AUD',CN:'CNY',CH:'CHF',NZ:'NZD',NO:'NOK',SE:'SEK',IN:'INR',HK:'HKD'};
const DAY=86400000;
let scheduleCache={at:0,verifiedAt:0,rows:[],error:null};
let schedulePending=null;
let blsCache=new Map();
let blsDeniedUntil=new Map();
function nonempty(v,max=80){return v===null||v===undefined?'':String(v).trim().slice(0,max);}
function isoDate(d){return new Date(d).toISOString().slice(0,10);}
function releaseInstant(row){
  const explicit=row.release_at_utc||row.time_utc;
  if(typeof explicit==='string' && /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(explicit)){
    const ms=Date.parse(explicit);if(Number.isFinite(ms))return ms;
  }
  return NaN; // No fabricated midnight for date-only or uncertain releases.
}
// Show the provider's units as reported; never confuse m/m with y/y.
function formatRecordedValue(value,unit){
 const raw=nonempty(value,80);
 if(!raw)return '';
 const u=nonempty(unit,25).toLowerCase();
 if(u==='jobs' && /^[-+]?\d+(?:\.\d+)?$/.test(raw)){
  const n=Number(raw)/1000;
  return Number.isInteger(n)?n+'K':(Math.round(n*10)/10)+'K';
 }
 if(u.startsWith('%') && /^[-+]?\d+(?:\.\d+)?$/.test(raw))return raw+'%';
 return raw;
}
function normalize(row,now=Date.now()){
  if(!row||typeof row!=='object'||row.status==='cancelled')return null;
  const timestamp=releaseInstant(row);
  if(!Number.isFinite(timestamp))return null;
  const title=nonempty(row.title||row.name,180);
  const country=nonempty(row.country||row.country_code,8).toUpperCase();
  const currency=CURRENCY[country]||(/^([A-Z]{3})$/.test(country)?country:'');
  if(!title||!currency)return null;
  const impact=String(row.impact||'').toLowerCase();
  const unit=nonempty(row.unit,30);
  const actual=timestamp<=now?formatRecordedValue(row.actual,unit):''; // Never display provider Actual before scheduled release.
  return {date:new Date(timestamp).toISOString(),title,country:currency,
    impact:impact==='high'?'High':impact==='medium'?'Medium':'Low',
    forecast:formatRecordedValue(row.consensus??row.forecast,unit),
    previous:formatRecordedValue(row.prior??row.previous,unit),
    actual,unit,source:'Finance Calendar',sourceUrl:nonempty(row.source_url||row.url,500),
    status:actual?'released':(timestamp>now&&row.status==='released'?'confirmed':nonempty(row.status,30)),actualSource:actual?'Finance Calendar':null,
    seriesCode:nonempty(row.series_code,90),eventId:nonempty(row.id,140),
    releaseStage:nonempty(row.release_stage,40),period:nonempty(row.period,60),
    timeRole:nonempty(row.time_role,40),lastVerifiedAt:nonempty(row.last_verified_at,60)};
}
// Recurring automatic labels + confirmed accompanying metrics. No fixed dates.
// Rules are conditional on known source series and confirmed release timestamp.
function utcDay(iso){return iso.slice(0,10).replace(/-/g,'');}
function isRate(e){return e.country==='USD'&&(e.seriesCode==='fomc'||
 /^FOMC Rate Decision\b|^Federal Funds Rate\b/i.test(e.title))&&
 !/\b(minutes|conference|speech|statement)\b/i.test(e.title);}
function clearUnverifiedMetricValues(e){
 // A broad report package is not an individual m/m, y/y or core series.
 // Keep the release/time but wait for a source that names the precise metric.
 e.forecast=''; e.previous=''; e.actual=''; e.actualSource=null;
 delete e.forecastSource; delete e.previousSource;
}
function nameEvent(row){
 const e={...row};
 if(isRate(e)){e.sourceTitle=e.title;e.title='Federal Funds Rate';}
 else if(e.country==='USD'&&(e.seriesCode==='us-pce'||/US Personal Income and Outlays \(PCE\)/i.test(e.title))){
   e.sourceTitle=e.title;e.title='Core PCE Price Index m/m';
   // Monthly BEA package figures must never masquerade as core PCE actuals.
   if(!/^Core PCE Price Index m\/m$/i.test(row.title))clearUnverifiedMetricValues(e);
   e.metricLabel='Core PCE excluding food and energy, monthly';
 }
 else if(e.country==='USD'&&(e.seriesCode==='us-nfp'||/US Employment Situation \(Non-Farm Payrolls\)/i.test(e.title))){
   e.sourceTitle=e.title;e.title='Non-Farm Employment Change';
   if(!/^Non-Farm Employment Change$/i.test(row.title)&&
     !/^(jobs|thousand jobs)$/i.test(row.unit||''))clearUnverifiedMetricValues(e);
 }
 else if(e.country==='USD'&&(e.seriesCode==='us-cpi'||/US CPI Report/i.test(e.title))){
   e.sourceTitle=e.title;
   // CPI y/y reported in a calendar row is NOT the CPI m/m figure.
   const annual=/(?:%\s*y\/y|year.over.year|annual)/i.test(e.unit||'');
   e.title=annual?'CPI y/y':'CPI m/m';
   if(!annual&&!/^CPI m\/m$/i.test(row.title))clearUnverifiedMetricValues(e);
 }
 else if(e.country==='USD'&&(e.seriesCode==='us-gdp'||/US Gross Domestic Product/i.test(e.title))){
   e.sourceTitle=e.title;
   const stage=String(e.releaseStage||'').toLowerCase();
   // Never call GDP 'Advance' unless stage is explicitly provided.
   e.title=stage==='advance'?'Advance GDP q/q':stage==='second'?'Prelim GDP q/q':
    stage==='third'?'Final GDP q/q':'GDP q/q';
   if(!/\bGDP q\/q$/i.test(row.title))clearUnverifiedMetricValues(e);
 }
 return e;
}
function appendMetric(rows,parent,title,id,date=parent.date){
 if(rows.some(e=>e.country===parent.country&&e.date===date&&e.title.toLowerCase()===title.toLowerCase()))
  return;
 rows.push({date,title,eventId:id,country:parent.country,impact:'High',
  forecast:'',previous:'',actual:'',source:parent.source,sourceUrl:parent.sourceUrl,
  status:'confirmed',actualSource:null,derivedMetric:true});
}
function addRecurringCompanions(rows){
 const merged=rows.map(nameEvent);
 for(const e of merged.slice()){
  if(e.status!=='confirmed'&&e.status!=='released')continue;
  const day=utcDay(e.date);
  if(isRate(e)){
   const et=new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(e.date));
   if(et==='14:00'&&(e.seriesCode==='fomc'||/^https:\/\/www\.federalreserve\.gov\//.test(e.sourceUrl||''))){
    appendMetric(merged,e,'FOMC Statement','us-fomc-statement-'+day);
    appendMetric(merged,e,'FOMC Press Conference','us-fomc-presser-'+day,
      new Date(Date.parse(e.date)+30*60000).toISOString());
   }
  }
  if(e.country==='USD'&&e.seriesCode==='us-nfp'&&
    /^https:\/\/www\.bls\.gov\//.test(e.sourceUrl||'')){
   appendMetric(merged,e,'Unemployment Rate','us-unemployment-'+day);
  }
  if(e.country==='USD'&&e.seriesCode==='us-cpi'&&
    /^https:\/\/www\.bls\.gov\//.test(e.sourceUrl||'')){
   appendMetric(merged,e,'CPI m/m','us-cpi-mm-'+day);
   appendMetric(merged,e,'Core CPI m/m','us-core-cpi-mm-'+day);
   appendMetric(merged,e,'CPI y/y','us-cpi-yy-'+day);
  }
 }
 return sortUnique(merged);
}
function addVerifiedFedEvents(rows){return addRecurringCompanions(rows);}
// Trading-calendar names identify SPECIFIC metrics, not the broad release package.
// Match the official Oct 2026 Fed/BEA times; never infer a Core PCE reading
// from an unqualified headline PCE result.
// These mappings only distinguish specific metrics in official release packages.
// Forecasts and previous values must come from a published source, never this table.
const TRADING_OCT_2026=[
 {time:"2026-10-28T18:00:00.000Z",test:/\b(?:fomc|fed)\b.*rate decision|federal funds rate/i,
  name:"Federal Funds Rate",id:"us-fed-rate-20261028"},
 {time:"2026-10-29T12:30:00.000Z",test:/\bus gross domestic product october 2026\b|^advance gdp q\/q$/i,
  name:"Advance GDP q/q",id:"us-gdp-advance-2026q3"},
 {time:"2026-10-29T12:30:00.000Z",test:/\bus personal income and outlays \(pce\) october 2026\b|^core pce price index m\/m$/i,
  name:"Core PCE Price Index m/m",id:"us-core-pce-mm-2026sep",
  beaMetric:true}
];
function alignTradingCalendarNames(event){
 if(event.country!=="USD")return event;
 const match=TRADING_OCT_2026.find(x=>x.time===event.date&&x.test.test(event.sourceTitle||event.title));
 if(!match)return event;
 const result={...event,title:match.name,eventId:match.id,
  sourceTitle:event.sourceTitle||event.title,
  // Explicitly record what is mapped: a BEA package contains many series.
  metricLabel:match.beaMetric?"Core PCE ex-food-and-energy m/m":match.name};
 if(match.beaMetric){
  // A package-level PCE actual cannot be displayed as Core PCE.
  // Generic release-package consensus and results cannot be assigned to core PCE.
  if(!/^core pce price index m\/m$/i.test(event.sourceTitle||event.title))clearUnverifiedMetricValues(result);
  result.sourceUrl="https://www.bea.gov/data/personal-consumption-expenditures-price-index-excluding-food-and-energy";
 }else if(match.name==="Advance GDP q/q"){
  result.sourceUrl="https://www.bea.gov/news/schedule/full";
 }
 return result;
}
function sortUnique(rows){
 const seen=new Set();return rows.filter(r=>{
  if(!r)return false;const key=r.date+'|'+r.country+'|'+r.title.toLowerCase();
  if(seen.has(key))return false;seen.add(key);return true;
 }).sort((a,b)=>a.date.localeCompare(b.date));
}
async function timedFetch(url,timeout=9000){
 const c=new AbortController(),tid=setTimeout(()=>c.abort(),timeout);
 try{return await fetch(url,{headers:{Accept:'application/json, text/html;q=0.9',
   'User-Agent':'PipSePaisa-EconomicCalendar/2.0 (+https://pipsepaisa.com)'},signal:c.signal});}
 finally{clearTimeout(tid);}
}
async function getSchedule(){
 const now=Date.now();
 if(scheduleCache.rows.length && now-scheduleCache.at<180000)return scheduleCache;
 if(schedulePending)return schedulePending;
 schedulePending=(async()=>{
  try{
   // Query future dates independently so historical pagination cannot crowd
   // out upcoming releases. Preserve valid data from either window on failure.
   const ranges=[[isoDate(now-30*DAY),isoDate(now-DAY)],[isoDate(now),isoDate(now+21*DAY)]];
   const batches=await Promise.allSettled(ranges.map(async ([from,to])=>{
    const events=[];
    for(let offset=0;offset<1500;offset+=500){
     const params=new URLSearchParams({from,to,limit:'500',offset:String(offset)});
     const response=await timedFetch(FC_BASE+'?'+params,offset===0?6500:2500);
     if(!response.ok)throw new Error('Finance Calendar HTTP '+response.status);
     const obj=await response.json();
     if(!obj||!Array.isArray(obj.events))throw new Error('Invalid calendar payload');
     events.push(...obj.events);
     const total=Number(obj.total);
     if((Number.isFinite(total)&&total>0&&events.length>=total)||obj.events.length<500)break;
    }
    return events;
   }));
   const events=batches.flatMap(b=>b.status==='fulfilled'?b.value:[]);
   const retained=batches.some(b=>b.status==='rejected')?scheduleCache.rows.filter(e=>Date.parse(e.date)>=now-30*DAY&&Date.parse(e.date)<=now+21*DAY):[];
   const normalized=sortUnique([...events.map(normalize),...retained]);
   if(!normalized.length)throw new Error('No timestamped events in feed');
   scheduleCache={at:Date.now(),verifiedAt:Date.now(),rows:normalized,error:null};
  }catch(e){
   scheduleCache={...scheduleCache,at:Date.now(),error:String(e.message||e).slice(0,140)};
  }
  return scheduleCache;
 })().finally(()=>{schedulePending=null;});
 return schedulePending;
}
function reportKind(title){
 if(/\b(?:core\s+)?cpi\b|consumer price index/i.test(title))return 'cpi';
 if(/\b(?:core\s+)?ppi\b|producer price index/i.test(title))return 'ppi';
 if(/\b(?:nfp|non.?farm|unemployment rate|employment situation|employment change)\b/i.test(title))return 'jobs';
 return '';
}
function etDate(ms){
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',
   year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(ms));
 const pick=t=>parts.find(p=>p.type===t)?.value||'';
 return pick('year')+'-'+pick('month')+'-'+pick('day');
}
function reportDate(txt){
 const start=txt.toLowerCase().indexOf('embargoed until');
 if(start<0)return '';
 const snip=txt.slice(start,start+650);
 const m=snip.match(/\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+20\d{2}\b/i);
 const ms=m?Date.parse(m[0]):NaN;
 return Number.isFinite(ms)?new Date(ms).toISOString().slice(0,10):'';
}
function signed(verb,number){
 if(/unchanged|flat|no change/i.test(verb))return '0.0%';
 const neg=/decreas|declin|fell|fall|dropp|down|lower|slipp/i.test(verb);
 return (neg?'-':'')+Number(number).toFixed(1)+'%';
}
function percent(text,pattern){
 const m=text.match(pattern);
 if(!m)return '';
 return signed(m[1],m[2]||'0');
}
function officialActual(title,kind,body){
 const t=title.toLowerCase();
 // Generic publisher titles often omit the metric's m/m versus y/y dimension.
 // Return both explicitly labelled rather than assigning the wrong Actual.
 if((kind==='cpi'||kind==='ppi')&&!/m\/m|y\/y|month.over.month|year.over.year|12.month|annual/.test(t)&&!/(?:core|ex.?food)/.test(t)){
  const mom=officialActual(title+' m/m',kind,body);
  const yoy=officialActual(title+' y/y',kind,body);
  return [mom&&'m/m '+mom,yoy&&'y/y '+yoy].filter(Boolean).join(' · ');
 }
 if(kind==='cpi'){
  if(/\bcore\b/.test(t)){
   if(/y\/y|year.over.year|annual|12.month/.test(t))
    return percent(body,/all items less food and energy index (rose|increased|decreased|fell)\s+(\d+(?:\.\d+)?)\s+percent over the year/i);
   return percent(body,/index for all items less food and energy (rose|increased|decreased|fell|was unchanged)\s*(?:by\s+)?(\d+(?:\.\d+)?)?\s*percent?/i);
  }
  if(/y\/y|year.over.year|annual|12.month/.test(t))
   return percent(body,/all items index (rose|increased|decreased|fell)\s+(\d+(?:\.\d+)?)\s+percent (?:before seasonal adjustment|for the 12 months|over the year)/i);
  return percent(body,/Consumer Price Index for All Urban Consumers\s*\(CPI-U\)\s*(rose|increased|decreased|fell|was unchanged)\s*(?:by\s+)?(\d+(?:\.\d+)?)?\s*percent/i);
 }
 if(kind==='ppi'){
  if(/\bcore\b/.test(t))return ''; // Core PPI has several definitions; fail closed.
  if(/y\/y|year.over.year|annual|12.month/.test(t))
   return percent(body,/index for final demand (rose|increased|decreased|fell|climbed)\s+(\d+(?:\.\d+)?)\s+percent for the 12 months/i);
  return percent(body,/Producer Price Index for final demand (rose|increased|decreased|fell|moved up|moved down|was unchanged)\s*(?:by\s+)?(\d+(?:\.\d+)?)?\s*percent/i);
 }
 if(kind==='jobs'){
  if(/unemployment rate/i.test(t)){
   const m=body.match(/unemployment rate\s*(?:was\s+unchanged\s+)?(?:was\s+|at\s+)?(\d+(?:\.\d+)?)\s+percent/i)
    ||body.match(/unemployment rate\s*\((\d+(?:\.\d+)?)\s+percent\)/i);
   return m?Number(m[1]).toFixed(1)+'%':'';
  }
  if(/non.?farm|nfp|employment change/i.test(t)){
   const m=body.match(/Total nonfarm payroll employment (?:rose|increased|fell|decreased)\s+by\s+(-?\d[\d,]*)\b/i)
    ||body.match(/nonfarm payroll employment\s*\(([+-]?\d[\d,]*)\)/i);
   return m?String(Math.round(Number(m[1].replace(/,/g,''))/1000))+'K':'';
  }
 }
 return '';
}
async function getBls(kind,rapid=false){
 const cached=blsCache.get(kind),now=Date.now();
 // BLS restricts automated fetching; respect 403/429 instead of retrying
 // every 15 seconds. Calendar provider remains the verified fallback.
 if((blsDeniedUntil.get(kind)||0)>now)return cached||{at:now,date:'',text:''};
 if(cached&&now-cached.at<(rapid?15000:300000))return cached;
 try{
  const response=await timedFetch(BLS[kind]+'?psp_check='+Math.floor(now/15000),6500);
  if(response.status===403||response.status===429)
    blsDeniedUntil.set(kind,now+3600000);
  if(!response.ok)throw new Error('BLS HTTP '+response.status);
  let txt=await response.text();
  if(txt.length>1000000)throw new Error('Oversize BLS response');
  txt=txt.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ')
    .replace(/<[^>]*>/g,' ').replace(/&nbsp;|&#160;/gi,' ')
    .replace(/&amp;/gi,'&').replace(/\s+/g,' ');
  const value={at:Date.now(),date:reportDate(txt),text:txt.slice(0,45000)};
  blsCache.set(kind,value);return value;
 }catch(_){
  const fallback=cached||{at:now,date:'',text:''};
  blsCache.set(kind,{...fallback,at:now});return fallback;
 }
}
async function officialOverlay(events,now){
 const relevant=events.filter(e=>{
  const k=reportKind(e.title),t=Date.parse(e.date);
  // BLS publishes a dated report, which may be the last release in our 30-day
  // archive. The exact release date is checked below before assigning Actual.
  // Enrich only genuinely missing values, never overwrite provider figures.
  return e.country==='USD'&&k&&!e.actual&&t>=now-30*DAY&&t<=now+10*60000;
 });
 if(!relevant.length)return false;
 const types=[...new Set(relevant.map(e=>reportKind(e.title)))];
 const rapid=events.some(e=>e.country==='USD'&&types.includes(reportKind(e.title))&&
   Math.abs(Date.parse(e.date)-now)<90*60000);
 const lookups=await Promise.all(types.map(t=>getBls(t,rapid)));
 const byType=Object.fromEntries(types.map((t,i)=>[t,lookups[i]]));
 let enhanced=false;
 for(const e of relevant){
  if(e.actual)continue;
  const info=byType[reportKind(e.title)];
  if(!info||!info.date||info.date!==etDate(Date.parse(e.date)))continue;
  const actual=officialActual(e.title,reportKind(e.title),info.text);
  if(!actual)continue;
  e.actual=actual;e.actualSource='US Bureau of Labor Statistics';
  e.sourceUrl=BLS[reportKind(e.title)];enhanced=true;
 }
 return enhanced;
}

const FF_EXPORTS={
 thisweek:'https://nfs.faireconomy.media/ff_calendar_thisweek.json',
 nextweek:'https://nfs.faireconomy.media/ff_calendar_nextweek.json'
};
const FF_CREDIT='https://www.forexfactory.com/calendar';
const FF_CACHE_MS=60*60*1000; // Public weekly export is rate-limited.
const FF_RELEASE_CACHE_MS=5*60*1000; // Refresh current week during critical releases.
const ffWeekCache={
 thisweek:{at:0,verifiedAt:0,rows:[],status:'not-checked'},
 nextweek:{at:0,verifiedAt:0,rows:[],status:'not-checked'}
};
const ffWeekPending={thisweek:null,nextweek:null};
function ffWeekStart(now=Date.now(),weekOffset=0) {
 // Forex Factory calendar uses Sunday-Saturday, in America/New_York.
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'})
  .formatToParts(new Date(now));
 const field=t=>parts.find(p=>p.type===t).value;
 const midnight=Date.parse(field('year')+'-'+field('month')+'-'+field('day')+'T12:00:00Z');
 const weekday=new Date(midnight).getUTCDay();
 return new Date(midnight-weekday*DAY+weekOffset*7*DAY).toISOString().slice(0,10);
}
function ffRowInWeek(row,kind,now=Date.now()) {
 const d=Date.parse(row.date);
 if(!Number.isFinite(d))return false;
 return ffWeekStart(d)===ffWeekStart(now,kind==='nextweek'?1:0);
}
function normalizeFF(x,now=Date.now()){
 if(!x||typeof x!=='object')return null;
 const ts=Date.parse(x.date||''),country=nonempty(x.country,3).toUpperCase(),title=nonempty(x.title,180);
 if(!Number.isFinite(ts)||!title||!/^[A-Z]{3}$/.test(country))return null;
 const impact=String(x.impact||'').toLowerCase();
 const rawActual=nonempty(x.actual);
 const actual=ts<=now && rawActual && !/^(?:-|--|—|n\/a|pending|tbd)$/i.test(rawActual)?rawActual:'';
 return {date:new Date(ts).toISOString(),country,title,impact:impact==='high'?'High':impact==='medium'?'Medium':impact==='holiday'?'Holiday':'Low',
  forecast:nonempty(x.forecast),previous:nonempty(x.previous),actual,
  source:'Forex Factory',sourceUrl:FF_CREDIT,forecastSource:FF_CREDIT,previousSource:FF_CREDIT,
  actualSource:actual?FF_CREDIT:null,
  status:actual?'released':'confirmed',eventId:'ff-'+country+'-'+ts+'-'+title.toLowerCase().replace(/[^a-z0-9]/g,'').slice(0,50)};
}
// Forex Factory's next-week JSON frequently returns 404, but a dated HTML
// calendar can be published. Only parse timestamped rows with a declared IANA
// calendar timezone. Never infer Tentative/All Day or fabricated result values.
function ffDatedWeekURL(now=Date.now(),offset=1){
 const [y,m,d]=ffWeekStart(now,offset).split('-').map(Number);
 const mon=new Date(Date.UTC(y,m-1,d)).toLocaleString('en-US',{month:'short',timeZone:'UTC'}).toLowerCase();
 return 'https://www.forexfactory.com/calendar?week='+mon+d+'.'+y;
}
function ffPlain(value){
 return String(value||'').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ')
  .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,' ')
  .replace(/<[^>]*>/g,' ').replace(/&nbsp;|&#160;/gi,' ')
  .replace(/&amp;/gi,'&').replace(/&lt;/gi,'<').replace(/&gt;/gi,'>')
  .replace(/&quot;/gi,'"').replace(/&#0?39;|&apos;/gi,"'")
  .replace(/\s+/g,' ').trim();
}
function ffHtmlCell(row,field){
 const re=new RegExp('<td\\b[^>]*class="[^"]*\\bcalendar__'+field+'\\b[^"]*"[^>]*>([\\s\\S]*?)<\\/td>','i');
 const m=row.match(re);
 return m?ffPlain(m[1]):'';
}
function ffCalendarDate(monthDay,weekStart){
 const md=String(monthDay||'').match(/\b([A-Z][a-z]{2})\s+(\d{1,2})\b/);
 if(!md)return '';
 const year=Number(weekStart.slice(0,4)),start=Date.parse(weekStart+'T12:00:00Z');
 const months={Jan:0,Feb:1,Mar:2,Apr:3,May:4,Jun:5,Jul:6,Aug:7,Sep:8,Oct:9,Nov:10,Dec:11};
 const month=months[md[1]];if(month===undefined)return '';
 const choices=[year-1,year,year+1].map(y=>Date.UTC(y,month,Number(md[2]),12));
 choices.sort((a,b)=>Math.abs(a-start)-Math.abs(b-start));
 if(Math.abs(choices[0]-start)>8*DAY)return '';
 return new Date(choices[0]).toISOString().slice(0,10);
}
function ffLocalToUTC(localDay,time,zone){
 const m=String(time||'').match(/^(1[0-2]|0?[1-9]):([0-5]\d)\s*(am|pm)$/i);
 if(!m||!localDay||!zone)return '';
 let hh=Number(m[1])%12+(m[3].toLowerCase()==='pm'?12:0);
 const [y,mo,d]=localDay.split('-').map(Number),mi=Number(m[2]);
 const target=Date.UTC(y,mo-1,d,hh,mi);
 const fmt=new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const localAt=ts=>{
  const parts=fmt.formatToParts(new Date(ts)),val=k=>Number(parts.find(p=>p.type===k)?.value);
  return Date.UTC(val('year'),val('month')-1,val('day'),val('hour'),val('minute'));
 };
 let utc=target;
 for(let i=0;i<3;i++)utc+=target-localAt(utc);
 if(localAt(utc)!==target)return ''; // DST gap/ambiguous time: fail closed.
 return new Date(utc).toISOString();
}
function parseFFWeekHTML(html,now=Date.now(),kind='nextweek'){
 if(typeof html!=='string'||html.length>1500000)return [];
 const timezone=html.match(/Calendar Time Zone:\s*([A-Za-z_]+\/[A-Za-z_]+)/i)?.[1];
 if(!timezone)return [];
 try{new Intl.DateTimeFormat('en-US',{timeZone:timezone});}catch(_){return [];}
 const sunday=ffWeekStart(now,kind==='nextweek'?1:0);
 const rows=html.match(/<tr\b[^>]*\bcalendar__row\b[^>]*>[\s\S]*?<\/tr>/gi)||[];
 let localDay='',lastTime='';
 const out=[];
 for(const row of rows){
  if(/calendar__row--day-breaker/i.test(row)){
   const label=ffPlain(row);
   localDay=ffCalendarDate(label,sunday)||localDay;
   lastTime='';
   continue;
  }
  const dateCell=ffHtmlCell(row,'date');
  if(dateCell){localDay=ffCalendarDate(dateCell,sunday)||localDay;lastTime='';}
  if(!/calendar__event-title\b/.test(row))continue;
  const t=ffHtmlCell(row,'time');
  if(t)lastTime=/^(1[0-2]|0?[1-9]):[0-5]\d\s*(?:am|pm)$/i.test(t)?t:'';
  if(!lastTime||!localDay)continue;
  const title=ffPlain(row.match(/<span\b[^>]*class="[^"]*\bcalendar__event-title\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i)?.[1]);
  const country=ffHtmlCell(row,'currency');
  const impact=ffHtmlCell(row,'impact')||row.match(/ff-impact-(red|ora|yel|gry)/i)?.[1];
  const instant=ffLocalToUTC(localDay,lastTime,timezone);
  if(!title||!instant||!/^[A-Z]{3}$/.test(country)||!ffRowInWeek({date:instant},kind,now))continue;
  const icon=row.match(/ff-impact-(red|ora|yel|gry)/i)?.[1]?.toLowerCase();
  const severity=icon==='red'?'High':icon==='ora'?'Medium':icon==='yel'?'Low':'Holiday';
  out.push(normalizeFF({date:instant,country,title,impact:severity,
   forecast:ffHtmlCell(row,'forecast'),previous:ffHtmlCell(row,'previous'),
   actual:ffHtmlCell(row,'actual')},now));
 }
 return sortUnique(out.filter(Boolean));
}
async function getFFDatedWeek(now=Date.now()){
 const url=ffDatedWeekURL(now,1);
 // Forex Factory HTML responds differently to bot user agents. Use standard
 // browser Accept headers, with an independent short timeout and no retries.
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),5200);
 let response;
 try{response=await fetch(url,{signal:controller.signal,headers:{
  Accept:'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
  'User-Agent':'Mozilla/5.0 (compatible; PipSePaisaCalendar/1.0)'
 }});}finally{clearTimeout(timeout);}
 if(!response.ok)throw Error('FF dated calendar HTTP '+response.status);
 const html=await response.text();
 const rows=parseFFWeekHTML(html,now,'nextweek');
 if(rows.length<5)throw Error('FF dated calendar has too few verifiable rows');
 return rows;
}
async function getFFNextWeekSnapshot(now=Date.now()){
 const url='https://raw.githubusercontent.com/hassan-87psp/pipsepaisa-api/main/data/ff-nextweek-snapshot.json';
 const response=await timedFetch(url,4200);
 if(!response.ok)throw Error('FF nextweek saved snapshot HTTP '+response.status);
 const snapshot=await response.json();
 if(!snapshot||snapshot.weekStartET!==ffWeekStart(now,1)||
  !Number.isFinite(Date.parse(snapshot.verifiedAt))||
  now-Date.parse(snapshot.verifiedAt)>5*DAY||
  !Array.isArray(snapshot.events)||snapshot.events.length<5)throw Error('Outdated/invalid FF snapshot');
 // Re-normalize untrusted external JSON. Actuals are still release-time gated.
 const rows=snapshot.events.slice(0,350).map(e=>normalizeFF(e,now)).filter(Boolean)
  .filter(e=>ffRowInWeek(e,'nextweek',now));
 if(rows.length<5)throw Error('FF snapshot does not match target week');
 return rows;
}
async function getFFWeek(kind,nearRelease=false){
 const cache=ffWeekCache[kind];
 if(!cache)throw Error('Unknown Forex Factory week');
 const ttl=nearRelease && kind==='thisweek'?FF_RELEASE_CACHE_MS:FF_CACHE_MS;
 const requestedWeek=ffWeekStart(Date.now(),kind==='nextweek'?1:0);
 if(cache.at&&cache.weekStart===requestedWeek&&Date.now()-cache.at<ttl)
  return cache.rows.filter(row=>ffRowInWeek(row,kind));
 if(ffWeekPending[kind])return ffWeekPending[kind];
 ffWeekPending[kind]=(async()=>{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),4800);
  try{
   const fromJSON=async()=>{
    const response=await fetch(FF_EXPORTS[kind],{signal:controller.signal,headers:{Accept:'application/json'}});
    if(!response.ok)throw Error('FF '+kind+' HTTP '+response.status);
    const raw=await response.json();
    if(!Array.isArray(raw))throw Error('FF '+kind+' invalid JSON');
    const rows=raw.slice(0,350).map(x=>normalizeFF(x)).filter(Boolean)
     .filter(row=>ffRowInWeek(row,kind));
    if(!rows.length)throw Error('FF '+kind+' empty or stale week');
    return {rows,provider:'json'};
   };
   // Run independent official FF sources concurrently. Sequential 403/404
   // attempts previously could exceed the 16s browser timeout on a cold API.
   const selected=kind==='nextweek'
    ?await Promise.any([
      getFFDatedWeek().then(rows=>({rows,provider:'dated-html'})),
      getFFNextWeekSnapshot().then(rows=>({rows,provider:'verified-snapshot'})),
      fromJSON()
     ])
    :await fromJSON();
   const {rows,provider}=selected;
   ffWeekCache[kind]={at:Date.now(),verifiedAt:Date.now(),rows,status:'available',
    provider,weekStart:ffWeekStart(Date.now(),kind==='nextweek'?1:0)};
  }catch(e){
   ffWeekCache[kind]={...ffWeekCache[kind],at:Date.now(),status:'unavailable',
    provider:'none',weekStart:requestedWeek};
  }finally{clearTimeout(timer);}
  return ffWeekCache[kind].rows.filter(row=>ffRowInWeek(row,kind));
 })().finally(()=>{ffWeekPending[kind]=null});
 return ffWeekPending[kind];
}
async function getFFWeekly(nearRelease=false){
 // Fetch both official weekly exports; nextweek can return 404 before publication.
 const [current,next]=await Promise.all([getFFWeek('thisweek',nearRelease),getFFWeek('nextweek')]);
 return sortUnique([...current,...next]);
}
// Optional licensed calendar backup. Never represent its values as Forex Factory
// values; use the named provider and keep official FF exact naming authoritative.
const TE_COUNTRIES={
 'united states':'USD','united kingdom':'GBP','euro area':'EUR','germany':'EUR',
 'france':'EUR','italy':'EUR','japan':'JPY','canada':'CAD','australia':'AUD',
 'china':'CNY','switzerland':'CHF','new zealand':'NZD',
 'norway':'NOK','sweden':'SEK','india':'INR','hong kong':'HKD'
};
const TE_SOURCE='https://tradingeconomics.com/calendar';
let teWeekCache={at:0,weekStart:'',verifiedAt:0,status:'not-configured',rows:[],error:''};
let teWeekPending=null;
function normalizeTE(row,now=Date.now()){
 if(!row||typeof row!=='object'||String(row.DateSpan||'0')!=='0')return null;
 const country=TE_COUNTRIES[String(row.Country||'').trim().toLowerCase()];
 const title=nonempty(row.Event,160);
 if(!country||!title)return null;
 const rawDate=String(row.Date||'').trim();
 // The published TE calendar Date is UTC, but frequently lacks the 'Z'.
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(rawDate))return null;
 const ms=Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(rawDate)?rawDate:rawDate+'Z');
 if(!Number.isFinite(ms))return null;
 const level=Number(row.Importance);
 const actual=ms<=now?nonempty(row.Actual,60):'';
 return {date:new Date(ms).toISOString(),country,title,impact:level===3?'High':level===2?'Medium':'Low',
  actual,forecast:nonempty(row.Forecast,60),previous:nonempty(row.Previous,60),
  source:'Trading Economics',sourceUrl:TE_SOURCE,forecastSource:TE_SOURCE,previousSource:TE_SOURCE,
  actualSource:actual?TE_SOURCE:null,status:actual?'released':'confirmed',
  eventId:'te-'+nonempty(row.CalendarId,40),verifiedProvider:'tradingeconomics'};
}
async function getTENextWeek(now=Date.now()){
 const apiKey=String(process.env.TRADING_ECONOMICS_API_KEY||'').trim();
 const week=ffWeekStart(now,1),ttl=60*60*1000;
 if(!apiKey){teWeekCache.status='not-configured';return [];}
 if(teWeekCache.weekStart===week&&teWeekCache.at&&now-teWeekCache.at<ttl)
  return teWeekCache.rows;
 if(teWeekPending)return teWeekPending;
 teWeekPending=(async()=>{
  try{
   const end=new Date(Date.parse(week+'T12:00:00Z')+6*DAY).toISOString().slice(0,10);
   const countryList=Object.keys(TE_COUNTRIES).join(',');
   const endpoint='https://api.tradingeconomics.com/calendar/country/'+
    encodeURIComponent(countryList)+'/'+week+'/'+end+'?c='+encodeURIComponent(apiKey)+'&f=json';
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
   let response;
   try{response=await fetch(endpoint,{signal:controller.signal,headers:{Accept:'application/json'}});}
   finally{clearTimeout(timer);}
   if(!response.ok)throw Error('Trading Economics HTTP '+response.status);
   const payload=await response.json();
   if(!Array.isArray(payload))throw Error('Invalid Trading Economics response');
   const rows=sortUnique(payload.slice(0,1500).map(row=>normalizeTE(row,now))
    .filter(row=>row&&ffRowInWeek(row,'nextweek',now)));
   if(!rows.length)throw Error('Empty or not yet published Trading Economics next week');
   teWeekCache={weekStart:week,at:Date.now(),verifiedAt:Date.now(),rows,status:'available',error:''};
  }catch(err){
   teWeekCache={...teWeekCache,weekStart:week,at:Date.now(),status:'unavailable',
    error:nonempty(err.message,100)};
  }
  return teWeekCache.rows.filter(row=>ffRowInWeek(row,'nextweek',now));
 })().finally(()=>{teWeekPending=null});
 return teWeekPending;
}
function applySecondaryCalendar(events,secondary){
 // Exact-date, same-currency, same-metric matching only. Never overwrite a
 // published Forex Factory figure with an unrelated provider's forecast.
 const result=events.map(e=>({...e}));
 for(const row of secondary){
  const match=result.find(e=>sameFF(e,row));
  if(!match){result.push(row);continue;}
  if(match.source==='Forex Factory'||match.ffMatched)continue;
  for(const key of ['forecast','previous']){
   if(row[key]){match[key]=row[key];match[key+'Source']=TE_SOURCE;}
  }
  if(row.actual&&!match.actual){match.actual=row.actual;match.actualSource=TE_SOURCE;match.status='released';}
  match.backupProvider='Trading Economics';
 }
 return sortUnique(result);
}
function sameFF(a,b){
 if(a.country!==b.country||Math.abs(Date.parse(a.date)-Date.parse(b.date))>4*60000)return false;
 const norm=x=>String(x||'').toLowerCase().replace(/[^a-z0-9]/g,'');
 const aa=norm(a.title),bb=norm(b.title),orig=norm(a.sourceTitle);
 if(aa===bb||orig===bb)return true;
 const synonyms=[['federalfundsrate','fomcratedecision'],['unemploymentclaims','initialjoblessclaims'],
 ['officialcashrate','rbnzratedecision'],['overnightrate','bocratedecision'],
 ['mainrefinancingrate','ecbratedecision'],['nonfarmemploymentchange','nonfarmpayrolls']];
 return synonyms.some(([x,y])=>((aa===x||orig===x)&&bb===y)||((aa===y||orig===y)&&bb===x));
}
// Forex Factory publishes the precise central-bank rate event. Some generic
// provider schedule rows are outdated (e.g., ECB Oct 29 at 12:45 UTC, while
// the ECB's official decision and FF Main Refinancing Rate are at 13:15 UTC).
// Suppress ONLY an empty, broad duplicate when FF carries the exact rate
// release for the same country/day and within a one-hour schedule discrepancy.
// Never suppress a generic row containing its own verified data.
const GENERIC_RATE_EQUIVALENTS=[
 {country:'EUR',generic:/^ECB Rate Decision\b/i,precise:/^Main Refinancing Rate$/i},
 {country:'CAD',generic:/^Bank of Canada Rate Decision\b/i,precise:/^Overnight Rate$/i},
 {country:'AUD',generic:/^RBA Rate Decision\b/i,precise:/^Cash Rate$/i},
 {country:'NZD',generic:/^RBNZ Rate Decision\b/i,precise:/^Official Cash Rate$/i}
];
function redundantGenericRate(generic,precise){
 if(!generic||!precise||generic.country!==precise.country||
    generic.actual||generic.forecast||generic.previous)return false;
 const a=Date.parse(generic.date),b=Date.parse(precise.date);
 if(!Number.isFinite(a)||!Number.isFinite(b)||Math.abs(a-b)>60*60000||
    generic.date.slice(0,10)!==precise.date.slice(0,10))return false;
 return GENERIC_RATE_EQUIVALENTS.some(x=>x.country===generic.country&&
   x.generic.test(generic.title)&&x.precise.test(precise.title));
}
function applyFFWeekly(events,weekly){
 const out=events.map(e=>({...e}));
 for(const row of weekly){
  // Remove the unvalued generic placeholder only after its precise release
  // has been supplied by Forex Factory. Otherwise preserve the fallback row.
  for(let i=out.length-1;i>=0;i--)
   if(redundantGenericRate(out[i],row))out.splice(i,1);
  const match=out.find(x=>sameFF(x,row));
  if(!match){out.push(row);continue;}
  // Use the precise Forex Factory event name for every confidently matched
  // event; retain original provider title for debugging and source tracing.
  if(match.title!==row.title){
   match.providerTitle=match.title;
   match.title=row.title;
  }
  match.ffMatched=true;
  match.impact=row.impact; // Forex Factory event impact takes precedence when verified.
  // Forex Factory is authoritative for its published Forecast/Previous on the
  // SAME date, country and precise event title (or an explicit safe alias).
  // The generic schedule feed can hold an older consensus; do not preserve it.
  // Blank FF values must never erase another verified source's field.
  if(row.forecast&&match.forecast!==row.forecast){
   match.forecast=row.forecast;match.forecastSource=FF_CREDIT;
  }else if(row.forecast&&!match.forecastSource){
   match.forecastSource=FF_CREDIT;
  }
  if(row.previous&&match.previous!==row.previous){
   match.previous=row.previous;match.previousSource=FF_CREDIT;
  }else if(row.previous&&!match.previousSource){
   match.previousSource=FF_CREDIT;
  }
  if(!match.actual&&row.actual){match.actual=row.actual;match.actualSource=FF_CREDIT;match.status='released';}
 }
 return sortUnique(out);
}

// Published, date-locked primary-source snapshots for releases whose Forex
// Factory public JSON omits Actual even after the release. These are NOT
// forecast-derived figures, and cannot match any other date/month or metric.
// For future releases, use the verified provider source and await publication.
const PRIMARY_RELEASE_ACTUALS=[
 // Date-locked central-bank Actuals independently verified from their original 2026 decisions.
 // Fed's 4.00% is the upper bound of its official 3.75%-4.00% target range,
 // matching the Federal Funds Rate single-value calendar convention.
 {country:'USD',date:'2026-10-28T18:00:00.000Z',title:'Federal Funds Rate',actual:'4.00%',
  source:'US Federal Reserve',url:'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261028a.htm'},
 {country:'CAD',date:'2026-10-28T13:45:00.000Z',title:'Overnight Rate',actual:'2.50%',
  source:'Bank of Canada',url:'https://www.bankofcanada.ca/2026/10/fad-press-release-2026-10-28/'},
 {country:'EUR',date:'2026-10-29T13:15:00.000Z',title:'Main Refinancing Rate',actual:'2.65%',
  source:'European Central Bank',url:'https://www.ecb.europa.eu/press/press_conference/html/index.en.html?date=2026-10-29'},
 {country:'AUD',date:'2026-10-28T00:30:00.000Z',title:'CPI m/m',actual:'0.8%',
  source:'Australian Bureau of Statistics',
  url:'https://www.abs.gov.au/statistics/economy/price-indexes-and-inflation/consumer-price-index-australia/sep-2026'},
 {country:'AUD',date:'2026-10-28T00:30:00.000Z',title:'CPI y/y',actual:'4.3%',
  source:'Australian Bureau of Statistics',
  url:'https://www.abs.gov.au/statistics/economy/price-indexes-and-inflation/consumer-price-index-australia/sep-2026'},
 {country:'AUD',date:'2026-10-28T00:30:00.000Z',title:'Trimmed Mean CPI m/m',actual:'0.3%',
  source:'Australian Bureau of Statistics',
  url:'https://www.abs.gov.au/statistics/economy/price-indexes-and-inflation/consumer-price-index-australia/sep-2026'},
 {country:'NZD',date:'2026-10-28T01:00:00.000Z',title:'Official Cash Rate',actual:'2.75%',
  source:'Reserve Bank of New Zealand',
  url:'https://www.rbnz.govt.nz/news-and-events/news/2026/10/ocr-held-at-2-75-percent'}
];
function applyPrimaryReleasedActuals(events,now=Date.now()){
 return events.map(event=>{
  if(event.actual||!Number.isFinite(Date.parse(event.date))||Date.parse(event.date)>now)return event;
  const verified=PRIMARY_RELEASE_ACTUALS.find(x=>x.country===event.country&&
   x.date===event.date&&x.title.toLowerCase()===String(event.title||'').toLowerCase());
  if(!verified)return event;
  return {...event,actual:verified.actual,actualSource:verified.source,
   actualSourceUrl:verified.url,status:'released'};
 });
}

// Suppress an unvalued report-package label when specific dated CPI metrics
// exist at the exact same release time; retain distinct monetary statements.
function removeEmptyCpiPackages(events){
 return events.filter(e=>{
  if(e.country!=='AUD'||!/^(?:Australia|Australian) CPI:/i.test(e.title)||e.actual||e.forecast||e.previous)return true;
  return !events.some(x=>x!==e&&x.country===e.country&&x.date===e.date&&
    /^(?:CPI m\/m|CPI y\/y|Trimmed Mean CPI m\/m)$/i.test(x.title));
 });
}
function stripPrematureActuals(events,now=Date.now()){
 return events.map(e=>{
  if(Date.parse(e.date)<=now||!e.actual)return e;
  return {...e,actual:'',actualSource:null,actualSourceUrl:null,
    status:e.status==='released'?'confirmed':e.status};
 });
}
// Date-locked official schedules: emergency coverage, not a live consensus feed.
// Verified against the linked central-bank calendars on 2026-12-05 UTC.
// Do not refresh feed timestamps from these records or invent numeric figures.
const OFFICIAL_SCHEDULE_BACKUP=[
 ['2026-12-07T16:00:00.000Z','USD','NY Fed Consumer Expectations','New York Fed','https://www.newyorkfed.org/research/calendars/i-dec26.html','Medium'],
 ['2026-12-08T13:30:00.000Z','USD','Nonfarm Productivity q/q (Revised)','US Bureau of Labor Statistics','https://www.bls.gov/schedule/2026/12_sched_list.htm','Medium'],
 ['2026-12-08T13:30:00.000Z','USD','Trade Balance','New York Fed','https://www.newyorkfed.org/research/calendars/i-dec26.html','Medium'],
 ['2026-12-09T15:00:00.000Z','USD','Existing Home Sales','New York Fed','https://www.newyorkfed.org/research/calendars/i-dec26.html','Medium'],
 ['2026-12-09T15:00:00.000Z','USD','Wholesale Trade','New York Fed','https://www.newyorkfed.org/research/calendars/i-dec26.html','Medium'],
 ['2026-12-10T13:30:00.000Z','USD','CPI m/m','US Bureau of Labor Statistics','https://www.bls.gov/schedule/2026/12_sched_list.htm','High'],
 ['2026-12-10T13:30:00.000Z','USD','Core CPI m/m','US Bureau of Labor Statistics','https://www.bls.gov/schedule/2026/12_sched_list.htm','High'],
 ['2026-12-10T13:30:00.000Z','USD','CPI y/y','US Bureau of Labor Statistics','https://www.bls.gov/schedule/2026/12_sched_list.htm','High'],
 ['2026-12-10T13:30:00.000Z','USD','Unemployment Claims','New York Fed','https://www.newyorkfed.org/research/calendars/i-dec26.html','High'],
 ['2026-12-10T13:30:00.000Z','USD','Real Earnings','US Bureau of Labor Statistics','https://www.bls.gov/schedule/2026/12_sched_list.htm','Medium'],
 ['2026-12-08T03:30:00.000Z','AUD','Cash Rate','Reserve Bank of Australia','https://www.rba.gov.au/coming-up/index.html'],
 ['2026-12-08T04:30:00.000Z','AUD','RBA Press Conference','Reserve Bank of Australia','https://www.rba.gov.au/coming-up/index.html'],
 ['2026-12-09T14:45:00.000Z','CAD','Overnight Rate','Bank of Canada','https://www.bankofcanada.ca/2026/12/bank-of-canada-interest-rate-announcement-2026-12-9/'],
 ['2026-12-09T15:30:00.000Z','CAD','BOC Press Conference','Bank of Canada','https://www.bankofcanada.ca/2026/12/bank-of-canada-interest-rate-announcement-2026-12-9/'],
 ['2026-12-09T19:00:00.000Z','USD','Federal Funds Rate','US Federal Reserve','https://www.federalreserve.gov/newsevents/2026-december.htm'],
 ['2026-12-09T19:00:00.000Z','USD','FOMC Statement','US Federal Reserve','https://www.federalreserve.gov/newsevents/2026-december.htm'],
 ['2026-12-09T19:30:00.000Z','USD','FOMC Press Conference','US Federal Reserve','https://www.federalreserve.gov/newsevents/2026-december.htm']
];
// Exact release-date value backup. Forecasts are a dated published market
// preview, not a real-time consensus feed. Official previous values retain priority.
const DEC_2026_VALUE_BACKUP=[
 {date:'2026-12-09T19:00:00.000Z',title:'Federal Funds Rate',forecast:'4.25%',previous:'4.00%',previousSource:'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261028a.htm'},
 {date:'2026-12-10T13:30:00.000Z',title:'CPI m/m',forecast:'0.0%',previous:'0.4%',previousSource:'https://www.bls.gov/news.release/archives/cpi_11102026.htm'},
 {date:'2026-12-10T13:30:00.000Z',title:'Core CPI m/m',forecast:'0.2%',previous:'0.3%',previousSource:'https://www.bls.gov/cpi/'},
 {date:'2026-12-10T13:30:00.000Z',title:'Unemployment Claims',previous:'181K',previousSource:'https://www.dol.gov/index.php/newsroom/releases'}
];
function applyDatedValueBackup(events,now=Date.now()){
 return events.map(e=>{
  const match=DEC_2026_VALUE_BACKUP.find(x=>e.country==='USD'&&e.date===x.date&&String(e.title).toLowerCase()===x.title.toLowerCase());
  if(!match)return e;
  const row={...e};
  if(!row.forecast&&match.forecast&&now<=Date.parse(row.date)){
   row.forecast=match.forecast;row.forecastSource='https://flashfinanceusa.com/economic-calendar/?view=key';
   row.forecastPublishedAt='2026-12-04';row.forecastKind='Published market preview (not live consensus)';
  }
  if(!row.previous&&match.previous){
   row.previous=match.previous;row.previousSource=match.previousSource;row.previousKind='Prior published release';
  }
  return row;
 });
}
function addOfficialScheduleBackup(events,now=Date.now()){
 const out=events.map(e=>({...e}));
 // Only supplement a missing week of high-impact coverage; full provider
 // data retains priority. These records expire naturally from the API window.
 for(const [date,country,title,source,sourceUrl,impact='High'] of OFFICIAL_SCHEDULE_BACKUP){
  const ms=Date.parse(date);
  if(ms<now-30*DAY||ms>now+21*DAY)continue;
  const row={date,country,title,source,sourceUrl,impact,forecast:'',previous:'',actual:'',
   actualSource:null,status:'confirmed',officialScheduleBackup:true,lastVerifiedAt:'2026-12-05T18:00:00.000Z'};
  const aliases=title==='Cash Rate'?/^(?:RBA Rate Decision|RBA Cash Rate|Cash Rate Target)$/i:
   title==='Overnight Rate'?/^(?:BOC Rate Decision|Bank of Canada Rate Decision)$/i:
   title==='BOC Press Conference'?/^(?:Bank of Canada Press Conference|BoC Press Conference)$/i:
   title==='RBA Press Conference'?/^(?:RBA Governor Press Conference|RBA Monetary Policy Press Conference)$/i:null;
  const match=out.find(e=>sameFF(e,row)||(e.country===country&&Math.abs(Date.parse(e.date)-ms)<=4*60000&&aliases&&aliases.test(e.title)));
  if(!match)out.push(row);
  else if(impact==='High'&&!match.ffMatched&&match.source!=='Forex Factory')match.impact='High';
 }
 return sortUnique(out);
}

module.exports=async function handler(req,res){
 res.setHeader('Access-Control-Allow-Origin','*');
 res.setHeader('Access-Control-Allow-Methods','GET, OPTIONS');
 res.setHeader('Access-Control-Expose-Headers','X-Calendar-Feed-Checked-At, X-Calendar-Source, X-Calendar-FF-ThisWeek-Status, X-Calendar-FF-NextWeek-Status, X-Calendar-FF-NextWeek-Provider, X-Calendar-NextWeek-Backup, X-Calendar-TE-Status');
 if(req.method==='OPTIONS')return res.status(200).end();
 if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
 const now=Date.now();
 // Start independent calendar providers together: the browser waits just 16s.
 // On a cold instance the FF download is fresh regardless of near-release hint.
 const nearHighImpactHint=scheduleCache.rows.some(e=>e.impact==='High'&&Math.abs(Date.parse(e.date)-now)<90*60000);
 const [cache,ffRows]=await Promise.all([getSchedule(),getFFWeekly(nearHighImpactHint)]);
 const nearHighImpact=cache.rows.some(e=>e.impact==='High'&&Math.abs(Date.parse(e.date)-now)<90*60000);
 const teRows=ffWeekCache.nextweek.status==='available'?[]:await getTENextWeek(now);
 const releaseWindow=nearHighImpact||ffRows.some(e=>e.impact==='High'&&Math.abs(Date.parse(e.date)-now)<90*60000);
 res.setHeader('Cache-Control',releaseWindow
    ?'public, s-maxage=10, stale-while-revalidate=10'
    :'public, s-maxage=90, stale-while-revalidate=60');
 const verifiedAt=Math.max(cache.verifiedAt||0,ffWeekCache.thisweek.verifiedAt||0,ffWeekCache.nextweek.verifiedAt||0);
 if(verifiedAt)res.setHeader('X-Calendar-Feed-Checked-At',new Date(verifiedAt).toISOString());
 res.setHeader('X-Calendar-FF-ThisWeek-Status',ffWeekCache.thisweek.status);
 res.setHeader('X-Calendar-FF-NextWeek-Status',ffWeekCache.nextweek.status);
 res.setHeader('X-Calendar-FF-NextWeek-Provider',ffWeekCache.nextweek.provider||'none');
 res.setHeader('X-Calendar-NextWeek-Backup',ffWeekCache.nextweek.status==='available'?'not-needed':
  (teRows.length?'tradingeconomics':'financecalendar'));
 res.setHeader('X-Calendar-TE-Status',ffWeekCache.nextweek.status==='available'?'not-needed':teWeekCache.status);
 res.setHeader('X-Calendar-Source',[
  'Finance-Calendar',ffRows.length?'ForexFactory':null,teRows.length?'TradingEconomics':null,'Official-BLS'
 ].filter(Boolean).join('-and-'));
 const providerEvents=applySecondaryCalendar(applyFFWeekly(addVerifiedFedEvents(cache.rows.filter(e=>Date.parse(e.date)>=now-30*DAY&&Date.parse(e.date)<=now+21*DAY).map(e=>({...e}))).map(alignTradingCalendarNames),ffRows),teRows);
 const events=applyDatedValueBackup(addOfficialScheduleBackup(providerEvents,now),now);
 if(!events.length)return res.status(503).json({error:'Verified calendar sources temporarily unavailable',events:[],source:'Finance Calendar / Forex Factory'});
 if(events.some(e=>e.officialScheduleBackup))res.setHeader('X-Calendar-Source',[
  cache.rows.length?'Finance-Calendar':null,ffRows.length?'ForexFactory':null,teRows.length?'TradingEconomics':null,'Official-Central-Bank-Schedule','Official-BLS'
 ].filter(Boolean).join('-and-'));
 await officialOverlay(events,now);
 const verified=stripPrematureActuals(removeEmptyCpiPackages(applyPrimaryReleasedActuals(events,now)),now);
 // Existing site expects an array; never pass future Actual or unvalued duplicate packages.
 return res.status(200).json(verified);
};
// Export only pure helpers for local deterministic testing; no network requests during import.
module.exports._test={applyDatedValueBackup,addOfficialScheduleBackup,normalizeTE,applySecondaryCalendar,ffWeekStart,ffRowInWeek,parseFFWeekHTML,ffLocalToUTC,ffDatedWeekURL,normalize,normalizeFF,applyFFWeekly,applyPrimaryReleasedActuals,removeEmptyCpiPackages,stripPrematureActuals,sameFF,redundantGenericRate,releaseInstant,reportKind,reportDate,officialActual,sortUnique,addVerifiedFedEvents,addRecurringCompanions,nameEvent,alignTradingCalendarNames,formatRecordedValue};
