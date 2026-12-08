import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {importHistoricalDataset} from '../lib/history-universal-import.mjs';
import {createPostgresHistoryImportRepository} from '../lib/history-import-postgres-repository.mjs';
import {readCentralResolution,createCentralResolutionRepository} from '../lib/history-central-resolution-reader.mjs';
import {createCentralChartHistory,preferredSources} from '../lib/history-central-chart-service.mjs';
import {resolutions} from '../lib/historical-candle-aggregation.mjs';
import access from '../lib/private-chart-access.cjs';
assert.equal(process.env.PGHOST,'127.0.0.1');assert.equal(process.env.PGDATABASE,'history_fixture');assert.equal(process.env.PGUSER,'postgres');
function psql(sql,params=[]){const input=sql.replace(/\$(\d+)/g,(_,n)=>"convert_from(decode('"+Buffer.from(String(params[Number(n)-1]),'utf8').toString('base64')+"','base64'),'UTF8')")+';\n';const r=spawnSync('psql',['-X','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',maxBuffer:32*1024*1024});if(r.status!==0)throw Error('Fixture SQL failed: '+r.stderr);return r.stdout.trim();}
assert.equal(psql('SELECT current_database()'),'history_fixture');
const pageQueries=[];const query=async(sql,params)=>{if(sql.includes('ORDER BY c.open_time'))pageQueries.push({sql,params});const out=psql(sql,params);return {rows:out?out.split('\n').map(row=>({row:JSON.parse(row)})):[]};};
const writer=createPostgresHistoryImportRepository({query}),reader=createCentralResolutionRepository({query});
const base=Date.UTC(2024,0,1),min=60000,day=86400000,asOf=Date.UTC(2025,0,1);
const approvals=[],registry=[];
for(const [frame,width,count] of [['M1',min,720],['D1',day,31]]){
 const id=Number(psql("INSERT INTO psp_history_v2.series(collection_provider,upstream_source,instrument,source_symbol,timeframe,price_basis,source_timezone,volume_type,calendar_id,origin,rights_state,rights_evidence_ref) VALUES('fixture','fixture-source','XAUUSD','GOLD',$1::text,'bid','UTC','tick','fixture-calendar','native','approved','fixture-only') RETURNING id",[frame]).split('\n')[0]);
 const a={seriesId:id,provider:'fixture',upstreamSource:'fixture-source',instrument:'XAUUSD',sourceSymbol:'GOLD',timeframe:frame,priceBasis:'bid',volumeType:'tick',sourceTimezone:'UTC',calendarId:'fixture-calendar',rightsEvidence:'fixture-only',availabilityEvidence:'fixture-availability'};
 approvals.push(a);registry.push({providerId:a.provider,instrument:a.instrument,sourceSymbol:a.sourceSymbol,nativeTimeframe:frame,claimedEarliestDate:null,observedEarliestDate:new Date(base).toISOString(),observedLatestDate:new Date(base+(count-1)*width).toISOString(),observedRows:count,upstreamSource:a.upstreamSource,priceBasis:a.priceBasis,volumeType:a.volumeType,sourceTimezone:'UTC',calendarId:a.calendarId,rightsStatus:'approved',rightsEvidenceRef:a.rightsEvidence,availabilityEvidenceRef:a.availabilityEvidence,verifiedAt:'2026-12-08',activationStatus:'enabled',collectionLimits:{maxBarsPerRequest:1000,requestsPerMinute:60,bulkDownload:'no',authentication:'none',updateFrequency:'fixture'}});
 const rows=Array.from({length:count},(_,i)=>({symbol:'GOLD',timeframe:frame,openTime:new Date(base+i*width).toISOString().replace('.000Z','Z'),open:100+i,high:103+i,low:99+i,close:102+i,volume:2}));
 const receipt=await importHistoricalDataset({owner:'fixture-owner',manifest:{...a,inputTimezone:'UTC',revision:'fixture-only'},repo:writer,authorize:()=>true,clock:()=>asOf,filename:'fixture.json',input:Buffer.from(JSON.stringify(rows))});
 assert.equal(receipt.inserted_rows,count);
}
const calendar={id:'fixture-calendar',bucketFor(t,{source,target}){
 let start,end,sw=source==='D1'?day:resolutions[source]*min;
 if(target==='W1'){const d=new Date(t);start=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()-(d.getUTCDay()+6)%7);end=start+7*day;}
 else if(target==='MN1'){const d=new Date(t);start=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1);end=Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1);}
 else{const w=target==='D1'?day:resolutions[target]*min;start=Math.floor(t/w)*w;end=start+w;}
 return {start,end,expectedOpenTimes:Array.from({length:(end-start)/sw},(_,i)=>start+i*sw)};
}};
const calendars={'fixture-calendar':calendar};
const service=createCentralChartHistory({repo:reader,approvals,calendars,registry,clock:()=>asOf});
for(const [target,width] of Object.entries(resolutions)){
 // Test every aggregation path directly with actual M1/D1 database rows. Public
 // service fallback remains deliberately restricted to the reviewed mappings.
 const daily=width===null,seriesId=approvals[daily?1:0].seriesId,end=daily?Date.UTC(2024,1,1):base+720*min;
 const page=await readCentralResolution({repo:reader,authorize:()=>true,calendars,seriesId,target,start:base,end,asOf});
 const expected=width===null?({D1:31,W1:4,MN1:1}[target]):Math.floor(720/width);
 assert.equal(page.bars.length,expected,target);
 if(target==='H8'||target==='W1')assert.equal(page.incompleteBuckets,1,target+' incomplete excluded');
 assert.equal(page.bars[0].open,100,target);
 const n=width===null?({D1:1,W1:7,MN1:31}[target]):width;
 assert.equal(page.bars[0].close,101+n,target);assert.equal(page.bars[0].volume,n*2,target);
}
assert.equal(Object.keys(preferredSources).length,18);
const q={symbol:'XAUUSD',target:'M1',start:base,end:base+720*min,limit:100,direction:'backward'};
let p=await service({query:q});assert.match(pageQueries.at(-1).sql,/ORDER BY c.open_time DESC LIMIT/);assert.equal(pageQueries.at(-1).params[3],101);assert.equal(p.body.bars.length,100);assert.equal(p.body.bars[0].openTime,base+620*min);
const older=await service({query:{...q,cursor:p.body.previousCursor}});assert.equal(older.body.bars.at(-1).endTime,p.body.bars[0].openTime);
const newer=await service({query:{...q,direction:'forward',cursor:older.body.nextCursor}});assert.deepEqual(newer.body.bars,p.body.bars);
assert.equal((await service({query:{...q,cursor:{...p.body.previousCursor,target:'M5'}}})).status,400);
const derived=await service({query:{...q,target:'M5'}});assert.equal(derived.body.origin,'aggregated');assert.equal(derived.body.bars.length,100);
// Small source caps deliberately cross partial target buckets in real SQL.
const bounded=createCentralChartHistory({repo:reader,approvals,calendars,registry,clock:()=>asOf,derivedSourceRows:12});
const mq={...q,target:'M5',limit:100};
const m=await bounded({query:mq});assert.equal(m.body.bars.length,2);assert.equal(m.body.previousCursor.time,base+710*min);assert.equal(pageQueries.at(-1).params[3],13);
const m2=await bounded({query:{...mq,cursor:m.body.previousCursor}});assert.equal(m2.body.bars.at(-1).endTime,m.body.bars[0].openTime);
const wq={...q,target:'W1',end:Date.UTC(2024,1,1),limit:1};
const wp=await bounded({query:wq});assert.equal(wp.body.bars.length,1);assert.equal(wp.body.bars[0].openTime,Date.UTC(2024,0,22));
const wp2=await bounded({query:{...wq,cursor:wp.body.previousCursor}});assert.equal(wp2.body.bars[0].endTime,wp.body.bars[0].openTime);
const a=approvals[1],extra=Array.from({length:60},(_,i)=>({symbol:'GOLD',timeframe:'D1',openTime:new Date(Date.UTC(2024,1,1)+i*day).toISOString().replace('.000Z','Z'),open:200+i,high:203+i,low:199+i,close:202+i,volume:2}));
await importHistoricalDataset({owner:'fixture-owner',manifest:{...a,inputTimezone:'UTC',revision:'fixture-only'},repo:writer,authorize:()=>true,clock:()=>asOf,filename:'extra.json',input:Buffer.from(JSON.stringify(extra))});
const monthly=createCentralChartHistory({repo:reader,approvals,calendars,registry,clock:()=>asOf,derivedSourceRows:35});
const monthQ={...q,target:'MN1',end:Date.UTC(2024,3,1),limit:1};
const march=await monthly({query:monthQ});assert.equal(march.body.bars[0].openTime,Date.UTC(2024,2,1));
const feb=await monthly({query:{...monthQ,cursor:march.body.previousCursor}});assert.equal(feb.body.bars[0].openTime,Date.UTC(2024,1,1));assert.equal(feb.body.bars[0].sourceCount,29);
const jan=await monthly({query:{...monthQ,cursor:feb.body.previousCursor}});assert.equal(jan.body.bars[0].openTime,base);
const febForward=await monthly({query:{...monthQ,direction:'forward',cursor:jan.body.nextCursor}});assert.equal(febForward.body.bars[0].openTime,Date.UTC(2024,1,1));
const unavailable=await service({query:{...q,symbol:'UNKNOWN'}});assert.equal(unavailable.body.bars.length,0);
const h=access.createHandler({authorize:async v=>v==='Bearer fixture.owner.token',centralHistory:service});
const response=()=>({code:0,body:null,setHeader(){},status(c){this.code=c;return this;},json(v){this.body=v;return this;},end(){return this;}});
for(const [token,expected] of [['',401],['Bearer fixture.other.token',403],['Bearer fixture.owner.token',200]]){
 const r=response();await h({method:'POST',headers:{origin:'https://www.pipsepaisa.com',authorization:token},body:{mode:'central-history',query:q}},r);assert.equal(r.code,expected);if(expected!==200)assert.equal(r.body.bars,undefined);
}
const cap=response();await access.createHandler({authorize:async()=>true,workspace:()=>'<html>',centralHistory:service})({method:'POST',headers:{origin:'https://www.pipsepaisa.com',authorization:'Bearer fixture.owner.token'},body:{mode:'workspace',nonce:'fixture-nonce-1234567890'}},cap);assert.equal(cap.body.centralHistoryAvailable,true);
const noCap=response();await access.createHandler({authorize:async()=>true,workspace:()=>'<html>'})({method:'POST',headers:{origin:'https://www.pipsepaisa.com',authorization:'Bearer fixture.owner.token'},body:{mode:'workspace',nonce:'fixture-nonce-1234567890'}},noCap);assert.equal(noCap.body.centralHistoryAvailable,undefined);
const disabled=response();await access.createHandler({authorize:async()=>true})({method:'POST',headers:{origin:'https://www.pipsepaisa.com',authorization:'Bearer fixture.owner.token'},body:{mode:'central-history',query:q}},disabled);assert.equal(disabled.code,503);
psql("UPDATE psp_history_v2.series SET rights_state='revoked' WHERE id=$1::bigint",[approvals[0].seriesId]);
assert.equal((await service({query:q})).status,403);
console.log('CENTRAL_ACTUAL_POSTGRES_CHART_PASS',JSON.stringify({fixtureRows:811,derivedPaging:true,leapMonth:true,resolutions:18,authenticated:true,pagination:true,revocation:true,productionDisabled:true}));
