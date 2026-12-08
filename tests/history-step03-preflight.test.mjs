import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyManifest, projectCapacity } from '../scripts/history-step03-preflight.mjs';

test('all seven pinned SQL migrations match reviewed source and outer transaction', () => {
  const migrations = verifyManifest();
  assert.equal(migrations.length, 7);
  assert.ok(migrations.every(m => /^[a-f0-9]{64}$/.test(m.sha256)));
});
test('changed migration fails closed', () => {
  assert.throws(() => verifyManifest(undefined, () => Buffer.from('BEGIN;\nCOMMIT;\n')), /checksum mismatch/);
});
test('capacity projections preserve existing limits and include reserves', () => {
  for (const rows of [10000000,25000000,50000000,100000000,250000000,500000000]) {
    const p = projectCapacity(rows);
    assert.equal(p.exceedsRowGate, true);
    assert.equal(p.exceedsDatabaseGate, true);
    assert.ok(p.planningDiskBytes > p.separateBackupBudgetBytes);
  }
  assert.throws(() => projectCapacity(-1));
});
