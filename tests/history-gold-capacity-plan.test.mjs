import test from 'node:test';
import assert from 'node:assert/strict';
import {planGoldCapacity} from '../scripts/history-gold-capacity-plan.mjs';
const snapshot={existingDatabaseBytes:354626707,legacyRows:148089};
test('real intake exceeds existing limits and requires measured capacity',()=>{
 const p=planGoldCapacity(snapshot);
 assert.equal(p.minimumTotalRows,8169897);
 assert.equal(p.estimate.planningDiskBytes,4610281618);
 assert.equal(p.estimate.exceedsRowGate,true);
 assert.equal(p.estimate.exceedsDatabaseGate,true);
 assert.equal(p.blockers.length,4);
 assert.equal(p.productionActivation,false);
});
test('sufficient capacity cannot substitute for restore, approval and writer admission',()=>{
 const p=planGoldCapacity({...snapshot,verifiedDiskBytes:8000000000,verifiedFreeBytes:7000000000});
 assert.equal(p.readyForReview,false);
 assert.deepEqual(p.blockers,['backup-restore-unverified','source-rights-unverified','shared-writer-admission-unverified']);
});
test('review readiness never activates production',()=>{
 const args={...snapshot,verifiedDiskBytes:8000000000,verifiedFreeBytes:7000000000,backupRestored:true,sourceApproved:true,sharedWriterGuardVerified:true};
 assert.equal(planGoldCapacity(args).readyForReview,true);
 assert.equal(planGoldCapacity(args).productionActivation,false);
 assert.ok(planGoldCapacity({...args,verifiedFreeBytes:1000000000}).blockers.includes('insufficient-disk'));
 assert.throws(()=>planGoldCapacity({...args,verifiedFreeBytes:9000000000}),/Inconsistent/);
});
