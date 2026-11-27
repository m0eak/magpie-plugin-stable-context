import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CacheDiagnosisStore, safeCacheDiagnosisSummary } from '../src/cache-diagnosis-store.mjs';

test('persists only bounded allowlisted summary fields and reloads history', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cache-diagnosis-'));
  try {
    const store = new CacheDiagnosisStore({ dataDir: directory, maxRecords: 2 });
    await Promise.all([0, 1, 2].map((index) => store.add({
      category: index === 1 ? 'prefix-change' : 'upstream-candidate', prefix: 'unchanged', observation: 'full-request', protocol: 'chat',
      cachedDelta: -index, path: '/messages/0/content', offset: 0, suggestedSwitch: 'documentIndex',
      sampleBody: 'do-not-persist-this-body', fileName: '/private/path/sample.json',
    })));
    const persisted = await readFile(join(directory, 'cache-diagnoses.json'), 'utf8');
    assert.equal(persisted.includes('do-not-persist-this-body'), false);
    assert.equal(persisted.includes('sample.json'), false);
    assert.equal(persisted.includes('sampleBody'), false);
    const reloaded = new CacheDiagnosisStore({ dataDir: directory, maxRecords: 2 });
    assert.equal((await reloaded.list()).length, 2);
    const priorRecords = await store.list();
    const reloadedRecords = await reloaded.list();
    assert.deepEqual(reloadedRecords.map(({ id, createdAt }) => ({ id, createdAt })), priorRecords.map(({ id, createdAt }) => ({ id, createdAt })));
    assert.equal(reloadedRecords[0].category, 'prefix-change');
    assert.deepEqual(Object.keys(reloadedRecords[0]).sort(), [
      'cachedDelta', 'category', 'createdAt', 'differenceKind', 'id', 'observation', 'offset',
      'path', 'prefix', 'protocol', 'referenceChanges', 'routeChanged', 'simulatedPrefix', 'suggestedSwitch',
    ].sort());
    assert.equal(safeCacheDiagnosisSummary({ category: 'upstream-candidate', prefix: 'unchanged', observation: 'full-request', protocol: 'chat', path: '/private/user-value', offset: 2 }).path, null);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('two store instances merge concurrent additions under the shared lock', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cache-diagnosis-race-'));
  try {
    const first = new CacheDiagnosisStore({ dataDir: directory });
    const second = new CacheDiagnosisStore({ dataDir: directory });
    const summary = (prefix) => ({ category: 'prefix-change', prefix, observation: 'full-request', protocol: 'chat' });
    await Promise.all([first.add(summary('changed')), second.add(summary('append-only'))]);
    assert.equal((await first.list()).length, 2);
    assert.equal((await second.list()).length, 2);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('reads legacy summaries without requiring a file migration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cache-diagnosis-legacy-'));
  try {
    const target = join(directory, 'cache-diagnoses.json');
    const record = safeCacheDiagnosisSummary({ category: 'prefix-change', prefix: 'changed', observation: 'full-request', protocol: 'chat' });
    const { writeFile } = await import('node:fs/promises');
    const legacy = { ...record };
    delete legacy.referenceChanges;
    const original = `${JSON.stringify([legacy])}\n`;
    await writeFile(target, original);
    const store = new CacheDiagnosisStore({ dataDir: directory });
    const [loaded] = await store.list();
    assert.deepEqual(loaded.referenceChanges, []);
    assert.equal(await readFile(target, 'utf8'), original);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('retains at most 50 problem diagnoses when more than 50 are added', async () => {
  const store = new CacheDiagnosisStore({ maxRecords: 100 });
  for (let index = 0; index < 51; index += 1) {
    await store.add({ category: index % 2 === 0 ? 'prefix-change' : 'insufficient', prefix: 'changed', observation: 'full-request', protocol: 'chat' });
  }
  const records = await store.list();
  assert.equal(records.length, 50);
  assert.equal(records.every(({ category }) => category !== 'no-regression'), true);
});

test('retains at most 50 normal diagnoses when more than 50 are added', async () => {
  const store = new CacheDiagnosisStore({ maxRecords: 100 });
  for (let index = 0; index < 51; index += 1) {
    await store.add({ category: 'no-regression', prefix: 'unchanged', observation: 'full-request', protocol: 'chat' });
  }
  const records = await store.list();
  assert.equal(records.length, 50);
  assert.equal(records.every(({ category }) => category === 'no-regression'), true);
});

test('normal diagnoses cannot displace problem history and default total stays within 100', async () => {
  const store = new CacheDiagnosisStore({ maxRecords: 100 });
  for (let index = 0; index < 50; index += 1) {
    await store.add({ category: 'prefix-change', prefix: 'changed', observation: 'full-request', protocol: 'chat' });
  }
  for (let index = 0; index < 51; index += 1) {
    await store.add({ category: 'no-regression', prefix: 'unchanged', observation: 'full-request', protocol: 'chat' });
  }
  const records = await store.list();
  assert.equal(records.length, 100);
  assert.equal(records.filter(({ category }) => category === 'prefix-change').length, 50);
  assert.equal(records.filter(({ category }) => category === 'no-regression').length, 50);
});

test('a smaller maxRecords remains the total limit across both queues', async () => {
  const store = new CacheDiagnosisStore({ maxRecords: 3 });
  for (let index = 0; index < 5; index += 1) {
    await store.add({ category: 'prefix-change', prefix: 'changed', observation: 'full-request', protocol: 'chat' });
    await store.add({ category: 'no-regression', prefix: 'unchanged', observation: 'full-request', protocol: 'chat' });
  }
  const records = await store.list();
  assert.equal(records.length, 3);
  assert.equal(records.every(({ category }) => category !== 'no-regression'), true);
});

test('clips oversized valid legacy arrays to the category retention policy', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cache-diagnosis-clipping-'));
  try {
    const target = join(directory, 'cache-diagnoses.json');
    const summaries = Array.from({ length: 51 }, (_, index) => safeCacheDiagnosisSummary({
      id: `${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      category: 'prefix-change', prefix: 'changed', observation: 'full-request', protocol: 'chat',
    }, { preserveIdentity: true }));
    const { writeFile } = await import('node:fs/promises');
    await writeFile(target, `${JSON.stringify(summaries)}\n`);
    const store = new CacheDiagnosisStore({ dataDir: directory, maxRecords: 100 });
    const records = await store.list();
    assert.equal(records.length, 50);
    assert.equal(records.some(({ id }) => id === summaries[0].id), false);
    assert.equal(records.some(({ id }) => id === summaries[50].id), true);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('corrupt history is never replaced by an empty list and works after repair', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cache-diagnosis-corrupt-'));
  try {
    const target = join(directory, 'cache-diagnoses.json');
    const corrupt = '{not valid history';
    const { writeFile } = await import('node:fs/promises');
    await writeFile(target, corrupt);
    const store = new CacheDiagnosisStore({ dataDir: directory });
    await assert.rejects(store.list());
    await assert.rejects(store.add({ category: 'prefix-change', prefix: 'changed', observation: 'full-request', protocol: 'chat' }));
    assert.equal(await readFile(target, 'utf8'), corrupt);
    await writeFile(target, '[]\n');
    await store.add({ category: 'prefix-change', prefix: 'changed', observation: 'full-request', protocol: 'chat' });
    assert.equal((await store.list()).length, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a failed history write does not publish partial state and can be retried', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cache-diagnosis-retry-'));
  try {
    const target = join(directory, 'cache-diagnoses.json');
    const store = new CacheDiagnosisStore({ dataDir: directory });
    const summary = { category: 'prefix-change', prefix: 'changed', observation: 'full-request', protocol: 'chat' };
    const { mkdir } = await import('node:fs/promises');
    await mkdir(target);
    await assert.rejects(store.add(summary));
    await assert.rejects(store.list());
    await rm(target, { recursive: true });
    await store.add(summary);
    assert.equal((await store.list()).length, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
