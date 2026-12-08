// Offline, read-only preparation. Never connects to a database or executes migrations.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(resolve(root, 'supabase/history-step03-migration-manifest.json'), 'utf8'));
const hash = (algorithm, data) => createHash(algorithm).update(data).digest('hex');

export function verifyManifest(m = manifest, read = path => readFileSync(resolve(root, path))) {
  if (m.productionActivation !== 'blocked' || m.rowLimit !== 6300000 || m.databaseByteLimit !== 2000000000 ||
      !Array.isArray(m.migrations) || m.migrations.length !== 7) throw Error('Activation gate or manifest invalid');
  const seen = new Set();
  return m.migrations.map((entry, index) => {
    if (!/^supabase\/history-[a-z0-9-]+\.sql$/.test(entry.path) || seen.has(entry.path) ||
        !Array.isArray(entry.dependsOn) || entry.dependsOn.some(d => !Number.isInteger(d) || d < 0 || d >= index))
      throw Error('Invalid migration identity/order');
    seen.add(entry.path);
    const bytes = read(entry.path);
    const blob = hash('sha1', Buffer.concat([Buffer.from('blob ' + bytes.length + '\0'), bytes]));
    if (blob !== entry.gitBlobSha1) throw Error('Migration checksum mismatch: ' + entry.path);
    const sql = bytes.toString('utf8');
    if ((sql.match(/^BEGIN;$/gm) || []).length !== 1 || (sql.match(/^COMMIT;$/gm) || []).length !== 1)
      throw Error('Expected single outer transaction: ' + entry.path);
    return { order: index + 1, path: entry.path, gitBlobSha1: blob, sha256: hash('sha256', bytes), bytes: bytes.length };
  });
}

// Explicit planning assumptions, not benchmark measurements or a billing quote.
// 200 bytes heap, 64 bytes indexes per row; 0.25 GB staging, 0.10 GB queues;
// WAL/temp allowance 30% of candle relations, 25% free-space reserve.
export function projectCapacity(rows, existingDatabaseBytes = 308997267) {
  if (!Number.isSafeInteger(rows) || rows < 0 || !Number.isSafeInteger(existingDatabaseBytes) || existingDatabaseBytes < 0)
    throw Error('Invalid capacity inputs');
  const tableBytes = rows * 200, indexBytes = rows * 64;
  const stagingBytes = 250000000, queueBytes = 100000000;
  const walTempBytes = Math.ceil((tableBytes + indexBytes) * 0.30);
  const workingBytes = existingDatabaseBytes + tableBytes + indexBytes + stagingBytes + queueBytes + walTempBytes;
  return { rows, tableBytes, indexBytes, stagingBytes, queueBytes, walTempBytes,
    planningDiskBytes: Math.ceil(workingBytes / 0.75), separateBackupBudgetBytes: existingDatabaseBytes + tableBytes + indexBytes + stagingBytes + queueBytes,
    exceedsRowGate: rows > manifest.rowLimit, exceedsDatabaseGate: existingDatabaseBytes + tableBytes + indexBytes + stagingBytes + queueBytes >= manifest.databaseByteLimit };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const migrations = verifyManifest();
  console.log(JSON.stringify({ productionActivation: 'blocked', migrations,
    capacity: [10000000,25000000,50000000,100000000,250000000,500000000].map(n => projectCapacity(n)),
    requiredEvidence: ['completed production backup', 'isolated production restoration', 'full migration rehearsal', 'verified disk and authorization', 'shared admission gate reconciliation'] }, null, 2));
}
