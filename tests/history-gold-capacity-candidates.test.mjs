import test from 'node:test';
import assert from 'node:assert/strict';
import {buildGoldCapacityCandidates,candidate} from '../scripts/history-gold-capacity-candidates.mjs';
test('all three pinned SQL candidates receive the same planned capacity',()=>{
 const files=buildGoldCapacityCandidates();
 assert.equal(files.length,3);
 assert.equal(candidate.minimumDiskBytes,8000000000);
 for(const {sql} of files){
  assert.match(sql,/10000000/);assert.match(sql,/4000000000/);
  assert.doesNotMatch(sql,/2000000000/);
  assert.equal((sql.match(/^BEGIN;$/gm)||[]).length,1);
  assert.equal((sql.match(/^COMMIT;$/gm)||[]).length,1);
 }
});
test('preserve locks, source permissions, prior tested capacity and staging ceilings',()=>{
 const files=Object.fromEntries(buildGoldCapacityCandidates().map(f=>[f.file,f.sql]));
 const i=files['history-phase01-import-state.sql'], c=files['history-phase01-collector-retry.sql'], a=files['history-phase01-coverage-service.sql'];
 assert.match(i,/rights_state<>'approved'/);assert.match(i,/77120261207/);assert.match(c,/77120261207/);
 assert.match(i,/n::bigint\*1024/);assert.match(i,/WHERE job_id=p_job\)\*512/);
 assert.match(i,/expected_rows BETWEEN 1 AND 600000/);
 assert.match(a,/'tested_isolated_capacity',6300000/);
 assert.match(a,/'configured_collector_row_limit',10000000/);
 assert.doesNotMatch(c,/6300000/);
});
