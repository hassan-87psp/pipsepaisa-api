import {chromium} from 'playwright';import {readFileSync} from 'node:fs';import {gunzipSync} from 'node:zlib';import assert from 'node:assert/strict';import {summarizeOHLC,aggregateCandles} from '../lib/historical-candle-aggregation.mjs';
 // Two legitimate closed-year EV bid datasets used only for private numerical acceptance.
 // UTC calendar arithmetic is NOT a verified provider trading calendar.
const browser=await chromium.launch({headless:true});
try{
 const files=[];
 for(const year of [2019,2020]){
  // Reset the page for each year: clicking the currently selected instrument on
  // the previous page can deselect it and reveal all instrument downloads.
  const page=await browser.newPage({acceptDownloads:true});
  await page.goto('https://evtradelabs.com/data',{waitUntil:'domcontentloaded',timeout:60000});
  // Use actual visible controls rather than assuming a combined card title.
  for(const label of ['XAUUSD','M5',String(year)]){
   const control=page.getByRole('button',{name:label,exact:true});
   if(await control.count()===1&&await control.isVisible()){
    const selected=await control.getAttribute('aria-pressed');
    if(selected!=='true')await control.click();
   }else{
    const option=page.getByRole('option',{name:label,exact:true});
    if(await option.count()===1){const parent=option.locator('..');await parent.selectOption({label});}
   }
  }
  await page.waitForLoadState('networkidle',{timeout:12000}).catch(()=>{});
  // The actual provider page exposes one single-file button and a separate ZIP button.
  const button=page.getByRole('button',{name:'↓ Download',exact:true});
  assert.equal(await button.count(),1,'Expected one single-file download control');
  await button.waitFor({state:'visible',timeout:15000});
  console.log('EV_SELECTED_CONTROLS',JSON.stringify(await page.locator('select').evaluateAll(nodes=>nodes.map(n=>({value:n.value,label:n.selectedOptions[0]?.textContent})))));
  const requestUrls=[];const track=req=>{const u=new URL(req.url());if(u.protocol==='https:'&&!u.search)requestUrls.push(u.origin+u.pathname);};page.on('request',track);
  const [download]=await Promise.all([page.waitForEvent('download',{timeout:60000}),button.click()]);
  page.off('request',track);
  const downloadUrl=download.url();
  const evidence=[...requestUrls,downloadUrl.startsWith('https:')?new URL(downloadUrl).origin+new URL(downloadUrl).pathname:''];
  console.log('EV_SOURCE_PATHS',JSON.stringify(evidence.filter(u=>/xauusd|\.json\.gz/i.test(u)).slice(-15)));
  assert.ok(evidence.some(u=>/xauusd/i.test(u)&&/(?:\/|[-_])m5(?:\/|[-_.]|$)/i.test(u)&&u.includes(String(year))), 'Download network path must identify XAUUSD M5 and selected year');
  const name=download.suggestedFilename();
  console.log('EV_FILENAME',name);assert.match(name,/\.json\.gz$/i);assert.ok(name.includes(String(year)));
  const path=await download.path();
  const data=readFileSync(path);
  assert.ok(data.length<=32*1024*1024);
  const json=gunzipSync(data,{maxOutputLength:80*1024*1024}).toString('utf8');
  const parsed=JSON.parse(json);
  assert.ok(Array.isArray(parsed)&&parsed.length>50000);
  for(const row of parsed){const stamp=Array.isArray(row)?row[0]:row.ts;assert.equal(new Date(stamp*1000).getUTCFullYear(),year);}
  files.push(json);console.log('EV_GOLD_FILE',year,'rows',parsed.length);
  await download.delete();await page.close();
 }

 const map=new Map();let count=0;for(const file of files)for(const raw of JSON.parse(file)){const [t,open,high,low,close]=Array.isArray(raw)?raw:[raw.ts,raw.o,raw.h,raw.l,raw.c];assert.ok(Number.isSafeInteger(t)&&t%300===0&&[open,high,low,close].every(n=>Number.isFinite(n)&&n>0)&&high>=Math.max(open,low,close)&&low<=Math.min(open,high,close));const row={openTime:t*1000,open,high,low,close,volume:null};if(map.has(t))assert.deepEqual(map.get(t),row);map.set(t,row);count++;}
 const rows=[...map.values()].sort((a,b)=>a.openTime-b.openTime);assert.ok(rows.length>100000);
 function bucket(t,target){const d=new Date(t),day=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate());if(target==='D1')return [day,day+86400000];if(target==='W1'){const monday=day-((d.getUTCDay()+6)%7)*86400000;return [monday,monday+7*86400000];}return [Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1),Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1)];}
 const metrics=[];for(const target of ['D1','W1','MN1']){const groups=new Map();for(const r of rows){const [start,end]=bucket(r.openTime,target);if(!groups.has(start))groups.set(start,{end,rows:[]});groups.get(start).rows.push(r);}
 let gaps=0,completeGrid=0,weekendBuckets=0;for(const [start,g] of groups){const byHigh=[...g.rows].sort((a,b)=>b.high-a.high),byLow=[...g.rows].sort((a,b)=>a.low-b.low),actual=summarizeOHLC(g.rows,'unknown');assert.deepEqual(actual,{open:g.rows[0].open,high:byHigh[0].high,low:byLow[0].low,close:g.rows.at(-1).close,volume:null});assert.ok(g.rows.every(r=>r.openTime>=start&&r.openTime<g.end));const expected=(g.end-start)/300000;assert.ok(g.rows.length<=expected);if(g.rows.length===expected)completeGrid++;else gaps++;if(g.rows.some(r=>[0,6].includes(new Date(r.openTime).getUTCDay())))weekendBuckets++;}
 if(target==='MN1'){const feb=groups.get(Date.UTC(2020,1,1));assert.ok(feb&&feb.end===Date.UTC(2020,2,1)&&feb.end-Date.UTC(2020,1,1)===29*86400000);assert.equal(groups.get(Date.UTC(2019,11,1)).end,Date.UTC(2020,0,1));}
 metrics.push({target,buckets:groups.size,completeUTCGrid:completeGrid,partialUTCGrid:gaps,bucketsWithWeekendObservations:weekendBuckets,first:new Date(groups.keys().next().value).toISOString()});}
 const identity={provider:'ev-private',upstreamSource:'Dukascopy',instrument:'XAUUSD',sourceSymbol:'XAUUSD',priceBasis:'bid',volumeType:'unknown',calendarId:'unverified',sourceTimezone:'UTC',resolution:'M5'};assert.throws(()=>aggregateCandles(rows.slice(0,20).map(r=>({...r,...identity,closed:true,revision:'private-sample'})),{target:'D1',calendar:{id:'unverified',bucketFor(){throw Error('Unverified calendar must not be used');}},asOf:Date.now(),authorize:()=>false}),/Unapproved series or calendar/);
 console.log('GENUINE_CALENDAR_ARITHMETIC_ACCEPTANCE',JSON.stringify({rows:rows.length,duplicates:count-rows.length,first:new Date(rows[0].openTime).toISOString(),last:new Date(rows.at(-1).openTime).toISOString(),metrics,leapYear:true,yearBoundary:true,source:'EV/Dukascopy bid M5',volume:'not reported',calendar:'UTC arithmetic only, missing grid points not confirmed gaps',nativeEquivalent:false,permanentImported:0}));
}finally{await browser.close();}
