import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CacheDiagnosisStore } from '../src/cache-diagnosis-store.mjs';
import { createService } from '../src/service-api.mjs';
import { LOBEHUB_PLATFORM_GUIDE } from './fixtures/lobehub-platform.mjs';

const directory = await mkdtemp(join(tmpdir(), 'cache-diagnosis-api-'));
const token = 'a'.repeat(64);
const service = createService({
  store: { snapshot: () => ({ stats: {} }) },
  configStore: { snapshot: () => ({ sessionDate: true, topicTitle: true, availableAgents: false, documentIndex: false }) },
  diagnosisStore: new CacheDiagnosisStore({ dataDir: directory }),
  port: 0,
  token,
});
const url = new URL('/api/cache-diagnosis', service.server.url);
try {
  assert.equal((await fetch(url)).status, 401);
  const call = (body) => fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const body = (content) => ({ protocol: 'chat', body: { messages: [{ role: 'system', content }] }, sessionId: 'manual-session', topicId: 'topic-safe', usage: { cache_read_input_tokens: 0 } });
  const compared = await call({ previous: body('older redacted content'), current: body('newer redacted content') });
  assert.equal(compared.status, 200);
  const payload = await compared.json();
  assert.equal(payload.record.category, 'prefix-change');
  assert.equal(payload.record.offset, 0);
  assert.equal(payload.record.cachedDelta, 0);
  assert.equal(payload.record.path, '/messages/0/content');
  const summaryResponse = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(summaryResponse.status, 200);
  assert.equal((await summaryResponse.json()).records.length, 1);
  const invalid = await call({ previous: { protocol: 'unknown', body: {} }, current: { protocol: 'unknown', body: {} } });
  assert.equal(invalid.status, 400);
  const malformed = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{' });
  assert.equal(malformed.status, 400);
  const afterInvalid = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  assert.equal((await afterInvalid.json()).records.length, 1, 'invalid samples must not be written to history');
  const persisted = await readFile(join(directory, 'cache-diagnoses.json'), 'utf8');
  assert.equal(persisted.includes('older redacted content'), false);
  assert.equal(persisted.includes('newer redacted content'), false);
  const conflict = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ previous: body('x'), current: { ...body('y'), sessionId: 'different-session' } }) });
  assert.equal((await conflict.json()).compatible, false);
  const doc = (title) => `<agent_documents_index>\nUser-created docs, when present, are listed below — use readDocument(id) for full content.\n${title}\n</agent_documents_index>`;
  const realish = (title, cacheRead) => ({ protocol: 'chat', sessionId: 'manual-session', topicId: 'tpc_1234567890', usage: { cache_read_input_tokens: cacheRead }, body: { model: 'model-a', tools: [{ type: 'function', function: { name: 'readDocument' } }], messages: [
    { role: 'system', content: LOBEHUB_PLATFORM_GUIDE },
    { role: 'user', content: doc(title) },
    { role: 'assistant', content: 'Earlier answer' },
  ], temperature: 0.2, stream: true } });
  const diagnosed = await call({ previous: realish('Old title', 226300), current: realish('New title', 97300) });
  const diagnosedBody = await diagnosed.json();
  assert.equal(diagnosed.status, 200);
  assert.equal(diagnosedBody.record.category, 'prefix-change');
  assert.equal(diagnosedBody.record.path, '/messages/1/content');
  assert.equal(diagnosedBody.record.suggestedSwitch, 'documentIndex');
  assert.equal(diagnosedBody.record.simulatedPrefix, 'changed');
  assert.equal(diagnosedBody.simulationAvailable, true);
  assert.equal(diagnosedBody.simulationDifference.path, '/messages/1/content');
  assert.equal(diagnosedBody.suggestedSimulationPrefix, 'unchanged');
  const refsOnly = (id) => ({ trace: true, contextEngine: { inputRefs: { agentDocuments: id } }, cacheRead: 50 });
  const refsResponse = await call({ previous: refsOnly('private-ref-before'), current: refsOnly('private-ref-after') });
  const refsPayload = await refsResponse.json();
  assert.equal(refsResponse.status, 200);
  assert.equal(refsPayload.record.category, 'insufficient');
  assert.deepEqual(refsPayload.record.referenceChanges, ['agentDocuments']);
  assert.equal(JSON.stringify(refsPayload).includes('private-ref-'), false);
  assert.equal((await readFile(join(directory, 'cache-diagnoses.json'), 'utf8')).includes('private-ref-'), false);
  const asset = await fetch(new URL('/cache-diagnosis.mjs', service.server.url));
  assert.equal(asset.status, 200);
  assert.match(await asset.text(), /initializeCacheDiagnosis/);
  const tooLarge = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: ' '.repeat(4 * 1024 * 1024 + 1) });
  assert.equal(tooLarge.status, 413);
  const overSampleLimit = await call({ previous: body('x'.repeat(2 * 1024 * 1024 + 1)), current: body('valid') });
  assert.equal(overSampleLimit.status, 413, 'each sample has a 2 MiB limit even when the pair is within 4 MiB');
  console.log('cache-diagnosis-api: passed');
} finally {
  await service.stop();
  await rm(directory, { recursive: true, force: true });
}
