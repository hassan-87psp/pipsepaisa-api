import test from 'node:test';
import assert from 'node:assert/strict';
import {readHistoricalLivePage} from '../lib/history-central-live-seam.mjs';
const t=Date.UTC(2024,0,1),m=60000;
const series={id:1,rights_state:'approved',rights_evidence_ref:'fixture only',origin:'native',source_timezone:'UTC',collection_provider:'fixture',upstream_source:'fixture-source',instrument:'XAUUSD',source_symbol:'GOLD',price_basis:'bid',calendar_id:'fixture',volume_type:'tick',timeframe:'M1'};
const row=i=>({series_id:1,open_time:new Date(t+i*m).toISOString(),end_time:new Date(t+(i+1)*m).toISOString(),open_price:100+i,high_price:102+i,low_price:99+i,close_price:101+i,volume:2,is_closed:true,is_incomplete:false,source_revision:'fixture'});
const bar=i=>({provider:'fixture',upstreamSource:'fixture-source',instrument:'XAUUSD',sourceSymbol:'GOLD',priceBasis:'bid',calendarId:'fixture',volumeType:'tick',sourceTimezone:'UTC',resolution:'M1',openTime:t+i*m,endTime:t+(i+1)*m,open:100+i,high:102+i,low:99+i,close:101+i,volume:2,closed:true,completion:'closed'});
const options=(extra={})=>({repo:{series:async()=>series,readRange:async()=>[row(0),row(1),row(2)]},authorize:async()=>true,seriesId:1,target:'M1',start:t,asOf:t+5*m,liveBars:[bar(2),bar(3)],...extra});
test('matching overlap returns only older bars, without duplicate anchor',async()=>{const r=await readHistoricalLivePage(options());assert.equal(r.compatible,true);assert.deepEqual(r.historicalBars.map(b=>b.openTime),[t,t+m]);assert.equal(r.continuityGuaranteed,false);});
test('different source, price or missing overlap remain separate',async()=>{for(const liveBars of [[{...bar(2),provider:'other'}],[{...bar(2),close:102.5}],[bar(3)]]){const r=await readHistoricalLivePage(options({liveBars}));assert.equal(r.compatible,false);assert.deepEqual(r.historicalBars,[]);}});
test('unclosed, partial, mixed or invalid live anchor fails closed',async()=>{for(const liveBars of [[{...bar(2),closed:false}],[{...bar(2),partial:true}],[bar(2),{...bar(3),upstreamSource:'different'}],[{...bar(2),high:0}]])await assert.rejects(readHistoricalLivePage(options({liveBars})));});
test('archive rights gate is inherited and no synthetic gap is created',async()=>{await assert.rejects(readHistoricalLivePage(options({authorize:async()=>false})),/denied/);const r=await readHistoricalLivePage(options({repo:{series:async()=>series,readRange:async()=>[row(0),row(2)]}}));assert.equal(r.compatible,true);assert.equal(r.historicalBars.length,1);assert.equal(r.continuityGuaranteed,false);});

test('identity, volume and closed overlap regressions fail closed',async()=>{
 for(const patch of [{upstreamSource:'not-reported'},{upstreamSource:'unknown'},{sourceTimezone:'America/New_York'}])await assert.rejects(readHistoricalLivePage(options({liveBars:[{...bar(2),...patch}]})));
 for(const patch of [{priceBasis:'ask'},{calendarId:'other-calendar'},{instrument:'EURUSD'},{sourceSymbol:'OTHER'},{volumeType:'actual'},{volume:3},{open:102.5},{high:105},{low:100},{close:102.5}]){const r=await readHistoricalLivePage(options({liveBars:[{...bar(2),...patch}]}));assert.equal(r.compatible,false);assert.deepEqual(r.historicalBars,[]);}
 await assert.rejects(readHistoricalLivePage(options({liveBars:[bar(2),bar(2)]})));
 const match=await readHistoricalLivePage(options({liveBars:[bar(2),{...bar(3),closed:false,completion:'active'}]}));
 assert.equal(match.compatible,true);assert.deepEqual(match.historicalBars.map(x=>x.revision),['fixture','fixture']);assert.equal(match.continuityGuaranteed,false);
});
