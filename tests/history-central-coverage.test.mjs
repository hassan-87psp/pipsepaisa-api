import test from 'node:test';
import assert from 'node:assert/strict';
import {getCentralHistoryCoverage} from '../lib/history-central-coverage-postgres.mjs';

test('private coverage uses exact bounded series identities and separates observed storage from transfer counts',async()=>{
 let call;
 const report=await getCentralHistoryCoverage({seriesIds:[1,2],query:async(sql,args)=>{
  call={sql,args};return {rows:[{series_id:'1',permanently_stored_candles:'3',checkpointed_downloaded_candles:'5',validated_candles:'4',remaining_acquisition_ranges:[]}]};
 }});
 assert.deepEqual(call.args,[['1','2']]);
 assert.match(call.sql,/c\.is_closed AND NOT c\.is_incomplete/);
 assert.match(call.sql,/s\.rights_state AS licensing_status/);
 assert.deepEqual(report.unavailableSeriesIds,['2']);
 assert.equal(report.series[0].permanently_stored_candles,'3');
 assert.equal(report.series[0].checkpointed_downloaded_candles,'5');
});

test('coverage refuses unbounded or malformed requests before querying',async()=>{
 let calls=0;const query=async()=>{calls++;return {rows:[]};};
 for(const seriesIds of [[],[1,1],[0],['1);DROP TABLE x'],Array.from({length:51},(_,i)=>i+1)])
  await assert.rejects(getCentralHistoryCoverage({query,seriesIds}),/bounded coverage/);
 assert.equal(calls,0);
});
