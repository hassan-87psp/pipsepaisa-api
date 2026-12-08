import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(root, 'supabase/history-step03-manifest.json'), 'utf8'));
const expected = readdirSync(join(root, 'supabase'))
  .filter(name => /^history-(?:phase01|central)-.*\.sql$/.test(name) && name !== 'history-phase01-coverage-audit.sql')
  .map(name => `supabase/${name}`)
  .sort();
const entries = manifest.migrations;
if (manifest.projectRef !== 'etfolhinohgmskbfjoyh' || manifest.status !== 'candidate-only' || !Array.isArray(entries)) {
  throw new Error('Unexpected project, status, or migration list');
}
const paths = entries.map(entry => entry.path);
if (paths.length !== expected.length || paths.slice().sort().some((path, index) => path !== expected[index])) {
  throw new Error('Manifest must enumerate every candidate DDL file exactly once');
}
const prior = new Set();
for (const entry of entries) {
  if (!/^supabase\/history-(?:phase01|central)-[a-z0-9-]+\.sql$/.test(entry.path)) throw new Error(`Unsafe path: ${entry.path}`);
  if (!Array.isArray(entry.dependsOn) || entry.dependsOn.some(path => !prior.has(path))) throw new Error(`Invalid dependency order: ${entry.path}`);
  const sql = readFileSync(join(root, entry.path));
  // Git stores text as LF; Windows checkouts may materialize the same blob as CRLF.
  const body = sql.toString('utf8').replaceAll('\r\n', '\n');
  const actual = createHash('sha256').update(body, 'utf8').digest('hex');
  if (entry.sha256 !== actual) throw new Error(`Checksum mismatch: ${entry.path}`);
  if ((body.match(/^BEGIN;$/gm) ?? []).length !== 1 || (body.match(/^COMMIT;$/gm) ?? []).length !== 1) {
    throw new Error(`Candidate must contain one transaction: ${entry.path}`);
  }
  prior.add(entry.path);
}
if (process.argv[2] === '--files') {
  for (const path of paths) process.stdout.write(`${path}\n`);
} else if (process.argv.length === 2 || process.argv[2] === '--verify') {
  process.stdout.write(`STEP03_MANIFEST_VERIFIED ${paths.length} SHA256-locked candidate migrations\n`);
} else {
  throw new Error('Usage: node scripts/verify-history-step03-manifest.mjs [--verify|--files]');
}
