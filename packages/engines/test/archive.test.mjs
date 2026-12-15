// Cold-tier archive: runs scripts/archive_parquet.py against the test database and checks the
// Parquet row count against Postgres. Skipped when Python's duckdb module is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const hasDuckdb = spawnSync('python3', ['-c', 'import duckdb'], { stdio: 'ignore' }).status === 0;
const url = process.env.DATABASE_URL;

test('archive copies closed tickets older than 90 days to ZSTD Parquet', { skip: !hasDuckdb || !url }, async () => {
  const now = '2026-12-17T08:00:00Z';
  const cutoff = new Date(Date.parse(now) - 90 * 86400000).toISOString();
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const { rows } = await client.query(
    `SELECT count(*)::int AS n FROM "Ticket" WHERE status IN ('CLOSED','RESOLVED') AND "createdAt" < $1`, [cutoff]);
  await client.end();

  const out = mkdtempSync(join(tmpdir(), 'archive-'));
  try {
    const run = spawnSync('python3', [new URL('../scripts/archive_parquet.py', import.meta.url).pathname, '--now', now, '--out', out],
      { env: process.env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const manifest = JSON.parse(run.stdout.trim().split('\n')[0]);
    assert.equal(manifest.rows, rows[0].n);
    assert.equal(manifest.compression, 'zstd');
    assert.match(manifest.sha256, /^[0-9a-f]{64}$/);
    const saved = JSON.parse(readFileSync(join(out, manifest.file.replace('.parquet', '.manifest.json')), 'utf8'));
    assert.equal(saved.rows, manifest.rows);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
