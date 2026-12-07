import test from 'node:test';
import assert from 'node:assert/strict';
import {runScheduledHistoryTick} from '../scripts/central-history-tick.mjs';
const config={owner:'server',restoreEvidence:'isolated-restore-fixture',maxPages:1,approvedSeries:[{seriesId:1,provider:'fixture',calendarId:'calendar',rightsEvidence:'fixture-rights'}]};
const runtime=({rows=[{result:null}]}={})=>{
 const calls={query:0,close:0,connect:0,provider:0};
 const connect=async()=>{calls.connect++;return {query:async()=>{calls.query++;return {rows};},close:async()=>{calls.close++;},providers:{fixture:{readPage:async()=>{calls.provider++;throw Error('unexpected provider');}}},calendars:{calendar:{expectedOpens:async()=>{throw Error('unexpected calendar');}}}};};
 return {calls,connect};
};
test('disabled scheduler never connects or validates configuration',async()=>{const f=runtime();assert.deepEqual(await runScheduledHistoryTick({enabled:false,connect:f.connect}),{state:'disabled',processed:0,counts:{}});assert.equal(f.calls.connect,0);});
test('missing restore evidence and duplicate approvals are rejected before connection',async()=>{const f=runtime();await assert.rejects(runScheduledHistoryTick({enabled:true,config:{...config,restoreEvidence:''},connect:f.connect}));await assert.rejects(runScheduledHistoryTick({enabled:true,config:{...config,approvedSeries:[...config.approvedSeries,...config.approvedSeries]},connect:f.connect}));assert.equal(f.calls.connect,0);});
test('idle approved scheduler checks queue and closes database',async()=>{const f=runtime();assert.deepEqual(await runScheduledHistoryTick({enabled:true,config,connect:f.connect}),{state:'finished',processed:0,counts:{}});assert.deepEqual(f.calls,{query:1,close:1,connect:1,provider:0});});
test('missing adapter fails closed and closes database',async()=>{let closed=0;await assert.rejects(runScheduledHistoryTick({enabled:true,config,connect:async()=>({query:async()=>{},close:async()=>{closed++;},providers:{},calendars:{}})}),/adapter missing/);assert.equal(closed,1);});
test('unapproved claimed job blocked without fetching candles',async()=>{const f=runtime({rows:[{result:{id:'2',leaseToken:'00000000-0000-4000-8000-000000000001',manifest:{seriesId:2,provider:'fixture',calendarId:'calendar'}}}]});const r=await runScheduledHistoryTick({enabled:true,config,connect:f.connect});assert.equal(r.processed,0);assert.equal(f.calls.query,2);assert.equal(f.calls.provider,0);assert.equal(f.calls.close,1);});
