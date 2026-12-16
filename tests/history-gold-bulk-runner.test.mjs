import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeGoldManifest,runPreparedGoldImport} from '../lib/history-gold-bulk-runner.mjs';
test('wrong or missing Gold source manifest is rejected',()=>{
 assert.throws(()=>normalizeGoldManifest({rows:8021808,batches:[]}),/mismatch/);
});
test('Gold runner never opens files or writes without trusted approval and exact source semantics',async()=>{
 await assert.rejects(runPreparedGoldImport({}),/approved source/);
 await assert.rejects(runPreparedGoldImport({directory:'/unavailable',owner:'owner',authorize:()=>true,approveRun:()=>true,manifest:{provider:'dukascopy',instrument:'XAUUSD',sourceSymbol:'XAUUSD',timeframe:'M1',priceBasis:'bid',inputTimezone:'UTC',volumeType:'unknown'}}),/decimal volume/);
});
