import { Database } from 'bun:sqlite';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StatsStore } from '../src/stats-store.mjs';

const root = mkdtempSync(join(tmpdir(), 'stable-context-document-stats-'));
const now = '2026-11-15T01:00:00.000Z';
try {
  const pendingDir = join(root, 'pending');
  const pending = new StatsStore({ dataDir: pendingDir, autoFlush: false, now: () => new Date(now) });
  if (!pending.record({ matched: true, removedLines: 0, agentDocumentsMatchedRequests: 1, agentDocumentsReplacedBlocks: 1, at: now })) throw new Error('document-only aggregate was rejected');
  let result = await pending.snapshot();
  if (result.status !== 'ok' || result.stats.agentDocumentsMatchedRequests !== 1 || result.stats.agentDocumentsReplacedBlocks !== 1 || result.stats.removedLines !== 0) throw new Error('pending document aggregate was not visible');
  await pending.flush();
  result = await pending.snapshot();
  if (result.status !== 'ok' || result.stats.agentDocumentsMatchedRequests !== 1 || result.stats.agentDocumentsReplacedBlocks !== 1) throw new Error('flushed document aggregate was lost');
  await pending.close();
  const reopened = new StatsStore({ dataDir: pendingDir, autoFlush: false });
  result = await reopened.snapshot();
  if (result.status !== 'ok' || result.stats.agentDocumentsMatchedRequests !== 1 || result.stats.agentDocumentsReplacedBlocks !== 1) throw new Error('reopened document aggregate was lost');
  await reopened.close();

  for (const version of [1, 2]) {
    const dir = join(root, `legacy-${version}`);
    mkdirSync(dir, { recursive: true });
    const db = new Database(join(dir, 'stats.sqlite'), { create: true });
    db.exec('CREATE TABLE stats (id INTEGER PRIMARY KEY CHECK (id=1), schema_version INTEGER NOT NULL, processed_requests INTEGER NOT NULL, matched_requests INTEGER NOT NULL, removed_lines INTEGER NOT NULL, started_at TEXT, updated_at TEXT, last_matched_at TEXT)');
    db.query('INSERT INTO stats VALUES (1, ?, 1, 1, 2, ?, ?, ?)').run(version, now, now, now);
    db.close();
    const migrated = new StatsStore({ dataDir: dir, autoFlush: false });
    result = await migrated.snapshot();
    if (result.status !== 'ok' || result.stats.processedRequests !== 1 || result.stats.matchedRequests !== 1 || result.stats.removedLines !== 2 || result.stats.agentDocumentsMatchedRequests !== 0 || result.stats.agentDocumentsReplacedBlocks !== 0) throw new Error(`schema ${version} migration did not preserve legacy totals`);
    await migrated.close();
  }

  const fresh = new StatsStore({ dataDir: join(root, 'schema-3'), autoFlush: false });
  if ((await fresh.snapshot()).status !== 'ok') throw new Error('fresh schema 3 database did not initialize');
  await fresh.close();
  console.log('Pending, flushed, reopened, schema 1/2 migration and schema 3 document statistics passed.');
} finally {
  rmSync(root, { recursive: true, force: true });
}
